// Tests for the knowledge the team writes for the assistant: the dashboard API, the copy into the search table,
// the bot's use of it, and that a CMS re-index leaves it alone.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcrypt');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const detailsMigration = require('../migrations/20261222140000_chat_visitor_details');
const handoffMigration = require('../migrations/20261222130000_chat_handoff');
const articlesMigration = require('../migrations/20261222150000_chat_kb_articles');
const adminRouter = require('../routes/chatAdmin');
const errorHandler = require('../middleware/errorHandler');
const { createMemoryBus } = require('../utils/chatBus');
const { createKnowledgeBase } = require('../utils/chatSearch');
const { createClaudeBot } = require('../utils/chatBot');
const { saveChunks } = require('../utils/chatIndexer');
const { fakeClient } = require('./fixtures/chatFakeClient');
const { createScriptedBot } = require('../utils/chatScriptedBot');
const { articleFields } = require('../utils/chatKnowledge');

const quiet = { error() {}, warn() {}, log() {} };
const PASSWORD = 'a-long-test-password';

async function setup() {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  await detailsMigration.up(knex);
  await handoffMigration.up(knex);
  await articlesMigration.up(knex);
  const hash = await bcrypt.hash(PASSWORD, 4);
  await knex('chat_agents').insert([
    { name: 'Sam', email: 'sam@tritorc.test', password: hash, role: 'supervisor', team: 'sales', presence: 'offline' },
    { name: 'Ann', email: 'ann@tritorc.test', password: hash, role: 'agent', team: 'sales', presence: 'offline' },
  ]);
  const kb = createKnowledgeBase({ db: knex, log: quiet });
  const app = express();
  app.use('/api/chat-admin', adminRouter({ db: knex, bus: createMemoryBus(), kb, log: quiet }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/chat-admin`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const login = async (email) => (await call('POST', '/auth/login', { email, password: PASSWORD })).body.token;
  return { knex, kb, call, sup: await login('sam@tritorc.test'), agent: await login('ann@tritorc.test'), close() { server.closeAllConnections(); server.close(); return knex.destroy(); } };
}

const faq = { kind: 'faq', question: 'How often should a torque wrench be calibrated?', body: 'Every twelve months, or after any drop or overload. Tritorc can recalibrate it.', category: 'Care' };
const article = { kind: 'article', title: 'Hose coupling leaks on hydraulic wrenches', body: 'Oil at the hose coupling usually means the quick coupling is not fully seated or the seal is worn. Close the coupling firmly, check the O-ring and replace it if it is cracked.', category: 'Troubleshooting', url: '/torque-wrenches' };

test('validation: each type needs its own fields, and the page must be a site path', () => {
  assert.match(articleFields({ kind: 'x' }).error, /Choose a type/);
  assert.match(articleFields({ kind: 'faq', question: 'Why?', body: 'Because it is so.' }).error, /Write the question/);
  assert.match(articleFields({ kind: 'faq', question: 'How are you today?', body: '' }).error, /answer/);
  assert.match(articleFields({ kind: 'article', title: '', body: 'x'.repeat(20) }).error, /title/);
  assert.match(articleFields({ kind: 'article', title: 'Title', body: 'short' }).error, /article/);
  assert.match(articleFields({ kind: 'article', title: 'Title', body: 'x'.repeat(20), url: 'https://evil.example' }).error, /path/);
  assert.match(articleFields({ kind: 'guidance', title: 'Tone', body: 'x'.repeat(3000) }).error, /too long/);
  assert.ok(articleFields({ kind: 'article', title: 'Title', body: 'x'.repeat(20), url: '/torque-wrenches' }).values);
});

test('only a supervisor can write; an agent can read and search', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('POST', '/kb/articles', faq)).status, 401);
    assert.equal((await s.call('POST', '/kb/articles', faq, s.agent)).status, 403);
    assert.equal((await s.call('POST', '/kb/articles', faq, s.sup)).status, 201);
    assert.equal((await s.call('GET', '/kb/articles', null, s.agent)).body.articles.length, 1);
    assert.equal((await s.call('GET', '/kb/search?q=calibrated', null, s.agent)).status, 200);
    assert.equal((await s.call('PUT', '/kb/articles/1', { ...faq, body: 'Changed answer here.' }, s.agent)).status, 403);
    assert.equal((await s.call('DELETE', '/kb/articles/1', null, s.agent)).status, 403);
  } finally { await s.close(); }
});

test('an article is searchable at once, with its page, and ranks above website copy', async () => {
  const s = await setup();
  try {
    await saveChunks(s.knex, ['en'], [{ locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'Hydraulic torque wrench', url: '/torque-wrenches/x', heading: 'Overview', body: 'A hydraulic torque wrench with a hose coupling and oil.', answer: null }]);
    assert.equal((await s.call('POST', '/kb/articles', article, s.sup)).status, 201);
    const { results } = (await s.call('GET', '/kb/search?q=oil+leak+at+the+hose+coupling', null, s.sup)).body;
    assert.equal(results[0].title, 'Hose coupling leaks on hydraulic wrenches');
    assert.equal(results[0].url, '/torque-wrenches');
  } finally { await s.close(); }
});

test('a question and answer is given as written when the question is nearly the same; inactive and deleted ones are gone', async () => {
  const s = await setup();
  try {
    const id = (await s.call('POST', '/kb/articles', faq, s.sup)).body.article.id;
    const hit = (await s.call('GET', '/kb/search?q=How+often+should+a+torque+wrench+be+calibrated', null, s.sup)).body.faq;
    assert.match(hit.answer, /Every twelve months/);
    assert.equal(hit.url, '');
    assert.equal((await s.call('PUT', `/kb/articles/${id}`, { ...faq, active: false }, s.sup)).status, 200);
    assert.equal((await s.call('GET', '/kb/search?q=How+often+should+a+torque+wrench+be+calibrated', null, s.sup)).body.faq, null);
    await s.call('PUT', `/kb/articles/${id}`, { ...faq, active: true }, s.sup);
    assert.ok((await s.call('GET', '/kb/search?q=How+often+should+a+torque+wrench+be+calibrated', null, s.sup)).body.faq);
    assert.equal((await s.call('DELETE', `/kb/articles/${id}`, null, s.sup)).status, 200);
    assert.equal((await s.call('GET', '/kb/search?q=How+often+should+a+torque+wrench+be+calibrated', null, s.sup)).body.faq, null);
    assert.equal((await s.call('DELETE', `/kb/articles/${id}`, null, s.sup)).status, 404);
  } finally { await s.close(); }
});

test('a CMS re-index leaves the team articles alone', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/kb/articles', article, s.sup);
    await saveChunks(s.knex, ['en'], [{ locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'A product', url: '/a', heading: 'Overview', body: 'Some text', answer: null }]);
    const rows = await s.knex('chat_kb_chunks').select('source_type');
    assert.deepEqual(rows.map((r) => r.source_type).sort(), ['article', 'product']);
    const ov = (await s.call('GET', '/kb/overview', null, s.agent)).body;
    assert.equal(ov.website, 1);
    assert.equal(ov.team.article, 1);
  } finally { await s.close(); }
});

test('guidance reaches the assistant\'s instructions and is not searched', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/kb/articles', { kind: 'guidance', title: 'Tone', body: 'Always address the visitor politely and never promise delivery dates.' }, s.sup);
    await s.call('POST', '/kb/articles', { kind: 'guidance', title: 'Switched off', body: 'This one is not in use any more.', active: false }, s.sup);
    assert.equal((await s.knex('chat_kb_chunks').where({ source_type: 'article' })).length, 0);
    const client = fakeClient([{ text: 'Hello.' }]);
    const bot = createClaudeBot({ client, kb: s.kb, db: s.knex, log: quiet });
    await bot({ session: { id: 1, locale: 'en' }, text: 'Tell me something nice about your service please' });
    const system = client.calls[0].system.map((b) => b.text).join('\n');
    assert.match(system, /Guidance from the Tritorc team/);
    assert.match(system, /never promise delivery dates/);
    assert.doesNotMatch(system, /not in use any more/);
  } finally { await s.close(); }
});

test('the bot answers a matching team question as written, and quotes a team article with its page', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/kb/articles', faq, s.sup);
    await s.call('POST', '/kb/articles', article, s.sup);
    const client = fakeClient([{ text: 'unused' }]);
    const bot = createClaudeBot({ client, kb: s.kb, db: s.knex, log: quiet });
    const direct = await bot({ session: { id: 1, locale: 'en' }, text: 'How often should a torque wrench be calibrated?' });
    assert.match(direct.text, /Every twelve months/);
    assert.doesNotMatch(direct.text, /More on/); // that answer has no page
    assert.equal(client.calls.length, 0);
    const scripted = createScriptedBot({ kb: s.kb });
    const out = await scripted({ session: { id: 1, locale: 'en' }, text: 'oil is leaking from the hose coupling' });
    assert.match(out.text, /quick coupling is not fully seated/);
    assert.match(out.text, /\[Hose coupling leaks on hydraulic wrenches\]\(\/torque-wrenches\)/);
    assert.equal(out.askResolved, true);
  } finally { await s.close(); }
});

test('unanswered questions: grouped, answered by writing an article, or dismissed', async () => {
  const s = await setup();
  try {
    for (const q of ['Do you rent hydraulic pumps?', 'do you rent hydraulic pumps?', 'Can you ship to Peru?']) await s.knex('chat_unanswered').insert({ question: q, reason: 'no_results', locale: 'en' });
    const list = (await s.call('GET', '/kb/unanswered', null, s.agent)).body.questions;
    assert.equal(list.length, 2);
    const rent = list.find((q) => /rent/i.test(q.question));
    assert.equal(rent.count, 2);
    const made = await s.call('POST', '/kb/articles', { kind: 'faq', question: 'Do you rent hydraulic pumps?', body: 'Yes, we rent pumps; the team confirms availability and rates.', fromUnanswered: rent.id }, s.sup);
    assert.equal(made.status, 201);
    const left = (await s.call('GET', '/kb/unanswered', null, s.sup)).body.questions;
    assert.deepEqual(left.map((q) => q.question), ['Can you ship to Peru?']);
    assert.equal((await s.call('POST', `/kb/unanswered/${left[0].id}/dismiss`, {}, s.agent)).status, 403);
    assert.equal((await s.call('POST', `/kb/unanswered/${left[0].id}/dismiss`, {}, s.sup)).status, 200);
    assert.equal((await s.call('GET', '/kb/unanswered', null, s.sup)).body.questions.length, 0);
    assert.equal((await s.call('GET', '/kb/unanswered?status=answered', null, s.sup)).body.questions.length, 1);
  } finally { await s.close(); }
});
