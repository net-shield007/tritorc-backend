// Read-only leads feed for the marketing terminal (see routes/marketing.js).
const knexConfig = require('../knexfile').development;
const knex = require('knex')(knexConfig);
const { toMarketingLead } = require('../utils/marketingLead');

const MAX_LIMIT = 500;
const TABLE = 'ppc_contact_submissions';

// GET /api/marketing/leads?limit=500&cursor=0&from=2026-01-01
// Newest first. cursor is an offset; next_cursor is null on the last page. Spam is left out.
exports.getLeads = async (req, res, next) => {
  try {
    let limit = parseInt(req.query.limit, 10);
    let cursor = parseInt(req.query.cursor, 10);
    limit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : 100;
    cursor = Number.isInteger(cursor) && cursor > 0 ? cursor : 0;

    let from = null;
    if (req.query.from) {
      from = new Date(String(req.query.from));
      if (Number.isNaN(from.getTime())) {
        return res.status(400).json({ error: 'Invalid from. Use YYYY-MM-DD or an ISO date-time' });
      }
    }

    const base = () => {
      const qb = knex(TABLE).where('is_active', true).whereNot('status', 'spam');
      return from ? qb.where('created_at', '>=', from.toISOString()) : qb;
    };

    const rows = await base().select('*').orderBy('created_at', 'desc').orderBy('id', 'desc').limit(limit).offset(cursor);
    const [{ count }] = await base().count('* as count');
    const total = parseInt(count, 10);

    // Replies sent from the dashboard, counted per lead (the log table may not exist on an old database).
    const replies = {};
    if (rows.length && (await knex.schema.hasTable('ppc_email_log'))) {
      const sent = await knex('ppc_email_log')
        .select('submission_id')
        .count('* as n')
        .where({ status: 'sent' })
        .whereIn('submission_id', rows.map((r) => r.id))
        .groupBy('submission_id');
      for (const r of sent) replies[r.submission_id] = parseInt(r.n, 10);
    }

    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      leads: rows.map((r) => toMarketingLead(r, replies[r.id] || 0)),
      next_cursor: cursor + limit < total ? cursor + limit : null,
      total,
    });
  } catch (err) {
    next(err);
  }
};
