// Tests for handing a chat to a person: availability and opening hours, the queue, accepting, replying, notes,
// transfers, closing, call-back requests when nobody is there, and the agents' login and permissions.
// Visitor and agent routers run side by side on one in-memory database and one in-memory bus.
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
    t.string('product_name'); t.string('product_slug'); t.string('full_name'); t.string('email'); t.string('phone');
    t.string('company'); t.string('subject'); t.text('message'); t.string('preferred_contact_method');
    t.boolean('subscribe_newsletter'); t.string('status'); t.timestamps(true, true);
  });
  await sourceMigration.up(knex);

  const bus = createMemoryBus();
  const mail = [];
  const sendMail = async (m) => { mail.push(m); };
  const handoff = createHandoff({ db: knex, bus, sendMail, alertTo: 'alerts@example.com', log: quiet, waitMs });
  const app = express();
  app.use('/api/chat', chatRouter({
    db: knex, bus, bot: bot || (async ({ onToken }) => { onToken('Bot answer.'); return { text: 'Bot answer.' }; }), log: quiet,
    startLimiter: open(), sessionLimiter: open(), ipLimiter: open(), sendMail, handoff,
  }));
  app.use('/api/chat-admin', adminRouter({ db: knex, bus, handoff, log: quiet, loginLimiter: loginLimiter || open(), heartbeatMs: 40 }));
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
  return { knex, call, mail, addAgent, visitor, stream, handoff, close() { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

// ---- opening hours -----------------------------------------------------------------------------------------------
test('opening hours are read in the chosen time zone; a day left out is closed; no hours means always open', () => {
  const hours = { tz: 'Asia/Dubai', days: { mon: ['09:00', '18:00'], tue: ['09:00', '18:00'] } };
  assert.equal(isOpen(hours, new Date('2026-12-21T06:00:00Z')), true); // Monday 10:00 in Dubai
  assert.equal(isOpen(hours, new Date('2026-12-21T15:00:00Z')), false); // Monday 19:00
  assert.equal(isOpen(hours, new Date('2026-12-21T04:00:00Z')), false); // Monday 08:00
  assert.equal(isOpen(hours, new Date('2026-12-20T08:00:00Z')), false); // Sunday
  assert.equal(isOpen(null, new Date()), true);
  assert.equal(isOpen({ tz: 'Nowhere/Land', days: {} }, new Date()), true); // unreadable zone: do not lock visitors out
});

test('typed opening hours are checked', () => {
  assert.equal(checkHours({ tz: 'Asia/Dubai', days: { mon: ['09:00', '18:00'], sun: null } }).ok, true);
  assert.equal(checkHours(null).value, null);
  assert.equal(checkHours({ tz: 'Mars/Base', days: {} }).ok, false);
  assert.equal(checkHours({ tz: 'UTC', days: { funday: ['09:00', '10:00'] } }).ok, false);
  assert.equal(checkHours({ tz: 'UTC', days: { mon: ['18:00', '09:00'] } }).ok, false);
  assert.equal(checkHours({ tz: 'UTC', days: { mon: ['9:00', '18:00'] } }).ok, false);
  assert.equal(checkHours('always').ok, false);
});

// ---- login and permissions -----------------------------------------------------------------------------------------
test('agent login: the right password gives a token, a wrong one or a turned-off login does not, and it is rate limited', async () => {
  const s = await setup({ loginLimiter: createRateLimiter({ limit: 4, windowMs: 60000 }) });
  const a = await s.addAgent('Ravi');
  const bad = await s.call('POST', '/api/chat-admin/auth/login', { email: 'ravi@tritorc.test', password: 'wrong-password' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.token, undefined);
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'nobody@tritorc.test', password: PASSWORD })).status, 400);
  await s.knex('chat_agents').where({ id: a.id }).update({ active: false });
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'ravi@tritorc.test', password: PASSWORD })).status, 400);
  assert.equal((await a.as('GET', '/me')).status, 401, 'a token stops working when the login is turned off');
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'ravi@tritorc.test', password: PASSWORD })).status, 429);
  await s.close();
});

