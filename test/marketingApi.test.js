const test = require('node:test');
const assert = require('node:assert');
const apiKey = require('../middleware/apiKey');
const { toMarketingLead, isTestLead } = require('../utils/marketingLead');

const KEY = 'a'.repeat(40);

function run(headers, env) {
  const old = process.env.MARKETING_API_KEY;
  process.env.MARKETING_API_KEY = env;
  let status = 200, called = false;
  const res = { status(c) { status = c; return this; }, json() { return this; } };
  apiKey({ headers }, res, () => { called = true; });
  process.env.MARKETING_API_KEY = old;
  return { status, called };
}

test('missing or wrong key is 401, right key passes', () => {
  assert.strictEqual(run({}, KEY).status, 401);
  assert.strictEqual(run({ authorization: 'Bearer nope' }, KEY).status, 401);
  assert.strictEqual(run({ authorization: 'Basic ' + KEY }, KEY).status, 401);
  assert.strictEqual(run({ authorization: 'Bearer ' + KEY }, KEY).called, true);
});

test('not configured, or key too short, answers 503', () => {
  assert.strictEqual(run({ authorization: 'Bearer ' + KEY }, '').status, 503);
  assert.strictEqual(run({ authorization: 'Bearer short' }, 'short').status, 503);
});

test('two keys work while rotating', () => {
  const old = 'b'.repeat(40);
  assert.strictEqual(run({ authorization: 'Bearer ' + old }, `${old},${KEY}`).called, true);
  assert.strictEqual(run({ authorization: 'Bearer ' + KEY }, `${old},${KEY}`).called, true);
});

test('maps a lead row and strips the tracking blocks from the message', () => {
  const lead = toMarketingLead({
    id: 7, name: 'Asha', company: 'Gulf Works', email: 'asha@example.com', phone: '+97150', status: 'contacted',
    country_name: 'United Arab Emirates', country_code: '+971', campaign_id: '24163296868', gclid: 'x',
    page_url: 'https://solutions.tritorc.com/gcc/en/hydraulic-torque-wrench?gclid=x', created_at: '2026-11-01T10:00:00Z',
    first_contacted_at: '2026-11-01T10:30:00Z',
    message: 'Need a quote.\n\nGPS Location:\nStatus: denied\n',
  }, 2);
  assert.strictEqual(lead.landing_path, '/gcc/en/hydraulic-torque-wrench');
  assert.strictEqual(lead.first_reply_at, '2026-11-01T10:30:00.000Z');
  assert.strictEqual(lead.replies_count, 2);
  assert.strictEqual(lead.has_gclid, true);
  assert.strictEqual(lead.is_test, false);
  assert.ok(!lead.message.includes('GPS Location'));
});

test('flags internal and test submissions', () => {
  assert.strictEqual(isTestLead({ email: 'a.i@tritorc.com', name: 'Artificial Intelligence' }), true);
  assert.strictEqual(isTestLead({ email: 'x@y.com', name: 'test' }), true);
  assert.strictEqual(isTestLead({ email: 'buyer@acme.com', name: 'Raj', company: 'Acme' }), false);
});
