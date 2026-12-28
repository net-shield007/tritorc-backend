// The packaging page of the website (/tools/packaging) and its team page in the dashboard (/admin/packaging).
// Customers send quote requests; marketing passes each one to a sales region, sales notes the ERP quote number.
// There are no prices here: quotations are made in the ERP.
const { isValidEmail } = require('../utils/mailer');
const { cleanRequest, readSnapshot, cleanCatalog, publicCatalog, text } = require('../utils/packagingClean');

const LIST_LIMIT = 1000;
const STATUSES = ['new', 'sales', 'quoted', 'closed'];
const refOf = (id) => `TRQ-${String(id).padStart(6, '0')}`;
const idOf = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

// The request in the form the pages use.
const view = (r) => ({
  id: r.id, ref: refOf(r.id), rev: r.rev, created: r.created_at, status: r.status, outcome: r.outcome || '',
  assignee: r.assignee || '', erpQuote: r.erp_quote || '', reason: r.reason || '', handoff: {}, history: r.history, ...r.details,
  ...(r.snapshot ? { snapshot: `data:image/jpeg;base64,${Buffer.from(r.snapshot).toString('base64')}` } : {}),
});

function createPackagingController({ store, sendMail, limiter, log = console }) {
  return {
    // ---- the website ----
    async publicCatalog(req, res, next) {
      try {
        res.set('Cache-Control', 'public, max-age=60');
        res.json(publicCatalog((await store.catalog()).data));
      } catch (err) { next(err); }
    },

    async create(req, res, next) {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        // Hidden field only a bot fills in: pretend it worked and keep nothing.
        if (text(body.website, 200)) return res.status(201).json({ ok: true });

        const gate = limiter.take(req.ip || 'unknown');
        if (!gate.allowed) {
          res.set('Retry-After', String(gate.retryAfterSec));
          return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
        }

        const { details, error } = cleanRequest(body.request);
        if (error) return res.status(400).json({ error });
        const c = details.customer;
        const problem = c.name.length < 2 ? 'Please enter your name.' : c.company.length < 2 ? 'Please enter your company name.'
          : !isValidEmail(c.email) ? 'Please enter a valid email address.' : !c.country ? 'Please choose your country.' : '';
        if (problem) return res.status(400).json({ error: problem });

        const snapshot = readSnapshot(body.request.snapshot);
        const id = await store.add({
          details, snapshot, ip: text(req.ip, 64) || null,
          history: [{ at: new Date().toISOString(), by: 'Customer', text: 'Quote request sent' }],
        });
        const ref = refOf(id);

        const to = process.env.PACKAGING_NOTIFY_TO || process.env.QUESTIONNAIRE_NOTIFY_TO || process.env.LEAD_NOTIFY_TO;
        if (to) {
          const d = details.delivery;
          const lines = [
            `Packaging quote request ${ref}`, '',
            `Name: ${c.name}`, `Company: ${c.company}`, `Email: ${c.email}`, `Phone: ${c.phone || '-'}`, `Country: ${c.country}`,
            `Deliver to: ${[d.city, d.country].filter(Boolean).join(', ') || '-'}`, `Needed by: ${d.date || '-'}`, '',
            ...details.shipment.map((p, i) => `${i + 1}. ${p.qty} x ${p.title}${p.code ? ` (${p.code})` : ''}: ${p.contents.join(', ')}`),
            '', `Notes: ${details.notes || '-'}`,
          ];
          // Never let a mail problem fail the customer's request; it is already saved.
          sendMail({
            to, replyTo: c.email, subject: `Packaging quote request ${ref}: ${c.company}`, text: lines.join('\n'),
            attachments: snapshot ? [{ filename: `${ref}.jpg`, content: snapshot, contentType: 'image/jpeg' }] : [],
          }).catch((err) => log.error('Packaging notification failed:', err.message));
        }
        return res.status(201).json({ ok: true, ref });
      } catch (err) { return next(err); }
    },

    // ---- the team ----
    async list(req, res, next) {
      try { res.set('Cache-Control', 'no-store'); res.json((await store.list(LIST_LIMIT)).map(view)); } catch (err) { next(err); }
    },

    async get(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const row = id && (await store.get(id));
        if (!row) return res.status(404).json({ error: 'This request does not exist.' });
        res.set('Cache-Control', 'no-store');
        res.json(view(row));
      } catch (err) { next(err); }
    },

    // One step of the request: { rev, status, outcome, assignee, erpQuote, reason, by, text }. The history line is written
    // here, with the login of the person, so it cannot be changed afterwards.
    async update(req, res, next) {
      try {
        const id = idOf(req.params.id);
        const row = id && (await store.get(id));
        if (!row) return res.status(404).json({ error: 'This request does not exist.' });
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        const change = {
          status: STATUSES.includes(b.status) ? b.status : null,
          outcome: b.status === 'closed' ? (b.outcome === 'won' ? 'won' : 'lost') : null,
          assignee: text(b.assignee, 80) || null, erp_quote: text(b.erpQuote, 80) || null, reason: text(b.reason, 500) || null,
        };
        const note = text(b.text, 1000);
        if (!change.status || !note) return res.status(400).json({ error: 'This change is not valid.' });
        if (change.status === 'sales' && !change.assignee) return res.status(400).json({ error: 'Choose the sales region.' });
        if (change.status === 'quoted' && !change.erp_quote) return res.status(400).json({ error: 'Enter the ERP quote number.' });
        const by = [text(b.by, 80) || 'Team', text(req.user.email, 254)].filter(Boolean).join(' · ');
        const history = [...row.history, { at: new Date().toISOString(), by, text: note }];
        if (b.rev !== row.rev || !(await store.update(id, row.rev, { ...change, history }))) {
          return res.status(409).json({ error: 'Someone else changed this request a moment ago. It has been reloaded; please check it and try again.' });
        }
        res.json(view(await store.get(id)));
      } catch (err) { next(err); }
    },

    async catalog(req, res, next) {
      try {
        const { rev, updated, data } = await store.catalog();
        res.set('Cache-Control', 'no-store');
        res.json({ ...data, rev, updated });
      } catch (err) { next(err); }
    },

    async saveCatalog(req, res, next) {
      try {
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        if (!Number.isInteger(b.rev) || b.rev < 0) return res.status(400).json({ error: 'Reload the page before you save.' });
        const { catalog, error } = cleanCatalog(b.catalog);
        if (error) return res.status(400).json({ error });
        if (!(await store.saveCatalog(b.rev, catalog, text(req.user.email, 254) || null))) {
          return res.status(409).json({ error: 'Someone else changed the catalogue since you opened it. Reload the page, then make your change again.' });
        }
        res.json({ ok: true, rev: b.rev + 1 });
      } catch (err) { next(err); }
    },
  };
}

module.exports = { createPackagingController };
