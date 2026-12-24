const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 30));

function panel({ otherWindow = false, state: init = {} } = {}) {
  const dom = new JSDOM(fs.readFileSync('sidepanel.html', 'utf8'), { url: 'https://extension.test/sidepanel.html', runScripts: 'outside-only' });
  const w = dom.window, handlers = [], connects = [], sent = [], state = { comments: [], ...init };
  const tab = { id: 10, windowId: 1, url: 'https://claude.ai/artifact/example', title: 'Artifact' };
  // 別ウィンドウ(id 2)で表示中のタブ。最後に操作したのはこちらのウィンドウ
  const other = { id: 20, windowId: 2, url: 'https://other.test/page', title: 'Other' };
  const event = { addListener() {} };
  const tabEvents = { activated: [], updated: [] };
  w.chrome = {
    runtime: { onMessage: { addListener: f => handlers.push(f) }, onConnect: { addListener: f => connects.push(f) }, sendMessage: async () => '' },
    windows: { getCurrent: async () => ({ id: 1 }) },
    tabs: {
      query: async (q = {}) => !otherWindow ? [tab]
        : q.windowId === 1 ? [tab] : q.windowId === 2 || q.lastFocusedWindow ? [other] : [tab, other],
      sendMessage: async (id, msg, options) => { sent.push({ id, ...msg, options }); return { ok: true }; },
      onActivated: { addListener: f => tabEvents.activated.push(f) }, onUpdated: { addListener: f => tabEvents.updated.push(f) },
    },
    storage: {
      local: { get: async (key, cb) => { if (cb) cb(state); return state; }, set: async patch => Object.assign(state, patch) },
      session: { get: async () => ({}), onChanged: event }, onChanged: event,
    },
  };
  w.eval(fs.readFileSync('ui.js', 'utf8'));
  w.eval(fs.readFileSync('io.js', 'utf8'));
  w.eval(fs.readFileSync('sidepanel.js', 'utf8'));
  const receive = (msg, frameId = 2) => handlers.forEach(f => f(msg, { tab, frameId }, () => {}));
  const connect = (name) => {
    const fns = [];
    const p = { name, sender: { tab, frameId: 0 }, onDisconnect: { addListener: f => fns.push(f) }, postMessage() {}, disconnect() {} };
    connects.forEach(f => f(p));
    return fns; // 接続を受けた直後(awaitの前)に登録されているか見る
  };
  return { w, state, sent, receive, connect, tabEvents, other, close: () => dom.window.close() };
}

test('first frame selection wins, stops every frame and is saved under the tab URL', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.receive({ type: 'picked', data: { pageKey: 'https://child.test/', url: 'https://child.test/', framePath: ['#artifact'], selector: '#target', text: 'Target' } });
    s.receive({ type: 'picked', data: { selector: '#unwanted' } }, 3);
    await wait();
    await s.w.document.querySelector('#save').onclick();
    assert.equal(s.state.comments.length, 1);
    assert.equal(s.state.comments[0].pageKey, 'https://claude.ai/artifact/example');
    assert.deepEqual(structuredClone(s.state.comments[0].framePath), ['#artifact']);
    assert.ok(s.sent.some(m => m.type === 'stop-pick' && m.options === undefined));
  } finally { s.close(); }
});

test('Escape in one frame stops selection in every frame', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.receive({ type: 'pick-cancelled' });
    await wait();
    assert.ok(s.sent.some(m => m.type === 'stop-pick'));
    assert.equal(s.w.document.querySelector('#pick').classList.contains('picking'), false);
  } finally { s.close(); }
});

test('every received port swallows the back/forward cache disconnect error immediately', () => {
  const s = panel();
  try {
    for (const name of ['pins', 'review-frame']) {
      assert.ok(s.connect(name).length > 0, `${name} port has no onDisconnect listener before the first await`);
    }
  } finally { s.close(); }
});

