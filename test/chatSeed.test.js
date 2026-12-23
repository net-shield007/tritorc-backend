// The company facts in scripts/data/chat-knowledge-seed.js: every entry must be valid, the loader must be repeatable,
// and no contact detail may appear except the ones Tritorc publishes in its own catalogues.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const articlesMigration = require('../migrations/20261222150000_chat_kb_articles');
const { articleFields, syncArticles } = require('../utils/chatKnowledge');
const { createKnowledgeBase } = require('../utils/chatSearch');
const seed = require('../scripts/data/chat-knowledge-seed');

const PUBLISHED = ['response@tritorc.com', 'hr@tritorc.com', '+91 8433708957', '022 - 4126 6025', '+1 (832) 831-4342', '+971 65529407'];

test('every seed entry is valid, titles are unique, and each says where it comes from', () => {
  const keys = new Set();
  for (const e of seed) {
    const f = articleFields(e);
    assert.equal(f.error, undefined, `${e.title || e.question}: ${f.error}`);
    const key = `${e.kind}:${e.kind === 'faq' ? e.question : e.title}`;
    assert.ok(!keys.has(key), `duplicate ${key}`);
    keys.add(key);
    assert.ok(e.source, `${key} has no source`);
  }
});

test('enquiry@ is never given: response@ is the only enquiry address', () => {
  assert.doesNotMatch(seed.map((e) => e.body).join('\n'), /enquiry@/i);
});

test('no phone number or email address except the ones Tritorc publishes', () => {
  let text = seed.map((e) => e.body).join('\n');
  for (const p of PUBLISHED) text = text.split(p).join('');
  assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.-]+/);
  assert.doesNotMatch(text, /\+?\d[\d ()-]{8,}\d/);
});

test('loaded into the knowledge base, the real visitor questions find their answers', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  await articlesMigration.up(knex);
  try {
    await knex('chat_kb_articles').insert(seed.map((e) => articleFields(e).values));
    await syncArticles(knex);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const top = async (q) => (await kb.search(q, { limit: 1 }))[0];
    assert.match((await kb.matchFaq('How to apply for a job in Tritorc?')).answer, /hr@tritorc\.com/);
    assert.equal((await top('I want to work in your company')).url, '/careers/jobs');
    assert.match((await top('Do you have an agent in the Philippines?')).text, /Philippines/);
    assert.match((await top('Where is your factory?')).text, /Pune/);
    assert.match((await top('Where is your office located?')).text, /Thane/);
    assert.match((await top('Give me your contact number')).text, /8433708957/);
    assert.match((await top('Do you have an office in Texas in the USA?')).text, /Pasadena/);
    const g = await kb.guidance('en');
    assert.match(g, /job seekers/i);
    assert.match(g, /nut across flat/i);
    assert.match(g, /pipe flange facing/i);
    assert.ok(g.length <= 6000);
  } finally { await knex.destroy(); }
});
