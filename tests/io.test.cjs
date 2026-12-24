const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

function io(comments = []) {
  const w = new JSDOM('', { url: 'https://extension.test/', runScripts: 'outside-only' }).window, state = { comments };
  w.crypto.randomUUID ??= () => Math.random().toString(36);
  w.chrome = { storage: { local: { get: async () => state, set: async p => Object.assign(state, p) } } };
  w.eval(fs.readFileSync('model.js', 'utf8'));
  w.eval(fs.readFileSync('io.js', 'utf8'));
  return { IO: w.IO, state };
}
const plain = v => JSON.parse(JSON.stringify(v));
const key = 'https://stg.test/users';
const place = { kind: 'text', selector: 'p', framePath: ['#f'], tag: 'p', text: '一覧', quote: '一覧', range: { start: 12, prefix: '前', suffix: '後' }, image: '' };
const button = { kind: 'element', selector: '#b', framePath: [], tag: 'button', text: '送信', image: 'data:image/webp;base64,xx' };
const text = { id: 't', pageKey: key, url: key + '?a=1', title: 'ユーザー', targets: [place, button], comment: '直す', createdAt: 5 };

test('an exported page can be imported by someone else and lands on the same text', async () => {
  const file = JSON.stringify(io().IO.pageJson({ title: 'ユーザー', url: key + '?a=1', list: [text] }));
  const mine = { id: 'm', pageKey: key, selector: '#x', comment: '自分の', createdAt: 100 };
  const { IO, state } = io([mine]);
  assert.equal((await IO.importText(file)).added.length, 1);
  assert.equal(state.comments[0].targets[0].selector, '#x'); // 自分の古い形のコメントも残る
  const { id, order, ...got } = plain(state.comments[1]);
  const { id: _, ...want } = text;
  assert.deepEqual(got, want);
  assert.notEqual(id, 't');
  assert.ok(order > 100); // 自分のコメントの後ろに並ぶ
  const again = await IO.importText(file);
  assert.deepEqual([again.added.length, again.skipped, state.comments.length], [0, 1, 2]);
});

test('import reads multi-page files and JSON from older versions', async () => {
  const { IO, state } = io();
  const old = { no: 1, selector: 'h1', kind: 'text', targetText: '見出し', comment: 'a', author: '山田', resolved: false };
  await IO.importText(JSON.stringify({ exportedAt: '', pages: [{ title: 'A', url: 'https://a.test/', items: [old] }, { title: 'B', url: 'https://b.test/x', items: [{ selector: '#b', tag: 'p', targetText: 'b', comment: '' }] }] }));
  assert.deepEqual(plain(state.comments.map(c => c.pageKey)), ['https://a.test/', 'https://b.test/x']);
  assert.deepEqual(plain(state.comments[0].targets[0].range), { start: 0, prefix: '', suffix: '' });
});

test('import rejects unrelated files and drops unsafe or malformed values', async () => {
  const { IO, state } = io();
  for (const bad of ['{', '{}', '[]', 'null', JSON.stringify({ url: 'javascript:alert(1)', items: [{ selector: 'p' }] })]) await assert.rejects(IO.importText(bad));
  assert.equal(state.comments.length, 0);
  await IO.importText(JSON.stringify({ url: key, items: [null, { comment: '場所なし' }, { selector: 'p', kind: 'text', targetText: 5, targetImage: 'javascript:x', framePath: 'x', comment: {}, createdAt: 'x' }] }));
  assert.equal(state.comments.length, 1);
  const c = plain(state.comments[0]), [t] = c.targets;
  assert.deepEqual([t.kind, t.image, t.framePath, c.comment, typeof c.createdAt], ['element', '', [], '', 'number']);
});

test('a file written by v1.8.1 is recognised as the same comment after the place format changed', async () => {
  const { targets, ...rest } = text;
  const { quote, ...old } = place;
  const { IO, state } = io([{ ...rest, ...place }]); // 保存済みのコメントも古い形
  const item = { no: 1, selector: 'p', framePath: ['#f'], tag: 'p', kind: 'text', targetText: quote, targetImage: '', range: old.range, comment: '直す', createdAt: 5 };
  const r = await IO.importText(JSON.stringify({ title: 'ユーザー', url: key + '?a=1', items: [item, { ...item, comment: '別の指摘' }] }));
  assert.deepEqual([r.added.length, r.skipped], [1, 1]);
  assert.deepEqual(plain(state.comments[1].targets), [place]);
});

test('places without a selector are left out of an imported comment', async () => {
  const { IO, state } = io();
  await IO.importText(JSON.stringify({ version: 2, url: key, items: [{ comment: 'a', targets: [{ kind: 'element' }, button] }, { comment: 'b', targets: [] }] }));
  assert.deepEqual(plain(state.comments.map(c => c.targets)), [[button]]);
});
