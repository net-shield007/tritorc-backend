// Turns one ppc_contact_submissions row into the shape the marketing terminal reads.
// Pure function (no database), so it is easy to test.
const { splitMessage } = require('./messageParts');

const iso = (d) => (d ? new Date(d).toISOString() : null);

// Internal and test submissions, so the terminal can leave them out of its numbers.
function isTestLead(row) {
  const email = String(row.email || '').toLowerCase();
  const name = String(row.name || '').trim().toLowerCase();
  const company = String(row.company || '').trim().toLowerCase();
  return email.endsWith('@tritorc.com') || /^(test|testing|asdf|xxx?)\b/.test(name) || /^test\b/.test(company);
}

function landingPath(row, source) {
  const url = row.page_url || (source && source.page_url) || '';
  try {
    if (url) return new URL(url).pathname;
  } catch (e) {
    /* fall through to the page name */
  }
  return row.page_name || (source && source.page_name) || '';
}

function toMarketingLead(row, repliesCount = 0) {
  const parts = splitMessage(row.message);
  const loc = parts.location;
  const place =
    loc && loc.latitude !== undefined
      ? [loc.city, loc.region, loc.country].filter(Boolean).join(', ') || `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)}`
      : null;
  return {
    id: row.id,
    received_at: iso(row.created_at),
    name: row.name || '',
    company: row.company || '',
    email: row.email || '',
    phone: row.phone || '',
    country: row.country_name || '',
    country_code: row.country_code || '',
    location: place,
    campaign_id: row.campaign_id || null,
    has_gclid: Boolean(row.gclid || row.gbraid),
    landing_path: landingPath(row, parts.source),
    referrer: row.referrer || (parts.source && parts.source.referrer) || null,
    status: row.status,
    replies_count: repliesCount,
    // Set the first time the lead is moved off "new" or a reply is sent from the dashboard (older leads: null).
    first_reply_at: iso(row.first_contacted_at),
    owner: null,
    is_test: isTestLead(row),
    message: String(parts.message || '').slice(0, 2000),
  };
}

module.exports = { toMarketingLead, isTestLead };
