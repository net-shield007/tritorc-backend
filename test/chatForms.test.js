// Tests for the chat's enquiry form assistant: the answer checks, the step engine, saving into the same tables
// as the website forms, and the chat routes around it. No model is called: the bot and the extractor are stand-ins.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const detailsMigration = require('../migrations/20261222140000_chat_visitor_details');
const sourceMigration = require('../migrations/20261222120000_add_chat_source_to_enquiries');
const chatRouter = require('../routes/chat');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');
const { createMemoryBus } = require('../utils/chatBus');
const { createExtractor } = require('../utils/chatExtract');
const forms = require('../utils/chatForms');

const quiet = { error() {}, warn() {}, log() {} };
const open = () => createRateLimiter({ limit: 100000, windowMs: 60000 });
const NOW = new Date('2026-12-22T10:00:00Z');

async function database() {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  await detailsMigration.up(knex);
  // The two enquiry tables as the website forms use them.
  await knex.schema.createTable('contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('full_name').notNullable(); t.string('email').notNullable(); t.string('phone'); t.string('company');
    t.string('subject').notNullable(); t.text('message').notNullable();
    t.string('preferred_contact_method').notNullable().defaultTo('email');
    t.boolean('subscribe_newsletter').notNullable().defaultTo(false);
    t.string('location').notNullable(); t.string('project_status'); t.date('quotation_deadline');
    t.string('product_name'); t.string('product_slug'); t.string('status').defaultTo('new');
    t.timestamps(true, true);
  });
  await knex.schema.createTable('product_contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('product_name').notNullable(); t.string('product_slug').notNullable();
    t.string('full_name').notNullable(); t.string('email').notNullable(); t.string('phone'); t.string('company');
    t.string('subject').notNullable(); t.text('message').notNullable();
    t.string('preferred_contact_method').notNullable().defaultTo('email');
    t.boolean('subscribe_newsletter').notNullable().defaultTo(false);
    t.string('status').defaultTo('new');
    t.timestamps(true, true);
  });
  await sourceMigration.up(knex);
  return knex;
}

const newSession = async (knex, extra = {}) => {
  const [s] = await knex('chat_sessions').insert({ page_url: 'https://www.tritorc.com/en/product/hydraulic-torque-wrench', ...extra }).returning('*');
  return s;
};

// ---- the checks on each answer -----------------------------------------------------------------------------------
test('names: need real letters and must not be an address', () => {
  const v = forms.validators;
  assert.deepEqual(v.fullName('  Asha   Rao '), { ok: true, value: 'Asha Rao' });
  assert.equal(v.fullName('x').ok, false);
  assert.equal(v.fullName('12345').ok, false);
  assert.equal(v.fullName('asha@rao.com').ok, false);
  assert.equal(v.fullName('Ahmed Al-Farsi').ok, true);
  assert.equal(v.fullName('محمد علي').ok, true);
});

test('emails are lower-cased and checked; phones need 7 to 15 digits', () => {
  const v = forms.validators;
  assert.deepEqual(v.email(' Asha@Tritorc.COM '), { ok: true, value: 'asha@tritorc.com' });
  assert.equal(v.email('asha@').ok, false);
  assert.equal(v.email('no spaces@x.com').ok, false);
  assert.equal(v.phone('+971 4 123 4567').ok, true);
  assert.equal(v.phone('12345').ok, false);
  assert.equal(v.phone('call me maybe').ok, false);
  assert.equal(v.phone('1'.repeat(16)).ok, false);
});

