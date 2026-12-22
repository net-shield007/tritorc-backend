// The bot's knowledge: turning CMS records into chunks, saving them safely, and finding the right ones.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const chatMigration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const indexer = require('../utils/chatIndexer');
const { createKnowledgeBase, tokenize } = require('../utils/chatSearch');
const { fakeCms, products, blocks } = require('./fixtures/chatCms');

const quiet = { error() {}, warn() {}, log() {} };

async function setup() {
  const knex = newDb().adapters.createKnex();
  await chatMigration.up(knex);
  await kbMigration.up(knex);
  return knex;
}
const version = async (knex) => (await knex('chat_kb_meta').where({ key: 'kb_version' }).first())?.value;
const indexed = async (get = fakeCms()) => {
  const knex = await setup();
  const result = await indexer.reindex({ db: knex, locales: ['en'], get, log: quiet });
  return { knex, result };
};

test('the knowledge migration runs twice without harm', async () => {
  const knex = await setup();
  await kbMigration.up(knex);
  for (const t of ['chat_kb_chunks', 'chat_kb_meta', 'chat_unanswered']) assert.equal(await knex.schema.hasTable(t), true, t);
  await knex.destroy();
});

test('toText reads rich text blocks, HTML and plain strings, and drops scripts', () => {
  assert.equal(indexer.toText(blocks('One.', 'Two.')), 'One.\nTwo.');
  assert.equal(indexer.toText('<p>Hello <b>there</b></p><script>alert(1)</script>'), 'Hello there');
  assert.equal(indexer.toText('  plain   text '), 'plain text');
  assert.equal(indexer.toText(null), '');
  assert.equal(indexer.toText({ nothing: 1 }), '');
});

test('split keeps chunks under the limit and never loses text', () => {
  const para = 'word '.repeat(100).trim();
  const text = Array.from({ length: 10 }, () => para).join('\n');
  const parts = indexer.split(text, 1200);
  assert.ok(parts.every((p) => p.length <= 1200));
  assert.equal(parts.join('\n').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
  assert.equal(indexer.split('x'.repeat(3000), 1200).length, 3);
});

test('a product becomes overview, features, specifications and one chunk per FAQ, with its page address', () => {
  const chunks = indexer.productChunks(products['torque-wrenches/hydraulic-torque-wrenches-tsl-series'], 'en');
  const by = (h) => chunks.filter((c) => c.heading === h);
  assert.ok(chunks.every((c) => c.url === '/torque-wrenches/hydraulic-torque-wrenches-tsl-series'));
  assert.match(by('Overview')[0].body, /4500 Nm/);
  assert.match(by('Overview')[0].body, /Category: Hydraulic Torque Wrenches/);
  assert.match(by('Features')[0].body, /Square drive: Drives standard impact sockets/);
  assert.match(by('Specifications')[0].body, /Torque range: 112 to 4500 Nm/);
  assert.doesNotMatch(by('Specifications')[0].body, /Empty/, 'a specification with no value is left out');
  const faqs = chunks.filter((c) => c.kind === 'faq');
  assert.equal(faqs.length, 2);
  assert.match(faqs[0].body, /^How do I choose/);
  assert.match(faqs[0].answer, /bolt torquing calculator/);
});

test('a product with no usable address, or no title, is skipped rather than indexed with a bad link', () => {
  assert.deepEqual(indexer.productChunks({ slug: 'x', title: 'X' }, 'en'), []);
  assert.deepEqual(indexer.productChunks({ slug: 'x', primaryCategory: { slug: 'cat' } }, 'en'), []);
  assert.deepEqual(indexer.productChunks({ slug: 'Bad Slug', title: 'X', primaryCategory: { slug: 'cat' } }, 'en'), []);
  assert.equal(indexer.productChunks({ slug: 'x', title: 'X', summary: 's', websitePath: '/a/b' }, 'en')[0].url, '/a/b');
  assert.equal(indexer.productChunks({ slug: 'x', title: 'X', summary: 's' }, 'en', '/cat/x')[0].url, '/cat/x');
});

test('industries and blog posts get their own addresses; blog HTML is stripped and capped', () => {
  const [ind] = indexer.industryChunks({ slug: 'oil', route: '/industries-we-serve/oil', heading: 'Oil', summary: 'S', introParagraphs: ['Intro'], applications: ['A', 'B'] }, 'en');
  assert.equal(ind.url, '/industries-we-serve/oil');
  const blog = indexer.blogChunks({ slug: 'post', title: 'T', description: 'D', content: `<p>${'long '.repeat(5000)}</p>` }, 'en');
  assert.ok(blog.every((c) => c.url === '/blog/post' && !/</.test(c.body)));
  assert.ok(blog.reduce((n, c) => n + c.body.length, 0) < 9500);
  assert.deepEqual(indexer.blogChunks({ slug: '../etc', title: 'T' }, 'en'), []);
});

test('a full run stores every source, bumps the version, and a second run replaces instead of duplicating', async () => {
  const { knex, result } = await indexed();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.problems, []);
  for (const type of ['product', 'category', 'industry', 'blog', 'tool', 'page']) assert.ok(result.counts[type] > 0, type);
  assert.equal(await version(knex), '1');
  const before = Number((await knex('chat_kb_chunks').count('* as n').first()).n);
  await indexer.reindex({ db: knex, locales: ['en'], get: fakeCms(), log: quiet });
  assert.equal(await version(knex), '2');
  assert.equal(Number((await knex('chat_kb_chunks').count('* as n').first()).n), before);
  await knex.destroy();
});

