// POST /api/lead: the details a visitor gives before downloading a PDF from the website's calculators
// (/tools/*), and the enquiry forms of the US site (ref "us-site:<page>"). The lead is stored in
// product_contact_submissions, so it shows up in the dashboard next to the other product enquiries; any
// attached drawings or documents are stored in lead_attachments (binary, linked to the lead); sales can
// optionally be emailed a copy with the files attached (LEAD_NOTIFY_TO).
const { isValidEmail } = require('../utils/mailer');
const { issueToken } = require('../utils/viewerAccess');

const TOOLS = {
  torque: 'Bolt Torquing Calculator',
  tension: 'Bolt Tensioning Calculator',
  reference: 'Engineering Reference Tool',
  expander: 'Tube Expander Selector',
  'flange-viewer': '3D Flange Viewer',
};

// Drawings and specifications the US forms accept. The type comes from the file extension, never from
// what the browser claims, so a renamed file cannot pass as something else.
const FILE_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  dwg: 'application/acad',
  dxf: 'application/dxf',
  step: 'model/step',
  stp: 'model/step',
};
const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;
const SITE_REF = /^us-site:/;

const clean = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';

// The report summary is a flat object of calculation results; keep it short and printable.
function reportLines(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return [];
  return Object.entries(report)
    .slice(0, 30)
    .map(([key, value]) => {
      const text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
      return `${clean(key, 40)}: ${clean(text, 200)}`;
    });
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
    const type = FILE_TYPES[(name.split('.').pop() || '').toLowerCase()];
    if (!type) return { error: 'Attach a PDF, DWG, DXF, STEP or image file.' };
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

function validate(body) {
  const fields = {};
  const name = clean(body.name, 200);
  const email = clean(body.email, 254);
  if (!name) fields.name = 'Please enter your name.';
  if (!isValidEmail(email)) fields.email = 'Please enter a valid email address.';
  return { fields, name, email };
}

function createLeadController({ db, sendMail, limiter, log = console }) {
  return async function createLead(req, res, next) {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};

      // Hidden field only a bot fills in: pretend it worked and keep nothing.
      if (clean(body.website, 200)) return res.status(201).json({ ok: true });

      const gate = limiter.take(req.ip || 'unknown');
      if (!gate.allowed) {
        res.set('Retry-After', String(gate.retryAfterSec));
        return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
      }

      const ref = clean(body.ref, 300);
      const tool = typeof body.product === 'string' && Object.hasOwn(TOOLS, body.product) ? body.product : null;
      const fromSite = !tool && SITE_REF.test(ref);
      if (!tool && !fromSite) return res.status(400).json({ error: 'Unknown tool.' });

      const { fields, name, email } = validate(body);
      if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check your details.', fields });

      const { files, error } = readAttachments(body.attachments);
      if (error) return res.status(400).json({ error });

      const company = clean(body.company, 200);
      const country = clean(body.country, 100);
      const phone = clean(body.phone, 40);
      const consent = clean(body.consentText, 500);
      const label = tool ? TOOLS[tool] : clean(body.product, 150) || 'US website enquiry';
      const page = ref.replace(SITE_REF, '').replace(/^https?:\/\/[^/]+/i, '').slice(0, 120) || '/';

      const head = [
        tool ? `Downloaded a PDF report from the ${label}.` : `Enquiry from the US website (${page}).`,
        country && `Country: ${country}`,
        ref && `Reference: ${ref}`,
        consent && `Consent shown: ${consent}`,
        files.length && `Files attached: ${files.map((f) => f.name).join(', ')}`,
      ].filter(Boolean);
      const message = [...head, '', tool ? 'Report summary:' : 'Details:', ...reportLines(body.report)].join('\n');

      const lead = {
        product_name: label,
        product_slug: tool ? `tool-${tool}` : 'us-site-enquiry',
        full_name: name,
        email,
        phone: phone || null,
        company: company || null,
        subject: tool ? `${label}: PDF report download` : `US website enquiry: ${page}`,
        message,
        preferred_contact_method: 'email',
        subscribe_newsletter: false,
      };
      const idOf = (row) => (row && typeof row === 'object' ? row.id : row);

      let id;
      if (files.length) {
        // The lead and its files are saved together or not at all.
        id = await db.transaction(async (trx) => {
          const [row] = await trx('product_contact_submissions').insert(lead).returning('id');
          const leadId = idOf(row);
          await trx('lead_attachments').insert(
            files.map((f) => ({
              submission_id: leadId,
              file_name: f.name,
              content_type: f.type,
              size_bytes: f.data.length,
              data: f.data,
            })),
          );
          return leadId;
        });
      } else {
        const [row] = await db('product_contact_submissions').insert(lead).returning('id');
        id = idOf(row);
      }

      const to = process.env.LEAD_NOTIFY_TO;
      if (to) {
        // Never let a mail problem fail the visitor's submission; the lead is already saved.
        sendMail({
          to,
          subject: tool ? `New calculator lead: ${label}` : `New US website enquiry: ${name}`,
          text: `${name} <${email}>${company ? `, ${company}` : ''}${country ? `, ${country}` : ''}\n\n${message}`,
          ...(files.length
            ? { attachments: files.map((f) => ({ filename: f.name, content: f.data, contentType: f.type })) }
            : {}),
        }).catch((err) => log.error('Lead notification failed:', err.message));
      }

      // The flange viewer also gets a token that lets it ask for the key to the encrypted 3D models.
      const viewerToken = tool === 'flange-viewer' ? issueToken() : '';
      return res.status(201).json({ ok: true, id, ...(viewerToken ? { viewerToken } : {}) });
    } catch (err) {
      return next(err);
    }
  };
}

// ---- Staff side (behind the login): the files saved with a lead ----
function createLeadAttachmentController({ db }) {
  const idOf = (value) => (/^\d{1,9}$/.test(String(value)) ? Number(value) : null);

  return {
    async list(req, res, next) {
      try {
        const id = idOf(req.params.id);
        if (!id) return res.status(404).json({ error: 'Not found.' });
        const items = await db('lead_attachments')
          .select('id', 'file_name', 'content_type', 'size_bytes', 'created_at')
          .where({ submission_id: id })
          .orderBy('id');
        res.json({ items });
      } catch (err) { next(err); }
    },

    async download(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const fileId = idOf(req.params.fileId);
        const file = id && fileId && (await db('lead_attachments').where({ id: fileId, submission_id: id }).first());
        if (!file) return res.status(404).json({ error: 'Not found.' });
        // Always a download, never shown in the browser, and never a type the browser may guess.
        res.set({
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="${String(file.file_name).replace(/[^\w.\- ]+/g, '_')}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        });
        res.send(file.data);
      } catch (err) { next(err); }
    },
  };
}

module.exports = { createLeadController, createLeadAttachmentController, readAttachments, TOOLS, FILE_TYPES };
