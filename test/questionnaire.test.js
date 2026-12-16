const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const buildRouter = require('../routes/questionnaire');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');

function start(overrides = {}) {
  const inserted = { questionnaire_submissions: [], questionnaire_attachments: [] };
  const mails = [];
  const trx = (table) => ({
    insert(row) {
      inserted[table].push(...(Array.isArray(row) ? row : [row]));
      return { returning: async () => [{ id: 11 }], then: (ok, bad) => Promise.resolve().then(ok, bad) };
    },
  });
  const db = { transaction: async (fn) => fn(trx) };
  const sendMail = overrides.sendMail || (async (m) => { mails.push(m); });
  const limiter = overrides.limiter || createRateLimiter({ limit: 100, windowMs: 60000 });
  const app = express();
  app.set('trust proxy', true);
  app.use('/api/questionnaire', buildRouter({ db, sendMail, limiter, log: { error() {} } }));
  app.use(errorHandler);
  const server = app.listen(0);
  const post = (body, raw) => new Promise((resolve, reject) => {
    const data = raw ?? JSON.stringify(body);
    const req = http.request({ port: server.address().port, path: '/api/questionnaire', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let out = ''; res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: out ? JSON.parse(out) : null }));
    });
    req.on('error', reject); req.end(data);
  });
  return { post, inserted, mails, close: () => server.close() };
}

const pdf = (bytes = 'hello') => `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`;
const good = {
  questionnaire: 'hot-tap',
  answers: { company: 'Acme Pipelines', contactName: 'Asha Rao', email: 'asha@example.com', mobile: '+91 99999 99999',
    mainNominalSize: '12"', specialRequirements: 'Line 1\nLine 2' },
  attachments: [], website: '',
};

test('stores a valid questionnaire and returns its id', async () => {
  const s = start();
  const r = await s.post(good);
  s.close();
  assert.equal(r.status, 201);
  assert.equal(r.body.id, 11);
  const row = s.inserted.questionnaire_submissions[0];
  assert.equal(row.questionnaire, 'hot-tap');
  assert.equal(row.company, 'Acme Pipelines');
  assert.equal(row.contact_name, 'Asha Rao');
  assert.equal(row.phone, '+91 99999 99999');
  assert.equal(JSON.parse(row.answers).mainNominalSize, '12"');
  assert.equal(JSON.parse(row.answers).specialRequirements, 'Line 1\nLine 2');
});

test('saves attachments and emails them to sales', async () => {
  process.env.QUESTIONNAIRE_NOTIFY_TO = 'sales@example.com';
  const s = start();
  const r = await s.post({ ...good, attachments: [{ name: 'drawing.pdf', type: 'application/pdf', dataUrl: pdf() }] });
  s.close();
  delete process.env.QUESTIONNAIRE_NOTIFY_TO;
  assert.equal(r.status, 201);
  const file = s.inserted.questionnaire_attachments[0];
  assert.equal(file.file_name, 'drawing.pdf');
  assert.equal(file.content_type, 'application/pdf');
  assert.equal(file.size_bytes, 5);
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].to, 'sales@example.com');
  assert.equal(s.mails[0].replyTo, 'asha@example.com');
  assert.match(s.mails[0].subject, /Hot Tap Questionnaire: Acme Pipelines/);
  assert.match(s.mails[0].text, /Main nominal size: 12"/);
  assert.equal(s.mails[0].attachments[0].filename, 'drawing.pdf');
});

test('sends no mail when no notify address is set', async () => {
  delete process.env.QUESTIONNAIRE_NOTIFY_TO; delete process.env.LEAD_NOTIFY_TO;
  const s = start();
  const r = await s.post(good);
  s.close();
  assert.equal(r.status, 201);
  assert.equal(s.mails.length, 0);
});

test('a mail failure does not fail the submission', async () => {
  process.env.QUESTIONNAIRE_NOTIFY_TO = 'sales@example.com';
  const s = start({ sendMail: async () => { throw new Error('smtp down'); } });
  const r = await s.post(good);
  s.close();
  delete process.env.QUESTIONNAIRE_NOTIFY_TO;
  assert.equal(r.status, 201);
  assert.equal(s.inserted.questionnaire_submissions.length, 1);
});

test('requires a company and a valid email', async () => {
  const s = start();
  const a = await s.post({ ...good, answers: { contactName: 'Asha' } });
  const b = await s.post({ ...good, answers: { company: 'Acme', email: 'not-an-email' } });
  s.close();
  assert.equal(a.status, 400);
  assert.ok(a.body.fields.company);
  assert.equal(b.status, 400);
  assert.ok(b.body.fields.email);
  assert.equal(s.inserted.questionnaire_submissions.length, 0);
});

