function nowIso() {
  return new Date().toISOString();
}

export function gptFileCacheNs(state) {
  return state.ns(['gptsolve', 'filesBySha256']);
}

export function getCachedFileId(state, sha256) {
  if (!sha256) return null;
  const cache = gptFileCacheNs(state);
  const entry = cache[String(sha256)];
  return entry?.openaiFileId || null;
}

export function touchCachedFile(state, sha256) {
  if (!sha256) return;
  const cache = gptFileCacheNs(state);
  const key = String(sha256);
  if (!cache[key]) return;
  cache[key] = { ...cache[key], lastUsedAt: nowIso() };
  state.markDirty();
}

export function cacheFileId(state, sha256, { openaiFileId, filename } = {}) {
  if (!sha256 || !openaiFileId) return;
  const cache = gptFileCacheNs(state);
  const key = String(sha256);
  const prev = cache[key];
  cache[key] = {
    openaiFileId: String(openaiFileId),
    filename: filename != null ? String(filename) : prev?.filename || null,
    createdAt: prev?.createdAt || nowIso(),
    lastUsedAt: nowIso(),
  };
  state.markDirty();
}
