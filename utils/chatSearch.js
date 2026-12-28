// The bot's search over chat_kb_chunks. The whole catalogue is small enough to keep in memory, so each instance
// loads the table into a BM25 index (the same family of ranking Postgres full-text search and most search
// engines use) and checks the version in chat_kb_meta now and then, reloading when a re-index bumped it. No
// extension, no extra service, and it runs the same on the in-memory test database.
//
//   const kb = createKnowledgeBase({ db });
//   await kb.search('hydraulic wrench for M36 studs', { locale: 'en', limit: 5 })
//   await kb.matchFaq('How do I clean the tube?', { locale: 'en' })   // a stored answer, or null
//   await kb.reload()

const { guidanceText } = require('./chatKnowledge');
const { serviceImage, isDeadLink, isReachable, pageAddress, sharesWord, sharedWords } = require('./chatMedia');

const STOPWORDS = new Set((
  'a an and are as at be but by can could do does for from had has have how i if in into is it its me my of on or our ' +
  'please so than that the their them then there these they this to us was we were what when where which who why will ' +
  'with would you your tell about need want looking get give show'
).split(' '));

// Lower-case words and numbers (any language), keeping things like "m36" or "1000" whole. A trailing "s" is
// dropped from longer English words so "wrenches" and "wrench" meet.
function tokenize(text) {
  const out = [];
  for (const raw of String(text || '').toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || []) {
    if (STOPWORDS.has(raw)) continue;
    let t = raw;
    if (t.length > 4 && /^[a-z]+$/.test(t)) {
      if (t.endsWith('ies')) t = `${t.slice(0, -3)}y`;
      else if (t.endsWith('ses') || t.endsWith('xes') || t.endsWith('ches') || t.endsWith('shes')) t = t.slice(0, -2);
      else if (t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
    }
    out.push(t);
  }
  return out;
}

const K1 = 1.4;
const B = 0.75;

// One index per locale: documents with their term frequencies, and how many documents hold each term.
function buildIndex(rows) {
  const docs = [];
  const df = new Map();
  let total = 0;
  for (const row of rows) {
    // The title counts three times and the heading twice: a hit there says more than a hit in the body.
    const terms = [
      ...tokenize(row.title), ...tokenize(row.title), ...tokenize(row.title),
      ...tokenize(row.heading), ...tokenize(row.heading),
      ...tokenize(row.body),
    ];
    const tf = new Map();
    for (const t of terms) tf.set(t, (tf.get(t) || 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
    docs.push({ row, tf, len: terms.length, titleTerms: new Set(tokenize(row.title)) });
    total += terms.length;
  }
  return { docs, df, avgLen: docs.length ? total / docs.length : 1 };
}

// What the team wrote for the assistant is the most deliberate content: it ranks a little above the CMS copy. The
// product and category pages answer product questions better than the catalogue pages (which are laid out for print and
// read badly as text), and the team's "What to ask for" notes are for the assistant to look up, so they only come up when
// the question is about what to ask.
function weight(row, queryTerms) {
  if (row.source_type === 'article') return row.heading === 'Questions to ask' && !queryTerms.includes('ask') ? 0.4 : 1.25;
  if (row.source_type === 'catalogue') {
    // a model chunk (one catalogue model, rebuilt from its table) whose model number is in the question is the answer to it
    const m = /-model-(.+)$/.exec(row.source_key || '');
    if (m) { const t = tokenize(m[1]); if (t.length && t.every((x) => queryTerms.includes(x))) return 3; }
    return 0.8;
  }
  if (row.source_type === 'product' || row.source_type === 'category') return 1.15;
  return 1;
}

function scoreAll(index, queryTerms) {
  const N = index.docs.length;
  const scored = [];
  for (const doc of index.docs) {
    let score = 0;
    for (const term of queryTerms) {
      const f = doc.tf.get(term);
      if (!f) continue;
      const n = index.df.get(term) || 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (doc.len / index.avgLen))));
    }
    if (score > 0) scored.push({ doc, score: score * weight(doc.row, queryTerms) });
  }
  return scored.sort((a, b) => b.score - a.score);
}

