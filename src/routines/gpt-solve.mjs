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
} from '../lib/gptsolve/session-store.mjs';
import { GPT_SOLVE_DEFAULT_MODEL, normalizeGptSolveModel } from '../lib/gptsolve/models.mjs';
import {
  buildSolvePrompt,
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

function parseSolveModelArg(messageContent) {
  const rest = extractArgs(messageContent, '/gpt_solve');
  if (!rest) return { model: GPT_SOLVE_DEFAULT_MODEL, extra: [] };

  const parts = rest.split(/\s+/).filter(Boolean);
  if (!parts.length) return { model: GPT_SOLVE_DEFAULT_MODEL, extra: [] };

  const maybe = normalizeGptSolveModel(parts[0]);
  if (!maybe) return { model: null, extra: parts };

  return { model: maybe, extra: parts.slice(1) };
}

export async function gptSolve({ message, config, state }) {
  if (!message.guild) {
    await message.reply('❌ Use /gpt_solve inside a server.');
    return;
  }

  // Routine does guild filtering (router stays dumb)
  if (config.discord.guildId && message.guild.id !== config.discord.guildId) {
    await message.reply('❌ This bot is not configured for this server.');
    return;
  }

  if (!config.openai.apiKey) {
    await message.reply('❌ Missing OPENAI_API_KEY config.');
    return;
  }

  // Must be used inside a thread
  const thread = message.channel?.isThread?.() ? message.channel : null;
  if (!thread) {
    await message.reply('Use /gpt_solve inside the challenge thread.');
    return;
  }

  // Parse optional model arg
  const parsed = parseSolveModelArg(message.content);
  if (!parsed.model) {
    await message.reply(
      '❌ Unknown model argument.\n' +
        'Usage: `/gpt_solve [gpt-5.2|gpt-5.2-pro]`',
    );
    return;
  }
  if (parsed.extra.length) {
    await message.reply('❌ Too many arguments. Usage: `/gpt_solve [gpt-5.2|gpt-5.2-pro]`');
    return;
  }
  const chosenModel = parsed.model;
  if (chosenModel=="gpt-5.2-pro") {
    await message.reply('❌ Unfortunately, we have disabled GPT-5.2-Pro after evaluating its cost-to-performance efficiency and determining that it does not provide sufficient value relative to its operational expense. Additionally, the model currently lacks Code Interpreter support, which means file upload functionality is not available.');
    return;
  }

  if (isInFlight(thread.id)) {
    await message.reply('Already solving in this thread—wait for the current run to finish.');
    return;
  }
  setInFlight(thread.id, true);

  try {
    const openai = createOpenAIClient(config.openai.apiKey);

    await message.reply('🔎 Looking for challenge marker (pinned first, then recent messages)...');

    const markerMsg = await findChallengeMarkerMessage(thread);
    if (!markerMsg) {
      await message.reply('❌ Could not find a pinned/recent message containing "Challenge ID: ...".');
      return;
    }

    const markerText = getMessageText(markerMsg);
    const challenge = parseMarkerChallengeDetails(markerText);

    const hadPrev = !!getThreadSession(state, thread.id);

    // Reset session context for this thread (fresh solve)
    startThreadSession(state, thread.id, {
      challengeId: challenge.id,
      model: chosenModel,
    });

    const attachments = getAttachmentsFromState(state, challenge.id);

    await message.reply(
      `✅ Parsed challenge **${challenge.id}** (${challenge.category}). ` +
        `Found **${attachments.length}** attachment(s) in state file.\n` +
        `Model: **${chosenModel}**.\n` +
        `${hadPrev ? '♻️ I reset the previous saved context for this thread.\n' : ''}` +
        `I will store context so you can use **/gpt_solve_followup <message>** after this run.`,
    );

    // Upload (or reuse cached) files
    const prep = await prepareOpenAIFiles({
      openai,
      attachments,
      state,
      maxUploadBytes: config?.limits?.openaiMaxUploadBytes,
    });

    if (Array.isArray(prep.skippedLarge) && prep.skippedLarge.length) {
      const names = prep.skippedLarge
        .map((f) => f?.filename)
        .filter(Boolean)
        .slice(0, 10)
        .join(', ');

      await message.reply(
        `⚠️ Skipped uploading **${prep.skippedLarge.length}** file(s) to OpenAI because they exceed the ` +
          `single-file limit (50MB). ` +
          (names ? `Examples: ${names}` : ''),
      );
    }

    const userPrompt = buildSolvePrompt({ challenge, attachmentsListText: prep.attachmentsListText });

    // gpt-5.2-pro does NOT support Code Interpreter.
    // If the user selected a model without CI support and we have attachments,
    // we run a lightweight analysis pass with gpt-5.2 (CI) first, then use the
    // chosen model to craft the final solution.
    let finalModel = chosenModel;
    let finalUserPrompt = userPrompt;
    let result;

    const chosenSupportsCI = modelSupportsCodeInterpreter(chosenModel);
    const hasFiles = Array.isArray(prep.fileIds) && prep.fileIds.length > 0;

    if (!chosenSupportsCI && hasFiles) {
      const ciModel = 'gpt-5.2';
      await message.reply(
        `ℹ️ Model **${chosenModel}** does not support Code Interpreter. ` +
          `I will analyze the attachment(s) using **${ciModel}** (Code Interpreter) first, ` +
          `then write the final solution using **${chosenModel}**.`,
      );

      const analysisPrompt =
        userPrompt +
        `\n\n` +
        `Extra instructions:\n` +
        `- Use the **python tool** to inspect the uploaded file(s).\n` +
        `- Output a concise **analysis memo**: file types, extracted strings, decoded artifacts, and likely solve path.\n` +
        `- Do NOT write the full final solution; just the memo.`;

      const analysis = await runOpenAIResponse({
        openai,
        model: ciModel,
        fileIds: prep.fileIds,
        instructions: defaultInstructions(),
        input: [
          {
            role: 'user',
            content: [{ type: 'input_text', text: analysisPrompt }],
          },
        ],
      });

      finalUserPrompt =
        userPrompt +
        `\n\n---\n` +
        `Attachment analysis memo (from python tool):\n` +
        `${analysis.text}\n` +
        `---\n` +
        `Now write the final solution. Include: (1) key observations, (2) solution steps, (3) final answer/flag if applicable.`;

      result = await runOpenAIResponse({
        openai,
        model: finalModel,
        // No Code Interpreter on the final model; the memo is included as text above.
        fileIds: [],
        instructions: defaultInstructions(),
        input: [
          {
            role: 'user',
            content: [{ type: 'input_text', text: finalUserPrompt }],
          },
        ],
      });
    } else {
      result = await runOpenAIResponse({
        openai,
        model: finalModel,
        fileIds: prep.fileIds,
        instructions: defaultInstructions(),
        input: [
          {
            role: 'user',
            content: [{ type: 'input_text', text: userPrompt }],
          },
        ],
      });
    }

    // Persist context for follow-ups
    const limits = {
      maxHistoryEntries: config?.openai?.context?.maxHistoryEntries,
      maxCharsPerEntry: config?.openai?.context?.maxCharsPerEntry,
    };

    appendHistoryMany(
      state,
      thread.id,
      [
        { role: 'user', text: finalUserPrompt },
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

    await withRetry(
      () =>
        thread.send(
          `\n🧠 Context saved. Ask a follow-up with: \`/gpt_solve_followup <your question>\``,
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
