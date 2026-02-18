export function toDiscordChannelName(name) {
  const cleaned = String(name || 'uncategorized')
    .toLowerCase()
    .replace(/[^a-z0-9-_ ]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  return (cleaned || 'uncategorized').slice(0, 100);
}

export function toDiscordThreadName(name) {
  const cleaned = String(name || 'untitled')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return (cleaned || 'untitled').slice(0, 100);
}

export function normalizeKey(s) {
  return String(s || '').trim().toLowerCase();
}
