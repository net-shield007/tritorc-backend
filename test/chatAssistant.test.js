// The assistant's conversation: it introduces itself, the visitor's details reach the agents, "has that resolved your
// question?" and what follows from the answer, and qualified leads. The model is a scripted stand-in.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcrypt');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const detailsMigration = require('../migrations/20261222140000_chat_visitor_details');
const sourceMigration = require('../migrations/20261222120000_add_chat_source_to_enquiries');
const handoffMigration = require('../migrations/20261222130000_chat_handoff');
const chatRouter = require('../routes/chat');
const adminRouter = require('../routes/chatAdmin');
const errorHandler = require('../middleware/errorHandler');
const { createRateLimiter } = require('../utils/rateLimit');
const { createMemoryBus } = require('../utils/chatBus');
const { createHandoff, isOpen, checkHours } = require('../utils/chatHandoff');

const quiet = { error() {}, warn() {}, log() {} };
const open = () => createRateLimiter({ limit: 100000, windowMs: 60000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PASSWORD = 'a-long-test-password';

async function setup({ bot, waitMs, loginLimiter } = {}) {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  await detailsMigration.up(knex);
  await handoffMigration.up(knex);
  await knex.schema.createTable('contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('full_name').notNullable(); t.string('email').notNullable(); t.string('phone').notNullable(); t.string('company').notNullable();
    t.string('subject').notNullable(); t.text('message').notNullable();
    t.string('preferred_contact_method').notNullable().defaultTo('email');
    t.boolean('subscribe_newsletter').notNullable().defaultTo(false);
    t.string('location').notNullable(); t.string('project_status'); t.date('quotation_deadline');
    t.string('product_name'); t.string('product_slug'); t.string('status').defaultTo('new');
    t.timestamps(true, true);
  });
  await knex.schema.createTable('product_contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('product_name'); t.string('product_slug'); t.string('full_name'); t.string('email'); t.string('phone');
    t.string('company'); t.string('subject'); t.text('message'); t.string('preferred_contact_method');
    t.boolean('subscribe_newsletter'); t.string('status'); t.timestamps(true, true);
  });
  await sourceMigration.up(knex);

  await knex.schema.createTable('users', (t) => {
    t.increments('id').primary(); t.string('email').notNullable().unique(); t.string('password').notNullable();
    t.string('name').notNullable(); t.string('role').defaultTo('user');
  });
  const bus = createMemoryBus();
  const mail = [];
  const sendMail = async (m) => { mail.push(m); };
  const handoff = createHandoff({ db: knex, bus, sendMail, alertTo: 'alerts@example.com', log: quiet, waitMs });
  const app = express();
  app.use('/api/chat', chatRouter({
    db: knex, bus, bot: bot || (async ({ onToken }) => { onToken('Bot answer.'); return { text: 'Bot answer.' }; }), log: quiet,
    startLimiter: open(), sessionLimiter: open(), ipLimiter: open(), sendMail, handoff,
  }));
  app.use('/api/chat-admin', adminRouter({ db: knex, bus, handoff, sendMail, log: quiet, loginLimiter: loginLimiter || open(), heartbeatMs: 40 }));
  app.use(errorHandler);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };

  const hash = await bcrypt.hash(PASSWORD, 4);
  const addAgent = async (name, extra = {}) => {
    const email = `${name.toLowerCase()}@tritorc.test`;
    const [row] = await knex('chat_agents').insert({ name, email, password: hash, role: 'agent', team: 'sales', presence: 'online', last_seen_at: new Date(), ...extra }).returning('*');
    const login = await call('POST', '/api/chat-admin/auth/login', { email, password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    return { id: row.id, token: login.body.token, as: (m, p, b) => call(m, `/api/chat-admin${p}`, b, login.body.token) };
  };
  const visitor = async (body = {}) => {
    const r = await call('POST', '/api/chat/session', { pageUrl: '/en/hydraulic-torque-wrench', ...body });
    assert.equal(r.status, 201);
    return { token: r.body.token, id: r.body.session.id, as: (m, p, b) => call(m, `/api/chat${p}`, b, r.body.token), messages: async () => (await call('GET', '/api/chat/messages', undefined, r.body.token)).body };
  };
  const stream = async (token) => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/chat-admin/stream`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    const state = { text: '' };
    (async () => {
      const reader = res.body.getReader(); const decoder = new TextDecoder();
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; state.text += decoder.decode(value, { stream: true }); } } catch { /* aborted */ }
    })();
    return { state, status: res.status, close: () => controller.abort() };
  };
  const dashboardUser = async (role, extra = {}) => {
    const email = `${role}-${Math.random().toString(36).slice(2, 8)}@tritorc.test`;
    const [row] = await knex('users').insert({ email, password: hash, name: `Dash ${role}`, role, ...extra }).returning('*');
    const token = require('jsonwebtoken').sign({ id: row.id, email: row.email, role: row.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
    return { row, token };
  };
  return { knex, call, mail, addAgent, dashboardUser, visitor, stream, handoff, close() { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

const DETAILS = { name: 'Priya Shah', email: 'priya@windcorp.example', company: 'Windcorp', phone: '+971 4 123 4567', consent: true, greet: true };
const LEAD = { summary: 'Four 1500 Nm hydraulic torque wrenches for turbine tower bolts, needed by March.', intent: 'quote_request' };
const say = (extra = {}) => async ({ onToken }) => { onToken('Answer.'); return { text: 'Answer.', usage: { input: 1, output: 1 }, ...extra }; };
const lastBot = async (t, v) => { const m = (await v.messages()).messages.filter((x) => x.sender === 'bot'); return m[m.length - 1]; };

test('with details and greet the chat opens with a short introduction from the assistant, and the details are kept', async () => {
  process.env.CHAT_LEAD_NOTIFY_TO = 'sales@example.com';
  const t = await setup();
  try {
    const v = await t.visitor(DETAILS);
    const first = (await v.messages()).messages[0];
    assert.equal(first.sender, 'bot');
    assert.equal(first.body, "Hi, I am Tritorc's virtual assistant. How may I help you?");
    const row = await t.knex('chat_sessions').where({ id: v.id }).first();
    assert.equal(row.visitor_name, 'Priya Shah');
    assert.equal(row.visitor_email, 'priya@windcorp.example');
    assert.equal(row.visitor_company, 'Windcorp');
    assert.equal(row.visitor_phone, '+971 4 123 4567');
    assert.ok(row.consent_at);
    const plain = await t.visitor();
    assert.equal((await plain.messages()).messages.length, 0, 'no greeting unless asked for');
  } finally { await t.close(); }
});

test('the agent sees who the visitor is in the queue, the chat view and the summary', async () => {
  const t = await setup();
  try {
    const agent = await t.addAgent('Sam');
    const v = await t.visitor({ ...DETAILS, product: 'tsl-series' });
    assert.equal((await v.as('POST', '/handoff', {})).status, 201);
    const queue = await agent.as('GET', '/queue');
    const card = queue.body.waiting[0];
    assert.equal(card.visitor_name, 'Priya Shah');
    assert.equal(card.visitor_email, 'priya@windcorp.example');
    assert.equal(card.visitor_company, 'Windcorp');
    assert.equal(card.visitor_phone, '+971 4 123 4567');
    assert.match(card.summary, /Visitor: Priya Shah, priya@windcorp.example/);
    assert.match(card.summary, /Company: Windcorp/);
    const view = await agent.as('GET', `/sessions/${v.id}`);
    assert.equal(view.body.session.company, 'Windcorp');
    assert.equal(view.body.session.name, 'Priya Shah');
    assert.equal(view.body.messages[0].sender, 'bot', 'the introduction is part of what the agent reads');
  } finally { await t.close(); }
});

test('a chat the assistant is handling is listed for the team with who the visitor is and what they last asked, until a person takes over or it ends', async () => {
  const t = await setup();
  try {
    const agent = await t.addAgent('Sam');
    const v = await t.visitor({ ...DETAILS });
    await v.as('POST', '/message', { text: 'Which wrench do I need for M36 bolts?' });
    let queue = (await agent.as('GET', '/queue')).body;
    assert.equal(queue.bot.length, 1);
    assert.equal(queue.bot[0].sessionId, v.id);
    assert.equal(queue.bot[0].visitor_name, 'Priya Shah');
    assert.equal(queue.bot[0].lastVisitorMessage, 'Which wrench do I need for M36 bolts?');
    assert.equal(queue.waiting.length, 0);
    // the team can open it and read it
    assert.equal((await agent.as('GET', `/sessions/${v.id}`)).body.session.mode, 'bot');
    // asking for a person moves it to the waiting list
    await v.as('POST', '/handoff', {});
    queue = (await agent.as('GET', '/queue')).body;
    assert.equal(queue.bot.length, 0);
    assert.equal(queue.waiting.length, 1);
    // an ended chat is not listed
    const w = await t.visitor({ ...DETAILS, email: 'second@windcorp.example' });
    assert.equal((await agent.as('GET', '/queue')).body.bot.length, 1);
    await w.as('POST', '/end', {});
    assert.equal((await agent.as('GET', '/queue')).body.bot.length, 0);
  } finally { await t.close(); }
});

test('ended chats: the transcript says the visitor ended it, and the history lists it, searchable and by who may see it', async () => {
  const t = await setup();
  try {
    const sam = await t.addAgent('Sam');
    const lee = await t.addAgent('Lee');
    const boss = await t.addAgent('Boss', { role: 'supervisor' });
    // a chat the visitor ends while still with the assistant
    const a = await t.visitor({ ...DETAILS });
    await a.as('POST', '/message', { text: 'Which wrench for M36 bolts?' });
    await a.as('POST', '/end', {});
    // a chat Sam handled and Sam closed
    const b = await t.visitor({ ...DETAILS, name: 'Ravi Nair', email: 'ravi@steelco.example', company: 'Steelco' });
    await b.as('POST', '/handoff', {});
    await sam.as('POST', `/sessions/${b.id}/accept`, {});
    assert.equal((await sam.as('POST', `/sessions/${b.id}/close`, {})).status, 200);

    // the visitor never sees the note; the team does
    assert.ok(!(await a.messages()).messages.some((m) => /visitor ended/i.test(m.body)));
    const view = (await sam.as('GET', `/sessions/${a.id}`)).body;
    assert.ok(view.messages.some((m) => m.sender === 'system' && m.body === 'The visitor ended the chat.'));

    const lists = {};
    for (const [name, who] of [['sam', sam], ['lee', lee], ['boss', boss]]) lists[name] = (await who.as('GET', '/history')).body.chats;
    const row = (list, id) => list.find((c) => c.sessionId === id);
    assert.equal(row(lists.sam, a.id).endedBy, 'visitor');
    assert.equal(row(lists.sam, a.id).lastVisitorMessage, 'Which wrench for M36 bolts?');
    assert.equal(row(lists.sam, b.id).endedBy, 'agent');
    assert.equal(row(lists.sam, b.id).handledBy, 'Sam');
    assert.ok(row(lists.boss, b.id), 'a supervisor sees every ended chat');
    assert.ok(row(lists.lee, a.id), 'an agent sees ended chats nobody handled');
    assert.ok(!row(lists.lee, b.id), 'an agent does not see a chat another agent handled');
    assert.equal(lists.boss[0].sessionId, b.id, 'newest first');
    // search by name, e-mail or company
    assert.deepEqual((await boss.as('GET', '/history?q=steelco')).body.chats.map((c) => c.sessionId), [b.id]);
    assert.deepEqual((await boss.as('GET', '/history?q=nobody-by-this-name')).body.chats, []);
    // live chats are not in the history
    const live = await t.visitor({ ...DETAILS, email: 'live@windcorp.example' });
    assert.ok(!row((await boss.as('GET', '/history')).body.chats, live.id));
  } finally { await t.close(); }
});

test('after an answer the assistant asks "has that resolved your question?" with buttons, once, and "yes" closes the question', async () => {
  const t = await setup({ bot: say({ askResolved: true }) });
  try {
    const v = await t.visitor(DETAILS);
    assert.equal((await v.as('POST', '/message', { text: 'How do I read the torque on a TSL wrench?' })).status, 201);
    const q = await lastBot(t, v);
    assert.equal(q.body, 'Has that resolved your question?');
    assert.deepEqual(q.meta.choices.options.map((o) => o.id), ['resolved_yes', 'resolved_no']);
    // a second answer while the question is still open does not ask again
    await v.as('POST', '/message', { text: 'Thanks, one more thing' });
    const bots = (await v.messages()).messages.filter((m) => m.meta.choices);
    assert.equal(bots.length, 1);
  } finally { await t.close(); }
});

test('"Yes, resolved" is recorded and thanked; the buttons work once and only on the latest message', async () => {
  const t = await setup({ bot: say({ askResolved: true }) });
  try {
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'Question one' });
    const yes = await v.as('POST', '/choice', { id: 'resolved_yes' });
    assert.equal(yes.status, 201, JSON.stringify(yes.body));
    const row = await t.knex('chat_sessions').where({ id: v.id }).first();
    assert.equal(row.resolution, 'resolved');
    assert.ok(row.resolved_at);
    const all = (await v.messages()).messages;
    assert.ok(all.some((m) => m.sender === 'visitor' && m.body === 'Yes, resolved'));
    assert.match((await lastBot(t, v)).body, /resolved your query/);
    assert.equal((await v.as('POST', '/choice', { id: 'resolved_yes' })).status, 409, 'pressing it again');
    assert.equal((await v.as('POST', '/choice', { id: 'human' })).status, 409, 'a button that was never offered');
  } finally { await t.close(); }
});

test('typing something instead makes the old buttons stale', async () => {
  let n = 0;
  const t = await setup({ bot: async ({ onToken }) => { onToken('Reply.'); n += 1; return { text: 'Reply.', askResolved: n === 1 }; } });
  try {
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'First question' });
    await v.as('POST', '/message', { text: 'Actually, a different question' });
    assert.equal((await v.as('POST', '/choice', { id: 'resolved_yes' })).status, 409);
  } finally { await t.close(); }
});

test('"No, not yet" offers a person or more help; "Connect me with a person" queues the chat as unresolved', async () => {
  const t = await setup({ bot: say({ askResolved: true }) });
  try {
    const agent = await t.addAgent('Sam');
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'My wrench leaks oil' });
    assert.equal((await v.as('POST', '/choice', { id: 'resolved_no' })).status, 201);
    assert.equal((await t.knex('chat_sessions').where({ id: v.id }).first()).resolution, 'unresolved');
    const offer = await lastBot(t, v);
    assert.deepEqual(offer.meta.choices.options.map((o) => o.id), ['human', 'continue']);
    assert.match(offer.body, /connect you with someone from our team/);
    assert.equal((await v.as('POST', '/choice', { id: 'human' })).status, 201);
    const row = await t.knex('chat_sessions').where({ id: v.id }).first();
    assert.equal(row.mode, 'waiting');
    assert.match(row.summary, /did not resolve their question/);
    assert.equal((await t.knex('chat_handoffs').where({ session_id: v.id }).first()).reason, 'unresolved');
    const queue = await agent.as('GET', '/queue');
    assert.equal(queue.body.waiting[0].resolution, 'unresolved');
  } finally { await t.close(); }
});

test('"Tell the assistant more" keeps the chat with the assistant; with nobody available a person leads to the call-back form', async () => {
  const t = await setup({ bot: say({ askResolved: true }) });
  try {
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'My wrench leaks oil' });
    await v.as('POST', '/choice', { id: 'resolved_no' });
    assert.equal((await v.as('POST', '/choice', { id: 'continue' })).status, 201);
    assert.equal((await t.knex('chat_sessions').where({ id: v.id }).first()).mode, 'bot');
    assert.match((await lastBot(t, v)).body, /What else can you tell me/);
    // nobody is online: a person means a call-back request
    const w = await t.visitor(DETAILS);
    await w.as('POST', '/message', { text: 'Another question' });
    await w.as('POST', '/choice', { id: 'resolved_no' });
    assert.equal((await w.as('POST', '/choice', { id: 'human' })).status, 201);
    assert.equal((await lastBot(t, w)).meta.form.type, 'callback');
  } finally { await t.close(); }
});

test('a qualified lead is saved once, tagged, with the visitor details, a reference in the chat, and mails to both sides', async () => {
  process.env.CHAT_LEAD_NOTIFY_TO = 'sales@example.com';
  const t = await setup({ bot: say({ lead: LEAD }) });
  try {
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'I need four 1500 Nm wrenches by March, can you quote?' });
    const rows = await t.knex('contact_submissions');
    assert.equal(rows.length, 1);
    const lead = rows[0];
    assert.equal(lead.source, 'chatbot');
    assert.equal(lead.chat_session_id, v.id);
    assert.equal(lead.full_name, 'Priya Shah');
    assert.equal(lead.email, 'priya@windcorp.example');
    assert.equal(lead.company, 'Windcorp');
    assert.equal(lead.phone, '+971 4 123 4567');
    assert.match(lead.subject, /Qualified lead/);
    assert.match(lead.message, /Four 1500 Nm hydraulic torque wrenches/);
    assert.match(lead.message, /Qualified by the chat assistant: the visitor asked for a quotation/);
    const ref = `TR-C${lead.id}`;
    assert.equal((await t.knex('chat_sessions').where({ id: v.id }).first()).lead_ref, ref);
    const done = await lastBot(t, v);
    assert.equal(done.meta.event, 'lead_created');
    assert.match(done.body, new RegExp(`reference is ${ref}`));
    assert.deepEqual(t.mail.map((m) => m.to).sort(), ['priya@windcorp.example', 'sales@example.com']);
    assert.match(t.mail.find((m) => m.to === 'sales@example.com').text, /Why qualified/);
    // the same chat cannot create a second lead
    await v.as('POST', '/message', { text: 'Please also include spare parts' });
    assert.equal((await t.knex('contact_submissions')).length, 1);
    assert.equal((await v.messages()).messages.filter((m) => m.meta.event === 'lead_created').length, 1);
  } finally { await t.close(); }
});

test('a lead from a product page goes to the product enquiries; without details no lead is made and the visitor is told', async () => {
  const t = await setup({ bot: say({ lead: LEAD }) });
  try {
    const p = await t.visitor({ ...DETAILS, product: 'tsl-series' });
    await p.as('POST', '/message', { text: 'Quote for this please' });
    const rows = await t.knex('product_contact_submissions');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].product_slug, 'tsl-series');
    assert.equal(rows[0].source, 'chatbot');
    assert.equal((await t.knex('contact_submissions')).length, 0);
    const anon = await t.visitor();
    await anon.as('POST', '/message', { text: 'Quote please' });
    assert.equal((await t.knex('contact_submissions')).length, 0);
    assert.equal((await lastBot(t, anon)).meta.event, 'lead_failed');
  } finally { await t.close(); }
});

test('a lead is saved even when the visitor gave no phone or company, which the website tables require', async () => {
  const t = await setup({ bot: say({ lead: LEAD }) });
  try {
    const v = await t.visitor({ name: 'Priya Shah', email: 'priya@windcorp.example', consent: true, greet: true });
    await v.as('POST', '/message', { text: 'I need four 1500 Nm wrenches by March, can you quote?' });
    const rows = await t.knex('contact_submissions');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].phone, 'Not provided');
    assert.equal(rows[0].company, 'Not provided');
    assert.notEqual((await lastBot(t, v)).meta.event, 'lead_failed');
  } finally { await t.close(); }
});

test('a lead that cannot be saved says so plainly and gives the email address', async () => {
  const t = await setup({ bot: say({ lead: LEAD }) });
  try {
    await t.knex.schema.dropTable('contact_submissions');
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'Quote please' });
    const m = await lastBot(t, v);
    assert.equal(m.meta.event, 'lead_failed');
    assert.match(m.body, /has not reached our sales team/);
    assert.match(m.body, /response@tritorc\.com/);
  } finally { await t.close(); }
});

test('asking for a person in the same turn wins over a lead, and a lead turn does not also ask "resolved?"', async () => {
  const t = await setup({ bot: say({ lead: LEAD, requestHuman: 'asked' }) });
  try {
    await t.addAgent('Sam');
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'Quote please, and let me talk to someone' });
    assert.equal((await t.knex('contact_submissions')).length, 0);
    assert.equal((await t.knex('chat_sessions').where({ id: v.id }).first()).mode, 'waiting');
  } finally { await t.close(); }
  const t2 = await setup({ bot: say({ lead: LEAD, askResolved: true }) });
  try {
    const v = await t2.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'Quote please' });
    assert.equal((await v.messages()).messages.filter((m) => m.meta.choices).length, 0);
  } finally { await t2.close(); }
});


test('an agent can turn a chat into a lead: saved with the chat tag, a private note in the chat, receipt only when the visitor agreed', async () => {
  process.env.CHAT_LEAD_NOTIFY_TO = 'sales@example.com';
  const t = await setup();
  try {
    const a = await t.addAgent('Asha');
    const v = await t.visitor(DETAILS);
    await v.as('POST', '/message', { text: 'Do you rent torque wrenches for a shutdown in April?' });
    const out = await a.as('POST', `/sessions/${v.id}/lead`, { summary: 'Wants to rent hydraulic torque wrenches for an April shutdown.', intent: 'purchase_intent' });
    assert.equal(out.status, 201, JSON.stringify(out.body));
    assert.match(out.body.ref, /^[A-Z]+-?\w*\d+$|\d+/);
    const [lead] = await t.knex('contact_submissions');
    assert.equal(lead.source, 'chatbot');
    assert.equal(lead.chat_session_id, v.id);
    assert.equal(lead.full_name, 'Priya Shah');
    assert.match(lead.message, /Created by Asha from the website chat/);
    assert.match(lead.message, /April shutdown/);
    const session = await a.as('GET', `/sessions/${v.id}`);
    assert.equal(session.body.session.leadRef, out.body.ref);
    assert.ok(session.body.messages.some((m) => m.meta && m.meta.event === 'lead_created'), 'a private note records who created it');
    assert.ok(!(await v.messages()).messages.some((m) => /created lead/.test(m.body)), 'the visitor does not see the note');
    assert.ok(t.mail.some((m) => m.to === v.email || m.to === 'priya@windcorp.example'), 'the visitor got a receipt because they agreed');
    const again = await a.as('POST', `/sessions/${v.id}/lead`, { summary: 'Another try at the same enquiry.' });
    assert.equal(again.status, 409);
    assert.equal((await t.knex('contact_submissions')).length, 1);
  } finally { await t.close(); }
});

test('the lead form fills in missing details, and refuses an invalid email or an empty need', async () => {
  const t = await setup();
  try {
    const a = await t.addAgent('Asha');
    const v = await t.visitor();
    const bad = await a.as('POST', `/sessions/${v.id}/lead`, { name: 'Rahul', email: 'not-an-email', summary: 'Needs a quote for tube expanders.' });
    assert.equal(bad.status, 400);
    const short = await a.as('POST', `/sessions/${v.id}/lead`, { name: 'Rahul', email: 'rahul@plant.example', summary: 'quote' });
    assert.equal(short.status, 400);
    assert.equal((await t.knex('contact_submissions')).length, 0);
    const ok = await a.as('POST', `/sessions/${v.id}/lead`, { name: 'Rahul', email: 'rahul@plant.example', company: 'Plant Ltd', summary: 'Needs a quote for tube expanders for a boiler retube.', intent: 'quote_request' });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    const [lead] = await t.knex('contact_submissions');
    assert.equal(lead.full_name, 'Rahul');
    assert.equal(lead.company, 'Plant Ltd');
    assert.equal(lead.phone, 'Not provided');
    const s = await t.knex('chat_sessions').where({ id: v.id }).first();
    assert.equal(s.visitor_email, 'rahul@plant.example', 'the details are kept on the chat too');
    assert.ok(!t.mail.some((m) => m.to === 'rahul@plant.example'), 'no receipt to someone who never agreed to be contacted');
    const nobody = await t.call('POST', `/api/chat-admin/sessions/${v.id}/lead`, { summary: 'x'.repeat(20) });
    assert.equal(nobody.status, 401);
  } finally { await t.close(); }
});

test('ended chats can be filtered by lead, outcome, country, agent, date and the visitor\'s words, and the filters combine', async () => {
  const t = await setup();
  try {
    const sam = await t.addAgent('Sam');
    const boss = await t.addAgent('Boss', { role: 'supervisor' });
    const a = await t.visitor({ ...DETAILS });
    await a.as('POST', '/message', { text: 'Which wrench for M36 bolts?' });
    await a.as('POST', '/end', {});
    const b = await t.visitor({ ...DETAILS, name: 'Ravi Nair', email: 'ravi@steelco.example', company: 'Steelco' });
    await b.as('POST', '/message', { text: 'Need a tube expander for boilers' });
    await b.as('POST', '/handoff', {});
    await sam.as('POST', `/sessions/${b.id}/accept`, {});
    await sam.as('POST', `/sessions/${b.id}/close`, {});
    await t.knex('chat_sessions').where({ id: b.id }).update({ lead_ref: 'TR-C9', resolution: 'resolved', country: 'IN' });
    await t.knex('chat_sessions').where({ id: a.id }).update({ country: 'OM', resolution: 'unresolved' });
    const ids = async (qs) => (await boss.as('GET', `/history?${qs}`)).body.chats.map((c) => c.sessionId).sort();
    assert.deepEqual(await ids('lead=yes'), [b.id]);
    assert.deepEqual(await ids('lead=no'), [a.id]);
    assert.deepEqual(await ids('outcome=unresolved'), [a.id]);
    assert.deepEqual(await ids('outcome=resolved'), [b.id]);
    assert.deepEqual(await ids('country=om'), [a.id]);
    assert.deepEqual(await ids(`agent=${sam.id}`), [b.id]);
    assert.deepEqual(await ids('agent=none'), [a.id]);
    assert.deepEqual(await ids('q=boilers'), [b.id], 'searches what the visitor said');
    assert.deepEqual(await ids('lead=yes&country=om'), [], 'filters combine');
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(await ids(`from=${today}&to=${today}`), [a.id, b.id].sort());
    assert.deepEqual(await ids('to=2000-01-01'), []);
    assert.deepEqual(await ids("product=%25'; drop table chat_sessions; --"), [], 'odd input is harmless');
  } finally { await t.close(); }
});

test('the bot remembers the chat, never sees private notes, and its lookups are not sent to anyone', async () => {
  const seen = [];
  const t = await setup({ bot: async (args) => { seen.push(args); args.onToken('ok'); return { text: 'ok', lookups: `looked up ${seen.length}` }; } });
  try {
    const boss = await t.addAgent('Asha', { role: 'supervisor' });
    const v = await t.visitor({ ...DETAILS });
    await v.as('POST', '/message', { text: 'first question about M36' });
    await boss.as('POST', `/sessions/${v.id}/notes`, { text: 'PRIVATE: no discount' });
    await v.as('POST', '/message', { text: 'and the price?' });
    assert.ok(!JSON.stringify(seen[1].history).includes('PRIVATE'), 'a private note never reaches the model');
    assert.deepEqual(seen[1].lookups, ['looked up 1']);
    for (let i = 0; i < 16; i += 1) await v.as('POST', '/message', { text: `more ${i}` });
    const last = seen[seen.length - 1];
    assert.equal(last.history.length, 30);
    assert.ok(last.earlier.includes('first question about M36'), 'questions older than the window are still listed');
    assert.ok(last.lookups.length <= 6);
    assert.ok(!JSON.stringify((await v.messages()).messages).includes('looked up'));
    assert.ok(!JSON.stringify((await boss.as('GET', `/sessions/${v.id}`)).body.messages).includes('looked up'));
  } finally { await t.close(); }
});