test('one product failing is reported and skipped; everything else is still saved', async () => {
  const { knex, result } = await indexed(fakeCms({ fail: ['/products/tube-expanders'] }));
  assert.equal(result.ok, true);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /product boiler-tube-expanders-t-1000-series.*500/);
  const urls = (await knex('chat_kb_chunks').where({ source_type: 'product' })).map((r) => r.url);
  assert.ok(urls.includes('/torque-wrenches/hydraulic-torque-wrenches-tsl-series'));
  assert.ok(!urls.some((u) => u.includes('tube-expanders')));
  await knex.destroy();
});

test('when the catalogue cannot be read at all, the existing knowledge is kept', async () => {
  const { knex } = await indexed();
  const before = Number((await knex('chat_kb_chunks').count('* as n').first()).n);
  const v = await version(knex);
  const result = await indexer.reindex({ db: knex, locales: ['en'], get: fakeCms({ fail: ['/product-categories'] }), log: quiet });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(' '), /kept the existing content/);
  assert.equal(Number((await knex('chat_kb_chunks').count('* as n').first()).n), before);
  assert.equal(await version(knex), v, 'no new version when nothing changed');
  await knex.destroy();
});

test('a language the CMS has nothing for is left alone while the others are saved', async () => {
  const knex = await setup();
  const result = await indexer.reindex({ db: knex, locales: ['en', 'de'], get: fakeCms({ localesWith: ['en'] }), log: quiet });
  assert.deepEqual(result.locales, ['en']);
  assert.match(result.problems.join(' '), /de: nothing usable/);
  assert.equal(await knex('chat_kb_chunks').where({ locale: 'de' }).first(), undefined);
  await knex.destroy();
});

test('only one run at a time: a held lease makes a second run step aside, an expired one can be taken', async () => {
  const knex = await setup();
  const t0 = new Date('2027-02-01T10:00:00Z');
  assert.equal(await indexer.acquireLease(knex, 'index', 60000, t0), true);
  assert.equal(await indexer.acquireLease(knex, 'index', 60000, new Date(t0.getTime() + 1000)), false);
  const skipped = await indexer.reindex({ db: knex, locales: ['en'], get: fakeCms(), log: quiet, now: () => new Date(t0.getTime() + 1000) });
  assert.equal(skipped.ok, false);
  assert.match(skipped.skipped, /in progress/);
  assert.equal(await indexer.acquireLease(knex, 'index', 60000, new Date(t0.getTime() + 61000)), true);
  await knex.destroy();
});

test('the lease is released after a run, even a failing one', async () => {
  const knex = await setup();
  await indexer.reindex({ db: knex, locales: ['en'], get: async () => { throw new Error('boom'); }, log: quiet });
  const again = await indexer.reindex({ db: knex, locales: ['en'], get: fakeCms(), log: quiet });
  assert.equal(again.ok, true);
  await knex.destroy();
});

test('tokenize keeps model numbers and units whole and folds simple plurals', () => {
  assert.deepEqual(tokenize('Which wrenches fit M36 studs at 1500 Nm?'), ['wrench', 'fit', 'm36', 'stud', '1500', 'nm']);
  assert.deepEqual(tokenize('the of and'), []);
  assert.deepEqual(tokenize('Gewindebolzen 36'), ['gewindebolzen', '36']);
});

