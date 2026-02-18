// src/lib/discord/scope.mjs
//
// Global command scope restrictions:
// - Only respond within a specific guild (DISCORD_GUILD_ID)
// - Only respond within channels/threads under a specific category (DISCORD_CATEGORY_ID)
//
// IMPORTANT: This module intentionally does NOT reply to users.
// Callers should simply ignore messages that are out of scope.

async function safeFetchChannel(guild, channelId) {
  if (!guild || !channelId) return null;
  try {
    return await guild.channels.fetch(channelId);
  } catch (_) {
    return null;
  }
}

export async function isMessageInAllowedGuild(message, allowedGuildId) {
  if (!allowedGuildId) return true;
  const gid = message?.guild?.id || null;
  return Boolean(gid && gid === allowedGuildId);
}

export async function isMessageInAllowedCategory(message, allowedCategoryId) {
  if (!allowedCategoryId) return true;

  const guild = message?.guild;
  const ch = message?.channel;

  if (!guild || !ch) return false;

  // Threads: category is determined by their parent channel's parentId.
  const isThread = typeof ch.isThread === 'function' ? ch.isThread() : String(ch.type || '').includes('THREAD');

  if (isThread) {
    const parentId = ch.parentId || ch.parent?.id || null;
    const parent = ch.parent || (await safeFetchChannel(guild, parentId));
    const categoryId = parent?.parentId || parent?.parent?.id || null;
    return Boolean(categoryId && categoryId === allowedCategoryId);
  }

  // Normal guild channels: category is channel.parentId
  const categoryId = ch.parentId || ch.parent?.id || null;
  return Boolean(categoryId && categoryId === allowedCategoryId);
}

export async function isAllowedCommandScope({ message, config } = {}) {
  const allowedGuildId = config?.discord?.guildId || null;
  const allowedCategoryId = config?.discord?.parentCategoryId || null;

  const okGuild = await isMessageInAllowedGuild(message, allowedGuildId);
  if (!okGuild) return false;

  const okCategory = await isMessageInAllowedCategory(message, allowedCategoryId);
  if (!okCategory) return false;

  return true;
}
