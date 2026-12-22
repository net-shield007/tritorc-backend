const test = require('node:test');
const assert = require('node:assert/strict');
const { createGate } = require('../utils/gate');

test('gate: never runs more than the limit at once, and runs everything in order', async () => {
  const gate = createGate(3);
  let running = 0;
  let peak = 0;
  const order = [];
  const jobs = Array.from({ length: 12 }, (_, i) => gate.run(async () => {
    running++;
    peak = Math.max(peak, running);
    order.push(i);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    return i;
  }));
  const results = await Promise.all(jobs);
  assert.equal(peak, 3);
  assert.deepEqual(results, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(order, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(gate.running, 0);
  assert.equal(gate.waiting, 0);
});

test('gate: a failing call does not block the ones behind it', async () => {
  const gate = createGate(1);
  const first = gate.run(async () => { throw new Error('boom'); });
  const second = gate.run(async () => 'ok');
  await assert.rejects(first, /boom/);
  assert.equal(await second, 'ok');
});

test('gate: a limit below 1 still lets work through one at a time', async () => {
  const gate = createGate(0);
  assert.equal(await gate.run(() => 7), 7);
});
