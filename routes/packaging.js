const express = require('express');
const { createPackagingController } = require('../controllers/packagingController');
const { createPackagingStore } = require('../utils/packagingStore');
const { createRateLimiter } = require('../utils/rateLimit');

// Public (the website's /tools/packaging): GET /catalog, POST /requests.
// Staff (login required): GET /requests and /requests/:id, GET /admin/catalog; changes need the editor role or higher.
function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const auth = deps.auth || require('../middleware/auth');
  const editors = (deps.authorize || require('../middleware/authorize'))(['superadmin', 'admin', 'editor']);
  const c = createPackagingController({
    store: deps.store || createPackagingStore(db),
    sendMail: deps.sendMail || require('../utils/mailer').sendMail,
    limiter: deps.limiter || createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 }),
    log: deps.log,
  });

  router.get('/catalog', c.publicCatalog);
  router.post('/requests', express.json({ limit: '4mb' }), c.create);

  router.get('/requests', auth, c.list);
  router.get('/requests/:id', auth, c.get);
  router.patch('/requests/:id', auth, editors, express.json({ limit: '20kb' }), c.update);
  router.get('/admin/catalog', auth, c.catalog);
  router.put('/admin/catalog', auth, editors, express.json({ limit: '20mb' }), c.saveCatalog);
  return router;
}

module.exports = buildRouter;