test('updates in another window do not switch the panel away from its own tab or close the comment being written', async () => {
  const s = panel({ otherWindow: true });
  try {
    s.state.comments = [{ id: 'mine', pageKey: 'https://claude.ai/artifact/example', selector: '#a', comment: '', createdAt: 1 }];
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.receive({ type: 'picked', data: { selector: '#target', text: 'Target' } });
    await wait();
    const doc = s.w.document;
    assert.equal(doc.querySelector('#form').hidden, false);
    doc.querySelector('#text').value = '書きかけ';
    // 別ウィンドウでタブを再読み込み・切り替え
    s.tabEvents.updated.forEach(f => f(s.other.id, { status: 'complete' }, s.other));
    s.tabEvents.activated.forEach(f => f({ tabId: s.other.id, windowId: 2 }));
    await wait(60);
    assert.equal(doc.querySelector('#form').hidden, false);
    assert.equal(doc.querySelector('#text').value, '書きかけ');
    assert.deepEqual([...doc.querySelectorAll('#list li.item')].map(li => li.dataset.id), ['mine']);
    // このウィンドウのタブが更新されたときは描き直す(別ウィンドウのタブに切り替わらない)
    s.tabEvents.updated.forEach(f => f(10, { status: 'complete' }, {}));
    await wait(60);
    assert.equal(doc.querySelectorAll('#list li.item').length, 1);
    assert.equal(doc.querySelector('#form').hidden, false);
    assert.equal(doc.querySelector('#text').value, '書きかけ');
  } finally { s.close(); }
});

