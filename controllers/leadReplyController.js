// Reply mails for the contact, product and distribution leads: the same canned replies, wording
// (saved in the dashboard settings) and double-send protection the PPC leads have.
const { TEMPLATES, renderReply } = require('../utils/replyTemplates');
const { schemaCheck } = require('../utils/schemaCheck');

// lead_type value -> the table holding those leads.
const KINDS = {
  contact: 'contact_submissions',
  product: 'product_contact_submissions',
  distribution: 'distribution_submissions',
};

const fromAddress = () => process.env.MAIL_FROM || 'Tritorc <response@tritorc.com>';

// db: a knex instance. sendMail, getCustom and isValidEmail are passed in so tests can fake them.
function createLeadReplyController({ db, sendMail, getCustom, isValidEmail, log = console }) {
  const hasLog = schemaCheck(() => db.schema.hasTable('lead_email_log'));
  const inFlight = new Set(); // replies being sent right now, so a double click cannot send twice

  const parseId = (req) => {
    const id = Number(req.params.id);
    return Number.isInteger(id) && id > 0 ? id : null;
  };
  const findLead = (kind, id) => db(KINDS[kind]).where({ id, is_active: true }).first();
  const forTemplate = (lead) => ({ name: lead.full_name, company: lead.company, message: lead.message });

  // POST /:id/reply  { template, force }
  const send = (kind) => async (req, res, next) => {
    const id = parseId(req);
    const { template, force } = req.body || {};
    if (!id) return res.status(400).json({ error: 'Invalid id' });
    if (!TEMPLATES.includes(template)) {
      return res.status(400).json({ error: `Invalid template. Allowed templates: ${TEMPLATES.join(', ')}` });
    }

    const key = `${kind}:${id}:${template}`;
    if (inFlight.has(key)) return res.status(409).json({ error: 'This reply is already being sent' });
    inFlight.add(key);

    try {
      if (!(await hasLog())) {
        return res.status(503).json({ error: 'Email log table is missing. Run the latest migration first.' });
      }
      const lead = await findLead(kind, id);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      if (!isValidEmail(lead.email)) return res.status(400).json({ error: 'This lead has no valid email address' });

      if (force !== true) {
        const previous = await db('lead_email_log')
          .where({ lead_type: kind, submission_id: id, template, status: 'sent' })
          .orderBy('created_at', 'desc')
          .first();
        if (previous) {
          return res.status(409).json({ error: 'This reply was already sent to this lead', sent_at: previous.created_at });
        }
      }

      const { subject, text, html } = renderReply(template, forTemplate(lead), await getCustom(template));
      const to = lead.email.trim();
      const entry = { lead_type: kind, submission_id: id, template, to_email: to, sent_by: req.user && req.user.email };

      try {
        const info = await sendMail({ to, subject, text, html });
        await db('lead_email_log').insert({ ...entry, status: 'sent', message_id: info && info.messageId });
      } catch (err) {
        log.error('Lead reply failed', { kind, id, template, error: err.message });
        await db('lead_email_log')
          .insert({ ...entry, status: 'failed', error: String(err.message).slice(0, 1000) })
          .catch((logErr) => log.error('Failed to log reply error', logErr.message));
        if (err.code === 'MAIL_NOT_CONFIGURED') return res.status(503).json({ error: 'Mail is not configured on the server' });
        return res.status(502).json({ error: 'Failed to send the email' });
      }

      // "We will help you" moves a new lead to contacted; it never downgrades a later stage.
      let status = lead.status;
      if (template === 'will_help' && lead.status === 'new') {
        status = 'contacted';
        await db(KINDS[kind]).where({ id }).update({ status, updated_at: db.fn.now() });
      }
      res.status(200).json({ sent: true, template, to, status });
    } catch (err) {
      next(err);
    } finally {
      inFlight.delete(key);
    }
  };

  // POST /:id/reply-preview  { template } : the mail exactly as it would be sent to this lead. Sends nothing.
  const preview = (kind) => async (req, res, next) => {
    try {
      const id = parseId(req);
      const { template } = req.body || {};
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      if (!TEMPLATES.includes(template)) return res.status(400).json({ error: 'Unknown template' });
      const lead = await findLead(kind, id);
      if (!lead) return res.status(404).json({ error: 'Lead not found' });
      const rendered = renderReply(template, forTemplate(lead), await getCustom(template));
      res.json({ from: fromAddress(), to: lead.email, sample: false, ...rendered });
    } catch (err) {
      next(err);
    }
  };

  // GET /:id/replies : what has been sent to this lead, newest first.
  const history = (kind) => async (req, res, next) => {
    try {
      const id = parseId(req);
      if (!id) return res.status(400).json({ error: 'Invalid id' });
      if (!(await hasLog())) return res.json({ data: [] });
      const rows = await db('lead_email_log')
        .where({ lead_type: kind, submission_id: id, status: 'sent' })
        .orderBy('created_at', 'desc')
        .select('template', 'to_email', 'sent_by', 'created_at');
      res.json({ data: rows });
    } catch (err) {
      next(err);
    }
  };

  return { send, preview, history };
}

module.exports = { createLeadReplyController, KINDS };
