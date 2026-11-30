const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 30));

function report(r) {
  const dom = new JSDOM(fs.readFileSync('report.html', 'utf8'), { url: 'https://extension.test/report.html?id=x', runScripts: 'outside-only' });
  const w = dom.window;
  w.chrome = {
    runtime: { sendMessage: async m => (m.type === 'get-report' ? r : { error: 'no' }) },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  w.print = () => {};
  w.eval(fs.readFileSync('report.js', 'utf8'));
  return { w, close: () => dom.window.close() };
}
const base = { id: 'x', title: 'T', url: 'https://a.test/', createdAt: 1, image: '', vw: 1000 };
const item = (targets, found) => ({ no: 1, y: null, found, resolved: false, comment: 'c', resolution: '', author: '', createdAt: 1, targets });

test('report lists lettered places and names the ones missing from the image', async () => {
  const s = report({ ...base, items: [item([
    { label: 'A', kind: 'element', target: '送信', tag: 'button', targetImage: '', found: true },
    { label: 'B', kind: 'text', target: 'お問い合わせ', tag: 'p', targetImage: '', found: false },
  ], true)] });
  try {
    await wait();
    const li = s.w.document.querySelector('#items li');
    assert.deepEqual([...li.querySelectorAll('.place .chip')].map(c => c.textContent), ['A', 'B']);
    assert.equal(li.querySelectorAll('.target').length, 2);
    assert.match(li.querySelectorAll('.target')[1].textContent, /お問い合わせ/);
    assert.equal(li.querySelector('.missing').textContent, '※ B は撮影時に画面に見えていなかったため、左の図に印はありません');
  } finally { s.close(); }
});

test('report keeps the current note when no place was visible', async () => {
  const s = report({ ...base, items: [item([{ label: '', kind: 'element', target: '', tag: 'div', targetImage: '', found: false }], false)] });
  try {
    await wait();
    const li = s.w.document.querySelector('#items li');
    assert.equal(li.querySelectorAll('.chip').length, 0);
    assert.equal(li.querySelector('.target').textContent, '<div>');
    assert.equal(li.querySelector('.missing').textContent, '※ 撮影時に画面に見えていなかったため、左の図に印はありません');
  } finally { s.close(); }
});
