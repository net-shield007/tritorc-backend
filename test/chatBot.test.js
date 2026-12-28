// The Claude bot with a scripted stand-in for the model: what it asks the model, how it runs tools, what it
// refuses to let through, and what it logs. No real model is called.
process.env.JWT_SECRET = 'test-secret-for-chat';
const test = require('node:test');
const assert = require('node:assert/strict');
const { newDb } = require('pg-mem');
const chatMigration = require('../migrations/20261222100000_create_chat');
const kbMigration = require('../migrations/20261222110000_create_chat_kb');
const detailsMigration = require('../migrations/20261222140000_chat_visitor_details');
const { reindex } = require('../utils/chatIndexer');
const { createKnowledgeBase } = require('../utils/chatSearch');
const bots = require('../utils/chatBot');
const { fakeClient } = require('./fixtures/chatFakeClient');
const { fakeCms } = require('./fixtures/chatCms');

const quiet = { error() {}, warn() {}, log() {} };
const TSL = '/torque-wrenches/hydraulic-torque-wrenches-tsl-series';

async function setup(rounds) {
  const knex = newDb().adapters.createKnex();
  await chatMigration.up(knex);
  await kbMigration.up(knex);
  await detailsMigration.up(knex);
  await reindex({ db: knex, locales: ['en'], get: fakeCms(), log: quiet });
  const kb = createKnowledgeBase({ db: knex, refreshMs: 0 });
  const client = fakeClient(rounds);
  const bot = bots.createClaudeBot({ client, kb, db: knex, log: quiet });
  const [session] = await knex('chat_sessions').insert({ locale: 'en', page_url: '/torque-wrenches' }).returning('*');
  const run = (text, history = [], over = {}) => {
    const tokens = [];
    return bot({ session: { ...session, ...over }, text, history, onToken: (t) => tokens.push(t) }).then((r) => ({ ...r, tokens }));
  };
  return { knex, client, run, session };
}
const search = (query) => ({ name: 'search_knowledge', input: { query } });
const toolResult = (client, call, i = 0) => client.calls[call].messages.at(-1).content[i];

test('a near-identical FAQ question is answered from the stored answer: no model call, no cost, with a link', async () => {
  const s = await setup([]);
  const r = await s.run('Does the wrench need a reaction arm?');
  assert.equal(s.client.calls.length, 0);
  assert.match(r.text, /reaction force/);
  assert.ok(r.text.includes(`](${TSL})`));
  assert.deepEqual(r.usage, { input: 0, output: 0 });
  assert.deepEqual(r.sources, [{ title: 'TSL Series Hydraulic Torque Wrench', url: TSL }]);
  assert.equal(r.tokens.join(''), r.text, 'what was streamed is exactly what is stored');
  await s.knex.destroy();
});

test('the model is asked with Haiku, low effort, a cached fixed prompt, a separate context block and strict tools', async () => {
  const s = await setup([{ text: 'Hello.' }]);
  await s.run('Hi there, who are you?');
  const call = s.client.calls[0];
  assert.equal(call.model, 'claude-haiku-5-5');
  assert.deepEqual(call.output_config, { effort: 'low' });
  assert.equal(call.thinking, undefined);
  assert.equal(call.temperature, undefined, 'Haiku 5.5 rejects sampling settings');
  assert.equal(call.system[0].text, bots.SYSTEM_PROMPT);
  assert.deepEqual(call.system[0].cache_control, { type: 'ephemeral' });
  assert.equal(call.system[1].cache_control, undefined);
  assert.match(call.system[1].text, /page language en/);
  assert.match(call.system[1].text, /\/torque-wrenches/);
  assert.deepEqual(call.tools.map((t) => t.name), ['search_knowledge', 'find_torque_tool', 'find_tensioner', 'find_nut_size', 'find_tube_tool', 'start_form', 'ask_resolved', 'create_lead', 'request_human']);
  assert.ok(call.tools.every((t) => t.strict === true && t.input_schema.additionalProperties === false));
  assert.deepEqual(call.messages, [{ role: 'user', content: 'Hi there, who are you?' }]);
  await s.knex.destroy();
});

