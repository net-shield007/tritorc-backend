// Product pictures: the CMS hero image is kept only from the website's own media, travels with the search result, and the
// bot turns the pages its reply links to into picture cards.
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const migration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const imageMigration = require('../migrations/20261223100000_chat_kb_image');
const { imageOk } = require('../utils/chatMedia');
const { saveChunks, collectChunks } = require('../utils/chatIndexer');
const { createKnowledgeBase } = require('../utils/chatSearch');
const { createScriptedBot } = require('../utils/chatScriptedBot');

const IMG = 'https://tritorc-strapi-media-prod-140732842400-ap-south-1.s3.ap-south-1.amazonaws.com/uploads/image_1_d2b9d1ef36.png';

test('only the website media host is accepted as a picture address', () => {
  assert.equal(imageOk(IMG), IMG);
  assert.equal(imageOk('https://cms.tritorc.com/uploads/a.png'), 'https://cms.tritorc.com/uploads/a.png');
  for (const bad of ['http://cms.tritorc.com/a.png', 'https://evil.example.com/a.png', 'https://tritorc.com.evil.io/a.png', 'javascript:alert(1)', '', null, undefined, 'https://cms.tritorc.com/' + 'a'.repeat(600)]) assert.equal(imageOk(bad), null, String(bad));
});

test('the indexer reads the hero image of a product and a category; a foreign image is dropped', async () => {
  const get = async (path) => {
    if (path === '/product-categories') return [{ slug: 'torque-wrenches' }];
    if (path.startsWith('/product-categories/')) return { slug: 'torque-wrenches', title: 'Torque Wrenches', summary: 'Hydraulic torque wrenches for bolting.', hero: { primaryImage: { url: IMG } }, products: [{ product: { slug: 'tsl', title: 'TSL' } }] };
    if (path.startsWith('/products/')) return { slug: 'tsl', title: 'TSL Series', summary: 'Square drive torque wrench.', primaryCategory: { slug: 'torque-wrenches', title: 'Torque Wrenches' }, hero: { primaryImage: { url: 'https://evil.example.com/x.png' } } };
    return [];
  };
  const { chunks } = await collectChunks({ get, locale: 'en', log: { error() {} } });
  assert.equal(chunks.find((c) => c.source_type === 'category').image, IMG);
  assert.equal(chunks.find((c) => c.source_type === 'product').image, null);
});

test('a picture saved with a chunk comes back in the search result, and the scripted bot makes a card from it', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'category', source_key: 'c1', kind: 'page', title: 'Torque Wrenches', url: '/torque-wrenches', heading: 'Overview', body: 'Hydraulic torque wrenches deliver accurate torque for critical bolting.', image: IMG }]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const [hit] = await kb.search('hydraulic torque wrenches');
    assert.equal(hit.image, IMG);
    const out = await createScriptedBot({ kb })({ session: {}, text: 'tell me about hydraulic torque wrenches' });
    assert.deepEqual(out.cards, [{ title: 'Torque Wrenches', url: '/torque-wrenches', image: IMG }]);
  } finally { await knex.destroy(); }
});

test('search still works on a database that has no image column yet', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'page', source_key: 'p1', kind: 'page', title: 'Contact', url: '/contact-us', heading: 'x', body: 'Contact the Tritorc team about torque wrenches.' }]);
    const [hit] = await createKnowledgeBase({ db: knex, log: { error() {} } }).search('contact torque');
    assert.equal(hit.url, '/contact-us');
    assert.equal(hit.image, undefined);
  } finally { await knex.destroy(); }
});

test('a team article about a service shows that service page\'s picture, and every picture in the map is the website\'s own', async () => {
  const map = require('../utils/data/chat-service-images.json');
  assert.ok(Object.keys(map).length >= 20);
  for (const [route, img] of Object.entries(map)) { assert.match(route, /^\/services\//); assert.equal(imageOk(img.image), img.image, route); assert.ok(img.name.length > 3, route); }
  const route = '/services/tool-dry-rental';
  assert.ok(map[route]);
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'article', source_key: 'article-1', kind: 'faq', title: 'Do you rent or hire out tools for a week or longer?', url: route, heading: 'FAQ', body: 'Do you rent or hire out tools for a week or longer?', answer: 'Yes. Our tool dry rental lets you hire calibrated tools and run them with your own team.' }]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const out = await createScriptedBot({ kb })({ session: {}, text: 'can I hire a torque wrench for a week' });
    assert.match(out.text, /dry rental/);
    assert.deepEqual(out.cards, [{ title: 'Tool dry rental', url: route, image: map[route].image }]);
    assert.doesNotMatch(out.text, /You may also like/);
  } finally { await knex.destroy(); }
});

