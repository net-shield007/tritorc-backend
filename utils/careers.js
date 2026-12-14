// Shared helpers for the careers portal: login tokens, one-time codes, CV files, stages and email.
//
// HR staff and candidates each get their own token type, signed with a secret derived from JWT_SECRET plus a
// label. A candidate or HR token therefore never passes the leads dashboard's `auth` middleware (which checks
// the plain JWT_SECRET), and a leads token never passes the careers middleware.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./jwtSecret');
const { isValidEmail } = require('./mailer');

const STAGES = ['applied', 'under_review', 'shortlisted', 'interview', 'offer', 'hired', 'not_selected', 'withdrawn'];
const STAGE_LABELS = {
  applied: 'Applied', under_review: 'Under review', shortlisted: 'Shortlisted', interview: 'Interview',
  offer: 'Offer', hired: 'Hired', not_selected: 'Not selected', withdrawn: 'Withdrawn',
};
const REJECT_REASONS = [
  'Skills do not match the role', 'Not enough experience', 'Another candidate was a better fit',
  'Position filled or closed', 'Did not attend the interview', 'Salary expectation does not match',
  'Notice period too long', 'Candidate withdrew interest',
];
const COMPANY = 'Tritorc';

const clean = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
const cleanText = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim().slice(0, max) : '';

// jsonb columns come back parsed from Postgres; accept a JSON string too so every reader behaves the same.
const asJson = (value, fallback) => {
  if (typeof value === 'string') { try { return JSON.parse(value); } catch { return fallback; } }
  return value == null ? fallback : value;
};

// ---- tokens -------------------------------------------------------------------------------------------------
const secretFor = (label) => crypto.createHmac('sha256', getJwtSecret()).update(`careers:${label}`).digest('hex');

function signToken(kind, payload, expiresIn) {
  return jwt.sign({ ...payload, kind }, secretFor(kind), { expiresIn });
}
function verifyToken(kind, token) {
  const data = jwt.verify(token, secretFor(kind));
  if (data.kind !== kind) throw new Error('wrong token kind');
  return data;
}
// Express middleware: reads "Authorization: Bearer <token>" and sets req.candidate or req.hr.
function requireToken(kind, key) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Please sign in.' });
    try {
      req[key] = verifyToken(kind, token);
      next();
    } catch {
      res.status(401).json({ error: 'Your session has ended. Please sign in again.' });
    }
  };
}

// ---- one-time codes -----------------------------------------------------------------------------------------
const newCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const hashCode = (email, code) => crypto.createHmac('sha256', secretFor('code')).update(`${email}:${code}`).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('hex');
const safeEqual = (a, b) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ---- files --------------------------------------------------------------------------------------------------
const FILE_TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const MAX_FILE_BYTES = 5 * 1024 * 1024;

// Magic bytes, so a renamed file cannot pass as a PDF or Word document.
function looksLike(ext, data) {
  if (ext === 'pdf') return data.subarray(0, 5).toString('latin1') === '%PDF-';
  if (ext === 'docx') return data[0] === 0x50 && data[1] === 0x4b; // zip container
  if (ext === 'doc') return data[0] === 0xd0 && data[1] === 0xcf; // OLE container
  return false;
}

