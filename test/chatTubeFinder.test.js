'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { find, toInch } = require('../utils/chatTubeFinder');
const { ALWAYS_LINKABLE } = require('../utils/chatStaticPages');

test('inch fractions, decimals and mm are understood', () => {
  assert.equal(toInch('1-1/4'), 1.25);
  assert.equal(toInch('1 1/4'), 1.25);
  assert.equal(toInch('3/4'), 0.75);
  const a = find({ size: '1-1/4 inch', gauge: 'BWG 14' });
  const b = find({ size: '31.75 mm', gauge: '14' });
  const c = find({ size: '1.25 in', gauge: '14' });
  assert.equal(a.tube, '1-1/4"');
  assert.deepEqual(b.groups.map((g) => g.family), a.groups.map((g) => g.family));
  assert.deepEqual(c.groups.map((g) => g.family), a.groups.map((g) => g.family));
});

test('the right catalogue models come back for a tube and gauge', () => {
  const r = find({ size: '1-1/4 inch', gauge: 'BWG 14' });
  const mandrel = r.groups.find((g) => /Mandrels/.test(g.family));
  assert.match(mandrel.tools[0].text, /Mandrel 28 \(TPM series\)/);
  const seals = find({ size: '1 inch', gauge: 'BWG 14' }).groups.find((g) => /seals/.test(g.family));
  assert.deepEqual(seals.tools.map((t) => t.model), ['TTK-790N 1" BWG 14-15'], 'only the seal printed for that gauge');
});

test('without a gauge every printed gauge is offered; an unprinted size is said so', () => {
  const r = find({ size: '1 inch' });
  const seals = r.groups.find((g) => /seals/.test(g.family));
  assert.ok(seals.tools.length >= 4);
  assert.match(find({ size: '7 inch' }).text, /not a tube size printed/);
  assert.match(find({ size: 'a big tube' }).text, /Give the tube outside diameter/);
});

test('the website tools the assistant sends visitors to are linkable', () => {
  for (const p of ['/tools/tube-expander-selector', '/tools/flange-viewer', '/applications']) assert.ok(ALWAYS_LINKABLE.includes(p), p);
});

test('every tool family in the answer carries its website page', () => {
  const r = find({ size: '1-1/4 inch', gauge: 'BWG 14' });
  assert.ok(r.groups.length > 8);
  for (const g of r.groups) assert.match(g.url, /^\/tube-/, g.family);
  assert.equal(r.groups.find((g) => /Tube guides/.test(g.family)).url, '/tube-installation-tools/tube-guide');
});
