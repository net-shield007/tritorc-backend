// The packaging page's API on an in-memory Postgres (pg-mem); never touches a real database.
// PACKAGING_TEST_PG=<url of an empty throwaway database> runs the same tests on a real Postgres instead.
process.env.JWT_SECRET = 'test-secret-for-packaging';
process.env.PACKAGING_NOTIFY_TO = 'sales@example.com';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261228100000_create_packaging');
const packagingRouter = require('../routes/packaging');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');

const PG = process.env.PACKAGING_TEST_PG;
const JPEG = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}`;
const PNG = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
const request = (over = {}) => ({
  customer: { name: 'Asha Rao', company: 'Acme', email: 'Asha@Example.com', phone: '+91 98765 43210', country: 'India', country_code: 'IN' },
  delivery: { city: 'Pune', country: 'India', date: '2027-01-15' }, notes: 'Line 1\nLine 2',
  selection: { packages: [{ code: 'PC-382719', type: 'pelican', name: 'Plastic case', L: 380, W: 270, H: 180, qty: 2, n: 1, item: { model: 'TSL-3', evil: 'x' } }] },
  lines: [{ qty: 2, name: 'TSL-3', kind: 'tool' }],
  shipment: [{ title: 'Plastic case', sub: 'Pelican case', size: [404, 319, 192], contents: ['TSL-3 in each'], kind: 'pelican', code: 'PC-382719', qty: 2 }],
  snapshot: JPEG, ...over,
});

async function setup({ limit = 100 } = {}) {
  const db = PG ? require('knex')({ client: 'pg', connection: PG }) : newDb().adapters.createKnex();
  if (PG) await migration.down(db);
  await migration.up(db);
  const mails = [];
  const app = express();
  app.use('/api/packaging', packagingRouter({ db, sendMail: async (m) => { mails.push(m); }, limiter: createRateLimiter({ limit, windowMs: 60000 }), log: { error() {} } }));
  app.use(errorHandler);
  const server = app.listen(0);
  const call = async (method, path, body, role) => {
    const token = role && jwt.sign({ email: `${role}@tritorc.com`, role }, process.env.JWT_SECRET);
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/packaging${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };
  return { call, mails, close: async () => { server.closeAllConnections(); server.close(); await db.destroy(); } };
}

test('a request is stored, emailed and shown to the team with its picture', async (t) => {
  const s = await setup(); t.after(s.close);
  const sent = await s.call('POST', '/requests', { request: request() });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.ref, 'TRQ-000001');
  assert.equal(s.mails[0].replyTo, 'asha@example.com');
  assert.match(s.mails[0].text, /2 x Plastic case/);
  assert.equal(s.mails[0].attachments.length, 1);

  const list = await s.call('GET', '/requests', undefined, 'viewer');
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].snapshot, undefined);
  const one = (await s.call('GET', '/requests/1', undefined, 'viewer')).body;
  if (PG) assert.equal(one.snapshot, JPEG); // pg-mem does not keep bytes above 0x7f
  else assert.match(one.snapshot, /^data:image\/jpeg;base64,/);
  assert.equal(one.notes, 'Line 1\nLine 2');
  assert.deepEqual(one.selection.packages[0].item, { model: 'TSL-3' });
});

test('bad requests are refused, and a bad picture is only left out', async (t) => {
  const s = await setup(); t.after(s.close);
  const post = (r, extra) => s.call('POST', '/requests', { request: r, ...extra });
  assert.equal((await post(undefined)).status, 400);
  assert.equal((await post(request({ customer: { name: 'A B', company: 'Acme', email: 'nope', country: 'India' } }))).status, 400);
  assert.equal((await post(request({ selection: { packages: [{ type: 'constructor' }] } }))).status, 400);
  assert.equal((await post(request(), { website: 'spam' })).body.ref, undefined);
  assert.equal((await post(request({ snapshot: 'data:text/html;base64,AAAA' }))).status, 201);
  const list = (await s.call('GET', '/requests', undefined, 'viewer')).body;
  assert.equal(list.length, 1);
});

test('the public form is rate limited', async (t) => {
  const s = await setup({ limit: 1 }); t.after(s.close);
  assert.equal((await s.call('POST', '/requests', { request: request() })).status, 201);
  assert.equal((await s.call('POST', '/requests', { request: request() })).status, 429);
});

test('staff pages need a login, and viewers cannot change anything', async (t) => {
  const s = await setup(); t.after(s.close);
  await s.call('POST', '/requests', { request: request() });
  for (const [m, p] of [['GET', '/requests'], ['GET', '/requests/1'], ['PATCH', '/requests/1'], ['GET', '/admin/catalog'], ['PUT', '/admin/catalog']]) {
    assert.equal((await s.call(m, p, m === 'GET' ? undefined : {})).status, 401, `${m} ${p}`);
  }
  assert.equal((await s.call('PATCH', '/requests/1', { rev: 1, status: 'closed', text: 'x' }, 'viewer')).status, 403);
  assert.equal((await s.call('PUT', '/admin/catalog', { rev: 0, catalog: {} }, 'viewer')).status, 403);
});

test('a request moves through its steps, and a stale change is refused', async (t) => {
  const s = await setup(); t.after(s.close);
  await s.call('POST', '/requests', { request: request() });
  const patch = (b) => s.call('PATCH', '/requests/1', b, 'editor');
  const passed = await patch({ rev: 1, status: 'sales', assignee: 'Sales: Europe', by: 'Marketing', text: 'Passed to Sales: Europe' });
  assert.equal(passed.status, 200);
  assert.equal(passed.body.rev, 2);
  assert.equal(passed.body.history[1].by, 'Marketing · editor@tritorc.com');
  assert.equal((await patch({ rev: 1, status: 'new', text: 'stale' })).status, 409);
  assert.equal((await patch({ rev: 2, status: 'quoted', assignee: 'Sales: Europe', text: 'no number' })).status, 400);
  const quoted = await patch({ rev: 2, status: 'quoted', assignee: 'Sales: Europe', erpQuote: 'QT/1', text: 'Quotation QT/1 sent' });
  assert.equal(quoted.body.erpQuote, 'QT/1');
  const won = await patch({ rev: 3, status: 'closed', outcome: 'won', assignee: 'Sales: Europe', erpQuote: 'QT/1', text: 'Ordered' });
  assert.equal(won.body.outcome, 'won');
  assert.equal(won.body.history.length, 4);
});

test('the catalogue is saved for everyone; the website never sees cost or supplier', async (t) => {
  const s = await setup(); t.after(s.close);
  assert.deepEqual((await s.call('GET', '/catalog')).body, { packages: null, tools: null, rules: null, stickers: {} });
  const catalog = {
    packages: [{ code: 'CB-01', type: 'carton', name: 'Carton', L: 482.6, W: 381, H: 203.2, cost: 250, supplier: 'Box Co', max_kg: 20 }],
    tools: null, rules: null,
    stickers: { carton: { front: [{ id: 's1', src: PNG, ar: 1, x: 0.5, y: 0.5, w: 100, rot: 0 }] }, _tape: { style: 'white' }, other: 1 },
  };
  assert.equal((await s.call('PUT', '/admin/catalog', { rev: 0, catalog }, 'editor')).body.rev, 1);
  const pub = (await s.call('GET', '/catalog')).body;
  assert.deepEqual(pub.packages, [{ code: 'CB-01', type: 'carton', name: 'Carton', L: 482.6, W: 381, H: 203.2 }]);
  assert.equal(pub.stickers.carton.front[0].src, PNG);
  assert.equal(pub.stickers.other, undefined);
  const own = (await s.call('GET', '/admin/catalog', undefined, 'viewer')).body;
  assert.equal(own.packages[0].supplier, 'Box Co');
  assert.equal(own.rev, 1);

  assert.equal((await s.call('PUT', '/admin/catalog', { rev: 0, catalog }, 'editor')).status, 409);
  assert.equal((await s.call('PUT', '/admin/catalog', { rev: 1, catalog }, 'editor')).body.rev, 2);
  const bad = (c) => s.call('PUT', '/admin/catalog', { rev: 2, catalog: c }, 'editor');
  assert.match((await bad({ packages: [{ code: 'X', type: 'bag', L: 1, W: 1, H: 1 }] })).body.error, /row 1/);
  assert.equal((await bad({ stickers: { carton: { front: [{ id: 's1', src: 'https://evil.example/x.png' }] } } })).status, 400);
});
