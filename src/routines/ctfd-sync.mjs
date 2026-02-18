import { fetchChallengesList, fetchChallengeDetails } from '../lib/ctfd/api.mjs';
import { syncChallengeFiles } from '../lib/ctfd/files.mjs';
import { toDiscordChannelName, toDiscordThreadName, normalizeKey } from '../lib/discord/names.mjs';
import {
  buildMarkerMessage,
  ensureMarkerMessage,
  findChallengeMarkerMessage,
  parseChallengeIdFromText,
  getMessageText,
} from '../lib/discord/challenge-marker.mjs';
import { ensureThreadWritable, getAllThreadsInChannel } from '../lib/discord/threads.mjs';
import { sameContent, toReadableText, sha256Hex } from '../lib/utils/text.mjs';
import { sleep, withRetry } from '../lib/utils/retry.mjs';

const inFlightByGuild = new Map();

async function fetchThreadById(guild, threadId) {
  try {
    const ch = await withRetry(() => guild.channels.fetch(threadId));
    if (!ch) return null;
    // In discord.js v13, threads have isThread() method
    if (typeof ch.isThread === 'function' && ch.isThread()) return ch;
    // Selfbot forks might not have isThread; check type contains THREAD
    if (String(ch.type || '').includes('THREAD')) return ch;
    return null;
  } catch (_) {
    return null;
  }
}

function shouldKeepSolvedPrefix(threadName, desiredThreadName) {
  const base = String(desiredThreadName);
  const n = String(threadName);
  return n === `✅ ${base}` || n === `✅${base}`;
}

async function renameThreadIfNeeded(thread, desiredThreadName) {
  const base = String(desiredThreadName);

  // If someone already solved it and prefixed "✅ ", keep it.
  if (thread.name === `✅ ${base}`) return { renamed: false };

  // Fix minor formatting: "✅name" -> "✅ name"
  if (thread.name === `✅${base}`) {
    try {
      await ensureThreadWritable(thread);
      await withRetry(() => thread.setName(`✅ ${base}`));
      return { renamed: true };
    } catch (_) {
      return { renamed: false };
    }
  }

  // Otherwise keep exact match
  if (thread.name !== base) {
    try {
      await ensureThreadWritable(thread);
      await withRetry(() => thread.setName(base));
      return { renamed: true };
    } catch (_) {
      return { renamed: false };
    }
  }

  return { renamed: false };
}

async function resolveThreadForChallenge({
  guild,
  categoryChannel,
  threadsByNameKey,
  threadByChallengeId,
  state,
  desiredThreadName,
  challengeId,
}) {
  const challengesNs = state.ns(['ctfd', 'challenges']);
  const st = challengesNs[challengeId] || null;

  // 1) Try state (fast)
  if (st?.threadId) {
    const t = await fetchThreadById(guild, st.threadId);
    if (t) {
      // If parent mismatch, treat as "found but wrong place" and fallback.
      const parentId = t.parentId || t.parent?.id;
      if (parentId && parentId !== categoryChannel.id) {
        // fallback
      } else {
        return { thread: t, from: 'state' };
      }
    }
  }

  // 2) Fast-ish adoption path: full-thread scan mapping (built once per category)
  if (threadByChallengeId?.has(String(challengeId))) {
    const hit = threadByChallengeId.get(String(challengeId));
    if (hit?.thread) return { thread: hit.thread, markerMessageId: hit.markerMessageId || null, from: 'scan' };
  }

  // 3) Fallback: match by name (then confirm by marker message)
  const nameKey = normalizeKey(desiredThreadName);
  const candidates = threadsByNameKey.get(nameKey) || [];

  let adoptNameNoMarker = null;

  for (const cand of candidates) {
    const marker = await findChallengeMarkerMessage(cand);
    if (marker) {
      const cid = parseChallengeIdFromText(getMessageText(marker));
      if (cid === String(challengeId)) {
        return { thread: cand, from: 'name+marker' };
      }
    } else {
      // Keep one no-marker thread as a last resort.
      if (!adoptNameNoMarker) adoptNameNoMarker = cand;
    }
    await sleep(120);
  }

  if (adoptNameNoMarker) {
    return { thread: adoptNameNoMarker, from: 'name-only' };
  }

  // 4) Create
  const created = await withRetry(() =>
    categoryChannel.threads.create({
      name: desiredThreadName,
    }),
  );

  // Keep index warm
  const k = normalizeKey(created.name);
  if (!threadsByNameKey.has(k)) threadsByNameKey.set(k, []);
  threadsByNameKey.get(k).push(created);

  return { thread: created, markerMessageId: null, from: 'created' };
}

