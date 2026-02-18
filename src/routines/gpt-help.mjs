import { GPT_SOLVE_ALLOWED_MODELS, GPT_SOLVE_DEFAULT_MODEL } from '../lib/gptsolve/models.mjs';

export async function gptHelp({ message, config } = {}) {
  const lines = [];

  lines.push('**Available commands**');
  lines.push('');

  lines.push('**Scope / where commands work**');
  lines.push('- This bot only responds inside:');
  lines.push(`  - Guild: \`${config?.discord?.guildId || 'DISCORD_GUILD_ID (not set)'}\``);
  lines.push(`  - Category: \`${config?.discord?.parentCategoryId || 'DISCORD_CATEGORY_ID (not set)'}\``);
  lines.push('- Messages outside that guild/category are **ignored**.');
  lines.push('');

  lines.push('**General**');
  lines.push('- `/gpt_help` — show this help');
  lines.push('');

  lines.push('**CTFd → Discord sync**');
  lines.push('- `/pull_challenges [--rescan|-r]`');
  lines.push('  - Pulls challenges from CTFd and syncs them into Discord channels + threads');
  lines.push('  - Creates/updates a pinned “marker” message inside each challenge thread');
  lines.push('  - Downloads challenge files locally and tracks them in the state file');
  lines.push('');

  lines.push('**GPT solve (thread-only)**');
  lines.push(`- /gpt_solve [${GPT_SOLVE_ALLOWED_MODELS.join('|')}]`);
  lines.push(`  - Default model: **${GPT_SOLVE_DEFAULT_MODEL}**`);
  lines.push('  - Runs the solve using the pinned marker message + downloaded challenge files');
  lines.push('  - Resets the saved context for this thread every time you run it');
  lines.push(
    '  - Note: **gpt-5.2-pro** does **not** support the Code Interpreter tool. ' +
      'If attachments exist, the bot will first analyze them with **gpt-5.2** (Code Interpreter), ' +
      'then write the final solution with **gpt-5.2-pro**.',
  );
  lines.push('');

  lines.push('- `/gpt_solve_followup <message>`');
  lines.push('  - Continues from the last `/gpt_solve` run in the same thread');
  lines.push('  - Uses the same model chosen in `/gpt_solve` for all followups');
  lines.push('  - Updates and saves context after each followup');
  lines.push('');

  lines.push('**Notes / limits**');
  lines.push('- `/gpt_solve` and `/gpt_solve_followup` must be used inside a challenge thread.');
  lines.push('- Single-file upload limit to OpenAI: 50MB (configurable via OPENAI_MAX_UPLOAD_BYTES).');
  lines.push('');
  
  lines.push('**Known Issue(s)**');
  lines.push('- If there is a context and the challenge is updated. It does not automatically reset the context.');

  if (config?.paths?.stateFile) {
    lines.push('- State file: `' + config.paths.stateFile + '`');
  }

  await message.reply(lines.join('\n'));
}
