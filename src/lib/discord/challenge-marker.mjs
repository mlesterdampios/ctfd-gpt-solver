import { toReadableText } from '../utils/text.mjs';
import { withRetry } from '../utils/retry.mjs';
import { ensureThreadWritable } from './threads.mjs';

/**
 * Discord sometimes returns empty content for embed-only messages.
 * This normalizes a message into text we can parse (content + embed text).
 */
export function getMessageText(m) {
  const content = (m?.content ?? '').trim();
  if (content) return content;

  const embed = m?.embeds?.[0];
  if (embed?.description?.trim()) return embed.description.trim();

  if (embed?.fields?.length) {
    return embed.fields
      .map((f) => `${f.name}: ${f.value}`)
      .join('\n')
      .trim();
  }

  return '';
}

export function parseChallengeIdFromText(text) {
  if (!text) return null;
  const cleaned = String(text)
    .replace(/\r/g, '')
    .replace(/\*\*/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .trim();

  // Accept: "Challenge ID: 123" anywhere
  const m = cleaned.match(/Challenge\s*ID\s*:\s*(\d+)/i);
  return m ? String(m[1]) : null;
}

/**
 * Parses marker message into:
 * { id, category, name, description (multi-line), value }
 */
export function parseMarkerChallengeDetails(text) {
  const cleaned = String(text || '')
    .replace(/\r/g, '')
    .replace(/\*\*/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .trim();

  const pickLine = (label) => {
    const re = new RegExp(`^\\s*${label}\\s*:\\s*(.+?)\\s*$`, 'im');
    const m = cleaned.match(re);
    return m ? m[1].trim() : '';
  };

  const id = pickLine('Challenge\\s*ID');
  const category = pickLine('Challenge\\s*Category');
  const name = pickLine('Challenge\\s*Name');
  const value = pickLine('Challenge\\s*Points');

  let description = '';
  {
    const reDesc =
      /^(\s*Challenge\s*Description\s*:\s*)([\s\S]*?)(?=^\s*Challenge\s*Points\s*:)/im;
    const m = cleaned.match(reDesc);
    if (m) description = (m[2] || '').trim();
  }

  const details = { id, category, name, description, value };
  const missing = Object.entries(details)
    .filter(([, v]) => !String(v).trim())
    .map(([k]) => k);

  if (missing.length) {
    throw new Error(
      `Marker message missing fields: ${missing.join(', ')}. ` +
        `Parsed from marker text (content/embed).`,
    );
  }
  return details;
}

export function buildMarkerMessage(challengeDetails) {
  const c = challengeDetails || {};
  let messageContent = `**Challenge ID:** ${c.id}\n`;
  messageContent += `**Challenge Category:** ${c.category}\n`;
  messageContent += `**Challenge Name:** ${c.name}\n`;
  messageContent += `**Challenge Description:** ${c.description}\n`;
  messageContent += `**Challenge Points:** ${c.value}\n`;
  return toReadableText(messageContent);
}

export async function findChallengeMarkerMessage(thread) {
  // Prefer pinned
  try {
    const pinned = await withRetry(() => thread.messages.fetchPinned());
    const found = pinned.find((m) => parseChallengeIdFromText(getMessageText(m)) !== null);
    if (found) return found;
  } catch (_) {}

  // Fallback: recent messages
  try {
    const recent = await withRetry(() => thread.messages.fetch({ limit: 50 }));
    const found = recent.find((m) => parseChallengeIdFromText(getMessageText(m)) !== null);
    if (found) return found;
  } catch (_) {}

  return null;
}

/**
 * Ensures a marker message exists in a thread. Returns the marker message.
 * - If one exists: returns it (and tries to pin it)
 * - Else: posts a new one and pins it
 */
export async function ensureMarkerMessage(thread, messageContent) {
  let marker = await findChallengeMarkerMessage(thread);
  if (marker) {
    try {
      await withRetry(() => marker.pin());
    } catch (_) {}
    return marker;
  }

  await ensureThreadWritable(thread);

  const cleanContent = toReadableText(messageContent);
  marker = await withRetry(() => thread.send({ content: cleanContent }));

  try {
    await withRetry(() => marker.pin());
  } catch (_) {}

  return marker;
}
