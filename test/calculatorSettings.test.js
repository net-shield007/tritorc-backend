const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const buildRouters = require('../routes/calculatorSettings');
const { leadView, imageType } = require('../controllers/calculatorSettingsController');
const errorHandler = require('../middleware/errorHandler');
const { getJwtSecret } = require('../utils/jwtSecret');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';
const defaults = require('../utils/calculatorDefaults.json');

// In-memory stand-in with the same methods as utils/calculatorStore.js.
function fakeStore() {
  const versions = []; const drafts = new Map(); const auditRows = []; const images = new Map();
  const leads = [{ id: 5, product_slug: 'tool-torque', full_name: '=cmd Asha', email: 'a@example.com', phone: '', company: 'Acme',
    created_at: new Date('2026-12-01T10:00:00Z'),
    message: 'Downloaded a PDF report from the Bolt Torquing Calculator.\nCountry: India\nReference: TC-1\nConsent shown: I agree\n\nReport summary:\ntorqueNm: 812\ntool: TSL-3' }];
  const clone = (v) => JSON.parse(JSON.stringify(v));
  return {
    async live(p) { const v = versions.filter((x) => x.product === p).sort((a, b) => b.version - a.version)[0]; return v ? clone(v) : null; },
    async version(p, n) { const v = versions.find((x) => x.product === p && x.version === n); return v ? clone(v) : null; },
    async versions(p) { return versions.filter((x) => x.product === p).sort((a, b) => b.version - a.version).map((v) => ({ version: v.version, created_at: v.created_at, created_by: v.created_by, note: v.note, changes: v.changes })); },
    async draft(p) { return drafts.has(p) ? { config: clone(drafts.get(p)) } : null; },
    async saveDraft(p, c) { drafts.set(p, clone(c)); },
    async clearDraft(p) { drafts.delete(p); },
    async publish(p, { config, note, by, changes, baseVersion }) {
      const top = Math.max(0, ...versions.filter((x) => x.product === p).map((x) => x.version));
      const version = Math.max(top, baseVersion) + 1;
      versions.push({ product: p, version, config: clone(config), note, created_by: by, changes, created_at: new Date() });
      drafts.delete(p);
      return version;
    },
    async audit() { return auditRows.slice().reverse(); },
    async log(user, action, detail) { auditRows.push({ user_email: user, action, detail, created_at: new Date() }); },
    async saveImage({ id, type, data }) { images.set(id, { content_type: type, data }); },
    async image(id) { return images.get(id) || null; },
    async leads() { return leads.slice(); },
    async removeLead(id) { const i = leads.findIndex((l) => l.id === id); if (i < 0) return 0; leads.splice(i, 1); return 1; },
  };
}

function start() {
  const store = fakeStore();
  const routers = buildRouters({ db: () => { throw new Error('db not used'); }, store });
  const app = express();
  app.use('/api/config', routers.config);
  app.use('/api/image', routers.image);
  app.use('/api/admin', routers.admin);
  app.use(errorHandler);
  const server = app.listen(0);
  const call = (method, path, { role, body, raw, headers = {}, token } = {}) => new Promise((resolve, reject) => {
    const h = { ...headers };
    const data = raw ?? (body !== undefined ? JSON.stringify(body) : undefined);
    if (body !== undefined) h['Content-Type'] = 'application/json';
    if (data !== undefined) h['Content-Length'] = Buffer.byteLength(data);
    if (role) h.Authorization = `Bearer ${jwt.sign({ email: `${role}@example.com`, role }, getJwtSecret())}`;
    if (token) h.Authorization = `Bearer ${token}`;
    const req = http.request({ port: server.address().port, path, method, headers: h }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const buf = Buffer.concat(chunks); let json = null; try { json = JSON.parse(buf.toString()); } catch (e) { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, json, buf, text: buf.toString() }); });
    });
    req.on('error', reject); if (data !== undefined) req.write(data); req.end();
  });
  return { call, store, close: () => server.close() };
}

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const edited = (product = 'torque', mutate = (c) => { c.general.targetLoad.default = 55; }) => {
  const c = JSON.parse(JSON.stringify(defaults[product]));
  mutate(c);
  return c;
};

test('before anything is published the calculators get the built-in values', async () => {
  const s = start();
  const r = await s.call('GET', '/api/config');
  const t = await s.call('GET', '/api/config/tension');
  const bad = await s.call('GET', '/api/config/nope');
  s.close();
  assert.equal(r.status, 200);
  assert.equal(r.json._version, 1);
  assert.equal(r.json.general.targetLoad.default, defaults.torque.general.targetLoad.default);
  assert.equal(t.json.kind, 'tension');
  assert.equal(bad.status, 404);
  assert.match(r.headers['cache-control'], /max-age=60/);
});