test('dates are day first, must exist, and must not be in the past', () => {
  assert.deepEqual(forms.date('31/03/2027', { now: NOW }), { ok: true, value: '2027-03-31' });
  assert.deepEqual(forms.date('2027-03-31', { now: NOW }), { ok: true, value: '2027-03-31' });
  assert.deepEqual(forms.date('1.4.2027', { now: NOW }), { ok: true, value: '2027-04-01' });
  assert.equal(forms.date('31/02/2027', { now: NOW }).ok, false); // there is no 31 February
  assert.equal(forms.date('21/12/2026', { now: NOW }).ok, false); // yesterday
  assert.equal(forms.date('22/12/2026', { now: NOW }).ok, true); // today is fine
  assert.equal(forms.date('01/01/2031', { now: NOW }).ok, false); // too far away
  assert.equal(forms.date('next week', { now: NOW }).ok, false);
});

test('choices accept a number, the label or the start of it', () => {
  const pick = forms.choice([{ value: 'email', label: 'Email' }, { value: 'phone', label: 'Phone' }]);
  assert.equal(pick('2').value, 'phone');
  assert.equal(pick('Email').value, 'email');
  assert.equal(pick('ph').value, 'phone');
  assert.equal(pick('3').ok, false);
  assert.equal(pick('carrier pigeon').ok, false);
});

// ---- the step engine ---------------------------------------------------------------------------------------------
const run = (formType, state, ...inputs) => {
  const form = forms.FORMS[formType];
  let out;
  for (const text of inputs) out = forms.handle(form, state, text, { now: NOW });
  return out;
};

test('the product form asks one question at a time, then shows a review', () => {
  const state = forms.fresh({ productSlug: 'hydraulic-torque-wrench', productName: 'Hydraulic Torque Wrench' });
  let out = run('product', state, 'I need 10 units for a wind farm');
  assert.match(out.replies[0].body, /full name/i);
  out = run('product', state, 'Asha Rao');
  assert.match(out.replies[0].body, /email/i);
  out = run('product', state, 'asha@example.com');
  assert.equal(out.replies[0].meta.form.field.key, 'company');
  assert.equal(out.replies[0].meta.form.canSkip, true);
  out = run('product', state, 'skip');
  assert.equal(out.replies[0].meta.form.field.key, 'preferredContactMethod');
  out = run('product', state, 'email');
  assert.equal(out.replies[0].meta.form.step, 'review');
  assert.equal(state.step, 'review');
  assert.match(out.replies[0].body, /Hydraulic Torque Wrench/);
  assert.match(out.replies[0].body, /asha@example\.com/);
  assert.match(out.replies[0].body, /privacy/i);
  assert.deepEqual(out.replies[0].meta.form.actions.map((a) => a.id), ['confirm', 'cancel']);
});

test('a bad answer repeats the question with the reason and keeps the earlier answers', () => {
  const state = forms.fresh();
  run('contact', state, 'Two torque wrenches please', 'Asha Rao');
  const out = run('contact', state, 'not-an-email');
  assert.match(out.replies[0].body, /does not look like an email/i);
  assert.equal(out.replies[0].meta.form.field.key, 'email');
  assert.equal(state.values.fullName, 'Asha Rao');
});

test('phone becomes required only when the visitor wants a call', () => {
  const email = forms.fresh({ productSlug: 'x', productName: 'X' });
  run('product', email, 'Quote please', 'Asha Rao', 'a@b.co', 'skip', 'email');
  assert.equal(email.step, 'review');

  const phone = forms.fresh({ productSlug: 'x', productName: 'X' });
  let out = run('product', phone, 'Quote please', 'Asha Rao', 'a@b.co', 'skip', 'phone');
  assert.equal(out.replies[0].meta.form.field.key, 'phone');
  assert.equal(out.replies[0].meta.form.canSkip, false);
  out = run('product', phone, 'skip');
  assert.match(out.replies[0].body, /need this one/i);
  out = run('product', phone, '+44 20 7946 0958');
  assert.equal(phone.step, 'review');
});

