import 'dotenv/config';
import { Client, Intents } from 'discord.js-selfbot-v13';
import { loadConfig } from './lib/config.mjs';
import { JsonStateStore } from './lib/state/state-store.mjs';
import { loadCommandModules, buildCommandRegistry } from './lib/command-loader.mjs';
import { isAllowedCommandScope } from './lib/discord/scope.mjs';

async function main() {
  const config = loadConfig();

  const state = new JsonStateStore(config.paths.stateFile);
  await state.load();

  // Ensure state file exists (atomic)
  await state.save();

  const client = new Client({
    intents: [
      Intents.FLAGS.GUILDS,
      Intents.FLAGS.GUILD_MESSAGES,
      // Note: Message Content is a privileged intent configured in the Discord Developer Portal.
    ],
  });

  const modules = await loadCommandModules(new URL('./commands/', import.meta.url));
  const registry = buildCommandRegistry(modules);

  client.once('ready', () => {
    console.log(`Logged in as ${client.user.tag}`);
    console.log(`Loaded commands: ${Array.from(registry.keys()).join(', ') || '(none)'}`);
    console.log(`State file: ${config.paths.stateFile}`);
  });

  client.on('messageCreate', async (message) => {
    try {
      if (!message?.content) return;
      if (message.author?.bot) return;

      const content = String(message.content).trim();
      if (!content) return;

      const [cmd] = content.split(/\s+/);
      const entry = registry.get(cmd);
      if (!entry) return;

      // Global scope filter: only respond in the configured guild + category
      if (!(await isAllowedCommandScope({ message, config }))) return;

      await entry.execute({ client, message, config, state });

      // Commands can modify state; let them decide when to save.
    } catch (e) {
      console.error('[bot] Unhandled error in messageCreate:', e);
      try {
        await message.reply(`❌ Unhandled error: ${String(e?.message || e).slice(0, 1800)}`);
      } catch (_) {}
    }
  });

  await client.login(config.discord.token);
}

main().catch((e) => {
  console.error('Fatal error:', e);
  process.exitCode = 1;
});
