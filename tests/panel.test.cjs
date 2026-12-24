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
  w.eval(fs.readFileSync('model.js', 'utf8'));
  w.eval(fs.readFileSync('ui.js', 'utf8'));
  w.eval(fs.readFileSync('io.js', 'utf8'));
  w.eval(fs.readFileSync('sidepanel.js', 'utf8'));
  const receive = (msg, frameId = 2) => handlers.forEach(f => f(msg, { tab: { ...tab }, frameId }, () => {}));
  const connect = (name) => {
    const fns = [];
    const p = { name, sender: { tab, frameId: 0 }, onDisconnect: { addListener: f => fns.push(f) }, postMessage() {}, disconnect() {} };
    connects.forEach(f => f(p));
    return fns; // 接続を受けた直後(awaitの前)に登録されているか見る
  };
  return { w, tab, state, sent, receive, connect, tabEvents, other, close: () => dom.window.close() };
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
    assert.deepEqual(structuredClone(s.state.comments[0].targets[0].framePath), ['#artifact']);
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
    assert.deepEqual([...s.state.comments].map(c => `${c.targets[0].selector} ${c.comment}`), ['#a なおす']);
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
    assert.deepEqual([...s.state.comments].map(c => c.targets[0].selector), ['#written']);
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

const pick = (s, selector, add) => s.receive({ type: 'picked', data: { kind: 'element', selector, tag: 'div', text: selector }, add });
const chips = (box) => [...box.querySelectorAll('.chip')].map(c => c.textContent);
const draftOf = (s) => Object.values(s.state.drafts || {})[0]; // 保存する前の、書きかけのコメント
const picking = (s) => s.w.document.querySelector('#pick').classList.contains('picking');

test('a plain pick starts a new comment with one place and opens the form', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.receive({ type: 'picked', data: { framePath: ['#artifact'], selector: '#target', text: 'Target' } });
    await wait();
    const c = draftOf(s);
    assert.equal(c.targets.length, 1);
    assert.deepEqual(structuredClone(c.targets[0].framePath), ['#artifact']);
    assert.equal('selector' in c, false);
    assert.equal(s.w.document.querySelector('#form').hidden, false);
    assert.deepEqual(chips(s.w.document.querySelector('#targets')), []);
    assert.match(s.w.document.querySelector('#targets').textContent, /Target/);
  } finally { s.close(); }
});

test('Shift picks collect places into one comment and the button shows the count', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true);
    await wait();
    pick(s, '#b', true);
    await wait();
    assert.equal(s.w.document.querySelector('#pick').textContent, '選択中：2 か所（Shift で追加、Esc で終了）');
    assert.equal(picking(s), true);
    assert.equal(s.sent.some(m => m.type === 'stop-pick'), false);
    pick(s, '#c', false);
    await wait();
    assert.equal(s.state.comments.length, 0);
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#a', '#b', '#c']);
    assert.ok(s.sent.some(m => m.type === 'stop-pick'));
    assert.equal(picking(s), false);
    assert.deepEqual(chips(s.w.document.querySelector('#targets')), ['A', 'B', 'C']);
  } finally { s.close(); }
});

test('Escape while collecting keeps the collected places', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true);
    await wait();
    pick(s, '#b', true);
    await wait();
    s.receive({ type: 'pick-cancelled' });
    await wait();
    assert.equal(draftOf(s).targets.length, 2);
    assert.equal(s.w.document.querySelector('#form').hidden, false);
    assert.equal(picking(s), false);
    // 次の選択は新しいコメントになる
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#c', false);
    await wait();
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#c']);
  } finally { s.close(); }
});

test('the add button appends to the comment in the form', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', false);
    await wait();
    await s.w.document.querySelector('#addTarget').onclick();
    assert.equal(picking(s), true);
    pick(s, '#b', false);
    await wait();
    assert.equal(s.state.comments.length, 0);
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#a', '#b']);
    assert.deepEqual(chips(s.w.document.querySelector('#targets')), ['A', 'B']);
  } finally { s.close(); }
});

