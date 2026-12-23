// Which picture addresses the assistant may show: only the website's own media (the CMS media bucket, the CMS and the
// website), over https. Anything else is dropped, so a record cannot make the chat load a picture from another site.
const HOSTS = [/^tritorc-strapi-media[\w-]*\.s3[\w.-]*\.amazonaws\.com$/i, /^cms\.tritorc\.com$/i, /^(www\.)?tritorc\.com$/i];

function imageOk(url) {
  if (typeof url !== 'string' || url.length > 500) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && HOSTS.some((h) => h.test(u.hostname)) ? u.href : null;
  } catch { return null; }
}

// The pictures and names of the service pages (written by scripts/tools/serviceImages.js).
const services = (() => { try { return require('./data/chat-service-images.json'); } catch { return {}; } })();
const serviceImage = (url) => (services[url] ? services[url].image : undefined);

// What a picture card is called: a service is named, not "Service: ..." or the question of a stored answer.
function cardTitle(title, url) {
  const s = services[String(url || '').split(/[?#]/)[0]];
  if (s && (/^Service: |^What to ask for: |\?\s*$/.test(title || ''))) return s.name;
  return String(title || '').replace(/^Service: /, '');
}

// Pages of the website's CMS that do not exist on the live site (written by scripts/tools/checkLinks.js): never linked.
const dead = new Set((() => { try { return require('./data/chat-dead-links.json'); } catch { return []; } })());
const isDeadLink = (url) => dead.has(String(url || '').split(/[?#]/)[0]);

// Do two titles share a meaningful word? ("Hydraulic Torqueing Electric Power Pack" and "Pneumatic Driven Torqueing Pumps" share
// "torqueing"; "Hydraulic" alone does not count.) Used so a product suggested beside an answer is really related to it.
const GENERIC = new Set(['hydraulic', 'series', 'tritorc', 'type', 'with', 'system', 'tools', 'model']);
const stem = (w) => w.replace(/(ing|es|s)$/, '');
const titleWords = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !GENERIC.has(w)).map(stem));
const sharesWord = (a, b) => { const A = titleWords(a); for (const w of titleWords(b)) if (A.has(w)) return true; return false; };

// The pages a visitor can reach by clicking through the main website (written by scripts/tools/crawlSite.js). A team article may
// link only to one of them; an empty or missing list means "no information", so every page is allowed.
const reachable = new Set((() => { try { return require('./data/chat-reachable-pages.json'); } catch { return []; } })());
const isReachable = (url) => reachable.size === 0 || reachable.has(String(url || '').split(/[?#]/)[0].replace(/\/+$/, '') || '/');

module.exports = { imageOk, serviceImage, cardTitle, isDeadLink, isReachable, sharesWord };
