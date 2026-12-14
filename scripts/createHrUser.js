// Creates (or resets the password of) an HR login for the careers portal.
//   node scripts/createHrUser.js "Full Name" email@tritorc.com
// The password is read from the HR_PASSWORD environment variable, or typed at the prompt (hidden).
require('dotenv').config();
const bcrypt = require('bcrypt');
const knex = require('knex')(require('../knexfile').development);

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl._writeToOutput = (t) => { if (t.includes(question)) process.stdout.write(t); };
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

(async () => {
  const [name, email] = process.argv.slice(2);
  if (!name || !email) throw new Error('Usage: node scripts/createHrUser.js "Full Name" email@tritorc.com');
  const password = process.env.HR_PASSWORD || (await askHidden('Password (8+ characters): '));
  if (password.length < 8) throw new Error('The password must be at least 8 characters.');
  const hash = await bcrypt.hash(password, 10);
  const row = { name, email: email.toLowerCase(), password: hash, role: 'hr_admin', active: true };
  const found = await knex('hr_users').where({ email: row.email }).first();
  if (found) await knex('hr_users').where({ id: found.id }).update(row);
  else await knex('hr_users').insert(row);
  console.log(`${found ? 'Updated' : 'Created'} HR login for ${row.email}`);
})().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => knex.destroy());
