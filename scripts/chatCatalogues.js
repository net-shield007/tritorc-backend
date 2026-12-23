// Loads the converted catalogues (Markdown, from scripts/catalogues/pdf_to_md.py) into the assistant's knowledge base.
// Repeatable: every run replaces the catalogue chunks and nothing else. Reads and writes only the database in the
// environment (DB_*), so check which database that is before running.
//
//   node scripts/chatCatalogues.js "C:\path\to\Catalogues_md" [--dry]
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { catalogueChunks, productChunks, saveCatalogues } = require('../utils/chatCatalogues');

// Model tables rebuilt from the PDFs (scripts/catalogues/product_tables.py), by catalogue file name.
const DATA = path.join(__dirname, 'data');
const PRODUCTS = fs.readdirSync(DATA).filter((f) => /^catalogue-.*\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')));

(async () => {
  const args = process.argv.slice(2);
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir || !fs.existsSync(dir)) { console.error('Give the folder with the converted .md files.'); process.exit(2); }
  // The words of the website's own text, to mend the ligatures the PDF text drops (needs the database; skipped in a dry run).
  let vocab = null;
  if (!args.includes('--dry')) {
    const k = require('knex')(require('../knexfile').development);
    try {
      vocab = new Set();
      for (const r of await k('chat_kb_chunks').whereNot({ source_type: 'catalogue' }).select('body')) for (const w of String(r.body).toLowerCase().match(/[a-z]{3,}/g) || []) vocab.add(w);
    } finally { await k.destroy(); }
    console.log(`${vocab.size} words known from the website text`);
  }
  const all = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const slug = file.replace(/\.md$/, '');
    const mine = PRODUCTS.find((p) => p.slug === slug) || null;
    const chunks = catalogueChunks(fs.readFileSync(path.join(dir, file), 'utf8'), slug, { replacedPages: mine ? mine.cut_pages || [] : [], filterPages: mine ? mine.filter_pages || [] : [], vocab });
    if (mine) chunks.push(...productChunks(mine));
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
