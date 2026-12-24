'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClaudeBot } = require('../utils/chatBot');

// A stand-in for the model: the first turn searches, later turns just answer with a link.
function fakeClient(script) {
  const calls = [];
  return {
    calls,
    messages: {
      stream(params) {
        calls.push(JSON.parse(JSON.stringify(params)));
        const step = script.shift();
        let onText = () => {};
        return {
          on(event, cb) { if (event === 'text') onText = cb; },
          async finalMessage() {
            if (step.text) onText(step.text);
            return step.tool ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: step.tool, input: step.input }] } : { stop_reason: 'end_turn', content: [] };
          },
        };
      },
    },
  };
}
const kb = (faq) => ({
  matchFaq: async () => faq || null,
  search: async () => [{ title: 'Tube Guides', url: '/tube-installation-tools/tube-guide', type: 'product', heading: 'Specs', text: 'TTG - 12 fits a 1 inch tube, BWG 10-12.' }],
  pagesFor: async () => [], servicesFor: async () => [],
});

test('what was looked up is remembered, shown to the model next turn, and its links stay usable', async () => {
  const client = fakeClient([{ tool: 'search_knowledge', input: { query: 'tube guide' } }, { text: 'Use the TTG - 12.' }, { text: 'See [Tube Guides](/tube-installation-tools/tube-guide).' }]);
  const bot = createClaudeBot({ client, kb: kb(), log: { error() {} } });
  const first = await bot({ session: { id: 1 }, text: 'Which tube guide for 1 inch?' });
  assert.match(first.lookups, /TTG - 12 fits a 1 inch tube/);
  const second = await bot({ session: { id: 1 }, text: 'give me its page', history: [{ sender: 'visitor', body: 'Which tube guide for 1 inch?' }, { sender: 'bot', body: first.text }], lookups: [first.lookups], earlier: ['Do you rent pumps?'] });
  const system = client.calls[2].system[1].text;
  assert.match(system, /TTG - 12 fits a 1 inch tube/);
  assert.match(system, /Do you rent pumps\?/);
  assert.match(second.text, /\]\(\/tube-installation-tools\/tube-guide\)/, 'a link from an earlier turn is not stripped');
});

test('a follow-up goes to the model, not to a stored FAQ answer; a first question still uses it', async () => {
  const faq = { answer: 'Stored answer.', title: 'FAQ' };
  const client = fakeClient([{ text: 'Model answer.' }]);
  const bot = createClaudeBot({ client, kb: kb(faq), log: { error() {} } });
  assert.equal((await bot({ session: { id: 1 }, text: 'How do I clean this tube properly?' })).text, 'Stored answer.');
  const follow = await bot({ session: { id: 1 }, text: 'what about the second one?', history: [{ sender: 'visitor', body: 'Which tube cleaners do you have?' }] });
  assert.equal(follow.text, 'Model answer.');
});

test('suggested next questions come back as buttons and the hidden line is never shown, even split across the stream', async () => {
  const pieces = ['Use the **TTG - 12** guide. See [Guides](/contact-us).\n[', '[ne', 'xt: Show the mandrel | BWG 14 | Get a quote for this]', ']'];
  const client = { messages: { stream() {
    let onText = () => {};
    return { on(e, cb) { if (e === 'text') onText = cb; }, async finalMessage() { pieces.forEach((p) => onText(p)); return { stop_reason: 'end_turn', content: [] }; } };
  } } };
  const bot = createClaudeBot({ client, kb: kb(), log: { error() {} } });
  let shown = '';
  const out = await bot({ session: { id: 1 }, text: 'Which guide?', onToken: (t) => { shown += t; } });
  assert.deepEqual(out.suggestions, ['Show the mandrel', 'BWG 14', 'Get a quote for this']);
  assert.ok(!/next:|\[\[/.test(shown), shown);
  assert.ok(!/next:|\[\[/.test(out.text), out.text);
  assert.match(out.text, /\[Guides\]\(\/contact-us\)/, 'ordinary links are untouched');
});
