// POST /api/questionnaire: a filled-in questionnaire from the website (/tools/hot-tap-questionnaire,
// /tools/pipe-freezing-questionnaire, /tools/pipe-cutting-beveling-form). The answers are stored as JSON in questionnaire_submissions, any
// attached images or PDFs in questionnaire_attachments, and sales can be emailed a copy
// (QUESTIONNAIRE_NOTIFY_TO, falling back to LEAD_NOTIFY_TO) with the files attached.
const { isValidEmail } = require('../utils/mailer');

const QUESTIONNAIRES = {
  'hot-tap': 'Hot Tap Questionnaire',
  'pipe-freezing': 'Pipe Freezing Questionnaire',
  'pipe-cutting-beveling': 'Pipe Cutting and Beveling Machine Submission Form',
  'flange-data-sheet': '3D Flange Viewer Application Data Sheet',
};

// The hot tap questionnaire alone has about 130 answers once its "Other" boxes are counted.
const MAX_FIELDS = 300;
const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;
// Images, PDFs and the drawing and document formats customers send. The type comes from the file
// extension, never from what the browser claims.
const FILE_EXT_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  dwg: 'application/acad',
  dxf: 'application/dxf',
  step: 'model/step',
  stp: 'model/step',
  igs: 'model/iges',
  iges: 'model/iges',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const FILE_TYPES = Object.values(FILE_EXT_TYPES);

// Single-line text: control characters become spaces.
const clean = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';

// Free text (special requirements, remarks): keep line breaks.
const cleanMultiline = (value, max) =>
  typeof value === 'string'
    ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max)
    : '';

const label = (key) => {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

// Keeps only plain text answers under sane keys; everything else the browser sent is dropped.
function cleanAnswers(raw) {
  const answers = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return answers;
  for (const [key, value] of Object.entries(raw).slice(0, MAX_FIELDS)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(key) || key === 'attachments') continue;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
    const text = cleanMultiline(String(value), 2000);
    if (text) answers[key] = text;
  }
  return answers;
}