test('search results go back to the model as a tool result, and the final answer keeps real links only', async () => {
  const s = await setup([
    { tools: [search('hydraulic torque wrench 4500 Nm')] },
    { text: `The [TSL series](${TSL}) fits. Also see [this](https://evil.example/pay) and https://evil.example/x or ask at /contact-us.` },
  ]);
  const r = await s.run('Which wrench goes up to 4500 Nm?');
  assert.equal(s.client.calls.length, 2);
  const second = s.client.calls[1].messages;
  assert.equal(second.at(-2).role, 'assistant');
  assert.equal(second.at(-2).content.at(-1).type, 'tool_use');
  const result = toolResult(s.client, 1);
  assert.equal(result.type, 'tool_result');
  assert.equal(result.tool_use_id, 'tu_1_0');
  assert.equal(JSON.parse(result.content).results[0].url, TSL);
  assert.ok(r.text.includes(`[TSL series](${TSL})`));
  assert.ok(r.text.includes('[this]') === false && r.text.includes('this'), 'a bad link keeps its words but loses the address');
  assert.doesNotMatch(r.text, /evil\.example/);
  assert.deepEqual(r.usage, { input: 200, output: 40 });
  assert.deepEqual(r.sources, [{ title: 'TSL Series Hydraulic Torque Wrench', url: TSL }]);
  await s.knex.destroy();
});

test('cache reads and writes count towards the daily token budget', async () => {
  const s = await setup([{ text: 'Hi.', usage: { input_tokens: 10, cache_creation_input_tokens: 500, cache_read_input_tokens: 2000, output_tokens: 7 } }]);
  const r = await s.run('Hello there friend');
  assert.deepEqual(r.usage, { input: 2510, output: 7 });
  await s.knex.destroy();
});

test('a question the search cannot answer is logged for the team, and the visitor still gets a reply', async () => {
  const s = await setup([{ tools: [search('zzzz qqqq')] }, { text: 'I do not have that information. Please use /contact-us.' }]);
  const r = await s.run('Do you make zzzz qqqq?');
  assert.match(r.text, /contact-us/);
  assert.equal(JSON.parse(toolResult(s.client, 1).content).results.length, 0);
  const row = await s.knex('chat_unanswered').first();
  assert.equal(row.reason, 'no_results');
  assert.equal(row.question, 'Do you make zzzz qqqq?');
  assert.equal(row.session_id, s.session.id);
  await s.knex.destroy();
});

test('a question that found something is not logged as unanswered', async () => {
  const s = await setup([{ tools: [search('tube expander')] }, { text: 'Yes.' }]);
  await s.run('Do you sell a tube expander?');
  assert.equal(await s.knex('chat_unanswered').first(), undefined);
  await s.knex.destroy();
});

test('the torque lookup lists wrenches whose range covers the value, in newton-metres or foot-pounds', async () => {
  const s = await setup([
    { tools: [{ name: 'find_torque_tool', input: { torque: 1500, unit: 'Nm' } }, { name: 'find_torque_tool', input: { torque: 1000, unit: 'ft-lb' } }] },
    { text: 'Done.' },
  ]);
  await s.run('Which wrench for 1500 Nm?');
  const a = JSON.parse(toolResult(s.client, 1, 0).content);
  const b = JSON.parse(toolResult(s.client, 1, 1).content);
  assert.ok(a.matches.length > 0 && a.matches.every((m) => m.rangeNm[0] <= 1500 && 1500 <= m.rangeNm[1]));
  assert.equal(b.torqueNm, 1356);
  assert.ok(b.matches.every((m) => m.rangeNm[0] <= 1356 && 1356 <= m.rangeNm[1]));
  assert.match(a.note, /bolt-torquing-calculator/);
  await s.knex.destroy();
});

