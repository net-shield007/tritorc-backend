// Calculator settings: what staff edit in the dashboard (draft, publish, history, restore, pictures, leads)
// and what the website's calculators read (the published settings and pictures).
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const V = require('../utils/tcValidate');
const defaults = require('../utils/calculatorDefaults.json');
const { getJwtSecret } = require('../utils/jwtSecret');
const { PRODUCTS } = require('../utils/calculatorStore');

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const PREVIEW_MINUTES = 15;
const hardMaxFor = (product) =>
  product === 'tension' ? V.HARD_MAX_BAR_TENSION : product === 'torque' ? V.HARD_MAX_BAR : null;

const clone = (v) => JSON.parse(JSON.stringify(v));
const productOf = (req) => {
  const p = req.params.product || req.query.product || 'torque';
  return PRODUCTS.includes(p) ? p : null;
};

// Who is editing: superadmin and admin manage everything, editor edits settings, viewer only sees leads.
const roleOf = (user) => (['superadmin', 'admin'].includes(user.role) ? 'admin' : user.role === 'editor' ? 'editor' : 'sales');

// Only real pictures: check the first bytes instead of trusting the declared type.
function imageType(buf) {
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// The calculator-download enquiry as the settings manager shows it.
function leadView(r) {
  const lines = String(r.message || '').split('\n');
  const field = (name) => {
    const hit = lines.find((l) => l.startsWith(`${name}: `));
    return hit ? hit.slice(name.length + 2) : '';
  };
  const at = lines.indexOf('Report summary:');
  const report = {};
  if (at >= 0) {
    for (const l of lines.slice(at + 1)) {
      const i = l.indexOf(': ');
      if (i > 0) report[l.slice(0, i)] = l.slice(i + 2);
    }
  }
  return {
    id: String(r.id),
    at: r.created_at,
    name: r.full_name,
    email: r.email,
    company: r.company || '',
    country: field('Country'),
    phone: r.phone || '',
    consent: /^Consent shown:/m.test(r.message || ''),
    ref: field('Reference'),
    product: String(r.product_slug || '').replace(/^tool-/, ''),
    report,
  };
}

// Quotes a CSV cell; a leading = + - @ is defused so a spreadsheet never runs it as a formula.
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;

function createCalculatorSettingsController({ store }) {
  const fail = (res, status, error, extra) => res.status(status).json({ error, ...extra });
  const baseOf = async (product) => (await store.live(product))?.config || clone(defaults[product]);
  const liveNumber = async (product) => (await store.live(product))?.version || 1; // 1 is the built-in set

  return {
    // ---- the website's calculators (public) ----
    async publicConfig(req, res, next) {
      try {
        const product = productOf(req);
        if (!product) return fail(res, 404, 'Unknown calculator.');
        const live = await store.live(product);
        const config = live ? { ...live.config, _version: live.version } : { ...clone(defaults[product]), _version: 1 };
        res.set('Cache-Control', 'public, max-age=60');
        res.json(config);
      } catch (err) { next(err); }
    },

    async publicImage(req, res, next) {
      try {
        const img = /^[a-f0-9]{16}$/.test(req.params.id) ? await store.image(req.params.id) : null;
        if (!img) return fail(res, 404, 'Not found.');
        res.set({
          'Content-Type': img.content_type,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'public, max-age=31536000, immutable', // a new upload always gets a new id
        });
        res.send(img.data);
      } catch (err) { next(err); }
    },

    // The unpublished draft, for the calculator's "?preview" mode. Opens with a short-lived preview token.
    async previewConfig(req, res, next) {
      try {
        const product = productOf(req);
        const token = (req.headers.authorization || '').split(' ')[1];
        let claims = null;
        try { claims = jwt.verify(token, getJwtSecret()); } catch (e) { /* handled below */ }
        if (!product || !claims || claims.purpose !== 'calculator-preview' || claims.product !== product) {
          return fail(res, 403, 'This preview link has expired.');
        }
        const draft = await store.draft(product);
        res.set('Cache-Control', 'no-store');
        res.json({ config: draft ? draft.config : await baseOf(product) });
      } catch (err) { next(err); }
    },

    // ---- staff ----
    me(req, res) {
      res.json({ user: req.user.email || 'staff', role: roleOf(req.user) });
    },

    async getDraft(req, res, next) {
      try {
        const product = productOf(req);
        if (!product) return fail(res, 400, 'Unknown calculator.');
        const draft = await store.draft(product);
        const published = await baseOf(product);
        res.json({ config: draft ? draft.config : clone(published), published, version: await liveNumber(product), hasDraft: !!draft });
      } catch (err) { next(err); }
    },

    async putDraft(req, res, next) {
      try {
        const product = productOf(req);
        const cfg = req.body;
        if (!product) return fail(res, 400, 'Unknown calculator.');
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return fail(res, 400, 'The settings are not valid.');
        if ((cfg.kind || 'torque') !== product) return fail(res, 400, 'These settings belong to another calculator.');
        await store.saveDraft(product, cfg, req.user.email);
        res.json({ ok: true });
      } catch (err) { next(err); }
    },

    async deleteDraft(req, res, next) {
      try {
        const product = productOf(req);
        if (!product) return fail(res, 400, 'Unknown calculator.');
        await store.clearDraft(product);
        await store.log(req.user.email, 'discard draft', product);
        res.json({ ok: true });
      } catch (err) { next(err); }
    },

    async publish(req, res, next) {
      try {
        const product = productOf(req);
        if (!product) return fail(res, 400, 'Unknown calculator.');
        const note = typeof req.body?.note === 'string' ? req.body.note.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
        if (!note) return fail(res, 400, 'Write a short note about what you changed.');
        const draft = await store.draft(product);
        if (!draft) return fail(res, 400, 'There is no draft to publish.');
        const verdict = V.validateConfig(draft.config, { hardMaxBar: hardMaxFor(product) });
        if (verdict.errors.length) {
          return fail(res, 400, `The settings fail the safety checks: ${verdict.errors[0].msg}`, { errors: verdict.errors });
        }
        const changes = V.diffConfig(await baseOf(product), draft.config).length;
        if (!changes) return fail(res, 400, 'Nothing has changed since the live version.');
        const version = await store.publish(product, {
          config: draft.config, note, by: req.user.email, changes, baseVersion: await liveNumber(product),
        });
        await store.log(req.user.email, 'publish', `${product} version ${version}: ${note}`);
        res.json({ ok: true, version });
      } catch (err) { next(err); }
    },

    async history(req, res, next) {
      try {
        const product = productOf(req);
        if (!product) return fail(res, 400, 'Unknown calculator.');
        const rows = await store.versions(product);
        const versions = rows.map((r) => ({ version: r.version, at: r.created_at, by: r.created_by, note: r.note, changes: r.changes }));
        versions.push({ version: 1, at: rows.length ? rows[rows.length - 1].created_at : new Date(), by: 'system', note: 'Built-in values', changes: 0 });
        res.json({ current: await liveNumber(product), versions });
      } catch (err) { next(err); }
    },

    async historyVersion(req, res, next) {
      try {
        const product = productOf(req);
        const n = Number(req.params.version);
        if (!product || !Number.isInteger(n) || n < 1) return fail(res, 404, 'Not found.');
        const hit = n === 1 ? { config: clone(defaults[product]) } : await store.version(product, n);
        if (!hit) return fail(res, 404, 'Not found.');
        const before = n === 1 ? hit.config : (await store.version(product, n - 1))?.config || clone(defaults[product]);
        res.json({ version: n, changes: V.diffConfig(before, hit.config) });
      } catch (err) { next(err); }
    },

    // Restoring publishes an older version again as a new one; nothing is rewritten.
    async rollback(req, res, next) {
      try {
        const product = productOf(req);
        const n = Number(req.body?.version);
        if (!product || !Number.isInteger(n) || n < 1) return fail(res, 400, 'Choose a version to restore.');
        const hit = n === 1 ? { config: clone(defaults[product]) } : await store.version(product, n);
        if (!hit) return fail(res, 404, 'That version does not exist.');
        const live = await baseOf(product);
        const version = await store.publish(product, {
          config: hit.config, note: `Restored version ${n}`, by: req.user.email,
          changes: V.diffConfig(live, hit.config).length, baseVersion: await liveNumber(product),
        });
        await store.log(req.user.email, 'restore', `${product} version ${n} published as version ${version}`);
        res.json({ ok: true, version });
      } catch (err) { next(err); }
    },

    previewToken(req, res) {
      const product = productOf(req);
      if (!product) return fail(res, 400, 'Unknown calculator.');
      const token = jwt.sign({ purpose: 'calculator-preview', product }, getJwtSecret(), { expiresIn: `${PREVIEW_MINUTES}m` });
      res.json({ token, minutes: PREVIEW_MINUTES });
    },

    async audit(req, res, next) {
      try {
        const rows = await store.audit(100);
        res.json({ entries: rows.map((r) => ({ at: r.created_at, user: r.user_email, action: r.action, detail: r.detail || '' })) });
      } catch (err) { next(err); }
    },

    async uploadImage(req, res, next) {
      try {
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!data.length) return fail(res, 400, 'Choose a picture to upload.');
        if (data.length > MAX_IMAGE_BYTES) return fail(res, 413, 'That picture is over 2 MB. Make it smaller and try again.');
        const type = imageType(data);
        if (!type) return fail(res, 400, 'Use a PNG, JPEG or WebP picture.');
        const id = crypto.randomBytes(8).toString('hex');
        await store.saveImage({ id, type, data, by: req.user.email });
        await store.log(req.user.email, 'upload picture', id);
        res.status(201).json({ url: `/api/image/${id}` });
      } catch (err) { next(err); }
    },

    async leads(req, res, next) {
      try {
        res.json({ leads: (await store.leads()).map(leadView) });
      } catch (err) { next(err); }
    },

    async leadsCsv(req, res, next) {
      try {
        const rows = (await store.leads()).map(leadView);
        const head = ['Date', 'Name', 'Email', 'Company', 'Country', 'Phone', 'Calculator', 'Reference', 'Calculated'];
        const lines = rows.map((l) => [
          new Date(l.at).toISOString(), l.name, l.email, l.company, l.country, l.phone, l.product, l.ref,
          Object.entries(l.report).map(([k, v]) => `${k}: ${v}`).join('; '),
        ].map(csvCell).join(','));
        res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="calculator-leads.csv"', 'Cache-Control': 'private, no-store' });
        res.send([head.map(csvCell).join(','), ...lines].join('\r\n'));
      } catch (err) { next(err); }
    },

    async deleteLead(req, res, next) {
      try {
        const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
        const n = id && (await store.removeLead(id));
        if (!n) return fail(res, 404, 'Not found.');
        await store.log(req.user.email, 'delete lead', String(id));
        res.json({ ok: true });
      } catch (err) { next(err); }
    },
  };
}

module.exports = { createCalculatorSettingsController, roleOf, leadView, imageType };
