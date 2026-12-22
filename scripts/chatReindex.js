// Re-reads the CMS into the chat bot's knowledge base (the same job the /api/chat/reindex endpoint runs).
//   node scripts/chatReindex.js [locales]        e.g. node scripts/chatReindex.js en,de
// Needs STRAPI_URL (and STRAPI_READ_TOKEN if the CMS needs one). Only reads from the CMS; writes chat_kb_* tables.
require('dotenv').config();
const knex = require('knex')(require('../knexfile').development);
const { reindex } = require('../utils/chatIndexer');

(async () => {
  const locales = (process.argv[2] || process.env.CHAT_KB_LOCALES || 'en').split(',').map((s) => s.trim()).filter(Boolean);
  const result = await reindex({ db: knex, locales });
  console.log(JSON.stringify(result, null, 2));
  await knex.destroy();
  process.exit(result.ok ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
