// A scripted stand-in for the model, for trying the chat on a computer without an Anthropic key. It follows the same
// contract as the real bot (see utils/chatBot.js) and reacts to a few keywords:
//   "quote", "price", "buy"  a qualified lead (or the enquiry form when the visitor's email is not known)
//   "person", "manager"      connects a person
//   "wrench", "torque", "leak", "problem", "help"   an answer, then "has that resolved your question?"
// With a knowledge base (createScriptedBot({ kb })) it first looks the question up the way the real bot does: a team
// question-and-answer that matches is given as it is, otherwise the best search result is quoted.
// Anything else gets a short reply. It is switched on only with CHAT_SCRIPTED_BOT=yes outside production.
const { cardTitle, sharesWord } = require('./chatMedia');
const { tensionersCovering } = require('./chatSearch');
const { lookupNut, SOCKET_NOTE } = require('./chatNutSizes');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every product answer ends with what the team needs to recommend the right one (pressure range, size, power ...).
const GENERIC_ASK = ['What pressure or capacity range are you looking for?', 'What size or quantity do you need?'];
const askBlock = (questions) => `To recommend the right one, please tell me:\n${(questions && questions.length ? questions.slice(0, 3) : GENERIC_ASK).map((q) => `- ${q}`).join('\n')}`;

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
  // A tensioning load in the message ("I need 514 kN pulling force"): say which tensioner series cover it and ask only for what is missing.
  const load = /(\d+(?:[.,]\d+)?)\s*(?:kn|kilo ?newtons?)\b/i.exec(text);
  if (load) {
    const kn = Number(load[1].replace(',', '.'));
    const series = tensionersCovering(await kb.tensionerSeries({ locale }), kn);
    if (series.length) {
      const flatGiven = /\b(\d{2,3})\s*mm\b/i.test(text) && /\b(a\/f|af|across flat|nut)\b/i.test(text);
      const entry = await kb.askEntryFor('Bolt tensioners', { locale, limit: 6 });
      const left = ((entry && entry.questions) || ['Bolt or stud size', 'Number of bolts']).filter((q) => !/tensioning force/i.test(q) && !(flatGiven && /across flat/i.test(q))).slice(0, 2);
      const fmt = (n) => Number(n).toLocaleString('en-US');
      out.reply = [
        `${fmt(kn)} kN is within the load range of these Tritorc bolt tensioners:\n${series.slice(0, 3).map((s) => `- [${s.title}](${s.url}): ${fmt(s.minKn)} to ${fmt(s.maxKn)} kN${s.maxBar ? `, up to ${fmt(s.maxBar)} bar` : ''}${s.boltMin ? `, bolts ${s.boltMin} to ${s.boltMax}` : ''}`).join('\n')}`,
        `${flatGiven ? 'I have noted your nut size. ' : ''}The exact model also depends on the nut and bolt size and the space around the joint, so our engineers confirm the final choice.`,
        left.length ? `To narrow it down, please tell me:\n${left.map((q) => `- ${q}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n');
      out.sources = [];
      out.cards = series.slice(0, 3).filter((s) => s.image).map((s) => ({ title: s.title, url: s.url, image: s.image }));
      if (!out.cards.length) delete out.cards;
      out.askResolved = false;
      return true;
    }
  }
  // A nut or bolt size ("nut across flat for M30", "socket for 46 mm nut"): answered from the size table, not from a search hit.
  const nut = /\b(nut|socket|a\/f|across flat|across flats|spanner)\b/i.test(text) ? lookupNut(text) : null;
  if (nut && nut.nuts.length) {
    out.reply = [nut.text, SOCKET_NOTE, 'If you tell me the bolt size, the number of bolts and the torque or tensioning force you need, I can point you to the right tool.'].join('\n\n');
    out.sources = [{ title: 'Nut across flat sizes and sockets', url: '/tools/bolt-torquing-calculator' }];
    out.askResolved = false;
    return true;
  }
  const results = await kb.search(text, { locale, limit: 6, excerptChars: 1500 });
  if (!results.length) return false;
  // A model number in the question (HPL-101, TBP-150) that a catalogue page lists: answer from that page, and show the
  // website's pages that go with it. A document the assistant does not have (wiring diagram, manual) is not promised.
  const compact = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const models = (text.match(/\b[A-Za-z]{2,5}[- ]?\d{2,4}[A-Za-z]?\b/g) || []).map(compact);
  const spec = models.length && results.find((r) => r.type === 'catalogue' && models.some((m) => compact(r.text).includes(m)));
  if (spec && !results.some((r) => r.type !== 'catalogue' && models.some((m) => compact(r.text).includes(m)))) {
    const name = String(spec.heading || spec.title).replace(/^Page \d+:\s*/i, '').trim();
    const lines = spec.text.split('\n').map((l) => l.trim()).filter(Boolean);
    // a model rebuilt from its catalogue table (TSL-10, THL-14 ...) is already clean text: shown as written, one line per section
    const rebuilt = /^Source: .*catalogue, page \d+\.$/.test(lines[lines.length - 1] || '');
    const stop = lines.findIndex((l) => /^advantages\b/i.test(l));
    const raw = (stop > 0 ? lines.slice(0, stop) : lines).filter((l) => l !== name);
    // "TECHNICAL DATA <column names>" is followed by "Capacity" and the row of values: put them side by side
    const facts = [];
    if (rebuilt) facts.push(...lines.slice(1, -1));
    for (let i = 0; i < raw.length && !rebuilt && facts.length < 18; i++) {
      if (/^technical data\b/i.test(raw[i])) {
        const cols = [raw[i].replace(/^technical data\s*/i, '')];
        let j = i + 1;
        while (j < raw.length - 1 && /^[A-Za-z .\/-]{3,30}$/.test(raw[j]) && !/\d/.test(raw[j])) cols.push(raw[j++]);
        const heads = cols.join(' ').split(/\s+(?=(?:Drive Type|Power Rating|Max\. Pressure|Flow Rate|Capacity)\b)/).map((h) => h.trim().toLowerCase()).filter(Boolean);
        facts.push(`Technical data: ${raw[j] || ''} (${heads.join(', ')})`);
        i = j;
      } else facts.push(raw[i]);
    }
    const pages = await kb.pagesFor(name, { locale, limit: 2 });
    const services = await kb.servicesFor(name, { locale, limit: 1 });
    const entry = await kb.askEntryFor(name, { locale });
    const questions = entry ? entry.questions : [];
    // the product pages for the model, and the category the team entry belongs to (for a power pack: all pumps and power packs)
    if (entry && entry.url) for (const p of await kb.pagesFor(entry.name, { locale, limit: 2 })) if (!pages.some((x) => x.url === p.url)) pages.push(p);
    const doc = /\b(wiring diagram|wiring|circuit diagram|schematic|drawing|manual|data ?sheet|cad|certificate)\b/i.exec(text);
    out.reply = [
      rebuilt ? `**${name}**\n${lines[0]}\n${facts.map((l) => `- ${l}`).join('\n')}\n\n_${lines[lines.length - 1]}_` : `**${name}**\nFrom our catalogue:\n${facts.map((l) => `- ${l}`).join('\n')}`,
      doc ? `I do not have the ${doc[1].toLowerCase()} in this chat. Our team can help with it: email response@tritorc.com with the model number, or ask me to connect you with a person.` : '',
      pages.length ? `See it on our website:\n${pages.map((r) => `- [${r.title}](${r.url})`).join('\n')}` : '',
      services.length ? `Our service for this:\n${services.map((r) => `- [${r.title}](${r.url})`).join('\n')}` : '',
      askBlock(questions),
    ].filter(Boolean).join('\n\n');
    out.sources = [];
    out.cards = [...pages, ...services].filter((r) => r.image).slice(0, 3).map((r) => ({ title: cardTitle(r.title, r.url), url: r.url, image: r.image }));
    if (!out.cards.length) delete out.cards;
    out.askResolved = true;
    return true;
  }
  // Prefer a page of the website to a catalogue page; those are laid out for print and read badly as chat text.
  let best = results.find((r) => r.type !== 'catalogue') || results[0];
  // when the best hit is a chunk of a service page and a stored answer from the same page also matched, the stored answer reads better
  if (best.type !== 'product' && best.type !== 'category' && best.url) {
    const stored = results.find((r) => r !== best && r.url === best.url && /\?\s*$/.test(r.title || ''));
    if (stored) best = stored;
  }
  // the best chunk of a product page can be an FAQ about warranty; the overview says what the product is
  if ((best.type === 'product' || best.type === 'category') && best.heading !== 'Overview' && best.url) { const o = await kb.overviewFor(best.url, { locale }); if (o) best = { ...best, text: o }; }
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
  const questions = isProduct ? await kb.questionsFor(best.title, { locale }) : [];
  const figures = isProduct && best.url ? await kb.specsFor(best.url, { locale }) : [];
  const related = isProduct ? results.filter((r) => r.url !== best.url && r.url && (r.type === 'product' || r.type === 'category') && sharesWord(best.title, r.title)).slice(0, 2) : [];
  out.reply = [
    isProduct ? `**${best.title}**\n${summary}` : summary,
    figures.length ? `Key figures:\n${figures.map((l) => `- ${l}`).join('\n')}` : '',
    best.url ? `More on [${/\?\s*$/.test(best.title || '') ? 'our website' : best.title.replace(/^Service: /, '')}](${best.url}).` : '',
    related.length ? `You may also like:\n${related.map((r) => `- [${r.title}](${r.url})`).join('\n')}` : '',
    isProduct ? askBlock(questions) : '',
  ].filter(Boolean).join('\n\n');
  out.sources = best.url ? [{ title: best.title, url: best.url }] : [];
  out.cards = [best, ...related].filter((r) => r.url && r.image).slice(0, 3).map((r) => ({ title: cardTitle(r.title, r.url), url: r.url, image: r.image }));
  if (!out.cards.length) delete out.cards;
  out.askResolved = true;
  return true;
}

const scriptedBot = createScriptedBot();

module.exports = { scriptedBot, createScriptedBot };