test('picking the same place again or a place on another page does not add it', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true);
    await wait();
    pick(s, '#a', true);
    await wait();
    assert.equal(draftOf(s).targets.length, 1);
    assert.equal(s.w.document.querySelector('#notice').textContent, 'その場所はすでに入っています');
    s.tab.url = 'https://claude.ai/artifact/other';
    pick(s, '#b', true);
    await wait();
    assert.equal(draftOf(s).targets.length, 1);
    assert.equal(s.w.document.querySelector('#notice').textContent, '別のページの場所は追加できません');
  } finally { s.close(); }
});

test('Shift+Enter pressed in the panel is forwarded with shift', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.w.document.body.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await wait();
    assert.ok(s.sent.some(m => m.type === 'pick-key' && m.key === 'Enter' && m.shift === true));
  } finally { s.close(); }
});

test('removing a place relabels the rest and the last place cannot be removed', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true); await wait();
    pick(s, '#b', true); await wait();
    pick(s, '#c', false); await wait();
    const box = s.w.document.querySelector('#targets');
    await box.querySelectorAll('.remove')[1].onclick(new s.w.MouseEvent('click'));
    await wait();
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#a', '#c']);
    assert.deepEqual(chips(box), ['A', 'B']);
    await box.querySelectorAll('.remove')[0].onclick(new s.w.MouseEvent('click'));
    await wait();
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#c']);
    assert.equal(box.querySelectorAll('.remove').length, 0);
  } finally { s.close(); }
});

const key = 'https://claude.ai/artifact/example';
const two = (extra = {}) => ({ id: 'm', pageKey: key, comment: '元の文', createdAt: 1, targets: [
  { kind: 'element', selector: '#a', framePath: [], tag: 'div', text: 'A要素', image: '' },
  { kind: 'element', selector: '#b', framePath: [], tag: 'div', text: 'B要素', image: '' }], ...extra });
const item = (s) => s.w.document.querySelector('#list li.item');
const clickEdit = (s) => item(s).querySelector('.icon-edit').onclick(new s.w.MouseEvent('click'));

test('list items show lettered places and focus all or one place', async () => {
  const s = panel();
  try {
    s.state.comments = [two()];
    await s.w.refresh();
    await wait();
    const li = item(s);
    assert.deepEqual(chips(li), ['A', 'B']);
    li.onclick();
    let f = s.sent.filter(m => m.type === 'focus').pop();
    assert.equal(f.id, 'm');
    assert.equal('index' in f, false);
    li.querySelectorAll('.chip')[1].onclick(new s.w.MouseEvent('click'));
    f = s.sent.filter(m => m.type === 'focus').pop();
    assert.equal(f.index, 1);
  } finally { s.close(); }
});

test('cancelling a list edit restores both the text and the places', async () => {
  const s = panel();
  try {
    s.state.comments = [{ ...two(), targets: [two().targets[0]] }];
    await wait();
    await clickEdit(s);
    await wait();
    const edit = item(s).querySelector('.edit');
    await edit.querySelector('.add-target').onclick();
    pick(s, '#b', false);
    await wait();
    assert.equal(s.state.comments[0].targets.length, 2);
    const ta = item(s).querySelector('.edit textarea');
    ta.value = '書き換え'; ta.oninput();
    await [...item(s).querySelectorAll('.edit button')].find(b => b.textContent === 'キャンセル').onclick();
    await wait();
    assert.equal(s.state.comments[0].targets.length, 1);
    assert.equal(s.state.comments[0].comment, '元の文');
  } finally { s.close(); }
});

