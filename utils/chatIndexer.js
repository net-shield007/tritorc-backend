// Copies what the website says into chat_kb_chunks so the bot can answer from it.
//
// Sources, all read-only GETs against the CMS the website itself reads (STRAPI_URL, optionally STRAPI_READ_TOKEN):
//   product categories and their products (with specifications, features and FAQs), industries, blog posts,
//   plus the website's tool pages and a few fixed pages (utils/chatStaticPages.js).
//
// Nothing here is written to the CMS. A run replaces the rows of the locales it indexed in one transaction and
// bumps the version in chat_kb_meta, which makes every instance reload. If a source fails, the rows it would have
// replaced are kept (a failed fetch must never empty the knowledge base).

const { STATIC_PAGES } = require('./chatStaticPages');
const { imageOk } = require('./chatMedia');

const CHUNK_CHARS = 1200;
const BLOG_MAX_CHARS = 8000;

// ---- text helpers ---------------------------------------------------------------------------------------------
const squash = (s) => String(s).replace(/\s+/g, ' ').trim();
const stripHtml = (s) => squash(String(s).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"));

// Strapi rich text ("blocks"), plain strings, HTML or markdown: whatever it is, return readable text.
function toText(value, depth = 0) {
  if (value == null || depth > 6) return '';
  if (typeof value === 'string') return /<[a-z][\s\S]*>/i.test(value) ? stripHtml(value) : squash(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map((v) => toText(v, depth + 1)).filter(Boolean).join('\n');
  if (typeof value === 'object') {
    if (typeof value.text === 'string' && !value.children) return squash(value.text);
    if (Array.isArray(value.children)) return value.children.map((c) => toText(c, depth + 1)).join('').trim();
    return '';
  }
  return '';
}

// Splits long text at paragraph breaks so each chunk stays searchable and quotable.
function split(text, max = CHUNK_CHARS) {
  const parts = [];
  let cur = '';
  for (const para of String(text).split(/\n+/)) {
    const p = para.trim();
    if (!p) continue;
    if (cur && cur.length + p.length + 1 > max) { parts.push(cur); cur = ''; }
    if (p.length > max) {
      for (let i = 0; i < p.length; i += max) parts.push(p.slice(i, i + max));
    } else {
      cur = cur ? `${cur}\n${p}` : p;
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

const slugOk = (s) => typeof s === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s);
const pathOk = (s) => typeof s === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(s);

function addChunks(out, base, heading, text, extra = {}) {
  for (const part of split(text)) out.push({ ...base, heading, body: part, kind: 'page', answer: null, ...extra });
}

// ---- turning one CMS record into chunks -------------------------------------------------------------------------
function productChunks(p, locale, urlOverride) {
  const category = p.primaryCategory && slugOk(p.primaryCategory.slug) ? p.primaryCategory.slug : null;
  const url = pathOk(p.websitePath) ? p.websitePath : (urlOverride || (category && slugOk(p.slug) ? `/${category}/${p.slug}` : null));
  if (!url || !p.title) return [];
  const base = { locale, source_type: 'product', source_key: p.recordKey || `product-${p.slug}`, title: toText(p.title), url, image: imageOk(p.hero && p.hero.primaryImage && p.hero.primaryImage.url) };
  const out = [];
  const head = [toText(p.summary), p.primaryCategory ? `Category: ${toText(p.primaryCategory.title)}` : '', toText(p.description)].filter(Boolean).join('\n');
  addChunks(out, base, 'Overview', head);
  const features = (p.features || []).map((f) => [toText(f.title), toText(f.copy)].filter(Boolean).join(': ')).filter(Boolean).join('\n');
  addChunks(out, base, 'Features', features);
  const specs = (p.specifications || [])
    .filter((s) => s && s.label && (s.displayValue || s.metricValue || s.imperialValue))
    .map((s) => `${toText(s.label)}: ${toText(s.displayValue || [s.metricValue, s.imperialValue].filter(Boolean).join(' | '))}`).join('\n');
  addChunks(out, base, 'Specifications', specs);
  addChunks(out, base, 'Why use it', toText(p.whyUse));
  for (const faq of p.faqs || []) {
    const question = toText(faq.question);
    const answer = toText(faq.answer);
    if (question && answer) out.push({ ...base, kind: 'faq', heading: 'FAQ', body: question, answer });
  }
  return out;
}

function categoryChunks(c, locale) {
  if (!slugOk(c.slug) || !c.title) return [];
  const base = { locale, source_type: 'category', source_key: c.recordKey || `category-${c.slug}`, title: toText(c.title), url: pathOk(c.websitePath) ? c.websitePath : `/${c.slug}`, image: imageOk(c.hero && c.hero.primaryImage && c.hero.primaryImage.url) };
  const out = [];
  addChunks(out, base, 'Overview', [toText(c.summary), toText(c.body)].filter(Boolean).join('\n'));
  const features = (c.features || []).map((f) => [toText(f.title), toText(f.copy)].filter(Boolean).join(': ')).filter(Boolean).join('\n');
  addChunks(out, base, 'Features', features);
  return out;
}

function industryChunks(i, locale) {
  const url = pathOk(i.route) ? i.route : (slugOk(i.slug) ? `/industries-we-serve/${i.slug}` : null);
  const title = toText(i.heading || i.title);
  if (!url || !title) return [];
  const base = { locale, source_type: 'industry', source_key: `industry-${i.slug || url}`, title, url };
  const out = [];
  addChunks(out, base, 'Overview', [toText(i.summary), toText(i.introParagraphs)].filter(Boolean).join('\n'));
  addChunks(out, base, 'Applications', toText(i.applications));
  addChunks(out, base, 'Equipment', toText(i.equipment));
  return out;
}

function blogChunks(b, locale) {
  if (!slugOk(b.slug) || !b.title) return [];
  const base = { locale, source_type: 'blog', source_key: `blog-${b.slug}`, title: toText(b.title), url: `/blog/${b.slug}` };
  const out = [];
  addChunks(out, base, 'Summary', toText(b.description));
  addChunks(out, base, 'Article', toText(b.content).slice(0, BLOG_MAX_CHARS));
  return out;
}

function staticChunks(locale) {
  if (locale !== 'en') return [];
  return STATIC_PAGES.map((p) => ({
    locale, source_type: p.type, source_key: `page-${p.url}`, kind: 'page', title: p.title, url: p.url,
    heading: 'About this page', body: p.body, answer: null,
  }));
}

// ---- reading the CMS --------------------------------------------------------------------------------------------
function createCmsReader({ origin = process.env.STRAPI_URL || process.env.NEXT_PUBLIC_STRAPI_URL || '', token = process.env.STRAPI_READ_TOKEN, fetchImpl = fetch, delayMs = 0 } = {}) {
  const base = String(origin).replace(/\/$/, '');
  if (!base) throw new Error('STRAPI_URL is not set: the chat knowledge base has nothing to read.');
  return async function get(path, locale) {
    const url = new URL(`${base}/api${path}`);
    url.searchParams.set('locale', locale);
    const res = await fetchImpl(url, { headers: token ? { Authorization: `Bearer ${token}` } : undefined });
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`CMS ${path} answered ${res.status}`);
    const payload = await res.json();
    return payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
  };
}

// Reads one locale. Returns { chunks, problems }: a source that fails is reported and skipped, never fatal.
async function collectChunks({ get, locale, log = console }) {
  const chunks = [];
  const problems = [];
  const guard = async (what, fn) => { try { await fn(); } catch (err) { problems.push(`${what}: ${err.message}`); log.error(`chat index: ${what}:`, err.message); } };

  const seenProducts = new Set();
  await guard('product categories', async () => {
    const list = (await get('/product-categories', locale)) || [];
    for (const ref of Array.isArray(list) ? list : []) {
      if (!slugOk(ref.slug)) continue;
      await guard(`category ${ref.slug}`, async () => {
        const c = await get(`/product-categories/${encodeURIComponent(ref.slug)}`, locale);
        if (!c) return;
        chunks.push(...categoryChunks(c, locale));
        for (const member of c.products || []) {
          const p = member.product || member;
          if (!slugOk(p.slug) || seenProducts.has(p.slug)) continue;
          seenProducts.add(p.slug);
          await guard(`product ${p.slug}`, async () => {
            const full = await get(`/products/${encodeURIComponent(ref.slug)}/${encodeURIComponent(p.slug)}`, locale);
            if (full) chunks.push(...productChunks(full, locale, `/${ref.slug}/${p.slug}`));
          });
        }
      });
    }
  });

  await guard('industries', async () => {
    const list = (await get('/industry-pages?pagination[pageSize]=100', locale)) || [];
    for (const i of Array.isArray(list) ? list : []) chunks.push(...industryChunks(i, locale));
  });

  await guard('blog posts', async () => {
    const list = (await get('/blog-posts?pagination[pageSize]=100', locale)) || [];
    for (const b of Array.isArray(list) ? list : []) chunks.push(...blogChunks(b, locale));
  });

  chunks.push(...staticChunks(locale));
  return { chunks, problems };
}

// ---- saving -----------------------------------------------------------------------------------------------------
const COLS = ['locale', 'source_type', 'source_key', 'kind', 'title', 'url', 'heading', 'body', 'answer'];

async function saveChunks(db, locales, chunks) {
  await db.transaction(async (trx) => {
    // Articles written by the team and the loaded catalogues are not part of the CMS copy and stay.
    await trx('chat_kb_chunks').whereIn('locale', locales).whereNotIn('source_type', ['article', 'catalogue']).del();
    for (let i = 0; i < chunks.length; i += 100) {
      // The image column comes with its migration: only written when a chunk has a picture.
      const cols = chunks.some((c) => c.image) ? [...COLS, 'image'] : COLS;
      await trx('chat_kb_chunks').insert(chunks.slice(i, i + 100).map((c) => Object.fromEntries(cols.map((k) => [k, c[k] ?? null]))));
    }
    const row = await trx('chat_kb_meta').where({ key: 'kb_version' }).first();
    const next = String((row ? Number(row.value) || 0 : 0) + 1);
    if (row) await trx('chat_kb_meta').where({ key: 'kb_version' }).update({ value: next, updated_at: trx.fn.now() });
    else await trx('chat_kb_meta').insert({ key: 'kb_version', value: next });
  });
}

// ---- lease: only one instance indexes at a time ------------------------------------------------------------------
async function acquireLease(db, name, ttlMs, now = new Date()) {
  const key = `lease:${name}`;
  const until = new Date(now.getTime() + ttlMs).toISOString();
  const row = await db('chat_kb_meta').where({ key }).first();
  if (!row) {
    try { await db('chat_kb_meta').insert({ key, value: until }); return true; } catch { return false; }
  }
  if (new Date(row.value).getTime() > now.getTime()) return false;
  // Compare-and-set: only the instance that sees the expired value wins it.
  const taken = await db('chat_kb_meta').where({ key, value: row.value }).update({ value: until, updated_at: now });
  return taken === 1;
}
const releaseLease = (db, name) => db('chat_kb_meta').where({ key: `lease:${name}` }).update({ value: new Date(0).toISOString() });

// One full run. Returns { ok, skipped?, counts, problems }.
async function reindex({ db, locales = ['en'], get, log = console, now = () => new Date() } = {}) {
  if (!(await acquireLease(db, 'index', 15 * 60 * 1000, now()))) return { ok: false, skipped: 'another run is in progress' };
  try {
    const reader = get || createCmsReader();
    const all = [];
    const done = [];
    const problems = [];
    for (const locale of locales) {
      const result = await collectChunks({ get: reader, locale, log });
      problems.push(...result.problems.map((p) => `${locale}: ${p}`));
      // A locale whose catalogue could not be read at all keeps what it had.
      if (result.chunks.some((c) => c.source_type === 'product' || c.source_type === 'category')) { all.push(...result.chunks); done.push(locale); }
      else problems.push(`${locale}: nothing usable was read, kept the existing content`);
    }
    if (done.length) await saveChunks(db, done, all);
    const counts = {};
    for (const c of all) counts[c.source_type] = (counts[c.source_type] || 0) + 1;
    return { ok: done.length > 0, locales: done, counts, problems };
  } finally {
    await releaseLease(db, 'index');
  }
}

module.exports = {
  toText, split, stripHtml, productChunks, categoryChunks, industryChunks, blogChunks, staticChunks,
  createCmsReader, collectChunks, saveChunks, acquireLease, releaseLease, reindex,
};
