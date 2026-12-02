const express = require('express');
const { createLeadController } = require('../controllers/leadController');
const { createRateLimiter } = require('../utils/rateLimit');

// A lead is a handful of short fields: refuse anything bigger than 20 KB before it is parsed.
function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const limiter = deps.limiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  router.post('/', express.json({ limit: '20kb' }), createLeadController({ db, sendMail, limiter, log: deps.log }));
  return router;
}

module.exports = buildRouter;
