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
  w.eval(fs.readFileSync('ui.js', 'utf8'));
  w.eval(fs.readFileSync('io.js', 'utf8'));
  w.eval(fs.readFileSync('manage.js', 'utf8'));
  return { w, doc: w.document, state, close: () => w.close() };
}
const page = (id, n = 1) => Array.from({ length: n }, (_, i) => ({ id: id + i, pageKey: `https://${id}.test/`, url: `https://${id}.test/`, title: id, comment: id, createdAt: 1 }));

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