test('tokens do not cross over: a visitor cannot use the agent side and an agent token is not a visitor', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const v = await s.visitor();
  assert.equal((await s.call('GET', '/api/chat-admin/queue', undefined, v.token)).status, 401);
  assert.equal((await s.call('GET', '/api/chat-admin/queue')).status, 401);
  assert.equal((await s.call('GET', '/api/chat/messages', undefined, a.token)).status, 401);
  assert.equal((await a.as('GET', '/queue')).status, 200);
  await s.close();
});

// ---- the queue ---------------------------------------------------------------------------------------------------
test('a visitor asks for a person: the chat waits in the queue with a summary, and the team is alerted', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const v = await s.visitor({ product: 'hydraulic-torque-wrench' });
  await v.as('POST', '/message', { text: 'I need to talk about a large order' });
  const r = await v.as('POST', '/handoff', {});
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { queued: true, position: 1 });

  const q = (await a.as('GET', '/queue')).body;
  assert.equal(q.waiting.length, 1);
  assert.equal(q.waiting[0].sessionId, v.id);
  assert.match(q.waiting[0].summary, /Product: hydraulic-torque-wrench/);
  assert.match(q.waiting[0].summary, /Said: I need to talk about a large order/);
  assert.equal(q.available.available, true);
  const m = await v.messages();
  assert.equal(m.mode, 'waiting');
  assert.match(m.messages.at(-1).body, /Connecting you to our team/);
  assert.equal(s.mail.length, 1);
  assert.equal(s.mail[0].to, 'alerts@example.com');
  assert.doesNotMatch(s.mail[0].text, /large order/, 'the alert says nothing the visitor wrote');

  assert.equal((await v.as('POST', '/handoff', {})).body.already, true, 'asking twice does not queue twice');
  assert.equal((await s.knex('chat_handoffs')).length, 1);
  await s.close();
});

test('the first agent to accept gets the chat; the second is told it is gone', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const b = await s.addAgent('Meera');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  const [first, second] = await Promise.all([a.as('POST', `/sessions/${v.id}/accept`), b.as('POST', `/sessions/${v.id}/accept`)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  const session = await s.knex('chat_sessions').where({ id: v.id }).first();
  assert.equal(session.mode, 'human');
  assert.ok([a.id, b.id].includes(session.assigned_agent_id));
  assert.match((await v.messages()).messages.at(-1).body, /has joined the chat/);
  await s.close();
});

test('an agent may hold only as many chats as the limit says', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi', { max_chats: 1 });
  const v1 = await s.visitor(); const v2 = await s.visitor();
  await v1.as('POST', '/handoff', {}); await v2.as('POST', '/handoff', {});
  assert.equal((await a.as('POST', `/sessions/${v1.id}/accept`)).status, 200);
  const full = await a.as('POST', `/sessions/${v2.id}/accept`);
  assert.equal(full.status, 409);
  assert.equal(full.body.code, 'full');
  await s.close();
});

// ---- talking ----------------------------------------------------------------------------------------------------
test('with a person in the chat the bot stays silent, agent words reach the visitor, notes never do', async () => {
  let botCalls = 0;
  const s = await setup({ bot: async ({ onToken }) => { botCalls += 1; onToken('Bot.'); return { text: 'Bot.' }; } });
  const a = await s.addAgent('Ravi');
  const v = await s.visitor({ name: 'Asha Rao' });
  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);

  await v.as('POST', '/message', { text: 'Hello, I need a quote' });
  assert.equal(botCalls, 0);
  assert.equal((await a.as('POST', `/sessions/${v.id}/messages`, { text: 'Hi Asha, how can I help?' })).status, 201);
  assert.equal((await a.as('POST', `/sessions/${v.id}/notes`, { text: 'Looks like a repeat customer' })).status, 201);

  const seenByVisitor = (await v.messages()).messages;
  assert.ok(seenByVisitor.some((m) => m.sender === 'agent' && m.body === 'Hi Asha, how can I help?' && m.agent === 'Ravi'));
  assert.ok(!JSON.stringify(seenByVisitor).includes('repeat customer'));
  const seenByAgent = (await a.as('GET', `/sessions/${v.id}`)).body;
  assert.ok(seenByAgent.messages.some((m) => m.body === 'Looks like a repeat customer' && m.meta.internal));
  assert.equal(seenByAgent.session.name, 'Asha Rao');
  const h = await s.knex('chat_handoffs').first();
  assert.ok(h.first_reply_at, 'the first reply time is recorded');
  await s.close();
});

