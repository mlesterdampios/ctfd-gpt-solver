import { sleep, withRetry } from '../utils/retry.mjs';

/**
 * Best-effort: unarchive + join the thread so we can send/edit.
 */
export async function ensureThreadWritable(thread) {
  try {
    if (thread?.archived) {
      await withRetry(() => thread.setArchived(false));
    }
  } catch (_) {}

  try {
    if (typeof thread?.join === 'function' && !thread.joined) {
      await withRetry(() => thread.join());
    }
  } catch (_) {}
}

/**
 * Fetch all threads from a text channel (active + archived).
 * Supports official discord.js and "selfbot" variants.
 */
export async function getAllThreadsInChannel(textChannel) {
  const seen = new Map();

  // ---------- Official discord.js path ----------
  // Active
  try {
    const active = await withRetry(() => textChannel.threads.fetchActive());
    for (const t of active.threads.values()) {
      seen.set(t.id, t);
    }
  } catch (_) {
    // ignore, fall through to other methods
  }

  // Archived (public + private)
  const archivedTypes = ['public', 'private'];
  for (const type of archivedTypes) {
    let before = undefined;
    for (let page = 0; page < 50; page++) {
      try {
        const fetched = await withRetry(() =>
          textChannel.threads.fetchArchived({ type, limit: 100, before }),
        );
        for (const t of fetched.threads.values()) {
          seen.set(t.id, t);
        }
        if (!fetched.hasMore || fetched.threads.size === 0) break;
        before = fetched.threads.last()?.id;
        await sleep(350);
      } catch (_) {
        break;
      }
    }
  }

  // If official methods worked, we're done.
  if (seen.size) return Array.from(seen.values());

  // ---------- Selfbot / custom manager path (legacy thread manager variants) ----------
  // Fetch all threads from a text channel (active + archived) using v13 selfbot manager.
  // IMPORTANT: limit must be <= 25
  for (const archived of [false, true]) {
    let offset = 0;

    while (true) {
      const fetched = await withRetry(() =>
        textChannel.threads.fetchActive(true, {
          archived,
          limit: 25,
          offset,
          sortBy: 'last_message_time',
          sortOrder: 'desc',
        }),
      );

      for (const t of fetched.threads.values()) {
        seen.set(t.id, t);
      }

      offset += fetched.threads.size;

      if (!fetched.hasMore || fetched.threads.size === 0) break;

      await sleep(350);
    }
  }

  return Array.from(seen.values());
}
