const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const buildRepliesRouter = require('../routes/leadReplies');
const errorHandler = require('../middleware/errorHandler');
const { isValidEmail } = require('../utils/mailer');

// A tiny in-memory stand-in for knex: just the calls the controller makes.
function fakeDb({ leads = {}, logExists = true } = {}) {
  const log = [];
  const updates = [];
  const matches = (row, cond) => Object.entries(cond).every(([k, v]) => row[k] === v);
  const db = (table) => {
    if (table === 'lead_email_log') {
      let cond = {};
      const chain = {
        where(c) { cond = c; return chain; },
        orderBy() { return chain; },
        first: async () => log.filter((r) => matches(r, cond)).sort((a, b) => b.id - a.id)[0],
        select: async () => log.filter((r) => matches(r, cond)),
        insert: async (row) => { log.push({ id: log.length + 1, created_at: new Date('2026-11-08T10:00:00Z'), ...row }); },
      };
      return chain;
    }
    let cond = {};
    return {
      where(c) { cond = c; return this; },
      first: async () => (leads[table] || []).find((r) => matches(r, cond)),
      update: async (patch) => { updates.push({ table, cond, patch }); },
    };
  };
  db.schema = { hasTable: async () => logExists };
  db.fn = { now: () => 'NOW' };
  return { db, log, updates };
}

function start({ leads, logExists, sendMail, user = { email: 'ed@tritorc.com', role: 'editor' } } = {}) {
  const f = fakeDb({ leads, logExists });
  const mails = [];
  const deps = {
    db: f.db,
    sendMail: sendMail || (async (m) => { mails.push(m); return { messageId: '<id1>' }; }),
    isValidEmail,
    getCustom: async () => null,
    guard: [(req, res, next) => { req.user = user; next(); }],
    log: { error() {} },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/contact', buildRepliesRouter('contact', deps));
  app.use('/api/distribution', buildRepliesRouter('distribution', deps));
  app.use(errorHandler);
  const server = app.listen(0);
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ port: server.address().port, path, method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let out = ''; res.on('data', (c) => (out += c));
      res.on('end', () => resolve({ status: res.statusCode, body: out ? JSON.parse(out) : null }));
    });
    req.on('error', reject); req.end(data);
  });
  return { call, mails, ...f, close: () => server.close() };
}

const contactLead = { id: 5, full_name: 'Asha Rao', email: 'asha@example.com', company: 'Acme', message: 'Need a torque wrench', status: 'new', is_active: true };
const leads = { contact_submissions: [contactLead], distribution_submissions: [{ ...contactLead, id: 9, status: 'hot' }] };

test('sends a reply, logs it, and moves a new lead to contacted for will_help', async () => {
  const s = start({ leads });
  const r = await s.call('POST', '/api/contact/5/reply', { template: 'will_help' });
  s.close();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { sent: true, template: 'will_help', to: 'asha@example.com', status: 'contacted' });
  assert.equal(s.mails.length, 1);
  assert.match(s.mails[0].text, /Dear Asha Rao,/);
  assert.match(s.mails[0].text, /Need a torque wrench/);
  assert.equal(s.log.length, 1);
  assert.equal(s.log[0].lead_type, 'contact');
  assert.equal(s.log[0].status, 'sent');
  assert.equal(s.log[0].sent_by, 'ed@tritorc.com');
  assert.equal(s.updates[0].patch.status, 'contacted');
});

test('other templates leave the status alone, and will_help never downgrades a later stage', async () => {
  const s = start({ leads });
  const generic = await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  const hot = await s.call('POST', '/api/distribution/9/reply', { template: 'will_help' });
  s.close();
  assert.equal(generic.body.status, 'new');
  assert.equal(hot.body.status, 'hot');
  assert.equal(s.updates.length, 0);
});

test('a second send is refused with 409 unless forced', async () => {
  const s = start({ leads });
  await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  const again = await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  const forced = await s.call('POST', '/api/contact/5/reply', { template: 'generic', force: true });
  s.close();
  assert.equal(again.status, 409);
  assert.ok(again.body.sent_at);
  assert.equal(forced.status, 200);
  assert.equal(s.mails.length, 2);
});

