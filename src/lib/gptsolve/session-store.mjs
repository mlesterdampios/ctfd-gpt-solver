function nowIso() {
  return new Date().toISOString();
}

function normalizeRole(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'system' || r === 'developer') return 'system';
  if (r === 'assistant') return 'assistant';
  return 'user';
}

function clampText(text, maxChars) {
  const s = String(text ?? '');
  if (!Number.isFinite(maxChars) || maxChars <= 0) return s;
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars) + `\n…(truncated, ${s.length - maxChars} chars)`;
}

function pruneHistory(history, { maxEntries = 20 } = {}) {
  if (!Array.isArray(history)) return [];
  if (!Number.isFinite(maxEntries) || maxEntries <= 0) return [];
  if (history.length <= maxEntries) return history;
  return history.slice(history.length - maxEntries);
}

/**
 * Returns the gptsolve threads map.
 */
export function gptThreadsNs(state) {
  return state.ns(['gptsolve', 'threads']);
}

export function getThreadSession(state, threadId) {
  if (!threadId) return null;
  const threads = gptThreadsNs(state);
  return threads[String(threadId)] || null;
}

/**
 * (Re)starts a session for a thread. This resets history + lastResponseId.
 */
export function startThreadSession(state, threadId, { challengeId, model } = {}) {
  const threads = gptThreadsNs(state);
  const now = nowIso();

  const session = {
    threadId: String(threadId),
    challengeId: challengeId != null ? String(challengeId) : null,
    model: model || null,
    createdAt: now,
    updatedAt: now,
    lastResponseId: null,
    history: [],
  };

  threads[String(threadId)] = session;
  state.markDirty();
  return session;
}

export function touchThreadSession(state, threadId, patch = {}) {
  const threads = gptThreadsNs(state);
  const key = String(threadId);
  const prev = threads[key] || { threadId: key, createdAt: nowIso(), history: [] };
  const next = {
    ...prev,
    ...patch,
    threadId: key,
    updatedAt: nowIso(),
  };
  if (!Array.isArray(next.history)) next.history = [];
  threads[key] = next;
  state.markDirty();
  return next;
}

export function setLastResponseId(state, threadId, responseId) {
  return touchThreadSession(state, threadId, { lastResponseId: responseId || null });
}

export function appendHistoryEntry(
  state,
  threadId,
  { role, text },
  { maxHistoryEntries = 20, maxCharsPerEntry = 6000 } = {},
) {
  const session = getThreadSession(state, threadId) || startThreadSession(state, threadId, {});

  const entry = {
    role: normalizeRole(role),
    text: clampText(text, maxCharsPerEntry),
    ts: nowIso(),
  };

  session.history = Array.isArray(session.history) ? session.history : [];
  session.history.push(entry);
  session.history = pruneHistory(session.history, { maxEntries: maxHistoryEntries });
  session.updatedAt = nowIso();

  // Write back
  gptThreadsNs(state)[String(threadId)] = session;
  state.markDirty();
  return session;
}

export function appendHistoryMany(state, threadId, entries, limits) {
  let session = getThreadSession(state, threadId) || startThreadSession(state, threadId, {});
  for (const e of entries || []) {
    session = appendHistoryEntry(state, threadId, e, limits);
  }
  return session;
}
