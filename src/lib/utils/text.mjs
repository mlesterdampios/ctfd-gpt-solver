import crypto from 'crypto';

// "Readable characters" normalizer for stable compare/send/edit
export function toReadableText(input) {
  let s = String(input ?? '');

  // Unicode normalize (helps with visually identical chars)
  try {
    s = s.normalize('NFKC');
  } catch (_) {}

  // Normalize line endings
  s = s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Normalize NBSP to regular space
  s = s.replace(/\u00A0/g, ' ');

  // Remove zero-width characters that can be injected/normalized
  s = s.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '');

  // Remove ASCII control chars except \n and \t
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  // Trim trailing spaces/tabs per line
  s = s.replace(/[ \t]+\n/g, '\n');

  // Final trim
  s = s.trim();

  return s;
}

export function sameContent(a, b) {
  return toReadableText(a) === toReadableText(b);
}

export function sha256Hex(text) {
  const h = crypto.createHash('sha256');
  h.update(String(text ?? ''), 'utf8');
  return h.digest('hex');
}
