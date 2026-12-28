// Shared helpers for website chat: input cleaning, login tokens, the daily usage guard and the table reads
// the routes share.
//
// Visitor and agent tokens are signed with a secret derived from JWT_SECRET plus a label, the same way the
// careers portal does it, so a chat token never passes the leads dashboard or HR middleware and the other
// way round.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('./jwtSecret');

const MODES = ['bot', 'waiting', 'human', 'closed'];
const MAX_TEXT = 2000;

const clean = (value, max) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
// Message text keeps line breaks and tabs.
const cleanText = (value, max = MAX_TEXT) =>
  typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '').trim().slice(0, max) : '';

const asJson = (value, fallback) => {
  if (typeof value === 'string') { try { return JSON.parse(value); } catch { return fallback; } }
  return value == null ? fallback : value;
};

// ---- tokens -------------------------------------------------------------------------------------------------
const secretFor = (kind) => crypto.createHmac('sha256', getJwtSecret()).update(`chat:${kind}`).digest('hex');

function signToken(kind, payload, expiresIn) {
  return jwt.sign({ ...payload, kind }, secretFor(kind), { expiresIn });
}
function verifyToken(kind, token) {
  const data = jwt.verify(token, secretFor(kind));
  if (data.kind !== kind) throw new Error('wrong token kind');
  return data;
}
// Reads "Authorization: Bearer <token>" and puts the payload on req[key]. The token is never read from the
// URL: URLs end up in the request log.
function requireToken(kind, key) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'No chat session.' });
    try {
      req[key] = verifyToken(kind, token);
      next();
    } catch {
      res.status(401).json({ error: 'This chat session has ended.' });
    }
  };
}

// ---- daily usage guard ---------------------------------------------------------------------------------------
const intEnv = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const caps = () => ({
  dailyMessages: intEnv('CHAT_DAILY_MESSAGE_CAP', 3000),
  dailyTokens: intEnv('CHAT_DAILY_TOKEN_CAP', 2000000),
  sessionMessages: intEnv('CHAT_SESSION_MESSAGE_CAP', 40),
});

const dayKey = (date) => date.toISOString().slice(0, 10);

// { ok: true } or { ok: false, reason }. Checked before every bot answer; when it fails the visitor gets a
// fixed message offering a person or the contact form and no model call is made.
async function checkBudget(db, now = new Date(), limits = caps()) {
  const row = await db('chat_usage').where({ day: dayKey(now) }).first();
  if (!row) return { ok: true };
  if (row.messages >= limits.dailyMessages) return { ok: false, reason: 'daily_messages' };
  if (row.input_tokens + row.output_tokens >= limits.dailyTokens) return { ok: false, reason: 'daily_tokens' };
  return { ok: true };
}

// Adds to today's counters. Update first, insert if there is no row yet, and update again if another request
// inserted it in between, so two answers finishing at once never lose a count.
async function recordUsage(db, { messages = 0, input = 0, output = 0 } = {}, now = new Date()) {
  const day = dayKey(now);
  const bump = async () => {
    const row = await db('chat_usage').where({ day }).first();
    if (!row) return 0;
    return db('chat_usage').where({ day }).update({
      messages: row.messages + messages,
      input_tokens: row.input_tokens + input,
      output_tokens: row.output_tokens + output,
      updated_at: now,
    });
  };
  if (await bump()) return;
  try {
    await db('chat_usage').insert({ day, messages, input_tokens: input, output_tokens: output, updated_at: now });
  } catch {
    await bump();
  }
}

// ---- table reads --------------------------------------------------------------------------------------------
// How a message looks to the browser. Internal notes never leave the server (they are not stored in this table
// for visitors to read: an agent note has meta.internal and is filtered out in the query).
const publicMessage = (row) => ({
  id: row.id,
  sender: row.sender,
  body: row.body,
  meta: asJson(row.meta, {}),
  at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  agent: row.agent_name || undefined,
});

// `internal: true` (agents only) keeps the agents' private notes in the list; visitors never get them.
async function messagesAfter(db, sessionId, afterId = 0, limit = 200, { internal = false } = {}) {
  const rows = await db('chat_messages as m')
    .leftJoin('chat_agents as a', 'a.id', 'm.agent_id')
    .where('m.session_id', sessionId)
    .andWhere('m.id', '>', afterId)
    .orderBy('m.id')
    .limit(limit)
    .select('m.*', 'a.name as agent_name');
  // `lookups` is the assistant's own memory of what it searched: it is not part of the message anyone is shown.
  return rows.filter((r) => internal || !asJson(r.meta, {}).internal).map(publicMessage).map(({ meta: { lookups, ...meta }, ...m }) => ({ ...m, meta }));
}

async function addMessage(db, sessionId, { sender, body, agentId = null, meta = {} }) {
  const [row] = await db('chat_messages')
    .insert({ session_id: sessionId, sender, body, agent_id: agentId, meta: JSON.stringify(meta) })
    .returning('*');
  await db('chat_sessions').where({ id: sessionId }).update({ last_message_at: db.fn.now() });
  return row;
}

module.exports = {
  MODES, MAX_TEXT, clean, cleanText, asJson,
  signToken, verifyToken, requireToken,
  caps, checkBudget, recordUsage, dayKey,
  publicMessage, messagesAfter, addMessage,
};
