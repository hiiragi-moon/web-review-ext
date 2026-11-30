const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const wait = () => new Promise(resolve => setTimeout(resolve, 30));

function panel({ otherWindow = false } = {}) {
  const dom = new JSDOM(fs.readFileSync('sidepanel.html', 'utf8'), { url: 'https://extension.test/sidepanel.html', runScripts: 'outside-only' });
  const w = dom.window, handlers = [], connects = [], sent = [], state = { comments: [] };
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
    assert.equal(doc.querySelectorAll('#list li.item').length, 2);
    assert.equal(doc.querySelector('#form').hidden, false);
  } finally { s.close(); }
});

test('AI copy puts the visible comments on the clipboard as Markdown with list numbering', async () => {
  const s = panel();
  try {
    let copied = '';
    Object.defineProperty(s.w.navigator, 'clipboard', { value: { writeText: async t => { copied = t; } } });
    const key = 'https://claude.ai/artifact/example';
    s.state.comments = [
      { id: 'a', pageKey: key, kind: 'element', tag: 'button', selector: 'main > button', text: '保存する', comment: '色をプライマリーに\nローディングも出す', author: '山田', createdAt: 1, image: 'data:image/webp;base64,xxx' },
      { id: 'b', pageKey: key, kind: 'text', selector: 'h1', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' }, comment: '「ユーザー一覧」に統一', resolved: true, resolution: '直した', createdAt: 2 },
      { id: 'c', pageKey: key, kind: 'element', tag: 'p', selector: '#x', framePath: ['#outer'], text: '', comment: '', createdAt: 3 },
      { id: 'z', pageKey: 'https://other.test/', selector: '#y', comment: '別ページ', createdAt: 4 },
    ];
    await wait();
    await s.w.document.querySelector('#copyAi').onclick();
    assert.match(copied, /^# レビューコメント：Artifact\n/);
    assert.match(copied, /未解決 2 件 \/ 全 3 件（未解決のみ/);
    assert.match(copied, /## 1\. <button>「保存する」\n- 場所：`main > button`\n- コメント：色をプライマリーに\n  ローディングも出す\n- 記入者：山田/);
    assert.match(copied, /## 3\. <p>\n- iframe：`#outer`\n- 場所：`#x`\n- コメント：\(コメント未入力\)/);
    assert.doesNotMatch(copied, /ユーザ一覧|別ページ|data:image/);

    s.w.document.querySelector('#showDone').checked = true;
    await s.w.document.querySelector('#copyAi').onclick();
    assert.match(copied, /## 2\. 文字「ユーザ一覧」（解決済み）\n- 場所：`h1`\n- 前後の文：…【ユーザ一覧】ページ…\n- コメント：「ユーザー一覧」に統一\n- どう直したか：直した/);
    assert.match(s.w.document.querySelector('#notice').textContent, /3 件を Markdown でコピーしました/);
  } finally { s.close(); }
});

const pick = (s, selector, add) => s.receive({ type: 'picked', data: { kind: 'element', selector, tag: 'div', text: selector }, add });
const chips = (box) => [...box.querySelectorAll('.chip')].map(c => c.textContent);
const picking = (s) => s.w.document.querySelector('#pick').classList.contains('picking');

test('a plain pick saves a new comment with one place and opens the form', async () => {
  const s = panel();
  try {
    await wait();
    await s.w.document.querySelector('#pick').onclick();
    s.receive({ type: 'picked', data: { framePath: ['#artifact'], selector: '#target', text: 'Target' } });
    await wait();
    const c = s.state.comments[0];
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
    assert.equal(s.w.document.querySelector('#pick').textContent, '選択中：2 か所（Shift で追加、Enter・Esc で終了）');
    assert.equal(picking(s), true);
    assert.equal(s.sent.some(m => m.type === 'stop-pick'), false);
    pick(s, '#c', false);
    await wait();
    assert.equal(s.state.comments.length, 1);
    assert.deepEqual(structuredClone(s.state.comments[0].targets.map(t => t.selector)), ['#a', '#b', '#c']);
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
    assert.equal(s.state.comments[0].targets.length, 2);
    assert.equal(s.w.document.querySelector('#form').hidden, false);
    assert.equal(picking(s), false);
    // 次の選択は新しいコメントになる
    await s.w.document.querySelector('#pick').onclick();
    pick(s, '#c', false);
    await wait();
    assert.equal(s.state.comments.length, 2);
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
    assert.equal(s.state.comments.length, 1);
    assert.deepEqual(structuredClone(s.state.comments[0].targets.map(t => t.selector)), ['#a', '#b']);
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
    assert.equal(s.state.comments[0].targets.length, 1);
    assert.equal(s.w.document.querySelector('#notice').textContent, 'その場所はすでに入っています');
    s.tab.url = 'https://claude.ai/artifact/other';
    pick(s, '#b', true);
    await wait();
    assert.equal(s.state.comments[0].targets.length, 1);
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
    assert.deepEqual(structuredClone(s.state.comments[0].targets.map(t => t.selector)), ['#a', '#c']);
    assert.deepEqual(chips(box), ['A', 'B']);
    await box.querySelectorAll('.remove')[0].onclick(new s.w.MouseEvent('click'));
    await wait();
    assert.deepEqual(structuredClone(s.state.comments[0].targets.map(t => t.selector)), ['#c']);
    assert.equal(box.querySelectorAll('.remove').length, 0);
  } finally { s.close(); }
});