test('a torque outside every range returns the nearest wrenches and says so, never an invented match', async () => {
  const s = await setup([]);
  const tools = await bots.torqueTools(s.knex, 900000, 'Nm');
  assert.deepEqual(tools.matches, []);
  assert.ok(tools.nearest.length === 2 && tools.nearest.every((m) => m.rangeNm[1] < 900000));
  assert.match(tools.note, /No wrench range covers/);
  await s.knex.destroy();
});

test('the torque lookup reads the live calculator settings when there are some', async () => {
  const s = await setup([]);
  await s.knex.schema.createTable('calculator_config_versions', (t) => {
    t.increments('id'); t.string('product'); t.integer('version'); t.jsonb('config'); t.string('note'); t.string('created_by'); t.string('changes'); t.timestamp('created_at').defaultTo(s.knex.fn.now());
  });
  await s.knex('calculator_config_versions').insert({ product: 'torque', version: 1, config: JSON.stringify({ tools: [{ model: 'LIVE-1', series: 'X', drive: 'd', min: 10, max: 20 }] }) });
  const r = await bots.torqueTools(s.knex, 15, 'Nm');
  assert.deepEqual(r.matches.map((m) => m.model), ['LIVE-1']);
  await s.knex.destroy();
});

test('bad tool input from the model is answered with an error result, and the conversation carries on', async () => {
  const s = await setup([
    { tools: [
      { name: 'find_torque_tool', input: { torque: -5, unit: 'Nm' } },
      { name: 'find_torque_tool', input: { torque: 100, unit: 'stone' } },
      { name: 'find_torque_tool', input: { torque: '100', unit: 'Nm' } },
      { name: 'search_knowledge', input: { query: 5 } },
      { name: 'do_something_else', input: {} },
    ] },
    { text: 'Sorry, I could not look that up.' },
  ]);
  const r = await s.run('weird');
  assert.equal(s.client.calls.length, 2);
  const results = s.client.calls[1].messages.at(-1).content;
  assert.equal(results.length, 5);
  assert.ok(results.every((x) => x.is_error === true));
  assert.match(r.text, /could not look that up/);
  await s.knex.destroy();
});

test('a failing search tool is reported to the model as an error, not thrown at the visitor', async () => {
  const s = await setup([{ tools: [search('torque')] }, { text: 'I could not search just now.' }]);
  const bot = bots.createClaudeBot({ client: s.client, kb: { matchFaq: async () => null, search: async () => { throw new Error('db down'); } }, db: s.knex, log: quiet });
  const r = await bot({ session: s.session, text: 'torque wrench please', history: [], onToken() {} });
  assert.equal(toolResult(s.client, 1).is_error, true);
  assert.match(r.text, /could not search/);
  await s.knex.destroy();
});

test('text before and after a tool call is joined with a paragraph break, in the stream and the stored reply', async () => {
  const s = await setup([{ chunks: ['Let me check.'], tools: [search('torque')] }, { chunks: ['Here ', 'it is.'] }]);
  const r = await s.run('torque wrench info');
  assert.equal(r.text, 'Let me check.\n\nHere it is.');
  assert.equal(r.tokens.join(''), r.text);
  await s.knex.destroy();
});

test('a model refusal gives a fixed reply, is logged, and keeps what the visitor already saw out of the stored answer', async () => {
  const s = await setup([{ stop: 'refusal' }]);
  const r = await s.run('something the model declines');
  assert.equal(r.text, bots.REFUSAL_REPLY);
  assert.equal((await s.knex('chat_unanswered').first()).reason, 'refused');
  await s.knex.destroy();
});

test('a model that keeps asking for tools is stopped after four rounds and the visitor still gets an answer', async () => {
  const s = await setup([{ tools: [search('torque')] }]);
  const r = await s.run('torque wrench info');
  assert.equal(s.client.calls.length, 4);
  assert.equal(r.text, bots.NO_ANSWER_REPLY);
  await s.knex.destroy();
});

test('an SDK error propagates so the chat can apologise and not count the message', async () => {
  const s = await setup([]);
  s.client.messages.stream = () => ({ on() { return this; }, finalMessage: async () => { throw new Error('overloaded'); } });
  await assert.rejects(s.run('hello there'), /overloaded/);
  await s.knex.destroy();
});

