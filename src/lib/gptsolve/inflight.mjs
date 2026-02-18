// Shared in-flight guard across /gpt_solve and /gpt_solve_followup
const inFlightByThreadId = new Map();

export function isInFlight(threadId) {
  return Boolean(inFlightByThreadId.get(String(threadId)));
}

export function setInFlight(threadId, value) {
  if (!threadId) return;
  const key = String(threadId);
  if (value) inFlightByThreadId.set(key, true);
  else inFlightByThreadId.delete(key);
}
