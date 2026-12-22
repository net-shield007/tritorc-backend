// Handing a chat to a person: who is available, the queue, accepting, replying, transferring and closing.
//
// A chat is in one of four modes (chat_sessions.mode): bot, waiting (in the queue), human (an agent has it) and
// closed. Every change is written to the tables first and announced on the bus afterwards, like everything else in
// the chat, so a second instance or a reconnecting browser sees the same state.
//
// Availability: someone is "online" when their presence is online AND their portal was seen in the last 90 seconds
// (a closed laptop does not keep a visitor waiting), and the chat is inside the opening hours, if any are set.
// When nobody can take the chat, the visitor is offered a call-back form instead of a queue that will not move.

const chat = require('./chat');

const ONLINE_WINDOW_MS = 90 * 1000;
const HOURS_KEY = 'chat_hours';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const REASONS = ['asked', 'complaint', 'pricing', 'low_confidence', 'unresolved', 'custom', 'other'];

// ---- opening hours ----------------------------------------------------------------------------------------------
// { tz: 'Asia/Dubai', days: { mon: ['09:00', '18:00'], ... } }. No hours set means "always open". A day left out is closed.
function isOpen(hours, date = new Date()) {
  if (!hours || !hours.days) return true;
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone: hours.tz || 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  } catch { return true; }
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
  const span = hours.days[get('weekday').toLowerCase().slice(0, 3)];
  if (!Array.isArray(span)) return false;
  const time = `${get('hour')}:${get('minute')}`;
  return time >= span[0] && time < span[1];
}

// Returns { ok: true, value } or { ok: false, error } for what a supervisor typed.
function checkHours(input) {
  if (input === null) return { ok: true, value: null };
  if (!input || typeof input !== 'object' || typeof input.days !== 'object' || input.days === null) return { ok: false, error: 'Send { tz, days }.' };
  const tz = String(input.tz || 'UTC');
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return { ok: false, error: 'That time zone is not known. Use a name like Asia/Dubai.' }; }
  const days = {};
  for (const [day, span] of Object.entries(input.days)) {
    if (!DAYS.includes(day)) return { ok: false, error: `Unknown day "${day}". Use ${DAYS.join(', ')}.` };
    if (span === null) continue;
    if (!Array.isArray(span) || span.length !== 2 || !span.every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) || span[0] >= span[1]) {
      return { ok: false, error: `Hours for ${day} must be two times like ["09:00", "18:00"], opening before closing.` };
    }
    days[day] = span;
  }
  return { ok: true, value: { tz, days } };
}

