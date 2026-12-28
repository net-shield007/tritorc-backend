// The product catalogues and leaflets (converted from PDF to Markdown by scripts/catalogues/pdf_to_md.py) as
// knowledge for the assistant. One file = one catalogue; every "## Page N" becomes one or more chunks of source_type
// 'catalogue', so an answer can name the catalogue and the page. Catalogue chunks have no website page (url ''), and a
// CMS re-index leaves them alone.

const { split } = require('./chatIndexer');

const MAX_CHUNK = 1200;
const MIN_PAGE_CHARS = 60;
const TABLE_HEAD = /^(Part No\.?|Model( No\.?)?)\b.*(mm|kg|Weight|Size|Drive|\||A\/F|L\b)/i;
const TABLE_ROW = /^[A-Z]{1,5}[ -]?\d[\w\/.-]*\s*(\||\s)\s*[\d\/"'.]/;

// { title, source, body } from a converted file ("---" front matter, then the pages).
function parseFile(markdown) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  const meta = {};
  if (m) for (const line of m[1].split('\n')) { const kv = /^(\w+):\s*"?(.*?)"?\s*$/.exec(line); if (kv) meta[kv[1]] = kv[2]; }
  return { title: meta.title || '', source: meta.source || '', body: m ? markdown.slice(m[0].length) : markdown };
}

const isContents = (text) => {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.length >= 4 && lines.filter((l) => / \.\.\. ?\d*\s*$/.test(l)).length / lines.length > 0.4;
};

