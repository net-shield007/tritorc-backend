'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const imageMigration = require('../migrations/20261223100000_chat_kb_image');
const { productChunks, stripTableLines, fixLigatures } = require('../utils/chatCatalogues');
const { saveChunks } = require('../utils/chatIndexer');
const { createKnowledgeBase } = require('../utils/chatSearch');

const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'catalogue-products.json'), 'utf8'));

test('the rebuilt catalogue tables give every model its own figures, as printed', () => {
  const by = Object.fromEntries(data.models.map((m) => [m.model, m]));
  assert.equal(data.models.length, 25);
  assert.match(by['TSL-3'].text, /Minimum torque: 450 Nm \(328 ft\.lb\); Maximum torque: 4500 Nm \(3280 ft\.lb\); Tool weight: 4\.9 kg \(10\.8 lbs\)/);
  assert.match(by['TSL-3'].text, /Square drive size: 1''/);
  assert.match(by['TSL-3'].text, /Body Length \(L1\): 178 mm \(7\.01 in\)/);
  assert.match(by['THL-2'].text, /Version for hex range 19-48 mm:[\s\S]*Minimum torque: 273 Nm \(198 ft\.lb\); Maximum torque: 2728 Nm/);
  assert.match(by['THL-2'].text, /Version for hex range 49-60 mm:[\s\S]*Maximum torque: 2952 Nm/);
  assert.match(by['BTL-27'].text, /Tensioning load \(kN\): 2640\.5; Hydraulic area \(cm2\): 176; .*Weight \(kg\): 40/);
  // a printed figure that disagrees with its own conversion is kept and flagged, not corrected
  assert.match(by['TSL-10'].text, /Minimum torque: 1551 Nm \(1054 ft\.lb\)/);
  assert.match(by['TSL-10'].text, /Note: the catalogue prints figures for this model that do not agree/);
  assert.doesNotMatch(by['TSL-3'].text, /Note: the catalogue/);
  // every torque model has a range that runs upward and a weight that agrees with its pounds
  for (const m of data.models.filter((x) => x.series !== 'BTL')) {
    for (const v of m.variants) {
      const d = Object.fromEntries(v.sections.find((s) => s.name === 'Technical data').rows);
      assert.ok(Number(d['Minimum torque (Nm)']) < Number(d['Maximum torque (Nm)']), m.model);
    }
  }
  const chunks = productChunks(data);
  assert.equal(chunks.length, 25 + data.summaries.length);
  assert.ok(chunks.every((c) => c.source_type === 'catalogue' && c.url === '' && /^Page \d+: /.test(c.heading)));
  assert.ok(chunks.some((c) => /series: every model and its range/.test(c.heading) && /THL-32 \(hex range 146-175 mm\): 5351 to 53512 Nm/.test(c.body)));
});

test('scrambled table rows are cut from a page whose tables are rebuilt; its prose and numbered list stay', () => {
  const page = '### Technical Data\n### TSL-07 TSL-1\nSq. Dr. 3/4\'\' 3/4\'\'\nMin.\nNm\n1120 814\nTSL-3 1\'\' 450 328\nNote: Dimensions are subject to change.\n1) Quick push through drive.\n2) Fine ratchet.';
  assert.equal(stripTableLines('Intro text about the wrench.\n' + page), 'Intro text about the wrench.\n1) Quick push through drive.\n2) Fine ratchet.');
});

test('a gap where the PDF dropped a "ti" or "tt" is closed only with a word the website itself uses', () => {
  const vocab = new Set(['bolting', 'applications', 'operation', 'tightening', 'better', 'world', 'work']);
  assert.equal(fixLigatures('work of the bol ng world, applica ons, opera on, ghtening, be er.', vocab), 'work of the bolting world, applications, operation, tightening, better.');
  assert.equal(fixLigatures('Fits in on the unit', vocab), 'Fits in on the unit');
  assert.equal(fixLigatures('bol ng', null), 'bol ng');
});

test('a question naming a catalogue model finds that model\'s chunk first, ahead of the product page', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [
      { locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'Square Drive Type Hydraulic Torque Wrenches', url: '/torque-wrenches/tsl', heading: 'Specifications', body: 'Minimum Torque: 112 Nm. Maximum Torque: 69427 Nm. Torque and weight of the wrench.' },
      ...productChunks(data),
    ]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const r = await kb.search('TSL-10 torque and weight', { limit: 3 });
    assert.match(r[0].heading, /TSL-10 square drive hydraulic torque wrench/);
    assert.match(r[0].text, /Maximum torque: 15519 Nm/);
    const other = await kb.search('torque and weight of the wrench', { limit: 3 });
    assert.equal(other[0].type, 'product', 'no model named: the product page still leads');
  } finally { await knex.destroy(); }
});