test('Escape while picking from a list edit ends picking but keeps the edit open', async () => {
  const s = panel();
  try {
    s.state.comments = [two()];
    await wait();
    await clickEdit(s);
    await wait();
    await item(s).querySelector('.edit .add-target').onclick();
    assert.equal(picking(s), true);
    s.sent.length = 0;
    const ta = item(s).querySelector('.edit textarea');
    ta.dispatchEvent(new s.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait();
    assert.ok(s.sent.some(m => m.type === 'stop-pick'));
    assert.equal(picking(s), false);
    assert.ok(item(s).querySelector('.edit'));
  } finally { s.close(); }
});

const multiComment = () => ({ id: 'q', pageKey: key, comment: 'B のボタンの色を A に合わせる', createdAt: 1, targets: [
  { kind: 'element', selector: 'form > button.primary', framePath: [], tag: 'button', text: '送信', image: 'data:image/webp;base64,xx' },
  { kind: 'text', selector: 'p.lead', framePath: ['iframe#help'], tag: 'p', text: 'お問い合わせ', quote: 'お問い合わせはこちら', range: { start: 0, prefix: '', suffix: '' }, image: '' }] });

test('AI copy lists lettered places for a multi-place comment', async () => {
  const s = panel();
  try {
    let copied = '';
    Object.defineProperty(s.w.navigator, 'clipboard', { value: { writeText: async t => { copied = t; } } });
    s.state.comments = [multiComment()];
    await wait();
    await s.w.document.querySelector('#copyAi').onclick();
    assert.equal(copied, `「Artifact」を、下のコメントのとおりに修正してください。
https://claude.ai/artifact/example

1. A「送信」、B「お問い合わせはこちら」 → B のボタンの色を A に合わせる
   場所A: form > button.primary
   場所B: iframe iframe#help の中の p.lead
`);
  } finally { s.close(); }
});

test('JSON export has version 2 and targets', async () => {
  const s = panel();
  try {
    let blob = null;
    s.w.URL.createObjectURL = b => { blob = b; return 'blob:x'; };
    s.w.HTMLAnchorElement.prototype.click = function() {};
    s.state.comments = [multiComment()];
    await wait();
    await s.w.document.querySelector('#json').onclick();
    const data = JSON.parse(await blob.text());
    assert.equal(data.version, 2);
    assert.equal(data.items[0].no, 1);
    assert.deepEqual(data.items[0].targets.map(t => [t.label, t.selector, t.text]), [['A', 'form > button.primary', '送信'], ['B', 'p.lead', 'お問い合わせはこちら']]);
  } finally { s.close(); }
});

test('PDF report items carry per-place labels and found flags', async () => {
  const s = panel();
  try {
    await wait();
    const c = multiComment();
    const items = s.w.reportItems([{ c, no: 1 }], [
      { id: 'q', index: 0, text: false, rects: [{ x: 0, y: 300, w: 10, h: 10 }] },
      { id: 'q', index: 1, rects: [] },
    ]);
    assert.equal(items[0].y, 300);
    assert.equal(items[0].found, true);
    assert.deepEqual(structuredClone(items[0].targets.map(t => [t.label, t.found, t.target])), [['A', true, '送信'], ['B', false, 'お問い合わせはこちら']]);
    const one = s.w.reportItems([{ c: { ...c, targets: [c.targets[0]] }, no: 2 }], []);
    assert.equal(one[0].targets[0].label, '');
    assert.equal(one[0].found, false);
    assert.equal(one[0].y, null);
  } finally { s.close(); }
});

test('PDF marks use lettered pins for multi-place comments', async () => {
  const s = panel();
  try {
    await wait();
    const texts = [];
    const ctx = new Proxy({}, { get: (o, k) => k === 'fillText' ? (t) => texts.push(t) : (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
    s.w.drawMarks(ctx, 1, [
      { id: 'q', index: 0, rects: [{ x: 0, y: 0, w: 5, h: 5 }] },
      { id: 'q', index: 1, rects: [{ x: 9, y: 9, w: 5, h: 5 }] },
      { id: 'r', index: 0, rects: [{ x: 1, y: 1, w: 5, h: 5 }] },
    ], new s.w.Map([['q', 1], ['r', 2]]), new s.w.Map([['q', 2], ['r', 1]]));
    assert.deepEqual(texts, ['1A', '1B', '2']);
  } finally { s.close(); }
});

test('cancelling the form while collecting ends picking instead of dropping later picks', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true); await wait();
    await s.w.document.querySelector('#cancel').onclick();
    await wait();
    assert.equal(s.state.comments.length, 0);
    assert.equal(draftOf(s), undefined);
    assert.equal(picking(s), false);
    assert.ok(s.sent.some(m => m.type === 'stop-pick'));
  } finally { s.close(); }
});

test('cancelling a list edit while picking into it ends picking so later picks are not kept', async () => {
  const s = panel();
  try {
    s.state.comments = [{ ...two(), targets: [two().targets[0]] }];
    await wait();
    await clickEdit(s);
    await wait();
    await item(s).querySelector('.edit .add-target').onclick();
    assert.equal(picking(s), true);
    await [...item(s).querySelectorAll('.edit button')].find(b => b.textContent === 'キャンセル').onclick();
    await wait();
    assert.equal(picking(s), false);
    pick(s, '#late', false); // 選択が終わっているので受け取らない
    await wait();
    assert.equal(s.state.comments[0].targets.length, 1);
  } finally { s.close(); }
});

test('ending from the panel right after a Shift pick keeps the queued place in the same comment', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true); await wait();
    pick(s, '#b', true);
    await s.w.document.querySelector('#pick').onclick(); // すぐにボタンで終える
    await wait(); await wait();
    assert.equal(s.state.comments.length, 0);
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#a', '#b']);
  } finally { s.close(); }
});

