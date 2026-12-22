// A stand-in for the Anthropic SDK client: client.messages.stream(params) returns an object with .on('text', fn)
// and .finalMessage(), like the real one. `rounds` scripts what the model does on each call:
//   { text }               answers with text           { chunks: ['a', 'b'] }   same, in pieces
//   { tools: [{name, input}] }   asks to run tools      { stop: 'refusal' }      declines
// Every call's parameters are recorded (as a copy taken at call time) in client.calls.
function fakeClient(rounds) {
  const calls = [];
  return {
    calls,
    messages: {
      stream(params) {
        calls.push(JSON.parse(JSON.stringify(params)));
        const n = calls.length;
        const r = rounds[n - 1] || rounds[rounds.length - 1] || {};
        const listeners = [];
        const chunks = r.chunks || (r.text ? [r.text] : []);
        return {
          on(event, fn) { if (event === 'text') listeners.push(fn); return this; },
          async finalMessage() {
            for (const c of chunks) listeners.forEach((fn) => fn(c));
            return {
              stop_reason: r.stop || (r.tools ? 'tool_use' : 'end_turn'),
              content: [
                ...(chunks.length ? [{ type: 'text', text: chunks.join('') }] : []),
                ...(r.tools || []).map((t, i) => ({ type: 'tool_use', id: `tu_${n}_${i}`, name: t.name, input: t.input })),
              ],
              usage: r.usage || { input_tokens: 100, output_tokens: 20 },
            };
          },
        };
      },
    },
  };
}
module.exports = { fakeClient };