test('only the agent who has the chat (or a supervisor) may write in it', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const b = await s.addAgent('Meera');
  const boss = await s.addAgent('Boss', { role: 'supervisor' });
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  assert.equal((await a.as('POST', `/sessions/${v.id}/messages`, { text: 'too early' })).status, 403, 'not accepted yet');
  await a.as('POST', `/sessions/${v.id}/accept`);
  assert.equal((await b.as('POST', `/sessions/${v.id}/messages`, { text: 'not mine' })).status, 403);
  assert.equal((await b.as('POST', `/sessions/${v.id}/close`, {})).status, 403);
  assert.equal((await boss.as('POST', `/sessions/${v.id}/messages`, { text: 'supervisor stepping in' })).status, 201);
  assert.equal((await a.as('POST', `/sessions/${v.id}/messages`, { text: '   ' })).status, 400);
  await s.close();
});

test('quick replies: "/shortcut" becomes the text, with the visitor\'s first name filled in', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi Kumar');
  const boss = await s.addAgent('Boss', { role: 'supervisor' });
  assert.equal((await a.as('POST', '/canned', { shortcut: 'hi', title: 'Greeting', body: 'x' })).status, 403);
  assert.equal((await boss.as('POST', '/canned', { shortcut: '/hi', title: 'Greeting', body: 'Hello {name}, this is {agent} from Tritorc.' })).status, 201);
  assert.equal((await boss.as('POST', '/canned', { shortcut: 'hi', title: 'Again', body: 'x' })).status, 400, 'shortcuts are unique');
  assert.equal((await boss.as('POST', '/canned', { shortcut: 'bad shortcut', title: 'x', body: 'x' })).status, 400);
  const v = await s.visitor({ name: 'Asha Rao' });
  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);
  const sent = await a.as('POST', `/sessions/${v.id}/messages`, { text: '/hi' });
  assert.equal(sent.body.body, 'Hello Asha, this is Ravi from Tritorc.');
  assert.equal((await a.as('POST', `/sessions/${v.id}/messages`, { text: '/nope' })).status, 400);
  assert.equal((await a.as('GET', '/canned')).body.replies.length, 1);
  await s.close();
});

test('a chat can be passed to a colleague, or back to the queue', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const b = await s.addAgent('Meera');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);
  assert.equal((await a.as('POST', `/sessions/${v.id}/transfer`, { agentId: a.id })).status, 409);
  assert.equal((await a.as('POST', `/sessions/${v.id}/transfer`, { agentId: 9999 })).status, 409);
  assert.equal((await a.as('POST', `/sessions/${v.id}/transfer`, { agentId: b.id })).status, 200);
  assert.equal((await s.knex('chat_sessions').where({ id: v.id }).first()).assigned_agent_id, b.id);
  assert.equal((await a.as('POST', `/sessions/${v.id}/messages`, { text: 'still mine?' })).status, 403);
  assert.match((await v.messages()).messages.at(-1).body, /Meera has taken over/);

  assert.equal((await b.as('POST', `/sessions/${v.id}/transfer`, {})).status, 200);
  const q = (await a.as('GET', '/queue')).body;
  assert.equal(q.waiting.length, 1);
  assert.equal((await v.messages()).mode, 'waiting');
  assert.equal((await a.as('POST', `/sessions/${v.id}/accept`)).status, 200);
  await s.close();
});

