const express = require('express');
const {
  createQuestionnaireController,
  createQuestionnaireAdminController,
} = require('../controllers/questionnaireController');
const { createQuestionnaireStore } = require('../utils/questionnaireStore');
const { createRateLimiter } = require('../utils/rateLimit');

// Public: POST / takes a filled-in questionnaire. Answers plus up to five files (15 MB in all) as base64,
// which is about a third larger: refuse anything over 25 MB before it is parsed. Mounted ahead of the
// global 100 MB body parser in server.js.
// Staff (login required): GET / and /:id, GET /:id/attachments/:fileId, DELETE /:id.
function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const limiter = deps.limiter || createRateLimiter({ limit: 15, windowMs: 10 * 60 * 1000 });
  const auth = deps.auth || require('../middleware/auth');
  const authorize = deps.authorize || require('../middleware/authorize');
  const admin = createQuestionnaireAdminController({ store: deps.store || createQuestionnaireStore(db) });

  router.post('/', express.json({ limit: '25mb' }), createQuestionnaireController({ db, sendMail, limiter, log: deps.log }));

  router.get('/', auth, admin.list);
  router.get('/:id', auth, admin.get);
  router.get('/:id/attachments/:fileId', auth, admin.download);
  router.delete('/:id', auth, authorize(['superadmin', 'admin', 'editor']), admin.remove);
  return router;
}

module.exports = buildRouter;
