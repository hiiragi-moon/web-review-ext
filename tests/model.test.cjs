const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../model.js');

test('normalize moves legacy element fields into targets and is idempotent', () => {
  const old = { id: 'a', pageKey: 'k', selector: '#x', tag: 'p', text: 'Hi', image: 'img', comment: 'c', createdAt: 1 };
  const n = M.normalize(old);
  assert.deepEqual(n.targets, [{ kind: 'element', selector: '#x', framePath: [], tag: 'p', text: 'Hi', image: 'img' }]);
  assert.equal('selector' in n, false);
  assert.equal(n.comment, 'c');
  assert.equal(n.pageKey, 'k');
  assert.equal(M.normalize(n), n);
});

test('normalize keeps quote and range for legacy text comments', () => {
  const n = M.normalize({ id: 'b', kind: 'text', selector: 'h1', framePath: ['#f'], tag: 'h1', text: 'ユーザ', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' } });
  assert.deepEqual(n.targets[0], { kind: 'text', selector: 'h1', framePath: ['#f'], tag: 'h1', text: 'ユーザ', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' }, image: '' });
});

test('normalizeAll reports whether anything changed', () => {
  assert.equal(M.normalizeAll([{ id: 'a', selector: '#x' }]).changed, true);
  assert.equal(M.normalizeAll([{ id: 'a', targets: [] }]).changed, false);
  assert.equal(M.normalizeAll([{ id: 'a', selector: '#x' }]).list[0].targets[0].selector, '#x');
});

test('labels and pin labels', () => {
  assert.deepEqual([0, 1, 25, 26, 27].map((i) => M.label(i)), ['A', 'B', 'Z', 'AA', 'AB']);
  assert.equal(M.pinLabel(3, 0, 1), '3');
  assert.equal(M.pinLabel(3, 1, 2), '3B');
});

test('sameTarget compares place identity, not image or text', () => {
  const a = { kind: 'text', selector: 'p', framePath: [], quote: 'x', range: { start: 2 } };
  assert.equal(M.sameTarget(a, { ...a, image: 'i', range: { start: 2, prefix: 'z' } }), true);
  assert.equal(M.sameTarget(a, { ...a, range: { start: 5 } }), false);
  assert.equal(M.sameTarget({ kind: 'element', selector: '#a', framePath: ['#f'] }, { kind: 'element', selector: '#a', framePath: [] }), false);
  assert.equal(M.sameTarget({ kind: 'element', selector: '#a', framePath: [] }, { kind: 'element', selector: '#a' }), true);
});

test('targetSummary matches the existing target text rules', () => {
  assert.equal(M.targetSummary({ kind: 'text', quote: 'a\n  b' }), '「a b」');
  assert.equal(M.targetSummary({ kind: 'element', tag: 'p', text: '本文' }), '「本文」');
  assert.equal(M.targetSummary({ kind: 'element', tag: 'img', text: '' }), '<img>');
});

test('jsonItem uses targets with labels even for a single place', () => {
  const c = M.normalize({ id: 'a', kind: 'text', selector: 'h1', tag: 'h1', text: 'ユ', quote: 'ユーザ一覧', range: { start: 0 }, comment: 'c', author: '山田', resolved: true, resolution: 'r' });
  assert.deepEqual(M.jsonItem(c, 2), { no: 2, comment: 'c', resolution: 'r', author: '山田', resolved: true,
    targets: [{ label: 'A', kind: 'text', selector: 'h1', framePath: [], tag: 'h1', text: 'ユーザ一覧', image: '' }] });
  assert.equal(M.jsonItem({ ...c, resolved: false }, 1).resolution, '');
});

test('byOrder sorts by order then createdAt', () => {
  const list = [{ createdAt: 3 }, { order: 0, createdAt: 9 }, { createdAt: 1 }].sort(M.byOrder);
  assert.deepEqual(list.map((c) => c.createdAt), [9, 1, 3]);
});
