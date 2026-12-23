// The learning loop, run by hand or on a schedule (daily is plenty):
//   1. collects the answers our agents wrote in chats as suggestions for the knowledge base (free, no model);
//   2. drafts answers for open questions that have none, from the knowledge base, with Claude Haiku (a few cents);
// then the team reviews them in the dashboard (Chat > Knowledge > Unanswered) and publishes the good ones.
//
//   node scripts/chatLearn.js [--no-draft] [--limit 20]
require('dotenv').config();
const learn = require('../utils/chatLearn');
const { createKnowledgeBase } = require('../utils/chatSearch');

const flag = (n) => process.argv.includes(n);
const val = (n, d) => { const i = process.argv.indexOf(n); return i > -1 ? process.argv[i + 1] : d; };

(async () => {
  const db = require('knex')(require('../knexfile').development);
  const mined = await learn.mineAgentAnswers(db);
  console.log(`Agent answers collected as suggestions: ${mined}`);
  if (!flag('--no-draft')) {
    if (!process.env.ANTHROPIC_API_KEY) console.log('No ANTHROPIC_API_KEY in the environment: skipped drafting.');
    else {
      const Anthropic = require('@anthropic-ai/sdk');
      const client = new (Anthropic.default || Anthropic)();
      const kb = createKnowledgeBase({ db, refreshMs: 0 });
      const out = await learn.draftAnswers({ db, client, kb, limit: parseInt(val('--limit', '20'), 10) });
      console.log(`Looked at ${out.looked} open questions: ${out.drafted} drafted, ${out.needHuman} need a person.`);
    }
  }
  const open = await db('chat_unanswered').where({ status: 'open' }).count('* as n').first();
  console.log(`Open for review: ${open.n}`);
  await db.destroy();
})().catch((err) => { console.error(err.message); process.exit(1); });
