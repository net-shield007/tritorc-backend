// The knowledge the Tritorc team writes for the assistant (table chat_kb_articles), next to what is read from the
// website's CMS.
//
//   article    a page of know-how. Split into chunks and searched with everything else.
//   faq        a question with the exact answer to give. A visitor question that is nearly the same is answered
//              with it directly, without the model.
//   guidance   always in front of the assistant (tone, policies, what to do in certain situations); not searched.
//
// Article and FAQ rows are copied into chat_kb_chunks (source_type 'article') after every change, and the version
// in chat_kb_meta is bumped so every instance reloads its search index. A CMS re-index leaves these rows alone.

const { split } = require('./chatIndexer');

const KINDS = ['article', 'faq', 'guidance'];
const MAX_BODY = { article: 8000, faq: 3000, guidance: 2000 };
const MAX_GUIDANCE_TOTAL = 6000;
const urlOk = (s) => typeof s === 'string' && /^\/[A-Za-z0-9/_\-.#?=&%]*$/.test(s) && s.length <= 400;

// Validates what the dashboard sent. Returns { error } or { values }.
function articleFields(body = {}) {
  const kind = KINDS.includes(body.kind) ? body.kind : null;
  if (!kind) return { error: 'Choose a type: article, question and answer, or guidance.' };
  const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const text = String(body.body ?? '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').trim();
  const title = clean(body.title, 300);
  const question = clean(body.question, 400);
  const locale = /^[a-z]{2}$/.test(String(body.locale || 'en')) ? String(body.locale || 'en') : null;
  const url = clean(body.url, 400);
  const category = clean(body.category, 60) || null;
  if (!locale) return { error: 'The language must be a two-letter code such as en.' };
  if (url && !urlOk(url)) return { error: 'The page must be a path on the website, starting with /, for example /torque-wrenches.' };
  if (kind === 'faq') {
    if (question.length < 5) return { error: 'Write the question.' };
    if (text.length < 5) return { error: 'Write the answer.' };
  } else {
    if (title.length < 3) return { error: 'Give it a title.' };
    if (text.length < 10) return { error: kind === 'guidance' ? 'Write the guidance.' : 'Write the article.' };
  }
  if (text.length > MAX_BODY[kind]) return { error: `That is too long: the limit is ${MAX_BODY[kind]} characters.` };
  return {
    values: {
      kind, locale, category, url: url || null, body: text,
      title: kind === 'faq' ? (title || question).slice(0, 300) : title,
      question: kind === 'faq' ? question : null,
      active: body.active === undefined ? true : !!body.active,
    },
  };
}

function chunksFor(a) {
  const base = { locale: a.locale, source_type: 'article', source_key: `article-${a.id}`, title: a.title, url: a.url || '' };
  if (a.kind === 'faq') return [{ ...base, kind: 'faq', heading: 'FAQ', body: a.question, answer: a.body }];
  return split(a.body).map((part) => ({ ...base, kind: 'page', heading: a.category || 'Article', body: part, answer: null }));
}

// Rebuilds the chunks of every active article and FAQ, and bumps the version. Run after any change.
async function syncArticles(db) {
  const rows = await db('chat_kb_articles').where({ active: true }).whereIn('kind', ['article', 'faq']);
  const chunks = rows.flatMap(chunksFor);
  await db.transaction(async (trx) => {
    await trx('chat_kb_chunks').where({ source_type: 'article' }).del();
    for (let i = 0; i < chunks.length; i += 100) {
      await trx('chat_kb_chunks').insert(chunks.slice(i, i + 100).map((c) => ({
        locale: c.locale, source_type: c.source_type, source_key: c.source_key, kind: c.kind, title: c.title, url: c.url,
        heading: c.heading, body: c.body, answer: c.answer,
      })));
    }
    const row = await trx('chat_kb_meta').where({ key: 'kb_version' }).first();
    const next = String((row ? Number(row.value) || 0 : 0) + 1);
    if (row) await trx('chat_kb_meta').where({ key: 'kb_version' }).update({ value: next, updated_at: trx.fn.now() });
    else await trx('chat_kb_meta').insert({ key: 'kb_version', value: next });
  });
  return { chunks: chunks.length };
}

// The active guidance as one text block for the assistant's instructions, oldest first, capped.
function guidanceText(rows) {
  let out = '';
  for (const r of rows) {
    const entry = `- ${r.title}: ${String(r.body).replace(/\s*\n\s*/g, ' ')}\n`;
    if (out.length + entry.length > MAX_GUIDANCE_TOTAL) break;
    out += entry;
  }
  return out.trim();
}

module.exports = { KINDS, articleFields, chunksFor, syncArticles, guidanceText, urlOk, MAX_GUIDANCE_TOTAL };
