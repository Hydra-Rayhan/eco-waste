const test = require('node:test');
const assert = require('node:assert/strict');
const { createRateLimiter, parseLimitEnv } = require('../src/middleware/rate-limit');

function makeRes() {
  const headers = {};
  let statusCode = 200;
  let body = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get body() { return body; },
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
}

test('createRateLimiter enforces max per user, sets headers, and resets after windowMs', () => {
  let now = 1_000_000;
  const limiter = createRateLimiter({
    name: 'test-ai',
    max: 3,
    windowMs: 60_000,
    message: 'Rate limit exceeded.',
    nowFn: () => now,
  });

  const user1Req = { user: { id: 101 }, ip: '127.0.0.1' };
  const user2Req = { user: { id: 202 }, ip: '127.0.0.1' };

  for (let i = 0; i < 3; i += 1) {
    let calledNext = false;
    const res = makeRes();
    limiter(user1Req, res, () => { calledNext = true; });
    assert.equal(calledNext, true);
    assert.equal(res.headers['x-ratelimit-limit'], '3');
    assert.equal(res.headers['x-ratelimit-remaining'], String(2 - i));
  }

  // 4th request for user1 within window returns 429
  let blockedNext = false;
  const blockedRes = makeRes();
  limiter(user1Req, blockedRes, () => { blockedNext = true; });
  assert.equal(blockedNext, false);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(blockedRes.headers['x-ratelimit-remaining'], '0');
  assert.equal(blockedRes.headers['retry-after'], '60');
  assert.equal(blockedRes.body.ok, false);
  assert.equal(blockedRes.body.message, 'Rate limit exceeded.');

  // User2 has an independent bucket
  let user2Next = false;
  const user2Res = makeRes();
  limiter(user2Req, user2Res, () => { user2Next = true; });
  assert.equal(user2Next, true);
  assert.equal(user2Res.headers['x-ratelimit-remaining'], '2');

  // Advancing past windowMs restores user1's quota
  now += 60_001;
  let afterResetNext = false;
  const resetRes = makeRes();
  limiter(user1Req, resetRes, () => { afterResetNext = true; });
  assert.equal(afterResetNext, true);
  assert.equal(resetRes.headers['x-ratelimit-remaining'], '2');
});

test('parseLimitEnv returns positive integer env value or fallback', () => {
  const key = 'TEST_RATE_LIMIT_VALUE';
  delete process.env[key];
  assert.equal(parseLimitEnv(key, 10), 10);

  process.env[key] = '25';
  assert.equal(parseLimitEnv(key, 10), 25);

  process.env[key] = '0';
  assert.equal(parseLimitEnv(key, 10), 10);

  process.env[key] = 'abc';
  assert.equal(parseLimitEnv(key, 10), 10);

  delete process.env[key];
});
