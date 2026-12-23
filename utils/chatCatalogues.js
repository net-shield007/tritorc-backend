// The product catalogues and leaflets (converted from PDF to Markdown by scripts/catalogues/pdf_to_md.py) as
// knowledge for the assistant. One file = one catalogue; every "## Page N" becomes one or more chunks of source_type
// 'catalogue', so an answer can name the catalogue and the page. Catalogue chunks have no website page (url ''), and a
// CMS re-index leaves them alone.

const { split } = require('./chatIndexer');

const MAX_CHUNK = 1200;
const MIN_PAGE_CHARS = 60;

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

// Chunks for one converted catalogue file. `slug` is the file name without .md.
function catalogueChunks(markdown, slug) {
  const { title, body } = parseFile(markdown);
  if (!title) return [];
  const out = [];
  for (const section of body.split(/^## Page (\d+)\s*$/m).slice(1).reduce((acc, v, i, all) => (i % 2 === 0 ? [...acc, { page: Number(v), text: all[i + 1] }] : acc), [])) {
    // The enquiry address printed in the catalogues is not the one the assistant gives out: response@ is.
    const text = section.text.trim().replace(/enquiry@tritorc\.com/gi, 'response@tritorc.com');
    // The master contents list at the front only repeats names and page numbers.
    if (text.length < MIN_PAGE_CHARS || isContents(text) || (section.page <= 4 && /^### Contents?\s*$/m.test(text.split('\n').slice(0, 3).join('\n')))) continue;
    // The nearest heading goes in front of every chunk of the page so a table row keeps its context.
    const headings = [...text.matchAll(/^### (.+)$/gm)].map((h) => h[1].trim());
    const plain = text.replace(/^### /gm, '');
    const parts = split(plain, MAX_CHUNK);
    parts.forEach((part, i) => {
      const lead = headings[0] && !part.startsWith(headings[0]) ? `${headings[0]}\n` : '';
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

module.exports = { parseFile, catalogueChunks, saveCatalogues, isContents };
