const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 30));

function manage(comments) {
  const dom = new JSDOM(fs.readFileSync('manage.html', 'utf8'), { url: 'https://extension.test/manage.html', runScripts: 'outside-only' });
  const w = dom.window;
  const event = { addListener() {} };
  let blob = null;
  w.URL.createObjectURL = b => { blob = b; return 'blob:x'; };
  w.HTMLAnchorElement.prototype.click = function() {};
  w.chrome = {
    storage: { local: { get: async () => ({ comments }), getBytesInUse: async () => 0, set: async () => {} }, onChanged: event },
    tabs: { onRemoved: event, get: async () => null, query: async () => [] },
  };
  w.eval(fs.readFileSync('model.js', 'utf8'));
  w.eval(fs.readFileSync('manage.js', 'utf8'));
  return { w, blob: () => blob, close: () => dom.window.close() };
}
const key = 'https://a.test/page';
const data = () => [
  { id: 'old', pageKey: key, url: key, title: 'Page', selector: '#x', tag: 'p', text: '古い要素', comment: 'old', createdAt: 1 },
  { id: 'new', pageKey: key, url: key, title: 'Page', comment: 'new', createdAt: 2, targets: [
    { kind: 'element', selector: '#a', framePath: [], tag: 'button', text: '送信', image: '' },
    { kind: 'text', selector: 'p', framePath: [], tag: 'p', text: '探', quote: '探したい文言', range: { start: 0 }, image: '' }] },
];

test('manage page shows every place and searches their text', async () => {
  const s = manage(data());
  try {
    await wait();
    const items = s.w.document.querySelectorAll('.comments > li');
    assert.equal(items.length, 2);
    assert.equal(items[0].querySelectorAll('.target').length, 1);
    assert.equal(items[0].querySelectorAll('.chip').length, 0);
    assert.equal(items[1].querySelectorAll('.target').length, 2);
    assert.deepEqual([...items[1].querySelectorAll('.chip')].map(c => c.textContent), ['A', 'B']);
    const q = s.w.document.querySelector('#q');
    q.value = '探したい文言';
    q.oninput();
    assert.equal(s.w.document.querySelectorAll('#pages > li').length, 1);
    q.value = '見つからない';
    q.oninput();
    assert.equal(s.w.document.querySelectorAll('#pages > li').length, 0);
  } finally { s.close(); }
});

test('manage JSON exports use the shared item shape with version 2', async () => {
  const s = manage(data());
  try {
    await wait();
    s.w.document.querySelector('#exportAll').onclick();
    const all = JSON.parse(await s.blob().text());
    assert.equal(all.version, 2);
    assert.deepEqual(all.pages[0].items.map(i => i.targets.map(t => t.label + ':' + t.text)), [['A:古い要素'], ['A:送信', 'B:探したい文言']]);
    s.w.document.querySelector('.ops button:nth-child(2)').onclick(new s.w.MouseEvent('click'));
    const page = JSON.parse(await s.blob().text());
    assert.equal(page.version, 2);
    assert.equal(page.items[1].targets[1].label, 'B');
  } finally { s.close(); }
});
