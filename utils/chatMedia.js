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

module.exports = { imageOk, serviceImage, cardTitle };