test('a model number found only in a catalogue is answered from it, with the pages and service that go with it and no promise of a document we lack', async () => {
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    const rows = [
      { locale: 'en', source_type: 'catalogue', source_key: 'cat-15', kind: 'page', title: 'Bolting Catalogue', url: '', heading: 'Page 15: Hydraulic Torqueing Electric Power Pack', body: 'Hydraulic Torqueing Electric Power Pack\nModel: HPL-101\nPLC Controlled Power Pack Operations\nOil Cooler\nTECHNICAL DATA Drive Type Power Rating Max. Pressure Flow Rate\nCapacity\nElectric 1.5 KW 700Bar / 10,000 PSI 9.7LPM @ 70Bar 6 Ltr.\nAdvantages of Full Automatic Tritorc Power Packs\n1. Fully automatic' },
      { locale: 'en', source_type: 'blog', source_key: 'b1', kind: 'page', title: 'A Guide to Hydraulic Torqueing and Tensioning Powerpack', url: '/blog/powerpack', heading: 'Article', body: 'A hydraulic powerpack powers hydraulic torque wrenches, while a hydraulic tensioner pump drives bolt tensioners. Wiring diagram of a pump panel is covered by the electrician.' },
      { locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'Pneumatic Driven Torqueing Pumps', url: '/torque-wrenches/pneumatic-pump', heading: 'Overview', body: 'Pneumatic driven torqueing pump for hydraulic torque wrenches and electric power pack duty.', image: IMG },
      { locale: 'en', source_type: 'product', source_key: 'p2', kind: 'page', title: 'Continuous Hydraulic Tube Pulling System', url: '/tube-removal-tools/pulling', heading: 'Overview', body: 'Hydraulic tube pulling system for heat exchanger tubes.', image: IMG },
      { locale: 'en', source_type: 'article', source_key: 'article-9', kind: 'page', title: 'Service: Tool repair', url: '/services/tool-calibration', heading: 'Services', body: 'Tool repair, a Tritorc service. Repair of hydraulic torque wrenches, bolt tensioners and hydraulic power packs, electric power pack faults diagnosed and tested.' },
    ];
    await saveChunks(knex, ['en'], rows);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const out = await createScriptedBot({ kb })({ session: {}, text: 'We need hydraulic power pack, model -HPL-101, pump panel wiring diagram' });
    assert.match(out.text, /\*\*Hydraulic Torqueing Electric Power Pack\*\*/);
    assert.match(out.text, /Model: HPL-101/);
    assert.match(out.text, /Technical data: Electric 1\.5 KW 700Bar/);
    assert.match(out.text, /do not have the wiring diagram .* response@tritorc\.com/);
    assert.doesNotMatch(out.text, /Advantages|A Guide to Hydraulic/);
    assert.match(out.text, /\[Pneumatic Driven Torqueing Pumps\]\(\/torque-wrenches\/pneumatic-pump\)/);
    assert.doesNotMatch(out.text, /Tube Pulling/, 'a product that shares nothing with the model is not suggested');
    assert.match(out.text, /\[Tool repair\]\(\/services\/tool-calibration\)/);
    assert.deepEqual(out.cards.map((c) => c.url), ['/torque-wrenches/pneumatic-pump', '/services/tool-calibration']);
  } finally { await knex.destroy(); }
});

test('pages the live site does not have, or has under another name, are left out of the search', async () => {
  const dead = require('../utils/data/chat-dead-links.json');
  assert.ok(dead.includes('/non-sparking-tools/non-sparking-flat-half-round-filess'));
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [
      { locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'TBP-150 Air-Driven Tensioning Pump', url: '/non-sparking-tools/non-sparking-flat-half-round-filess', heading: 'Overview', body: 'Electric torque pump TWE-3.', image: IMG },
      { locale: 'en', source_type: 'product', source_key: 'p2', kind: 'page', title: 'TWE Pump Alternative', url: '/torque-wrenches/twe', heading: 'Overview', body: 'Electric torque pump.', image: IMG },
    ]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    assert.deepEqual((await kb.search('electric torque pump')).map((r) => r.url), ['/torque-wrenches/twe']);
  } finally { await knex.destroy(); }
});

