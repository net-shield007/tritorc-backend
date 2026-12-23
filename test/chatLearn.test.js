// The learning loop: bad answers and agent answers are collected, drafts are written only from the knowledge base,
// and nothing reaches the assistant until a person publishes it.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const chatMigration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const articlesMigration = require('../migrations/20261222150000_chat_kb_articles');
const learningMigration = require('../migrations/20261223110000_chat_learning');
const { reindex } = require('../utils/chatIndexer');
const { createKnowledgeBase } = require('../utils/chatSearch');
const learn = require('../utils/chatLearn');
const chat = require('../utils/chat');
const { fakeCms } = require('./fixtures/chatCms');

const quiet = { error() {}, warn() {}, log() {} };

async function setup() {
  const knex = newDb().adapters.createKnex();
  await chatMigration.up(knex); await kbMigration.up(knex); await articlesMigration.up(knex); await learningMigration.up(knex);
  await reindex({ db: knex, locales: ['en'], get: fakeCms(), log: quiet });
  const [session] = await knex('chat_sessions').insert({ locale: 'en', page_url: '/' }).returning('*');
  return { knex, session, kb: createKnowledgeBase({ db: knex, refreshMs: 0 }) };
}
const say = (s, sender, body, meta = {}) => chat.addMessage(s.knex, s.session.id, { sender, body, meta, agentId: sender === 'agent' ? null : null });

test('a not-helpful answer is queued with the question it answered and what the assistant said, once', async () => {
  const s = await setup();
  await say(s, 'visitor', 'what product tritorc has for oil and gas');
  const bot = await say(s, 'bot', 'We offer lube oil flushing for oil and gas plants.');
  const row = await learn.recordNotHelpful(s.knex, s.session, bot);
  assert.equal(row.question, 'what product tritorc has for oil and gas');
  assert.equal(row.reason, 'thumbs_down');
  assert.equal(row.bot_answer, 'We offer lube oil flushing for oil and gas plants.');
  assert.equal(row.status, 'open');
  assert.equal(await learn.recordNotHelpful(s.knex, s.session, bot), null, 'the same answer is not queued twice');
  await s.knex.destroy();
});

test('"No, not yet" queues the last real answer, not the resolved question or a greeting', async () => {
  const s = await setup();
  await say(s, 'visitor', 'do you have a mount for hot tapping');
  await say(s, 'bot', 'Hot tapping is done by our engineers on site; the fitting is welded to the line and tested before cutting.');
  await say(s, 'bot', 'Has that resolved your question?', { choices: { kind: 'resolved', options: [] } });
  const row = await learn.recordUnresolved(s.knex, s.session);
  assert.equal(row.reason, 'unresolved');
  assert.equal(row.question, 'do you have a mount for hot tapping');
  assert.match(row.bot_answer, /Hot tapping is done by our engineers/);
  await s.knex.destroy();
});

test('an agent reply to a visitor question becomes a suggestion; short and internal notes do not', async () => {
  const s = await setup();
  await say(s, 'visitor', 'Can you supply a hot tapping machine for 12 inch lines?');
  await say(s, 'agent', 'ok');
  await say(s, 'agent', 'We can supply a hot tapping machine for lines up to 12 inch, and our engineers can also do the job on site.');
  await say(s, 'visitor', 'what about price');
  await say(s, 'agent', 'Internal: check with Ravi before quoting this customer a price.', { internal: true });
  assert.equal(await learn.mineAgentAnswers(s.knex), 1);
  const [row] = await s.knex('chat_unanswered').where({ reason: 'agent_answer' });
  assert.equal(row.question, 'Can you supply a hot tapping machine for 12 inch lines?');
  assert.match(row.suggested_answer, /up to 12 inch/);
  assert.equal(row.suggestion_source, 'agent');
  assert.equal(await learn.mineAgentAnswers(s.knex), 0, 'running it again adds nothing');
  await s.knex.destroy();
});

test('a draft is written only from search results, and a question the knowledge base cannot answer is left for a person', async () => {
  const s = await setup();
  await learn.record(s.knex, { sessionId: s.session.id, question: 'Does the TSL wrench need a reaction arm?', reason: 'thumbs_down', botAnswer: 'I do not know.' });
  await learn.record(s.knex, { sessionId: s.session.id, question: 'zzzz qqqq xxxx', reason: 'no_results' });
  const calls = [];
  const client = { messages: { async create(p) { calls.push(p); return { content: [{ type: 'text', text: p.messages[0].content.includes('reaction') ? 'Yes. A torque wrench needs a reaction arm.' : 'NEEDS_HUMAN' }] }; } } };
  const out = await learn.draftAnswers({ db: s.knex, client, kb: s.kb, log: quiet });
  assert.equal(out.drafted, 1);
  assert.equal(out.needHuman, 1);
  assert.equal(calls.length, 1, 'no model call for a question with no search results');
  assert.match(calls[0].system, /Use ONLY the search results/);
  assert.match(calls[0].messages[0].content, /found it unhelpful/);
  const rows = await s.knex('chat_unanswered').orderBy('id');
  assert.equal(rows[0].suggestion_source, 'draft');
  assert.equal(rows[0].status, 'open', 'a draft is never published by itself');
  assert.equal(rows[1].suggested_answer, null);
  assert.equal((await s.knex('chat_kb_articles').count('* as n').first()).n, 0);
  await s.knex.destroy();
});

test('the prompt tells the assistant to write its own answers, lead with the direct answer and use exact catalogue figures', () => {
  const p = require('../utils/chatBot').SYSTEM_PROMPT;
  assert.match(p, /Never paste, quote or lightly trim search result text/);
  assert.match(p, /Lead with the direct answer/);
  assert.match(p, /what do you have for oil and gas/);
  assert.match(p, /never pick a nearby size/);
});
