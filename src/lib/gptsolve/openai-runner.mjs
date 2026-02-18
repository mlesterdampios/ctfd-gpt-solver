import fs from 'fs';
import OpenAI from 'openai';
import { buildMarkerMessage } from '../discord/challenge-marker.mjs';
import { cacheFileId, getCachedFileId, touchCachedFile } from './file-cache.mjs';

function safeString(v) {
  return v == null ? '' : String(v);
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(2)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function createOpenAIClient(apiKey) {
  return new OpenAI({ apiKey });
}

function formatAttachmentsList({ uploaded, cached, urlFallbacks }) {
  const parts = [];

  if (uploaded.length || cached.length) {
    for (const u of uploaded) parts.push(`- ${u.filename} (OpenAI file_id: ${u.openaiFileId})`);
    for (const c of cached) parts.push(`- ${c.filename} (OpenAI file_id: ${c.openaiFileId}) [cached]`);
  } else {
    parts.push('- (none uploaded)');
  }

  if (urlFallbacks.length) {
    parts.push('');
    parts.push('Files that failed upload (URL fallback):');
    for (const u of urlFallbacks) {
      parts.push(
        `- ${u.filename} (upload error: ${u.uploadError})${u.url ? ` URL: ${u.url}` : ''}`,
      );
    }
  }

  return parts.join('\n');
}

async function uploadOne(openai, attachment) {
  if (!attachment?.localPath || !fs.existsSync(attachment.localPath)) {
    throw new Error(`Missing localPath or file not found: ${safeString(attachment?.localPath)}`);
  }

  const fileObj = await openai.files.create({
    file: fs.createReadStream(attachment.localPath),
    purpose: 'user_data',
  });

  return String(fileObj.id);
}

/**
 * Uploads (or reuses cached) attachments for OpenAI Code Interpreter.
 * Returns:
 *  - fileIds: string[]
 *  - attachmentsListText: string (for including in prompts)
 */
export async function prepareOpenAIFiles({ openai, attachments, state, maxUploadBytes }) {
  const uploaded = [];
  const cached = [];
  const urlFallbacks = [];
  const skippedLarge = [];

  const fileIds = [];

  for (const a of attachments || []) {
    const sha = a?.lastHash ? String(a.lastHash) : null;
    const filename = safeString(a?.filename);

    // Prefer cache by sha256
    if (sha) {
      const cachedId = getCachedFileId(state, sha);
      if (cachedId) {
        touchCachedFile(state, sha);
        cached.push({ ...a, filename, openaiFileId: cachedId });
        fileIds.push(cachedId);
        continue;
      }
    }

    // Enforce max single-file upload size to OpenAI (your requirement)
    // If it's too large, do NOT upload; just provide URL fallback.
    if (maxUploadBytes && a?.localPath && fs.existsSync(a.localPath)) {
      try {
        const st = await fs.promises.stat(a.localPath);
        if (st?.size != null && st.size > maxUploadBytes) {
          const err =
            `Skipped (too large for OpenAI upload). ` +
            `Size: ${formatBytes(st.size)}. Limit: ${formatBytes(maxUploadBytes)}.`;
          skippedLarge.push({ ...a, filename, size: st.size, maxUploadBytes });
          urlFallbacks.push({
            ...a,
            filename,
            uploadError: err,
            url: a?.url || null,
          });
          continue;
        }
      } catch (_) {
        // If stat fails, fall through and let upload attempt throw a clearer error.
      }
    }

    // Upload now
    try {
      const id = await uploadOne(openai, a);
      uploaded.push({ ...a, filename, openaiFileId: id });
      fileIds.push(id);

      if (sha) cacheFileId(state, sha, { openaiFileId: id, filename });
    } catch (e) {
      urlFallbacks.push({
        ...a,
        filename,
        uploadError: safeString(e?.message || e),
        url: a?.url || null,
      });
    }
  }

  return {
    fileIds,
    uploaded,
    cached,
    urlFallbacks,
    skippedLarge,
    attachmentsListText: formatAttachmentsList({ uploaded, cached, urlFallbacks }),
  };
}

export function buildSolvePrompt({ challenge, attachmentsListText }) {
  return (
    `${buildMarkerMessage(challenge)}\n` +
    `Attachments:\n${attachmentsListText}\n\n` +
    `Task:\n` +
    `Solve this challenge. If files are provided, analyze them.\n` +
    `Return: (1) key observations, (2) solution steps, (3) final answer/flag if applicable.\n`
  );
}

export function buildFollowupPrompt({ userMessage }) {
  return (
    `Follow-up question from teammate:\n` +
    `${safeString(userMessage).trim()}\n\n` +
    `Answer with clear steps, and reference prior work if relevant.`
  );
}

function extractOutputText(resp) {
  if (!resp) return '(no response)';
  if (typeof resp.output_text === 'string' && resp.output_text.trim()) return resp.output_text;

  // Best-effort fallback (structure can vary)
  try {
    const out = resp.output;
    if (Array.isArray(out)) {
      const texts = [];
      for (const item of out) {
        const content = item?.content;
        if (Array.isArray(content)) {
          for (const c of content) {
            if (typeof c?.text === 'string') texts.push(c.text);
            if (typeof c?.output_text === 'string') texts.push(c.output_text);
          }
        }
      }
      const joined = texts.join('\n').trim();
      if (joined) return joined;
    }
  } catch (_) {}

  return '(no output_text returned)';
}

export async function runOpenAIResponse({
  openai,
  model,
  fileIds,
  instructions,
  input,
  previousResponseId,
}) {
  const wantsCI = modelSupportsCodeInterpreter(model);

  const tools = wantsCI ? [codeInterpreterToolConfig({ fileIds })] : [];
  const payload = buildResponsesPayload({
    model,
    instructions,
    input,
    previousResponseId,
    tools,
  });

  try {
    const resp = await openai.responses.create(payload);
    console.log(resp)
    return {
      responseId: resp?.id ? String(resp.id) : null,
      text: extractOutputText(resp),
    };
  } catch (e) {
    // Safety fallback: if the model rejects Code Interpreter, retry once without tools.
    if (tools.length && isToolNotSupportedError(e)) {
      const resp = await openai.responses.create(
        buildResponsesPayload({ model, instructions, input, previousResponseId, tools: [] }),
      );
      return {
        responseId: resp?.id ? String(resp.id) : null,
        text: extractOutputText(resp),
      };
    }
    throw e;
  }
}

export function defaultInstructions() {
  return (
    'You are a helpful CTF teammate. Be concise, correct, and explain reasoning clearly. ' +
    'If something is missing, say exactly what you need.'
  );
}

/**
 * Model feature gate for the Code Interpreter tool.
 *
 * Per the model docs, `gpt-5.2` supports Code Interpreter while `gpt-5.2-pro` does not.
 * Keep this centralized so callers (and fallbacks) behave consistently.
 */
export function modelSupportsCodeInterpreter(model) {
  const m = String(model || '').trim().toLowerCase();
  if (!m) return false;
  if (m === 'gpt-5.2') return true;
  if (m === 'gpt-5.2-pro') return false;
  // Default conservative: unknown models -> no CI.
  return false;
}

function isToolNotSupportedError(err) {
  const msg = String(err?.message || err || '');
  return /tool\s+'?code_interpreter'?\s+is\s+not\s+supported/i.test(msg);
}

export function codeInterpreterToolConfig({ fileIds }) {
  return {
    type: 'code_interpreter',
    container: {
      type: 'auto',
      memory_limit: '4g',
      ...(fileIds?.length ? { file_ids: fileIds } : {}),
    },
  };
}

function buildResponsesPayload({ model, instructions, input, previousResponseId, tools }) {
  return {
    model,
    ...(tools?.length ? { tools } : {}),
    instructions,
    input,
    ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
  };
}