test('"back" re-asks the last answer, "cancel" stops, and "yes" is never taken as a name', () => {
  const state = forms.fresh();
  run('contact', state, 'Quote please', 'Asha Rao');
  let out = run('contact', state, 'back');
  assert.equal(out.replies[0].meta.form.field.key, 'fullName');
  assert.equal(state.values.fullName, undefined);
  out = run('contact', state, 'yes');
  assert.match(out.replies[0].body, /rest of your details/i);
  assert.equal(state.values.fullName, undefined);
  out = run('contact', state, 'cancel');
  assert.equal(out.action, 'cancel');
});

test('"skip the rest" skips every optional question but not a required one', () => {
  const state = forms.fresh();
  run('contact', state, 'Quote please', 'Asha Rao', 'a@b.co');
  const out = run('contact', state, 'skip the rest');
  assert.equal(out.replies[0].meta.form.field.key, 'preferredContactMethod'); // required: still asked
  run('contact', state, 'email');
  assert.equal(state.step, 'review');
});

test('a question in the middle of the form goes to the bot, and the form picks up again', () => {
  const state = forms.fresh();
  run('contact', state, 'Quote please');
  const out = run('contact', state, 'What is the delivery time for a 3 inch wrench?');
  assert.equal(out.action, 'pass');
  assert.equal(state.step, 'collecting');
});

test('on the review, "change email" re-asks only that field and returns to the review', () => {
  const state = forms.fresh({ productSlug: 'x', productName: 'X' });
  run('product', state, 'Quote please', 'Asha Rao', 'a@b.co', 'skip', 'email');
  let out = run('product', state, 'change email');
  assert.equal(out.replies[0].meta.form.field.key, 'email');
  out = run('product', state, 'asha@new.co');
  assert.equal(out.replies[0].meta.form.step, 'review');
  assert.match(out.replies[0].body, /asha@new\.co/);
  assert.equal(run('product', state, 'confirm').action, 'submit');
});

// ---- saving ------------------------------------------------------------------------------------------------------
async function reviewedDraft(knex, session, formType = 'product') {
  const mail = [];
  const sendMail = async (m) => { mail.push(m); };
  const started = await forms.start({ db: knex, session, formType, text: '', now: NOW });
  const say = async (text) => {
    const d = await forms.activeDraft(knex, session.id);
    return forms.handleMessage({ db: knex, session, draft: d, text, now: NOW, sendMail, log: quiet, notifyTo: 'sales@example.com' });
  };
  return { mail, say, started };
}

test('a confirmed product enquiry lands in product_contact_submissions tagged chatbot, with a reference', async () => {
  const knex = await database();
  const session = await newSession(knex, { product_slug: 'hydraulic-torque-wrench' });
  const { say, mail, started } = await reviewedDraft(knex, session);
  assert.match(started.replies[0].body, /a few short questions/i);
  for (const t of ['10 wrenches for a wind farm project', 'Asha Rao', 'asha@example.com', 'Windcorp', 'email']) await say(t);
  const done = await say('confirm');

  const rows = await knex('product_contact_submissions');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'chatbot');
  assert.equal(rows[0].chat_session_id, session.id);
  assert.equal(rows[0].product_slug, 'hydraulic-torque-wrench');
  assert.equal(rows[0].product_name, 'Hydraulic Torque Wrench');
  assert.equal(rows[0].full_name, 'Asha Rao');
  assert.equal(rows[0].company, 'Windcorp');
  assert.match(rows[0].message, /10 wrenches/);
  assert.match(rows[0].message, /website chat/);
  assert.match(done.replies[0].body, new RegExp(`TR-P${rows[0].id}`));
  assert.equal(done.replies[0].meta.form.step, 'done');
  assert.equal(mail.length, 2); // the visitor's confirmation and the team's note
  assert.equal(mail[0].to, 'asha@example.com');
  assert.equal(mail[1].to, 'sales@example.com');
  assert.match(done.replies[0].body, /confirmation is on its way/);
  const after = await knex('chat_sessions').where({ id: session.id }).first();
  assert.equal(after.visitor_email, 'asha@example.com');
  assert.ok(after.consent_at);
  assert.equal((await knex('chat_form_drafts').first()).status, 'submitted');
  await knex.destroy();
});