test('the log is per lead type: the same id in another table is not a duplicate', async () => {
  const s = start({ leads: { ...leads, distribution_submissions: [{ ...contactLead }] } });
  await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  const other = await s.call('POST', '/api/distribution/5/reply', { template: 'generic' });
  s.close();
  assert.equal(other.status, 200);
});

test('validates the id, the template, the lead and its email', async () => {
  const s = start({ leads: { contact_submissions: [{ ...contactLead, id: 6, email: 'not-an-email' }] } });
  const badId = await s.call('POST', '/api/contact/abc/reply', { template: 'generic' });
  const badTemplate = await s.call('POST', '/api/contact/5/reply', { template: 'nope' });
  const missing = await s.call('POST', '/api/contact/99/reply', { template: 'generic' });
  const badEmail = await s.call('POST', '/api/contact/6/reply', { template: 'generic' });
  s.close();
  assert.equal(badId.status, 400);
  assert.equal(badTemplate.status, 400);
  assert.equal(missing.status, 404);
  assert.equal(badEmail.status, 400);
  assert.equal(s.mails.length, 0);
});

test('answers 503 when the log table is missing, and sends nothing', async () => {
  const s = start({ leads, logExists: false });
  const r = await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  s.close();
  assert.equal(r.status, 503);
  assert.equal(s.mails.length, 0);
});

test('a failed send is logged as failed and answers 502, without changing the status', async () => {
  const s = start({ leads, sendMail: async () => { throw new Error('smtp down'); } });
  const r = await s.call('POST', '/api/contact/5/reply', { template: 'will_help' });
  s.close();
  assert.equal(r.status, 502);
  assert.equal(s.log[0].status, 'failed');
  assert.equal(s.updates.length, 0);
});

test('an unconfigured mailer answers 503', async () => {
  const s = start({ leads, sendMail: async () => { const e = new Error('x'); e.code = 'MAIL_NOT_CONFIGURED'; throw e; } });
  const r = await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  s.close();
  assert.equal(r.status, 503);
});

test('preview shows the mail for this lead and sends nothing', async () => {
  const s = start({ leads });
  const r = await s.call('POST', '/api/contact/5/reply-preview', { template: 'generic' });
  s.close();
  assert.equal(r.status, 200);
  assert.equal(r.body.to, 'asha@example.com');
  assert.equal(r.body.sample, false);
  assert.match(r.body.html, /Asha Rao/);
  assert.equal(s.mails.length, 0);
  assert.equal(s.log.length, 0);
});

test('history lists what was sent to the lead', async () => {
  const s = start({ leads });
  await s.call('POST', '/api/contact/5/reply', { template: 'generic' });
  const r = await s.call('GET', '/api/contact/5/replies');
  const empty = await s.call('GET', '/api/distribution/5/replies');
  s.close();
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].template, 'generic');
  assert.equal(empty.body.data.length, 0);
});

test('the real routers refuse a viewer and an anonymous caller', async () => {
  const authorize = require('../middleware/authorize');
  const guarded = (role) => buildRepliesRouter('contact', {
    db: fakeDb({ leads }).db, sendMail: async () => ({}), isValidEmail, getCustom: async () => null, log: { error() {} },
    guard: [(req, res, next) => { if (role) req.user = { email: 'v@x.com', role }; next(); }, authorize(['superadmin', 'admin', 'editor'])],
  });
  for (const [role, expected] of [['viewer', 403], [null, 401]]) {
    const app = express();
    app.use(express.json());
    app.use('/api/contact', guarded(role));
    const server = app.listen(0);
    const status = await new Promise((resolve) => {
      const req = http.request({ port: server.address().port, path: '/api/contact/5/reply', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.end(JSON.stringify({ template: 'generic' }));
    });
    server.close();
    assert.equal(status, expected);
  }
});