test('a team article links only to a page reachable from the main website', async () => {
  const reach = require('../utils/data/chat-reachable-pages.json');
  assert.ok(reach.includes('/') && reach.includes('/contact-us') && reach.length > 100);
  assert.ok(!reach.includes('/services/tool-repair'), 'a page nothing on the site links to');
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [
      { locale: 'en', source_type: 'article', source_key: 'article-1', kind: 'page', title: 'Service: Tool repair', url: '/services/tool-repair', heading: 'Services', body: 'Tool repair of hydraulic torque wrenches and power packs.' },
      { locale: 'en', source_type: 'article', source_key: 'article-2', kind: 'page', title: 'Service: Tool calibration', url: '/services/tool-calibration', heading: 'Services', body: 'Tool calibration of hydraulic torque wrenches and power packs.' },
    ]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const found = Object.fromEntries((await kb.search('tool hydraulic torque wrenches power packs', { limit: 5 })).map((r) => [r.title, r.url]));
    assert.equal(found['Service: Tool repair'], '', 'the text stays, the link goes');
    assert.equal(found['Service: Tool calibration'], '/services/tool-calibration');
  } finally { await knex.destroy(); }
});

test('every product answer links its page and ends with follow-up questions taken from the team entry for that kind of product', async () => {
  const { pageAddress } = require('../utils/chatMedia');
  assert.equal(pageAddress('/non-sparking-tools/twe-3-electric-torque-pump'), '/Hydraulic-Torque-and-Tension-Pumps/TWE-3-Electric-Torque-Pump');
  assert.equal(pageAddress('/torque-wrenches'), '/torque-wrenches');
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [
      { locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'TBP-150 Bolt Tensioner Pump', url: '/torque-wrenches/tbp-150-bolt-tensioner-pump', heading: 'Overview', body: 'The TBP150 pneumatic bolt tensioner pump couples a compact air-driven hydraulic system with remote control.', image: IMG },
      { locale: 'en', source_type: 'product', source_key: 'p1', kind: 'page', title: 'TBP-150 Bolt Tensioner Pump', url: '/torque-wrenches/tbp-150-bolt-tensioner-pump', heading: 'FAQ', body: 'What warranty does the TBP-150 pump carry? Twelve months on the TBP-150 pump.', image: IMG },
      { locale: 'en', source_type: 'article', source_key: 'article-5', kind: 'page', title: 'What to ask for: Hydraulic torque and tension pumps and power packs', url: '/Hydraulic-Torque-and-Tension-Pumps', heading: 'Questions to ask', body: 'What the Tritorc team needs to know to quote for pumps:\n1. Which tool the pump will drive\n2. What pressure range you need\n3. Power: electric or air-driven\n4. Where it will be used' },
    ]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    assert.deepEqual(await kb.questionsFor('TBP-150 Bolt Tensioner Pump'), ['Which tool the pump will drive', 'What pressure range you need', 'Power: electric or air-driven']);
    assert.deepEqual(await kb.questionsFor('Spanner set'), []);
    assert.equal(await kb.overviewFor('/torque-wrenches/tbp-150-bolt-tensioner-pump'), 'The TBP150 pneumatic bolt tensioner pump couples a compact air-driven hydraulic system with remote control.');
    const out = await createScriptedBot({ kb })({ session: {}, text: 'tell me about the TBP-150 pump' });
    assert.match(out.text, /\[TBP-150 Bolt Tensioner Pump\]\(\/torque-wrenches\/tbp-150-bolt-tensioner-pump\)/);
    assert.match(out.text, /compact air-driven hydraulic system/, 'the overview, not the warranty FAQ');
    assert.match(out.text, /To recommend the right one, please tell me:\n- Which tool the pump will drive\n- What pressure range you need\n- Power: electric or air-driven$/);
  } finally { await knex.destroy(); }
});