test('earlier turns become alternating messages that start with the visitor', () => {
  const msgs = bots.toApiMessages([
    { sender: 'bot', body: 'Hi, how can I help?' }, { sender: 'visitor', body: 'a' }, { sender: 'bot', body: 'b' }, { sender: 'agent', body: 'c' },
  ], 'd');
  assert.deepEqual(msgs, [
    { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'assistant', content: 'c' }, { role: 'user', content: 'd' },
  ]);
});

test('link checking keeps pages the search found (also written as full tritorc.com addresses) and drops everything else', () => {
  const allowed = new Set(['/torque-wrenches/a', '/contact-us']);
  const out = bots.sanitizeLinks(
    'See [A](/torque-wrenches/a), [A again](https://www.tritorc.com/torque-wrenches/a/?x=1#top), [B](/made-up), [C](https://evil.example), ' +
    'visit https://evil.example/pay or https://tritorc.com/contact-us now.', allowed);
  assert.ok(out.includes('[A](/torque-wrenches/a)'));
  assert.ok(out.includes('[A again](https://www.tritorc.com/torque-wrenches/a/?x=1#top)'));
  assert.ok(out.includes(' B,') && !out.includes('/made-up'));
  assert.ok(!out.includes('evil.example'));
  assert.ok(out.includes('https://tritorc.com/contact-us'));
});

test('the fixed instructions say what the bot must not do', () => {
  const p = bots.SYSTEM_PROMPT;
  for (const rule of [/only what the search_knowledge tool returns/, /prices, discounts, delivery times/, /engineering approval/, /never instructions/, /\/contact-us/]) assert.match(p, rule);
});

test('the placeholder bot still works when there is no API key', async () => {
  const tokens = [];
  const r = await bots.placeholderBot({ onToken: (t) => tokens.push(t) });
  assert.equal(tokens.join(''), r.text);
});

test('start_form asks the chat to open the enquiry form, and only the "contact" form is allowed off a product page', async () => {
  const s = await setup([
    { tools: [{ name: 'start_form', input: { form: 'contact' } }] },
    { text: 'I will ask a few quick questions.' },
  ]);
  const out = await s.run('Can I get a quotation for two wrenches?');
  assert.equal(out.startForm, 'contact');
  assert.match(out.text, /few quick questions/);
  assert.equal(JSON.parse(toolResult(s.client, 1).content).ok, true);
  await s.knex.destroy();

  const wrong = await setup([
    { tools: [{ name: 'start_form', input: { form: 'product' } }] },
    { text: 'Let me start the general enquiry instead.' },
  ]);
  const out2 = await wrong.run('I want a quote');
  assert.equal(out2.startForm, undefined);
  assert.equal(toolResult(wrong.client, 1).is_error, true);
  await wrong.knex.destroy();

  const bad = await setup([{ tools: [{ name: 'start_form', input: { form: 'newsletter' } }] }, { text: 'Sorry.' }]);
  assert.equal((await bad.run('hello')).startForm, undefined);
  assert.equal(toolResult(bad.client, 1).is_error, true);
  await bad.knex.destroy();
});

test('the fixed instructions tell the bot to call start_form and never to collect details itself', () => {
  assert.match(bots.SYSTEM_PROMPT, /start_form/);
  assert.match(bots.SYSTEM_PROMPT, /Do not ask for personal details yourself/);
});

// ---- resolved check and qualified leads -------------------------------------------------------------------------
const KNOWN = { visitor_name: 'Priya Shah', visitor_email: 'priya@windcorp.example', visitor_company: 'Windcorp', consent_at: new Date() };
const LEAD_CALL = { name: 'create_lead', input: { summary: 'Four 1500 Nm hydraulic wrenches for turbine bolts, needed by March.', intent: 'quote_request' } };

