// Finds the pages a visitor can reach by clicking through the website, starting at the home page (public GET only, a few at a
// time, same host, English pages). Writes utils/data/chat-reachable-pages.json: a sorted list of paths. The assistant links to
// and shows only pages in this list.
//   node scripts/tools/crawlSite.js [https://www.tritorc.com]
const fs = require('fs');
const path = require('path');

const origin = (process.argv[2] || 'https://www.tritorc.com').replace(/\/$/, '');
const host = new URL(origin).host;
const MAX = 3000;
const SKIP = /\.(png|jpe?g|gif|webp|svg|ico|pdf|zip|xml|json|txt|css|js|mp4|woff2?)$/i;
const LOCALE = /^\/[a-z]{2}(-[A-Za-z]{2})?(\/|$)/; // /de/..., /es/...: translated copies of the same pages
const norm = (href, from) => {
  try {
    const u = new URL(href, from);
    if (u.host !== host || !/^https?:$/.test(u.protocol)) return null;
    let p = u.pathname.replace(/\/+$/, '') || '/';
    if (SKIP.test(p) || p.startsWith('/_next') || p.startsWith('/api') || p.startsWith('/assets')) return null;
    if (LOCALE.test(p) && !/^\/en(\/|$)/.test(p)) return null;
    return p.replace(/^\/en(?=\/|$)/, '') || '/';
  } catch { return null; }
};

(async () => {
  const seen = new Set(['/']);
  const queue = ['/'];
  let active = 0;
  const visit = async (p) => {
    let html = '';
    try {
      const res = await fetch(origin + p, { redirect: 'follow', headers: { 'user-agent': 'tritorc-chat-site-map' }, signal: AbortSignal.timeout(40000) });
      if (res.status !== 200 || !/text\/html/.test(res.headers.get('content-type') || '')) { seen.delete(p); return; }
      html = await res.text();
    } catch { seen.delete(p); return; }
    // links in the page: plain anchors, and the "href"/"url"/"link" values a page carries for its lists, tabs and cards
    // (a "load more" list or a tabbed category shows them without an anchor in the first HTML)
    const hrefs = [...html.matchAll(/<a\s[^>]*?href="([^"#]+)[^"]*"/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
    for (const m of html.matchAll(/\\*"(?:href|url|link|path|to)\\*"\s*:\s*\\*"(\/[A-Za-z0-9_\-\/]+)\\*"/g)) hrefs.push(m[1]);
    for (const h of hrefs) {
      const q = norm(h, origin + p);
      if (q && !seen.has(q) && seen.size < MAX) { seen.add(q); queue.push(q); }
    }
  };
  await new Promise((resolve) => {
    const pump = () => {
      while (active < 6 && queue.length) { active++; visit(queue.shift()).finally(() => { active--; pump(); }); }
      if (!active && !queue.length) resolve();
    };
    pump();
  });
  const pages = [...seen].sort();
  fs.writeFileSync(path.join(__dirname, '..', '..', 'utils', 'data', 'chat-reachable-pages.json'), JSON.stringify(pages) + '\n');
  console.log(`${pages.length} pages reachable from ${origin}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