test('picking into a list edit puts the focus back in the edit box', async () => {
  const s = panel();
  try {
    s.state.comments = [{ ...two(), targets: [two().targets[0]] }];
    await wait();
    await clickEdit(s);
    await wait();
    await item(s).querySelector('.edit .add-target').onclick();
    pick(s, '#b', false);
    await wait(); await wait();
    assert.equal(s.w.document.activeElement, item(s).querySelector('.edit textarea'));
  } finally { s.close(); }
});

test('ending a pick from the page focuses the list edit, not the new-comment form', async () => {
  const s = panel();
  try {
    s.state.comments = [two()];
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#n', false); await wait(); // 新しいコメントの入力欄が開いている
    await s.w.refresh();
    const li = [...s.w.document.querySelectorAll('#list li.item')].find(l => l.dataset.id === 'm');
    await li.querySelector('.icon-edit').onclick(new s.w.MouseEvent('click'));
    await wait();
    const edit = () => [...s.w.document.querySelectorAll('#list li.item')].find(l => l.dataset.id === 'm').querySelector('.edit');
    await edit().querySelector('.add-target').onclick();
    s.receive({ type: 'pick-cancelled' });
    await wait(); await wait();
    assert.equal(s.w.document.activeElement, edit().querySelector('textarea'));
  } finally { s.close(); }
});

test('element captures for quick Shift picks are spaced to stay under the capture limit', async () => {
  const s = panel();
  try {
    const at = [];
    s.w.chrome.tabs.captureVisibleTab = async () => { at.push(Date.now()); throw new Error('stub'); };
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    const clip = { x: 0, y: 0, w: 10, h: 10, vw: 100 };
    s.receive({ type: 'picked', data: { kind: 'element', selector: '#a', tag: 'div' }, clip, add: true });
    s.receive({ type: 'picked', data: { kind: 'element', selector: '#b', tag: 'div' }, clip, add: true });
    s.receive({ type: 'picked', data: { kind: 'element', selector: '#c', tag: 'div' }, clip, add: true });
    await new Promise(r => setTimeout(r, 1700));
    assert.equal(at.length, 3);
    assert.ok(at[1] - at[0] >= 550 && at[2] - at[1] >= 550, `gaps ${at[1] - at[0]}, ${at[2] - at[1]}`);
    assert.equal(draftOf(s).targets.length, 3);
  } finally { s.close(); }
});