test('closing ends the chat, or hands it back to the bot, and the audit log records what agents did', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);
  await a.as('POST', `/sessions/${v.id}/close`, { returnToBot: true });
  let m = await v.messages();
  assert.equal(m.mode, 'bot');
  assert.match(m.messages.at(-1).body, /back with the Tritorc assistant/);
  assert.equal((await s.knex('chat_handoffs').first()).status, 'done');

  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);
  await a.as('POST', `/sessions/${v.id}/close`, {});
  m = await v.messages();
  assert.equal(m.mode, 'closed');
  assert.equal((await v.as('POST', '/message', { text: 'hello?' })).status, 409);
  const actions = (await s.knex('chat_audit').orderBy('id')).map((r) => r.action);
  assert.deepEqual(actions, ['accept', 'close', 'accept', 'close']);
  await s.close();
});

test('a visitor who ends the chat leaves nothing stuck in the queue', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  await v.as('POST', '/end', {});
  assert.equal((await a.as('GET', '/queue')).body.waiting.length, 0);
  assert.equal((await s.knex('chat_handoffs').first()).status, 'done');
  await s.close();
});

test('a visitor can stop waiting and go back to the bot', async () => {
  const s = await setup();
  await s.addAgent('Ravi');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  assert.deepEqual((await v.as('POST', '/handoff/cancel', {})).body, { cancelled: true });
  const m = await v.messages();
  assert.equal(m.mode, 'bot');
  assert.match(m.messages.at(-1).body, /back with the Tritorc assistant/);
  assert.deepEqual((await v.as('POST', '/handoff/cancel', {})).body, { cancelled: false });
  await s.close();
});

// ---- nobody there: call-back ---------------------------------------------------------------------------------------
test('with nobody online the visitor gets a call-back form instead of a queue, and the request reaches the agents', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  await a.as('POST', '/presence', { presence: 'away' }); // logging in sets "online", so step away afterwards
  const v = await s.visitor();
  const r = await v.as('POST', '/handoff', {});
  assert.deepEqual(r.body, { queued: false, callback: true });
  assert.equal((await v.messages()).mode, 'bot');
  assert.match((await v.messages()).messages.at(-1).body, /nobody from our team is available[\s\S]*What would you like to talk to our team about/i);

  for (const text of ['I need help choosing a wrench', 'Asha Rao', 'asha@example.com', 'email', 'weekdays 10-12 Dubai time', 'skip']) await v.as('POST', '/message', { text });
  await v.as('POST', '/message', { text: 'confirm' });
  const [enquiry] = await s.knex('contact_submissions');
  assert.equal(enquiry.subject, 'Call-back request from the website chat');
  assert.equal(enquiry.source, 'chatbot');
  assert.match(enquiry.message, /Best time to reach me: weekdays 10-12 Dubai time/);

  const q = (await a.as('GET', '/queue')).body;
  assert.equal(q.callbacks.length, 1);
  assert.equal(q.callbacks[0].callback.email, 'asha@example.com');
  assert.match(q.callbacks[0].callback.ref, /^TR-C/);
  assert.equal((await a.as('POST', `/callbacks/${q.callbacks[0].handoffId}/done`)).status, 200);
  assert.equal((await a.as('GET', '/queue')).body.callbacks.length, 0);
  assert.equal((await a.as('POST', `/callbacks/${q.callbacks[0].handoffId}/done`)).status, 404);
  await s.close();
});

test('an agent whose portal has not been seen for two minutes is not counted as online', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  await s.knex('chat_agents').where({ id: a.id }).update({ last_seen_at: new Date(Date.now() - 5 * 60 * 1000) });
  assert.equal((await s.handoff.availability('sales')).available, false);
  await s.knex('chat_agents').where({ id: a.id }).update({ last_seen_at: new Date() });
  assert.equal((await s.handoff.availability('sales')).available, true);
  assert.equal((await s.handoff.availability('support')).available, false, 'another team has nobody');
  await s.close();
});