test('a contact enquiry fills the extra columns and defaults the location', async () => {
  const knex = await database();
  const session = await newSession(knex);
  const { say } = await reviewedDraft(knex, session, 'contact');
  for (const t of ['Expander for 2 inch boiler tubes', 'Asha Rao', 'a@b.co', 'skip', 'skip', 'email', 'bidding', '31/03/2027']) await say(t);
  const done = await say('confirm');
  const [row] = await knex('contact_submissions');
  assert.equal(row.source, 'chatbot');
  assert.equal(row.location, 'Not Specified');
  assert.equal(row.project_status, 'bidding-stage');
  assert.match(String(row.quotation_deadline instanceof Date ? row.quotation_deadline.toISOString() : row.quotation_deadline), /2027-03-3/);
  assert.match(done.replies[0].body, /TR-C/);
  await knex.destroy();
});

test('confirming twice saves one enquiry', async () => {
  const knex = await database();
  const session = await newSession(knex, { product_slug: 'x-wrench' });
  const { say } = await reviewedDraft(knex, session);
  for (const t of ['Need a quote please', 'Asha Rao', 'a@b.co', 'skip', 'email']) await say(t);
  const d = await forms.activeDraft(knex, session.id);
  const args = { db: knex, session, draft: d, now: NOW, log: quiet };
  const [a, b] = await Promise.all([forms.submit(args), forms.submit(args)]);
  assert.equal((await knex('product_contact_submissions')).length, 1);
  assert.ok([a, b].some((r) => r.submitted));
  await knex.destroy();
});

test('if saving fails the draft returns to review with every answer kept', async () => {
  const knex = await database();
  const session = await newSession(knex, { product_slug: 'x-wrench' });
  const { say } = await reviewedDraft(knex, session);
  for (const t of ['Need a quote please', 'Asha Rao', 'a@b.co', 'skip', 'email']) await say(t);
  await knex.schema.dropTable('product_contact_submissions');
  const out = await say('confirm');
  assert.match(out.replies[0].body, /could not send/i);
  const draft = await forms.activeDraft(knex, session.id);
  assert.equal(draft.status, 'review');
  assert.equal(forms.readState(draft).values.email, 'a@b.co');
  await knex.destroy();
});

test('the product form needs a product page; starting a second form abandons the first', async () => {
  const knex = await database();
  const plain = await newSession(knex);
  await assert.rejects(forms.start({ db: knex, session: plain, formType: 'product' }), { code: 'no_product' });
  await assert.rejects(forms.start({ db: knex, session: plain, formType: 'nope' }), { code: 'unknown_form' });
  await forms.start({ db: knex, session: plain, formType: 'contact' });
  await forms.start({ db: knex, session: plain, formType: 'contact' });
  const drafts = await knex('chat_form_drafts').orderBy('id');
  assert.deepEqual(drafts.map((d) => d.status), ['abandoned', 'collecting']);
  await knex.destroy();
});

test('pre-filled values are checked like typed ones, and what is known is not asked again', async () => {
  const knex = await database();
  const session = await newSession(knex, { visitor_name: 'Asha Rao', visitor_email: 'a@b.co' });
  const extract = async () => ({ values: { fullName: 'asha@bad.com', company: 'Windcorp', message: 'Need 4 wrenches for a turbine' }, usage: { input: 50, output: 20 } });
  const started = await forms.start({ db: knex, session, formType: 'contact', text: 'I need 4 wrenches for a turbine at Windcorp', extract, now: NOW });
  const state = forms.readState(started.draft);
  assert.equal(state.values.company, 'Windcorp');
  assert.equal(state.values.message, 'Need 4 wrenches for a turbine');
  assert.equal(state.values.fullName, undefined); // looked like an address: rejected, so it is asked
  assert.equal(state.values.email, 'a@b.co');
  assert.match(started.replies[0].body, /full name/i);
  assert.deepEqual(started.usage, { input: 50, output: 20 });
  await knex.destroy();
});

