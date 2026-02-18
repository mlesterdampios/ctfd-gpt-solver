import { withRetry } from '../lib/utils/retry.mjs';
import {
  findChallengeMarkerMessage,
  getMessageText,
  parseMarkerChallengeDetails,
} from '../lib/discord/challenge-marker.mjs';
import { chunkDiscordMessage } from '../lib/discord/chunk.mjs';
import { getAttachmentsFromState } from '../lib/gptsolve/attachments.mjs';
import {
  appendHistoryMany,
  getThreadSession,
  setLastResponseId,
  startThreadSession,
  touchThreadSession,
} from '../lib/gptsolve/session-store.mjs';
import { GPT_SOLVE_DEFAULT_MODEL } from '../lib/gptsolve/models.mjs';
import {
  buildFollowupPrompt,
  createOpenAIClient,
  defaultInstructions,
  modelSupportsCodeInterpreter,
  prepareOpenAIFiles,
  runOpenAIResponse,
} from '../lib/gptsolve/openai-runner.mjs';
import { isInFlight, setInFlight } from '../lib/gptsolve/inflight.mjs';

function extractArgs(messageContent, command) {
  const s = String(messageContent || '').trim();
  if (!s) return '';
  // Escape regex special chars in the command literal
  const re = new RegExp(`^${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  return s.replace(re, '').trim();
}

function looksLikeMissingPrevResponse(err) {
  const msg = String(err?.message || err || '');
  return /previous_response_id/i.test(msg) || /previous response/i.test(msg) || /not\s*found/i.test(msg);
}

export async function gptSolveFollowup({ message, config, state }) {
  if (!message.guild) {
    await message.reply('❌ Use /gpt_solve_followup inside a server.');
    return;
  }

  if (config.discord.guildId && message.guild.id !== config.discord.guildId) {
    await message.reply('❌ This bot is not configured for this server.');
    return;
  }

  if (!config.openai.apiKey) {
    await message.reply('❌ Missing OPENAI_API_KEY config.');
    return;
  }

  const thread = message.channel?.isThread?.() ? message.channel : null;
  if (!thread) {
    await message.reply('Use /gpt_solve_followup inside the challenge thread.');
    return;
  }

  const userMsg = extractArgs(message.content, '/gpt_solve_followup');
  if (!userMsg) {
    await message.reply('Usage: `/gpt_solve_followup <your question>`');
    return;
  }

  if (isInFlight(thread.id)) {
    await message.reply('This thread is busy—wait for the current /gpt_solve run to finish.');
    return;
  }
  setInFlight(thread.id, true);

  try {
    const openai = createOpenAIClient(config.openai.apiKey);

    // We still re-parse marker so we can validate we're in a challenge thread.
    const markerMsg = await findChallengeMarkerMessage(thread);
    if (!markerMsg) {
      await message.reply('❌ Could not find a pinned/recent message containing "Challenge ID: ...".');
      return;
    }

    const challenge = parseMarkerChallengeDetails(getMessageText(markerMsg));

    let session = getThreadSession(state, thread.id);

    // If the session is missing OR belongs to a different challenge, start fresh.
    if (!session) {
      await message.reply('ℹ️ No saved context for this thread yet. Run `/gpt_solve` first.');
      return;
    }

    if (session.challengeId && String(session.challengeId) !== String(challenge.id)) {
      // Something is inconsistent; reset and ask user to solve again.
      startThreadSession(state, thread.id, { challengeId: challenge.id, model: GPT_SOLVE_DEFAULT_MODEL });
      await state.save();
      await message.reply(
        '⚠️ Saved context belongs to a different challenge than the current marker message. ' +
          'I reset the context. Please run `/gpt_solve` again.',
      );
      return;
    }

    // Touch session metadata
    session = touchThreadSession(state, thread.id, { model: session.model || GPT_SOLVE_DEFAULT_MODEL });

    const chosenModel = session.model || GPT_SOLVE_DEFAULT_MODEL;

    // Only prepare/upload files when the chosen model can actually use Code Interpreter.
    // (gpt-5.2-pro does not support CI, so uploading is wasted and can cause confusion.)
    let fileIds = [];
    if (modelSupportsCodeInterpreter(chosenModel)) {
      const attachments = getAttachmentsFromState(state, challenge.id);
      const prep = await prepareOpenAIFiles({
        openai,
        attachments,
        state,
        maxUploadBytes: config?.limits?.openaiMaxUploadBytes,
      });
      fileIds = prep.fileIds;
    }

    const followupPrompt = buildFollowupPrompt({ userMessage: userMsg });

    const instructions = defaultInstructions();

    // Prefer chaining context via previous_response_id.
    let result;
    if (session.lastResponseId) {
      try {
        result = await runOpenAIResponse({
          openai,
          model: chosenModel,
          fileIds,
          instructions,
          previousResponseId: session.lastResponseId,
          input: [
            {
              role: 'user',
              content: [{ type: 'input_text', text: followupPrompt }],
            },
          ],
        });
      } catch (e) {
        if (!looksLikeMissingPrevResponse(e)) throw e;

        // Fallback: replay a compact local history.
        const hist = Array.isArray(session.history) ? session.history : [];
        const input = hist.map((h) => ({
          role: h.role,
          content: [{ type: 'input_text', text: String(h.text || '') }],
        }));
        input.push({ role: 'user', content: [{ type: 'input_text', text: followupPrompt }] });

        result = await runOpenAIResponse({
          openai,
          model: chosenModel,
          fileIds,
          instructions,
          input,
        });
      }
    } else {
      // No previous response id; use local history.
      const hist = Array.isArray(session.history) ? session.history : [];
      const input = hist.map((h) => ({
        role: h.role,
        content: [{ type: 'input_text', text: String(h.text || '') }],
      }));
      input.push({ role: 'user', content: [{ type: 'input_text', text: followupPrompt }] });

      result = await runOpenAIResponse({
        openai,
        model: chosenModel,
        fileIds,
        instructions,
        input,
      });
    }

    const limits = {
      maxHistoryEntries: config?.openai?.context?.maxHistoryEntries,
      maxCharsPerEntry: config?.openai?.context?.maxCharsPerEntry,
    };

    appendHistoryMany(
      state,
      thread.id,
      [
        { role: 'user', text: followupPrompt },
        { role: 'assistant', text: result.text },
      ],
      limits,
    );
    setLastResponseId(state, thread.id, result.responseId);
    await state.save();

    const chunks = chunkDiscordMessage(result.text);
    for (const c of chunks) {
      await withRetry(() => thread.send(c), { retries: 2, baseDelayMs: 400 });
    }

    // Explicitly indicate we updated the stored context (your requirement)
    const newSession = getThreadSession(state, thread.id);
    const histCount = Array.isArray(newSession?.history) ? newSession.history.length : 0;
    await withRetry(
      () =>
        thread.send(
          `\n🧠 Context updated. Model: **${chosenModel}**. Stored history entries: **${histCount}**.`,
        ),
      { retries: 2, baseDelayMs: 400 },
    );
  } catch (e) {
    const msg = e?.stack || e?.message || String(e);
    try {
      await message.reply(`❌ Error:\n\`\`\`\n${msg.slice(0, 1800)}\n\`\`\``);
    } catch (_) {}
  } finally {
    setInFlight(thread.id, false);
  }
}