const baseLocale = (locale) => String(locale || 'en').toLowerCase().split(/[-_]/)[0] || 'en';

function createKnowledgeBase({ db, refreshMs = 60000, now = () => Date.now(), log = console } = {}) {
  let indexes = new Map(); // locale -> index
  let version = null;
  let checkedAt = 0;
  let loading = null;
  let guidance = [];

  async function currentVersion() {
    const row = await db('chat_kb_meta').where({ key: 'kb_version' }).first();
    return row ? row.value : '0';
  }

  async function load() {
    const v = await currentVersion();
    const cols = ['id', 'locale', 'source_type', 'source_key', 'kind', 'title', 'url', 'heading', 'body', 'answer'];
    let rows;
    try { rows = await db('chat_kb_chunks').select(...cols, 'image'); } catch { rows = await db('chat_kb_chunks').select(...cols); } // image arrives with its migration
    // a team article about a service shows that service page's picture (the map comes from the website's own page files)
    for (const r of rows) if (!r.image && r.source_type === 'article' && serviceImage(r.url)) r.image = serviceImage(r.url);
    for (const r of rows) if (r.url) r.url = pageAddress(r.url);
    // a CMS record whose page is not on the live site, or is a different page (a wrong slug in the CMS), is left out altogether:
    // its text is a stub or belongs to something else, and a link to it would be a 404 or the wrong page
    rows = rows.filter((r) => r.source_type === 'article' || r.source_type === 'catalogue' || !r.url || !isDeadLink(r.url));
    // a team article keeps its text but links only to a page a visitor can reach from the main website's menus and pages
    for (const r of rows) if (r.source_type === 'article' && r.url && !isReachable(r.url)) { r.url = ''; r.image = null; }
    const byLocale = new Map();
    for (const r of rows) {
      if (!byLocale.has(r.locale)) byLocale.set(r.locale, []);
      byLocale.get(r.locale).push(r);
    }
    const next = new Map();
    for (const [locale, list] of byLocale) next.set(locale, buildIndex(list));
    let rules = [];
    try { rules = await db('chat_kb_articles').where({ kind: 'guidance', active: true }).orderBy('id').select('locale', 'title', 'body'); } catch { /* the table arrives with a migration */ }
    guidance = rules;
    indexes = next;
    version = v;
    checkedAt = now();
  }

  // Loads on first use and again whenever the version changed, checking at most every refreshMs.
  async function ensure() {
    if (version !== null && now() - checkedAt < refreshMs) return;
    if (loading) return loading;
    loading = (async () => {
      try {
        if (version === null || (await currentVersion()) !== version) await load();
        else checkedAt = now();
      } catch (err) {
        log.error('chat knowledge: could not load', err.message);
        checkedAt = now(); // keep serving the old index, try again later
        if (version === null) { indexes = new Map(); version = ''; }
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  // The visitor's language first, English as the fallback when that language has nothing.
  function indexFor(locale) {
    const want = baseLocale(locale);
    return [indexes.get(want), want !== 'en' ? indexes.get('en') : null].filter(Boolean);
  }

  const excerpt = (text, max) => (text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`);

  return {
    async reload() { await load(); },
    // The team's standing guidance for the assistant (English plus the visitor's language), as one text block.
    async guidance(locale = 'en') {
      await ensure();
      const want = baseLocale(locale);
      return guidanceText(guidance.filter((g) => g.locale === 'en' || g.locale === want));
    },

    async size() { await ensure(); let n = 0; for (const i of indexes.values()) n += i.docs.length; return n; },

    // Best chunks for a question: [{ title, url, heading, kind, text, score }]. One result per source page, so a
    // product does not fill the list with five of its own chunks.
    async search(query, { locale = 'en', limit = 5, excerptChars = 700 } = {}) {
      await ensure();
      const terms = [...new Set(tokenize(query))];
      if (!terms.length) return [];
      for (const index of indexFor(locale)) {
        const hits = scoreAll(index, terms);
        if (!hits.length) continue;
        const best = hits[0].score;
        const seen = new Set();
        const out = [];
        for (const { doc, score } of hits) {
          if (score < best * 0.35) break; // far behind the best hit: noise
          const key = `${doc.row.source_type}:${doc.row.source_key}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({
            title: doc.row.title, url: doc.row.url, heading: doc.row.heading || undefined, kind: doc.row.kind, type: doc.row.source_type, image: doc.row.image || undefined,
            text: excerpt(doc.row.kind === 'faq' ? `${doc.row.body}\n${doc.row.answer || ''}` : doc.row.body, excerptChars),
            score: Math.round(score * 100) / 100,
          });
          if (out.length >= limit) break;
        }
        if (out.length) return out;
      }
      return [];
    },

    // Product and category pages that go with a text (for example the title of a catalogue page, which has no page of its own):
    // [{ title, url, image, type }], best first, one per page.
    async pagesFor(text, { locale = 'en', limit = 2 } = {}) {
      const found = await this.search(text, { locale, limit: 12, excerptChars: 60 });
      const seen = new Set();
      const pages = found.filter((r) => (r.type === 'product' || r.type === 'category') && r.url && !seen.has(r.url) && seen.add(r.url));
      const top = pages.length ? pages[0].score : 0;
      // only pages nearly as good as the best one: a loosely related product beside a model is worse than none
      return pages.filter((r) => r.score >= top * 0.75 && sharesWord(text, r.title)).slice(0, limit)
        .map((r) => ({ title: r.title, url: r.url, image: r.image, type: r.type }));
    },

    // What the team needs to know to recommend or quote a product or service: { name, url, questions: ["Maximum working pressure
    // needed", ...] } from the "What to ask for" entry whose name shares the most words with the product's name, or null.
    async askEntryFor(name, { locale = 'en', limit = 3 } = {}) {
      await ensure();
      let best = null;
      for (const index of indexFor(locale)) {
        for (const doc of index.docs) {
          if (doc.row.source_type !== 'article' || !/^What to ask for: /.test(doc.row.title || '')) continue;
          const entry = doc.row.title.replace(/^What to ask for: /, '');
          const n = sharedWords(name, entry);
          if (n > 0 && (!best || n > best.n)) best = { n, entry, row: doc.row };
        }
        if (best) break;
      }
      if (!best) return null;
      const questions = String(best.row.body).split('\n').map((l) => /^\d+\.\s+(.*)$/.exec(l.trim())).filter(Boolean).map((m) => m[1].replace(/\.$/, '')).slice(0, limit);
      return questions.length ? { name: best.entry, url: best.row.url || '', questions } : null;
    },
    async questionsFor(name, opts) { const e = await this.askEntryFor(name, opts); return e ? e.questions : []; },

    // The bolt tensioner series and their tensioning load ranges, read from the "Specifications" of their product pages:
    // [{ title, url, image, minKn, maxKn, maxBar, boltMin, boltMax }]. Used to say which series cover a load.
    async tensionerSeries({ locale = 'en' } = {}) {
      await ensure();
      const num = (s) => Number(String(s).replace(/,/g, ''));
      const out = [];
      for (const index of indexFor(locale)) {
        for (const d of index.docs) {
          const r = d.row;
          if (r.source_type !== 'product' || r.heading !== 'Specifications' || !String(r.url || '').startsWith('/bolt-tensioners/')) continue;
          const min = /Minimum Tensioning Load(?: Range)?:\s*([\d.,]+)\s*kN/i.exec(r.body);
          const max = /Maximum Tensioning Load(?: Range)?:\s*([\d.,]+)\s*kN/i.exec(r.body);
          if (!min || !max) continue;
          const bar = /Maximum Rated Pressure:\s*([\d.,]+)\s*Bar/i.exec(r.body);
          const b1 = /Minimum Bolt Size Serviced:\s*(M\s*\d+)/i.exec(r.body);
          const b2 = /Maximum Bolt Size Serviced:\s*(M\s*\d+)/i.exec(r.body);
          const img = (index.docs.find((x) => x.row.url === r.url && x.row.image) || {}).row;
          out.push({ title: r.title, url: r.url, image: (img && img.image) || r.image || undefined, minKn: num(min[1]), maxKn: num(max[1]), maxBar: bar ? num(bar[1]) : undefined, boltMin: b1 ? b1[1].replace(/\s+/g, '') : undefined, boltMax: b2 ? b2[1].replace(/\s+/g, '') : undefined });
        }
        if (out.length) break;
      }
      return out;
    },

    // The first few key figures of a product page's specifications ("Maximum Rated Pressure: 1500 Bar"), as short lines.
    async specsFor(url, { locale = 'en', lines = 4 } = {}) {
      await ensure();
      for (const index of indexFor(locale)) {
        const doc = index.docs.find((d) => d.row.url === url && d.row.heading === 'Specifications' && d.row.source_type === 'product');
        if (doc) return String(doc.row.body).split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z][^:|]{2,50}:\s*\S/.test(l) && l.length <= 90).slice(0, lines);
      }
      return [];
    },

    // The overview text of a product or category page, by its address (a chunk other than the overview can be the best hit).
    async overviewFor(url, { locale = 'en', excerptChars = 700 } = {}) {
      await ensure();
      for (const index of indexFor(locale)) {
        const doc = index.docs.find((d) => d.row.url === url && d.row.heading === 'Overview' && d.row.source_type !== 'catalogue');
        if (doc) return excerpt(doc.row.body, excerptChars);
      }
      return '';
    },

    // Service pages that go with a text ("Service: Tool repair" for a power pack): [{ title, url, image }], best first.
    async servicesFor(text, { locale = 'en', limit = 1 } = {}) {
      const found = await this.search(text, { locale, limit: 12, excerptChars: 60 });
      const top = found.length ? found[0].score : 0;
      const seen = new Set();
      return found.filter((r) => /^Service: /.test(r.title || '') && r.url && r.score >= top * 0.45 && !seen.has(r.url) && seen.add(r.url)).slice(0, limit)
        .map((r) => ({ title: r.title.replace(/^Service: /, ''), url: r.url, image: r.image }));
    },

    // A stored FAQ answer when the visitor's question is nearly the same as a FAQ question: at least 70% of the
    // words of the shorter one are in the other. Deliberately strict: a wrong canned answer is worse than a
    // model answer, which only costs a fraction of a cent.
    async matchFaq(question, { locale = 'en' } = {}) {
      await ensure();
      const q = new Set(tokenize(question));
      if (q.size < 3) return null;
      let best = null;
      for (const index of indexFor(locale)) {
        for (const doc of index.docs) {
          if (doc.row.kind !== 'faq' || !doc.row.answer) continue;
          const f = new Set(tokenize(doc.row.body));
          if (f.size < 3) continue;
          let shared = 0;
          for (const t of q) if (f.has(t)) shared += 1;
          const ratio = shared / Math.min(q.size, f.size);
          const union = q.size + f.size - shared;
          if (ratio >= 0.7 && shared / union >= 0.5 && (!best || ratio > best.ratio)) best = { ratio, row: doc.row };
        }
        if (best) break;
      }
      return best ? { question: best.row.body, answer: best.row.answer, title: best.row.title, url: best.row.url, image: best.row.image || undefined } : null;
    },
  };
}

// Which of the tensioner series cover a load in kN (a range lookup only): best fit first (the load nearest the middle of the range).
function tensionersCovering(series, kn) {
  const mid = (s) => Math.abs(kn - (s.minKn + s.maxKn) / 2) / (s.maxKn - s.minKn || 1);
  return series.filter((s) => kn >= s.minKn && kn <= s.maxKn).sort((a, b) => mid(a) - mid(b));
}

module.exports = { tensionersCovering, createKnowledgeBase, tokenize, buildIndex, scoreAll, baseLocale };
