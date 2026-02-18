export const GPT_SOLVE_ALLOWED_MODELS = ['gpt-5.2', 'gpt-5.2-pro'];
export const GPT_SOLVE_DEFAULT_MODEL = 'gpt-5.2';

/**
 * Normalizes a user-provided model arg to one of the allowed models.
 * Returns null if not recognized.
 */
export function normalizeGptSolveModel(arg) {
  if (!arg) return null;
  const s = String(arg).trim();
  if (!s) return null;

  const lower = s.toLowerCase();

  // Accept a few friendly variants.
  if (lower === 'gpt-5.2') return 'gpt-5.2';
  if (lower === 'gpt-5.2-pro' || lower === 'gpt-5.2pro' || lower === 'gpt5.2-pro') return 'gpt-5.2-pro';

  return null;
}

export function isAllowedGptSolveModel(model) {
  return GPT_SOLVE_ALLOWED_MODELS.includes(String(model || ''));
}
