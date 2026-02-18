import fs from 'fs';
import path from 'path';

function readJsonIfExists(filePath) {
  try {
    if (!filePath) return null;
    const abs = path.isAbsolute(filePath) ? filePath : path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(abs)) return null;
    const raw = fs.readFileSync(abs, 'utf8');
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`Failed to read config JSON: ${filePath}: ${e.message}`);
  }
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig() {
  const configPath = process.env.BOT_CONFIG_PATH || './config/bot.config.json';
  const fileCfg = readJsonIfExists(configPath) || {};

  const config = {
    discord: {
      token: process.env.DISCORD_TOKEN || fileCfg?.discord?.token,
      guildId: process.env.DISCORD_GUILD_ID || process.env.DISCORD_SERVER || fileCfg?.discord?.guildId,
      parentCategoryId: process.env.DISCORD_CATEGORY_ID || fileCfg?.discord?.parentCategoryId,
    },
    ctfd: {
      baseUrl: process.env.CTFD_BASE_URL || fileCfg?.ctfd?.baseUrl,
      // Preferred: API token. Fallback: cookie+csrf.
      apiToken: process.env.CTFD_API_TOKEN || fileCfg?.ctfd?.apiToken,
      cookie: process.env.CTFD_COOKIE || fileCfg?.ctfd?.cookie,
      csrfToken: process.env.CTFD_CSRF_TOKEN || fileCfg?.ctfd?.csrfToken,
    },
    openai: {
      apiKey: process.env.OPENAI_API_KEY || fileCfg?.openai?.apiKey,
      model: process.env.OPENAI_MODEL || fileCfg?.openai?.model || 'gpt-5.2',
      context: {
        // How much chat history we persist to the local state file per thread.
        // (OpenAI context chaining uses previous_response_id, but we still keep a local audit trail.)
        maxHistoryEntries: num(
          process.env.OPENAI_CONTEXT_MAX_HISTORY_ENTRIES ?? fileCfg?.openai?.context?.maxHistoryEntries,
          20,
        ),
        maxCharsPerEntry: num(
          process.env.OPENAI_CONTEXT_MAX_CHARS_PER_ENTRY ?? fileCfg?.openai?.context?.maxCharsPerEntry,
          6000,
        ),
      },
    },
    paths: {
      stateFile: process.env.STATE_FILE || fileCfg?.paths?.stateFile || './state/bot-state.json',
      challengeFilesDir:
        process.env.CHALLENGE_FILES_DIR || fileCfg?.paths?.challengeFilesDir || './challenge_files',
    },
    limits: {
      discordMaxAttachBytes: num(
        process.env.DISCORD_MAX_ATTACH_BYTES ?? fileCfg?.limits?.discordMaxAttachBytes,
        10 * 1024 * 1024,
      ),
      // Max size for a single file upload to OpenAI.
      // Default: 50MB (your requirement)
      openaiMaxUploadBytes: num(
        process.env.OPENAI_MAX_UPLOAD_BYTES ?? fileCfg?.limits?.openaiMaxUploadBytes,
        50 * 1024 * 1024,
      ),
    },
    __meta: {
      configPath,
    },
  };

  // Normalize paths to absolute.
  config.paths.stateFile = path.isAbsolute(config.paths.stateFile)
    ? config.paths.stateFile
    : path.resolve(process.cwd(), config.paths.stateFile);

  config.paths.challengeFilesDir = path.isAbsolute(config.paths.challengeFilesDir)
    ? config.paths.challengeFilesDir
    : path.resolve(process.cwd(), config.paths.challengeFilesDir);

  // Required settings
  if (!config.discord.token) throw new Error('Missing DISCORD_TOKEN (env) or discord.token (config).');

  // For safety: this bot is intended to run in ONE guild only.
  if (!config.discord.guildId) {
    throw new Error('Missing DISCORD_GUILD_ID (env) or discord.guildId (config).');
  }

  // For safety: only respond inside channels/threads under ONE category.
  if (!config.discord.parentCategoryId) {
    throw new Error('Missing DISCORD_CATEGORY_ID (env) or discord.parentCategoryId (config).');
  }

  // ctfd baseUrl is required only for /pull_challenges
  if (!config.ctfd.baseUrl) {
    console.warn('[config] CTFD_BASE_URL not set. /pull_challenges will not work until configured.');
  }

  // openai api key required only for /gpt_solve
  if (!config.openai.apiKey) {
    console.warn('[config] OPENAI_API_KEY not set. /gpt_solve will not work until configured.');
  }

  return config;
}