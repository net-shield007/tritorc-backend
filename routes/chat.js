// Public website chat API for visitors. Mounted at /api/chat (before the 100 MB body parser: it has its own
// small limit). Only mounted when CHAT_ENABLED=true.
//
//   POST /session    start a chat -> { token, session }            (rate limited, honeypot, optional Turnstile). Takes the
//                    visitor's name, email, phone, company and consent; greet:true saves the assistant's introduction as the first message
//   GET  /messages   the chat so far + its mode                    (Bearer token; ?after=<message id>)
//   POST /message    visitor says something -> the bot answers over the stream, or an agent sees it
//   GET  /stream     server-sent events: message, token, mode, ready, reconnect (Bearer token)
//   POST /form/start   open an enquiry form in the chat ({ form: 'product' | 'contact' }), for a "Get a quote" button
//   POST /choice     the visitor pressed a button the assistant showed ("Yes, resolved", "Connect me with a person" ...)
//   POST /handoff   ask for a person ("Talk to a person" button); POST /handoff/cancel goes back to the bot
//   POST /end        the visitor ends the chat
//   POST /feedback   thumbs up or down on a bot answer (Bearer token)
//   POST /reindex    re-reads the CMS into the bot's knowledge (header x-reindex-key; for the CMS webhook and cron)
//
// Realtime works like this: every change is written to the table first, then announced on the bus. A stream
// listens on its chat's channel and, on any announcement, reads what it has not sent yet, so a dropped
// connection, a second App Runner instance or a missed announcement can never lose or repeat a message. The
// browser reconnects with Last-Event-ID (the last message id it saw) and picks up where it left off. Streams
// are closed after STREAM_MAX_MS on purpose, well under App Runner's request time limit, and the browser
// reconnects at once.
const crypto = require('crypto');
const express = require('express');
const chat = require('../utils/chat');
const { createRateLimiter } = require('../utils/rateLimit');
const { createGate } = require('../utils/gate');
const { ipCountryCode } = require('../utils/ipCountry');
const { isValidEmail } = require('../utils/mailer');
const forms = require('../utils/chatForms');
const learn = require('../utils/chatLearn');
const { createHandoff } = require('../utils/chatHandoff');
const { placeholderBot, CAPPED_REPLY, SESSION_CAPPED_REPLY } = require('../utils/chatBot');

const GREETING = "Hi, I am Tritorc's virtual assistant. How may I help you?";
// Where a visitor can start with one tap.
const STARTERS = ['Which torque wrench do I need?', 'Find tube tools for my tube size', 'What on-site services do you offer?', 'I need a quotation'];
const RESOLVED_CHOICES = { kind: 'resolved', options: [{ id: 'resolved_yes', label: 'Yes, resolved' }, { id: 'resolved_no', label: 'No, not yet' }] };
const HANDOFF_CHOICES = { kind: 'handoff', options: [{ id: 'human', label: 'Connect me with a person' }, { id: 'continue', label: 'Tell the assistant more' }] };
const FALLBACK_REPLY = 'Sorry, something went wrong on our side. Please try again, or ask to talk to a person.';
const HISTORY_TURNS = 30;
const MEMORY_MESSAGE_CHARS = 2000;
const MEMORY_LOOKUP_CHARS = 6000;