// Drops the scrambled table rows (columns read in the wrong order by the PDF conversion) from a page whose tables are rebuilt model by
// model: lines that are mostly figures or model numbers, and the lone column labels.
const LABEL = /^(min\.?|max\.?|torque|tool|weight|nm|ft\.? ?lbs?\.?|kg|lbs\.?|sq\. ?dr\.|note:.*|model|units?|\(inch\)|mm|inch)$/i;
const CELL = /^(?:[\d.,()/'"\u2019-]+|[A-Z]{2,5}-?\d+[A-Z]?|M\d{2,3}|\(?\d+UNC?\)?|[A-F]|mm|in|\(in\)|inch|metric|kn|ton|kg|lbs\.?|cm|nm|ft\.?|model|bolt|size|cylinder|hyd\.?|area|dimension|weight|units?|min\.?|max\.?|torque|hex|across|flat|drive|ratchet|unit|tool)$/i;
function stripTableLines(text, { cut = true } = {}) {
  // the table itself: from its heading to the numbered feature list that may follow it (or the end of the page)
  const start = text.search(/^(?:### )?(?:Technical Data|Dimensional Data|Bolt Size\b)/mi);
  let kept = text;
  if (cut && start >= 0) {
    const rest = text.slice(start);
    const next = rest.search(/^\d+\) /m);
    kept = text.slice(0, start) + (next >= 0 ? rest.slice(next) : '');
  }
  return kept.split('\n').filter((line) => {
    const t = line.trim().replace(/^#{1,3} /, '');
    if (!t) return true;
    // a page whose tables are all rebuilt: any line the PDF text joined with "|" is a scrambled table row, never prose
    if (!cut && t.includes('|')) return false;
    if (!cut) {
      const w = t.replace(/^#{1,3} /, '').split(/\s+/).filter(Boolean);
      const figure = (x) => /^[\d.,()/"\u201d'-]+$/.test(x);
      const code = (x) => /^(?:T|TR|TM|TMA)[\d./-]*[A-Z]?$/.test(x);
      if (w.length >= 5 && w.filter((x) => figure(x) || code(x) || /^8012-/.test(x)).length >= w.length * 0.6) return false;
      if (w.length && w.every((x) => code(x) || /^-?[A-Z]?$/.test(x)) && /\d/.test(t)) return false;
    }
    if (LABEL.test(t)) return false;
    const tokens = t.split(/[\s|]+/).filter(Boolean);
    return !(tokens.length && tokens.every((x) => CELL.test(x)));
  }).join('\n');
}

// The PDF text drops the "ti", "tt", "ft", "ff", "fi" and "fl" ligatures ("opera on", "bol ng", "be er"). A gap is closed only when the joined word
// exists in `vocab` (the words of the website's own text) and the two pieces are not both words themselves.
const LIGS = ['ti', 'tt', 'ft', 'ff', 'fi', 'fl', 'tti', 'ffi'];
function fixLigatures(text, vocab) {
  if (!vocab || !vocab.size) return text;
  const has = (w) => vocab.has(w.toLowerCase());
  const word = /^([^A-Za-z]*)([A-Za-z]+)([^A-Za-z]*)$/;
  return text.split('\n').map((line) => {
    const parts = line.split(' ');
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      const m1 = word.exec(parts[i]);
      const m2 = i + 1 < parts.length ? word.exec(parts[i + 1]) : null;
      // two pieces of one word: "bol" + "ng," -> "bolting,"
      if (m1 && m2 && !m1[3] && /^[a-z]{2,12}$/.test(m2[2]) && !(has(m1[2]) && has(m2[2]))) {
        const l = LIGS.find((x) => has(m1[2] + x + m2[2]));
        if (l) { out.push(m1[1] + m1[2] + l + m2[2] + m2[3]); i += 1; continue; }
      }
      // one piece that lost its start: "ghtening" -> "tightening"
      if (m1 && /^[a-z]{3,14}$/.test(m1[2]) && !has(m1[2])) {
        const l = LIGS.find((x) => has(x + m1[2]));
        if (l) { out.push(m1[1] + l + m1[2] + m1[3]); continue; }
      }
      out.push(parts[i]);
    }
    return out.join(' ');
  }).join('\n');
}

// One chunk per catalogue model and per series, from the table rebuild (scripts/catalogues/product_tables.py).
function productChunks(data) {
  const out = [];
  const page = (n, h) => `Page ${n}: ${h}`;
  for (const m of data.models || []) {
    // a list made from a table (a series, or the sub-sea bolt table) is not a model: it must not be boosted by the word "series"
    const listing = m.kind === 'summary' || m.kind === 'table';
    const what = m.kind || (m.text.split(',')[0].replace(new RegExp(`^${m.model} `), ''));
    out.push({ locale: 'en', source_type: 'catalogue', source_key: `catalogue-${data.slug}-${listing ? `list-${m.series}-${m.model}` : `model-${m.model}`}`, kind: 'page', title: data.title,
      url: '', heading: page(m.page, m.heading || (listing ? `${m.series} ${m.model === 'bolts' ? 'bolt sizes' : 'series: every model'}` : `${m.model} ${what}`)), body: `${m.text}\nSource: ${data.title}, page ${m.page}.`, answer: null });
  }
  for (const s of data.summaries || []) {
    out.push({ locale: 'en', source_type: 'catalogue', source_key: `catalogue-${data.slug}-series-${s.series}`, kind: 'page', title: data.title,
      url: '', heading: page(s.page, `${s.series} series: every model and its range`), body: `${s.text}\nSource: ${data.title}, page ${s.page}.`, answer: null });
  }
  return out;
}

// Chunks for one converted catalogue file. `slug` is the file name without .md. `replacedPages` are pages whose tables are rebuilt.
function catalogueChunks(markdown, slug, { replacedPages = [], filterPages = [], vocab = null } = {}) {
  const { title, body } = parseFile(markdown);
  if (!title) return [];
  const out = [];
  for (const section of body.split(/^## Page (\d+)\s*$/m).slice(1).reduce((acc, v, i, all) => (i % 2 === 0 ? [...acc, { page: Number(v), text: all[i + 1] }] : acc), [])) {
    // The enquiry address printed in the catalogues is not the one the assistant gives out: response@ is.
    let text = section.text.trim().replace(/enquiry@tritorc\.com/gi, 'response@tritorc.com');
    if (replacedPages.includes(section.page)) text = stripTableLines(text);
    else if (filterPages.includes(section.page)) text = stripTableLines(text, { cut: false });
    text = fixLigatures(text, vocab);
    // The master contents list at the front only repeats names and page numbers.
    if (text.length < MIN_PAGE_CHARS || isContents(text) || (section.page <= 4 && /^### Contents?\s*$/m.test(text.split('\n').slice(0, 3).join('\n')))) continue;
    // The nearest heading goes in front of every chunk of the page so a table row keeps its context.
    const headings = [...text.matchAll(/^### (.+)$/gm)].map((h) => h[1].trim());
    const plain = text.replace(/^### /gm, '');
    const parts = split(plain, MAX_CHUNK);
    // A table that runs over several chunks keeps its column line ("Part No. A/F D d L t Weight ...") in front of every one of them,
    // so a row found on its own still says what its figures are.
    let columns = '';
    parts.forEach((part, i) => {
      const own = part.split('\n').filter((l) => TABLE_HEAD.test(l.trim()));
      const lead0 = headings[0] && !part.startsWith(headings[0]) ? `${headings[0]}\n` : '';
      const firstHead = part.split('\n').findIndex((l) => TABLE_HEAD.test(l.trim()));
      const carry = columns && (firstHead < 0 || part.split('\n').slice(0, firstHead).some((l) => TABLE_ROW.test(l.trim()))) ? `${columns}\n` : '';
      if (own.length) columns = own[own.length - 1].trim();
      const lead = lead0 + carry;
      out.push({
        locale: 'en', source_type: 'catalogue', source_key: `catalogue-${slug}-p${section.page}${parts.length > 1 ? `-${i + 1}` : ''}`,
        kind: 'page', title, url: '', heading: `Page ${section.page}${headings[0] ? `: ${headings[0]}` : ''}`,
        body: lead + part, answer: null,
      });
    });
  }
  return out;
}

const COLS = ['locale', 'source_type', 'source_key', 'kind', 'title', 'url', 'heading', 'body', 'answer'];

// Replaces every catalogue chunk with `chunks` and bumps the version so every instance reloads its search index.
async function saveCatalogues(db, chunks) {
  await db.transaction(async (trx) => {
    await trx('chat_kb_chunks').where({ source_type: 'catalogue' }).del();
    for (let i = 0; i < chunks.length; i += 100) await trx('chat_kb_chunks').insert(chunks.slice(i, i + 100).map((c) => Object.fromEntries(COLS.map((k) => [k, c[k] ?? null]))));
    const row = await trx('chat_kb_meta').where({ key: 'kb_version' }).first();
    const next = String((row ? Number(row.value) || 0 : 0) + 1);
    if (row) await trx('chat_kb_meta').where({ key: 'kb_version' }).update({ value: next, updated_at: trx.fn.now() });
    else await trx('chat_kb_meta').insert({ key: 'kb_version', value: next });
  });
}

module.exports = { parseFile, catalogueChunks, productChunks, stripTableLines, fixLigatures, saveCatalogues, isContents };
