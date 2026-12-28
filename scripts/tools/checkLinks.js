// Checks every page the assistant might link to, as read from the website's CMS, against the live site (public GET only), and
// writes the ones that do not exist, or that are a different page from the record's title (a wrong slug in the CMS), to
// utils/data/chat-dead-links.json. Search leaves those pages out of its links and cards, so
// a visitor is never sent to a 404. Run it after a CMS re-index and commit the file.
//   node scripts/tools/checkLinks.js [https://www.tritorc.com]
//   (reads the database in DB_*; pass overrides on the command line, never the production .env)
require('dotenv').config();
const { pageAddress } = require('../../utils/chatMedia');
const fs = require('fs');
const path = require('path');

(async () => {
  const origin = (process.argv[2] || 'https://www.tritorc.com').replace(/\/$/, '');
  const knex = require('knex')(require('../../knexfile').development);
  try {
    const rows = await knex('chat_kb_chunks').whereIn('source_type', ['product', 'category', 'blog', 'tool', 'page', 'industry']).whereNot('url', '').whereNotNull('url').select('url', 'title');
    const titles = {};
    for (const r of rows) (titles[pageAddress(r.url)] = titles[pageAddress(r.url)] || new Set()).add(r.title);
    const urls = Object.keys(titles);
    const words = (s) => String(s).toLowerCase().replace(/&amp;|&#x27;/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length >= 4 || /\d/.test(w));
    const dead = [];
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const u = urls[next++];
        let status = 0;
        let html = '';
        try { const res = await fetch(origin + u, { redirect: 'follow', headers: { 'user-agent': 'tritorc-chat-link-check' }, signal: AbortSignal.timeout(30000) }); status = res.status; if (status === 200) html = await res.text(); } catch { status = 0; }
        if (status === 404 || status === 410) dead.push(u);
        else if (status === 200) {
          // the page's title or address must share a word with what the CMS record is called, or the record points at another page
          const page = new Set(words(`${(/<title>([^<]*)<\/title>/i.exec(html) || [])[1] || ''} ${u}`));
          const same = [...titles[u]].some((t) => words(t).some((w) => page.has(w)));
          if (!same) { dead.push(u); console.error('different page:', u, '| record:', [...titles[u]][0], '| page:', [...page].join(' ')); }
        }
        else if (status >= 500 || status === 0) console.error('could not check', u, status);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    dead.sort();
    fs.writeFileSync(path.join(__dirname, '..', '..', 'utils', 'data', 'chat-dead-links.json'), JSON.stringify(dead, null, 1) + '\n');
    console.log(`${urls.length} pages checked, ${dead.length} do not exist:`); dead.forEach((u) => console.log('  ', u));
  } finally { await knex.destroy(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