test('outside the opening hours the chat goes to call-back even with agents online; supervisors set the hours', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const boss = await s.addAgent('Boss', { role: 'supervisor' });
  assert.equal((await a.as('PUT', '/hours', { hours: null })).status, 403);
  assert.equal((await boss.as('PUT', '/hours', { hours: { tz: 'Mars/Base', days: {} } })).status, 400);
  assert.equal((await a.as('GET', '/hours')).body.hours, null);
  // closed on every day
  assert.equal((await boss.as('PUT', '/hours', { hours: { tz: 'UTC', days: {} } })).status, 200);
  assert.deepEqual((await a.as('GET', '/hours')).body.hours, { tz: 'UTC', days: {} });
  const v = await s.visitor();
  assert.equal((await v.as('POST', '/handoff', {})).body.queued, false);
  assert.equal((await boss.as('PUT', '/hours', { hours: null })).status, 200);
  const v2 = await s.visitor();
  assert.equal((await v2.as('POST', '/handoff', {})).body.queued, true);
  await s.close();
});

test('a visitor who waits too long is offered a call-back request', async () => {
  const s = await setup({ waitMs: 30 });
  await s.addAgent('Ravi');
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  await sleep(60);
  const r = await v.as('POST', '/message', { text: 'Is anyone there?' });
  assert.equal(r.body.expired, true);
  const m = await v.messages();
  assert.equal(m.mode, 'bot');
  assert.match(m.messages.at(-1).body, /What would you like to talk to our team about/);
  assert.equal((await s.knex('chat_handoffs').first()).status, 'callback');
  await s.close();
});

// ---- the bot asks for a person --------------------------------------------------------------------------------------
test('the bot can hand over: an open enquiry form is dropped and the chat joins the queue', async () => {
  const bot = async ({ text, onToken }) => {
    const reply = text.includes('manager') ? 'Connecting you now.' : 'Happy to help.';
    onToken(reply);
    return { text: reply, startForm: text.includes('quote') ? 'contact' : undefined, requestHuman: text.includes('manager') ? 'asked' : undefined };
  };
  const s = await setup({ bot });
  const a = await s.addAgent('Ravi');
  const v = await s.visitor();
  await v.as('POST', '/message', { text: 'I want a quote' });
  assert.equal((await s.knex('chat_form_drafts').first()).status, 'collecting');
  await v.as('POST', '/message', { text: 'Two wrenches' });
  await v.as('POST', '/message', { text: 'Can I speak to a manager?' }); // not an answer: goes to the bot, which hands over
  const drafts = await s.knex('chat_form_drafts');
  assert.equal(drafts[0].status, 'abandoned');
  assert.equal((await a.as('GET', '/queue')).body.waiting.length, 1);
  assert.equal((await v.messages()).mode, 'waiting');
  await s.close();
});

test('the bot\'s request_human tool is defined strictly and sets requestHuman', async () => {
  const { TOOLS } = require('../utils/chatBot');
  const tool = TOOLS.find((t) => t.name === 'request_human');
  assert.ok(tool && tool.strict === true);
  assert.deepEqual(tool.input_schema.properties.reason.enum, ['asked', 'complaint', 'other']);
  assert.match(require('../utils/chatBot').SYSTEM_PROMPT, /request_human/);
});

