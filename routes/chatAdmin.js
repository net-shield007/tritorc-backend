// The agents' side of the website chat. Mounted at /api/chat-admin. Every route except /auth/login needs an agent
// token (signed apart from the visitors' tokens and from the leads and HR logins, so none of them opens another),
// sent in the Authorization header, never in the URL.
//
//   POST /auth/login, POST /auth/sso, POST /auth/password, GET /me, POST /presence
//   GET  /queue                    waiting chats, my chats, call-back requests, chats with the assistant
//   GET  /history?q=               ended chats (newest first), searchable
//   GET  /sessions/:id             one chat with its messages (private notes included), handoff and form status
//   GET  /sessions/:id/messages    messages after an id
//   POST /sessions/:id/accept | messages | notes | transfer | close
//   POST /callbacks/:id/done       a call-back request has been handled
//   GET  /canned, POST/PUT/DELETE  quick replies typed as /shortcut (changes: supervisors)
//   GET/POST/PATCH /agents         the team (supervisors)
//   GET/PUT /hours                 opening hours (change: supervisors)
//   GET  /kb/overview, /kb/search?q=, /kb/articles, /kb/unanswered      what the assistant knows (read: everyone)
//   POST/PUT/DELETE /kb/articles, POST /kb/unanswered/:id/dismiss       change it (supervisors)
//   GET  /stream                   live hints for the portal: something changed, go and read it
//
// The stream carries no message text: it only says "queue changed" or "new message in chat N", and the portal
// reads the tables. A dropped connection therefore loses nothing: the portal reads again when it reconnects.

const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../utils/jwtSecret');
const chat = require('../utils/chat');
const { createHandoff, checkHours } = require('../utils/chatHandoff');
const { createRateLimiter } = require('../utils/rateLimit');
const { isValidEmail } = require('../utils/mailer');
const knowledge = require('../utils/chatKnowledge');
const forms = require('../utils/chatForms');

const PRESENCE = ['online', 'away', 'offline'];
const ROLES = ['agent', 'supervisor'];
// Leads-dashboard roles that may answer chats, and the chat role each one gets. Viewers (and the plain "user" role)
// cannot reach the chat inbox.
const SSO_ROLES = { superadmin: 'supervisor', admin: 'supervisor', editor: 'agent' };
const DUMMY_HASH = '$2b$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidi';

const publicAgent = (a) => ({ id: a.id, name: a.name, email: a.email, role: a.role, team: a.team, presence: a.presence, active: a.active, maxChats: a.max_chats });
const idOf = (value) => { const n = parseInt(value, 10); return Number.isInteger(n) && n > 0 ? n : null; };