test('a failing extractor does not stop the form', async () => {
  const knex = await database();
  const session = await newSession(knex);
  const started = await forms.start({ db: knex, session, formType: 'contact', text: 'a long enough message', extract: async () => { throw new Error('api down'); }, now: NOW });
  assert.match(started.replies[0].body, /What do you need/);
  await knex.destroy();
});

// ---- the extractor -----------------------------------------------------------------------------------------------
test('the extractor keeps only stated strings and survives bad output', async () => {
  const calls = [];
  const client = { messages: { create: async (req) => { calls.push(req); return { stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text: JSON.stringify({ fullName: null, email: 'a@b.co', phone: null, company: ' Windcorp ', location: null, message: 'x' }) }] }; } } };
  const extract = createExtractor({ client, log: quiet });
  const fields = [{ key: 'fullName' }, { key: 'email' }, { key: 'company' }, { key: 'message' }, { key: 'preferredContactMethod' }];
  const out = await extract({ formType: 'contact', text: 'I am with Windcorp and need a quote', fields });
  assert.deepEqual(out.values, { email: 'a@b.co', company: 'Windcorp', message: 'x' });
  assert.deepEqual(Object.keys(calls[0].output_config.format.schema.properties).sort(), ['company', 'email', 'fullName', 'message']);
  assert.equal(calls[0].temperature, undefined);

  assert.deepEqual((await extract({ formType: 'contact', text: 'hi', fields })).values, {}); // too short: no call
  assert.equal(calls.length, 1);
  const broken = createExtractor({ client: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] }) } }, log: quiet });
  assert.deepEqual((await broken({ formType: 'contact', text: 'a long enough message', fields })).values, {});
  const refused = createExtractor({ client: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } }, log: quiet });
  assert.deepEqual((await refused({ formType: 'contact', text: 'a long enough message', fields })).values, {});
});

