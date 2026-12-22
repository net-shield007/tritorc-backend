// Loads the converted catalogues (Markdown, from scripts/catalogues/pdf_to_md.py) into the assistant's knowledge base.
// Repeatable: every run replaces the catalogue chunks and nothing else. Reads and writes only the database in the
// environment (DB_*), so check which database that is before running.
//
//   node scripts/chatCatalogues.js "C:\path\to\Catalogues_md" [--dry]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { catalogueChunks, saveCatalogues } = require('../utils/chatCatalogues');

(async () => {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir || !fs.existsSync(dir)) { console.error('Give the folder with the converted .md files.'); process.exit(2); }
  const all = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const chunks = catalogueChunks(fs.readFileSync(path.join(dir, file), 'utf8'), file.replace(/\.md$/, ''));
    console.log(`${String(chunks.length).padStart(5)} chunks  ${file}`);
    all.push(...chunks);
  }
  console.log(`${all.length} chunks, ${all.reduce((n, c) => n + c.body.length, 0)} characters`);
  if (args.includes('--dry')) return;
  const knex = require('knex')(require('../knexfile').development);
  try {
    console.log(`Writing to database ${knex.client.config.connection.database} on ${knex.client.config.connection.host}`);
    await saveCatalogues(knex, all);
    console.log('Done. Every running instance reloads within a minute.');
  } finally { await knex.destroy(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