test('search puts the right product first, one result per page, with its address', async () => {
  const { knex } = await indexed();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  const wrench = await kb.search('hydraulic torque wrench for 4500 Nm', { locale: 'en' });
  assert.equal(wrench[0].url, '/torque-wrenches/hydraulic-torque-wrenches-tsl-series');
  assert.equal(new Set(wrench.map((r) => r.url)).size, wrench.length, 'no page twice');
  const expanders = (await kb.search('expander for boiler tubes', { locale: 'en' })).map((r) => r.url);
  assert.ok(expanders.slice(0, 2).every((u) => u.startsWith('/tube-expanders')), 'the category and the product, before anything else');
  assert.ok(expanders.includes('/tube-expanders/boiler-tube-expanders-t-1000-series'));
  assert.equal((await kb.search('low clearance flange', { locale: 'en' }))[0].url, '/torque-wrenches/hydraulic-torque-wrenches-thl-series');
  assert.equal((await kb.search('torquing calculator', { locale: 'en' }))[0].url, '/tools/bolt-torquing-calculator');
  assert.equal((await kb.search('refinery shutdown', { locale: 'en' }))[0].url, '/industries-we-serve/oil-gas-refinery');
  assert.equal((await kb.search('wall reduction', { locale: 'en' }))[0].url, '/blog/tube-expansion-formula');
  await knex.destroy();
});

test('search says nothing rather than guessing: unknown words, stop words and empty queries return no results', async () => {
  const { knex } = await indexed();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  assert.deepEqual(await kb.search('zzzz qqqq', { locale: 'en' }), []);
  assert.deepEqual(await kb.search('what is the', { locale: 'en' }), []);
  assert.deepEqual(await kb.search('', { locale: 'en' }), []);
  assert.deepEqual(await kb.search(undefined, { locale: 'en' }), []);
  await knex.destroy();
});

test('a language with no content falls back to English; a variant like en-IN reads as en', async () => {
  const { knex } = await indexed();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  assert.ok((await kb.search('tube expander', { locale: 'de' }))[0].url.startsWith('/tube-expanders'));
  assert.ok((await kb.search('tube expander', { locale: 'en-IN' }))[0].url.startsWith('/tube-expanders'));
  await knex.destroy();
});

test('excerpts are short and a FAQ result carries its answer', async () => {
  const { knex } = await indexed();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  const r = await kb.search('reaction arm', { locale: 'en', excerptChars: 120 });
  assert.ok(r.every((x) => x.text.length <= 125));
  const faq = (await kb.search('does the wrench need a reaction arm', { locale: 'en' })).find((x) => x.kind === 'faq' || /reaction/.test(x.text));
  assert.ok(faq);
  await knex.destroy();
});

test('a re-index is picked up by a running instance on its next check, with no restart', async () => {
  const { knex } = await indexed();
  let clock = 0;
  const kb = createKnowledgeBase({ db: knex, refreshMs: 1000, now: () => clock });
  assert.deepEqual(await kb.search('gearbox', { locale: 'en' }), []);
  await knex('chat_kb_chunks').insert({ locale: 'en', source_type: 'page', source_key: 'g', kind: 'page', title: 'Gearbox', url: '/gearbox', heading: 'x', body: 'A gearbox page.' });
  await knex('chat_kb_meta').where({ key: 'kb_version' }).update({ value: '99' });
  assert.deepEqual(await kb.search('gearbox', { locale: 'en' }), [], 'not re-checked within the refresh window');
  clock = 2000;
  assert.equal((await kb.search('gearbox', { locale: 'en' }))[0].url, '/gearbox');
  await knex.destroy();
});

test('an empty knowledge base answers with no results instead of failing', async () => {
  const knex = await setup();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  assert.deepEqual(await kb.search('torque wrench', { locale: 'en' }), []);
  assert.equal(await kb.matchFaq('how do I choose a wrench', { locale: 'en' }), null);
  await knex.destroy();
});

test('a close FAQ question gets its stored answer; a loose or short one does not', async () => {
  const { knex } = await indexed();
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  const exact = await kb.matchFaq('How do I choose the right hydraulic torque wrench for my bolt size?', { locale: 'en' });
  assert.match(exact.answer, /bolt torquing calculator/);
  assert.equal(exact.url, '/torque-wrenches/hydraulic-torque-wrenches-tsl-series');
  assert.ok(await kb.matchFaq('which hydraulic torque wrench should I choose for my bolt size', { locale: 'en' }));
  assert.ok(await kb.matchFaq('Does the wrench need a reaction arm?', { locale: 'en' }));
  assert.equal(await kb.matchFaq('what torque does the TSL series deliver', { locale: 'en' }), null);
  assert.equal(await kb.matchFaq('torque wrench', { locale: 'en' }), null, 'two words is not a question');
  assert.equal(await kb.matchFaq('How much is a hydraulic torque wrench?', { locale: 'en' }), null, 'a price question must not be answered by a how-to FAQ');
  await knex.destroy();
});
