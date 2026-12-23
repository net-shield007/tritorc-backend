// The per-service entries and the "What to ask for" entries for every product category and service.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const articlesMigration = require('../migrations/20261222150000_chat_kb_articles');
const { articleFields, syncArticles } = require('../utils/chatKnowledge');
const { createKnowledgeBase } = require('../utils/chatSearch');
const { build, SERVICES, PRODUCTS } = require('../scripts/data/chat-products-services');

const entries = build();

test('every service and product category has a valid "What to ask for" entry with its page', () => {
  const titles = new Set(entries.map((e) => e.title));
  assert.equal(titles.size, entries.length, 'titles are unique');
  for (const [p, name] of [...SERVICES, ...PRODUCTS]) {
    assert.ok(titles.has(`What to ask for: ${name}`), name);
    assert.ok(p.startsWith('/'));
  }
  for (const e of entries) { const f = articleFields(e); assert.equal(f.error, undefined, `${e.title}: ${f.error}`); }
});

test('every service has an entry made from its website page', () => {
  const have = new Set(entries.filter((e) => e.title.startsWith('Service: ')).map((e) => e.url));
  for (const [p] of SERVICES) assert.ok(have.has(p), `${p} is missing: run scripts/tools/fetchServiceText.js`);
});

test('no contact details in the service text except the ones Tritorc publishes', () => {
  const text = entries.map((e) => e.body).join('\n');
  assert.doesNotMatch(text.replace(/response@tritorc\.com/g, ''), /[\w.+-]+@[\w-]+\.[\w.-]+/);
  assert.doesNotMatch(text, /\+\d[\d ()-]{8,}\d/);
});

test('loaded in the knowledge base, a visitor question finds the entry that says what to ask', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await articlesMigration.up(knex);
  try {
    await knex('chat_kb_articles').insert(entries.map((e) => articleFields(e).values));
    await syncArticles(knex);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const top = async (q) => (await kb.search(q, { limit: 1 }))[0];
    assert.match((await top('What to ask for pipe freezing')).title, /pipe freezing/i);
    assert.match((await top('What to ask for torque wrenches')).text, /Nut across flat/i);
    assert.match((await top('What to ask for tool dry rental')).text, /start date and duration/i);
    assert.match((await top('what is hot tapping and line stopping')).title, /hot tapping/i);
  } finally { await knex.destroy(); }
});
