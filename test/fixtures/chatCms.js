// A small stand-in for the CMS, shaped like its real responses (checked against the local copy of the live
// content): categories list and detail, product detail with rich-text blocks, specifications, features and FAQs,
// industry pages and blog posts. The wording is test data, not Tritorc's real copy.
const blocks = (...paras) => paras.map((t) => ({ type: 'paragraph', children: [{ type: 'text', text: t }] }));

const products = {
  'torque-wrenches/hydraulic-torque-wrenches-tsl-series': {
    recordKey: 'product-hydraulic-torque-wrenches-tsl-series', slug: 'hydraulic-torque-wrenches-tsl-series',
    title: 'TSL Series Hydraulic Torque Wrench', summary: 'Square drive hydraulic torque wrench for tightening and loosening large flange bolts up to 4500 Nm.',
    description: blocks('The TSL series is a square drive hydraulic torque wrench for flange bolting in refineries and pipelines.', 'It is used with a hydraulic pump and reaction arm.'),
    primaryCategory: { slug: 'torque-wrenches', title: 'Hydraulic Torque Wrenches' },
    features: [{ title: 'Square drive', copy: 'Drives standard impact sockets for fast changeovers.' }, { title: null, copy: 'Compact reaction arm for tight flange spaces.' }],
    specifications: [
      { label: 'Torque range', displayValue: '112 to 4500 Nm' },
      { label: 'Drive', displayValue: '3/4 in to 1.1/2 in square' },
      { label: 'Empty', displayValue: null, metricValue: null },
    ],
    faqs: [
      { question: 'How do I choose the right hydraulic torque wrench for my bolt size?', answer: blocks('Choose by the torque your bolt needs and the space around the flange. Use the bolt torquing calculator, then confirm with Tritorc engineers.') },
      { question: 'Does the wrench need a reaction arm?', answer: blocks('Yes. A reaction arm transfers the reaction force to a fixed point such as a neighbouring nut.') },
    ],
  },
  'torque-wrenches/hydraulic-torque-wrenches-thl-series': {
    recordKey: 'product-hydraulic-torque-wrenches-thl-series', slug: 'hydraulic-torque-wrenches-thl-series',
    title: 'THL Series Low Profile Hydraulic Torque Wrench', summary: 'Low profile hex cassette hydraulic wrench for tight clearance bolting.',
    description: blocks('The THL series uses interchangeable hex cassettes and suits flanges with little clearance.'),
    primaryCategory: { slug: 'torque-wrenches', title: 'Hydraulic Torque Wrenches' },
    features: [], specifications: [{ label: 'Torque range', displayValue: '273 to 2728 Nm' }], faqs: [],
  },
  'tube-expanders/boiler-tube-expanders-t-1000-series': {
    recordKey: 'product-boiler-tube-expanders-t-1000-series', slug: 'boiler-tube-expanders-t-1000-series',
    title: 'T-1000 Series Boiler Tube Expander', summary: 'Optimised for restricted-access applications, with consistent expansion from 1 to 4.5 inch diameter.',
    description: blocks('Expands boiler and heat exchanger tubes into the tube sheet with repeatable results.'),
    primaryCategory: { slug: 'tube-expanders', title: 'Tube Expanders' },
    features: [{ title: 'Repeatable expansion', copy: 'Controlled wall contact without thinning the tube.' }],
    specifications: [{ label: 'Tube diameter', displayValue: '25.4 to 114.3 mm | 1 to 4.5 inches' }], faqs: [],
  },
};

const categories = {
  'torque-wrenches': { recordKey: 'category-torque-wrenches', slug: 'torque-wrenches', title: 'Hydraulic Torque Wrenches', summary: 'Hydraulic torque wrenches for controlled flange bolting.', body: 'Square drive and low profile hydraulic torque wrenches.', features: [],
    products: [{ key: 'm1', product: { slug: 'hydraulic-torque-wrenches-tsl-series' } }, { key: 'm2', product: { slug: 'hydraulic-torque-wrenches-thl-series' } }] },
  'tube-expanders': { recordKey: 'category-tube-expanders', slug: 'tube-expanders', title: 'Tube Expanders', summary: 'Expanders for boiler and heat exchanger tubes.', body: '', features: [],
    products: [{ key: 'm1', product: { slug: 'boiler-tube-expanders-t-1000-series' } }] },
};

const industries = [
  { slug: 'oil-gas-refinery', route: '/industries-we-serve/oil-gas-refinery', heading: 'Oil and Gas Refineries', summary: 'Bolting, machining and tube tools for refinery shutdowns.', introParagraphs: ['Refineries rely on controlled bolting during turnarounds.'], applications: ['Flange tightening', 'Heat exchanger retubing'], equipment: [] },
];

const blogs = [
  { slug: 'tube-expansion-formula', title: 'Tube expansion formula explained', description: 'How wall reduction is calculated for rolled tube joints.', content: '<h2>Wall reduction</h2><p>Wall reduction is the thinning of the tube wall after rolling, as a percentage.</p><script>alert(1)</script>' },
];

// get(path, locale) like createCmsReader's. `fail` lists paths that should throw.
function fakeCms({ fail = [], localesWith = ['en'] } = {}) {
  const calls = [];
  const get = async (path, locale) => {
    calls.push(`${locale} ${path}`);
    if (fail.some((f) => path.startsWith(f))) throw new Error(`CMS ${path} answered 500`);
    if (!localesWith.includes(locale)) return [];
    if (path === '/product-categories') return Object.values(categories).map((c) => ({ slug: c.slug, title: c.title }));
    let m = /^\/product-categories\/([^/?]+)/.exec(path);
    if (m) return categories[m[1]] || null;
    m = /^\/products\/([^/]+)\/([^/?]+)/.exec(path);
    if (m) return products[`${m[1]}/${m[2]}`] || null;
    if (path.startsWith('/industry-pages')) return industries;
    if (path.startsWith('/blog-posts')) return blogs;
    return null;
  };
  get.calls = calls;
  return get;
}

module.exports = { fakeCms, products, categories, industries, blogs, blocks };
