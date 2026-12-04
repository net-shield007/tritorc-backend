const knexConfig = require('../knexfile').development;
const knex = require('knex')(knexConfig);

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

// Optional ?from=YYYY-MM-DD&to=YYYY-MM-DD limit the summary to leads received in that range (inclusive).
// Without them it covers all leads. A range of up to 31 days is charted per day, anything longer per week.
exports.getLeadsSummary = async (req, res, next) => {
    try {
        const { from, to } = req.query;
        if ((from && !YMD.test(from)) || (to && !YMD.test(to))) {
            return res.status(400).json({ error: 'from and to must be dates like 2026-01-31' });
        }
        const fromMs = from ? Date.parse(from + 'T00:00:00Z') : null;
        const toMs = to ? Date.parse(to + 'T00:00:00Z') : null;
        if ((from && Number.isNaN(fromMs)) || (to && Number.isNaN(toMs)) || (fromMs && toMs && fromMs > toMs)) {
            return res.status(400).json({ error: 'Invalid date range' });
        }

        const allLeads = `
      all_leads AS (
        SELECT status, created_at FROM contact_submissions WHERE is_active = true AND created_at IS NOT NULL
        UNION ALL
        SELECT status, created_at FROM distribution_submissions WHERE is_active = true AND created_at IS NOT NULL
        UNION ALL
        SELECT status, created_at FROM product_contact_submissions WHERE is_active = true AND created_at IS NOT NULL
      )`;
        const where = [];
        const binds = [];
        if (from) { where.push('created_at >= ?::date'); binds.push(from); }
        if (to) { where.push("created_at < (?::date + interval '1 day')"); binds.push(to); }
        const inRange = where.length ? 'WHERE ' + where.join(' AND ') : '';

        const statusSQL = `
      WITH ${allLeads}
      SELECT status, COUNT(*)::int AS count
      FROM all_leads ${inRange} ${inRange ? 'AND' : 'WHERE'} status IS NOT NULL
      GROUP BY status;`;

        // Chart buckets: days for a short range, weeks otherwise (the last 12 weeks when no range is given).
        const spanDays = fromMs !== null ? Math.round(((toMs !== null ? toMs : Date.now()) - fromMs) / DAY_MS) + 1 : null;
        const daily = spanDays !== null && spanDays <= 31;
        const unit = daily ? 'day' : 'week';
        const seriesBinds = [];
        let seriesFrom;
        let seriesTo;
        if (fromMs !== null) {
            seriesFrom = `date_trunc('${unit}', ?::date)`;
            seriesBinds.push(from);
        } else {
            seriesFrom = "date_trunc('week', now()) - interval '11 week'";
        }
        if (toMs !== null) {
            seriesTo = `date_trunc('${unit}', ?::date)`;
            seriesBinds.push(to);
        } else {
            seriesTo = `date_trunc('${unit}', now())`;
        }
        const seriesSQL = `
      WITH ${allLeads},
      buckets AS (
        SELECT generate_series(${seriesFrom}, ${seriesTo}, interval '1 ${unit}') AS bucket_start
      ),
      counts AS (
        SELECT date_trunc('${unit}', created_at) AS bucket_start, COUNT(*)::int AS count
        FROM all_leads ${inRange}
        GROUP BY 1
      )
      SELECT to_char(b.bucket_start, 'YYYY-MM-DD') AS bucket_start, COALESCE(c.count, 0)::int AS count
      FROM buckets b
      LEFT JOIN counts c USING (bucket_start)
      ORDER BY b.bucket_start ASC;`;

        const [statusResult, seriesResult] = await Promise.all([
            knex.raw(statusSQL, binds),
            knex.raw(seriesSQL, [...seriesBinds, ...binds]),
        ]);

        // Normalize status counts; ensure all 4 keys present
        const allowed = ['new', 'contacted', 'qualified', 'hot'];
        const statusRows = statusResult.rows || statusResult[0] || [];
        const statusMap = allowed.reduce((acc, k) => ((acc[k] = 0), acc), {});
        statusRows.forEach(r => {
            if (r.status && allowed.includes(r.status)) {
                statusMap[r.status] = Number(r.count) || 0;
            }
        });

        const total = Object.values(statusMap).reduce((a, b) => a + b, 0);

        // For pie chart (Recharts wants name/value)
        const pie = allowed.map(name => ({ name, value: statusMap[name] }));

        const series = (seriesResult.rows || seriesResult[0] || []).map((r) => ({
            start: r.bucket_start, // 'YYYY-MM-DD'
            weekStart: r.bucket_start, // kept for older clients
            count: Number(r.count) || 0,
            label: r.bucket_start,
        }));

        res.json({
            totals: {
                total,
                ...statusMap,
            },
            pie,
            bucket: unit,
            series,
            weekly: series, // kept for older clients
        });
    } catch (err) {
        next(err);
    }
};

// Optional helper endpoint if you want a recent list (for tables, not required for charts)
exports.getRecentLeads = async (req, res, next) => {
    try {
        const listSQL = `
      SELECT id, status, created_at, 'contact' AS source, full_name AS full_name, email, company
      FROM contact_submissions WHERE is_active = true AND status IS NOT NULL AND created_at IS NOT NULL
      UNION ALL
      SELECT id, status, created_at, 'distribution' AS source, full_name AS full_name, email, company
      FROM distribution_submissions WHERE is_active = true AND status IS NOT NULL AND created_at IS NOT NULL
      UNION ALL
      SELECT id, status, created_at, 'product' AS source, full_name AS full_name, email, company
      FROM product_contact_submissions WHERE is_active = true AND status IS NOT NULL AND created_at IS NOT NULL
      ORDER BY created_at DESC
      LIMIT 20;
    `;
        const result = await knex.raw(listSQL);
        res.json({ data: result.rows || result[0] || [] });
    } catch (err) {
        next(err);
    }
};
