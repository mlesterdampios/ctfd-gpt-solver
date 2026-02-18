export function chunkDiscordMessage(text, chunkSize = 1900) {
  const s = String(text ?? '');
  const chunks = [];
  let i = 0;
  while (i < s.length) {
    chunks.push(s.slice(i, i + chunkSize));
    i += chunkSize;
  }
  return chunks.length ? chunks : ['(empty)'];
}