test('AI copy puts a short request with list numbering on the clipboard', async () => {
  const s = panel();
  try {
    let copied = '';
    Object.defineProperty(s.w.navigator, 'clipboard', { value: { writeText: async t => { copied = t; } } });
    const key = 'https://claude.ai/artifact/example';
    s.state.comments = [
      { id: 'a', pageKey: key, kind: 'element', tag: 'button', selector: 'main > button', text: '保存する', comment: '色をプライマリーに\nローディングも出す', createdAt: 1, image: 'data:image/webp;base64,xxx' },
      { id: 'b', pageKey: key, kind: 'text', selector: 'h1', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' }, comment: '「ユーザー一覧」に統一', createdAt: 2 },
      { id: 'c', pageKey: key, kind: 'element', tag: 'p', selector: '#x', framePath: ['#outer'], text: '', comment: '', createdAt: 3 },
      { id: 'z', pageKey: 'https://other.test/', selector: '#y', comment: '別ページ', createdAt: 4 },
    ];
    await wait();
    await s.w.document.querySelector('#copyAi').onclick();
    assert.equal(copied, `「Artifact」を、下のコメントのとおりに修正してください。
https://claude.ai/artifact/example

1. 「保存する」 → 色をプライマリーに
   ローディングも出す
   場所: main > button

2. 「ユーザ一覧」 → 「ユーザー一覧」に統一
   場所: h1

3. <p> → (コメント未入力)
   場所: iframe #outer の中の #x
`);
    assert.match(s.w.document.querySelector('#notice').textContent, /3 件をコピーしました/);
  } finally { s.close(); }
});

test('checked comments are deleted together, and select-all only covers the page on screen', async () => {
  const s = panel();
  try {
    const key = 'https://claude.ai/artifact/example';
    s.state.comments = [
      ...['a', 'b', 'c'].map((id, i) => ({ id, pageKey: key, selector: '#' + id, comment: id, createdAt: i + 1 })),
      { id: 'z', pageKey: 'https://other.test/', selector: '#z', comment: '別ページ', createdAt: 9 },
    ];
    const doc = s.w.document;
    const redraw = async () => { s.tabEvents.updated.forEach(f => f(10, { status: 'complete' }, {})); await wait(); };
    const checks = () => [...doc.querySelectorAll('#list .check')];
    await wait();
    await redraw();
    assert.equal(doc.querySelector('#deleteSelected').disabled, true);
    checks()[0].click();
    checks()[2].click();
    await redraw(); // 描き直しても選択は残る
    assert.deepEqual(checks().map(c => c.checked), [true, false, true]);
    assert.equal(doc.querySelector('#selectAll').indeterminate, true);
    assert.equal(doc.querySelector('#count').textContent, '2 / 3 件を選択中');

    s.w.confirm = () => false;
    await doc.querySelector('#deleteSelected').onclick({ stopPropagation() {} });
    assert.equal(s.state.comments.length, 4);
    s.w.confirm = () => true;
    await doc.querySelector('#deleteSelected').onclick({ stopPropagation() {} });
    assert.deepEqual([...s.state.comments].map(c => c.id), ['b', 'z']);

    await redraw();
    doc.querySelector('#selectAll').click();
    await doc.querySelector('#deleteSelected').onclick({ stopPropagation() {} });
    assert.deepEqual([...s.state.comments].map(c => c.id), ['z']);
  } finally { s.close(); }
});

// 対象を選んで、コメントを書くところまで進める
async function pickAndWrite(s, selector, text) {
  const doc = s.w.document;
  await doc.querySelector('#pick').onclick();
  s.receive({ type: 'picked', data: { selector, text: 'Target' } });
  await wait();
  doc.querySelector('#text').value = text;
  doc.querySelector('#text').oninput();
}

test('a picked target joins the list only when it is saved, and cancel leaves nothing behind', async () => {
  const s = panel();
  try {
    await wait();
    const doc = s.w.document;
    await pickAndWrite(s, '#a', 'なおす');
    await doc.querySelector('#text').onblur();
    assert.equal(s.state.comments.length, 0);
    await doc.querySelector('#save').onclick();
    assert.deepEqual([...s.state.comments].map(c => `${c.selector} ${c.comment}`), ['#a なおす']);
    assert.equal(doc.querySelector('#form').hidden, true);
    assert.deepEqual(Object.keys(s.state.drafts), []);

    await pickAndWrite(s, '#b', '');
    await doc.querySelector('#cancel').onclick();
    assert.equal(s.state.comments.length, 1);
    assert.equal(doc.querySelector('#form').hidden, true);
    assert.deepEqual(Object.keys(s.state.drafts), []);
  } finally { s.close(); }
});

test('picking the next target saves written text but drops an empty one', async () => {
  const s = panel();
  try {
    await wait();
    await pickAndWrite(s, '#empty', '');
    await pickAndWrite(s, '#written', '保存の押し忘れ');
    assert.equal(s.state.comments.length, 0);
    await pickAndWrite(s, '#next', '');
    assert.deepEqual([...s.state.comments].map(c => c.selector), ['#written']);
    assert.equal(s.w.document.querySelector('#form').hidden, false);
  } finally { s.close(); }
});

test('an unsaved comment comes back when the panel is opened again, only on its own page', async () => {
  const first = panel();
  let drafts;
  try {
    await wait();
    await pickAndWrite(first, '#a', '書きかけ');
    await first.w.document.querySelector('#text').onblur();
    drafts = structuredClone(JSON.parse(JSON.stringify(first.state.drafts)));
  } finally { first.close(); }

  const again = panel({ state: { drafts } });
  try {
    await wait();
    const doc = again.w.document;
    assert.equal(doc.querySelector('#form').hidden, false);
    assert.equal(doc.querySelector('#text').value, '書きかけ');
    assert.equal(doc.querySelectorAll('#list li.item').length, 0);
    await doc.querySelector('#save').onclick();
    assert.deepEqual([...again.state.comments].map(c => c.comment), ['書きかけ']);
  } finally { again.close(); }

  const other = panel({ state: { drafts: { 'https://other.test/': { id: 'x', pageKey: 'https://other.test/', comment: '別ページ' } } } });
  try {
    await wait();
    assert.equal(other.w.document.querySelector('#form').hidden, true);
    assert.equal(other.state.drafts['https://other.test/'].comment, '別ページ');
  } finally { other.close(); }
});

test('JSON import opens from both the side panel bar and the bottom panel menu', async () => {
  const s = panel();
  try {
    await wait();
    let opened = 0;
    s.w.IO.pickAndImport = () => { opened++; };
    const buttons = [...s.w.document.querySelectorAll('.import-json')];
    assert.deepEqual(buttons.map(b => b.textContent.trim()), ['JSON入力', 'JSON入力']);
    buttons.forEach(b => b.click());
    assert.equal(opened, 2);
  } finally { s.close(); }
});

test('a comment dragged past the top or bottom edge of the list still lands first or last', async () => {
  const s = panel({ state: { comments: [1, 2, 3].map(n => ({ id: String(n), pageKey: 'https://claude.ai/artifact/example', selector: 'p', tag: 'p', comment: `${n}`, createdAt: n })) } });
  try {
    await wait();
    const doc = s.w.document;
    const order = () => [...s.state.comments].sort((a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt)).map(c => c.id).join('');
    const fire = (el, type, y) => {
      const e = new s.w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y });
      e.dataTransfer = { setData() {} };
      el.dispatchEvent(e);
      return e;
    };
    // 一覧は y=100〜400。1件の高さは100
    const place = () => {
      doc.querySelector('#list').getBoundingClientRect = () => ({ left: 0, right: 300, top: 100, bottom: 400, width: 300, height: 300 });
      doc.querySelectorAll('#list li.item').forEach((li, i) => {
        li.getBoundingClientRect = () => ({ left: 0, right: 300, top: 100 + i * 100, bottom: 200 + i * 100, width: 300, height: 100 });
      });
    };
    place();
    fire(doc.querySelector('li.item[data-id="3"]'), 'dragstart', 350);
    assert.equal(fire(doc.querySelector('#filter'), 'dragover', 80).defaultPrevented, true); // 一覧より上
    fire(doc.querySelector('#filter'), 'drop', 80);
    await wait();
    assert.equal(order(), '312');

    await s.w.refresh?.();
    place();
    fire(doc.querySelector('li.item[data-id="3"]'), 'dragstart', 150);
    await wait();
    fire(doc.querySelector('#export'), 'dragover', 450); // 一覧より下
    fire(doc.querySelector('#export'), 'drop', 450);
    await wait();
    assert.equal(order(), '123');

    // 並べ替えていないときのドラッグ(文字やファイルなど)には手を出さない
    assert.equal(fire(doc.querySelector('#filter'), 'dragover', 80).defaultPrevented, false);
  } finally { s.close(); }
});

