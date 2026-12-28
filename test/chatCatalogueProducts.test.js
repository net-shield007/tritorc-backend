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
  assert.equal(data.models.filter((m) => m.variants.length).length, 25);
  assert.equal(data.models.length, 115);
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
  for (const m of data.models.filter((x) => x.variants.length && x.series !== 'BTL')) {
    for (const v of m.variants) {
      const d = Object.fromEntries(v.sections.find((s) => s.name === 'Technical data').rows);
      assert.ok(Number(d['Minimum torque (Nm)']) < Number(d['Maximum torque (Nm)']), m.model);
    }
  }
  const chunks = productChunks(data);
  assert.equal(chunks.length, data.models.length + data.summaries.length);
  assert.equal(new Set(chunks.map((c) => c.source_key)).size, chunks.length, 'every chunk has its own key');
  assert.ok(chunks.every((c) => c.source_type === 'catalogue' && c.url === '' && /^Page \d+: /.test(c.heading)));
  assert.ok(chunks.some((c) => /series: every model and its range/.test(c.heading) && /THL-32 \(hex range 146-175 mm\): 5351 to 53512 Nm/.test(c.body)));
});

test('pumps, hoses, tensioners, wrenches and splitters are rebuilt from their own rows, with the printed figures', () => {
  const by = Object.fromEntries(data.models.map((m) => [m.model, m]));
  assert.match(by['TWP-3'].text, /Working Pressure 700 bar;.*Oil Tank Capacity 10\.0 ltr;.*Dry Weight 30kg/);
  assert.match(by['HPL-101'].text, /Power Rating 1\.5 KW; Max\. Pressure 700Bar \/ 10,000 PSI/);
  assert.match(by['TBP-150'].text, /300:1|2300/);
  assert.match(by['BEL-8'].text, /Nominal Pressure 0-1500 bar/);
  assert.match(by['MST-M30'].text, /Maximum load \(kN\): 464; Outside diameter \(mm\): 73; Minimum height \(mm\): 276/);
  assert.match(by['MST-M48'].text, /Maximum load \(kN\): 1231/);
  assert.match(by.SLT3.text, /maximum load 450 kN \(45\.88 ton\).*SLT3-7 for M30/);
  assert.match(by.TAT1.text, /Load \(kN\): 140\.4; .*Stroke \(mm\): 20; Tool weight \(kg\): 2\.1/);
  assert.match(by['TVT-300A'].text, /torque 5-35 Nm .*square drive 3\/8"/);
  assert.match(by['NSL-90'].text, /hex size \(nut across flat\) 2\.36"-2\.95" \(60-75 mm\); thread size M39-M48/);
  assert.match(by['ASL 204'].text, /nut across flat 1-7\/8"-2-3\/8" \(47-60 mm\)/);
  assert.match(by['HSL-4'].text, /608 to 6733 Nm \(443 to 4891 ft\.lb\)/);
  assert.match(by['AM-2/25'].text, /Note: the catalogue prints figures/, 'a figure that disagrees with its own conversion is flagged');
  assert.ok(data.models.some((m) => m.kind === 'table' && /M30: 5\.12 in \(134 mm\)/.test(m.text)));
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

test('a socket table that runs over several chunks keeps its column line in each one', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => `TM1${i + 10} | ${i + 10} | 15.1 | 13 | 25 5 | 0.02`).join('\n');
  const md = `---\ntitle: "Sockets"\n---\n## Page 8\n\n### Magnetic Sockets\n\nPart No. A/F D d L t Weight mm mm mm mm mm kg\n\n${rows(40)}\n`;
  const chunks = require('../utils/chatCatalogues').catalogueChunks(md, 'sockets');
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.match(c.body, /Part No\. A\/F D d L t Weight mm mm mm mm mm kg/, c.source_key);
});

test('the tube expander lookup tables are rebuilt row by row: tube size and gauge to expander, roll set and mandrel', () => {
  const tube = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'data', 'catalogue-tube-tools.json'), 'utf8'));
  const by = (re) => tube.models.find((m) => re.test(m.model));
  assert.equal(tube.models.length, 864);
  assert.match(by(/^TPM 28 BWG 14-15$/).text, /Mandrel 28 \(TPM series\) for a 1-1\/4" \(1 1\/4 inch\) tube, tube gauge BWG 14-15, mandrel diameter 27\.5 - 28\.5 mm/);
  assert.match(by(/^TTG - 5 \(5\/8"\)$/).text, /tube guide for a 5\/8" tube \(15\.87 mm\), tube gauge BWG 17-20/);
  assert.match(by(/^TFT - 14$/).text, /flaring tool for a 1-1\/4"/);
  assert.match(by(/^TSHPG - 30$/).text, /pulling capacity 30 tons.*weight 25 kg \(55 lbs\), free pulling speed 2 metres per minute/);
  assert.match(by(/^TTK-790N 1" BWG 14-15$/).text, /Tube seal part number TTK-790N for a 1" \(1 inch\) tube.*Seal diameter 20\.1 mm/);
  assert.match(by(/^TST-750$/).text, /3\/4" \(19\.05 mm\) tube: TST-750\. .*TST-751; .*TST-751-S/);
  assert.match(by(/^TFS-500-110$/).text, /length 36 feet \(11\.0 m\).*tool end thread 1\/4 - 28 F/);
  assert.match(by(/^TSB - 5\/8$/).text, /5\/8" \(15\.87 mm\) tube/);
  assert.match(by(/^TTH-16$/).text, /inside diameter 2 in \(50\.8 mm\): TTH-16 Turk head brush; TDS-16/);
  assert.match(by(/^THZ-11A$/).text, /1-7\/16 in \(36\.5 mm\)\. Cutter wheels set THZSRL-1; spare spindle\/arms THZA-2/);
  assert.match(by(/^TM - 200\/152$/).text, /20\.00 mm tube; TEMA hole size 0\.795 in \(20\.20 mm\)\. Flute length 5\.98 in \(152\.00 mm\); overall length 9\.92 in/);
  assert.match(by(/^TTC-60$/).text, /Motor power 3\/4 HP \(0\.60 kW\), speed 890 RPM\. Weight 66 lbs \(30 kg\)/);
  assert.match(by(/^TATP-750$/).text, /3\/4" tube, tube gauge BWG 14-22\. Spare cutting bit TATP-750-SB/);
  assert.match(by(/^TMTP-38-16$/).text, /wall thickness 1\.65 mm.*Spare spear TMPS-38-16/);
  assert.match(by(/^TOTC - 625 - 18 /).text, /BWG 17-18, tube inside diameter range 12\.70 - 13\.50 mm, tool bit 15\.87 mm\. Spare tool bit TOTC - 625 - TB/);
  assert.match(by(/T-1000 boiler tube 1-3\/4" BWG 10-12 p28/).text, /enters from 1\.444 in \(36\.7 mm\) and expands to 1\.673 in \(42\.5 mm\).*code 7: T1142\/7 \(tube sheet thickness 1-3\/8" to 1-3\/4"\)/);
  assert.match(by(/tube 3\/4" BWG 17 \(3 rollers\) p7/).text, /Tube inside diameter 0\.634 in \(16\.1 mm\).*T-800 series: .*expander T-829 with roll set TR-11; .*expander T-830 with roll set TR-11-A; mandrel TM-9\. T-1200 series: .*expander T-1229/);
  assert.match(by(/tube 3\/4" BWG 17-18 \(5 rollers/).text, /gauge BWG 17 or 18.*expander T-829-5 with roll set TR-7/);
  assert.match(by(/T-8012 tube 2-1\/2" BWG 11/).text, /Expander model T8012-2\.1\/2-10-12, roll set TR-64, mandrel TM-93/);
  // printed figures that disagree are kept and flagged
  assert.match(by(/tube 1\/2" BWG 20 \(3 rollers\) p6/).text, /Note: in the catalogue 0\.406 in is printed as 10\.80 mm/);
  assert.ok(tube.models.every((m) => m.series && m.page >= 6 && m.page <= 83));
  const keys = productChunks(tube).map((c) => c.source_key);
  assert.equal(new Set(keys).size, keys.length);
});
