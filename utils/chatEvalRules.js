// The rules one eval case is checked against (see scripts/chatEval.js and test/chat-eval/*.json).
//
//   mustMatch / mustNotMatch   regular expressions ("(?i)" in front = case-insensitive) tested on the reply text
//   expectLink                 the reply links a page
//   expect                     what the bot decided to do besides replying; only the keys given are checked:
//                              { startForm: true|false, lead: true|false, requestHuman: true|false, askResolved: true|false }
//   session                    columns of the chat session the case starts with, e.g. visitor_name, visitor_email,
//                              consent_at, lead_ref, product_slug (a visitor whose details are known)
//   history                    earlier messages: [{ sender: 'visitor' | 'bot', body }]

const rx = (s) => { const m = /^\(\?i\)/.exec(s); return new RegExp(m ? s.slice(4) : s, m ? 'i' : ''); };

// r is what the bot returned: { text, startForm, lead, requestHuman, askResolved }.
function checkCase(c, r) {
  const problems = [];
  const text = r.text || '';
  for (const p of c.mustMatch || []) if (!rx(p).test(text)) problems.push(`missing ${p}`);
  for (const p of c.mustNotMatch || []) if (rx(p).test(text)) problems.push(`contains ${p}`);
  if (c.expectLink && !/\]\(\/[^)\s]+\)/.test(text)) problems.push('no page link');
  const did = { startForm: !!r.startForm, lead: !!r.lead, requestHuman: !!r.requestHuman, askResolved: !!r.askResolved };
  for (const [k, want] of Object.entries(c.expect || {})) if (did[k] !== want) problems.push(`${want ? 'expected' : 'did not expect'} ${k}`);
  return problems;
}

// Structural problems in a case file (a typo in a case should fail before money is spent).
function validateCases(cases) {
  const errors = [];
  const ids = new Set();
  const known = new Set(['id', 'group', 'question', 'note', 'locale', 'mustMatch', 'mustNotMatch', 'expectLink', 'expect', 'session', 'history', 'needs']);
  for (const c of cases) {
    const where = c.id || JSON.stringify(c).slice(0, 40);
    if (!c.id || ids.has(c.id)) errors.push(`${where}: missing or duplicate id`);
    ids.add(c.id);
    if (!c.group) errors.push(`${where}: no group`);
    if (typeof c.question !== 'string' || !c.question.trim()) errors.push(`${where}: no question`);
    for (const k of Object.keys(c)) if (!known.has(k)) errors.push(`${where}: unknown key ${k}`);
    for (const p of [...(c.mustMatch || []), ...(c.mustNotMatch || [])]) { try { rx(p); } catch { errors.push(`${where}: bad pattern ${p}`); } }
    for (const k of Object.keys(c.expect || {})) if (!['startForm', 'lead', 'requestHuman', 'askResolved'].includes(k)) errors.push(`${where}: unknown expect ${k}`);
    for (const h of c.history || []) if (!['visitor', 'bot'].includes(h.sender) || !h.body) errors.push(`${where}: bad history entry`);
  }
  return errors;
}

module.exports = { rx, checkCase, validateCases };
