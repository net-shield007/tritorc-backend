const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('crypto');
const express = require('express');
const buildRouter = require('../routes/viewerKey');
const { issueToken, verifyToken } = require('../utils/viewerAccess');
const { createRateLimiter } = require('../utils/rateLimit');

const KEY = crypto.randomBytes(32).toString('base64');

function start(limit = 100) {
  const app = express();
  app.use('/api/viewer-key', buildRouter({ limiter: createRateLimiter({ limit, windowMs: 60000 }) }));
  const server = app.listen(0);
  const get = (token) => new Promise((resolve, reject) => {
    const req = http.request({ port: server.address().port, path: '/api/viewer-key', method: 'GET', headers: token ? { 'X-Viewer-Token': token } : {} }, (res) => {
      let out = ''; res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out ? JSON.parse(out) : null }));
    });
    req.on('error', reject); req.end();
  });
  return { get, close: () => server.close() };
}

test('gives the key to a valid token only', async () => {
  process.env.VIEWER_MODEL_KEY = KEY;
  const s = start();
  const ok = await s.get(issueToken());
  const none = await s.get();
  const forged = await s.get(`${Math.floor(Date.now() / 1000) + 9999}.AAAA`);
  const expired = await s.get(issueToken(30, Date.now() - 31 * 86400 * 1000));
  s.close();
  assert.equal(ok.status, 200);
  assert.equal(ok.body.key, KEY);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(none.status, 401);
  assert.equal(forged.status, 401);
  assert.equal(expired.status, 401);
});

test('503 when no key is configured, no token is issued', async () => {
  const saved = process.env.VIEWER_MODEL_KEY;
  delete process.env.VIEWER_MODEL_KEY;
  const s = start();
  const r = await s.get('1.x');
  s.close();
  process.env.VIEWER_MODEL_KEY = saved;
  assert.equal(r.status, 503);
  delete process.env.VIEWER_MODEL_KEY;
  assert.equal(issueToken(), '');
  assert.equal(verifyToken('1.x'), false);
  process.env.VIEWER_MODEL_KEY = saved;
});

test('rate limits the key endpoint', async () => {
  process.env.VIEWER_MODEL_KEY = KEY;
  const s = start(2);
  const t = issueToken();
  await s.get(t); await s.get(t);
  const r = await s.get(t);
  s.close();
  assert.equal(r.status, 429);
});
