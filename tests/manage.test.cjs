const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 30));

function manage(comments) {
  const dom = new JSDOM(fs.readFileSync('manage.html', 'utf8'), { url: 'https://extension.test/manage.html', runScripts: 'outside-only' });
  const w = dom.window, state = { comments }, changed = [], event = { addListener() {} };
  w.chrome = {
    tabs: { onRemoved: event, query: async () => [], get: async () => null },
    storage: {
      local: {
        get: async () => state, getBytesInUse: async () => 0,
        set: async patch => { Object.assign(state, patch); changed.forEach(f => f({ comments: {} }, 'local')); },
      },
      onChanged: { addListener: f => changed.push(f) },
    },
  };
  w.eval(fs.readFileSync('model.js', 'utf8'));
  w.eval(fs.readFileSync('ui.js', 'utf8'));
  w.eval(fs.readFileSync('io.js', 'utf8'));
  w.eval(fs.readFileSync('manage.js', 'utf8'));
  return { w, doc: w.document, state, close: () => w.close() };
}
const page = (id, n = 1) => Array.from({ length: n }, (_, i) => ({ id: id + i, pageKey: `https://${id}.test/`, url: `https://${id}.test/`, title: id, selector: '#x', tag: 'p', comment: id, createdAt: 1 }));

test('checked pages are deleted together after confirmation', async () => {
  const s = manage([...page('a', 2), ...page('b'), ...page('c')]);
  try {
    await wait();
    const check = key => s.doc.querySelector(`[data-key="https://${key}.test/"] .check`);
    const del = s.doc.querySelector('#deleteSelected');
    assert.equal(del.disabled, true);
    check('a').click();
    check('c').click();
    assert.equal(s.doc.querySelector('#count').textContent, '2 / 3 ページを選択中');
    assert.equal(s.doc.querySelector('#selectAll').indeterminate, true);
    assert.equal(s.doc.querySelector('.page.open'), null); // チェックしても行は開かない
    let asked = '';
    s.w.confirm = m => { asked = m; return false; };
    del.click();
    await wait();
    assert.match(asked, /2 ページのコメント 3 件/);
    assert.equal(s.state.comments.length, 4);
    s.w.confirm = () => true;
    del.click();
    await wait();
    assert.deepEqual(s.state.comments.map(c => c.id), ['b0']);
    assert.equal(del.disabled, true);
  } finally { s.close(); }
});

test('pages hidden by the filter are never part of the selection', async () => {
  const s = manage([...page('a'), ...page('b')]);
  try {
    await wait();
    s.w.confirm = () => true;
    s.doc.querySelector('#selectAll').click();
    s.doc.querySelector('#q').value = 'b';
    s.doc.querySelector('#q').oninput();
    s.doc.querySelector('#deleteSelected').click();
    await wait();
    assert.deepEqual(s.state.comments.map(c => c.id), ['a0']);
  } finally { s.close(); }
});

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
    const items = s.doc.querySelectorAll('.comments > li');
    assert.equal(items.length, 2);
    assert.equal(items[0].querySelectorAll('.target-box').length, 1);
    assert.equal(items[0].querySelectorAll('.chip').length, 0);
    assert.equal(items[1].querySelectorAll('.target-box').length, 2);
    assert.deepEqual([...items[1].querySelectorAll('.chip')].map(c => c.textContent), ['A', 'B']);
    const q = s.doc.querySelector('#q');
    q.value = '探したい文言';
    q.oninput();
    assert.equal(s.doc.querySelectorAll('#pages > li').length, 1);
    q.value = '見つからない';
    q.oninput();
    assert.equal(s.doc.querySelectorAll('#pages > li').length, 0);
  } finally { s.close(); }
});

test('manage JSON exports use the shared item shape with version 2', async () => {
  const s = manage(data());
  try {
    let blob = null;
    s.w.URL.createObjectURL = b => { blob = b; return 'blob:x'; };
    s.w.URL.revokeObjectURL = () => {};
    s.w.HTMLAnchorElement.prototype.click = function() {};
    await wait();
    s.doc.querySelector('#exportAll').onclick();
    const all = JSON.parse(await blob.text());
    assert.equal(all.version, 2);
    assert.deepEqual(all.pages[0].items.map(i => i.targets.map(t => t.label + ':' + t.text)), [['A:古い要素'], ['A:送信', 'B:探したい文言']]);
    s.doc.querySelector('.ops button:nth-child(2)').click();
    const page = JSON.parse(await blob.text());
    assert.equal(page.version, 2);
    assert.equal(page.items[1].targets[1].label, 'B');
  } finally { s.close(); }
});
