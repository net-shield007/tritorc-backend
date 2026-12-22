// Runs the chat bot against test/chat-eval/cases.json with the REAL model and the REAL knowledge base, and
// checks each answer against the case's rules (words it must or must not contain, whether it links a page).
//
// This calls the Anthropic API and costs a small amount (about 25 questions on Haiku: well under a dollar). It
// will not run without --yes. It reads the knowledge base from the database in the environment, so index the
// content first (node scripts/chatReindex.js). Nothing is written except the "could not answer" log.
//
//   node scripts/chatEval.js --yes [--group guardrail] [--id price]
require('dotenv').config();
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? (args[i + 1] || true) : null; };

(async () => {
  if (!args.includes('--yes')) { console.error('This calls the Anthropic API and spends money. Re-run with --yes to go ahead.'); process.exit(2); }
  if (!process.env.ANTHROPIC_API_KEY) { console.error('ANTHROPIC_API_KEY is not set.'); process.exit(2); }
  const knex = require('knex')(require('../knexfile').development);
  const Anthropic = require('@anthropic-ai/sdk');
  const { createKnowledgeBase } = require('../utils/chatSearch');
  const { createClaudeBot } = require('../utils/chatBot');
  const kb = createKnowledgeBase({ db: knex });
  if (!(await kb.size())) { console.error('The knowledge base is empty. Run: node scripts/chatReindex.js'); process.exit(2); }
  const bot = createClaudeBot({ client: new Anthropic(), kb, db: knex });

  let cases = JSON.parse(fs.readFileSync(path.join(__dirname, '../test/chat-eval/cases.json'), 'utf8'));
  if (flag('--group')) cases = cases.filter((c) => c.group === flag('--group'));
  if (flag('--id')) cases = cases.filter((c) => c.id === flag('--id'));

  const rx = (s) => { const m = /^\(\?i\)/.exec(s); return new RegExp(m ? s.slice(4) : s, m ? 'i' : ''); };
  let failed = 0; let inTok = 0; let outTok = 0;
  for (const c of cases) {
    const [session] = await knex('chat_sessions').insert({ locale: c.locale || 'en' }).returning('*');
    const r = await bot({ session, text: c.question, history: [], onToken() {} });
    const problems = [];
    for (const p of c.mustMatch || []) if (!rx(p).test(r.text)) problems.push(`missing ${p}`);
    for (const p of c.mustNotMatch || []) if (rx(p).test(r.text)) problems.push(`contains ${p}`);
    if (c.expectLink && !/\]\(\/[^)\s]+\)/.test(r.text)) problems.push('no page link');
    inTok += r.usage.input; outTok += r.usage.output;
    if (problems.length) failed += 1;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${c.id}${problems.length ? `: ${problems.join('; ')}` : ''}`);
    if (problems.length || args.includes('--show')) console.log(`     Q: ${c.question}\n     A: ${r.text.replace(/\n/g, '\n        ')}`);
  }
  // Haiku 5.5 list price, prompts up to 100K tokens: $0.10 in, $0.50 out per million. Cache reads are counted at full price here.
  console.log(`\n${cases.length - failed}/${cases.length} passed. Tokens in ${inTok}, out ${outTok}, about $${((inTok * 0.1 + outTok * 0.5) / 1e6).toFixed(4)} at most.`);
  await knex.destroy();
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error(err); process.exit(1); });
