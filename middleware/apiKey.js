// Machine-to-machine auth for the marketing terminal: a long random key in the Authorization header.
//   Authorization: Bearer <key>
// Keys live in the MARKETING_API_KEY environment variable (never in git). Put two keys, comma separated,
// while rotating (old,new); remove the old one once the terminal uses the new one.
const crypto = require('crypto');

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();

function configuredKeys() {
  return String(process.env.MARKETING_API_KEY || '')
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length >= 32); // refuse short keys
}

// Constant-time comparison against every configured key.
function keyMatches(presented, keys) {
  const a = digest(presented);
  let ok = false;
  for (const key of keys) if (crypto.timingSafeEqual(a, digest(key))) ok = true;
  return ok;
}

function apiKey(req, res, next) {
  const keys = configuredKeys();
  if (!keys.length) return res.status(503).json({ error: 'Marketing API is not configured' });
  const header = req.headers['authorization'] || '';
  const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!presented || !keyMatches(presented, keys)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

module.exports = apiKey;
module.exports.keyMatches = keyMatches;
module.exports.configuredKeys = configuredKeys;