export async function syncCtfdChallenges({ client, message, config, state }) {
  if (!message.guild) {
    await message.reply('❌ This command must be used inside a Discord server.');
    return;
  }

  // Let the routine do the guild filtering (as requested)
  if (config.discord.guildId && message.guild.id !== config.discord.guildId) {
    await message.reply('❌ This bot is not configured for this server.');
    return;
  }

  if (!config.discord.parentCategoryId) {
    await message.reply('❌ Missing DISCORD_CATEGORY_ID / discord.parentCategoryId config.');
    return;
  }

  if (!config.ctfd.baseUrl) {
    await message.reply('❌ Missing CTFD_BASE_URL / ctfd.baseUrl config.');
    return;
  }

  const lockKey = message.guild.id;
  if (inFlightByGuild.get(lockKey)) {
    await message.reply('⏳ Already running /pull_challenges for this server.');
    return;
  }
  inFlightByGuild.set(lockKey, true);

  const args = String(message.content || '').trim().split(/\s+/).slice(1);
  const forceRescan = args.includes('--rescan') || args.includes('-r');

  const startedAt = Date.now();

  let statusMsg = null;
  try {
    statusMsg = await message.reply('🔄 Pulling challenges from CTFd…');

    const guild = await client.guilds.fetch(message.guild.id);

    // Populate cache
    await withRetry(() => guild.channels.fetch());

    const parentCategory = guild.channels.cache.get(config.discord.parentCategoryId);
    if (!parentCategory || parentCategory.type !== 'GUILD_CATEGORY') {
      await message.reply('❌ Invalid parent category ID (not found / not a category).');
      return;
    }

    const challenges = await fetchChallengesList(config);

    // Group by category
    const categories = {};
    for (const ch of challenges) {
      const categoryName = ch.category || 'Uncategorized';
      if (!categories[categoryName]) categories[categoryName] = [];
      categories[categoryName].push(ch);
    }

    const challengesNs = state.ns(['ctfd', 'challenges']);

    let createdThreads = 0;
    let adoptedThreads = 0;
    let updatedMarker = 0;
    let renamedThreads = 0;
    let downloadedFiles = 0;
    let uploadedFiles = 0;

    for (const [categoryName, challengesList] of Object.entries(categories)) {
      const channelName = toDiscordChannelName(categoryName);

      let categoryChannel = guild.channels.cache.find(
        (ch) =>
          ch.type === 'GUILD_TEXT' &&
          ch.parentId === config.discord.parentCategoryId &&
          ch.name === channelName,
      );

      if (!categoryChannel) {
        categoryChannel = await withRetry(() =>
          guild.channels.create(channelName, {
            type: 'GUILD_TEXT',
            parent: config.discord.parentCategoryId,
          }),
        );
      }

      // Build a name index for existing threads in this channel
      const allThreads = await getAllThreadsInChannel(categoryChannel);
      const threadsByNameKey = new Map();
      for (const t of allThreads) {
        const key = normalizeKey(t.name);
        if (!threadsByNameKey.has(key)) threadsByNameKey.set(key, []);
        threadsByNameKey.get(key).push(t);
      }

      // Optional: scan ALL threads once to map Challenge ID -> thread.
      // This is mainly useful on first run (state file empty) to avoid creating duplicates.
      const threadByChallengeId = new Map();
      const knownCount = challengesList.filter((c) => challengesNs[String(c.id)]?.threadId).length;
      const shouldScan = forceRescan || knownCount !== challengesList.length;

      if (shouldScan && allThreads.length) {
        for (const t of allThreads) {
          try {
            const marker = await findChallengeMarkerMessage(t);
            if (!marker) continue;
            const cid = parseChallengeIdFromText(getMessageText(marker));
            if (!cid) continue;
            if (!threadByChallengeId.has(cid)) {
              threadByChallengeId.set(cid, { thread: t, markerMessageId: marker.id });
            }
          } catch (_) {
            // ignore
          }
          await sleep(120);
        }
      }

      for (const challenge of challengesList) {
        const challengeId = String(challenge.id);

        let challengeDetails;
        try {
          challengeDetails = await fetchChallengeDetails(config, challengeId);
        } catch (e) {
          console.warn(`[ctfd] Failed to fetch details for challenge ${challengeId}:`, e);
          continue;
        }

        const desiredThreadName = toDiscordThreadName(challengeDetails.name);

        const { thread, from, markerMessageId: scannedMarkerId } = await resolveThreadForChallenge({
          guild,
          categoryChannel,
          threadsByNameKey,
          threadByChallengeId,
          state,
          desiredThreadName,
          challengeId,
        });

        if (from === 'created') createdThreads++;
        else if (from !== 'state') adoptedThreads++;

        // Ensure marker message
        const messageContent = buildMarkerMessage(challengeDetails);

        let markerMessage = null;
        const st = challengesNs[challengeId] || {};

        // Fast path: fetch marker by ID if we have it
        if (st.markerMessageId) {
          try {
            markerMessage = await withRetry(() => thread.messages.fetch(st.markerMessageId));
          } catch (_) {
            markerMessage = null;
          }
        }

        // Next best: if we found a marker during the category scan
        if (!markerMessage && scannedMarkerId) {
          try {
            markerMessage = await withRetry(() => thread.messages.fetch(scannedMarkerId));
          } catch (_) {
            markerMessage = null;
          }
        }

        if (!markerMessage) {
          markerMessage = await ensureMarkerMessage(thread, messageContent);
        }

        // Keep it pinned
        try {
          await withRetry(() => markerMessage.pin());
        } catch (_) {}

        // Update content if needed
        const existingContent = toReadableText(markerMessage?.content || getMessageText(markerMessage) || '');
        if (!sameContent(existingContent, messageContent)) {
          try {
            await ensureThreadWritable(thread);
            await withRetry(() => markerMessage.edit(messageContent));
            updatedMarker++;
          } catch (_) {
            // ignore
          }
        }

        // Rename thread if needed (keep ✅ solved prefix)
        if (!shouldKeepSolvedPrefix(thread.name, desiredThreadName)) {
          const r = await renameThreadIfNeeded(thread, desiredThreadName);
          if (r.renamed) renamedThreads++;
        } else {
          // keep solved naming; still fix missing space
          await renameThreadIfNeeded(thread, desiredThreadName);
        }

        // Save challenge state
        challengesNs[challengeId] = {
          ...(challengesNs[challengeId] || {}),
          categoryName,
          channelId: categoryChannel.id,
          threadId: thread.id,
          markerMessageId: markerMessage.id,
          lastMessageHash: sha256Hex(messageContent),
          lastThreadName: thread.name,
          lastSyncedAt: new Date().toISOString(),
        };
        state.markDirty();

        // Sync files (download + hash + upload)
        try {
          const { downloaded, uploaded, changed } = await syncChallengeFiles({
            thread,
            challengeDetails,
            categoryName,
            config,
            state,
          });
          downloadedFiles += downloaded;
          uploadedFiles += uploaded;
          if (changed) state.markDirty();
        } catch (e) {
          console.warn(`[ctfd] File sync failed for challenge ${challengeId}:`, e);
        }

        await sleep(200);
      }
    }

    // Persist state once at end (atomic)
    await state.save();

    const tookSec = ((Date.now() - startedAt) / 1000).toFixed(1);
    const summary =
      `✅ Done pulling challenges.\n` +
      `• Created threads: **${createdThreads}**\n` +
      `• Adopted threads: **${adoptedThreads}**\n` +
      `• Updated marker messages: **${updatedMarker}**\n` +
      `• Renamed threads: **${renamedThreads}**\n` +
      `• Downloaded files: **${downloadedFiles}**\n` +
      `• Uploaded new file hashes: **${uploadedFiles}**\n` +
      `• State file: \`${config.paths.stateFile}\`\n` +
      `• Time: **${tookSec}s**`;

    try {
      await statusMsg?.edit(summary);
    } catch (_) {
      await message.reply(summary);
    }
  } finally {
    inFlightByGuild.delete(lockKey);
  }
}
