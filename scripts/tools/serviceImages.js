// Reads which picture each service page uses (the tiles that link the service pages to each other) from the website's own
// page files and writes utils/data/chat-service-images.json: { "/services/...": { image, name } }.
//   node scripts/tools/serviceImages.js ../tritorc-website-chat
// Run it again when the service pages or their pictures change, then commit the file.
const fs = require('fs');
const path = require('path');
const { imageOk } = require('../../utils/chatMedia');
const { SERVICES } = require('../data/chat-products-services');
const names = Object.fromEntries(SERVICES.map((s) => [s[0], s[1]]));

const root = path.resolve(process.argv[2] || '../tritorc-website-chat', 'content');
const map = {};
for (const dir of fs.readdirSync(root)) {
  const full = path.join(root, dir);
  if (!fs.statSync(full).isDirectory()) continue;
  for (const f of fs.readdirSync(full).filter((n) => n.endsWith('.json') && n !== 'index.json')) {
    let page; try { page = JSON.parse(fs.readFileSync(path.join(full, f), 'utf8')); } catch { continue; }
    const body = String(page.body || '');
    for (const m of body.matchAll(/<a class="tile" href="(\/services[^"#?]*)"[^>]*><img src="([^"]+)"/g)) {
      const img = imageOk(m[2].startsWith('/') ? `https://www.tritorc.com${m[2]}` : m[2]);
      if (img && !map[m[1]]) map[m[1]] = img;
    }
  }
}
const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)).map(([route, image]) => [route, { image, name: names[route] || route.split('/').pop().replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()) }]));
fs.writeFileSync(path.join(__dirname, '..', '..', 'utils', 'data', 'chat-service-images.json'), JSON.stringify(sorted, null, 1) + '\n');
console.log(`${Object.keys(sorted).length} service pictures`);
