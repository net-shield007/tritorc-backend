// The learning loop: collect what went wrong, collect what our people said instead, draft better answers, and let the
// team publish them. The assistant never changes its own knowledge: a person reads every suggestion first.

const DRAFT_MODEL = 'claude-haiku-5-5';
const NEEDS_HUMAN = 'NEEDS_HUMAN';
const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// The question a bot message answered: the visitor message just before it.
async function questionBefore(db, sessionId, messageId) {
  const row = await db('chat_messages').where({ session_id: sessionId, sender: 'visitor' }).andWhere('id', '<', messageId).orderBy('id', 'desc').first();
  return row ? cut(row.body, 400) : '';
}

// Records a question once per message. Returns the row, or null when it was already recorded or has no question.
async function record(db, { sessionId, question, reason, botAnswer = null, suggestedAnswer = null, suggestionSource = null, answerMessageId = null, locale = null }) {
  const q = cut(question, 400);
  if (!q) return null;
  if (answerMessageId) {
    const same = await db('chat_unanswered').where({ session_id: sessionId, answer_message_id: answerMessageId, reason }).first();
    if (same) return null;
  }
  const [row] = await db('chat_unanswered').insert({
    session_id: sessionId, question: q, reason, locale, status: 'open',
    bot_answer: botAnswer ? String(botAnswer).slice(0, 4000) : null,
    suggested_answer: suggestedAnswer ? String(suggestedAnswer).slice(0, 3000) : null,
    suggestion_source: suggestedAnswer ? suggestionSource : null,
    answer_message_id: answerMessageId,
  }).returning('*');
  return row;
}

// A visitor marked a bot message as not helpful.
async function recordNotHelpful(db, session, botMessage, reason = 'thumbs_down') {
  const question = await questionBefore(db, session.id, botMessage.id);
  return record(db, { sessionId: session.id, question, reason, botAnswer: botMessage.body, answerMessageId: botMessage.id, locale: session.locale });
}

// "No, not yet": the last bot answer before the question was asked.
async function recordUnresolved(db, session) {
  const answers = await db('chat_messages').where({ session_id: session.id, sender: 'bot' }).orderBy('id', 'desc').limit(6);
  const answer = answers.find((m) => !(m.meta && (typeof m.meta === 'string' ? m.meta : JSON.stringify(m.meta)).includes('"choices"')) && String(m.body).length > 40 && !/^Has that resolved/i.test(m.body));
  if (!answer) return null;
  return recordNotHelpful(db, session, answer, 'unresolved');
}

// What our own people answered in chats: each visitor question followed by an agent reply becomes a suggestion with
// that reply as the answer. Replies a person wrote are the best material there is, but they may contain names,
// prices or promises, so they are only ever suggestions for a person to edit.
async function mineAgentAnswers(db, { sinceId = 0, limit = 500 } = {}) {
  const msgs = await db('chat_messages').whereIn('sender', ['visitor', 'agent']).andWhere('id', '>', sinceId).orderBy('session_id').orderBy('id').limit(limit * 4);
  let made = 0, session = null, question = null;
  for (const m of msgs) {
    if (m.session_id !== session) { session = m.session_id; question = null; }
    if (m.sender === 'visitor') { question = m; continue; }
    const internal = m.meta && (typeof m.meta === 'string' ? /"internal":\s*true/.test(m.meta) : m.meta.internal);
    if (!question || internal || cut(m.body, 5000).length < 60) continue;
    const s = await db('chat_sessions').where({ id: m.session_id }).first();
    const row = await record(db, { sessionId: m.session_id, question: question.body, reason: 'agent_answer', suggestedAnswer: m.body, suggestionSource: 'agent', answerMessageId: m.id, locale: s && s.locale });
    if (row) made += 1;
    question = null;
    if (made >= limit) break;
  }
  return made;
}

// Drafts an answer for a recorded question from what the knowledge base holds. The model may only use the search
// results; when they do not cover the question it says so and the row stays for a person to answer.
const DRAFT_SYSTEM = `You write a draft answer for the Tritorc team to review before it is published on tritorc.com's chat assistant. Tritorc makes industrial bolting tools, tube tools, on-site machining tools and related services.
Use ONLY the search results given. Do not add figures, models, prices, delivery times or capabilities that are not in them. If the results do not answer the question, reply with exactly ${NEEDS_HUMAN}.
Write the answer the way the assistant should say it to a visitor: a one-sentence answer first, then at most a short list of specifics. Plain text, no links unless a result gives a page path (use it as /path). No greeting, no sign-off. Under 120 words. Reply in the language of the question.`;

async function draftAnswers({ db, client, kb, model = DRAFT_MODEL, limit = 20, log = console }) {
  const rows = await db('chat_unanswered').where({ status: 'open' }).whereNull('suggested_answer').orderBy('id', 'desc').limit(limit);
  let drafted = 0, needHuman = 0;
  for (const r of rows) {
    const results = await kb.search(r.question, { locale: r.locale || 'en', limit: 6 });
    if (!results.length) { needHuman += 1; continue; }
    const context = results.map((x, i) => `[${i + 1}] ${x.title}${x.url ? ` (${x.url})` : ''}\n${cut(x.text, 900)}`).join('\n\n');
    const prior = r.bot_answer ? `\n\nThe assistant answered this before, and the visitor found it unhelpful:\n${cut(r.bot_answer, 600)}` : '';
    let text = '';
    try {
      const res = await client.messages.create({ model, max_tokens: 400, system: DRAFT_SYSTEM, messages: [{ role: 'user', content: `Visitor question: ${r.question}${prior}\n\nSearch results:\n${context}` }] });
      text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    } catch (err) { log.error('chat learn: draft failed:', err.message); continue; }
    if (!text || text.includes(NEEDS_HUMAN)) { needHuman += 1; continue; }
    await db('chat_unanswered').where({ id: r.id }).update({ suggested_answer: text.slice(0, 3000), suggestion_source: 'draft' });
    drafted += 1;
  }
  return { drafted, needHuman, looked: rows.length };
}

module.exports = { record, recordNotHelpful, recordUnresolved, mineAgentAnswers, draftAnswers, questionBefore, NEEDS_HUMAN, DRAFT_SYSTEM };