test('a tensioning load in kN is matched to the series whose range covers it, asking only for what is still missing', async () => {
  const { tensionersCovering } = require('../utils/chatSearch');
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    const spec = (key, title, url, body) => ({ locale: 'en', source_type: 'product', source_key: key, kind: 'page', title, url, heading: 'Specifications', body, image: IMG });
    await saveChunks(knex, ['en'], [
      spec('t1', 'Top Side Hydraulic Bolt Tensioners', '/bolt-tensioners/btl', 'Minimum Tensioning Load: 234.4 KN\nMaximum Tensioning Load: 5406 KN\nMaximum Rated Pressure: 1500 Bar | 21555 PSI'),
      spec('t2', 'Multi Stage Hydraulic Bolt Tensioners', '/bolt-tensioners/mst', 'Minimum Tensioning Load Range: 464 KN\nMaximum Tensioning Load Range: 1231 KN\nMaximum Rated Pressure: 1350 Bar (19575 PSI)\nMinimum Bolt Size Serviced: M 27 | 1.⅛ Inches\nMaximum Bolt Size Serviced: M 64 | 2.5 Inches'),
      spec('t3', 'Spring Return Hydraulic Bolt Tensioner', '/bolt-tensioners/slt', 'Minimum Tensioning Load Range: 160 KN\nMaximum Tensioning Load Range: 3200 KN'),
      { locale: 'en', source_type: 'blog', source_key: 'b1', kind: 'page', title: 'Difference Between Regular Sockets and Impact Sockets', url: '/blog/sockets', heading: 'Article', body: 'Nut across flat size and torque applied decide the socket.' },
      { locale: 'en', source_type: 'article', source_key: 'article-1', kind: 'page', title: 'What to ask for: Bolt tensioners', url: '/bolt-tensioners', heading: 'Questions to ask', body: 'What the team needs:\n1. Nut across flat size\n2. Bolt or stud size\n3. Tensioning force required\n4. Number of bolts' },
    ]);
    const kb = createKnowledgeBase({ db: knex, log: { error() {} } });
    const series = await kb.tensionerSeries();
    assert.equal(series.length, 3);
    assert.deepEqual(tensionersCovering(series, 514).map((s) => s.url), ['/bolt-tensioners/slt', '/bolt-tensioners/mst', '/bolt-tensioners/btl']);
    assert.deepEqual(tensionersCovering(series, 5000).map((s) => s.url), ['/bolt-tensioners/btl']);
    assert.deepEqual(tensionersCovering(series, 50), []);
    const out = await createScriptedBot({ kb })({ session: {}, text: 'Nut across flat is 46 mm and I need 514 Kn pulling force' });
    assert.match(out.text, /514 kN is within the load range/);
    assert.match(out.text, /\[Multi Stage Hydraulic Bolt Tensioners\]\(\/bolt-tensioners\/mst\): 464 to 1,231 kN, up to 1,350 bar, bolts M27 to M64/);
    assert.match(out.text, /I have noted your nut size/);
    assert.match(out.text, /- Bolt or stud size\n- Number of bolts$/);
    assert.doesNotMatch(out.text, /across flat size\n|Tensioning force required|Sockets/);
    assert.equal(out.cards.length, 3);
    assert.equal(out.askResolved, false);
  } finally { await knex.destroy(); }
});

test('a nut or bolt size is answered from the size table (the socket equals the nut across flat), and a load with a nut size still gets the tensioners', async () => {
  const { lookupNut } = require('../utils/chatNutSizes');
  assert.equal(lookupNut('nut across flat for M30').nuts[0].nut, '46 mm');
  assert.equal(lookupNut('socket for 46 mm nut').nuts[0].bolt, 'M30');
  assert.equal(lookupNut('socket for a 1 inch stud').nuts[0].nut, '1-5/8"');
  assert.equal(lookupNut('1-1/8" stud nut').nuts[0].nut, '1-13/16"');
  assert.deepEqual(lookupNut('47 mm nut').nuts, []);
  assert.equal(lookupNut('M12 nut').nuts.length, 0);
  assert.equal(lookupNut('hello'), null);
  const knex = newDb().adapters.createKnex();
  await migration.up(knex); await kbMigration.up(knex); await imageMigration.up(knex);
  try {
    await saveChunks(knex, ['en'], [{ locale: 'en', source_type: 'product', source_key: 't3', kind: 'page', title: 'Spring Return Hydraulic Bolt Tensioner', url: '/bolt-tensioners/slt', heading: 'Specifications', body: 'Minimum Tensioning Load Range: 160 KN\nMaximum Tensioning Load Range: 3200 KN', image: IMG }]);
    const bot = createScriptedBot({ kb: createKnowledgeBase({ db: knex, log: { error() {} } }) });
    const a = await bot({ session: {}, text: 'what socket do I need for a 46 mm nut' });
    assert.match(a.text, /M30 bolt or stud, and takes a 46 mm socket/);
    assert.match(a.text, /socket across flat size equals the nut/);
    const b = await bot({ session: {}, text: 'Nut across flat is 46 mm and I need 514 Kn pulling force' });
    assert.match(b.text, /514 kN is within the load range/);
  } finally { await knex.destroy(); }
});
