const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const buildRouter = require('../routes/lead');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');

function start(overrides = {}) {
  const inserted = [];
  const mails = [];
  const db = () => ({
    insert(row) { inserted.push(row); return { returning: async () => [{ id: 7 }] }; },
  });
  const sendMail = overrides.sendMail || (async (m) => { mails.push(m); });
  const limiter = overrides.limiter || createRateLimiter({ limit: 100, windowMs: 60000 });
  const app = express();
  app.set('trust proxy', true);
  app.use('/api/lead', buildRouter({ db, sendMail, limiter, log: { error() {} } }));
  app.use(errorHandler);
  const server = app.listen(0);
  const post = (body, raw) => new Promise((resolve, reject) => {
    const data = raw ?? JSON.stringify(body);
    const req = http.request({ port: server.address().port, path: '/api/lead', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let out = ''; res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out ? JSON.parse(out) : null }));
    });
    req.on('error', reject); req.end(data);
  });
  return { post, inserted, mails, close: () => server.close() };
}

const good = { name: 'Asha Rao', email: 'asha@example.com', company: 'Acme', country: 'India', phone: '+91 99999 99999',
  product: 'torque', ref: 'TC-1', consentText: 'I agree', report: { flange: '4" 600', torqueNm: 812 }, website: '' };

test('stores a valid lead as a product enquiry', async () => {
  const s = start();
  const r = await s.post(good);
  s.close();
  assert.equal(r.status, 201);
  assert.equal(s.inserted.length, 1);
  const row = s.inserted[0];
  assert.equal(row.product_slug, 'tool-torque');
  assert.equal(row.full_name, 'Asha Rao');
  assert.match(row.message, /Country: India/);
  assert.match(row.message, /torqueNm: 812/);
});

test('returns field errors for a missing name or bad email', async () => {
  const s = start();
  const r = await s.post({ ...good, name: ' ', email: 'nope' });
  s.close();
  assert.equal(r.status, 400);
  assert.ok(r.body.fields.name && r.body.fields.email);
  assert.equal(s.inserted.length, 0);
});

test('honeypot: pretends success, stores nothing', async () => {
  const s = start();
  const r = await s.post({ ...good, website: 'http://spam' });
  s.close();
  assert.equal(r.status, 201);
  assert.equal(s.inserted.length, 0);
});

test('rejects an unknown tool', async () => {
  const s = start();
  const r = await s.post({ ...good, product: 'x' });
  s.close();
  assert.equal(r.status, 400);
  assert.equal(s.inserted.length, 0);
});

test('rate limit returns 429 with Retry-After', async () => {
  const s = start({ limiter: createRateLimiter({ limit: 2, windowMs: 60000 }) });
  await s.post(good); await s.post(good);
  const r = await s.post(good);
  s.close();
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers['retry-after']) > 0);
  assert.equal(s.inserted.length, 2);
});

test('refuses bodies over 20 KB', async () => {
  const s = start();
  const r = await s.post(null, JSON.stringify({ ...good, report: { a: 'x'.repeat(30000) } }));
  s.close();
  assert.equal(r.status, 413);
  assert.equal(s.inserted.length, 0);
});

test('a failing notification mail does not fail the lead', async () => {
  process.env.LEAD_NOTIFY_TO = 'sales@example.com';
  const s = start({ sendMail: async () => { throw new Error('smtp down'); } });
  const r = await s.post(good);
  s.close();
  delete process.env.LEAD_NOTIFY_TO;
  assert.equal(r.status, 201);
  assert.equal(s.inserted.length, 1);
});

test('notifies sales when LEAD_NOTIFY_TO is set', async () => {
  process.env.LEAD_NOTIFY_TO = 'sales@example.com';
  const s = start();
  await s.post(good);
  await new Promise((r) => setImmediate(r));
  s.close();
  delete process.env.LEAD_NOTIFY_TO;
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].to, 'sales@example.com');
});

test('a flange viewer lead is stored and returns a viewer token when the key is set', async () => {
  process.env.VIEWER_MODEL_KEY = require('crypto').randomBytes(32).toString('base64');
  const s = start();
  const r = await s.post({ ...good, product: 'flange-viewer' });
  s.close();
  delete process.env.VIEWER_MODEL_KEY;
  assert.equal(r.status, 201);
  assert.equal(s.inserted[0].product_slug, 'tool-flange-viewer');
  assert.match(r.body.viewerToken, /^\d+\./);
});

test('other tools never get a viewer token', async () => {
  process.env.VIEWER_MODEL_KEY = require('crypto').randomBytes(32).toString('base64');
  const s = start();
  const r = await s.post(good);
  s.close();
  delete process.env.VIEWER_MODEL_KEY;
  assert.equal(r.body.viewerToken, undefined);
});
