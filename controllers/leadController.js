// POST /api/lead: the details a visitor gives before downloading a PDF from the website's calculators
// (/tools/*). The lead is stored in product_contact_submissions, so it shows up in the dashboard next
// to the other product enquiries; sales can optionally be emailed (LEAD_NOTIFY_TO).
const { isValidEmail } = require('../utils/mailer');

const TOOLS = {
  torque: 'Bolt Torquing Calculator',
  tension: 'Bolt Tensioning Calculator',
  reference: 'Engineering Reference Tool',
  expander: 'Tube Expander Selector',
};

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

      const tool = typeof body.product === 'string' && Object.hasOwn(TOOLS, body.product) ? body.product : null;
      if (!tool) return res.status(400).json({ error: 'Unknown tool.' });

      const { fields, name, email } = validate(body);
      if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check your details.', fields });

      const company = clean(body.company, 200);
      const country = clean(body.country, 100);
      const phone = clean(body.phone, 40);
      const ref = clean(body.ref, 100);
      const consent = clean(body.consentText, 500);
      const label = TOOLS[tool];

      const head = [
        `Downloaded a PDF report from the ${label}.`,
        country && `Country: ${country}`,
        ref && `Reference: ${ref}`,
        consent && `Consent shown: ${consent}`,
      ].filter(Boolean);
      const message = [...head, '', 'Report summary:', ...reportLines(body.report)].join('\n');

      const [row] = await db('product_contact_submissions')
        .insert({
          product_name: label,
          product_slug: `tool-${tool}`,
          full_name: name,
          email,
          phone: phone || null,
          company: company || null,
          subject: `${label}: PDF report download`,
          message,
          preferred_contact_method: 'email',
          subscribe_newsletter: false,
        })
        .returning('id');
      const id = row && typeof row === 'object' ? row.id : row;

      const to = process.env.LEAD_NOTIFY_TO;
      if (to) {
        // Never let a mail problem fail the visitor's download; the lead is already saved.
        sendMail({
          to,
          subject: `New calculator lead: ${label}`,
          text: `${name} <${email}>${company ? `, ${company}` : ''}${country ? `, ${country}` : ''}\n\n${message}`,
        }).catch((err) => log.error('Lead notification failed:', err.message));
      }

      return res.status(201).json({ ok: true, id });
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { createLeadController, TOOLS };
