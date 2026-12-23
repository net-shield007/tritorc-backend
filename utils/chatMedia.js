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

module.exports = { imageOk };
