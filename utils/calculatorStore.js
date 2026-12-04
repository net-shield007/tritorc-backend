// Database access for the calculator settings. Kept apart from the controller so the HTTP layer can be
// tested without a database.
const PRODUCTS = ['torque', 'tension', 'expander', 'reference'];

function createCalculatorStore(db) {
  const asJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
  const row = (r) => (r ? { ...r, config: asJson(r.config) } : null);

  return {
    async live(product) {
      return row(await db('calculator_config_versions').where({ product }).orderBy('version', 'desc').first());
    },
    async version(product, version) {
      return row(await db('calculator_config_versions').where({ product, version }).first());
    },
    async versions(product) {
      return db('calculator_config_versions')
        .select('version', 'created_at', 'created_by', 'note', 'changes')
        .where({ product })
        .orderBy('version', 'desc');
    },
    async draft(product) {
      return row(await db('calculator_config_drafts').where({ product }).first());
    },
    async saveDraft(product, config, by) {
      const values = { product, config: JSON.stringify(config), updated_by: by, updated_at: db.fn.now() };
      await db('calculator_config_drafts').insert(values).onConflict('product').merge();
    },
    async clearDraft(product) {
      await db('calculator_config_drafts').where({ product }).del();
    },
    // Publishes the next version and removes the draft in one step. A second publish at the same moment
    // hits the (product, version) unique key and fails instead of overwriting.
    async publish(product, { config, note, by, changes, baseVersion }) {
      return db.transaction(async (trx) => {
        const top = await trx('calculator_config_versions').where({ product }).max('version as v').first();
        const version = Math.max(Number(top && top.v) || 0, baseVersion) + 1;
        await trx('calculator_config_versions').insert({
          product, version, config: JSON.stringify(config), note, created_by: by, changes,
        });
        await trx('calculator_config_drafts').where({ product }).del();
        return version;
      });
    },

    async audit(limit = 100) {
      return db('calculator_audit').select('created_at', 'user_email', 'action', 'detail').orderBy('id', 'desc').limit(limit);
    },
    async log(user, action, detail) {
      await db('calculator_audit').insert({ user_email: user, action, detail: String(detail || '').slice(0, 500) });
    },

    async saveImage({ id, type, data, by }) {
      await db('calculator_images').insert({ id, content_type: type, data, uploaded_by: by });
    },
    async image(id) {
      return (await db('calculator_images').where({ id }).first()) || null;
    },

    // Calculator downloads: the enquiries saved by POST /api/lead (product_slug "tool-<calculator>").
    async leads() {
      return db('product_contact_submissions')
        .select('id', 'product_slug', 'full_name', 'email', 'phone', 'company', 'message', 'created_at')
        .where('product_slug', 'like', 'tool-%')
        .where({ is_active: true })
        .orderBy('created_at', 'desc')
        .limit(1000);
    },
    async removeLead(id) {
      return db('product_contact_submissions').where({ id }).where('product_slug', 'like', 'tool-%').update({ is_active: false });
    },
  };
}

module.exports = { createCalculatorStore, PRODUCTS };
