const express = require('express');
const { createCalculatorSettingsController } = require('../controllers/calculatorSettingsController');
const { createCalculatorStore } = require('../utils/calculatorStore');

// Three routers, because they sit at different paths in server.js:
//   config -> /api/config   public: the live settings the website's calculators read (and the draft preview)
//   image  -> /api/image    public: pictures staff uploaded
//   admin  -> /api/admin    staff: edit, publish, history, restore, pictures, calculator leads
function buildRouters(deps = {}) {
  const db = deps.db || require('knex')(require('../knexfile').development);
  const auth = deps.auth || require('../middleware/auth');
  const authorize = deps.authorize || require('../middleware/authorize');
  const c = createCalculatorSettingsController({ store: deps.store || createCalculatorStore(db) });

  const editors = authorize(['superadmin', 'admin', 'editor']);
  const admins = authorize(['superadmin', 'admin']);

  const config = express.Router();
  config.get('/', c.publicConfig);
  config.get('/:product', c.publicConfig);
  config.get('/:product/preview', c.previewConfig);

  const image = express.Router();
  image.get('/:id', c.publicImage);

  const admin = express.Router();
  admin.use(auth);
  admin.get('/me', c.me);
  // settings: viewers (sales) never see or change them
  admin.get('/draft', editors, c.getDraft);
  admin.put('/draft', editors, express.json({ limit: '2mb' }), c.putDraft);
  admin.delete('/draft', editors, c.deleteDraft);
  admin.post('/publish', editors, express.json({ limit: '10kb' }), c.publish);
  admin.get('/history', editors, c.history);
  admin.get('/history/:version', editors, c.historyVersion);
  admin.post('/rollback', admins, express.json({ limit: '10kb' }), c.rollback);
  admin.post('/preview-token', editors, c.previewToken);
  admin.get('/audit', editors, c.audit);
  admin.post('/image', editors, express.raw({ type: 'image/*', limit: '2mb' }), c.uploadImage);
  // calculator leads: everyone signed in can read; only admins delete
  admin.get('/leads', c.leads);
  admin.get('/leads.csv', c.leadsCsv);
  admin.delete('/leads/:id', admins, c.deleteLead);

  return { config, image, admin };
}

module.exports = buildRouters;
