// Tests for signing in to the chat inbox with the leads dashboard login (POST /api/chat-admin/auth/sso).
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
  const dashboardUser = async (role, extra = {}) => {
    const email = `${role}-${Math.random().toString(36).slice(2, 8)}@tritorc.test`;
    const [row] = await knex('users').insert({ email, password: hash, name: `Dash ${role}`, role, ...extra }).returning('*');
    const token = require('jsonwebtoken').sign({ id: row.id, email: row.email, role: row.role }, process.env.JWT_SECRET, { expiresIn: '1h' });
    return { row, token };
  };
  return { knex, call, mail, addAgent, dashboardUser, visitor, stream, handoff, close() { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

test('a dashboard admin signs in to the inbox with the dashboard token and becomes a supervisor', async () => {
  const t = await setup();
  try {
    const { row, token } = await t.dashboardUser('admin');
    const r = await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.agent.role, 'supervisor');
    assert.equal(r.body.agent.email, row.email);
    assert.equal(r.body.agent.name, 'Dash admin');
    const me = await t.call('GET', '/api/chat-admin/me', undefined, r.body.token);
    assert.equal(me.status, 200);
    assert.equal(me.body.agent.email, row.email);
    // signing in again reuses the same agent
    const again = await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    assert.equal(again.body.agent.id, r.body.agent.id);
    assert.equal((await t.knex('chat_agents').where({ email: row.email })).length, 1);
  } finally { await t.close(); }
});

test('superadmin is a supervisor and an editor is an agent; viewers and plain users are turned away', async () => {
  const t = await setup();
  try {
    const sup = await t.call('POST', '/api/chat-admin/auth/sso', undefined, (await t.dashboardUser('superadmin')).token);
    assert.equal(sup.body.agent.role, 'supervisor');
    const ed = await t.call('POST', '/api/chat-admin/auth/sso', undefined, (await t.dashboardUser('editor')).token);
    assert.equal(ed.body.agent.role, 'agent');
    for (const role of ['viewer', 'user']) {
      const r = await t.call('POST', '/api/chat-admin/auth/sso', undefined, (await t.dashboardUser(role)).token);
      assert.equal(r.status, 403, role);
      assert.equal(r.body.token, undefined);
    }
  } finally { await t.close(); }
});

test('the dashboard is the authority for role and name; a person switched off in chat stays switched off', async () => {
  const t = await setup();
  try {
    const { row, token } = await t.dashboardUser('editor');
    const first = await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    assert.equal(first.body.agent.role, 'agent');
    await t.knex('users').where({ id: row.id }).update({ role: 'admin', name: 'Renamed Person' });
    const promoted = await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    assert.equal(promoted.body.agent.role, 'supervisor');
    assert.equal(promoted.body.agent.name, 'Renamed Person');
    await t.knex('chat_agents').where({ email: row.email }).update({ active: false });
    const off = await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    assert.equal(off.status, 403);
    assert.equal(off.body.token, undefined);
  } finally { await t.close(); }
});

test('only a real dashboard token works: none, garbage, a chat token, a deleted user', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso')).status, 401);
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso', undefined, 'not-a-token')).status, 401);
    const agent = await t.addAgent('Pat');
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso', undefined, agent.token)).status, 401); // an agent token is not a dashboard token
    const visitor = await t.visitor();
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso', undefined, visitor.token)).status, 401);
    const forged = require('jsonwebtoken').sign({ id: 1, email: 'x@tritorc.test', role: 'admin' }, 'some-other-secret', { expiresIn: '1h' });
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso', undefined, forged)).status, 401);
    const { row, token } = await t.dashboardUser('admin');
    await t.knex('users').where({ id: row.id }).del();
    assert.equal((await t.call('POST', '/api/chat-admin/auth/sso', undefined, token)).status, 401);
  } finally { await t.close(); }
});

test('the random password of a dashboard-made agent cannot be used to sign in with a password', async () => {
  const t = await setup();
  try {
    const { row, token } = await t.dashboardUser('admin');
    await t.call('POST', '/api/chat-admin/auth/sso', undefined, token);
    const r = await t.call('POST', '/api/chat-admin/auth/login', { email: row.email, password: PASSWORD });
    assert.equal(r.status, 400);
  } finally { await t.close(); }
});