function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const bus = deps.bus;
  if (!bus) throw new Error('chat-admin router needs a bus');
  const log = deps.log || console;
  const now = deps.now || (() => new Date());
  const handoff = deps.handoff || createHandoff({ db, bus, sendMail: deps.sendMail || null, now, log });
  const loginLimit = deps.loginLimiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  const kb = deps.kb || null; // the assistant's search index, reloaded at once after a change
  const heartbeatMs = deps.heartbeatMs || 15000;
  const streamMaxMs = deps.streamMaxMs || 90000;
  const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

  router.use(express.json({ limit: '16kb' }));

  // ---- login ------------------------------------------------------------------------------------------------
  router.post('/auth/login', wrap(async (req, res) => {
    const hit = loginLimit.take(req.ip);
    if (!hit.allowed) { res.set('Retry-After', String(hit.retryAfterSec)); return res.status(429).json({ error: 'Too many attempts. Please try again later.' }); }
    const email = chat.clean((req.body || {}).email, 254).toLowerCase();
    const agent = await db('chat_agents').where({ email, active: true }).first();
    const ok = await bcrypt.compare(String((req.body || {}).password || ''), agent ? agent.password : DUMMY_HASH);
    if (!agent || !ok) return res.status(400).json({ error: 'Email or password is not right.' });
    await db('chat_agents').where({ id: agent.id }).update({ presence: 'online', last_seen_at: now() });
    res.json({ token: chat.signToken('agent', { aid: agent.id }, '12h'), agent: publicAgent({ ...agent, presence: 'online' }) });
  }));

  // Sign in with the leads dashboard login: the dashboard token is checked, the user must still exist and have a role
  // that may answer chats, and a chat agent with the same email is created or updated (the dashboard is the authority
  // for name and role; a person switched off in the chat team stays switched off). The result is the same chat token
  // the password login gives, so everything after it is unchanged. The agent gets a random password nobody knows:
  // a person who wants the chat login on its own sets one in Settings.
  router.post('/auth/sso', wrap(async (req, res) => {
    const hit = loginLimit.take(req.ip);
    if (!hit.allowed) { res.set('Retry-After', String(hit.retryAfterSec)); return res.status(429).json({ error: 'Too many attempts. Please try again later.' }); }
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : '';
    let claims;
    try { claims = bearer ? jwt.verify(bearer, getJwtSecret()) : null; } catch { claims = null; }
    // A chat token is signed with a different key, so only a real dashboard token gets through verify above; the
    // kind check is a second guard against any token that carries one.
    if (!claims || claims.kind || !claims.id) return res.status(401).json({ error: 'Sign in to the dashboard again.' });
    const user = await db('users').where({ id: claims.id }).first();
    if (!user) return res.status(401).json({ error: 'Sign in to the dashboard again.' });
    const role = SSO_ROLES[user.role];
    if (!role) return res.status(403).json({ error: 'Your dashboard role cannot answer chats. Ask an admin.' });
    const email = chat.clean(user.email, 254).toLowerCase();
    const name = chat.clean(user.name, 200) || email;
    let agent = await db('chat_agents').where({ email }).first();
    if (agent && !agent.active) return res.status(403).json({ error: 'Your chat access is switched off. Ask a supervisor.' });
    if (!agent) {
      const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      try {
        [agent] = await db('chat_agents').insert({ name, email, password, role, team: 'sales', presence: 'online', last_seen_at: now() }).returning('*');
      } catch (err) {
        agent = await db('chat_agents').where({ email }).first(); // two first sign-ins at once: the other one made it
        if (!agent) throw err;
      }
    }
    if (agent.name !== name || agent.role !== role) await db('chat_agents').where({ id: agent.id }).update({ name, role });
    await db('chat_agents').where({ id: agent.id }).update({ presence: 'online', last_seen_at: now() });
    agent = { ...agent, name, role, presence: 'online' };
    res.json({ token: chat.signToken('agent', { aid: agent.id }, '12h'), agent: publicAgent(agent) });
  }));

  router.use(chat.requireToken('agent', 'agentToken'));
  router.use((req, res, next) => (async () => {
    const agent = await db('chat_agents').where({ id: req.agentToken.aid, active: true }).first();
    if (!agent) return res.status(401).json({ error: 'Your chat login is no longer active.' });
    // Any request from the portal counts as "seen", but the table is only written every 20 seconds.
    if (!agent.last_seen_at || now().getTime() - new Date(agent.last_seen_at).getTime() > 20000) {
      await db('chat_agents').where({ id: agent.id }).update({ last_seen_at: now() });
      agent.last_seen_at = now();
    }
    req.agent = agent;
    next();
  })().catch(next));

  const supervisorOnly = (req, res, next) => (req.agent.role === 'supervisor' ? next() : res.status(403).json({ error: 'Only a supervisor can do that.' }));
  const audit = (req, action, sessionId, detail) =>
    db('chat_audit').insert({ agent_id: req.agent.id, action, session_id: sessionId || null, detail: JSON.stringify(detail || {}) });

  router.get('/me', (req, res) => res.json({ agent: publicAgent(req.agent) }));

  router.post('/presence', wrap(async (req, res) => {
    const presence = (req.body || {}).presence;
    if (!PRESENCE.includes(presence)) return res.status(400).json({ error: `Presence must be ${PRESENCE.join(', ')}.` });
    await db('chat_agents').where({ id: req.agent.id }).update({ presence, last_seen_at: now() });
    await bus.publish({ ch: 'agents', type: 'queue' }).catch(() => {});
    res.json({ presence });
  }));

  router.post('/auth/password', wrap(async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!(await bcrypt.compare(String(currentPassword || ''), req.agent.password))) return res.status(400).json({ error: 'Your current password is not right.' });
    if (typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 100) return res.status(400).json({ error: 'The new password must be 10 to 100 characters.' });
    await db('chat_agents').where({ id: req.agent.id }).update({ password: await bcrypt.hash(newPassword, 10) });
    await audit(req, 'password_changed');
    res.json({ ok: true });
  }));

  // ---- the queue --------------------------------------------------------------------------------------------
  const cardFields = ['h.id as handoffId', 'h.reason', 'h.team', 'h.requested_at', 'h.accepted_at', 'h.agent_id', 's.id as sessionId', 's.page_url', 's.product_slug', 's.visitor_name', 's.visitor_email', 's.visitor_phone', 's.visitor_company', 's.resolution', 's.lead_ref', 's.country', 's.summary', 's.last_message_at', 'a.name as agentName'];
  const base = () => db('chat_handoffs as h').join('chat_sessions as s', 's.id', 'h.session_id').leftJoin('chat_agents as a', 'a.id', 'h.agent_id');
  const card = (r) => ({ ...r, waitingSeconds: Math.max(0, Math.round((now().getTime() - new Date(r.requested_at).getTime()) / 1000)) });

  const BOT_CHAT_WINDOW_MS = 60 * 60 * 1000; // a chat with the assistant is listed for an hour after its last message

  router.get('/queue', wrap(async (req, res) => {
    const waiting = await base().where('h.status', 'waiting').orderBy('h.requested_at').limit(100).select(cardFields);
    const activeQuery = base().where('h.status', 'active').orderBy('h.accepted_at').limit(200).select(cardFields);
    if (req.agent.role !== 'supervisor') activeQuery.andWhere('h.agent_id', req.agent.id);
    const active = await activeQuery;
    const callbacks = (await base().where('h.status', 'callback').orderBy('h.requested_at', 'desc').limit(100).select([...cardFields, 'h.callback']))
      .filter((r) => Object.keys(chat.asJson(r.callback, {})).length)
      .map((r) => ({ ...card(r), callback: chat.asJson(r.callback, {}) }));
    // Chats the assistant is handling right now (nobody has asked for a person): the team can read them; stepping in
    // is not possible until the visitor asks for a person, but the team sees who is on the site and what they ask.
    const since = new Date(now().getTime() - BOT_CHAT_WINDOW_MS);
    const botRows = await db('chat_sessions as s').where('s.mode', 'bot').where('s.last_message_at', '>=', since).orderBy('s.last_message_at', 'desc').limit(50)
      .select('s.id as sessionId', 's.page_url', 's.product_slug', 's.visitor_name', 's.visitor_email', 's.visitor_phone', 's.visitor_company', 's.resolution', 's.lead_ref', 's.country', 's.summary', 's.last_message_at', 's.created_at');
    const bot = [];
    for (const r of botRows) {
      const last = await db('chat_messages').where({ session_id: r.sessionId, sender: 'visitor' }).orderBy('id', 'desc').first('body');
      bot.push({ ...r, lastVisitorMessage: last ? String(last.body).slice(0, 140) : null });
    }
    res.json({
      me: publicAgent(req.agent),
      bot,
      waiting: waiting.map(card),
      active: active.map(card),
      callbacks,
      available: await handoff.availability(req.agent.team),
    });
  }));

  // ---- ended chats ------------------------------------------------------------------------------------------
  // The newest ended chats, searchable by the visitor's name, e-mail or company. A supervisor sees all of them; an agent sees
  // the ones nobody handled and the ones they handled themselves (like the live lists).
  router.get('/history', wrap(async (req, res) => {
    const term = chat.clean(req.query.q, 100).toLowerCase();
    // Optional filters (all combine): lead=yes|no, outcome=resolved|unresolved|none, country, product (part of the page slug),
    // agent (the agent id who handled it, or "none" for chats nobody handled), from / to (YYYY-MM-DD, by the day it ended).
    const q = req.query;
    const day = (v, end) => { const m = /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? new Date(`${v}T${end ? '23:59:59.999' : '00:00:00'}Z`) : null; return m && !Number.isNaN(m.getTime()) ? m : null; };
    const filtered = !!(term || q.lead || q.outcome || q.country || q.product || q.agent || q.from || q.to);
    const query = db('chat_sessions as s').where('s.mode', 'closed');
    if (q.lead === 'yes') query.whereNotNull('s.lead_ref'); else if (q.lead === 'no') query.whereNull('s.lead_ref');
    if (q.outcome === 'resolved' || q.outcome === 'unresolved') query.where('s.resolution', q.outcome); else if (q.outcome === 'none') query.whereNull('s.resolution');
    if (q.country) query.whereRaw('lower(s.country) = ?', [chat.clean(q.country, 80).toLowerCase()]);
    if (q.product) query.whereRaw("lower(coalesce(s.product_slug, '')) like ?", [`%${chat.clean(q.product, 80).toLowerCase().replace(/[%_\\]/g, '')}%`]);
    if (day(q.from)) query.where('s.closed_at', '>=', day(q.from));
    if (day(q.to, true)) query.where('s.closed_at', '<=', day(q.to, true));
    const rows = await query.orderBy('s.closed_at', 'desc').limit(filtered ? 500 : 150)
      .select('s.id as sessionId', 's.page_url', 's.product_slug', 's.visitor_name', 's.visitor_email', 's.visitor_phone', 's.visitor_company', 's.resolution', 's.lead_ref', 's.country', 's.summary', 's.created_at', 's.closed_at');
    const ids = rows.map((r) => r.sessionId);
    const handoffs = ids.length ? await db('chat_handoffs as h').leftJoin('chat_agents as a', 'a.id', 'h.agent_id').whereIn('h.session_id', ids).whereNotNull('h.agent_id').select('h.session_id', 'h.agent_id', 'a.name as agentName') : [];
    const ends = ids.length ? await db('chat_messages').whereIn('session_id', ids).where({ sender: 'system' }).orderBy('id').select('session_id', 'meta') : [];
    const endedBy = {};
    for (const m of ends) {
      const event = chat.asJson(m.meta, {}).event;
      if (event === 'visitor_ended') endedBy[m.session_id] = 'visitor';
      else if (event === 'closed' && !endedBy[m.session_id]) endedBy[m.session_id] = 'agent';
    }
    const handled = {};
    for (const h of handoffs) (handled[h.session_id] = handled[h.session_id] || []).push(h);
    const out = [];
    for (const r of rows) {
      const hs = handled[r.sessionId] || [];
      if (req.agent.role !== 'supervisor' && hs.some((h) => h.agent_id !== req.agent.id)) continue;
      if (q.agent === 'none' && hs.length) continue;
      if (q.agent && q.agent !== 'none' && !hs.some((h) => String(h.agent_id) === String(q.agent))) continue;
      const last = await db('chat_messages').where({ session_id: r.sessionId, sender: 'visitor' }).orderBy('id', 'desc').first('body');
      if (term && !`${r.visitor_name || ''} ${r.visitor_email || ''} ${r.visitor_company || ''} ${last ? last.body : ''}`.toLowerCase().includes(term)) continue;
      out.push({ ...r, endedBy: endedBy[r.sessionId] || null, handledBy: hs.length ? hs[hs.length - 1].agentName : null, lastVisitorMessage: last ? String(last.body).slice(0, 140) : null });
      if (out.length >= 60) break;
    }
    res.json({ chats: out });
  }));

  // ---- one chat ---------------------------------------------------------------------------------------------
  const load = async (req, res) => {
    const id = idOf(req.params.id);
    const session = id && await db('chat_sessions').where({ id }).first();
    if (!session) { res.status(404).json({ error: 'Chat not found.' }); return null; }
    return session;
  };
  const mayAct = (req, session) => session.mode === 'human' && (session.assigned_agent_id === req.agent.id || req.agent.role === 'supervisor');
  const visibleSession = (s) => ({ id: s.id, mode: s.mode, locale: s.locale, country: s.country, pageUrl: s.page_url, productSlug: s.product_slug, name: s.visitor_name, email: s.visitor_email, phone: s.visitor_phone, company: s.visitor_company, resolution: s.resolution, leadRef: s.lead_ref, assignedAgentId: s.assigned_agent_id, summary: s.summary, startedAt: s.created_at, lastMessageAt: s.last_message_at });

  router.get('/sessions/:id', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    const drafts = await db('chat_form_drafts').where({ session_id: session.id }).orderBy('id', 'desc').limit(3).select('form_type', 'status', 'submitted_ref', 'fields');
    res.json({
      session: visibleSession(session),
      handoff: (await db('chat_handoffs').where({ session_id: session.id }).orderBy('id', 'desc').first()) || null,
      messages: await chat.messagesAfter(db, session.id, 0, 500, { internal: true }),
      forms: drafts.map((d) => ({ type: d.form_type, status: d.status, ref: d.submitted_ref })),
    });
  }));

  router.get('/sessions/:id/messages', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    res.json({ mode: session.mode, messages: await chat.messagesAfter(db, session.id, parseInt(req.query.after, 10) || 0, 500, { internal: true }) });
  }));

  router.post('/sessions/:id/accept', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    const out = await handoff.accept(req.agent, session.id);
    if (out.error) return res.status(409).json({ error: out.message, code: out.error });
    await audit(req, 'accept', session.id);
    res.json({ ok: true });
  }));

  // "/shortcut" alone is replaced by the quick reply of that name. {name} is the visitor's first name, {agent} yours.
  async function expand(text, session, agent) {
    const m = /^\/([a-z0-9_-]{1,40})$/i.exec(text.trim());
    if (!m) return text;
    const canned = await db('chat_canned_replies').where({ shortcut: m[1].toLowerCase() }).first();
    if (!canned) return null;
    return canned.body.replace(/\{name\}/g, (session.visitor_name || 'there').split(' ')[0]).replace(/\{agent\}/g, agent.name.split(' ')[0]);
  }

  router.post('/sessions/:id/messages', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    if (!mayAct(req, session)) return res.status(403).json({ error: 'This chat is not with you.' });
    const typed = chat.cleanText((req.body || {}).text);
    if (!typed) return res.status(400).json({ error: 'Please type a message.' });
    const text = await expand(typed, session, req.agent);
    if (text === null) return res.status(400).json({ error: `There is no quick reply called ${typed.trim()}.` });
    const row = await handoff.say(req.agent, session, text);
    res.status(201).json({ id: row.id, body: text });
  }));

  router.post('/sessions/:id/notes', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    const text = chat.cleanText((req.body || {}).text);
    if (!text) return res.status(400).json({ error: 'Please type a note.' });
    const row = await handoff.note(req.agent, session, text);
    res.status(201).json({ id: row.id });
  }));

  // A person on the team turns a chat into a lead: the sales team gets it in the same place as the website's forms.
  // Works for any chat the agent can see (with the assistant, with a person, ended). Missing visitor details can be
  // filled in here; the receipt to the visitor is only sent when they agreed to be contacted.
  router.post('/sessions/:id/lead', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    const b = req.body || {};
    const name = chat.clean(b.name, 120) || session.visitor_name;
    const email = chat.clean(b.email, 200).toLowerCase() || session.visitor_email;
    const phone = chat.clean(b.phone, 40) || session.visitor_phone || null;
    const company = chat.clean(b.company, 120) || session.visitor_company || null;
    const summary = chat.cleanText(b.summary, 1500);
    const intent = forms.INTENTS.includes(b.intent) ? b.intent : 'quote_request';
    if (!name) return res.status(400).json({ error: 'Add the visitor\'s name.' });
    if (!email || !isValidEmail(email)) return res.status(400).json({ error: 'Add a valid email address for the visitor.' });
    if (summary.length < 10) return res.status(400).json({ error: 'Describe what the visitor needs, in a sentence or two.' });
    if (session.lead_ref) return res.status(409).json({ error: `A lead was already created from this chat (${session.lead_ref}).`, ref: session.lead_ref });
    const hadConsent = !!session.consent_at;
    await db('chat_sessions').where({ id: session.id }).update({ visitor_name: name, visitor_email: email, visitor_phone: phone, visitor_company: company });
    const fresh = await db('chat_sessions').where({ id: session.id }).first();
    const out = await forms.createLead({ db, session: { ...fresh, consent_at: fresh.consent_at || now() }, summary, intent, sendMail: deps.sendMail || null, log, by: req.agent.name, confirmVisitor: hadConsent });
    if (out.existing) return res.status(409).json({ error: 'A lead was already created from this chat.' });
    if (!out.ref) return res.status(500).json({ error: 'The lead could not be saved. Nothing was created; try again or add it from the leads page.' });
    await chat.addMessage(db, session.id, { sender: 'system', body: `${req.agent.name} created lead ${out.ref} from this chat.`, meta: { internal: true, event: 'lead_created' } });
    await audit(req, 'lead_created', session.id, { ref: out.ref, intent });
    res.status(201).json({ ref: out.ref });
  }));

  router.post('/sessions/:id/transfer', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    if (!mayAct(req, session)) return res.status(403).json({ error: 'This chat is not with you.' });
    const to = (req.body || {}).agentId == null ? null : idOf(req.body.agentId);
    if ((req.body || {}).agentId != null && !to) return res.status(400).json({ error: 'Choose a colleague.' });
    const out = await handoff.transfer(req.agent, session, to);
    if (out.error) return res.status(409).json({ error: out.message, code: out.error });
    await audit(req, 'transfer', session.id, { to });
    res.json({ ok: true });
  }));

  router.post('/sessions/:id/close', wrap(async (req, res) => {
    const session = await load(req, res);
    if (!session) return;
    if (!mayAct(req, session)) return res.status(403).json({ error: 'This chat is not with you.' });
    await handoff.close(req.agent, session, { returnToBot: (req.body || {}).returnToBot === true });
    await audit(req, 'close', session.id, { returnToBot: (req.body || {}).returnToBot === true });
    res.json({ ok: true });
  }));

  router.post('/callbacks/:id/done', wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const moved = id && await db('chat_handoffs').where({ id, status: 'callback' }).update({ status: 'done', agent_id: req.agent.id, closed_at: now() });
    if (!moved) return res.status(404).json({ error: 'That call-back request was not found, or is already done.' });
    await audit(req, 'callback_done', null, { handoffId: id });
    await bus.publish({ ch: 'agents', type: 'queue' }).catch(() => {});
    res.json({ ok: true });
  }));

  // ---- quick replies ----------------------------------------------------------------------------------------
  const cannedFields = (body) => {
    const shortcut = chat.clean(body.shortcut, 40).toLowerCase().replace(/^\//, '');
    const title = chat.clean(body.title, 120);
    const text = chat.cleanText(body.body, 2000);
    if (!/^[a-z0-9_-]{1,40}$/.test(shortcut)) return { error: 'The shortcut may use letters, numbers, - and _ only.' };
    if (!title || !text) return { error: 'A quick reply needs a title and some text.' };
    return { values: { shortcut, title, body: text } };
  };
  router.get('/canned', wrap(async (req, res) => res.json({ replies: await db('chat_canned_replies').orderBy('shortcut') })));
  router.post('/canned', supervisorOnly, wrap(async (req, res) => {
    const f = cannedFields(req.body || {});
    if (f.error) return res.status(400).json({ error: f.error });
    if (await db('chat_canned_replies').where({ shortcut: f.values.shortcut }).first()) return res.status(400).json({ error: 'A quick reply with that shortcut already exists.' });
    const [row] = await db('chat_canned_replies').insert(f.values).returning('*');
    res.status(201).json({ reply: row });
  }));
  router.put('/canned/:id', supervisorOnly, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const f = cannedFields(req.body || {});
    if (f.error) return res.status(400).json({ error: f.error });
    const clash = await db('chat_canned_replies').where({ shortcut: f.values.shortcut }).whereNot({ id: id || 0 }).first();
    if (clash) return res.status(400).json({ error: 'A quick reply with that shortcut already exists.' });
    const [row] = id ? await db('chat_canned_replies').where({ id }).update(f.values).returning('*') : [];
    if (!row) return res.status(404).json({ error: 'Quick reply not found.' });
    res.json({ reply: row });
  }));
  router.delete('/canned/:id', supervisorOnly, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const gone = id && await db('chat_canned_replies').where({ id }).del();
    if (!gone) return res.status(404).json({ error: 'Quick reply not found.' });
    res.json({ ok: true });
  }));

  // ---- what the assistant knows -----------------------------------------------------------------------------
  // Articles, question-and-answer pairs and guidance written by the team. A change is copied into the search table
  // at once, and every instance reloads its index when it sees the new version.
  const afterKbChange = async () => { await knowledge.syncArticles(db); if (kb) await kb.reload(); };
  const articleOut = (a) => ({ id: a.id, kind: a.kind, title: a.title, question: a.question, body: a.body, category: a.category, url: a.url, locale: a.locale, active: a.active, updatedAt: a.updated_at });

  router.get('/kb/overview', wrap(async (req, res) => {
    const rows = await db('chat_kb_chunks').select('source_type').count('* as n').groupBy('source_type');
    const sources = Object.fromEntries(rows.map((r) => [r.source_type, Number(r.n)]));
    const team = await db('chat_kb_articles').select('kind').where({ active: true }).count('* as n').groupBy('kind');
    const open = await db('chat_unanswered').where({ status: 'open' }).count('* as n').first();
    const meta = await db('chat_kb_meta').where({ key: 'kb_version' }).first();
    res.json({ website: Object.entries(sources).filter(([k]) => k !== 'article').reduce((n, [, v]) => n + v, 0), sources, team: Object.fromEntries(team.map((r) => [r.kind, Number(r.n)])), unanswered: Number(open.n), version: meta ? meta.value : '0' });
  }));

  // What the assistant would find for a question, so the team can check an answer before and after writing it.
  router.get('/kb/search', wrap(async (req, res) => {
    const q = chat.clean(req.query.q, 300);
    if (!kb || q.length < 2) return res.json({ results: [], faq: null });
    const locale = /^[a-z]{2}$/.test(String(req.query.locale || '')) ? req.query.locale : 'en';
    res.json({ results: await kb.search(q, { locale, limit: 6, excerptChars: 400 }), faq: await kb.matchFaq(q, { locale }) });
  }));

  router.get('/kb/articles', wrap(async (req, res) => {
    const q = db('chat_kb_articles').orderBy('updated_at', 'desc').orderBy('id', 'desc').limit(500);
    if (knowledge.KINDS.includes(req.query.kind)) q.where({ kind: req.query.kind });
    const term = chat.clean(req.query.q, 100).toLowerCase();
    const rows = await q;
    const list = term ? rows.filter((a) => `${a.title} ${a.question || ''} ${a.body} ${a.category || ''}`.toLowerCase().includes(term)) : rows;
    res.json({ articles: list.map(articleOut) });
  }));

  router.post('/kb/articles', supervisorOnly, wrap(async (req, res) => {
    const f = knowledge.articleFields(req.body || {});
    if (f.error) return res.status(400).json({ error: f.error });
    const [row] = await db('chat_kb_articles').insert({ ...f.values, created_by: req.agent.id, updated_by: req.agent.id }).returning('*');
    // Written in answer to a question the assistant could not answer: that question is now handled.
    const from = idOf(req.body && req.body.fromUnanswered);
    if (from) {
      const norm = (q) => String(q).toLowerCase().replace(/\s+/g, ' ').trim();
      const asked = await db('chat_unanswered').where({ id: from }).first();
      // Everyone who asked the same question is answered with it.
      const same = asked ? (await db('chat_unanswered').where({ status: 'open' })).filter((r) => norm(r.question) === norm(asked.question)).map((r) => r.id) : [];
      if (same.length) await db('chat_unanswered').whereIn('id', same).update({ status: 'answered', article_id: row.id });
    }
    await afterKbChange();
    await audit(req, 'kb_article_created', null, { id: row.id, kind: row.kind });
    res.status(201).json({ article: articleOut(row) });
  }));

  router.put('/kb/articles/:id', supervisorOnly, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const f = knowledge.articleFields(req.body || {});
    if (f.error) return res.status(400).json({ error: f.error });
    const [row] = id ? await db('chat_kb_articles').where({ id }).update({ ...f.values, updated_by: req.agent.id, updated_at: db.fn.now() }).returning('*') : [];
    if (!row) return res.status(404).json({ error: 'Not found.' });
    await afterKbChange();
    await audit(req, 'kb_article_updated', null, { id: row.id, kind: row.kind });
    res.json({ article: articleOut(row) });
  }));

  router.delete('/kb/articles/:id', supervisorOnly, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const gone = id && await db('chat_kb_articles').where({ id }).del();
    if (!gone) return res.status(404).json({ error: 'Not found.' });
    await db('chat_unanswered').where({ article_id: id }).update({ article_id: null });
    await afterKbChange();
    await audit(req, 'kb_article_deleted', null, { id });
    res.json({ ok: true });
  }));

  // Questions the assistant could not answer, newest first, the same question counted once.
  router.get('/kb/unanswered', wrap(async (req, res) => {
    const status = ['open', 'answered', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
    const rows = await db('chat_unanswered').where({ status }).orderBy('id', 'desc').limit(300);
    const groups = new Map();
    for (const r of rows) {
      const key = String(r.question).toLowerCase().replace(/\s+/g, ' ').trim();
      const g = groups.get(key);
      if (g) { g.count += 1; g.ids.push(r.id); if (!g.suggestedAnswer && r.suggested_answer) { g.suggestedAnswer = r.suggested_answer; g.suggestionSource = r.suggestion_source; } if (!g.botAnswer && r.bot_answer) g.botAnswer = r.bot_answer; if (r.reason === 'agent_answer') g.reason = r.reason; }
      else groups.set(key, { id: r.id, ids: [r.id], question: r.question, reason: r.reason, locale: r.locale, count: 1, lastAsked: r.created_at, articleId: r.article_id, botAnswer: r.bot_answer || null, suggestedAnswer: r.suggested_answer || null, suggestionSource: r.suggestion_source || null });
    }
    res.json({ questions: [...groups.values()].slice(0, 100) });
  }));

  router.post('/kb/unanswered/:id/dismiss', supervisorOnly, wrap(async (req, res) => {
    const ids = [idOf(req.params.id), ...(Array.isArray(req.body && req.body.ids) ? req.body.ids.map(idOf) : [])].filter(Boolean).slice(0, 200);
    if (!ids.length) return res.status(404).json({ error: 'Not found.' });
    await db('chat_unanswered').whereIn('id', ids).update({ status: 'dismissed' });
    res.json({ ok: true });
  }));

  // ---- the team ---------------------------------------------------------------------------------------------
  router.get('/agents', wrap(async (req, res) => {
    // Everyone can see who to transfer to; only supervisors see the full list with logins turned off.
    const q = db('chat_agents').orderBy('name');
    if (req.agent.role !== 'supervisor') q.where({ active: true });
    res.json({ agents: (await q).map(publicAgent) });
  }));

  router.post('/agents', supervisorOnly, wrap(async (req, res) => {
    const b = req.body || {};
    const name = chat.clean(b.name, 200);
    const email = chat.clean(b.email, 254).toLowerCase();
    const fields = {};
    if (name.length < 2) fields.name = 'Please enter a name.';
    if (!isValidEmail(email)) fields.email = 'Please enter a valid email address.';
    else if (await db('chat_agents').where({ email }).first()) fields.email = 'A chat login with this email already exists.';
    if (typeof b.password !== 'string' || b.password.length < 10 || b.password.length > 100) fields.password = 'The password must be 10 to 100 characters.';
    if (b.role !== undefined && !ROLES.includes(b.role)) fields.role = 'The role must be agent or supervisor.';
    if (Object.keys(fields).length) return res.status(400).json({ error: 'Please check the form.', fields });
    const [row] = await db('chat_agents').insert({ name, email, password: await bcrypt.hash(b.password, 10), role: b.role || 'agent', team: chat.clean(b.team, 60) || 'sales', active: true }).returning('*');
    await audit(req, 'agent_created', null, { agentId: row.id });
    res.status(201).json({ agent: publicAgent(row) });
  }));

  // Turn a login on or off, change role, team or capacity, or set a new password. Never your own login's access.
  router.patch('/agents/:id', supervisorOnly, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const target = id && await db('chat_agents').where({ id }).first();
    if (!target) return res.status(404).json({ error: 'Agent not found.' });
    const b = req.body || {};
    const update = {};
    if (b.active !== undefined) {
      if (typeof b.active !== 'boolean') return res.status(400).json({ error: 'Say whether the login should be active.' });
      if (id === req.agent.id && !b.active) return res.status(400).json({ error: 'You cannot turn off your own login.' });
      update.active = b.active;
      if (!b.active) update.presence = 'offline';
    }
    if (b.role !== undefined) {
      if (!ROLES.includes(b.role)) return res.status(400).json({ error: 'The role must be agent or supervisor.' });
      if (id === req.agent.id && b.role !== 'supervisor') return res.status(400).json({ error: 'You cannot take the supervisor role from yourself.' });
      update.role = b.role;
    }
    if (b.team !== undefined) update.team = chat.clean(b.team, 60) || 'sales';
    if (b.maxChats !== undefined) {
      const n = parseInt(b.maxChats, 10);
      if (!Number.isInteger(n) || n < 1 || n > 20) return res.status(400).json({ error: 'Chats at once must be between 1 and 20.' });
      update.max_chats = n;
    }
    if (b.newPassword !== undefined) {
      if (id === req.agent.id) return res.status(400).json({ error: 'Use "Change password" for your own login.' });
      if (typeof b.newPassword !== 'string' || b.newPassword.length < 10 || b.newPassword.length > 100) return res.status(400).json({ error: 'The password must be 10 to 100 characters.' });
      update.password = await bcrypt.hash(b.newPassword, 10);
    }
    if (!Object.keys(update).length) return res.status(400).json({ error: 'Nothing to change.' });
    const [row] = await db('chat_agents').where({ id }).update(update).returning('*');
    await audit(req, 'agent_updated', null, { agentId: id, changed: Object.keys(update).filter((k) => k !== 'password'), passwordReset: 'password' in update });
    res.json({ agent: publicAgent(row) });
  }));

  // ---- opening hours ----------------------------------------------------------------------------------------
  router.get('/hours', wrap(async (req, res) => res.json({ hours: await handoff.getHours() })));
  router.put('/hours', supervisorOnly, wrap(async (req, res) => {
    const checked = checkHours((req.body || {}).hours === undefined ? undefined : req.body.hours);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    await handoff.setHours(checked.value);
    await audit(req, 'hours_changed', null, { hours: checked.value });
    res.json({ hours: checked.value });
  }));

  // ---- live hints for the portal ----------------------------------------------------------------------------
  router.get('/stream', wrap(async (req, res) => {
    res.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let open = true;
    const write = (chunk) => { if (open) res.write(chunk); };
    const send = (event, data) => write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const unsubscribe = bus.subscribe('agents', (event) => {
      if (event.type === 'message') send('message', { sessionId: event.sessionId, id: event.id });
      else if (event.type === 'closed') send('queue', { sessionId: event.sessionId });
      else send('queue', { sessionId: event.sessionId });
    });
    send('ready', { agent: publicAgent(req.agent) });
    const heartbeat = setInterval(() => {
      write(': ping\n\n');
      db('chat_agents').where({ id: req.agent.id }).update({ last_seen_at: now() }).catch(() => {});
    }, heartbeatMs);
    const maxAge = setTimeout(() => { send('reconnect', {}); res.end(); }, streamMaxMs);
    req.on('close', () => { open = false; clearInterval(heartbeat); clearTimeout(maxAge); unsubscribe(); });
  }));

  return router;
}

module.exports = buildRouter;
