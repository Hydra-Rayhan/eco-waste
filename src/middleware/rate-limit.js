/**
 * Parses a positive integer limit from an environment variable, falling back if unset or invalid.
 */
function parseLimitEnv(envName, fallback) {
  const raw = Number(process.env[envName]);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

/**
 * Creates a sliding-window rate limiter middleware keyed per authenticated user (or IP).
 */
function createRateLimiter({ name = 'rate-limit', max, windowMs, message, keyFn, nowFn }) {
  const buckets = new Map();
  const getNow = typeof nowFn === 'function' ? nowFn : Date.now;

  function pruneStaleBuckets(cutoff) {
    for (const [bucketKey, timestamps] of buckets.entries()) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(bucketKey);
      } else {
        buckets.set(bucketKey, fresh);
      }
    }
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = getNow();
    const cutoff = now - windowMs;
    if (buckets.size > 500) {
      pruneStaleBuckets(cutoff);
    }

    const identity = typeof keyFn === 'function'
      ? String(keyFn(req))
      : (req.user ? `u:${req.user.id}` : `ip:${req.ip}`);
    const bucketKey = `${name}:${identity}`;
    const recent = (buckets.get(bucketKey) || []).filter((ts) => ts > cutoff);

    res.setHeader('X-RateLimit-Limit', String(max));

    if (recent.length >= max) {
      buckets.set(bucketKey, recent);
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.setHeader('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        ok: false,
        message: message || 'Too many requests. Please wait and try again.',
        retry_after_seconds: retryAfterSec,
      });
    }

    recent.push(now);
    buckets.set(bucketKey, recent);
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - recent.length)));
    return next();
  };
}

module.exports = { createRateLimiter, parseLimitEnv };
