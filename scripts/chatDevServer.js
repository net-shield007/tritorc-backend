// A throwaway chat backend for trying the website widget and the agent API in a browser, with no Postgres, no
// Anthropic key and no CMS: the real chat routes run on an in-memory database with a scripted bot.
//   node scripts/chatDevServer.js [port]          default port 4100
// Keywords the scripted bot understands: "quote" (opens the enquiry form), "person" / "manager" (asks for a
// human), "torque" (answers with a link), anything else gets a short canned answer. Agent login for the
// portal: agent@tritorc.test / dev-password-123 (supervisor). Nothing here is persisted or sent anywhere.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'dev-only-secret';
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcrypt');
const { newDb } = require('pg-mem');
const { createMemoryBus } = require('../utils/chatBus');
const { createHandoff } = require('../utils/chatHandoff');

(async () => {
  const knex = newDb().adapters.createKnex();
  for (const m of ['20261222100000_create_chat', '20261222110000_create_chat_kb', '20261222130000_chat_handoff']) await require(`../migrations/${m}`).up(knex);
  await knex.schema.createTable('contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('full_name'); t.string('email'); t.string('phone'); t.string('company'); t.string('subject'); t.text('message');
    t.string('preferred_contact_method'); t.boolean('subscribe_newsletter'); t.string('location'); t.string('project_status');
    t.date('quotation_deadline'); t.string('product_name'); t.string('product_slug'); t.string('status'); t.timestamps(true, true);
  });
  await knex.schema.createTable('product_contact_submissions', (t) => {
    t.increments('id').primary();
    t.string('product_name'); t.string('product_slug'); t.string('full_name'); t.string('email'); t.string('phone'); t.string('company');
    t.string('subject'); t.text('message'); t.string('preferred_contact_method'); t.boolean('subscribe_newsletter'); t.string('status'); t.timestamps(true, true);
  });
  await require('../migrations/20261222120000_add_chat_source_to_enquiries').up(knex);
  await knex('chat_agents').insert({ name: 'Dev Agent', email: 'agent@tritorc.test', password: await bcrypt.hash('dev-password-123', 10), role: 'supervisor', team: 'sales', presence: 'offline' });

  const bot = async ({ session, text, onToken }) => {
    const t = text.toLowerCase();
    let reply = 'I can help with Tritorc tools. Try asking about torque wrenches, or say "quote" to send an enquiry.';
    const out = {};
    if (/person|manager|human|agent/.test(t)) { reply = 'Of course, I am connecting you to our team.'; out.requestHuman = 'asked'; }
    else if (/quote|quotation|price/.test(t)) { reply = 'Happy to help with that. I will ask a few quick questions.'; out.startForm = session.product_slug ? 'product' : 'contact'; }
    else if (/torque|wrench/.test(t)) { reply = 'Our hydraulic torque wrenches cover a wide range. See the [torque wrenches](/torque-wrenches) page, or use the **bolt torquing calculator**:\n- Pick the bolt size\n- Pick the flange class'; out.sources = [{ title: 'Torque wrenches', url: '/torque-wrenches' }]; }
    for (const word of reply.split(/(?<= )/)) { onToken(word); await new Promise((r) => setTimeout(r, 25)); }
    return { text: reply, usage: { input: 10, output: 10 }, ...out };
  };

  const bus = createMemoryBus();
  const mail = async (m) => console.log(`[mail] to ${m.to}: ${m.subject}`);
  const handoff = createHandoff({ db: knex, bus, sendMail: mail, log: console });
  const app = express();
  app.use(cors());
  app.use('/api/chat', require('../routes/chat')({ db: knex, bus, bot, sendMail: mail, handoff }));
  app.use('/api/chat-admin', require('../routes/chatAdmin')({ db: knex, bus, handoff }));
  app.get('/dev/enquiries', async (req, res) => res.json({ contact: await knex('contact_submissions'), product: await knex('product_contact_submissions') }));
  app.use(require('../middleware/errorHandler'));
  const port = Number(process.argv[2]) || 4100;
  app.listen(port, '127.0.0.1', () => console.log(`Chat dev server on http://127.0.0.1:${port}  (agent: agent@tritorc.test / dev-password-123)`));
})().catch((err) => { console.error(err); process.exit(1); });