test('an edit reaches the calculator only after it is published', async () => {
  const s = start();
  const before = (await s.call('GET', '/api/config')).json.general.targetLoad.default;
  const save = await s.call('PUT', '/api/admin/draft?product=torque', { role: 'editor', body: edited() });
  const stillLive = (await s.call('GET', '/api/config')).json.general.targetLoad.default;
  const draft = await s.call('GET', '/api/admin/draft?product=torque', { role: 'editor' });
  const pub = await s.call('POST', '/api/admin/publish?product=torque', { role: 'editor', body: { note: 'Lower default target load' } });
  const live = await s.call('GET', '/api/config');
  s.close();
  assert.equal(save.status, 200);
  assert.equal(stillLive, before);
  assert.equal(draft.json.config.general.targetLoad.default, 55);
  assert.equal(draft.json.published.general.targetLoad.default, before);
  assert.equal(pub.status, 200);
  assert.equal(pub.json.version, 2);
  assert.equal(live.json.general.targetLoad.default, 55);
  assert.equal(live.json._version, 2);
});

test('each calculator keeps its own settings', async () => {
  const s = start();
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited() });
  await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: 'x' } });
  const tension = await s.call('GET', '/api/config/tension');
  s.close();
  assert.equal(tension.json._version, 1);
  assert.equal(tension.json.kind, 'tension');
});

test('publishing needs a note, a draft, a real change and passing safety checks', async () => {
  const s = start();
  const noDraft = await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: 'x' } });
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited() });
  const noNote = await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: '  ' } });
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited('torque', (c) => { c.general.pumpMaxBar = 5000; c.general.ratedBar = 5000; }) });
  const unsafe = await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: 'too high' } });
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited('torque', () => {}) });
  const same = await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: 'nothing' } });
  const live = await s.call('GET', '/api/config');
  s.close();
  assert.equal(noDraft.status, 400);
  assert.equal(noNote.status, 400);
  assert.equal(unsafe.status, 400);
  assert.match(unsafe.json.error, /safety checks/);
  assert.equal(same.status, 400);
  assert.equal(live.json._version, 1);
});

test('a draft for another calculator is refused', async () => {
  const s = start();
  const r = await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited('tension', () => {}) });
  s.close();
  assert.equal(r.status, 400);
});

test('history lists versions and restore publishes an old one again', async () => {
  const s = start();
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'admin', body: edited() });
  await s.call('POST', '/api/admin/publish?product=torque', { role: 'admin', body: { note: 'Lower default target load' } });
  const h = await s.call('GET', '/api/admin/history?product=torque', { role: 'editor' });
  const changes = await s.call('GET', '/api/admin/history/2?product=torque', { role: 'editor' });
  const editorRestore = await s.call('POST', '/api/admin/rollback?product=torque', { role: 'editor', body: { version: 1 } });
  const restore = await s.call('POST', '/api/admin/rollback?product=torque', { role: 'admin', body: { version: 1 } });
  const live = await s.call('GET', '/api/config');
  s.close();
  assert.deepEqual(h.json.versions.map((v) => v.version), [2, 1]);
  assert.equal(h.json.current, 2);
  assert.equal(changes.json.changes.length, 1);
  assert.equal(changes.json.changes[0].path, 'general.targetLoad.default');
  assert.equal(editorRestore.status, 403);
  assert.equal(restore.json.version, 3);
  assert.equal(live.json.general.targetLoad.default, defaults.torque.general.targetLoad.default);
});

test('discarding the draft returns to the live values', async () => {
  const s = start();
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'editor', body: edited() });
  const del = await s.call('DELETE', '/api/admin/draft?product=torque', { role: 'editor' });
  const draft = await s.call('GET', '/api/admin/draft?product=torque', { role: 'editor' });
  s.close();
  assert.equal(del.status, 200);
  assert.equal(draft.json.hasDraft, false);
  assert.equal(draft.json.config.general.targetLoad.default, defaults.torque.general.targetLoad.default);
});

test('who may do what', async () => {
  const s = start();
  const anon = await s.call('GET', '/api/admin/me');
  const viewer = await s.call('GET', '/api/admin/me', { role: 'viewer' });
  const viewerDraft = await s.call('GET', '/api/admin/draft?product=torque', { role: 'viewer' });
  const viewerLeads = await s.call('GET', '/api/admin/leads', { role: 'viewer' });
  const viewerDelete = await s.call('DELETE', '/api/admin/leads/5', { role: 'viewer' });
  const editorMe = await s.call('GET', '/api/admin/me', { role: 'editor' });
  const superMe = await s.call('GET', '/api/admin/me', { role: 'superadmin' });
  s.close();
  assert.equal(anon.status, 401);
  assert.equal(viewer.json.role, 'sales');
  assert.equal(viewerDraft.status, 403);
  assert.equal(viewerLeads.status, 200);
  assert.equal(viewerDelete.status, 403);
  assert.equal(editorMe.json.role, 'editor');
  assert.equal(superMe.json.role, 'admin');
});

