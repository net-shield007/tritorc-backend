const express = require('express');
const { createLeadReplyController, KINDS } = require('../controllers/leadReplyController');
const auth = require('../middleware/auth');
const authorize = require('../middleware/authorize');

// The reply routes for one kind of lead ('contact' | 'product' | 'distribution'), mounted inside
// that kind's own router, e.g. POST /api/contact/:id/reply.
function buildRepliesRouter(kind, deps = {}) {
  if (!KINDS[kind]) throw new Error(`Unknown lead kind: ${kind}`);
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const mailer = require('../utils/mailer');
  const controller = createLeadReplyController({
    db,
    sendMail: deps.sendMail || mailer.sendMail,
    isValidEmail: deps.isValidEmail || mailer.isValidEmail,
    getCustom: deps.getCustom || require('../utils/templateStore').getCustom,
    log: deps.log,
  });
  const guard = deps.guard || [auth, authorize(['superadmin', 'admin', 'editor'])];

  router.post('/:id/reply', ...guard, controller.send(kind));
  router.post('/:id/reply-preview', ...guard, controller.preview(kind));
  router.get('/:id/replies', ...guard, controller.history(kind));
  return router;
}

module.exports = buildRepliesRouter;
