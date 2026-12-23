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
