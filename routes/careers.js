// Public careers API and the candidate area. Mounted at /api/careers (before the 100 MB body parser: its
// own 12 MB limit covers a CV sent as base64).
//
// Public:    GET /jobs, GET /jobs/:slug, GET /filters, POST /alerts, GET /alerts/confirm, GET /alerts/unsubscribe,
//            POST /auth/signup/start, POST /auth/signup/verify, POST /auth/login,
//            POST /auth/reset/start, POST /auth/reset/confirm,
//            POST /quick-apply/start, POST /quick-apply/verify
// Candidate (Bearer token): /me, /documents, /apply, /applications ...
const express = require('express');
const bcrypt = require('bcrypt');
const c = require('../utils/careers');
const { createRateLimiter } = require('../utils/rateLimit');

const CODE_MINUTES = 15;
const MAX_CODE_TRIES = 5;
const DONE_STAGES = ['not_selected', 'withdrawn', 'hired'];

function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const log = deps.log || console;
  const now = deps.now || (() => new Date());
  const ipLimit = deps.limiter || createRateLimiter({ limit: 20, windowMs: 10 * 60 * 1000 });
  const emailLimit = deps.emailLimiter || createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });
  const SITE = (process.env.CAREERS_SITE_URL || 'https://www.tritorc.com/careers/jobs').replace(/\/$/, '');
  const candidateOnly = c.requireToken('candidate', 'candidate');

  const json = express.json({ limit: '12mb' });
  router.use(json);

  const mail = (args) => c.notify({ db, sendMail, log, ...args });
  const tooMany = (res, wait) => {
    res.set('Retry-After', String(wait));
    return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
  };
  // Every public write goes through this: per-IP limit and a honeypot field bots fill in.
  const guard = (req, res) => {
    const hit = ipLimit.take(req.ip);
    if (!hit.allowed) { tooMany(res, hit.retryAfterSec); return false; }
    if (req.body && req.body.website) { res.status(201).json({ ok: true }); return false; } // pretend success
    return true;
  };
  const tokenFor = (cand) => c.signToken('candidate', { id: cand.id, email: cand.email }, '7d');
  const me = (cand) => ({
    id: cand.id, name: cand.name, email: cand.email, phone: cand.phone, location: cand.location,
    headline: cand.headline, talentPool: cand.talent_pool, profile: c.asJson(cand.profile, {}),
  });
  const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

  // ---- jobs -------------------------------------------------------------------------------------------------
  router.get('/jobs', wrap(async (req, res) => {
    const q = c.clean(req.query.q, 80).toLowerCase();
    const dept = c.clean(req.query.department, 100);
    const loc = c.clean(req.query.location, 100);
    let query = c.openJobs(db, now()).orderBy('published_at', 'desc');
    if (dept) query = query.andWhere('department', dept);
    if (loc) query = query.andWhere('location', loc);
    let rows = await query;
    if (q) rows = rows.filter((r) => `${r.title} ${r.department} ${r.location} ${c.asJson(r.skills, []).join(' ')}`.toLowerCase().includes(q));
    res.json({ jobs: rows.map(c.publicJob) });
  }));

  router.get('/filters', wrap(async (req, res) => {
    const rows = await c.openJobs(db, now());
    const uniq = (key) => [...new Set(rows.map((r) => r[key]))].sort();
    res.json({ departments: uniq('department'), locations: uniq('location'), types: uniq('job_type') });
  }));

  router.get('/jobs/:slug', wrap(async (req, res) => {
    const row = await c.openJobs(db, now()).andWhere('slug', req.params.slug).first();
    if (!row) return res.status(404).json({ error: 'This role is no longer open.' });
    res.json({ job: c.publicJob(row) });
  }));

  // ---- job alerts -------------------------------------------------------------------------------------------
  router.post('/alerts', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    if (!c.isValidEmail(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    const department = c.clean(req.body.department, 100) || null;
    const location = c.clean(req.body.location, 100) || null;
    const existing = await db('careers_job_alerts')
      .where({ email, department, location }).whereNull('unsubscribed_at').first();
    // Same answer whether or not it already existed, so the form cannot be used to probe addresses.
    if (!existing) {
      const token = c.newToken();
      await db('careers_job_alerts').insert({ email, department, location, token });
      await mail({
        to: email, kind: 'alert_confirm', subject: 'Confirm your Tritorc job alert',
        text: `Hello,\n\nPlease confirm that you want job alerts from Tritorc${department ? ` for ${department}` : ''}${location ? ` in ${location}` : ''}:\n\n${SITE}/alerts/confirm?token=${token}\n\nIf you did not ask for this, ignore this email and nothing will be sent.\n\nTritorc Careers`,
      });
    }
    res.status(201).json({ ok: true, message: 'Check your email to confirm your job alert.' });
  }));

  router.get('/alerts/confirm', wrap(async (req, res) => {
    const n = await db('careers_job_alerts').where({ token: String(req.query.token || '') }).whereNull('unsubscribed_at')
      .update({ confirmed_at: now() });
    if (!n) return res.status(404).json({ error: 'This link is not valid.' });
    res.json({ ok: true, message: 'Your job alert is on.' });
  }));

  router.get('/alerts/unsubscribe', wrap(async (req, res) => {
    const n = await db('careers_job_alerts').where({ token: String(req.query.token || '') }).update({ unsubscribed_at: now() });
    if (!n) return res.status(404).json({ error: 'This link is not valid.' });
    res.json({ ok: true, message: 'You will not receive any more job alerts.' });
  }));

  // ---- email codes ------------------------------------------------------------------------------------------
  async function issueCode(email, purpose, payload) {
    await db('careers_email_codes').where({ email, purpose }).whereNull('used_at').del();
    const code = c.newCode();
    await db('careers_email_codes').insert({
      email, purpose, code_hash: c.hashCode(email, code), payload: payload ? JSON.stringify(payload) : null,
      expires_at: new Date(now().getTime() + CODE_MINUTES * 60000),
    });
    return code;
  }
  // Returns { payload } when the code is right, or { error }.
  async function checkCode(email, purpose, code) {
    const row = await db('careers_email_codes').where({ email, purpose }).whereNull('used_at').orderBy('id', 'desc').first();
    if (!row || new Date(row.expires_at) < now()) return { error: 'This code has expired. Please ask for a new one.' };
    if (row.attempts >= MAX_CODE_TRIES) return { error: 'Too many wrong codes. Please ask for a new one.' };
    const given = c.hashCode(email, String(code || '').trim());
    if (!c.safeEqual(given, row.code_hash)) {
      await db('careers_email_codes').where({ id: row.id }).update({ attempts: Number(row.attempts) + 1 });
      return { error: 'That code is not right.' };
    }
    await db('careers_email_codes').where({ id: row.id }).update({ used_at: now() });
    return { payload: typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload };
  }
  const sendCode = (email, code, why) => mail({
    to: email, kind: 'code', subject: `Your Tritorc Careers code: ${code}`,
    text: `Hello,\n\nYour code to ${why} is ${code}. It works for ${CODE_MINUTES} minutes.\n\nIf you did not ask for this, ignore this email.\n\nTritorc Careers`,
  });

  function checkPerson(body, { needPassword }) {
    const fields = {};
    const name = c.clean(body.name, 200);
    const email = c.clean(body.email, 254).toLowerCase();
    const phone = c.clean(body.phone, 40);
    if (!name) fields.name = 'Please enter your full name.';
    if (!c.isValidEmail(email)) fields.email = 'Please enter a valid email address.';
    if (!c.validPhone(phone)) fields.phone = 'Please enter a mobile number.';
    if (needPassword && !c.validPassword(body.password)) fields.password = 'Use at least 8 characters.';
    if (body.consent !== true) fields.consent = 'Please accept the declaration, Terms and Privacy Policy.';
    return { fields, name, email, phone };
  }

  // ---- sign up ----------------------------------------------------------------------------------------------
  router.post('/auth/signup/start', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const p = checkPerson(req.body, { needPassword: true });
    if (Object.keys(p.fields).length) return res.status(400).json({ error: 'Please check the form.', fields: p.fields });
    if (!emailLimit.take(p.email).allowed) return tooMany(res, 3600);
    if (await db('careers_candidates').where({ email: p.email }).first()) {
      return res.status(409).json({ error: 'An account with this email already exists. Please sign in.', code: 'account_exists' });
    }
    const code = await issueCode(p.email, 'signup', {
      name: p.name, phone: p.phone, location: c.clean(req.body.location, 120) || null,
      passwordHash: await bcrypt.hash(req.body.password, 10), talentPool: req.body.talentPool === true,
      consentAt: now().toISOString(),
    });
    await sendCode(p.email, code, 'create your Tritorc Careers account');
    res.status(201).json({ ok: true });
  }));

  async function createCandidate(trx, email, d) {
    const [row] = await trx('careers_candidates').insert({
      name: d.name, email, phone: d.phone, location: d.location, password: d.passwordHash,
      talent_pool: !!d.talentPool, consent_at: d.consentAt,
    }).returning('*');
    return row;
  }

  router.post('/auth/signup/verify', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    const r = await checkCode(email, 'signup', req.body.code);
    if (r.error) return res.status(400).json({ error: r.error });
    let cand;
    try { cand = await createCandidate(db, email, r.payload); }
    catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'An account with this email already exists. Please sign in.', code: 'account_exists' });
      throw err;
    }
    res.status(201).json({ token: tokenFor(cand), candidate: me(cand) });
  }));

  router.post('/auth/login', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    const cand = await db('careers_candidates').where({ email }).first();
    // Compare even when there is no account, so timing does not reveal which emails exist.
    const ok = await bcrypt.compare(String(req.body.password || ''), cand ? cand.password : '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
    if (!cand || !ok) return res.status(400).json({ error: 'Email or password is not right.' });
    res.json({ token: tokenFor(cand), candidate: me(cand) });
  }));

  router.post('/auth/reset/start', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    if (c.isValidEmail(email) && emailLimit.take(email).allowed && (await db('careers_candidates').where({ email }).first())) {
      await sendCode(email, await issueCode(email, 'reset'), 'reset your Tritorc Careers password');
    }
    res.status(201).json({ ok: true, message: 'If this email has an account, a code is on its way.' });
  }));

  router.post('/auth/reset/confirm', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    if (!c.validPassword(req.body.password)) return res.status(400).json({ error: 'Use at least 8 characters.', fields: { password: 'Use at least 8 characters.' } });
    const r = await checkCode(email, 'reset', req.body.code);
    if (r.error) return res.status(400).json({ error: r.error });
    await db('careers_candidates').where({ email }).update({ password: await bcrypt.hash(req.body.password, 10) });
    res.json({ ok: true });
  }));

  // ---- applying ---------------------------------------------------------------------------------------------
  const startDate = (value) => {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : '';
    return d && !Number.isNaN(Date.parse(d)) ? d : null;
  };

  // Creates the application (and its first thread line) and emails the acknowledgement.
  async function createApplication(trx, { job, cand, cvId, body, source }) {
    const sd = startDate(body.startDate);
    if (!sd) throw Object.assign(new Error('Please say when you can start.'), { status: 400, fields: { startDate: 'Please choose a date.' } });
    const a = c.checkAnswers(c.asJson(job.questions, []), body.answers);
    if (a.error) throw Object.assign(new Error(a.error), { status: 400 });
    let app;
    try {
      [app] = await trx('careers_applications').insert({
        job_id: job.id, candidate_id: cand.id, cv_document_id: cvId, source,
        cover_note: c.cleanText(body.coverNote, 5000) || null, start_date: sd, answers: JSON.stringify(a.answers),
        links: JSON.stringify({ linkedin: c.clean(body.linkedin, 300), portfolio: c.clean(body.portfolio, 300) }),
      }).returning('*');
    } catch (err) {
      if (err.code === '23505') throw Object.assign(new Error('You have already applied for this role.'), { status: 409 });
      throw err;
    }
    await trx('careers_messages').insert({ application_id: app.id, kind: 'status', body: 'Application received' });
    return app;
  }
  const acknowledge = async (job, cand, app) => {
    const [subject, text] = await c.stageMail(db, 'applied', { name: cand.name, job: job.title });
    await mail({ to: cand.email, kind: 'applied', subject, text, applicationId: app.id });
  };

  const jobBySlug = (slug) => c.openJobs(db, now()).andWhere('slug', String(slug || '')).first();
  const sendFailure = (res, err) => {
    if (err.status) return res.status(err.status).json({ error: err.message, fields: err.fields });
    throw err;
  };

  // Quick apply: nothing is saved until the email code is confirmed (the details wait in the code row).
  router.post('/quick-apply/start', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const b = req.body;
    const p = checkPerson(b, { needPassword: true });
    const job = await jobBySlug(b.jobSlug);
    if (!job) return res.status(404).json({ error: 'This role is no longer open.' });
    const f = c.readFile(b.cv);
    if (f.error) p.fields.cv = f.error;
    if (!startDate(b.startDate)) p.fields.startDate = 'Please choose a date.';
    const a = c.checkAnswers(c.asJson(job.questions, []), b.answers);
    if (a.error) p.fields.answers = a.error;
    if (Object.keys(p.fields).length) return res.status(400).json({ error: 'Please check the form.', fields: p.fields });
    if (!emailLimit.take(p.email).allowed) return tooMany(res, 3600);
    if (await db('careers_candidates').where({ email: p.email }).first()) {
      return res.status(409).json({ error: 'You already have an account. Please sign in to apply.', code: 'account_exists' });
    }
    const code = await issueCode(p.email, 'quick_apply', {
      jobId: job.id, name: p.name, phone: p.phone, location: c.clean(b.location, 120) || null,
      passwordHash: await bcrypt.hash(b.password, 10), talentPool: b.talentPool === true, consentAt: now().toISOString(),
      startDate: startDate(b.startDate), answers: b.answers, coverNote: b.coverNote, linkedin: b.linkedin, portfolio: b.portfolio,
      cv: { name: f.file.name, type: f.file.type, b64: f.file.data.toString('base64') },
    });
    await sendCode(p.email, code, `confirm your application for ${job.title}`);
    res.status(201).json({ ok: true });
  }));

  router.post('/quick-apply/verify', wrap(async (req, res) => {
    if (!guard(req, res)) return;
    const email = c.clean(req.body.email, 254).toLowerCase();
    const r = await checkCode(email, 'quick_apply', req.body.code);
    if (r.error) return res.status(400).json({ error: r.error });
    const d = r.payload;
    const job = await db('careers_jobs').where({ id: d.jobId }).first();
    if (!job || job.status !== 'open') return res.status(404).json({ error: 'This role is no longer open.' });
    try {
      const out = await db.transaction(async (trx) => {
        if (await trx('careers_candidates').where({ email }).first()) {
          throw Object.assign(new Error('You already have an account. Please sign in to apply.'), { status: 409 });
        }
        const cand = await createCandidate(trx, email, d);
        const [doc] = await trx('careers_documents').insert({
          candidate_id: cand.id, kind: 'cv', file_name: d.cv.name, content_type: d.cv.type,
          size_bytes: Buffer.from(d.cv.b64, 'base64').length, data: Buffer.from(d.cv.b64, 'base64'),
        }).returning('id');
        const app = await createApplication(trx, { job, cand, cvId: doc.id || doc, body: d, source: 'quick_apply' });
        return { cand, app };
      });
      await acknowledge(job, out.cand, out.app);
      res.status(201).json({ token: tokenFor(out.cand), candidate: me(out.cand), applicationId: out.app.id });
    } catch (err) { sendFailure(res, err); }
  }));

  // ---- candidate area ---------------------------------------------------------------------------------------
  router.use(candidateOnly);
  const myself = () => async (req, res, next) => {
    const cand = await db('careers_candidates').where({ id: req.candidate.id }).first();
    if (!cand) return res.status(401).json({ error: 'Please sign in.' });
    req.cand = cand;
    next();
  };
  router.use((req, res, next) => myself()(req, res, next).catch(next));

  router.get('/me', (req, res) => res.json({ candidate: me(req.cand) }));

  router.patch('/me', wrap(async (req, res) => {
    const b = req.body;
    const upd = {};
    if (b.name !== undefined) { upd.name = c.clean(b.name, 200); if (!upd.name) return res.status(400).json({ error: 'Name is required.' }); }
    if (b.phone !== undefined) { if (!c.validPhone(b.phone)) return res.status(400).json({ error: 'Enter a valid mobile number.' }); upd.phone = c.clean(b.phone, 40); }
    if (b.location !== undefined) upd.location = c.clean(b.location, 120) || null;
    if (b.headline !== undefined) upd.headline = c.clean(b.headline, 200) || null;
    if (b.talentPool !== undefined) upd.talent_pool = b.talentPool === true;
    if (b.profile && typeof b.profile === 'object' && !Array.isArray(b.profile)) {
      const keep = {};
      for (const k of ['yearsExperience', 'currentRole', 'currentCompany', 'noticePeriod', 'expectedSalary', 'linkedin', 'portfolio', 'otherLink', 'summary']) {
        if (b.profile[k] !== undefined) keep[k] = c.clean(String(b.profile[k]), 500);
      }
      if (Array.isArray(b.profile.skills)) keep.skills = b.profile.skills.slice(0, 40).map((s) => c.clean(String(s), 60)).filter(Boolean);
      for (const k of ['work', 'education']) {
        if (Array.isArray(b.profile[k])) keep[k] = b.profile[k].slice(0, 20).map((e) => Object.fromEntries(Object.entries(e || {}).slice(0, 8).map(([x, y]) => [c.clean(x, 30), c.clean(String(y), 600)])));
      }
      upd.profile = JSON.stringify({ ...c.asJson(req.cand.profile, {}), ...keep });
    }
    await db('careers_candidates').where({ id: req.cand.id }).update(upd);
    res.json({ candidate: me(await db('careers_candidates').where({ id: req.cand.id }).first()) });
  }));

  // Documents (CVs, cover letters, certificates)
  const docMeta = (d) => ({ id: d.id, kind: d.kind, name: d.file_name, size: d.size_bytes, addedAt: d.created_at });
  router.get('/documents', wrap(async (req, res) => {
    const rows = await db('careers_documents').where({ candidate_id: req.cand.id }).select('id', 'kind', 'file_name', 'size_bytes', 'created_at').orderBy('id', 'desc');
    res.json({ documents: rows.map(docMeta) });
  }));
  router.post('/documents', wrap(async (req, res) => {
    const f = c.readFile(req.body.file);
    if (f.error) return res.status(400).json({ error: f.error });
    const kind = ['cv', 'cover_letter', 'other'].includes(req.body.kind) ? req.body.kind : 'cv';
    const count = Number((await db('careers_documents').where({ candidate_id: req.cand.id }).count('id as n').first()).n);
    if (count >= 15) return res.status(400).json({ error: 'You can keep up to 15 documents. Please remove one first.' });
    const [row] = await db('careers_documents').insert({
      candidate_id: req.cand.id, kind, file_name: f.file.name, content_type: f.file.type, size_bytes: f.file.data.length, data: f.file.data,
    }).returning('*');
    res.status(201).json({ document: docMeta(row) });
  }));
  router.get('/documents/:id', wrap(async (req, res) => {
    const d = await db('careers_documents').where({ id: Number(req.params.id), candidate_id: req.cand.id }).first();
    if (!d) return res.status(404).json({ error: 'File not found.' });
    sendFile(res, d, req.query.download === '1');
  }));
  router.delete('/documents/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const d = await db('careers_documents').where({ id, candidate_id: req.cand.id }).first();
    if (!d) return res.status(404).json({ error: 'File not found.' });
    const used = await db('careers_applications').whereNotIn('stage', DONE_STAGES)
      .andWhere((q) => q.where('cv_document_id', id).orWhere('cover_letter_document_id', id)).first();
    if (used) return res.status(409).json({ error: 'This file is used by an application in progress, so it cannot be removed.' });
    await db('careers_documents').where({ id }).del();
    res.json({ ok: true });
  }));

  // Apply while signed in
  router.post('/apply', wrap(async (req, res) => {
    const b = req.body;
    const job = await jobBySlug(b.jobSlug);
    if (!job) return res.status(404).json({ error: 'This role is no longer open.' });
    let cvId = Number(b.cvDocumentId) || null;
    try {
      const out = await db.transaction(async (trx) => {
        if (cvId) {
          if (!(await trx('careers_documents').where({ id: cvId, candidate_id: req.cand.id }).first())) {
            throw Object.assign(new Error('Choose one of your saved CVs or upload a new one.'), { status: 400 });
          }
        } else {
          const f = c.readFile(b.cv);
          if (f.error) throw Object.assign(new Error(f.error), { status: 400, fields: { cv: f.error } });
          const [d] = await trx('careers_documents').insert({
            candidate_id: req.cand.id, kind: 'cv', file_name: f.file.name, content_type: f.file.type, size_bytes: f.file.data.length, data: f.file.data,
          }).returning('id');
          cvId = d.id || d;
        }
        if (b.consent !== true) throw Object.assign(new Error('Please accept the declaration.'), { status: 400, fields: { consent: 'Please accept the declaration.' } });
        const phone = c.clean(b.phone, 40);
        if (phone && c.validPhone(phone) && phone !== req.cand.phone) await trx('careers_candidates').where({ id: req.cand.id }).update({ phone });
        return createApplication(trx, { job, cand: req.cand, cvId, body: b, source: 'portal' });
      });
      await acknowledge(job, req.cand, out);
      res.status(201).json({ applicationId: out.id });
    } catch (err) { sendFailure(res, err); }
  }));

  // ---- my applications --------------------------------------------------------------------------------------
  const summary = (a, j) => ({
    id: a.id, stage: a.stage, stageLabel: c.STAGE_LABELS[a.stage], appliedAt: a.created_at, updatedAt: a.updated_at,
    job: { slug: j.slug, title: j.title, department: j.department, location: j.location, status: j.status },
  });
  router.get('/applications', wrap(async (req, res) => {
    const rows = await db('careers_applications as a').join('careers_jobs as j', 'j.id', 'a.job_id')
      .where('a.candidate_id', req.cand.id).orderBy('a.id', 'desc')
      .select('a.*', 'j.slug', 'j.title', 'j.department', 'j.location', 'j.status as job_status');
    res.json({ applications: rows.map((r) => summary(r, { ...r, status: r.job_status })) });
  }));

  const myApp = async (req, res) => {
    const a = await db('careers_applications').where({ id: Number(req.params.id), candidate_id: req.cand.id }).first();
    if (!a) res.status(404).json({ error: 'Application not found.' });
    return a;
  };

  router.get('/applications/:id', wrap(async (req, res) => {
    const a = await myApp(req, res); if (!a) return;
    const j = await db('careers_jobs').where({ id: a.job_id }).first();
    // Internal notes and scorecards are never read here.
    const messages = await db('careers_messages').where({ application_id: a.id }).whereIn('kind', ['candidate', 'hr', 'status']).orderBy('id');
    const interview = await db('careers_interviews').where({ application_id: a.id }).orderBy('id', 'desc').first();
    const offer = await db('careers_offers').where({ application_id: a.id }).orderBy('id', 'desc').first();
    res.json({
      application: { ...summary(a, j), answers: c.asJson(a.answers, []), startDate: a.start_date },
      messages: messages.map((m) => ({ id: m.id, kind: m.kind, author: m.author, body: m.body, at: m.created_at })),
      interview: interview && { id: interview.id, startsAt: interview.starts_at, mode: interview.mode, place: interview.place, panel: interview.panel, status: interview.status },
      offer: offer && { id: offer.id, position: offer.position, startDate: offer.start_date, note: offer.note, status: offer.status },
    });
  }));

  router.post('/applications/:id/messages', wrap(async (req, res) => {
    const a = await myApp(req, res); if (!a) return;
    const body = c.cleanText(req.body.body, 4000);
    if (!body) return res.status(400).json({ error: 'Write a message first.' });
    const [m] = await db('careers_messages').insert({ application_id: a.id, kind: 'candidate', author: req.cand.name, body }).returning('*');
    res.status(201).json({ message: { id: m.id, kind: m.kind, author: m.author, body: m.body, at: m.created_at } });
  }));

  router.post('/applications/:id/withdraw', wrap(async (req, res) => {
    const a = await myApp(req, res); if (!a) return;
    if (DONE_STAGES.includes(a.stage)) return res.status(409).json({ error: 'This application is already closed.' });
    await db('careers_applications').where({ id: a.id }).update({ stage: 'withdrawn', updated_at: now() });
    await db('careers_messages').insert({ application_id: a.id, kind: 'status', body: 'Application withdrawn by the candidate' });
    res.json({ ok: true });
  }));

  router.post('/applications/:id/interview', wrap(async (req, res) => {
    const a = await myApp(req, res); if (!a) return;
    const iv = await db('careers_interviews').where({ application_id: a.id }).orderBy('id', 'desc').first();
    if (!iv || iv.status === 'done') return res.status(404).json({ error: 'There is no interview to respond to.' });
    const action = req.body.action;
    if (!['accept', 'reschedule'].includes(action)) return res.status(400).json({ error: 'Choose accept or reschedule.' });
    await db('careers_interviews').where({ id: iv.id }).update({ status: action === 'accept' ? 'accepted' : 'reschedule_requested' });
    const note = c.cleanText(req.body.note, 1000);
    await db('careers_messages').insert({
      application_id: a.id, kind: 'status',
      body: action === 'accept' ? 'Candidate confirmed the interview' : `Candidate asked for another interview time${note ? `: ${note}` : ''}`,
    });
    res.json({ ok: true });
  }));

  router.post('/applications/:id/offer', wrap(async (req, res) => {
    const a = await myApp(req, res); if (!a) return;
    const of = await db('careers_offers').where({ application_id: a.id, status: 'offered' }).orderBy('id', 'desc').first();
    if (!of) return res.status(404).json({ error: 'There is no offer waiting for your answer.' });
    const action = req.body.action;
    if (!['accept', 'decline'].includes(action)) return res.status(400).json({ error: 'Choose accept or decline.' });
    await db('careers_offers').where({ id: of.id }).update({ status: action === 'accept' ? 'accepted' : 'declined' });
    await db('careers_messages').insert({ application_id: a.id, kind: 'status', body: action === 'accept' ? 'Candidate accepted the offer' : 'Candidate declined the offer' });
    res.json({ ok: true });
  }));

  // ---- your data --------------------------------------------------------------------------------------------
  router.get('/me/export', wrap(async (req, res) => {
    const apps = await db('careers_applications as a').join('careers_jobs as j', 'j.id', 'a.job_id').where('a.candidate_id', req.cand.id)
      .select('a.id', 'a.stage', 'a.created_at', 'a.answers', 'a.cover_note', 'a.links', 'a.start_date', 'j.title');
    for (const a of apps) {
      a.messages = (await db('careers_messages').where({ application_id: a.id }).whereIn('kind', ['candidate', 'hr', 'status']).orderBy('id'))
        .map((m) => ({ kind: m.kind, author: m.author, body: m.body, at: m.created_at }));
    }
    const docs = await db('careers_documents').where({ candidate_id: req.cand.id }).select('id', 'kind', 'file_name', 'size_bytes', 'created_at');
    res.set('Content-Disposition', 'attachment; filename="my-tritorc-careers-data.json"');
    res.json({ exportedAt: now(), candidate: me(req.cand), consentAt: req.cand.consent_at, documents: docs, applications: apps });
  }));

  router.delete('/me', wrap(async (req, res) => {
    if (!(await bcrypt.compare(String(req.body.password || ''), req.cand.password))) {
      return res.status(400).json({ error: 'Your password is not right.' });
    }
    await db('careers_candidates').where({ id: req.cand.id }).del(); // documents and applications go with it
    res.json({ ok: true });
  }));

  return router;
}

// Sends a stored file to the browser: shown in the page, or as a download with ?download=1.
function sendFile(res, d, download) {
  const safe = d.file_name.replace(/[^\w.\- ]+/g, '_');
  res.set({
    'Content-Type': d.content_type,
    'Content-Length': String(d.data.length),
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${safe}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  });
  res.end(d.data);
}

module.exports = buildRouter;
module.exports.sendFile = sendFile;
