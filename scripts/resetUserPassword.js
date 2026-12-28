'use strict';

// Set a new dashboard password for one user, or list who can log in.
//
//   node scripts/resetUserPassword.js --list
//   NEW_PASSWORD='something-long' node scripts/resetUserPassword.js admin@tritorc.com
//
// It uses the database in this folder's .env (DB_HOST, DB_USER, ...), so on a laptop with the live .env it changes the
// LIVE account. The password is read from the NEW_PASSWORD environment variable so it is not typed on the command line
// or printed; it must be at least 8 characters. Nothing is changed unless the user exists.
const bcrypt = require('bcrypt');
const knex = require('knex')(require('../knexfile').development);

(async () => {
  try {
    const arg = process.argv[2];
    if (!arg) { console.error('Usage: --list, or an email address (with NEW_PASSWORD set).'); process.exitCode = 1; return; }
    if (arg === '--list') {
      const users = await knex('users').orderBy('id').select('id', 'email', 'name', 'role');
      console.log(`${users.length} user(s) on ${process.env.DB_HOST || 'the default host'}:`);
      for (const u of users) console.log(`  ${u.id}\t${u.email}\t${u.role}\t${u.name || ''}`);
      return;
    }
    const email = String(arg).trim().toLowerCase();
    const password = process.env.NEW_PASSWORD;
    if (typeof password !== 'string' || password.length < 8) { console.error('Set NEW_PASSWORD (at least 8 characters) first.'); process.exitCode = 1; return; }
    const user = await knex('users').whereRaw('lower(email) = ?', [email]).first('id', 'email', 'role');
    if (!user) { console.error(`No user with the email ${email}. Run with --list to see who exists.`); process.exitCode = 1; return; }
    await knex('users').where({ id: user.id }).update({ password: await bcrypt.hash(password, 10) });
    console.log(`Password changed for ${user.email} (${user.role}) on ${process.env.DB_HOST || 'the default host'}.`);
  } finally { await knex.destroy(); }
})().catch((err) => { console.error('Failed:', err.message); process.exitCode = 1; });
