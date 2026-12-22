// A scripted stand-in for the model, for trying the chat on a computer without an Anthropic key. It follows the same
// contract as the real bot (see utils/chatBot.js) and reacts to a few keywords:
//   "quote", "price", "buy"  a qualified lead (or the enquiry form when the visitor's email is not known)
//   "person", "manager"      connects a person
//   "wrench", "torque", "leak", "problem", "help"   an answer, then "has that resolved your question?"
// Anything else gets a short reply. It is switched on only with CHAT_SCRIPTED_BOT=yes outside production.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function scriptedBot({ session, text, onToken = () => {} }) {
  const t = String(text).toLowerCase();
  const out = {};
  let reply = 'I can help with Tritorc tools. Tell me what is going wrong or what you need, for example a torque wrench, or say "quote" to send an enquiry.';
  if (/person|manager|human|agent/.test(t)) { reply = 'Of course, I am connecting you to our team.'; out.requestHuman = 'asked'; }
  else if (/quote|price|quotation|buy|purchase/.test(t)) {
    if (session.visitor_email && session.visitor_name && session.consent_at) {
      reply = 'Thank you, that is clear. I have passed your details to our sales team, who will contact you by email.';
      out.lead = { summary: `Visitor said: ${String(text).slice(0, 400)}`, intent: 'quote_request' };
    } else { reply = 'Happy to help with that. I will ask a few quick questions.'; out.startForm = session.product_slug ? 'product' : 'contact'; }
  } else if (/wrench|torque|leak|problem|help|broken|not working/.test(t)) {
    reply = 'Our hydraulic torque wrenches cover a wide range. First check the hose couplings are fully seated, then see the [torque wrenches](/torque-wrenches) page, or use the **bolt torquing calculator**.';
    out.sources = [{ title: 'Torque wrenches', url: '/torque-wrenches' }];
    out.askResolved = true;
  }
  for (const word of reply.split(/(?<= )/)) { onToken(word); await sleep(15); }
  return { text: reply, usage: { input: 10, output: 10 }, ...out };
}

module.exports = { scriptedBot };