function buildRouter(deps = {}) {
  const router = express.Router();
  const db = deps.db || require('knex')(require('../knexfile').development);
  const bus = deps.bus;
  if (!bus) throw new Error('chat router needs a bus');
  const bot = deps.bot || placeholderBot;
  const log = deps.log || console;
  const now = deps.now || (() => new Date());
  const heartbeatMs = deps.heartbeatMs || 15000;
  const streamMaxMs = deps.streamMaxMs || 90000;
  // Opening a stream reads the database. When every visitor's page reconnects at once this must queue rather than take
  // every connection (the same database serves the whole site).
  const streamGate = deps.streamGate || createGate(Number(process.env.CHAT_STREAM_DB_CONCURRENCY) || 10);
  const startLimit = deps.startLimiter || createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 });
  const sessionLimit = deps.sessionLimiter || createRateLimiter({ limit: 15, windowMs: 60 * 1000 });
  const ipLimit = deps.ipLimiter || createRateLimiter({ limit: 60, windowMs: 60 * 1000 });
  const verifyTurnstile = deps.verifyTurnstile || defaultTurnstile;
  // Confirmation and team emails go out only where mail is set up; without it the enquiry is still saved.
  const mailer = require('../utils/mailer');
  const sendMail = deps.sendMail !== undefined ? deps.sendMail : (mailer.isConfigured() ? mailer.sendMail : null);
  const extractFields = deps.extractFields;
  const handoff = deps.handoff || createHandoff({ db, bus, sendMail, now, log });
  const visitorOnly = chat.requireToken('visitor', 'visitor');

  router.use(express.json({ limit: '16kb' }));

  const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
  const tooMany = (res, wait) => {
    res.set('Retry-After', String(wait));
    return res.status(429).json({ error: 'You are sending messages too quickly. Please wait a moment.', code: 'rate_limited' });
  };
  const channel = (sid) => `s:${sid}`;
  const announce = (event) => bus.publish(event).catch((err) => log.error('chat: could not announce', err.message));
  // Saves what the form assistant says as bot messages (a question, the review card ...) and announces each.
  const storeBot = async (sid, replies) => {
    let last = null;
    for (const r of replies) {
      last = await chat.addMessage(db, sid, { sender: 'bot', body: r.body, meta: r.meta || {} });
      await announce({ ch: channel(sid), type: 'message', id: last.id });
    }
    return last;
  };

  // ---- start a chat -----------------------------------------------------------------------------------------
  router.post('/session', wrap(async (req, res) => {
    const body = req.body || {};
    const hit = startLimit.take(req.ip);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    if (body.website) return res.status(201).json({ ok: true }); // honeypot: pretend success
    if (!(await verifyTurnstile(body.turnstileToken))) return res.status(400).json({ error: 'Could not verify you are human. Please try again.', code: 'captcha' });

    const email = chat.clean(body.email, 254);
    const pageUrl = chat.clean(body.pageUrl, 500);
    const locale = chat.clean(body.locale, 20);
    const row = {
      locale: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(locale) ? locale : null,
      region: chat.clean(body.region, 40) || null,
      country: ipCountryCode(req) || null,
      page_url: /^(https?:\/\/|\/)/.test(pageUrl) ? pageUrl : null,
      product_slug: chat.clean(body.product, 200) || null,
      user_agent: chat.clean(req.headers['user-agent'], 200) || null,
      visitor_name: chat.clean(body.name, 200) || null,
      visitor_email: email && isValidEmail(email) ? email : null,
      visitor_phone: chat.clean(body.phone, 60) || null,
      visitor_company: chat.clean(body.company, 200) || null,
      consent_at: body.consent === true ? now() : null,
    };
    const [session] = await db('chat_sessions').insert(row).returning('*');
    // The assistant introduces itself: a real message in the chat, so the agent who later reads it sees the whole story.
    if (body.greet === true) {
      await chat.addMessage(db, session.id, { sender: 'bot', body: GREETING, meta: { event: 'greeting', suggestions: STARTERS } });
    }
    await announce({ ch: 'agents', type: 'queue', sessionId: session.id });
    const token = chat.signToken('visitor', { sid: session.id }, '24h');
    res.status(201).json({ token, session: { id: session.id, mode: session.mode } });
  }));

  // ---- read the chat ----------------------------------------------------------------------------------------
  router.get('/messages', visitorOnly, wrap(async (req, res) => {
    const session = await db('chat_sessions').where({ id: req.visitor.sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    const after = parseInt(req.query.after, 10) || 0;
    res.json({ mode: session.mode, messages: await chat.messagesAfter(db, session.id, after) });
  }));

  // ---- the visitor says something ---------------------------------------------------------------------------
  router.post('/message', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const hit = sessionLimit.take(`s:${sid}`);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    const ipHit = ipLimit.take(req.ip);
    if (!ipHit.allowed) return tooMany(res, ipHit.retryAfterSec);

    const text = chat.cleanText((req.body || {}).text);
    if (!text) return res.status(400).json({ error: 'Please type a message.' });
    const session = await db('chat_sessions').where({ id: sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    if (session.mode === 'closed') return res.status(409).json({ error: 'This chat has ended.', code: 'closed' });

    const limits = chat.caps();
    const [{ count }] = await db('chat_messages').where({ session_id: sid, sender: 'visitor' }).count('* as count');
    if (Number(count) >= limits.sessionMessages) return res.status(429).json({ error: SESSION_CAPPED_REPLY, code: 'session_cap' });

    const memory = await recentHistory(db, sid, HISTORY_TURNS);
    const visitorMsg = await chat.addMessage(db, sid, { sender: 'visitor', body: text });
    await announce({ ch: channel(sid), type: 'message', id: visitorMsg.id });
    // The team's inbox also lists chats the assistant is handling, so it hears about this one.
    if (session.mode === 'bot') await announce({ ch: 'agents', type: 'queue', sessionId: sid });

    // Nobody came within the wait limit: back to the bot, with a call-back request instead of more waiting.
    if (session.mode === 'waiting' && await handoff.expireStale(session)) {
      await storeBot(sid, [{ body: 'Sorry for the wait: nobody from our team is free just now.', meta: { event: 'wait_expired' } }]);
      const fresh = await db('chat_sessions').where({ id: sid }).first();
      const last = await openForm(fresh, 'callback', '');
      return res.status(201).json({ id: visitorMsg.id, replyId: last ? last.id : undefined, expired: true });
    }

    // With a person in the chat, the bot stays out of it: the agent portal is told, and that is all.
    if (session.mode !== 'bot') {
      await announce({ ch: 'agents', type: 'message', sessionId: sid, id: visitorMsg.id });
      return res.status(201).json({ id: visitorMsg.id });
    }

    // An open enquiry form takes the visitor's words as its answers: no model call, so no cost. A question that
    // is not an answer ("what is the delivery time?") goes to the bot below, and the form's question follows it.
    let reprompt = null;
    const draft = await forms.activeDraft(db, sid);
    if (draft) {
      const out = await forms.handleMessage({ db, session, draft, text, now: now(), sendMail, log });
      if (!out.pass) {
        const last = await storeBot(sid, out.replies);
        return res.status(201).json({ id: visitorMsg.id, replyId: last ? last.id : undefined, form: true });
      }
      reprompt = out.reprompt;
    }

    const budget = await chat.checkBudget(db, now());
    if (!budget.ok) {
      const reply = await chat.addMessage(db, sid, { sender: 'bot', body: CAPPED_REPLY, meta: { capped: budget.reason } });
      await announce({ ch: channel(sid), type: 'message', id: reply.id });
      return res.status(201).json({ id: visitorMsg.id, replyId: reply.id, capped: true });
    }

    // The request stays open while the bot answers (the reply itself travels over the stream): App Runner can
    // slow a container that has no request in flight, and a finished-looking request would invite that.
    const streamId = `b${now().getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const streamer = makeStreamer(bus, channel(sid), streamId, log);
    let replyRow;
    let formToStart = null;
    let humanReason = null;
    let leadToSend = null;
    let askResolved = false;
    try {
      const result = await bot({ session, text, ...memory, onToken: streamer.push });
      if (result.startForm && !reprompt) formToStart = result.startForm;
      if (result.requestHuman) humanReason = result.requestHuman;
      if (result.lead && !result.requestHuman) leadToSend = result.lead;
      askResolved = !!result.askResolved && !result.requestHuman && !result.startForm && !result.lead;
      await streamer.end();
      const meta = { streamId };
      if (Array.isArray(result.sources) && result.sources.length) meta.sources = result.sources;
      if (Array.isArray(result.cards) && result.cards.length) meta.cards = result.cards.slice(0, 3);
      if (result.lookups) meta.lookups = result.lookups;
      if (Array.isArray(result.suggestions) && result.suggestions.length) meta.suggestions = result.suggestions.slice(0, 3);
      replyRow = await chat.addMessage(db, sid, { sender: 'bot', body: chat.cleanText(result.text, 8000), meta });
      await chat.recordUsage(db, { messages: 1, input: result.usage?.input || 0, output: result.usage?.output || 0 }, now());
    } catch (err) {
      await streamer.end();
      log.error('chat: bot failed:', err);
      replyRow = await chat.addMessage(db, sid, { sender: 'bot', body: FALLBACK_REPLY, meta: { streamId, error: true } });
    }
    await announce({ ch: channel(sid), type: 'message', id: replyRow.id });

    // After the answer: the open form asks its question again, or the bot has just offered a new form.
    try {
      if (humanReason) await connectToPerson(session, humanReason, text);
      else if (reprompt) await storeBot(sid, [reprompt]);
      else if (formToStart) await openForm(session, formToStart, text);
      else if (leadToSend) await sendLead(session, leadToSend);
      else if (askResolved && !(await askedRecently(sid))) await storeBot(sid, [{ body: 'Has that resolved your question?', meta: { choices: RESOLVED_CHOICES } }]);
    } catch (err) {
      log.error('chat: could not continue the form:', err.message);
    }
    res.status(201).json({ id: visitorMsg.id, replyId: replyRow.id });
  }));

  // True when the visitor was already asked "has that resolved your question?" in the last few messages.
  async function askedRecently(sid) {
    const rows = await db('chat_messages').where({ session_id: sid }).whereIn('sender', ['visitor', 'bot']).orderBy('id', 'desc').limit(6).select('meta');
    return rows.some((r) => chat.asJson(r.meta, {}).choices);
  }

  // The assistant judged the visitor a qualified lead: save it where the website's forms save theirs, once per chat,
  // and tell the visitor the reference.
  async function sendLead(session, lead) {
    const out = await forms.createLead({ db, session, summary: lead.summary, intent: lead.intent, sendMail, log });
    if (out.ref) {
      return storeBot(session.id, [{ body: `Your enquiry has been sent to our sales team. Your reference is ${out.ref}${sendMail ? `, and a confirmation is on its way to ${session.visitor_email}` : ''}. We hope to welcome you to our Tritorc family soon. Is there anything else I can help you with?`, meta: { event: 'lead_created', ref: out.ref } }]);
    }
    if (out.error === 'save_failed' || out.error === 'no_details') {
      return storeBot(session.id, [{ body: 'Sorry, something went wrong and your enquiry has not reached our sales team yet. Please email it to response@tritorc.com, or ask to talk to a person.', meta: { event: 'lead_failed' } }]);
    }
    return null; // already sent from this chat: the assistant has said so
  }

  // Opens an enquiry form: saves the first question (or the review card, if the visitor's words already covered
  // everything) as a bot message. Extraction runs on the visitor's own words only and spends a few tokens.
  async function openForm(session, formType, text) {
    const started = await forms.start({ db, session, formType, text, extract: extractFields, now: now() });
    if (started.usage && (started.usage.input || started.usage.output)) await chat.recordUsage(db, { messages: 0, input: started.usage.input, output: started.usage.output }, now());
    return storeBot(session.id, started.replies);
  }

  // Sends the chat to the queue for a person; if nobody can take it, offers the call-back form instead. An open
  // enquiry form is dropped first: the visitor wants a person, not another question.
  async function connectToPerson(session, reason, text) {
    await db('chat_form_drafts').where({ session_id: session.id }).whereIn('status', ['collecting', 'review']).update({ status: 'abandoned', updated_at: db.fn.now() });
    const out = await handoff.request(session, reason);
    if (out.available === false) await openForm(session, 'callback', text);
    return out;
  }

  // A button the assistant showed: "Has that resolved your question?" -> yes / no, then "connect me with a person" or
  // "tell the assistant more". Only the buttons on the latest message work, and nothing here calls the model.
  router.post('/choice', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const hit = sessionLimit.take(`s:${sid}`);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    const id = chat.clean((req.body || {}).id, 40);
    const session = await db('chat_sessions').where({ id: sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    if (session.mode === 'closed') return res.status(409).json({ error: 'This chat has ended.', code: 'closed' });
    if (session.mode !== 'bot') return res.status(409).json({ error: 'You are already talking to our team.', code: 'not_bot' });
    const last = await db('chat_messages').where({ session_id: sid }).whereIn('sender', ['visitor', 'bot', 'agent']).orderBy('id', 'desc').first();
    const choices = last ? chat.asJson(last.meta, {}).choices : null;
    const option = choices && choices.options.find((o) => o.id === id);
    if (!option) return res.status(409).json({ error: 'That choice is no longer available.', code: 'stale' });

    const said = await chat.addMessage(db, sid, { sender: 'visitor', body: option.label });
    await announce({ ch: channel(sid), type: 'message', id: said.id });
    let reply = null;
    if (id === 'resolved_yes') {
      await db('chat_sessions').where({ id: sid }).update({ resolution: 'resolved', resolved_at: now() });
      reply = await storeBot(sid, [{ body: 'Thank you for your time, we hope to have resolved your query to your satisfaction. Is there anything else I can help you with?', meta: { event: 'resolved' } }]);
    } else if (id === 'resolved_no') {
      await db('chat_sessions').where({ id: sid }).update({ resolution: 'unresolved', resolved_at: now() });
      await learn.recordUnresolved(db, await db('chat_sessions').where({ id: sid }).first()).catch((err) => console.error('chat: could not queue an unresolved answer', err.message));
      reply = await storeBot(sid, [{ body: 'I am sorry I have not fully sorted that out. I can connect you with someone from our team, or you can tell me a bit more and I will try again.', meta: { choices: HANDOFF_CHOICES } }]);
    } else if (id === 'continue') {
      reply = await storeBot(sid, [{ body: 'Of course. What else can you tell me about it?', meta: { event: 'continue' } }]);
    } else if (id === 'human') {
      await connectToPerson(await db('chat_sessions').where({ id: sid }).first(), 'unresolved', '');
    }
    res.status(201).json({ id: said.id, replyId: reply ? reply.id : undefined });
  }));

  // The widget's "Talk to a person" button.
  router.post('/handoff', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const hit = sessionLimit.take(`s:${sid}`);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    const session = await db('chat_sessions').where({ id: sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    if (session.mode === 'closed') return res.status(409).json({ error: 'This chat has ended.', code: 'closed' });
    const out = await connectToPerson(session, 'asked', '');
    if (out.already) return res.json({ already: true, mode: session.mode });
    res.status(201).json(out.available ? { queued: true, position: out.position } : { queued: false, callback: true });
  }));

  // The visitor stops waiting for a person and goes back to the assistant.
  router.post('/handoff/cancel', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const session = await db('chat_sessions').where({ id: sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    const out = await handoff.cancel(session);
    if (out.cancelled) await storeBot(sid, [{ body: 'No problem, you are back with the Tritorc assistant. What else can I help you with?', meta: { event: 'handoff_cancelled' } }]);
    res.json({ cancelled: out.cancelled });
  }));

  // The widget's "Get a quote" button: opens a form without going through the bot.
  router.post('/form/start', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const hit = sessionLimit.take(`s:${sid}`);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    const formType = (req.body || {}).form;
    if (!forms.FORMS[formType]) return res.status(400).json({ error: 'Unknown form.', code: 'unknown_form' });
    const session = await db('chat_sessions').where({ id: sid }).first();
    if (!session) return res.status(404).json({ error: 'Chat not found.' });
    if (session.mode !== 'bot') return res.status(409).json({ error: 'You are already talking to our team. Tell them what you need, or ask for the enquiry form later.', code: 'not_bot' });
    if (formType === 'product' && !session.product_slug) return res.status(400).json({ error: 'Open this chat from a product page to ask about a product, or use the general enquiry.', code: 'no_product' });
    const last = await openForm(session, formType, '');
    res.status(201).json({ replyId: last ? last.id : undefined });
  }));

  // ---- the visitor ends the chat ----------------------------------------------------------------------------
  router.post('/end', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const [session] = await db('chat_sessions').where({ id: sid }).whereNot({ mode: 'closed' })
      .update({ mode: 'closed', closed_at: now() }).returning('*');
    if (session) {
      await db('chat_handoffs').where({ session_id: sid }).whereIn('status', ['waiting', 'active']).update({ status: 'done', closed_at: now() });
      // For the team only (the visitor never sees it): who ended the chat, so the transcript tells the whole story.
      await chat.addMessage(db, sid, { sender: 'system', body: 'The visitor ended the chat.', meta: { internal: true, event: 'visitor_ended' } });
      await announce({ ch: channel(sid), type: 'mode', data: { mode: 'closed' } });
      await announce({ ch: 'agents', type: 'closed', sessionId: sid });
    }
    res.json({ ok: true });
  }));

  // ---- thumbs up / down on a bot answer -----------------------------------------------------------------------
  router.post('/feedback', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const hit = sessionLimit.take(`f:${sid}`);
    if (!hit.allowed) return tooMany(res, hit.retryAfterSec);
    const body = req.body || {};
    const messageId = parseInt(body.messageId, 10);
    if (![1, -1].includes(body.rating) || !Number.isInteger(messageId)) return res.status(400).json({ error: 'Send a messageId and a rating of 1 or -1.' });
    const message = await db('chat_messages').where({ id: messageId, session_id: sid, sender: 'bot' }).first();
    if (!message) return res.status(404).json({ error: 'That answer was not found in this chat.' });
    const values = { rating: body.rating, comment: chat.clean(body.comment, 500) || null };
    const existing = await db('chat_feedback').where({ session_id: sid, message_id: messageId }).first();
    if (existing) await db('chat_feedback').where({ id: existing.id }).update(values);
    else await db('chat_feedback').insert({ session_id: sid, message_id: messageId, ...values });
    // A not-helpful answer goes to the team's review list, so the next answer to that question can be better.
    if (body.rating === -1) await learn.recordNotHelpful(db, await db('chat_sessions').where({ id: sid }).first(), message).catch((err) => console.error('chat: could not queue a not-helpful answer', err.message));
    res.json({ ok: true });
  }));

  // ---- re-read the CMS ----------------------------------------------------------------------------------------
  // Runs to completion before answering: the work needs the request kept open (see /message). The caller
  // (a CMS webhook or a scheduled job) does not need to wait for the answer.
  router.post('/reindex', wrap(async (req, res) => {
    const key = deps.reindexKey !== undefined ? deps.reindexKey : process.env.CHAT_REINDEX_KEY;
    if (!key || !deps.reindex) return res.status(503).json({ error: 'Re-indexing is not set up.' });
    const sent = String(req.headers['x-reindex-key'] || '');
    const same = crypto.timingSafeEqual(crypto.createHash('sha256').update(sent).digest(), crypto.createHash('sha256').update(key).digest());
    if (!same) return res.status(401).json({ error: 'Not allowed.' });
    const result = await deps.reindex();
    res.status(result.skipped ? 409 : 200).json(result);
  }));

  // ---- the live stream --------------------------------------------------------------------------------------
  router.get('/stream', visitorOnly, wrap(async (req, res) => {
    const sid = req.visitor.sid;
    const session = await streamGate.run(() => db('chat_sessions').where({ id: sid }).first());
    if (!session) return res.status(404).json({ error: 'Chat not found.' });

    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();

    let lastId = parseInt(req.headers['last-event-id'], 10) || parseInt(req.query.after, 10) || 0;
    let open = true;
    const write = (chunk) => { if (open) res.write(chunk); };
    const send = (event, data, id) => write(`${id != null ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    // One thing at a time, in order: a burst of announcements must not interleave their database reads.
    let chain = Promise.resolve();
    const enqueue = (fn) => { chain = chain.then(fn).catch((err) => log.error('chat stream:', err)); };
    const catchUp = async () => {
      for (;;) {
        const rows = await streamGate.run(() => chat.messagesAfter(db, sid, lastId, 200));
        for (const m of rows) { send('message', m, m.id); lastId = m.id; }
        if (rows.length < 200) break;
      }
    };

    // Listen first, then read what is already stored, so nothing slips through the gap.
    const unsubscribe = bus.subscribe(channel(sid), (event) => {
      if (event.type === 'token') enqueue(() => send('token', { streamId: event.streamId, text: event.text }));
      else if (event.type === 'mode') enqueue(() => send('mode', event.data));
      else enqueue(catchUp); // a new message, or 'resync' after the database connection came back
    });
    send('ready', { mode: session.mode });
    enqueue(catchUp);

    const heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs);
    const maxAge = setTimeout(() => { send('reconnect', {}); res.end(); }, streamMaxMs);
    req.on('close', () => {
      open = false;
      clearInterval(heartbeat);
      clearTimeout(maxAge);
      unsubscribe();
    });
  }));

  return router;
}

// Groups the bot's output into small chunks and announces them in order. Chunks are kept short: a bus event
// has a size limit, and a few words at a time reads as smooth typing.
function makeStreamer(bus, ch, streamId, log) {
  let buffer = '';
  let chain = Promise.resolve();
  const flush = () => {
    if (!buffer) return;
    const text = buffer;
    buffer = '';
    chain = chain.then(() => bus.publish({ ch, type: 'token', streamId, text })).catch((err) => log.error('chat: token not sent', err.message));
  };
  return {
    push(chunk) {
      buffer += String(chunk);
      while (buffer.length >= 400) { // never let one event grow large
        const text = buffer.slice(0, 400);
        buffer = buffer.slice(400);
        chain = chain.then(() => bus.publish({ ch, type: 'token', streamId, text })).catch((err) => log.error('chat: token not sent', err.message));
      }
      if (buffer.length >= 24) flush();
    },
    async end() { flush(); await chain; },
  };
}

// What the bot remembers of this chat: the last turns word for word, the visitor's earlier questions from before
// those, and what the assistant looked up for its recent answers. An agent's private notes are never part of it.
async function recentHistory(db, sid, turns) {
  const all = (await db('chat_messages').where({ session_id: sid }).whereIn('sender', ['visitor', 'bot', 'agent'])
    .orderBy('id', 'desc').limit(200).select('sender', 'body', 'meta'))
    .map((r) => ({ sender: r.sender, body: String(r.body || ''), meta: chat.asJson(r.meta, {}) }))
    .filter((r) => !r.meta.internal)
    .reverse();
  const history = all.slice(-turns).map((r) => ({ sender: r.sender, body: r.body.slice(0, MEMORY_MESSAGE_CHARS) }));
  const earlier = all.slice(0, -turns).filter((r) => r.sender === 'visitor').slice(-20).map((r) => r.body.slice(0, 160));
  const lookups = [];
  let size = 0;
  for (let i = all.length - 1; i >= 0 && lookups.length < 6; i -= 1) {
    const found = all[i].meta.lookups;
    if (!found) continue;
    if (size + found.length > MEMORY_LOOKUP_CHARS) break;
    size += found.length;
    lookups.unshift(found);
  }
  return { history, earlier, lookups };
}

// Cloudflare Turnstile. Off (everyone passes) unless TURNSTILE_SECRET is set. The visitor's IP is not sent.
async function defaultTurnstile(token) {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) return true;
  if (!token || typeof token !== 'string') return false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: new URLSearchParams({ secret, response: token }),
    });
    return !!(await r.json()).success;
  } catch {
    return false;
  }
}

module.exports = buildRouter;