// ---- the handoff service ----------------------------------------------------------------------------------------
function createHandoff({ db, bus, sendMail = null, alertTo = process.env.CHAT_HANDOFF_ALERT_TO, now = () => new Date(), log = console, waitMs } = {}) {
  const maxWait = waitMs || (parseInt(process.env.CHAT_WAIT_TIMEOUT_MS, 10) || 5 * 60 * 1000);
  const announce = (event) => bus.publish(event).catch((err) => log.error('chat: could not announce', err.message));
  const toVisitor = (sid, data) => announce({ ch: `s:${sid}`, type: 'mode', data });
  const toAgents = (event = {}) => announce({ ch: 'agents', type: 'queue', ...event });
  const system = async (sid, body, meta = {}) => {
    const row = await chat.addMessage(db, sid, { sender: 'system', body, meta });
    await announce({ ch: `s:${sid}`, type: 'message', id: row.id });
    return row;
  };
  const openHandoff = (sid) => db('chat_handoffs').where({ session_id: sid }).whereIn('status', ['waiting', 'active']).orderBy('id', 'desc').first();

  async function getHours() {
    const row = await db('chat_kb_meta').where({ key: HOURS_KEY }).first();
    return row ? chat.asJson(row.value, null) : null;
  }
  async function setHours(value) {
    await db('chat_kb_meta').where({ key: HOURS_KEY }).del();
    if (value) await db('chat_kb_meta').insert({ key: HOURS_KEY, value: JSON.stringify(value) });
  }

  async function onlineAgents(team) {
    const since = new Date(now().getTime() - ONLINE_WINDOW_MS);
    const q = db('chat_agents').where({ active: true, presence: 'online' }).andWhere('last_seen_at', '>', since);
    if (team) q.andWhere({ team });
    return q;
  }

  // { available, open, agents } for a team.
  async function availability(team = 'sales') {
    const open = isOpen(await getHours(), now());
    const agents = open ? (await onlineAgents(team)).length : 0;
    return { available: open && agents > 0, open, agents };
  }

  // What an agent sees first: the page, the product, who it is, and what the visitor said last.
  async function summarise(session) {
    const said = await db('chat_messages').where({ session_id: session.id, sender: 'visitor' }).orderBy('id', 'desc').limit(3);
    const lines = [];
    if (session.page_url) lines.push(`Page: ${session.page_url}`);
    if (session.product_slug) lines.push(`Product: ${session.product_slug}`);
    const who = [session.visitor_name, session.visitor_email, session.visitor_phone].filter(Boolean).join(', ');
    if (who) lines.push(`Visitor: ${who}`);
    if (session.visitor_company) lines.push(`Company: ${session.visitor_company}`);
    if (session.resolution === 'unresolved') lines.push('The visitor said the assistant did not resolve their question.');
    if (session.lead_ref) lines.push(`Enquiry already sent: ${session.lead_ref}`);
    if (session.country) lines.push(`Country: ${session.country}`);
    for (const m of said.reverse()) lines.push(`Said: ${String(m.body).replace(/\s+/g, ' ').slice(0, 200)}`);
    return lines.join('\n');
  }

  async function position(handoff) {
    const [{ n }] = await db('chat_handoffs').where({ status: 'waiting', team: handoff.team }).andWhere('id', '<', handoff.id).count('* as n');
    return Number(n) + 1;
  }

  // The visitor (or the bot, for them) asks for a person. Returns { available: true, position } when the chat joins
  // the queue, { available: false } when nobody can take it (the caller then offers the call-back form), or
  // { already: true } when a person already has or is about to have the chat.
  async function request(session, reason = 'asked', team = 'sales') {
    if (session.mode === 'waiting' || session.mode === 'human') return { already: true };
    if (session.mode === 'closed') return { closed: true };
    reason = REASONS.includes(reason) ? reason : 'other';
    const avail = await availability(team);
    if (!avail.available) {
      await db('chat_handoffs').insert({ session_id: session.id, reason, status: 'callback', team });
      return { available: false, open: avail.open };
    }
    const [handoff] = await db('chat_handoffs').insert({ session_id: session.id, reason, status: 'waiting', team }).returning('*');
    await db('chat_sessions').where({ id: session.id }).update({ mode: 'waiting', summary: await summarise(session) });
    const spot = await position(handoff);
    await system(session.id, spot > 1 ? `Connecting you to our team. There ${spot - 1 === 1 ? 'is 1 chat' : `are ${spot - 1} chats`} ahead of yours.` : 'Connecting you to our team. Someone will join in a moment.', { event: 'waiting', position: spot });
    await toVisitor(session.id, { mode: 'waiting', position: spot });
    await toAgents({ sessionId: session.id });
    if (sendMail && alertTo) {
      sendMail({ to: alertTo, subject: `Chat waiting for a person (#${session.id})`, text: `A visitor asked for a person in the website chat.\nReason: ${reason}\nPage: ${session.page_url || '-'}\n\nOpen the chat portal to accept it.` })
        .catch((err) => log.error('chat: handoff alert failed:', err.message));
    }
    return { available: true, position: spot, handoffId: handoff.id };
  }

  // The visitor gave up waiting, or nobody came within the wait limit: back to the bot.
  async function cancel(session, { timedOut = false } = {}) {
    const handoff = await db('chat_handoffs').where({ session_id: session.id, status: 'waiting' }).orderBy('id', 'desc').first();
    if (!handoff) return { cancelled: false };
    const moved = await db('chat_handoffs').where({ id: handoff.id, status: 'waiting' }).update({ status: timedOut ? 'callback' : 'done', closed_at: now() });
    if (!moved) return { cancelled: false }; // an agent accepted it in the meantime
    await db('chat_sessions').where({ id: session.id }).update({ mode: 'bot' });
    await toVisitor(session.id, { mode: 'bot' });
    await toAgents({ sessionId: session.id });
    return { cancelled: true };
  }

  // Called when a waiting visitor writes: if nobody has come within the wait limit, the chat goes back to the bot
  // so the visitor can leave a call-back request instead of waiting for ever.
  async function expireStale(session) {
    if (session.mode !== 'waiting') return false;
    const handoff = await db('chat_handoffs').where({ session_id: session.id, status: 'waiting' }).orderBy('id', 'desc').first();
    if (!handoff || now().getTime() - new Date(handoff.requested_at).getTime() < maxWait) return false;
    return (await cancel(session, { timedOut: true })).cancelled;
  }

  async function activeCount(agentId) {
    const [{ n }] = await db('chat_handoffs').where({ agent_id: agentId, status: 'active' }).count('* as n');
    return Number(n);
  }

  // An agent takes a waiting chat. The update only succeeds for the first agent, so two clicking together
  // never both get it.
  async function accept(agent, sessionId) {
    if ((await activeCount(agent.id)) >= (agent.max_chats || 3)) return { error: 'full', message: `You already have ${agent.max_chats || 3} chats open. Close one first.` };
    const handoff = await db('chat_handoffs').where({ session_id: sessionId, status: 'waiting' }).orderBy('id', 'desc').first();
    if (!handoff) return { error: 'gone', message: 'That chat was already taken, or the visitor left.' };
    const claimed = await db('chat_handoffs').where({ id: handoff.id, status: 'waiting' }).update({ status: 'active', agent_id: agent.id, accepted_at: now() });
    if (!claimed) return { error: 'gone', message: 'Someone else just took that chat.' };
    await db('chat_sessions').where({ id: sessionId }).update({ mode: 'human', assigned_agent_id: agent.id });
    await system(sessionId, `${agent.name} from Tritorc has joined the chat.`, { event: 'joined', agent: agent.name });
    await toVisitor(sessionId, { mode: 'human', agent: agent.name });
    await toAgents({ sessionId });
    return { handoff: { ...handoff, status: 'active', agent_id: agent.id } };
  }

  async function say(agent, session, text) {
    const row = await chat.addMessage(db, session.id, { sender: 'agent', body: text, agentId: agent.id });
    await db('chat_handoffs').where({ session_id: session.id, status: 'active' }).whereNull('first_reply_at').update({ first_reply_at: now() });
    await announce({ ch: `s:${session.id}`, type: 'message', id: row.id });
    await announce({ ch: 'agents', type: 'message', sessionId: session.id, id: row.id });
    return row;
  }

  async function note(agent, session, text) {
    const row = await chat.addMessage(db, session.id, { sender: 'agent', body: text, agentId: agent.id, meta: { internal: true } });
    await announce({ ch: 'agents', type: 'message', sessionId: session.id, id: row.id });
    return row;
  }

  // To a named colleague, or back to the queue (to: null) for whoever is free.
  async function transfer(agent, session, to) {
    const handoff = await db('chat_handoffs').where({ session_id: session.id, status: 'active' }).orderBy('id', 'desc').first();
    if (!handoff) return { error: 'not_active', message: 'This chat is not with an agent.' };
    if (to) {
      const target = await db('chat_agents').where({ id: to, active: true }).first();
      if (!target) return { error: 'no_agent', message: 'That colleague was not found or is turned off.' };
      if (target.id === agent.id) return { error: 'self', message: 'That is you.' };
      await db('chat_handoffs').where({ id: handoff.id }).update({ agent_id: target.id });
      await db('chat_sessions').where({ id: session.id }).update({ assigned_agent_id: target.id });
      await system(session.id, `${target.name} has taken over the chat.`, { event: 'transferred', agent: target.name });
      await toVisitor(session.id, { mode: 'human', agent: target.name });
    } else {
      await db('chat_handoffs').where({ id: handoff.id }).update({ status: 'waiting', agent_id: null, requested_at: now() });
      await db('chat_sessions').where({ id: session.id }).update({ mode: 'waiting', assigned_agent_id: null });
      await system(session.id, 'Passing you to a colleague. One moment please.', { event: 'requeued' });
      await toVisitor(session.id, { mode: 'waiting' });
    }
    await toAgents({ sessionId: session.id });
    return { ok: true };
  }

  // The agent finishes: the chat ends, or goes back to the bot if the visitor may carry on there.
  async function close(agent, session, { returnToBot = false } = {}) {
    await db('chat_handoffs').where({ session_id: session.id }).whereIn('status', ['waiting', 'active']).update({ status: 'done', closed_at: now() });
    if (returnToBot) {
      await db('chat_sessions').where({ id: session.id }).update({ mode: 'bot', assigned_agent_id: null });
      await system(session.id, `${agent.name} has ended the conversation. You are back with the Tritorc assistant: ask me anything else.`, { event: 'back_to_bot' });
      await toVisitor(session.id, { mode: 'bot' });
    } else {
      await db('chat_sessions').where({ id: session.id }).update({ mode: 'closed', closed_at: now(), assigned_agent_id: null });
      await system(session.id, 'This chat has ended. Thank you for contacting Tritorc.', { event: 'closed' });
      await toVisitor(session.id, { mode: 'closed' });
    }
    await toAgents({ sessionId: session.id });
    return { ok: true };
  }

  return { availability, request, cancel, expireStale, accept, say, note, transfer, close, summarise, position, openHandoff, getHours, setHours, onlineAgents, system };
}

module.exports = { createHandoff, isOpen, checkHours, ONLINE_WINDOW_MS, REASONS, DAYS };
