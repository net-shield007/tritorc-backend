// Database reads and writes for the packaging page: quote requests and the catalogue.
const REQUESTS = 'packaging_requests';
const CATALOG = 'packaging_catalog';
const COLUMNS = ['id', 'status', 'outcome', 'assignee', 'erp_quote', 'reason', 'details', 'history', 'rev', 'created_at'];
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const read = (row) => row && { ...row, details: parse(row.details), history: parse(row.history) };

function createPackagingStore(db) {
  return {
    async add({ details, history, snapshot, ip }) {
      const [row] = await db(REQUESTS).insert({
        rev: 1,
        company: details.customer.company, contact_name: details.customer.name, email: details.customer.email,
        details: JSON.stringify(details), history: JSON.stringify(history), snapshot, ip,
      }).returning('id');
      return row && typeof row === 'object' ? row.id : row;
    },

    // Newest first, without the pictures.
    async list(limit) {
      return (await db(REQUESTS).select(COLUMNS).orderBy('id', 'desc').limit(limit)).map(read);
    },

    async get(id) {
      return read(await db(REQUESTS).select([...COLUMNS, 'snapshot']).where({ id }).first()) || null;
    },

    // Saves only if nobody changed the request since `rev`; returns false otherwise.
    async update(id, rev, { history, ...change }) {
      return (await db(REQUESTS).where({ id, rev })
        .update({ ...change, history: JSON.stringify(history), rev: rev + 1, updated_at: new Date() }).returning('id')).length > 0;
    },

    async catalog() {
      const row = await db(CATALOG).where({ id: 1 }).first();
      return row ? { rev: row.rev, updated: row.updated_at, data: parse(row.data) } : { rev: 0, updated: null, data: {} };
    },

    // Same rule: false when someone else saved the catalogue since `rev`.
    async saveCatalog(rev, data, by) {
      const values = { rev: rev + 1, data: JSON.stringify(data), updated_by: by, updated_at: new Date() };
      if (rev === 0) {
        try { await db(CATALOG).insert({ id: 1, ...values }); return true; } catch (err) {
          if (await db(CATALOG).where({ id: 1 }).first('id')) return false; // someone else saved the first one
          throw err;
        }
      }
      return (await db(CATALOG).where({ id: 1, rev }).update(values).returning('id')).length > 0;
    },
  };
}

module.exports = { createPackagingStore };
