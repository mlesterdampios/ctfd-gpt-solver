export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isRateLimitError(err) {
  const msg = String(err?.message || '');
  return (
    err?.httpStatus === 429 ||
    err?.status === 429 ||
    err?.code === 429 ||
    /rate.?limit/i.test(msg) ||
    /You are being rate limited/i.test(msg)
  );
}

function getRetryAfterMs(err) {
  const retryAfter =
    err?.retry_after ??
    err?.retryAfter ??
    err?.data?.retry_after ??
    err?.rawError?.retry_after ??
    err?.rawError?.retryAfter;

  if (retryAfter == null) return null;

  const s = Number(retryAfter);
  if (!Number.isFinite(s)) return null;
  return Math.ceil(s * 1000) + 250;
}

/**
 * Retry wrapper focused on Discord rate-limits.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{retries?: number, baseDelayMs?: number, onRetry?: (err:any, attempt:number, waitMs:number)=>void}} opts
 * @returns {Promise<T>}
 */
export async function withRetry(fn, opts = {}) {
  const retries = opts.retries ?? 5;
  const baseDelayMs = opts.baseDelayMs ?? 1200;

  let lastErr;

  for (let i = 0; i <= retries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;

      const rateLimited = isRateLimitError(err);
      if (!rateLimited || i === retries) throw err;

      const retryAfterMs = getRetryAfterMs(err);
      const waitMs = retryAfterMs ?? baseDelayMs + i * 500;

      try {
        opts.onRetry?.(err, i + 1, waitMs);
      } catch (_) {}

      await sleep(waitMs);
    }
  }

  throw lastErr;
}