test('preview: a short-lived token opens only the draft of its own calculator', async () => {
  const s = start();
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'editor', body: edited() });
  const minted = await s.call('POST', '/api/admin/preview-token?product=torque', { role: 'editor' });
  const ok = await s.call('GET', '/api/config/torque/preview', { token: minted.json.token });
  const wrongProduct = await s.call('GET', '/api/config/tension/preview', { token: minted.json.token });
  const none = await s.call('GET', '/api/config/torque/preview');
  const staffToken = await s.call('GET', '/api/config/torque/preview', { role: 'admin' });
  s.close();
  assert.equal(ok.status, 200);
  assert.equal(ok.json.config.general.targetLoad.default, 55);
  assert.equal(wrongProduct.status, 403);
  assert.equal(none.status, 403);
  assert.equal(staffToken.status, 403);
});

test('pictures: only real PNG, JPEG or WebP, up to 2 MB, served publicly', async () => {
  const s = start();
  const up = await s.call('POST', '/api/admin/image', { role: 'editor', raw: png, headers: { 'Content-Type': 'image/png' } });
  const got = await s.call('GET', up.json.url);
  const fake = await s.call('POST', '/api/admin/image', { role: 'editor', raw: Buffer.from('<svg onload=alert(1)>'), headers: { 'Content-Type': 'image/png' } });
  const big = await s.call('POST', '/api/admin/image', { role: 'editor', raw: Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]), headers: { 'Content-Type': 'image/png' } });
  const anon = await s.call('POST', '/api/admin/image', { raw: png, headers: { 'Content-Type': 'image/png' } });
  const missing = await s.call('GET', '/api/image/0123456789abcdef');
  const junk = await s.call('GET', '/api/image/..%2Fetc');
  s.close();
  assert.equal(up.status, 201);
  assert.match(up.json.url, /^\/api\/image\/[a-f0-9]{16}$/);
  assert.equal(got.status, 200);
  assert.equal(got.headers['content-type'], 'image/png');
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(got.buf, png);
  assert.equal(fake.status, 400);
  assert.equal(big.status, 413);
  assert.equal(anon.status, 401);
  assert.equal(missing.status, 404);
  assert.equal(junk.status, 404);
});

test('calculator leads: shown in the manager format, exported safely, deleted by admins', async () => {
  const s = start();
  const list = await s.call('GET', '/api/admin/leads', { role: 'viewer' });
  const csv = await s.call('GET', '/api/admin/leads.csv', { role: 'viewer' });
  const del = await s.call('DELETE', '/api/admin/leads/5', { role: 'admin' });
  const after = await s.call('GET', '/api/admin/leads', { role: 'admin' });
  const again = await s.call('DELETE', '/api/admin/leads/5', { role: 'admin' });
  s.close();
  const lead = list.json.leads[0];
  assert.equal(lead.id, '5');
  assert.equal(lead.country, 'India');
  assert.equal(lead.ref, 'TC-1');
  assert.equal(lead.product, 'torque');
  assert.equal(lead.consent, true);
  assert.deepEqual(lead.report, { torqueNm: '812', tool: 'TSL-3' });
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.match(csv.text, /"'=cmd Asha"/); // a leading = is defused
  assert.equal(del.status, 200);
  assert.equal(after.json.leads.length, 0);
  assert.equal(again.status, 404);
});

test('the audit log records who did what', async () => {
  const s = start();
  await s.call('PUT', '/api/admin/draft?product=torque', { role: 'editor', body: edited() });
  await s.call('POST', '/api/admin/publish?product=torque', { role: 'editor', body: { note: 'Lower default target load' } });
  const a = await s.call('GET', '/api/admin/audit', { role: 'editor' });
  s.close();
  assert.equal(a.json.entries[0].action, 'publish');
  assert.equal(a.json.entries[0].user, 'editor@example.com');
  assert.match(a.json.entries[0].detail, /version 2: Lower default target load/);
});

test('helpers: lead parsing and image sniffing', () => {
  assert.equal(leadView({ id: 1, message: 'x', product_slug: 'tool-expander' }).product, 'expander');
  assert.equal(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'image/jpeg');
  assert.equal(imageType(Buffer.from('hello world, not an image')), null);
});
