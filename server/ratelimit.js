'use strict';

/**
 * 간단한 인메모리 레이트 리미터(단일 프로세스용).
 * createRateLimiter({ windowMs, max }) -> (key) => { ok, retryAfterSec }
 */
function createRateLimiter({ windowMs = 60 * 1000, max = 600 } = {}) {
  const hits = new Map();

  function limit(key) {
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (hits.size > 5000) {
      for (const [k, v] of hits) {
        if (v.resetAt <= now) hits.delete(k);
      }
    }
    return {
      ok: entry.count <= max,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }

  limit.reset = () => hits.clear();
  return limit;
}

function clientIp(req) {
  return String(
    (req && req.socket && req.socket.remoteAddress) || (req && req.ip) || 'unknown'
  );
}

module.exports = { createRateLimiter, clientIp };
