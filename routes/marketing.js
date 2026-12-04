const express = require('express');
const router = express.Router();
const apiKey = require('../middleware/apiKey');
const { createRateLimiter } = require('../utils/rateLimit');
const marketing = require('../controllers/marketingController');

// 60 requests a minute per client is far more than the terminal needs (it caches for minutes).
const limiter = createRateLimiter({ limit: 60, windowMs: 60 * 1000 });
const limit = (req, res, next) => {
  const r = limiter.take(req.ip);
  if (r.allowed) return next();
  res.set('Retry-After', String(r.retryAfterSec));
  res.status(429).json({ error: 'Too many requests' });
};

router.get('/leads', limit, apiKey, marketing.getLeads);

module.exports = router;
