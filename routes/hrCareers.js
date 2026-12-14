// HR area of the careers portal. Mounted at /api/hr. Every route except /auth/login needs an HR token
// (signed apart from the leads dashboard's tokens, so one login never opens the other).
//
// Today there is one HR role, hr_admin, who can do everything. The role is read from the token on every
// request, so splitting it later (recruiter, hiring manager) only changes the checks, not the data.
const express = require('express');
const bcrypt = require('bcrypt');
const c = require('../utils/careers');
const { sendFile } = require('./careers');
const { createRateLimiter } = require('../utils/rateLimit');

const JOB_TYPES = ['full-time', 'contract', 'internship'];
const JOB_STATUSES = ['draft', 'open', 'on_hold', 'closed'];
const MOVABLE = ['applied', 'under_review', 'shortlisted', 'interview', 'offer', 'hired', 'not_selected'];
const MODES = ['video', 'in_person', 'phone'];
const RECOMMENDATIONS = ['strong_yes', 'yes', 'no', 'strong_no'];

function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const log = deps.log || console;
  const now = deps.now || (() => new Date());
  const loginLimit = deps.limiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  const passwordLimit = deps.limiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  const SITE = (process.env.CAREERS_SITE_URL || 'https://www.tritorc.com/careers/jobs').replace(/\/$/, '');
  const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
  const mail = (args) => c.notify({ db, sendMail, log, ...args });

  router.use(express.json({ limit: '1mb' }));

  router.post('/auth/login', wrap(async (req, res) => {
    const hit = loginLimit.take(req.ip);
    if (!hit.allowed) { res.set('Retry-After', String(hit.retryAfterSec)); return res.status(429).json({ error: 'Too many attempts. Please try again later.' }); }
    const email = c.clean(req.body.email, 254).toLowerCase();
    const user = await db('hr_users').where({ email, active: true }).first();
    const ok = await bcrypt.compare(String(req.body.password || ''), user ? user.password : '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi');
    if (!user || !ok) return res.status(400).json({ error: 'Email or password is not right.' });
    res.json({ token: c.signToken('hr', { id: user.id, role: user.role }, '12h'), user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  }));

  router.use(c.requireToken('hr', 'hr'));
  router.use((req, res, next) => (async () => {
    const user = await db('hr_users').where({ id: req.hr.id, active: true }).first();
    if (!user || user.role !== 'hr_admin') return res.status(403).json({ error: 'You do not have access to this area.' });
    req.user = user;
    next();
  })().catch(next));

  router.get('/me', (req, res) => res.json({ user: { id: req.user.id, name: req.user.name, email: req.user.email, role: req.user.role } }));

  const audit = (req, action, applicationId, detail) =>
    db('careers_audit').insert({ hr_user_id: req.user.id, action, application_id: applicationId || null, detail: detail ? String(detail).slice(0, 300) : null });

  // ---- dashboard --------------------------------------------------------------------------------------------
  router.get('/dashboard', wrap(async (req, res) => {
    const n = async (q) => Number((await q.count('* as n').first()).n);
    const weekAgo = new Date(now().getTime() - 7 * 86400000);
    const weekAhead = new Date(now().getTime() + 7 * 86400000);
    const byStage = await db('careers_applications').select('stage').count('* as n').groupBy('stage');
    const byRole = await db('careers_applications as a').join('careers_jobs as j', 'j.id', 'a.job_id').select('j.title').count('* as n').groupBy('j.title').orderBy('n', 'desc').limit(10);
    const bySource = await db('careers_applications').select('source').count('* as n').groupBy('source');
    const hired = await db('careers_applications').where({ stage: 'hired' }).select('created_at', 'updated_at');
    const days = hired.length ? Math.round(hired.reduce((s, h) => s + (new Date(h.updated_at) - new Date(h.created_at)) / 86400000, 0) / hired.length) : null;
    res.json({
      openRoles: await n(db('careers_jobs').where({ status: 'open' })),
      newApplications: await n(db('careers_applications').where('created_at', '>=', weekAgo)),
      interviewsThisWeek: await n(db('careers_interviews').whereBetween('starts_at', [now(), weekAhead]).whereNot('status', 'done')),
      offersWaiting: await n(db('careers_offers').where({ status: 'offered' })),
      funnel: c.STAGES.filter((s) => s !== 'withdrawn').map((s) => ({ stage: s, label: c.STAGE_LABELS[s], count: Number((byStage.find((r) => r.stage === s) || {}).n || 0) })),
      byRole: byRole.map((r) => ({ title: r.title, count: Number(r.n) })),
      sources: bySource.map((r) => ({ source: r.source, count: Number(r.n) })),
      avgDaysToHire: days,
    });
  }));

  // ---- jobs -------------------------------------------------------------------------------------------------
  function readJob(b) {
    const fields = {};
    const j = {
      title: c.clean(b.title, 200), department: c.clean(b.department, 100), location: c.clean(b.location, 100),
      job_type: JOB_TYPES.includes(b.type) ? b.type : 'full-time', experience: c.clean(b.experience, 60) || null,
      openings: Math.max(1, Math.min(500, parseInt(b.openings, 10) || 1)),
      apply_by: /^\d{4}-\d{2}-\d{2}$/.test(b.applyBy || '') ? b.applyBy : null,
      about: c.cleanText(b.about, 8000) || null, responsibilities: c.cleanText(b.responsibilities, 8000) || null,
      requirements: c.cleanText(b.requirements, 8000) || null,
      skills: JSON.stringify((Array.isArray(b.skills) ? b.skills : []).slice(0, 40).map((s) => c.clean(String(s), 60)).filter(Boolean)),
      salary_min: Number.isFinite(+b.salaryMin) && +b.salaryMin > 0 ? Math.round(+b.salaryMin) : null,
      salary_max: Number.isFinite(+b.salaryMax) && +b.salaryMax > 0 ? Math.round(+b.salaryMax) : null,
      salary_currency: c.clean(b.salaryCurrency, 8) || 'INR', show_salary: b.showSalary === true,
      questions: JSON.stringify((Array.isArray(b.questions) ? b.questions : []).slice(0, 20).map((q, i) => {
        const type = ['yesno', 'text', 'choice'].includes(q && q.type) ? q.type : 'text';
        return {
          id: c.clean(String((q && q.id) || `q${i + 1}`), 20), text: c.clean(q && q.text, 300), type, required: !!(q && q.required),
          options: type === 'choice' ? (Array.isArray(q.options) ? q.options : []).slice(0, 10).map((o) => c.clean(String(o), 100)).filter(Boolean) : undefined,
        };
      }).filter((q) => q.text)),
    };
    if (!j.title) fields.title = 'Title is required.';
    if (!j.department) fields.department = 'Department is required.';
    if (!j.location) fields.location = 'Location is required.';
    return { fields, j };
  }
  const hrJob = (r, counts = {}) => ({
    id: r.id, slug: r.slug, title: r.title, department: r.department, location: r.location, type: r.job_type, experience: r.experience,
    openings: r.openings, hires: r.hires, applyBy: r.apply_by ? new Date(r.apply_by).toISOString().slice(0, 10) : null, status: r.status,
    about: r.about, responsibilities: r.responsibilities, requirements: r.requirements, skills: c.asJson(r.skills, []),
    salaryMin: r.salary_min, salaryMax: r.salary_max, salaryCurrency: r.salary_currency, showSalary: r.show_salary,
    questions: c.asJson(r.questions, []), publishedAt: r.published_at, createdAt: r.created_at, applicants: counts[r.id] || 0,
  });

  router.get('/jobs', wrap(async (req, res) => {
    const rows = await db('careers_jobs').orderBy('id', 'desc');
    const counts = {};
    for (const r of await db('careers_applications').select('job_id').count('* as n').groupBy('job_id')) counts[r.job_id] = Number(r.n);
    res.json({ jobs: rows.map((r) => hrJob(r, counts)) });
  }));

  router.get('/jobs/:id', wrap(async (req, res) => {
    const r = await db('careers_jobs').where({ id: Number(req.params.id) }).first();
    if (!r) return res.status(404).json({ error: 'Role not found.' });
    res.json({ job: hrJob(r) });
  }));

  router.post('/jobs', wrap(async (req, res) => {
    const { fields, j } = readJob(req.body);
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check the form.', fields });
    let slug = c.slugify(j.title);
    for (let i = 2; await db('careers_jobs').where({ slug }).first(); i++) slug = `${c.slugify(j.title)}-${i}`;
    const [row] = await db('careers_jobs').insert({ ...j, slug, status: 'draft' }).returning('*');
    await audit(req, 'job_create', null, row.title);
    res.status(201).json({ job: hrJob(row) });
  }));

  router.put('/jobs/:id', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!(await db('careers_jobs').where({ id }).first())) return res.status(404).json({ error: 'Role not found.' });
    const { fields, j } = readJob(req.body);
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check the form.', fields });
    const [row] = await db('careers_jobs').where({ id }).update({ ...j, updated_at: now() }).returning('*');
    res.json({ job: hrJob(row) });
  }));

  // draft/on_hold/closed -> open publishes the role. The first time, matching confirmed job alerts get one email.
  router.post('/jobs/:id/status', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const status = req.body.status;
    if (!JOB_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
    const job = await db('careers_jobs').where({ id }).first();
    if (!job) return res.status(404).json({ error: 'Role not found.' });
    const first = status === 'open' && !job.published_at;
    const [row] = await db('careers_jobs').where({ id }).update({ status, updated_at: now(), ...(first ? { published_at: now() } : {}) }).returning('*');
    await audit(req, 'job_status', null, `${row.title}: ${status}`);
    let alerted = 0;
    if (first) alerted = await sendAlerts(row);
    res.json({ job: hrJob(row), alertsSent: alerted });
  }));

  async function sendAlerts(job) {
    const subs = await db('careers_job_alerts').whereNotNull('confirmed_at').whereNull('unsubscribed_at')
      .andWhere((q) => q.whereNull('department').orWhere('department', job.department))
      .andWhere((q) => q.whereNull('location').orWhere('location', job.location));
    const seen = new Set();
    let sent = 0;
    for (const s of subs) {
      if (seen.has(s.email)) continue; // one email per address, even with several matching alerts
      seen.add(s.email);
      const ok = await mail({
        to: s.email, kind: 'job_alert', subject: `New role at Tritorc: ${job.title}`,
        text: `Hello,\n\nA new role matches your job alert:\n\n${job.title}\n${job.department} · ${job.location}\n\nSee it and apply: ${SITE}/${job.slug}\n\nTo stop these emails: ${SITE}/alerts/unsubscribe?token=${s.token}\n\nTritorc Careers`,
      });
      if (ok) sent++;
    }
    return sent;
  }

  // ---- applicants -------------------------------------------------------------------------------------------
  const avg = (rows) => (rows.length ? Math.round((rows.reduce((s, r) => s + r.rating, 0) / rows.length) * 10) / 10 : null);

  router.get('/applications', wrap(async (req, res) => {
    let q = db('careers_applications as a').join('careers_jobs as j', 'j.id', 'a.job_id').join('careers_candidates as p', 'p.id', 'a.candidate_id')
      .select('a.id', 'a.stage', 'a.source', 'a.created_at', 'a.updated_at', 'j.id as job_id', 'j.title', 'p.id as candidate_id', 'p.name', 'p.email', 'p.phone', 'p.location')
      .orderBy('a.id', 'desc');
    if (req.query.job) q = q.where('a.job_id', Number(req.query.job));
    if (c.STAGES.includes(req.query.stage)) q = q.where('a.stage', req.query.stage);
    let rows = await q;
    const term = c.clean(req.query.q, 80).toLowerCase();
    if (term) rows = rows.filter((r) => `${r.name} ${r.email} ${r.title}`.toLowerCase().includes(term));
    const scores = await db('careers_scorecards').select('application_id', 'rating');
    res.json({
      applications: rows.map((r) => ({
        id: r.id, stage: r.stage, stageLabel: c.STAGE_LABELS[r.stage], source: r.source, appliedAt: r.created_at, updatedAt: r.updated_at,
        job: { id: r.job_id, title: r.title }, candidate: { id: r.candidate_id, name: r.name, email: r.email, phone: r.phone, location: r.location },
        score: avg(scores.filter((s) => s.application_id === r.id)),
      })),
    });
  }));

  async function loadApp(req, res) {
    const a = await db('careers_applications').where({ id: Number(req.params.id) }).first();
    if (!a) { res.status(404).json({ error: 'Application not found.' }); return null; }
    a.job = await db('careers_jobs').where({ id: a.job_id }).first();
    a.cand = await db('careers_candidates').where({ id: a.candidate_id }).first();
    return a;
  }
  const vars = (a) => ({ name: a.cand.name, job: a.job.title });

  router.get('/applications/:id', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const [messages, interviews, offers, scores, docs] = await Promise.all([
      db('careers_messages').where({ application_id: a.id }).orderBy('id'),
      db('careers_interviews').where({ application_id: a.id }).orderBy('id', 'desc'),
      db('careers_offers').where({ application_id: a.id }).orderBy('id', 'desc'),
      db('careers_scorecards as s').leftJoin('hr_users as u', 'u.id', 's.reviewer_id').where('s.application_id', a.id).select('s.*', 'u.name as reviewer'),
      db('careers_documents').where({ candidate_id: a.candidate_id }).select('id', 'kind', 'file_name', 'size_bytes', 'created_at'),
    ]);
    res.json({
      application: {
        id: a.id, stage: a.stage, stageLabel: c.STAGE_LABELS[a.stage], source: a.source, appliedAt: a.created_at, startDate: a.start_date,
        answers: c.asJson(a.answers, []), coverNote: a.cover_note, links: c.asJson(a.links, {}), rejectReason: a.reject_reason,
        cvDocumentId: a.cv_document_id, coverLetterDocumentId: a.cover_letter_document_id,
        job: { id: a.job.id, title: a.job.title, department: a.job.department, location: a.job.location },
      },
      candidate: { id: a.cand.id, name: a.cand.name, email: a.cand.email, phone: a.cand.phone, location: a.cand.location, headline: a.cand.headline, profile: c.asJson(a.cand.profile, {}), talentPool: a.cand.talent_pool },
      documents: docs.map((d) => ({ id: d.id, kind: d.kind, name: d.file_name, size: d.size_bytes, addedAt: d.created_at })),
      messages: messages.map((m) => ({ id: m.id, kind: m.kind, author: m.author, body: m.body, at: m.created_at })), // includes internal notes
      interviews: interviews.map((i) => ({ id: i.id, startsAt: i.starts_at, mode: i.mode, place: i.place, panel: i.panel, status: i.status })),
      offers: offers.map((o) => ({ id: o.id, position: o.position, startDate: o.start_date, note: o.note, status: o.status })),
      scorecards: scores.map((s) => ({ id: s.id, reviewer: s.reviewer, rating: s.rating, recommendation: s.recommendation, comments: s.comments, at: s.created_at })),
      averageScore: avg(scores),
      rejectReasons: c.REJECT_REASONS,
    });
  }));

  // Opens or downloads a CV or other document of this application's candidate. Every view is logged.
  router.get('/applications/:id/documents/:docId', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const d = await db('careers_documents').where({ id: Number(req.params.docId), candidate_id: a.candidate_id }).first();
    if (!d) return res.status(404).json({ error: 'File not found.' });
    const download = req.query.download === '1';
    await audit(req, download ? 'cv_download' : 'cv_view', a.id, d.file_name);
    sendFile(res, d, download);
  }));

  // Moves a candidate. By default the candidate is emailed the stage's message (HR may edit it, or send none).
  router.post('/applications/:id/stage', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const stage = req.body.stage;
    if (!MOVABLE.includes(stage)) return res.status(400).json({ error: 'Unknown stage.' });
    if (a.stage === 'withdrawn') return res.status(409).json({ error: 'The candidate withdrew this application.' });
    if (stage === 'not_selected' && !c.REJECT_REASONS.includes(req.body.rejectReason)) {
      return res.status(400).json({ error: 'Choose a reason from the list.', fields: { rejectReason: 'Choose a reason.' } });
    }
    if (stage === 'hired') {
      const accepted = await db('careers_offers').where({ application_id: a.id, status: 'accepted' }).first();
      if (!accepted) return res.status(409).json({ error: 'Mark as hired only after the candidate has accepted an offer.' });
    }
    await moveStage(req, a, stage, { rejectReason: req.body.rejectReason, send: req.body.sendMessage !== false, override: { subject: c.clean(req.body.subject, 200), body: c.cleanText(req.body.body, 6000) } });
    res.json({ ok: true, stage });
  }));

  async function moveStage(req, a, stage, { rejectReason, send, override } = {}) {
    const wasHired = a.stage === 'hired';
    await db('careers_applications').where({ id: a.id }).update({ stage, reject_reason: stage === 'not_selected' ? rejectReason : null, updated_at: now() });
    await db('careers_messages').insert({ application_id: a.id, kind: 'status', author: req.user.name, body: `Moved to ${c.STAGE_LABELS[stage]}` });
    await audit(req, 'stage_change', a.id, `${a.stage} -> ${stage}`);
    if (stage === 'hired' && !wasHired) {
      const job = await db('careers_jobs').where({ id: a.job_id }).first();
      const hires = Number(job.hires) + 1;
      await db('careers_jobs').where({ id: job.id }).update({ hires, updated_at: now(), ...(hires >= job.openings ? { status: 'closed' } : {}) });
    }
    if (send) {
      const [subject, text] = await c.stageMail(db, stage, vars(a), override);
      await db('careers_messages').insert({ application_id: a.id, kind: 'hr', author: req.user.name, body: text });
      await mail({ to: a.cand.email, kind: `stage_${stage}`, subject, text, applicationId: a.id });
    }
  }

  router.post('/applications/:id/messages', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const body = c.cleanText(req.body.body, 6000);
    if (!body) return res.status(400).json({ error: 'Write a message first.' });
    await db('careers_messages').insert({ application_id: a.id, kind: 'hr', author: req.user.name, body });
    await mail({ to: a.cand.email, kind: 'hr_message', subject: `Message about your application for ${a.job.title}`, text: `${body}\n\nYou can reply from your candidate account.\n\nTritorc Careers`, applicationId: a.id });
    res.status(201).json({ ok: true });
  }));

  router.post('/applications/:id/notes', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const body = c.cleanText(req.body.body, 4000);
    if (!body) return res.status(400).json({ error: 'Write a note first.' });
    await db('careers_messages').insert({ application_id: a.id, kind: 'internal', author: req.user.name, body });
    res.status(201).json({ ok: true });
  }));

  router.post('/applications/:id/scores', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const rating = parseInt(req.body.rating, 10);
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Give a rating from 1 to 5.' });
    if (!RECOMMENDATIONS.includes(req.body.recommendation)) return res.status(400).json({ error: 'Choose a recommendation.' });
    await db('careers_scorecards').insert({ application_id: a.id, reviewer_id: req.user.id, rating, recommendation: req.body.recommendation, comments: c.cleanText(req.body.comments, 3000) || null });
    res.status(201).json({ ok: true });
  }));

  router.post('/applications/:id/interview', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const startsAt = new Date(req.body.startsAt);
    if (Number.isNaN(startsAt.getTime()) || startsAt < now()) return res.status(400).json({ error: 'Choose a date and time in the future.' });
    const mode = MODES.includes(req.body.mode) ? req.body.mode : 'video';
    const place = c.clean(req.body.place, 300);
    if (!place) return res.status(400).json({ error: mode === 'video' ? 'Add the meeting link.' : 'Add the address or phone number.' });
    if (a.stage === 'withdrawn') return res.status(409).json({ error: 'The candidate withdrew this application.' });
    await db('careers_interviews').where({ application_id: a.id }).whereNot('status', 'done').update({ status: 'done' }); // older one is replaced
    await db('careers_interviews').insert({ application_id: a.id, starts_at: startsAt, mode, place, panel: c.clean(req.body.panel, 300) || null });
    const when = startsAt.toUTCString();
    const [subject, text] = await c.stageMail(db, 'interview', vars(a), {
      body: `Hello {name},\n\nWe would like to interview you for {job}.\n\nWhen: ${when}\nMode: ${mode.replace('_', ' ')}\n${mode === 'video' ? 'Link' : 'Where'}: ${place}\n\nPlease confirm, or ask for another time, from your candidate account.\n\nRegards,\n{hr}`,
    });
    await moveStage(req, a, 'interview', { send: false });
    await db('careers_messages').insert({ application_id: a.id, kind: 'hr', author: req.user.name, body: text });
    await mail({ to: a.cand.email, kind: 'interview', subject, text, applicationId: a.id });
    res.status(201).json({ ok: true });
  }));

  router.post('/applications/:id/offer', wrap(async (req, res) => {
    const a = await loadApp(req, res); if (!a) return;
    const position = c.clean(req.body.position, 200) || a.job.title;
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.startDate || '') ? req.body.startDate : null;
    if (a.stage === 'withdrawn') return res.status(409).json({ error: 'The candidate withdrew this application.' });
    await db('careers_offers').where({ application_id: a.id, status: 'offered' }).update({ status: 'declined' }); // replaced
    await db('careers_offers').insert({ application_id: a.id, position, start_date: startDate, note: c.cleanText(req.body.note, 3000) || null });
    await moveStage(req, a, 'offer', { send: req.body.sendMessage !== false, override: {} });
    res.status(201).json({ ok: true });
  }));

  // ---- talent pool, templates, email log --------------------------------------------------------------------
  router.get('/talent-pool', wrap(async (req, res) => {
    let rows = await db('careers_candidates').where({ talent_pool: true }).orderBy('id', 'desc');
    const term = c.clean(req.query.q, 80).toLowerCase();
    if (term) rows = rows.filter((r) => `${r.name} ${r.location || ''} ${r.headline || ''} ${(c.asJson(r.profile, {}).skills || []).join(' ')}`.toLowerCase().includes(term));
    res.json({ candidates: rows.map((r) => ({ id: r.id, name: r.name, email: r.email, phone: r.phone, location: r.location, headline: r.headline, skills: c.asJson(r.profile, {}).skills || [], joinedAt: r.created_at })) });
  }));

  router.post('/talent-pool/:id/invite', wrap(async (req, res) => {
    const cand = await db('careers_candidates').where({ id: Number(req.params.id), talent_pool: true }).first();
    const job = await c.openJobs(db, now()).andWhere('id', Number(req.body.jobId)).first();
    if (!cand) return res.status(404).json({ error: 'Candidate not found in the talent pool.' });
    if (!job) return res.status(400).json({ error: 'Choose an open role.' });
    await mail({ to: cand.email, kind: 'invite', subject: `An opening at Tritorc that may suit you: ${job.title}`, text: `Hello ${cand.name},\n\nYou asked us to keep your profile for future roles. We have an opening that may suit you: ${job.title} (${job.department}, ${job.location}).\n\nSee it and apply: ${SITE}/${job.slug}\n\nTritorc Careers` });
    res.json({ ok: true });
  }));

  router.get('/templates', wrap(async (req, res) => {
    const saved = new Map((await db('careers_templates')).map((t) => [t.stage, t]));
    res.json({
      placeholders: ['{name}', '{job}', '{company}', '{hr}'],
      templates: Object.keys(c.DEFAULT_TEMPLATES).map((stage) => ({
        stage, label: c.STAGE_LABELS[stage], custom: saved.has(stage),
        subject: saved.has(stage) ? saved.get(stage).subject : c.DEFAULT_TEMPLATES[stage][0],
        body: saved.has(stage) ? saved.get(stage).body : c.DEFAULT_TEMPLATES[stage][1],
      })),
    });
  }));

  router.put('/templates/:stage', wrap(async (req, res) => {
    const stage = req.params.stage;
    if (!c.DEFAULT_TEMPLATES[stage]) return res.status(404).json({ error: 'Unknown template.' });
    const subject = c.clean(req.body.subject, 200);
    const body = c.cleanText(req.body.body, 6000);
    if (!subject || !body) return res.status(400).json({ error: 'Subject and message are both required.' });
    await db('careers_templates').where({ stage }).del();
    await db('careers_templates').insert({ stage, subject, body });
    res.json({ ok: true });
  }));

  router.delete('/templates/:stage', wrap(async (req, res) => {
    await db('careers_templates').where({ stage: req.params.stage }).del(); // back to the built-in wording
    res.json({ ok: true });
  }));

  router.get('/emails', wrap(async (req, res) => {
    const rows = await db('careers_email_log').orderBy('id', 'desc').limit(200);
    res.json({ emails: rows.map((r) => ({ id: r.id, to: r.to_email, subject: r.subject, kind: r.kind, sent: r.sent, error: r.error, at: r.created_at })) });
  }));

  // ---- settings: own password and the HR team -------------------------------------------------------------------
  // Every HR login has the same role today, so any HR user can add colleagues. Passwords are never logged or returned.
  const teamUser = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: Boolean(u.active), createdAt: u.created_at, you: false });

  router.post('/me/password', wrap(async (req, res) => {
    const hit = passwordLimit.take(`pw:${req.user.id}`);
    if (!hit.allowed) { res.set('Retry-After', String(hit.retryAfterSec)); return res.status(429).json({ error: 'Too many attempts. Please try again later.' }); }
    const current = String(req.body.currentPassword || '');
    const next = req.body.newPassword;
    if (!(await bcrypt.compare(current, req.user.password))) return res.status(400).json({ error: 'Please check the form.', fields: { currentPassword: 'Your current password is not right.' } });
    if (!c.validPassword(next)) return res.status(400).json({ error: 'Please check the form.', fields: { newPassword: 'Use 8 to 128 characters.' } });
    if (next === current) return res.status(400).json({ error: 'Please check the form.', fields: { newPassword: 'Choose a password that is different from the current one.' } });
    await db('hr_users').where({ id: req.user.id }).update({ password: await bcrypt.hash(next, 10) });
    await audit(req, 'password_change');
    res.json({ ok: true });
  }));

  router.get('/users', wrap(async (req, res) => {
    const rows = await db('hr_users').orderBy('name');
    res.json({ users: rows.map((u) => ({ ...teamUser(u), you: u.id === req.user.id })) });
  }));

  router.post('/users', wrap(async (req, res) => {
    const name = c.clean(req.body.name, 200);
    const email = c.clean(req.body.email, 254).toLowerCase();
    const fields = {};
    if (!name) fields.name = 'Please enter the full name.';
    if (!c.isValidEmail(email)) fields.email = 'Please enter a valid email address.';
    if (!c.validPassword(req.body.password)) fields.password = 'Use 8 to 128 characters.';
    if (!fields.email && await db('hr_users').where({ email }).first()) fields.email = 'An HR login with this email already exists.';
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check the form.', fields });
    const [row] = await db('hr_users').insert({ name, email, password: await bcrypt.hash(req.body.password, 10), role: 'hr_admin', active: true }).returning('*');
    await audit(req, 'hr_user_create', null, email);
    res.status(201).json({ user: teamUser(row) });
  }));

  // Turn a colleague's login off or back on. You cannot turn off your own login, so the team is never locked out.
  router.post('/users/:id/active', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (typeof req.body.active !== 'boolean') return res.status(400).json({ error: 'Say whether the login should be active.' });
    if (id === req.user.id) return res.status(400).json({ error: 'You cannot turn off your own login.' });
    const target = await db('hr_users').where({ id }).first();
    if (!target) return res.status(404).json({ error: 'That HR user was not found.' });
    const [row] = await db('hr_users').where({ id }).update({ active: req.body.active }).returning('*');
    await audit(req, req.body.active ? 'hr_user_enable' : 'hr_user_disable', null, target.email);
    res.json({ user: teamUser(row) });
  }));

  // Sets a new password for a colleague who forgot theirs. Tell them the new password in person; they can then change it.
  router.post('/users/:id/password', wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'Use "Change password" for your own login.' });
    if (!c.validPassword(req.body.newPassword)) return res.status(400).json({ error: 'Please check the form.', fields: { newPassword: 'Use 8 to 128 characters.' } });
    const target = await db('hr_users').where({ id }).first();
    if (!target) return res.status(404).json({ error: 'That HR user was not found.' });
    await db('hr_users').where({ id }).update({ password: await bcrypt.hash(req.body.newPassword, 10) });
    await audit(req, 'hr_user_password_reset', null, target.email);
    res.json({ ok: true });
  }));

  router.get('/audit', wrap(async (req, res) => {
    const rows = await db('careers_audit as x').leftJoin('hr_users as u', 'u.id', 'x.hr_user_id').select('x.*', 'u.name as who').orderBy('x.id', 'desc').limit(200);
    res.json({ entries: rows.map((r) => ({ id: r.id, who: r.who, action: r.action, applicationId: r.application_id, detail: r.detail, at: r.created_at })) });
  }));

  return router;
}

module.exports = buildRouter;
