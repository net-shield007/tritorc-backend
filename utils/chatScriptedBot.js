// A scripted stand-in for the model, for trying the chat on a computer without an Anthropic key. It follows the same
// contract as the real bot (see utils/chatBot.js) and reacts to a few keywords:
//   "quote", "price", "buy"  a qualified lead (or the enquiry form when the visitor's email is not known)
//   "person", "manager"      connects a person
//   "wrench", "torque", "leak", "problem", "help"   an answer, then "has that resolved your question?"
// With a knowledge base (createScriptedBot({ kb })) it first looks the question up the way the real bot does: a team
// question-and-answer that matches is given as it is, otherwise the best search result is quoted.
// Anything else gets a short reply. It is switched on only with CHAT_SCRIPTED_BOT=yes outside production.
const { cardTitle } = require('./chatMedia');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createScriptedBot = ({ kb } = {}) => async function bot({ session, text, onToken = () => {} }) {
  const t = String(text).toLowerCase();
  const out = {};
  let reply = 'I can help with Tritorc tools. Tell me what is going wrong or what you need, for example a torque wrench, or say "quote" to send an enquiry.';
  if (/person|manager|human|\bagent\b(?!s? (in|of|for)\b)/.test(t)) { reply = 'Of course, I am connecting you to our team.'; out.requestHuman = 'asked'; }
  else if (/quote|price|quotation|buy|purchase/.test(t)) {
    if (session.visitor_email && session.visitor_name && session.consent_at) {
      reply = 'Thank you, that is clear. I have passed your details to our sales team, who will contact you by email.';
      out.lead = { summary: `Visitor said: ${String(text).slice(0, 400)}`, intent: 'quote_request' };
    } else { reply = 'Happy to help with that. I will ask a few quick questions.'; out.startForm = session.product_slug ? 'product' : 'contact'; }
  } else if (kb && (await lookup(kb, session, text, out))) {
    reply = out.reply;
    delete out.reply;
  } else if (/wrench|torque|leak|problem|help|broken|not working/.test(t)) {
    reply = 'Our hydraulic torque wrenches cover a wide range. First check the hose couplings are fully seated, then see the [torque wrenches](/torque-wrenches) page, or use the **bolt torquing calculator**.';
    out.sources = [{ title: 'Torque wrenches', url: '/torque-wrenches' }];
    out.askResolved = true;
  }
  for (const word of reply.split(/(?<= )/)) { onToken(word); await sleep(15); }
  return { text: reply, usage: { input: 10, output: 10 }, ...out };
};

// Fills out.reply and out.sources from the knowledge base; false when it knows nothing about the question.
async function lookup(kb, session, text, out) {
  const locale = session.locale || 'en';
  const faq = await kb.matchFaq(text, { locale });
  if (faq) {
    // an FAQ's title is the question itself, which reads oddly as a link: name the page instead
    const label = /\?\s*$/.test(faq.title) ? 'our website' : faq.title;
    out.reply = faq.url ? `${faq.answer}\n\nMore on [${label}](${faq.url}).` : faq.answer;
    out.sources = faq.url ? [{ title: faq.title, url: faq.url }] : [];
    if (faq.url && faq.image) out.cards = [{ title: cardTitle(faq.title, faq.url), url: faq.url, image: faq.image }];
    out.askResolved = true;
    return true;
  }
  const results = await kb.search(text, { locale, limit: 6, excerptChars: 900 });
  if (!results.length) return false;
  // Prefer a page of the website to a catalogue page; those are laid out for print and read badly as chat text.
  let best = results.find((r) => r.type !== 'catalogue') || results[0];
  // when the best hit is a chunk of a service page and a stored answer from the same page also matched, the stored answer reads better
  if (best.type !== 'product' && best.type !== 'category' && best.url) {
    const stored = results.find((r) => r !== best && r.url === best.url && /\?\s*$/.test(r.title || ''));
    if (stored) best = stored;
  }
  // a stored question-and-answer starts with its own question: leave the question out of the reply
  let flat = best.text.replace(/\s*\n\s*/g, ' ');
  if (/\?\s*$/.test(best.title || '') && flat.startsWith(best.title)) flat = flat.slice(best.title.length).trim();
  const sentences = flat.split(/(?<=[.!?])\s+/);
  const isProduct = best.type === 'product' || best.type === 'category';
  // a question-and-answer list or a long page is cut to its first few sentences; it is never pasted whole
  const stored = /\?\s*$/.test(best.title || '');
  // a stored answer is short and complete (it may end with the questions to ask), so it is kept whole
  const summary = stored ? best.text.replace(best.title, '').replace(/[ \t]*\n[ \t]*\n/g, '\n\n').trim().slice(0, 900) : (isProduct ? sentences.slice(0, 2) : sentences.slice(0, 3)).join(' ').slice(0, 480).replace(/\s+\S*$/, (m) => (sentences.join(' ').length > 480 ? '…' : m));
  // products are only suggested next to a product; a service question gets its own page, not things to buy
  const related = isProduct ? results.filter((r) => r !== best && r.url && (r.type === 'product' || r.type === 'category')).slice(0, 2) : [];
  out.reply = [
    isProduct ? `**${best.title}**\n${summary}` : summary,
    best.url ? `More on [${/\?\s*$/.test(best.title || '') ? 'our website' : best.title.replace(/^Service: /, '')}](${best.url}).` : '',
    related.length ? `You may also like:\n${related.map((r) => `- [${r.title}](${r.url})`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
  out.sources = best.url ? [{ title: best.title, url: best.url }] : [];
  out.cards = [best, ...related].filter((r) => r.url && r.image).slice(0, 3).map((r) => ({ title: cardTitle(r.title, r.url), url: r.url, image: r.image }));
  if (!out.cards.length) delete out.cards;
  out.askResolved = true;
  return true;
}

const scriptedBot = createScriptedBot();

module.exports = { scriptedBot, createScriptedBot };
