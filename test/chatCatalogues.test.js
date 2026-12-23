// Tests for loading the converted catalogues into the knowledge base.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const { catalogueChunks, saveCatalogues } = require('../utils/chatCatalogues');
const { saveChunks } = require('../utils/chatIndexer');
const { createKnowledgeBase } = require('../utils/chatSearch');

const quiet = { error() {}, warn() {}, log() {} };
const MD = `---
title: "Tube Tool Catalogue"
source: "Tube Tool Catalogue.pdf"
type: catalogue
pages: 4
---

# Tube Tool Catalogue

## Page 1

### Contents
Tube expanders ... 03
Rolling tools ... 07
Flaring tools ... 09
Cleaning tools ... 11

## Page 2

### Boiler Tube Expanders
Heavy duty expanders for boiler tubes from 25 mm to 90 mm outside diameter. The rolls are hardened and the mandrel is replaceable.

## Page 3

### Specifications
Model | Tube OD | Wall
TE-25 | 25 mm | 2.0 mm
TE-50 | 50 mm | 3.2 mm
TE-90 | 90 mm | 5.0 mm

## Page 4

x
`;

async function setup() {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex);
  await kbMigration.up(knex);
  return knex;
}

test('chunks: one per page, the catalogue and page named, contents and empty pages skipped', () => {
  const chunks = catalogueChunks(MD, 'tube-tool-catalogue');
  assert.deepEqual(chunks.map((c) => c.source_key), ['catalogue-tube-tool-catalogue-p2', 'catalogue-tube-tool-catalogue-p3']);
  assert.equal(chunks[0].title, 'Tube Tool Catalogue');
  assert.equal(chunks[0].heading, 'Page 2: Boiler Tube Expanders');
  assert.equal(chunks[0].url, '');
  assert.match(chunks[1].body, /^Specifications\nModel \| Tube OD \| Wall\nTE-25 \| 25 mm/);
  assert.deepEqual(catalogueChunks('no front matter', 'x'), []);
});

test('the old enquiry address printed in a catalogue becomes response@', () => {
  const md = '---\ntitle: "X"\nsource: "x.pdf"\n---\n## Page 3\n\nTo order write to ENQUIRY@tritorc.com or call 022 - 4126 6025 and ask for the sales team about the tool range.\n';
  const chunks = catalogueChunks(md, 'x');
  assert.equal(chunks.length, 1);
  assert.match(chunks[0].body, /response@tritorc\.com/);
  assert.doesNotMatch(chunks[0].body, /enquiry@/i);
});

test('a long page is split and every part keeps the page heading', () => {
  const para = (n) => `${'word '.repeat(60)}${n}`;
  const md = `---\ntitle: "Big"\nsource: "Big.pdf"\n---\n\n## Page 5\n\n### Part list\n${[1, 2, 3, 4, 5].map(para).join('\n')}\n`;
  const chunks = catalogueChunks(md, 'big');
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.body.startsWith('Part list') && c.heading === 'Page 5: Part list'));
  assert.equal(new Set(chunks.map((c) => c.source_key)).size, chunks.length);
});

test('loading replaces the catalogue rows only, bumps the version, and a CMS re-index leaves them', async () => {
  const knex = await setup();
  try {
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'Product', url: '/p', heading: 'Overview', body: 'cms text', answer: null }]);
    await saveCatalogues(knex, catalogueChunks(MD, 'tube'));
    await saveCatalogues(knex, catalogueChunks(MD, 'tube')); // again: replaced, not doubled
    assert.equal((await knex('chat_kb_chunks').where({ source_type: 'catalogue' })).length, 2);
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'Product', url: '/p', heading: 'Overview', body: 'new cms text', answer: null }]);
    const rows = await knex('chat_kb_chunks').select('source_type', 'body');
    assert.equal(rows.filter((r) => r.source_type === 'catalogue').length, 2);
    assert.equal(rows.filter((r) => r.source_type === 'product').length, 1);
    assert.equal((await knex('chat_kb_meta').where({ key: 'kb_version' }).first()).value, '4');
  } finally { await knex.destroy(); }
});

test('search finds a catalogue page by its content and answers without a link', async () => {
  const knex = await setup();
  try {
    await saveCatalogues(knex, catalogueChunks(MD, 'tube'));
    const kb = createKnowledgeBase({ db: knex, log: quiet });
    const [hit] = await kb.search('expander for 50 mm boiler tube', { locale: 'en' });
    assert.equal(hit.title, 'Tube Tool Catalogue');
    assert.match(hit.heading, /Page 2/);
    assert.equal(hit.url, '');
    const [spec] = await kb.search('TE-50 wall thickness', { locale: 'en' });
    assert.match(spec.text, /TE-50 \| 50 mm \| 3.2 mm/);
  } finally { await knex.destroy(); }
});
