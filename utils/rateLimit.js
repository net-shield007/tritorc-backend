// Small fixed-window limiter, kept in memory. Good enough to stop a script hammering one public form;
// each App Runner instance counts on its own, so the real ceiling is limit x instances.
function createRateLimiter({ limit, windowMs, now = Date.now }) {
  const hits = new Map(); // key -> { count, resetAt }

  function sweep(t) {
    for (const [key, entry] of hits) if (entry.resetAt <= t) hits.delete(key);
  }

  // Returns { allowed, retryAfterSec }.
  function take(key) {
    const t = now();
    if (hits.size > 5000) sweep(t);
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      hits.set(key, { count: 1, resetAt: t + windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    entry.count += 1;
    return entry.count <= limit
      ? { allowed: true, retryAfterSec: 0 }
      : { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - t) / 1000) };
  }

  return { take };
}

module.exports = { createRateLimiter };
