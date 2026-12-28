// Loads the company facts in scripts/data/chat-knowledge-seed.js into the assistant's team knowledge (chat_kb_articles).
// Repeatable: an entry with the same type and title (or question) is updated, others are added; entries you added in
// the dashboard are never touched. Writes to the database in the environment (DB_*): check which one before running.
//
//   node scripts/chatSeedKnowledge.js [--dry]
require('dotenv').config();
const { articleFields, syncArticles } = require('../utils/chatKnowledge');
const seed = [...require('./data/chat-knowledge-seed'), ...require('./data/chat-products-services').build()];

(async () => {
  const rows = seed.map((e) => { const f = articleFields(e); if (f.error) throw new Error(`${e.title || e.question}: ${f.error}`); return f.values; });
  console.log(`${rows.length} entries are valid.`);
  if (process.argv.includes('--dry')) return;
  const knex = require('knex')(require('../knexfile').development);
  try {
    console.log(`Writing to database ${knex.client.config.connection.database} on ${knex.client.config.connection.host}`);
    let added = 0; let updated = 0;
    for (const v of rows) {
      const same = await knex('chat_kb_articles').where({ kind: v.kind, locale: v.locale }).where(v.kind === 'faq' ? { question: v.question } : { title: v.title }).first();
      if (same) { await knex('chat_kb_articles').where({ id: same.id }).update({ ...v, updated_at: knex.fn.now() }); updated += 1; }
      else { await knex('chat_kb_articles').insert(v); added += 1; }
    }
    await syncArticles(knex);
    console.log(`Added ${added}, updated ${updated}. Every running instance reloads within a minute.`);
  } finally { await knex.destroy(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
