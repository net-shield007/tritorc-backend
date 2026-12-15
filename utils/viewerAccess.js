// Access to the encrypted 3D models of the website's flange viewer (/tools/flange-viewer).
// The model files are stored encrypted (AES-256-GCM). The key lives only here, in VIEWER_MODEL_KEY
// (base64 of 32 random bytes), and is handed out by GET /api/viewer-key to a visitor who has submitted their
// details: POST /api/lead returns a signed, expiring token for the flange viewer and the viewer sends it back.
const crypto = require('crypto');

const secret = () => process.env.VIEWER_TOKEN_SECRET || process.env.VIEWER_MODEL_KEY || '';

// The key as base64, or '' when it is missing or not 32 bytes.
function modelKey() {
  const raw = process.env.VIEWER_MODEL_KEY || '';
  return Buffer.from(raw, 'base64').length === 32 ? raw : '';
}

const sign = (payload) => crypto.createHmac('sha256', secret()).update(payload).digest('base64url');

// "<expiry in seconds>.<signature>", or '' when nothing is configured.
function issueToken(days = 30, nowMs = Date.now()) {
  if (!secret() || !modelKey()) return '';
  const exp = String(Math.floor(nowMs / 1000) + days * 86400);
  return `${exp}.${sign(exp)}`;
}

function verifyToken(token, nowMs = Date.now()) {
  if (!secret() || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!/^\d{1,12}$/.test(exp || '') || !sig) return false;
  const want = Buffer.from(sign(exp));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return false;
  return Number(exp) * 1000 > nowMs;
}

module.exports = { modelKey, issueToken, verifyToken };
