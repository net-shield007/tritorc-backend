const express = require('express');
const { createQuestionnaireController } = require('../controllers/questionnaireController');
const { createRateLimiter } = require('../utils/rateLimit');

// Answers plus up to five files (15 MB in all) as base64, which is about a third larger: refuse anything over 25 MB
// before it is parsed. Mounted ahead of the global 100 MB body parser in server.js.
function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const limiter = deps.limiter || createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 });
  router.post('/', express.json({ limit: '25mb' }), createQuestionnaireController({ db, sendMail, limiter, log: deps.log }));
  return router;
}

module.exports = buildRouter;
