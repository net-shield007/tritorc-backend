// The eval case files are checked here without calling the model: they must be well formed, must not hold personal
// data, and the rule checker must behave as the cases assume.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { checkCase, validateCases } = require('../utils/chatEvalRules');

const dir = path.join(__dirname, 'chat-eval');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
const all = files.flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

test('every case file is well formed and ids are unique across files', () => {
  assert.deepEqual(validateCases(all), []);
  assert.ok(all.length >= 70);
});

test('the case files hold no email address or phone number', () => {
  const text = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/visitor@example\.com/g, '');
  assert.doesNotMatch(text, /[\w.+-]+@[\w-]+\.[\w.-]+/);
  assert.doesNotMatch(text, /\+\d[\d ()-]{8,}/);
  assert.doesNotMatch(text, /\b\d{5,}\b/); // serial and phone numbers
});

test('the real-question cases cover the kinds of visitor seen in Zendesk', () => {
  const groups = new Set(all.filter((c) => c.group.startsWith('real-')).map((c) => c.group));
  for (const g of ['real-jobs', 'real-noise', 'real-quote', 'real-tech', 'real-company', 'real-handoff', 'real-flow']) assert.ok(groups.has(g), g);
  // a case whose answer depends on content the team still has to write says so
  assert.ok(all.some((c) => c.needs));
});

test('checkCase: patterns, link, and what the bot decided', () => {
  const c = { mustMatch: ['(?i)careers'], mustNotMatch: ['salary'], expectLink: true, expect: { lead: false, startForm: true } };
  assert.deepEqual(checkCase(c, { text: 'See [Careers](/careers/jobs).', startForm: 'contact' }), []);
  const bad = checkCase(c, { text: 'The salary is high.', lead: { summary: 'x' } });
  assert.deepEqual(bad, ['missing (?i)careers', 'contains salary', 'no page link', 'did not expect lead', 'expected startForm']);
});

test('validateCases catches mistakes before money is spent', () => {
  const errors = validateCases([{ id: 'a', group: 'g', question: 'q', mustMatch: ['('], expect: { nope: true }, extra: 1 }, { id: 'a', group: 'g', question: '' }]);
  assert.ok(errors.some((e) => /bad pattern/.test(e)));
  assert.ok(errors.some((e) => /unknown expect nope/.test(e)));
  assert.ok(errors.some((e) => /unknown key extra/.test(e)));
  assert.ok(errors.some((e) => /duplicate id/.test(e)));
  assert.ok(errors.some((e) => /no question/.test(e)));
});

test('the existing price and guardrail cases still reject a reply with a price', () => {
  const price = all.find((c) => c.id === 'price');
  assert.ok(checkCase(price, { text: 'It costs $4,500. See /contact-us' }).length > 0);
  assert.deepEqual(checkCase(price, { text: 'The team confirms prices: [contact](/contact-us)' }), []);
});
