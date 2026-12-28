// Creates a chat agent login (or resets a password) from the command line, for the first supervisor.
//   CHAT_AGENT_PASSWORD='...' node scripts/chatCreateAgent.js "Name" email@tritorc.com [agent|supervisor]
// The password comes from the environment so it never lands in the shell history or a process list.
// Later logins are added in the portal by a supervisor. Writes only to chat_agents.
require('dotenv').config();
const bcrypt = require('bcrypt');
const knex = require('knex')(require('../knexfile').development);
const { isValidEmail } = require('../utils/mailer');

(async () => {
  const [name, rawEmail, role = 'supervisor'] = process.argv.slice(2);
  const email = String(rawEmail || '').trim().toLowerCase();
  const password = process.env.CHAT_AGENT_PASSWORD || '';
  if (!name || !isValidEmail(email) || !['agent', 'supervisor'].includes(role)) throw new Error('Usage: CHAT_AGENT_PASSWORD=... node scripts/chatCreateAgent.js "Name" email [agent|supervisor]');
  if (password.length < 10 || password.length > 100) throw new Error('Set CHAT_AGENT_PASSWORD to a password of 10 to 100 characters.');
  const hash = await bcrypt.hash(password, 10);
  const existing = await knex('chat_agents').where({ email }).first();
  if (existing) {
    await knex('chat_agents').where({ id: existing.id }).update({ password: hash, active: true, role, name });
    console.log(`Updated the chat login for ${email} (${role}).`);
  } else {
    await knex('chat_agents').insert({ name, email, password: hash, role, team: 'sales', active: true });
    console.log(`Created the chat login for ${email} (${role}).`);
  }
  await knex.destroy();
})().catch((err) => { console.error(err.message); process.exit(1); });