test('the target text is shown as selected, without added brackets', async () => {
  const s = panel({ state: { comments: [
    { id: 'a', pageKey: 'https://claude.ai/artifact/example', kind: 'text', quote: '保存', selector: 'p', tag: 'p', comment: '', createdAt: 1 },
    { id: 'b', pageKey: 'https://claude.ai/artifact/example', kind: 'text', quote: '「保存」', selector: 'p', tag: 'p', comment: '', createdAt: 2 },
    { id: 'c', pageKey: 'https://claude.ai/artifact/example', selector: 'hr', tag: 'hr', comment: '', createdAt: 3 },
  ] } });
  try {
    await wait();
    assert.equal([...s.w.document.querySelectorAll('#list .quote')].map(q => q.textContent).join('|'), '保存|「保存」|<hr>');
  } finally { s.close(); }
});

test('a JSON file dropped anywhere on the panel is imported, while other drags are left alone', async () => {
  const s = panel();
  try {
    await wait();
    const doc = s.w.document;
    const file = (name, text) => ({ name, text: async () => text });
    const fire = (type, types, files = []) => {
      const e = new s.w.MouseEvent(type, { bubbles: true, cancelable: true });
      e.dataTransfer = { types, files, setData() {} };
      doc.querySelector('#filter').dispatchEvent(e);
      return e;
    };
    assert.equal(fire('dragover', ['text/plain']).defaultPrevented, false);
    assert.equal(fire('dragover', ['Files']).defaultPrevented, true);
    assert.equal(doc.body.classList.contains('file-drop'), true);
    const json = JSON.stringify({ url: 'https://claude.ai/artifact/example', title: 'A', items: [{ kind: 'element', selector: '#a', tag: 'p', text: '対象', comment: 'もらったコメント' }] });
    assert.equal(fire('drop', ['Files'], [file('a.json', json), file('b.png', 'not json')]).defaultPrevented, true);
    await wait();
    assert.equal(doc.body.classList.contains('file-drop'), false);
    assert.equal(s.state.comments.map(c => c.comment).join(), 'もらったコメント');
    assert.match(doc.querySelector('#notice').textContent, /1 件を読み込みました[\s\S]*b\.png/);
    // パネルの中の画像を動かしたときは、ファイルとして扱わない
    fire('dragstart', ['Files']);
    assert.equal(fire('dragover', ['Files']).defaultPrevented, false);
    fire('dragend', ['Files']);
    assert.equal(fire('dragover', ['Files']).defaultPrevented, true);
  } finally { s.close(); }
});

test('messages disappear by themselves, except the one shown while capturing', async () => {
  const s = panel();
  try {
    await wait();
    const { w } = s, n = w.document.querySelector('#notice');
    const timers = new Map(); let id = 0;
    w.setTimeout = (f, ms) => (timers.set(++id, { f, ms }), id);
    w.clearTimeout = x => timers.delete(x);
    w.UI.notice(n, '1 件を読み込みました');
    assert.equal(n.classList.contains('show'), true);
    const [first] = timers.values();
    assert.ok(first.ms >= 2000 && first.ms <= 3000);
    // 新しいお知らせが出たら、前の時間切れは取り消す
    w.UI.notice(n, 'あ'.repeat(500));
    assert.equal(timers.size, 1);
    const [second] = timers.values();
    assert.equal(second.ms, 6000);
    second.f();
    assert.equal(n.classList.contains('show'), false);
    timers.clear();
    w.UI.notice(n, '撮影中', { keep: true });
    assert.equal(timers.size, 0);
    assert.equal(n.classList.contains('show'), true);
  } finally { s.close(); }
});
