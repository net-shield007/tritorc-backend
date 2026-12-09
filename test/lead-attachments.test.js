const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const buildRouter = require('../routes/lead');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');

// A small stand-in for knex: records inserts per table and supports transactions and the two reads the
// staff routes make.
function start({ stored = [] } = {}) {
  const inserted = { product_contact_submissions: [], lead_attachments: [] };
  const mails = [];
  let committed = 0;
  const table = (name) => ({
    insert(rows) {
      [].concat(rows).forEach((r) => inserted[name].push(r));
      return { returning: async () => [{ id: 7 }], then: (ok, bad) => Promise.resolve().then(ok, bad) };
    },
    select() { return this; },
    where(cond) { this.cond = cond; return this; },
    orderBy() { return Promise.resolve(stored.filter((f) => f.submission_id === this.cond.submission_id)); },
    async first() { return stored.find((f) => f.id === this.cond.id && f.submission_id === this.cond.submission_id); },
  });
  const db = (name) => table(name);
  db.transaction = async (fn) => { const out = await fn((name) => table(name)); committed += 1; return out; };
  const auth = (req, res, next) => (req.headers.authorization ? next() : res.status(401).json({ error: 'Missing token' }));
  const app = express();
  app.use('/api/lead', buildRouter({
    db, auth, log: { error() {} },
    sendMail: async (m) => { mails.push(m); },
    limiter: createRateLimiter({ limit: 100, windowMs: 60000 }),
  }));
  app.use(errorHandler);
  const server = app.listen(0);
  const call = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ port: server.address().port, path, method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end(data);
  });
  const post = async (body) => {
    const r = await call('POST', '/api/lead', body);
    return { ...r, body: r.raw.length ? JSON.parse(r.raw.toString()) : null };
  };
  return { post, call, inserted, mails, committed: () => committed, close: () => server.close() };
}

const dataUrl = (text) => `data:application/octet-stream;base64,${Buffer.from(text).toString('base64')}`;
const enquiry = {
  name: 'Asha Rao', email: 'asha@example.com', company: 'Acme', country: 'United States', phone: '+1 555 010 0000',
  product: '', ref: 'us-site:https://www.tritorc.com/us/en/manufacturing-and-quality-control',
  consentText: 'I agree', report: { requirement: 'Flange spreader to drawing' }, website: '',
};

test('a US site enquiry without files is saved as a website enquiry', async () => {
  const s = start();
  const r = await s.post(enquiry);
  s.close();
  assert.equal(r.status, 201);
  const row = s.inserted.product_contact_submissions[0];
  assert.equal(row.product_slug, 'us-site-enquiry');
  assert.equal(row.subject, 'US website enquiry: /us/en/manufacturing-and-quality-control');
  assert.match(row.message, /Country: United States/);
  assert.match(row.message, /requirement: Flange spreader to drawing/);
  assert.equal(s.inserted.lead_attachments.length, 0);
});

test('files are saved with the lead in one transaction, typed by extension', async () => {
  const s = start();
  const r = await s.post({ ...enquiry, attachments: [
    { name: 'flange.dwg', type: 'image/png', dataUrl: dataUrl('DWGDATA') },
    { name: 'spec.pdf', dataUrl: dataUrl('%PDF-1.4') },
  ] });
  s.close();
  assert.equal(r.status, 201);
  assert.equal(r.body.id, 7);
  assert.equal(s.committed(), 1);
  const files = s.inserted.lead_attachments;
  assert.equal(files.length, 2);
  assert.deepEqual(files.map((f) => [f.submission_id, f.file_name, f.content_type, f.size_bytes]),
    [[7, 'flange.dwg', 'application/acad', 7], [7, 'spec.pdf', 'application/pdf', 8]]);
  assert.equal(files[0].data.toString(), 'DWGDATA');
  assert.match(s.inserted.product_contact_submissions[0].message, /Files attached: flange.dwg, spec.pdf/);
});

test('sales get the files attached to the notification mail', async () => {
  process.env.LEAD_NOTIFY_TO = 'sales@example.com';
  const s = start();
  await s.post({ ...enquiry, attachments: [{ name: 'a.step', dataUrl: dataUrl('STEP') }] });
  await new Promise((r) => setImmediate(r));
  s.close();
  delete process.env.LEAD_NOTIFY_TO;
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].attachments[0].filename, 'a.step');
  assert.equal(s.mails[0].attachments[0].content.toString(), 'STEP');
});

test('refuses file types that are not drawings, documents or images, and saves nothing', async () => {
  const s = start();
  const r = await s.post({ ...enquiry, attachments: [{ name: 'run.exe', dataUrl: dataUrl('MZ') }] });
  s.close();
  assert.equal(r.status, 400);
  assert.match(r.body.error, /PDF, DWG, DXF, STEP or image/);
  assert.equal(s.inserted.product_contact_submissions.length, 0);
});

test('refuses unreadable, empty and too many files', async () => {
  const s = start();
  const bad = await s.post({ ...enquiry, attachments: [{ name: 'a.pdf', dataUrl: 'not a data url' }] });
  const empty = await s.post({ ...enquiry, attachments: [{ name: 'a.pdf', dataUrl: 'data:;base64,' }] });
  const many = await s.post({ ...enquiry, attachments: Array.from({ length: 6 }, () => ({ name: 'a.pdf', dataUrl: dataUrl('x') })) });
  s.close();
  assert.deepEqual([bad.status, empty.status, many.status], [400, 400, 400]);
  assert.equal(s.inserted.product_contact_submissions.length, 0);
});

test('refuses a file over 10 MB', async () => {
  const s = start();
  const big = `data:;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')}`;
  const r = await s.post({ ...enquiry, attachments: [{ name: 'big.pdf', dataUrl: big }] });
  s.close();
  assert.equal(r.status, 400);
  assert.match(r.body.error, /10 MB/);
});

test('an enquiry without the us-site reference and without a known tool is still refused', async () => {
  const s = start();
  const r = await s.post({ ...enquiry, ref: 'something-else' });
  s.close();
  assert.equal(r.status, 400);
  assert.equal(s.inserted.product_contact_submissions.length, 0);
});

test('staff can list and download a saved file; nobody else can', async () => {
  const stored = [{ id: 3, submission_id: 7, file_name: 'flange.dwg', content_type: 'application/acad', size_bytes: 7, data: Buffer.from('DWGDATA') }];
  const s = start({ stored });
  const noAuth = await s.call('GET', '/api/lead/7/attachments/3');
  const list = await s.call('GET', '/api/lead/7/attachments', undefined, { Authorization: 'Bearer x' });
  const file = await s.call('GET', '/api/lead/7/attachments/3', undefined, { Authorization: 'Bearer x' });
  const missing = await s.call('GET', '/api/lead/7/attachments/99', undefined, { Authorization: 'Bearer x' });
  s.close();
  assert.equal(noAuth.status, 401);
  assert.equal(JSON.parse(list.raw.toString()).items[0].file_name, 'flange.dwg');
  assert.equal(file.status, 200);
  assert.equal(file.raw.toString(), 'DWGDATA');
  assert.match(file.headers['content-disposition'], /attachment; filename="flange.dwg"/);
  assert.equal(file.headers['content-type'], 'application/octet-stream');
  assert.equal(missing.status, 404);
});