// 撮影の流れを差し替えて、切り出した範囲を記録する
function fakeCapture(s, reply) {
  const draws = [], asked = [];
  s.w.captureBitmap = async () => ({ width: 100 });
  s.w.OffscreenCanvas = class {
    constructor(w, h) { this.width = w; this.height = h; }
    getContext() { return { drawImage: (...a) => draws.push(a.slice(1, 5)) }; }
    async convertToBlob() { return new s.w.Blob(['x'], { type: 'image/webp' }); }
  };
  const send = s.w.chrome.tabs.sendMessage;
  s.w.chrome.tabs.sendMessage = async (id, msg, options) => {
    if (msg.type === 'clip-of') { asked.push({ msg, options }); return reply(); }
    return send(id, msg, options);
  };
  return { draws, asked };
}
const oldClip = { x: 5, y: 300, w: 10, h: 10, vw: 100 };
const pickWithClip = (s) => s.receive({ type: 'picked', data: { kind: 'element', selector: '#a', tag: 'div' }, clip: oldClip }, 2);

test('the element image is cut from where the element is now, asked of the frame that picked it', async () => {
  const s = panel();
  try {
    const f = fakeCapture(s, () => ({ clip: { x: 5, y: 40, w: 10, h: 10, vw: 100 } }));
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pickWithClip(s);
    await new Promise(r => setTimeout(r, 200));
    assert.equal(f.asked.length, 1);
    assert.equal(f.asked[0].options.frameId, 2);
    assert.equal(f.asked[0].msg.target.selector, '#a');
    assert.deepEqual(f.draws, [[5, 40, 10, 10]]);
    assert.match(draftOf(s).targets[0].image, /^data:image\/webp/);
  } finally { s.close(); }
});

test('no image is saved when the element has scrolled out of view before the capture', async () => {
  const s = panel();
  try {
    const f = fakeCapture(s, () => ({ clip: null }));
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pickWithClip(s);
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(f.draws, []);
    assert.equal(draftOf(s).targets[0].image, '');
  } finally { s.close(); }
});

test('the picked clip is used when the frame cannot answer', async () => {
  const s = panel();
  try {
    const f = fakeCapture(s, () => { throw new Error('no receiver'); });
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pickWithClip(s);
    await new Promise(r => setTimeout(r, 200));
    assert.deepEqual(f.draws, [[5, 300, 10, 10]]);
  } finally { s.close(); }
});

test('collected places are saved together as one comment', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true); await wait();
    pick(s, '#b', true); // まだ処理中のうちに保存する
    s.w.document.querySelector('#text').value = 'そろえる';
    await s.w.document.querySelector('#save').onclick();
    await wait();
    assert.equal(picking(s), false);
    assert.equal(draftOf(s), undefined);
    assert.deepEqual(structuredClone(s.state.comments.map(c => [c.comment, c.targets.map(t => t.selector)])), [['そろえる', ['#a', '#b']]]);
  } finally { s.close(); }
});

test('two Shift picks in a row stay in one comment even when picking ends before the first is processed', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#a', true);
    pick(s, '#b', true);
    s.receive({ type: 'pick-cancelled' });
    await wait(); await wait();
    assert.deepEqual(structuredClone(draftOf(s).targets.map(t => t.selector)), ['#a', '#b']);
  } finally { s.close(); }
});

test('deleting a comment while adding a place to it ends picking', async () => {
  const s = panel();
  try {
    s.w.confirm = () => true;
    s.state.comments = [two()];
    await wait();
    await clickEdit(s); await wait();
    await item(s).querySelector('.edit .add-target').onclick();
    item(s).querySelector('.check').click();
    await s.w.document.querySelector('#deleteSelected').onclick(new s.w.MouseEvent('click'));
    await wait();
    assert.equal(picking(s), false);
    assert.equal(s.state.comments.length, 0);
  } finally { s.close(); }
});

