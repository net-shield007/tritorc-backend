const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const buildRouter = require('../routes/questionnaire');
const errorHandler = require('../middleware/errorHandler');
const { getJwtSecret } = require('../utils/jwtSecret');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';

function start() {
  const calls = [];
  const store = {
    async list(args) { calls.push(['list', args]); return { total: 1, items: [{ id: 3, questionnaire: 'hot-tap', company: 'Acme', attachment_count: 1 }] }; },
    async get(id) { return id === 3 ? { id: 3, questionnaire: 'pipe-freezing', company: 'Acme', answers: '{"company":"Acme"}', attachments: [{ id: 9, file_name: 'a.pdf' }] } : null; },
    async getAttachment(id, fileId) { return id === 3 && fileId === 9 ? { file_name: 'my "plan".pdf', content_type: 'application/pdf', data: Buffer.from('%PDF-1') } : null; },
    async remove(id) { calls.push(['remove', id]); return id === 3 ? 1 : 0; },
  };
  const app = express();
  app.use('/api/questionnaire', buildRouter({ db: () => { throw new Error('db not used'); }, store, sendMail: async () => {}, log: { error() {} } }));
  app.use(errorHandler);
  const server = app.listen(0);
  const call = (method, path, role) => new Promise((resolve, reject) => {
    const headers = {};
    if (role) headers.Authorization = `Bearer ${jwt.sign({ email: 'a@b.c', role }, getJwtSecret())}`;
    const req = http.request({ port: server.address().port, path: `/api/questionnaire${path}`, method, headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const raw = Buffer.concat(chunks); let body = null; try { body = JSON.parse(raw.toString()); } catch (e) { body = raw.toString(); } resolve({ status: res.statusCode, headers: res.headers, body }); });
    });
    req.on('error', reject); req.end();
  });
  return { call, calls, close: () => server.close() };
}

test('staff endpoints refuse a visitor without a login', async () => {
  const s = start();
  const rs = await Promise.all([s.call('GET', ''), s.call('GET', '/3'), s.call('GET', '/3/attachments/9'), s.call('DELETE', '/3')]);
  s.close();
  for (const r of rs) assert.equal(r.status, 401);
});

test('the list passes the filters on, with a capped page size', async () => {
  const s = start();
  const r = await s.call('GET', '?questionnaire=hot-tap&q=ac%25me&limit=9999&offset=-5', 'viewer');
  s.close();
  assert.equal(r.status, 200);
  assert.deepEqual(s.calls[0][1], { questionnaire: 'hot-tap', q: 'ac%me', limit: 100, offset: 0 });
  assert.equal(r.body.items[0].title, 'Hot Tap Questionnaire');
});

test('an unknown questionnaire filter is ignored', async () => {
  const s = start();
  await s.call('GET', '?questionnaire=drop', 'viewer');
  s.close();
  assert.equal(s.calls[0][1].questionnaire, '');
});

test('opens one submission with its answers parsed', async () => {
  const s = start();
  const found = await s.call('GET', '/3', 'viewer');
  const missing = await s.call('GET', '/4', 'viewer');
  const bad = await s.call('GET', '/abc', 'viewer');
  s.close();
  assert.equal(found.status, 200);
  assert.deepEqual(found.body.answers, { company: 'Acme' });
  assert.equal(found.body.title, 'Pipe Freezing Questionnaire');
  assert.equal(missing.status, 404);
  assert.equal(bad.status, 404);
});

test('downloads a file as an attachment with a safe name', async () => {
  const s = start();
  const r = await s.call('GET', '/3/attachments/9', 'viewer');
  const missing = await s.call('GET', '/3/attachments/10', 'viewer');
  s.close();
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'application/pdf');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-disposition'], /^attachment; filename="my _plan_\.pdf"$/);
  assert.equal(missing.status, 404);
});

test('only editors and admins can delete', async () => {
  const s = start();
  const viewer = await s.call('DELETE', '/3', 'viewer');
  const editor = await s.call('DELETE', '/3', 'editor');
  const missing = await s.call('DELETE', '/99', 'admin');
  s.close();
  assert.equal(viewer.status, 403);
  assert.equal(editor.status, 200);
  assert.equal(missing.status, 404);
  assert.deepEqual(s.calls.filter((c) => c[0] === 'remove'), [['remove', 3], ['remove', 99]]);
});