test('rejects an unknown questionnaire', async () => {
  const s = start();
  const r = await s.post({ ...good, questionnaire: 'torque' });
  s.close();
  assert.equal(r.status, 400);
});

test('saves drawings (DWG, STEP) typed by their extension, whatever the browser says', async () => {
  const s = start();
  const url = (text) => `data:;base64,${Buffer.from(text).toString('base64')}`;
  const r = await s.post({ ...good, attachments: [
    { name: 'flange.dwg', type: 'image/png', dataUrl: url('DWG') },
    { name: 'part.STEP', dataUrl: url('STEP') },
  ] });
  s.close();
  assert.equal(r.status, 201);
  assert.deepEqual(s.inserted.questionnaire_attachments.map((f) => [f.file_name, f.content_type]),
    [['flange.dwg', 'application/acad'], ['part.STEP', 'model/step']]);
});

test('keeps all the answers of the long hot tap questionnaire (more than 120 fields)', async () => {
  const s = start();
  const answers = { company: 'Acme' };
  for (let i = 0; i < 200; i++) answers[`field${i}`] = `value ${i}`;
  const r = await s.post({ ...good, answers });
  s.close();
  assert.equal(r.status, 201);
  const saved = JSON.parse(s.inserted.questionnaire_submissions[0].answers);
  assert.equal(Object.keys(saved).length, 201);
  assert.equal(saved.field199, 'value 199');
});

test('rejects files that are not drawings, documents or images, too big, or too many', async () => {
  const s = start();
  const exe = await s.post({ ...good, attachments: [{ name: 'a.exe', dataUrl: 'data:application/x-msdownload;base64,AAAA' }] });
  const bad = await s.post({ ...good, attachments: [{ name: 'a.pdf', dataUrl: 'not a data url' }] });
  const big = await s.post({ ...good, attachments: [{ name: 'big.pdf', dataUrl: pdf('x'.repeat(10 * 1024 * 1024 + 1)) }] });
  const many = await s.post({ ...good, attachments: Array.from({ length: 6 }, () => ({ name: 'a.pdf', dataUrl: pdf() })) });
  s.close();
  for (const r of [exe, bad, big, many]) assert.equal(r.status, 400);
  assert.equal(s.inserted.questionnaire_submissions.length, 0);
});

test('drops odd keys and non-text values from the answers', async () => {
  const s = start();
  const r = await s.post({ ...good, answers: { company: 'Acme', '__proto__x': 'a', 'bad key': 'b', nested: { a: 1 }, attachments: 'x', ok: 'yes' } });
  s.close();
  assert.equal(r.status, 201);
  assert.deepEqual(JSON.parse(s.inserted.questionnaire_submissions[0].answers), { company: 'Acme', ok: 'yes' });
});

test('a filled hidden field is treated as a bot: accepted, nothing kept', async () => {
  const s = start();
  const r = await s.post({ ...good, website: 'http://spam' });
  s.close();
  assert.equal(r.status, 201);
  assert.equal(s.inserted.questionnaire_submissions.length, 0);
});

test('limits repeated submissions from one address', async () => {
  const s = start({ limiter: createRateLimiter({ limit: 2, windowMs: 60000 }) });
  const statuses = [];
  for (let i = 0; i < 3; i++) statuses.push((await s.post(good)).status);
  s.close();
  assert.deepEqual(statuses, [201, 201, 429]);
});

test('rejects a body over the size limit', async () => {
  const s = start();
  const r = await s.post({ ...good, answers: { company: 'x'.repeat(26 * 1024 * 1024) } });
  s.close();
  assert.equal(r.status, 413);
  assert.equal(s.inserted.questionnaire_submissions.length, 0);
});

test('stores the flange data sheet from /tools/flange-viewer', async () => {
  const s = start();
  const r = await s.post({
    questionnaire: 'flange-data-sheet',
    answers: { company: 'Acme Pipelines', contactName: 'Asha Rao', email: 'asha@example.com', joint_type: 'Pipeline flange', job_no: 'J-1' },
  });
  s.close();
  assert.equal(r.status, 201);
  const row = s.inserted.questionnaire_submissions[0];
  assert.equal(row.questionnaire, 'flange-data-sheet');
  assert.equal(row.company, 'Acme Pipelines');
  assert.equal(JSON.parse(row.answers).job_no, 'J-1');
});

test('stores the pipe cutting and beveling form from /tools/pipe-cutting-beveling-form', async () => {
  const s = start();
  const r = await s.post({
    questionnaire: 'pipe-cutting-beveling',
    answers: { company: 'Acme Pipelines', email: 'asha@example.com', pipe_od: '24 in' },
  });
  s.close();
  assert.equal(r.status, 201);
  const row = s.inserted.questionnaire_submissions[0];
  assert.equal(row.questionnaire, 'pipe-cutting-beveling');
  assert.equal(row.company, 'Acme Pipelines');
});
