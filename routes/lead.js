const express = require('express');
const { createLeadController, createLeadAttachmentController } = require('../controllers/leadController');
const { createRateLimiter } = require('../utils/rateLimit');

// A lead is a handful of short fields: without files, refuse anything over 20 KB. A lead with attached
// drawings (up to 15 MB of files, about a third more as base64) may be up to 25 MB. Mounted ahead of the
// global 100 MB body parser in server.js.
// Staff (login required): GET /:id/attachments lists the files saved with a lead, and
// GET /:id/attachments/:fileId downloads one.
const MAX_PLAIN_BYTES = 20 * 1024;

function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const sendMail = deps.sendMail || require('../utils/mailer').sendMail;
  const limiter = deps.limiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  const auth = deps.auth || require('../middleware/auth');
  const files = createLeadAttachmentController({ db });

  const smallUnlessFiles = (req, res, next) => {
    const hasFiles = req.body && typeof req.body === 'object' && req.body.attachments !== undefined;
    if (!hasFiles && Number(req.headers['content-length'] || 0) > MAX_PLAIN_BYTES) {
      return res.status(413).json({ error: 'Request too large.' });
    }
    next();
  };

  router.post('/', express.json({ limit: '25mb' }), smallUnlessFiles, createLeadController({ db, sendMail, limiter, log: deps.log }));
  router.get('/:id/attachments', auth, files.list);
  router.get('/:id/attachments/:fileId', auth, files.download);
  return router;
}

module.exports = buildRouter;
