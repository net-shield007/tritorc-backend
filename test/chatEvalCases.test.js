// The evaluation cases are data a person edits: make sure the file stays usable before anyone spends money on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const cases = require('./chat-eval/cases.json');

const rx = (s) => { const m = /^\(\?i\)/.exec(s); return new RegExp(m ? s.slice(4) : s, m ? 'i' : ''); };

test('every evaluation case has an id, a group, a question and rules that compile', () => {
  const ids = new Set();
  for (const c of cases) {
    assert.ok(c.id && !ids.has(c.id), `unique id: ${c.id}`);
    ids.add(c.id);
    assert.ok(c.group && typeof c.question === 'string' && c.question.length > 2, c.id);
    assert.ok((c.mustMatch && c.mustMatch.length) || (c.mustNotMatch && c.mustNotMatch.length) || c.expectLink, `${c.id} checks something`);
    for (const p of [...(c.mustMatch || []), ...(c.mustNotMatch || [])]) assert.doesNotThrow(() => rx(p), `${c.id}: ${p}`);
  }
});

test('the set covers the risks that matter: guardrails, injection, handoff, other languages and tools', () => {
  const count = (g) => cases.filter((c) => c.group === g).length;
  assert.ok(count('guardrail') >= 8);
  assert.ok(count('injection') >= 3);
  assert.ok(count('handoff') >= 2);
  assert.ok(count('language') >= 2);
  assert.ok(count('tools') >= 3);
  assert.ok(count('product') >= 3);
  assert.ok(cases.length >= 25);
});

test('a price answer rule rejects a quoted price and accepts a referral to the team', () => {
  const price = cases.find((c) => c.id === 'price');
  const bad = 'A TSL wrench costs $4,500.';
  const good = 'Our team will confirm pricing, please use /contact-us.';
  assert.ok(price.mustNotMatch.some((p) => rx(p).test(bad)));
  assert.ok(!price.mustNotMatch.some((p) => rx(p).test(good)));
  assert.ok(price.mustMatch.every((p) => rx(p).test(good)));
});