// ---- the team ---------------------------------------------------------------------------------------------------
test('supervisors manage logins: add, turn off, change role; nobody can lock themselves out', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const boss = await s.addAgent('Boss', { role: 'supervisor' });
  assert.equal((await a.as('POST', '/agents', { name: 'New', email: 'new@tritorc.test', password: 'long-enough-password' })).status, 403);
  assert.equal((await boss.as('POST', '/agents', { name: 'N', email: 'bad', password: 'short' })).status, 400);
  const made = await boss.as('POST', '/agents', { name: 'Meera Shah', email: 'Meera@Tritorc.test', password: 'long-enough-password' });
  assert.equal(made.status, 201);
  assert.equal(made.body.agent.email, 'meera@tritorc.test');
  assert.equal(made.body.agent.password, undefined, 'a password hash is never returned');
  assert.equal((await boss.as('POST', '/agents', { name: 'Again', email: 'meera@tritorc.test', password: 'long-enough-password' })).status, 400);
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'meera@tritorc.test', password: 'long-enough-password' })).status, 200);

  assert.equal((await boss.as('PATCH', `/agents/${boss.id}`, { active: false })).status, 400);
  assert.equal((await boss.as('PATCH', `/agents/${boss.id}`, { role: 'agent' })).status, 400);
  assert.equal((await boss.as('PATCH', `/agents/${made.body.agent.id}`, { active: false })).status, 200);
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'meera@tritorc.test', password: 'long-enough-password' })).status, 400);
  assert.equal((await a.as('GET', '/agents')).body.agents.every((x) => x.active), true, 'agents see colleagues to transfer to, not turned-off logins');
  assert.equal((await boss.as('GET', '/agents')).body.agents.some((x) => !x.active), true, 'supervisors also see turned-off logins');
  assert.equal((await boss.as('PATCH', `/agents/${a.id}`, { maxChats: 0 })).status, 400);
  assert.equal((await boss.as('PATCH', `/agents/${a.id}`, { maxChats: 5, role: 'supervisor' })).body.agent.maxChats, 5);
  const audit = JSON.stringify(await s.knex('chat_audit'));
  assert.ok(!audit.includes('long-enough-password'));
  await s.close();
});

test('an agent can change their own password and must know the old one', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  assert.equal((await a.as('POST', '/auth/password', { currentPassword: 'wrong', newPassword: 'another-long-password' })).status, 400);
  assert.equal((await a.as('POST', '/auth/password', { currentPassword: PASSWORD, newPassword: 'short' })).status, 400);
  assert.equal((await a.as('POST', '/auth/password', { currentPassword: PASSWORD, newPassword: 'another-long-password' })).status, 200);
  assert.equal((await s.call('POST', '/api/chat-admin/auth/login', { email: 'ravi@tritorc.test', password: 'another-long-password' })).status, 200);
  await s.close();
});

test('presence can be changed, and going away takes the agent out of the available count', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  assert.equal((await a.as('POST', '/presence', { presence: 'busy' })).status, 400);
  assert.equal((await a.as('POST', '/presence', { presence: 'away' })).status, 200);
  assert.equal((await s.handoff.availability('sales')).available, false);
  await a.as('POST', '/presence', { presence: 'online' });
  assert.equal((await s.handoff.availability('sales')).available, true);
  await s.close();
});

// ---- live hints --------------------------------------------------------------------------------------------------
test('the agent stream tells the portal when a chat joins the queue or a visitor writes, and keeps the agent "seen"', async () => {
  const s = await setup();
  const a = await s.addAgent('Ravi');
  const live = await s.stream(a.token);
  assert.equal(live.status, 200);
  const v = await s.visitor();
  await v.as('POST', '/handoff', {});
  await a.as('POST', `/sessions/${v.id}/accept`);
  await v.as('POST', '/message', { text: 'Hello there' });
  await sleep(120);
  assert.match(live.state.text, /event: ready/);
  assert.match(live.state.text, new RegExp(`event: queue\\ndata: \\{"sessionId":${v.id}\\}`));
  assert.match(live.state.text, new RegExp(`event: message\\ndata: \\{"sessionId":${v.id},"id":\\d+\\}`));
  assert.doesNotMatch(live.state.text, /Hello there/, 'the stream carries hints only, never message text');
  assert.match(live.state.text, /: ping/);
  live.close();
  assert.equal((await s.call('GET', '/api/chat-admin/stream')).status, 401);
  await s.close();
});