// Each file arrives as { name, dataUrl } (base64). Returns { files, error }.
function readAttachments(raw) {
  if (raw === undefined || raw === null) return { files: [] };
  if (!Array.isArray(raw)) return { error: 'Attachments are not valid.' };
  if (raw.length > MAX_FILES) return { error: `You can attach up to ${MAX_FILES} files.` };
  const files = [];
  let total = 0;
  for (const item of raw) {
    const name = clean(item && item.name, 200).replace(/[\\/:*?"<>|]+/g, '_') || 'attachment';
    const type = FILE_EXT_TYPES[(name.split('.').pop() || '').toLowerCase()];
    if (!type) return { error: 'Attach a PDF, image, DWG, DXF, STEP, IGES, Word or Excel file.' };
    const dataUrl = item && typeof item.dataUrl === 'string' ? item.dataUrl : '';
    const match = /^data:[^,]*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) return { error: 'An attached file could not be read.' };
    const data = Buffer.from(match[1], 'base64');
    if (!data.length) return { error: 'An attached file is empty.' };
    if (data.length > MAX_FILE_BYTES) return { error: 'Each attached file must be 10 MB or smaller.' };
    total += data.length;
    if (total > MAX_TOTAL_BYTES) return { error: 'The attached files are too large together (15 MB at most).' };
    files.push({ name, type, data });
  }
  return { files };
}

function createQuestionnaireController({ db, sendMail, limiter, log = console }) {
  return async function createQuestionnaire(req, res, next) {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};

      // Hidden field only a bot fills in: pretend it worked and keep nothing.
      if (clean(body.website, 200)) return res.status(201).json({ ok: true });

      const gate = limiter.take(req.ip || 'unknown');
      if (!gate.allowed) {
        res.set('Retry-After', String(gate.retryAfterSec));
        return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
      }

      const kind = typeof body.questionnaire === 'string' && Object.hasOwn(QUESTIONNAIRES, body.questionnaire)
        ? body.questionnaire : null;
      if (!kind) return res.status(400).json({ error: 'Unknown questionnaire.' });
      const title = QUESTIONNAIRES[kind];

      const answers = cleanAnswers(body.answers);
      const fields = {};
      const company = clean(answers.company, 200);
      if (!company) fields.company = 'Please enter the company name.';
      const email = clean(answers.email, 254);
      if (email && !isValidEmail(email)) fields.email = 'Please enter a valid email address.';
      if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check your details.', fields });

      const { files, error } = readAttachments(body.attachments);
      if (error) return res.status(400).json({ error });

      const contactName = clean(answers.contactName, 200);
      const phone = clean(answers.phone || answers.mobile, 40);

      const id = await db.transaction(async (trx) => {
        const [row] = await trx('questionnaire_submissions')
          .insert({
            questionnaire: kind,
            company,
            contact_name: contactName || null,
            email: email || null,
            phone: phone || null,
            answers: JSON.stringify(answers),
            ip: clean(req.ip, 64) || null,
          })
          .returning('id');
        const submissionId = row && typeof row === 'object' ? row.id : row;
        if (files.length) {
          await trx('questionnaire_attachments').insert(
            files.map((f) => ({
              submission_id: submissionId,
              file_name: f.name,
              content_type: f.type,
              size_bytes: f.data.length,
              data: f.data,
            })),
          );
        }
        return submissionId;
      });

      const to = process.env.QUESTIONNAIRE_NOTIFY_TO || process.env.LEAD_NOTIFY_TO;
      if (to) {
        const lines = Object.entries(answers).map(([key, value]) =>
          value.includes('\n') ? `${label(key)}:\n${value}` : `${label(key)}: ${value}`);
        // Never let a mail problem fail the visitor's submission; the answers are already saved.
        sendMail({
          to,
          subject: `New ${title}: ${company}`,
          text: [`${title} received (#${id}).`, files.length ? `${files.length} file(s) attached.` : '', '', ...lines]
            .join('\n'),
          attachments: files.map((f) => ({ filename: f.name, content: f.data, contentType: f.type })),
          ...(email ? { replyTo: email } : {}),
        }).catch((err) => log.error('Questionnaire notification failed:', err.message));
      }

      return res.status(201).json({ ok: true, id });
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { createQuestionnaireController, QUESTIONNAIRES, cleanAnswers, readAttachments };

// ---- Staff side (behind the login): list, open, download a file, delete ----
function createQuestionnaireAdminController({ store }) {
  const idOf = (value) => (/^\d{1,9}$/.test(String(value)) ? Number(value) : null);

  return {
    async list(req, res, next) {
      try {
        const questionnaire = Object.hasOwn(QUESTIONNAIRES, req.query.questionnaire) ? req.query.questionnaire : '';
        const q = clean(typeof req.query.q === 'string' ? req.query.q : '', 100);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        const { total, items } = await store.list({ questionnaire, q, limit, offset });
        res.json({ total, limit, offset, items: items.map((r) => ({ ...r, title: QUESTIONNAIRES[r.questionnaire] || r.questionnaire })) });
      } catch (err) { next(err); }
    },

    async get(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const row = id && (await store.get(id));
        if (!row) return res.status(404).json({ error: 'Not found.' });
        const answers = typeof row.answers === 'string' ? JSON.parse(row.answers) : row.answers;
        res.json({ ...row, answers, title: QUESTIONNAIRES[row.questionnaire] || row.questionnaire });
      } catch (err) { next(err); }
    },

    async download(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const fileId = idOf(req.params.fileId);
        const file = id && fileId && (await store.getAttachment(id, fileId));
        if (!file) return res.status(404).json({ error: 'Not found.' });
        // Only images and PDFs are ever stored; never let the browser guess another type.
        res.set({
          'Content-Type': FILE_TYPES.includes(file.content_type) ? file.content_type : 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${String(file.file_name).replace(/[^\w.\- ]+/g, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        });
        res.send(file.data);
      } catch (err) { next(err); }
    },

    async remove(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const removed = id && (await store.remove(id));
        if (!removed) return res.status(404).json({ error: 'Not found.' });
        res.json({ ok: true });
      } catch (err) { next(err); }
    },
  };
}

module.exports.createQuestionnaireAdminController = createQuestionnaireAdminController;