// ---- through the chat routes ----------------------------------------------------------------------------------------
async function chatServer({ bot, extractFields } = {}) {
  const knex = await database();
  const app = express();
  const mail = [];
  app.use('/api/chat', chatRouter({
    db: knex, bus: createMemoryBus(), bot, log: quiet, startLimiter: open(), sessionLimiter: open(), ipLimiter: open(),
    sendMail: async (m) => { mail.push(m); }, extractFields,
  }));
  app.use(errorHandler);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { knex, call, mail, close() { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

const bodies = async (knex, sid) => (await knex('chat_messages').where({ session_id: sid }).orderBy('id')).map((m) => `${m.sender}: ${m.body}`);

test('route: the bot starts a form, the answers skip the model, and confirm saves the enquiry', async () => {
  let modelCalls = 0;
  const bot = async ({ text, onToken }) => {
    modelCalls += 1;
    const reply = 'Sure, I will ask a few quick questions.';
    onToken(reply);
    return { text: reply, usage: { input: 10, output: 5 }, startForm: 'contact' };
  };
  const s = await chatServer({ bot });
  const { body: started } = await s.call('POST', '/api/chat/session', { pageUrl: '/en' });
  const t = started.token;
  const sid = started.session.id;
  await s.call('POST', '/api/chat/message', { text: 'I want a quotation for torque wrenches' }, t);
  assert.equal(modelCalls, 1);
  let all = await bodies(s.knex, sid);
  assert.match(all[all.length - 1], /bot: .*What do you need/s);

  for (const text of ['Four 3 inch hydraulic wrenches', 'Asha Rao', 'a@b.co', 'skip', 'skip', 'email', 'skip', 'skip']) {
    const r = await s.call('POST', '/api/chat/message', { text }, t);
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal(modelCalls, 1, 'answering the form must not call the model');
  all = await bodies(s.knex, sid);
  assert.match(all[all.length - 1], /Please check your details/);

  await s.call('POST', '/api/chat/message', { text: 'confirm' }, t);
  const rows = await s.knex('contact_submissions');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'chatbot');
  assert.equal(s.mail.length, 1); // visitor confirmation (no team address configured)
  assert.match((await bodies(s.knex, sid)).pop(), /TR-C\d+/);
  await s.close();
});

test('route: a question during the form is answered by the bot, then the form asks again', async () => {
  const seen = [];
  const bot = async ({ text, onToken }) => {
    seen.push(text);
    const reply = text.startsWith('What') ? 'Delivery depends on the model; our team will confirm.' : 'Happy to help.';
    onToken(reply);
    return { text: reply, usage: { input: 1, output: 1 }, startForm: text.includes('quote') ? 'contact' : undefined };
  };
  const s = await chatServer({ bot });
  const { body: started } = await s.call('POST', '/api/chat/session', {});
  const t = started.token;
  await s.call('POST', '/api/chat/message', { text: 'I would like a quote' }, t);
  await s.call('POST', '/api/chat/message', { text: 'Two expanders for boiler tubes' }, t);
  await s.call('POST', '/api/chat/message', { text: 'What is the delivery time for these?' }, t);
  assert.deepEqual(seen, ['I would like a quote', 'What is the delivery time for these?']);
  const all = await bodies(s.knex, started.session.id);
  assert.match(all[all.length - 2], /Delivery depends/);
  assert.match(all[all.length - 1], /Back to your enquiry form[\s\S]*full name/i);
  await s.close();
});

test('route: the quote button opens a form; a product form needs a product page; a person in the chat blocks it', async () => {
  const s = await chatServer({ bot: async ({ onToken }) => { onToken('ok'); return { text: 'ok' }; } });
  const page = (await s.call('POST', '/api/chat/session', { product: 'hydraulic-torque-wrench' })).body;
  const plain = (await s.call('POST', '/api/chat/session', {})).body;

  let r = await s.call('POST', '/api/chat/form/start', { form: 'product' }, page.token);
  assert.equal(r.status, 201);
  assert.match((await bodies(s.knex, page.session.id)).pop(), /Hydraulic Torque Wrench|what would you like to know/i);

  r = await s.call('POST', '/api/chat/form/start', { form: 'product' }, plain.token);
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'no_product');
  r = await s.call('POST', '/api/chat/form/start', { form: 'bogus' }, plain.token);
  assert.equal(r.status, 400);
  r = await s.call('POST', '/api/chat/form/start', { form: 'contact' });
  assert.equal(r.status, 401);

  await s.knex('chat_sessions').where({ id: plain.session.id }).update({ mode: 'human' });
  r = await s.call('POST', '/api/chat/form/start', { form: 'contact' }, plain.token);
  assert.equal(r.status, 409);
  await s.close();
});

test('route: what the visitor already wrote pre-fills the form, and the extraction tokens are counted', async () => {
  const extractFields = async ({ text }) => {
    assert.match(text, /Windcorp/);
    return { values: { company: 'Windcorp', message: 'Four wrenches for turbine bolts' }, usage: { input: 100, output: 30 } };
  };
  const bot = async ({ onToken }) => { onToken('Sure.'); return { text: 'Sure.', usage: { input: 10, output: 5 }, startForm: 'contact' }; };
  const s = await chatServer({ bot, extractFields });
  const { body: started } = await s.call('POST', '/api/chat/session', {});
  await s.call('POST', '/api/chat/message', { text: 'I need a quote for four wrenches for turbine bolts at Windcorp' }, started.token);
  const last = (await bodies(s.knex, started.session.id)).pop();
  assert.match(last, /full name/i); // the need and the company were already known
  const usage = await s.knex('chat_usage').first();
  assert.equal(Number(usage.input_tokens), 110);
  assert.equal(Number(usage.output_tokens), 35);
  await s.close();
});
