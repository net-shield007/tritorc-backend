// Reads every website-chat conversation out of Zendesk, read-only, using the login of the person who is signed in
// to Zendesk in their browser. No API token is created or stored.
//
//   1. Sign in to https://<your-subdomain>.zendesk.com/agent as an agent.
//   2. Open the browser console on that page and paste this file.
//   3. Wait until window.__zdState.finished is true (about 1 minute for 150 conversations).
//   4. window.__zd holds the conversations, already stripped of email addresses and phone numbers.
//
// What the data looks like (Zendesk Messaging, ticket channel "native_messaging"):
//   - the chat is a ticket; its visitor/agent/system messages are in the ticket audits, in the event
//     ChatStartedEvent -> value.history[] { actor_type: 'end-user' | 'agent' | 'system', message, timestamp }
//   - older (classic chat) tickets also carry the whole transcript as one public Comment
//   - the list API pages 100 at a time and audits are one request per ticket; a 429 answer is waited out.
//
// Names are NOT removed: strip them (and company names) before the text is used for anything else, and keep the
// result out of git. For an unattended job use an API token with GET /api/v2/incremental/tickets/cursor.json instead.
window.__zdState = { done: 0, total: 0, finished: false, error: null };
(async () => {
  try {
    const g = async (u) => {
      const r = await fetch(u, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (r.status === 429) { await new Promise((s) => setTimeout(s, (+r.headers.get('retry-after') || 5) * 1000)); return g(u); }
      return r.json();
    };
    const tickets = [];
    let url = '/api/v2/tickets.json?per_page=100&sort_by=created_at&sort_order=asc';
    while (url) { const j = await g(url); tickets.push(...j.tickets); url = j.next_page ? j.next_page.replace(location.origin, '') : null; }
    window.__zdState.total = tickets.length;
    const redact = (s) => String(s || '').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]').replace(/\+?\d[\d\s().-]{7,}\d/g, '[phone]');
    const out = [];
    for (const t of tickets) {
      const au = await g(`/api/v2/tickets/${t.id}/audits.json?per_page=100`);
      const msgs = new Map();
      for (const a of au.audits) for (const e of a.events) {
        if (e.type === 'ChatStartedEvent' && e.value && e.value.history) {
          for (const m of e.value.history) if (m.message) msgs.set(m.message_id || (m.timestamp + m.message), { who: m.actor_type, t: m.timestamp, text: redact(m.message) });
        }
      }
      const comments = au.audits.flatMap((a) => a.events.filter((e) => e.type === 'Comment' && e.public)
        .map((e) => ({ t: Date.parse(a.created_at), text: redact((e.plain_body || '').slice(0, 1500)) })));
      out.push({ id: t.id, created: t.created_at, status: t.status, msgs: [...msgs.values()].sort((a, b) => a.t - b.t), comments });
      window.__zdState.done = out.length;
    }
    window.__zd = out;
    window.__zdState.finished = true;
  } catch (e) { window.__zdState.error = String(e); }
})();