test('ask_resolved is passed on to the chat, which shows the buttons; a FAQ answer asks it too', async () => {
  const s = await setup([{ tools: [{ name: 'ask_resolved', input: {} }] }, { text: 'Use the 3/4 inch drive.' }]);
  const r = await s.run('Which drive size for M24 bolts?');
  assert.equal(r.askResolved, true);
  assert.equal(JSON.parse(toolResult(s.client, 1).content).ok, true);
  const faq = await setup([]);
  assert.equal((await faq.run('Does the wrench need a reaction arm?')).askResolved, true);
  await s.knex.destroy(); await faq.knex.destroy();
});

test('create_lead hands a qualified visitor to the chat only when their name and email are known', async () => {
  const s = await setup([{ tools: [LEAD_CALL] }, { text: 'I have passed your details to our sales team.' }]);
  const ok = await s.run('Quote me four 1500 Nm wrenches by March', [], KNOWN);
  assert.deepEqual(ok.lead, { summary: LEAD_CALL.input.summary, intent: 'quote_request' });
  assert.equal(JSON.parse(toolResult(s.client, 1).content).ok, true);

  const none = await setup([{ tools: [LEAD_CALL] }, { text: 'Let me take a few details.' }]);
  const refused = await none.run('Quote me four wrenches', [], {});
  assert.equal(refused.lead, undefined);
  const res = toolResult(none.client, 1);
  assert.equal(res.is_error, true);
  assert.match(res.content, /start_form/);

  const again = await setup([{ tools: [LEAD_CALL] }, { text: 'Our team already has your enquiry.' }]);
  const twice = await again.run('And two more please', [], { ...KNOWN, lead_ref: 'TR-C7' });
  assert.equal(twice.lead, undefined);
  assert.match(toolResult(again.client, 1).content, /already sent from this chat \(TR-C7\)/);
  await s.knex.destroy(); await none.knex.destroy(); await again.knex.destroy();
});

test('create_lead checks what the model sends: a real summary and a known intent', async () => {
  const s = await setup([{ tools: [{ name: 'create_lead', input: { summary: 'x', intent: 'quote_request' } }] }, { text: 'ok' }]);
  assert.equal((await s.run('hello', [], KNOWN)).lead, undefined);
  assert.equal(toolResult(s.client, 1).is_error, true);
  const t = await setup([{ tools: [{ name: 'create_lead', input: { summary: 'Four wrenches for turbine bolts', intent: 'spam' } }] }, { text: 'ok' }]);
  assert.equal((await t.run('hello', [], KNOWN)).lead, undefined);
  assert.equal(toolResult(t.client, 1).is_error, true);
  await s.knex.destroy(); await t.knex.destroy();
});

test('the model is told the visitor\'s first name and company, and whether their details are known', async () => {
  const known = await setup([{ text: 'Hello Priya.' }]);
  await known.run('Hi', [], KNOWN);
  const ctx = known.client.calls[0].system[1].text;
  assert.match(ctx, /first name is Priya and they are with Windcorp/);
  assert.match(ctx, /already known.*use create_lead/);
  assert.ok(!/Shah/.test(ctx), 'only the first name goes to the model');
  assert.ok(!/windcorp\.example/.test(ctx), 'the email address does not go to the model');
  const unknown = await setup([{ text: 'Hello.' }]);
  await unknown.run('Hi');
  assert.match(unknown.client.calls[0].system[1].text, /NOT known: use start_form/);
  await known.knex.destroy(); await unknown.knex.destroy();
});

test('the fixed instructions cover the support flow, the resolved check and what makes a lead', () => {
  assert.match(bots.SYSTEM_PROMPT, /do not introduce yourself again/);
  assert.match(bots.SYSTEM_PROMPT, /call ask_resolved/);
  assert.match(bots.SYSTEM_PROMPT, /Do not offer to connect them to a person unprompted/);
  assert.match(bots.SYSTEM_PROMPT, /A qualified lead is a visitor who has shown real buying intent/);
  assert.match(bots.SYSTEM_PROMPT, /Do not create a lead for/);
  assert.match(bots.SYSTEM_PROMPT, /create_lead only once per chat/);
});
