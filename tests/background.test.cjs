const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function worker({ comments } = {}) {
  const listeners = () => ({ fns: [], addListener(f) { this.fns.push(f); } });
  const onMessage = listeners(), onConnect = listeners(), sent = [];
  const state = comments ? { comments } : {};
  const chrome = {
    runtime: { onMessage, onConnect, onInstalled: listeners() },
    tabs: { onRemoved: listeners(), sendMessage: async (tabId, msg, options) => {
      sent.push({ tabId, ...msg, options });
      if (options?.frameId === 9) throw new Error('frame unloaded');
      return msg.type === 'frame-state' ? { picking: true, dock: true } : [{ id: `comment-${options?.frameId}`, rects: [] }];
    } },
    commands: { onCommand: listeners() },
    storage: { session: { get: async () => ({}), onChanged: listeners() }, local: { get: async () => state, set: async p => { Object.assign(state, p); } } },
    sidePanel: { setPanelBehavior() {} },
  };
  const ctx = vm.createContext({ chrome, console, URL });
  ctx.importScripts = f => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx);
  vm.runInContext(fs.readFileSync('background.js', 'utf8'), ctx);
  const connect = frameId => {
    const onDisconnect = listeners();
    const p = { name: 'review-frame', sender: { tab: { id: 10 }, frameId }, onDisconnect };
    onConnect.fns.forEach(f => f(p));
    return () => onDisconnect.fns.forEach(f => f());
  };
  const request = (type, frameId = 0) => new Promise(resolve => onMessage.fns.forEach(f => f({ type }, { tab: { id: 10, url: 'https://claude.ai/artifact/example?view=preview', title: 'Artifact' }, frameId }, resolve)));
  const connectNamed = name => {
    const onDisconnect = listeners();
    onConnect.fns.forEach(f => f({ name, sender: { tab: { id: 10 }, frameId: 0 }, onDisconnect }));
    return onDisconnect;
  };
  return { connect, connectNamed, request, sent, chrome, state };
}

test('PDF collector addresses each child separately, tolerates navigation and excludes the parent', async () => {
  const w = worker();
  w.connect(0); w.connect(2); w.connect(7); w.connect(9);
  const result = await w.request('collect-frame-targets');
  assert.deepEqual(structuredClone(result), [{ id: 'comment-2', rects: [] }, { id: 'comment-7', rects: [] }]);
  assert.deepEqual(w.sent.map(m => m.options.frameId), [2, 7, 9]);
});

test('a stale disconnected document cannot remove its replacement from the collector', async () => {
  const w = worker();
  const disconnectOld = w.connect(2);
  w.connect(2);
  disconnectOld();
  const result = await w.request('collect-frame-targets');
  assert.deepEqual(structuredClone(result), [{ id: 'comment-2', rects: [] }]);
});

test('late-loading child gets selection state from frame zero', async () => {
  const w = worker();
  const state = await w.request('initial-frame-state', 5);
  assert.deepEqual(state, { picking: true, dock: true });
  assert.deepEqual(structuredClone(w.sent), [{ tabId: 10, type: 'frame-state', options: { frameId: 0 } }]);
});


test('parent page identity is returned only on the extension runtime channel', async () => {
  const w = worker();
  const page = await w.request('frame-page', 5);
  assert.deepEqual(structuredClone(page), {
    pageKey: 'https://claude.ai/artifact/example',
    url: 'https://claude.ai/artifact/example?view=preview',
    title: 'Artifact',
  });
});

test('ports for other contexts still swallow the back/forward cache disconnect error', () => {
  const w = worker();
  for (const name of ['pins', 'review-frame']) {
    assert.ok(w.connectNamed(name).fns.length > 0, `${name} port has no onDisconnect listener`);
  }
});

test('updating the extension migrates stored comments to targets', async () => {
  const w = worker({ comments: [{ id: 'a', selector: '#x', tag: 'p', text: 't', comment: 'c' }] });
  await Promise.all(w.chrome.runtime.onInstalled.fns.map(f => f({ reason: 'update' })));
  assert.equal(w.state.comments[0].targets[0].selector, '#x');
  assert.equal('selector' in w.state.comments[0], false);
  assert.equal(w.state.comments[0].comment, 'c');
});

test('migration does not write when nothing changed', async () => {
  const w = worker({ comments: [{ id: 'a', targets: [] }] });
  let writes = 0;
  const set = w.chrome.storage.local.set;
  w.chrome.storage.local.set = async p => { writes++; return set(p); };
  await Promise.all(w.chrome.runtime.onInstalled.fns.map(f => f({ reason: 'update' })));
  assert.equal(writes, 0);
});

test('migration keeps a comment written while it was migrating', async () => {
  const w = worker({ comments: [{ id: 'a', selector: '#x' }] });
  const get = w.chrome.storage.local.get;
  let calls = 0;
  w.chrome.storage.local.get = async k => {
    const r = await get(k);
    if (++calls === 1) { const snap = JSON.parse(JSON.stringify(r)); w.state.comments = [...w.state.comments, { id: 'b', targets: [] }]; return snap; }
    return JSON.parse(JSON.stringify(r));
  };
  await Promise.all(w.chrome.runtime.onInstalled.fns.map(f => f({ reason: 'update' })));
  assert.deepEqual(w.state.comments.map(c => c.id), ['a', 'b']);
  assert.ok(w.state.comments[0].targets);
});
