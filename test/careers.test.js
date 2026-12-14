// End-to-end tests for the careers portal on an in-memory Postgres (pg-mem). They never touch a real
// database: the knex instance is built here, not from knexfile.js.
process.env.JWT_SECRET = 'test-secret-for-careers';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261214100000_create_careers_portal');
const careersRouter = require('../routes/careers');
const hrRouter = require('../routes/hrCareers');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');

const PDF = { name: 'cv.pdf', dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF').toString('base64')}` };
const quiet = { error() {} };

async function setup() {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await knex('hr_users').insert({ name: 'Hema HR', email: 'hr@tritorc.com', password: await bcrypt.hash('hr-password-1', 4) });
  const mails = [];
  const sendMail = async (m) => { mails.push(m); };
  const limiter = createRateLimiter({ limit: 1000, windowMs: 60000 });
  const app = express();
  app.use('/api/careers', careersRouter({ db: knex, sendMail, limiter, emailLimiter: limiter, log: quiet }));
  app.use('/api/hr', hrRouter({ db: knex, sendMail, limiter, log: quiet }));
  app.use((err, req, res, next) => { console.error(err); errorHandler(err, req, res, next); });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  const hr = (await call('POST', '/api/hr/auth/login', { email: 'hr@tritorc.com', password: 'hr-password-1' })).body.token;
  return { knex, mails, call, hr, close: () => { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

const lastCode = (mails, to) => {
  const m = [...mails].reverse().find((x) => x.to === to && /code/i.test(x.subject));
  return /\b(\d{6})\b/.exec(m.subject)[1];
};
const jobBody = (over = {}) => ({
  title: 'Field Service Engineer', department: 'Service', location: 'Mumbai', type: 'full-time', openings: 1,
  about: 'About', questions: [{ id: 'q1', text: 'Can you travel?', type: 'yesno', required: true }], ...over,
});
async function openJob(s, over) {
  const j = (await s.call('POST', '/api/hr/jobs', jobBody(over), s.hr)).body.job;
  await s.call('POST', `/api/hr/jobs/${j.id}/status`, { status: 'open' }, s.hr);
  return j;
}
const quick = (job, over = {}) => ({
  jobSlug: job.slug, name: 'Asha Rao', email: 'asha@example.com', phone: '+91 99999 99999', password: 'candidate-pw-1',
  consent: true, startDate: '2027-01-15', cv: PDF, answers: [{ id: 'q1', answer: 'yes' }], ...over,
});
async function quickApply(s, job, over) {
  const b = quick(job, over);
  const start = await s.call('POST', '/api/careers/quick-apply/start', b);
  assert.equal(start.status, 201, JSON.stringify(start.body));
  return s.call('POST', '/api/careers/quick-apply/verify', { email: b.email, code: lastCode(s.mails, b.email) });
}

test('only open roles before their apply-by date are public', async () => {
  const s = await setup();
  const draft = (await s.call('POST', '/api/hr/jobs', jobBody({ title: 'Draft role' }), s.hr)).body.job;
  const past = await openJob(s, { title: 'Past role', applyBy: '2020-01-01' });
  const live = await openJob(s, { title: 'Live role' });
  const list = (await s.call('GET', '/api/careers/jobs')).body.jobs.map((j) => j.slug);
  assert.deepEqual(list, [live.slug]);
  assert.equal((await s.call('GET', `/api/careers/jobs/${draft.slug}`)).status, 404);
  assert.equal((await s.call('GET', `/api/careers/jobs/${past.slug}`)).status, 404);
  await s.close();
});

test('quick apply saves nothing until the email code is confirmed, then creates one account and one application', async () => {
  const s = await setup();
  const job = await openJob(s);
  const b = quick(job);
  assert.equal((await s.call('POST', '/api/careers/quick-apply/start', b)).status, 201);
  assert.equal(Number((await s.knex('careers_candidates').count('* as n').first()).n), 0);
  assert.equal(Number((await s.knex('careers_applications').count('* as n').first()).n), 0);

  const wrong = await s.call('POST', '/api/careers/quick-apply/verify', { email: b.email, code: '000000' });
  assert.equal(wrong.status, 400);
  const ok = await s.call('POST', '/api/careers/quick-apply/verify', { email: b.email, code: lastCode(s.mails, b.email) });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.ok(ok.body.token);
  assert.equal(Number((await s.knex('careers_candidates').count('* as n').first()).n), 1);
  assert.equal(Number((await s.knex('careers_applications').count('* as n').first()).n), 1);
  assert.equal(Number((await s.knex('careers_documents').count('* as n').first()).n), 1);
  assert.ok(s.mails.some((m) => m.to === b.email && /We received your application/.test(m.subject)), 'acknowledgement email');
  // The same code cannot be used twice.
  assert.equal((await s.call('POST', '/api/careers/quick-apply/verify', { email: b.email, code: lastCode(s.mails, b.email) })).status, 400);
  await s.close();
});

test('quick apply: existing account, bad file, missing required answer and honeypot', async () => {
  const s = await setup();
  const job = await openJob(s);
  await quickApply(s, job);
  const again = await s.call('POST', '/api/careers/quick-apply/start', quick(job));
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'account_exists');

  const fake = await s.call('POST', '/api/careers/quick-apply/start', quick(job, { email: 'b@example.com', cv: { name: 'cv.pdf', dataUrl: `data:application/pdf;base64,${Buffer.from('not a pdf').toString('base64')}` } }));
  assert.equal(fake.status, 400);
  assert.ok(fake.body.fields.cv);
  const exe = await s.call('POST', '/api/careers/quick-apply/start', quick(job, { email: 'b@example.com', cv: { name: 'cv.exe', dataUrl: PDF.dataUrl } }));
  assert.ok(exe.body.fields.cv);
  const big = Buffer.concat([Buffer.from('%PDF-1.4'), Buffer.alloc(5 * 1024 * 1024)]);
  const huge = await s.call('POST', '/api/careers/quick-apply/start', quick(job, { email: 'b@example.com', cv: { name: 'cv.pdf', dataUrl: `data:application/pdf;base64,${big.toString('base64')}` } }));
  assert.match(huge.body.fields.cv, /5 MB/);
  const noAnswer = await s.call('POST', '/api/careers/quick-apply/start', quick(job, { email: 'b@example.com', answers: [] }));
  assert.ok(noAnswer.body.fields.answers);
  const before = s.mails.length;
  const bot = await s.call('POST', '/api/careers/quick-apply/start', quick(job, { email: 'bot@example.com', website: 'http://spam' }));
  assert.equal(bot.status, 201);
  assert.equal(s.mails.length, before, 'honeypot sends nothing');
  await s.close();
});

test('sign up with a code, sign in, apply once per role, withdraw and apply again', async () => {
  const s = await setup();
  const job = await openJob(s);
  const start = await s.call('POST', '/api/careers/auth/signup/start', { name: 'Ravi K', email: 'ravi@example.com', phone: '9876543210', password: 'ravi-password', consent: true });
  assert.equal(start.status, 201);
  const v = await s.call('POST', '/api/careers/auth/signup/verify', { email: 'ravi@example.com', code: lastCode(s.mails, 'ravi@example.com') });
  assert.equal(v.status, 201);
  const login = await s.call('POST', '/api/careers/auth/login', { email: 'ravi@example.com', password: 'ravi-password' });
  assert.equal(login.status, 200);
  assert.equal((await s.call('POST', '/api/careers/auth/login', { email: 'ravi@example.com', password: 'nope-nope-1' })).status, 400);
  const token = login.body.token;
  const body = { jobSlug: job.slug, cv: PDF, startDate: '2027-02-01', consent: true, answers: [{ id: 'q1', answer: 'no' }] };
  const a1 = await s.call('POST', '/api/careers/apply', body, token);
  assert.equal(a1.status, 201, JSON.stringify(a1.body));
  assert.equal((await s.call('POST', '/api/careers/apply', body, token)).status, 409);
  assert.equal((await s.call('POST', `/api/careers/applications/${a1.body.applicationId}/withdraw`, {}, token)).status, 200);
  assert.equal((await s.call('POST', '/api/careers/apply', body, token)).status, 201, 'may apply again after withdrawing');
  await s.close();
});

test('a candidate cannot see another candidate, or internal notes and scores', async () => {
  const s = await setup();
  const job = await openJob(s);
  const a = await quickApply(s, job);
  const b = await quickApply(s, job, { email: 'second@example.com', name: 'Second Person' });
  const appA = a.body.applicationId;
  assert.equal((await s.call('GET', `/api/careers/applications/${appA}`, undefined, b.body.token)).status, 404);
  assert.equal((await s.call('POST', `/api/careers/applications/${appA}/messages`, { body: 'hi' }, b.body.token)).status, 404);

  await s.call('POST', `/api/hr/applications/${appA}/notes`, { body: 'SECRET internal note' }, s.hr);
  await s.call('POST', `/api/hr/applications/${appA}/scores`, { rating: 4, recommendation: 'yes', comments: 'SECRET score' }, s.hr);
  const mine = await s.call('GET', `/api/careers/applications/${appA}`, undefined, a.body.token);
  assert.equal(mine.status, 200);
  const text = JSON.stringify(mine.body);
  assert.ok(!text.includes('SECRET'));
  assert.ok(!('scorecards' in mine.body));
  await s.close();
});

test('tokens do not cross: candidate, HR and leads-dashboard tokens', async () => {
  const s = await setup();
  const job = await openJob(s);
  const cand = await quickApply(s, job);
  assert.equal((await s.call('GET', '/api/hr/jobs', undefined, cand.body.token)).status, 401);
  assert.equal((await s.call('GET', '/api/careers/me', undefined, s.hr)).status, 401);
  const leadsToken = jwt.sign({ id: 1, role: 'superadmin' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  assert.equal((await s.call('GET', '/api/hr/jobs', undefined, leadsToken)).status, 401);
  assert.equal((await s.call('GET', '/api/hr/jobs')).status, 401);
  // A disabled HR user loses access straight away.
  await s.knex('hr_users').update({ active: false });
  assert.equal((await s.call('GET', '/api/hr/jobs', undefined, s.hr)).status, 403);
  await s.close();
});

test('HR moves a candidate; hiring needs an accepted offer and closes the role when full', async () => {
  const s = await setup();
  const job = await openJob(s, { openings: 1 });
  const cand = await quickApply(s, job);
  const id = cand.body.applicationId;
  const before = s.mails.length;
  assert.equal((await s.call('POST', `/api/hr/applications/${id}/stage`, { stage: 'shortlisted' }, s.hr)).status, 200);
  assert.equal(s.mails.length, before + 1);
  assert.match(s.mails.at(-1).subject, /shortlisted for Field Service Engineer/);
  assert.equal((await s.call('POST', `/api/hr/applications/${id}/stage`, { stage: 'under_review', sendMessage: false }, s.hr)).status, 200);
  assert.equal(s.mails.length, before + 1, 'silent move sends nothing');

  assert.equal((await s.call('POST', `/api/hr/applications/${id}/stage`, { stage: 'not_selected' }, s.hr)).status, 400, 'needs a reason');
  assert.equal((await s.call('POST', `/api/hr/applications/${id}/stage`, { stage: 'hired' }, s.hr)).status, 409, 'needs accepted offer');

  assert.equal((await s.call('POST', `/api/hr/applications/${id}/interview`, { startsAt: '2020-01-01T10:00:00Z', mode: 'video', place: 'https://meet' }, s.hr)).status, 400);
  const iv = await s.call('POST', `/api/hr/applications/${id}/interview`, { startsAt: '2099-01-01T10:00:00Z', mode: 'video', place: 'https://meet.example/abc', panel: 'A, B' }, s.hr);
  assert.equal(iv.status, 201, JSON.stringify(iv.body));
  assert.equal((await s.call('POST', `/api/careers/applications/${id}/interview`, { action: 'accept' }, cand.body.token)).status, 200);

  assert.equal((await s.call('POST', `/api/hr/applications/${id}/offer`, { position: 'Field Service Engineer', startDate: '2027-03-01' }, s.hr)).status, 201);
  assert.equal((await s.call('POST', `/api/careers/applications/${id}/offer`, { action: 'accept' }, cand.body.token)).status, 200);
  assert.equal((await s.call('POST', `/api/hr/applications/${id}/stage`, { stage: 'hired' }, s.hr)).status, 200);
  assert.equal((await s.knex('careers_jobs').where({ id: job.id }).first()).status, 'closed');
  assert.equal((await s.call('GET', `/api/careers/jobs/${job.slug}`)).status, 404, 'closed role leaves the public site');
  await s.close();
});

test('HR opens and downloads a CV; each view is logged', async () => {
  const s = await setup();
  const job = await openJob(s);
  const cand = await quickApply(s, job);
  const id = cand.body.applicationId;
  const detail = (await s.call('GET', `/api/hr/applications/${id}`, undefined, s.hr)).body;
  const docId = detail.application.cvDocumentId;
  const view = await s.call('GET', `/api/hr/applications/${id}/documents/${docId}`, undefined, s.hr);
  assert.equal(view.status, 200);
  assert.equal(view.headers.get('content-type'), 'application/pdf');
  assert.match(view.headers.get('content-disposition'), /^inline/);
  assert.equal(view.body.subarray(0, 5).toString(), '%PDF-');
  const dl = await s.call('GET', `/api/hr/applications/${id}/documents/${docId}?download=1`, undefined, s.hr);
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
  const actions = (await s.call('GET', '/api/hr/audit', undefined, s.hr)).body.entries.map((e) => e.action);
  assert.ok(actions.includes('cv_view') && actions.includes('cv_download'));
  // The candidate can read their own file but not another candidate's.
  const other = await quickApply(s, job, { email: 'other@example.com' });
  assert.equal((await s.call('GET', `/api/careers/documents/${docId}`, undefined, cand.body.token)).status, 200);
  assert.equal((await s.call('GET', `/api/careers/documents/${docId}`, undefined, other.body.token)).status, 404);
  await s.close();
});

test('a CV used by an application in progress cannot be deleted', async () => {
  const s = await setup();
  const job = await openJob(s);
  const cand = await quickApply(s, job);
  const docs = (await s.call('GET', '/api/careers/documents', undefined, cand.body.token)).body.documents;
  assert.equal((await s.call('DELETE', `/api/careers/documents/${docs[0].id}`, undefined, cand.body.token)).status, 409);
  await s.call('POST', `/api/careers/applications/${cand.body.applicationId}/withdraw`, {}, cand.body.token);
  assert.equal((await s.call('DELETE', `/api/careers/documents/${docs[0].id}`, undefined, cand.body.token)).status, 200);
  await s.close();
});

test('job alerts: confirm first, one email per publish, unsubscribe stops them', async () => {
  const s = await setup();
  await s.call('POST', '/api/careers/alerts', { email: 'watch@example.com', department: 'Service' });
  await s.call('POST', '/api/careers/alerts', { email: 'other@example.com', department: 'Sales' });
  const token = /token=([0-9a-f]+)/.exec(s.mails.find((m) => m.to === 'watch@example.com').text)[1];

  const unconfirmed = await openJob(s, { title: 'Before confirm' });
  assert.ok(!s.mails.some((m) => /New role at Tritorc/.test(m.subject)), 'no alert before the address is confirmed');

  assert.equal((await s.call('GET', `/api/careers/alerts/confirm?token=${token}`)).status, 200);
  const j = (await s.call('POST', '/api/hr/jobs', jobBody({ title: 'Service Lead' }), s.hr)).body.job;
  const pub = await s.call('POST', `/api/hr/jobs/${j.id}/status`, { status: 'open' }, s.hr);
  assert.equal(pub.body.alertsSent, 1);
  const alerts = s.mails.filter((m) => /New role at Tritorc/.test(m.subject));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].to, 'watch@example.com');
  assert.match(alerts[0].text, /alerts\/unsubscribe\?token=/);

  // Re-publishing the same role does not email again.
  await s.call('POST', `/api/hr/jobs/${j.id}/status`, { status: 'on_hold' }, s.hr);
  await s.call('POST', `/api/hr/jobs/${j.id}/status`, { status: 'open' }, s.hr);
  assert.equal(s.mails.filter((m) => /New role at Tritorc/.test(m.subject)).length, 1);

  await s.call('GET', `/api/careers/alerts/unsubscribe?token=${token}`);
  const j2 = (await s.call('POST', '/api/hr/jobs', jobBody({ title: 'Another service role' }), s.hr)).body.job;
  assert.equal((await s.call('POST', `/api/hr/jobs/${j2.id}/status`, { status: 'open' }, s.hr)).body.alertsSent, 0);
  void unconfirmed;
  await s.close();
});

test('export and delete account', async () => {
  const s = await setup();
  const job = await openJob(s);
  const cand = await quickApply(s, job);
  const exp = await s.call('GET', '/api/careers/me/export', undefined, cand.body.token);
  assert.equal(exp.status, 200);
  assert.equal(exp.body.applications.length, 1);
  assert.equal((await s.call('DELETE', '/api/careers/me', { password: 'wrong-wrong' }, cand.body.token)).status, 400);
  assert.equal((await s.call('DELETE', '/api/careers/me', { password: 'candidate-pw-1' }, cand.body.token)).status, 200);
  for (const t of ['careers_candidates', 'careers_applications', 'careers_documents', 'careers_messages']) {
    assert.equal(Number((await s.knex(t).count('* as n').first()).n), 0, t);
  }
  await s.close();
});

test('password reset by email code', async () => {
  const s = await setup();
  const job = await openJob(s);
  await quickApply(s, job);
  await s.call('POST', '/api/careers/auth/reset/start', { email: 'asha@example.com' });
  const r = await s.call('POST', '/api/careers/auth/reset/confirm', { email: 'asha@example.com', code: lastCode(s.mails, 'asha@example.com'), password: 'brand-new-pass' });
  assert.equal(r.status, 200);
  assert.equal((await s.call('POST', '/api/careers/auth/login', { email: 'asha@example.com', password: 'brand-new-pass' })).status, 200);
  // Unknown email: same answer, no mail.
  const n = s.mails.length;
  assert.equal((await s.call('POST', '/api/careers/auth/reset/start', { email: 'nobody@example.com' })).status, 201);
  assert.equal(s.mails.length, n);
  await s.close();
});

test('HR settings: change own password, add a colleague, turn a login off, reset a password', async () => {
  const s = await setup();
  const login = (email, password) => s.call('POST', '/api/hr/auth/login', { email, password });

  // Own password: wrong current, too short, same as current, then success.
  const pw = (currentPassword, newPassword) => s.call('POST', '/api/hr/me/password', { currentPassword, newPassword }, s.hr);
  assert.equal((await pw('wrong-password', 'a-new-password')).body.fields.currentPassword.length > 0, true);
  assert.equal((await pw('hr-password-1', 'short')).status, 400);
  assert.equal((await pw('hr-password-1', 'hr-password-1')).status, 400);
  assert.equal((await pw('hr-password-1', 'a-new-password')).status, 200);
  assert.equal((await login('hr@tritorc.com', 'hr-password-1')).status, 400);
  assert.equal((await login('hr@tritorc.com', 'a-new-password')).status, 200);

  // Add a colleague: validation, duplicate (any case), then they can log in. Passwords are never returned.
  assert.equal((await s.call('POST', '/api/hr/users', { name: '', email: 'bad', password: 'x' }, s.hr)).status, 400);
  const added = await s.call('POST', '/api/hr/users', { name: 'Ravi Recruiter', email: 'Ravi@Tritorc.com', password: 'temporary-pass-1' }, s.hr);
  assert.equal(added.status, 201);
  assert.equal(added.body.user.email, 'ravi@tritorc.com');
  assert.equal(JSON.stringify(added.body).includes('password'), false);
  assert.equal((await s.call('POST', '/api/hr/users', { name: 'Ravi Two', email: 'ravi@tritorc.com', password: 'temporary-pass-2' }, s.hr)).status, 400);
  const ravi = (await login('ravi@tritorc.com', 'temporary-pass-1')).body;
  assert.ok(ravi.token);
  assert.equal((await s.call('GET', '/api/hr/users', undefined, ravi.token)).body.users.length, 2);

  // Reset a colleague's password; not your own through that route.
  const id = added.body.user.id;
  const me = (await s.call('GET', '/api/hr/me', undefined, s.hr)).body.user.id;
  assert.equal((await s.call('POST', `/api/hr/users/${me}/password`, { newPassword: 'another-password' }, s.hr)).status, 400);
  assert.equal((await s.call('POST', `/api/hr/users/${id}/password`, { newPassword: 'reset-by-hema-1' }, s.hr)).status, 200);
  assert.equal((await login('ravi@tritorc.com', 'temporary-pass-1')).status, 400);
  assert.equal((await login('ravi@tritorc.com', 'reset-by-hema-1')).status, 200);

  // Turn a login off: they lose access at once; you cannot turn off yourself; turn back on.
  assert.equal((await s.call('POST', `/api/hr/users/${me}/active`, { active: false }, s.hr)).status, 400);
  assert.equal((await s.call('POST', `/api/hr/users/${id}/active`, { active: false }, s.hr)).status, 200);
  assert.equal((await s.call('GET', '/api/hr/jobs', undefined, ravi.token)).status, 403);
  assert.equal((await login('ravi@tritorc.com', 'reset-by-hema-1')).status, 400);
  assert.equal((await s.call('POST', `/api/hr/users/${id}/active`, { active: true }, s.hr)).status, 200);
  assert.equal((await login('ravi@tritorc.com', 'reset-by-hema-1')).status, 200);

  // Every change is in the audit log, and no password is.
  const audit = (await s.call('GET', '/api/hr/audit', undefined, s.hr)).body.entries;
  for (const a of ['password_change', 'hr_user_create', 'hr_user_password_reset', 'hr_user_disable', 'hr_user_enable']) assert.ok(audit.some((e) => e.action === a), a);
  assert.equal(JSON.stringify(audit).includes('temporary-pass'), false);
  await s.close();
});
