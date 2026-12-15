const express = require('express');
const { createRateLimiter } = require('../utils/rateLimit');
const { modelKey, verifyToken } = require('../utils/viewerAccess');

// GET /api/viewer-key: the key that opens the encrypted 3D models, for a visitor holding a valid token
// (header X-Viewer-Token, issued when they submitted their details). Never cached.
function buildRouter(deps = {}) {
  const router = express.Router();
  const limiter = deps.limiter || createRateLimiter({ limit: 30, windowMs: 10 * 60 * 1000 });

  router.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const gate = limiter.take(req.ip || 'unknown');
    if (!gate.allowed) {
      res.set('Retry-After', String(gate.retryAfterSec));
      return res.status(429).json({ error: 'Too many requests. Please try again in a few minutes.' });
    }
    const key = modelKey();
    if (!key) return res.status(503).json({ error: 'The 3D models are not available right now.' });
    if (!verifyToken(req.get('x-viewer-token'))) return res.status(401).json({ error: 'Please enter your details to open the models.' });
    return res.json({ key });
  });
  return router;
}

module.exports = buildRouter;