// A file arrives as { name, dataUrl } (base64). Returns { file: { name, type, data } } or { error }.
function readFile(raw) {
  if (!raw || typeof raw !== 'object') return { error: 'Attach your CV as a PDF or Word file.' };
  const name = clean(raw.name, 200).replace(/[\\/:*?"<>|]+/g, '_') || 'cv';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const type = FILE_TYPES[ext];
  if (!type) return { error: 'Attach a PDF or Word file.' };
  const match = /^data:[^,]*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(typeof raw.dataUrl === 'string' ? raw.dataUrl : '');
  if (!match) return { error: 'The file could not be read.' };
  const data = Buffer.from(match[1], 'base64');
  if (!data.length) return { error: 'The file is empty.' };
  if (data.length > MAX_FILE_BYTES) return { error: 'The file must be 5 MB or smaller.' };
  if (!looksLike(ext, data)) return { error: 'The file does not look like a real PDF or Word document.' };
  return { file: { name, type, data } };
}

// ---- validation ---------------------------------------------------------------------------------------------
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 128;
const validPhone = (p) => typeof p === 'string' && /^[+\d][\d\s().-]{6,24}$/.test(p.trim());

// Checks the answers to a role's screening questions; returns { answers } or { error }.
// A question is { id, text, type: 'yesno' | 'text' | 'choice', options?: [], required?: bool }.
function checkAnswers(questions, given) {
  const byId = new Map((Array.isArray(given) ? given : []).map((a) => [String(a && a.id), a && a.answer]));
  const answers = [];
  for (const q of Array.isArray(questions) ? questions : []) {
    const raw = byId.get(String(q.id));
    const value = typeof raw === 'string' ? cleanText(raw, 2000) : '';
    if (!value) {
      if (q.required) return { error: `Please answer: ${q.text}` };
      continue;
    }
    if (q.type === 'yesno' && !['yes', 'no'].includes(value.toLowerCase())) return { error: `Answer yes or no: ${q.text}` };
    if (q.type === 'choice' && !(q.options || []).includes(value)) return { error: `Choose one of the options: ${q.text}` };
    answers.push({ id: q.id, question: q.text, answer: value });
  }
  return { answers };
}

// ---- jobs ---------------------------------------------------------------------------------------------------
const slugify = (text) =>
  String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) || 'role';

// A role is visible to the public only while Open and before its apply-by date.
function openJobs(db, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  return db('careers_jobs')
    .where('status', 'open')
    .andWhere((q) => q.whereNull('apply_by').orWhere('apply_by', '>=', today));
}

// The shape the public site sees: no internal fields, salary only if the role says so.
function publicJob(row) {
  const out = {
    id: row.id, slug: row.slug, title: row.title, department: row.department, location: row.location,
    type: row.job_type, experience: row.experience, openings: row.openings,
    applyBy: row.apply_by ? new Date(row.apply_by).toISOString().slice(0, 10) : null,
    about: row.about, responsibilities: row.responsibilities, requirements: row.requirements,
    skills: asJson(row.skills, []), postedAt: row.published_at,
    questions: asJson(row.questions, []).map((q) => ({ id: q.id, text: q.text, type: q.type, options: q.options, required: !!q.required })),
  };
  if (row.show_salary && row.salary_min) {
    out.salary = { min: row.salary_min, max: row.salary_max, currency: row.salary_currency || 'INR' };
  }
  return out;
}

// ---- email --------------------------------------------------------------------------------------------------
const DEFAULT_TEMPLATES = {
  applied: ['We received your application for {job}',
    'Hello {name},\n\nThank you for applying for {job} at {company}. We have received your application and our team will review it. You can follow its progress, and message us, from your candidate account.\n\nRegards,\n{hr}'],
  under_review: ['Your application for {job} is under review',
    'Hello {name},\n\nOur team is now reviewing your application for {job}. We will write to you again soon.\n\nRegards,\n{hr}'],
  shortlisted: ['You have been shortlisted for {job}',
    'Hello {name},\n\nGood news: you have been shortlisted for {job} at {company}. We will be in touch about the next step.\n\nRegards,\n{hr}'],
  interview: ['Interview for {job}',
    'Hello {name},\n\nWe would like to interview you for {job}. The date, time and details are in your candidate account, where you can confirm or ask for another time.\n\nRegards,\n{hr}'],
  offer: ['Your offer for {job}',
    'Hello {name},\n\nWe are pleased to offer you the position of {job} at {company}. Please open your candidate account to read the details and accept or decline.\n\nRegards,\n{hr}'],
  hired: ['Welcome to {company}',
    'Hello {name},\n\nWelcome to {company}! We are delighted that you are joining us as {job}. Our team will contact you about joining.\n\nRegards,\n{hr}'],
  not_selected: ['Update on your application for {job}',
    'Hello {name},\n\nThank you for your interest in {job} at {company} and for the time you put into applying. After careful consideration we will not be taking your application further this time. We wish you every success.\n\nRegards,\n{hr}'],
};

const fill = (text, vars) => text.replace(/\{(name|job|company|hr)\}/g, (_, k) => vars[k] || '');

// Subject and body for a stage: HR's saved template if there is one, otherwise the built-in wording.
// `override` ({ subject, body }) is what HR typed when moving a candidate.
async function stageMail(db, stage, vars, override) {
  const saved = await db('careers_templates').where({ stage }).first();
  const def = DEFAULT_TEMPLATES[stage] || ['Update on your application', '{name}'];
  const v = { company: COMPANY, hr: 'Tritorc HR Team', ...vars };
  return [fill((override && override.subject) || (saved ? saved.subject : def[0]), v),
    fill((override && override.body) || (saved ? saved.body : def[1]), v)];
}

// Sends one mail through the shared SMTP settings (From: MAIL_FROM, response@tritorc.com) and records it in
// careers_email_log. Never throws: a mail problem must not undo the action that triggered it.
async function notify({ db, sendMail, to, subject, text, kind, applicationId, log = console }) {
  let sent = false;
  let error = null;
  try {
    await sendMail({ to, subject, text });
    sent = true;
  } catch (err) {
    error = err.code === 'MAIL_NOT_CONFIGURED' ? 'Mail is not configured' : String(err.message || err).slice(0, 300);
    log.error(`careers mail (${kind}) failed:`, error);
  }
  try {
    await db('careers_email_log').insert({
      to_email: to, subject: subject.slice(0, 300), kind, sent, error, application_id: applicationId || null,
    });
  } catch (err) {
    log.error('careers email log failed:', err.message);
  }
  return sent;
}

module.exports = {
  STAGES, STAGE_LABELS, REJECT_REASONS, COMPANY, DEFAULT_TEMPLATES,
  clean, cleanText, asJson, isValidEmail, validPassword, validPhone,
  signToken, verifyToken, requireToken,
  newCode, hashCode, newToken, safeEqual,
  readFile, MAX_FILE_BYTES, checkAnswers, slugify, openJobs, publicJob, fill, stageMail, notify,
};