test('an unsaved comment written before the place format changed can still be finished', async () => {
  const s = panel({ state: { drafts: { [key]: { id: 'old', pageKey: key, url: key, title: 'A', kind: 'element', selector: '#a', tag: 'p', text: '対象', comment: '書きかけ', createdAt: 1 } } } });
  try {
    await wait();
    assert.match(s.w.document.querySelector('#targets').textContent, /対象/);
    await s.w.document.querySelector('#save').onclick();
    assert.equal(s.state.comments[0].targets[0].selector, '#a');
    assert.equal('selector' in s.state.comments[0], false);
  } finally { s.close(); }
});

// マウスで押して離すまでを再現する。focus の移動も起こす
async function press(s, target, up = target) {
  const fire = (el, type) => el.dispatchEvent(new s.w.MouseEvent(type, { bubbles: true, cancelable: true }));
  if (fire(target, 'mousedown')) s.w.document.activeElement?.blur();
  await wait();
  fire(up, 'mouseup');
  fire(target === up ? target : s.w.document.body, 'click');
  await wait(); await wait();
}
const withNotice = (s) => { // 保存のたびに変更の通知を届ける(実際の Chrome と同じ)
  const set = s.w.chrome.storage.local.set;
  s.w.chrome.storage.local.set = async (p) => { await set(p); if (p.comments) s.w.refreshSoon(); };
};
const typeEdit = (s, text) => { const ta = s.w.document.querySelector('.edit textarea'); ta.value = text; ta.oninput(); };

test('pressing anywhere outside the edit box saves the text and ends editing', async () => {
  for (const sel of ['#filter', '#list li.item .when', '#export .label']) {
    const s = panel();
    try {
      withNotice(s);
      s.state.comments = [two()];
      await wait();
      await clickEdit(s); await wait();
      typeEdit(s, '書き直した');
      await press(s, s.w.document.querySelector(sel));
      assert.equal(s.w.document.querySelector('.edit'), null, sel);
      assert.equal(s.state.comments[0].comment, '書き直した');
    } finally { s.close(); }
  }
});

test('the button pressed to leave an edit still works, even right after typing', async () => {
  const s = panel();
  try {
    withNotice(s);
    s.state.comments = [two(), { ...two(), id: 'n', comment: '次', createdAt: 2 }];
    await wait();
    await clickEdit(s); await wait();
    typeEdit(s, '書き直した');
    await press(s, s.w.document.querySelectorAll('#list .icon-edit')[1]);
    const boxes = s.w.document.querySelectorAll('.edit');
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].closest('li').dataset.id, 'n');
    assert.equal(s.w.document.activeElement, boxes[0].querySelector('textarea'));
    assert.deepEqual([...s.state.comments].map(c => c.comment), ['書き直した', '次']);
  } finally { s.close(); }
});

test('places, buttons and text selection of the comment being edited do not end the edit', async () => {
  const s = panel();
  try {
    withNotice(s);
    s.state.comments = [two()];
    await wait();
    await clickEdit(s); await wait();
    const open = () => !!s.w.document.querySelector('.edit');
    await press(s, item(s).querySelector('.chip'));
    assert.equal(open(), true);
    await press(s, item(s).querySelector('.edit textarea'), s.w.document.querySelector('#filter')); // 文字をドラッグして外で離す
    assert.equal(open(), true);
    await press(s, item(s).querySelector('.remove'));
    assert.equal(open(), true);
    assert.equal(s.state.comments[0].targets.length, 1);
    await press(s, item(s).querySelector('.edit .add-target'));
    await press(s, s.w.document.querySelector('#pick')); // 場所を選ぶのをやめるだけ
    assert.deepEqual([picking(s), open()], [false, true]);
    await press(s, [...item(s).querySelectorAll('.edit button')].find(b => b.textContent === 'キャンセル'));
    assert.deepEqual([open(), s.state.comments[0].targets.length], [false, 2]);
  } finally { s.close(); }
});
