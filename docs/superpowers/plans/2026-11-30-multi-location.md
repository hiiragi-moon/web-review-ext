# 複数の場所をひもづけるコメント Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1 件のコメントに場所（要素・文字）を A・B・C… と複数ひもづけ、ピン・一覧・出力のすべてで扱えるようにする（v1.5.0）。

**Architecture:** コメントの場所情報を `targets` 配列に移し、共通モジュール `model.js`（グローバル `ReviewModel`）に正規化・名前付け・JSON 化を集める。コンテンツスクリプトは「場所 1 つ」単位で描画・光らせる・撮影位置集めを行い、サイドパネルは「場所を足す先のコメント」を状態に持って Shift 連続選択と「＋ 場所を追加」を実現する。保存済みデータは更新時にバックグラウンドで移し替え、読む側も読み込み直後に正規化する。

**Tech Stack:** Chrome 拡張 Manifest V3、素の JavaScript（クラシックスクリプト、ビルドなし）、テストは `node --test` + jsdom。

**Spec:** `docs/superpowers/specs/2026-11-30-multi-location-design.md`（実装者は必ず両方を読む。画面の文言と出力の形は spec が正）

## Global Constraints

- ビルド工程なし。共通コードは `frames.js` と同じく、グローバルに 1 つのオブジェクトを置く形（`ReviewModel`）。`module` があれば `module.exports` にも入れる。
- 保存先は `chrome.storage.local` の `comments`。コメント本体には `kind / selector / framePath / tag / text / quote / range / image` を持たせない（`targets` にだけある）。
- A・B… は保存しない。配列の位置から作る。0→A … 25→Z、26→AA。
- 場所が 1 か所のときは、画面にも AI用コピーにも名前を出さない（ピンは「1」）。JSON だけは 1 か所でも `label: "A"`。
- JSON 出力には `version: 2`。
- 最後の 1 か所は外せない。解決済みのコメントは場所を足す・外すことができない。
- 選択中の Esc は選択を終えるだけ。コメント欄・一覧の編集のキャンセルにはならない。
- 画面の文言・コメントは日本語。既存コードの書き方（短い関数、日本語コメント）に合わせる。
- 版は v1.5.0（`manifest.json`、`package.json`、README の「現在の版」）。
- 各タスクの最後に `npm test` と `npm run check` が通ること（`check` に `model.js` を足すのは Task 1）。

## Review Focus

1. **古い形のコメントが残ったまま開いているタブ**（拡張を更新したがページを再読み込みしていない、または移し替えより先に読んだ）— ピン・一覧・出力が壊れずに出ること。→ Task 3・5・7 のテストで、古い形のデータを `state.comments` に入れて確かめる。
2. **Shift で集めている途中の Esc がパネル側で押される**（フォーカスが一覧の編集欄にある）— 選択だけ終わり、編集はキャンセルされないこと。→ Task 6 のテスト。
3. **Shift＋ドラッグで 2 つ目の文字を選ぶ**とき、1 つ目の選択範囲が残っていてブラウザが範囲を広げてしまう — 2 つ目は独立した文字として足されること。→ Task 4 のテスト（文字を足したあとに選択が空になっていること）。
4. **同じ場所を 2 回選ぶ／別ページに移ってから選ぶ** — 増えずにお知らせが出ること。→ Task 5 のテスト。
5. **場所の一部だけが撮影時に見えない PDF** — 見えた場所だけに印が付き、注記が「※ B は…」になること。→ Task 8 のテスト。

---

## File Structure

| ファイル | 役割 | 変更 |
|---|---|---|
| `model.js` | データの形の正規化・名前・同じ場所の判定・JSON 1 件・並び順 | 新規 |
| `tests/model.test.cjs` | `model.js` の単体テスト | 新規 |
| `background.js` | 更新時の移し替え | 変更 |
| `manifest.json` | コンテンツスクリプトに `model.js` を足す、版 | 変更 |
| `content.js` | 場所単位のピン・光らせる・撮影位置、Shift 連続選択 | 変更 |
| `sidepanel.html` / `sidepanel.js` / `sidepanel.css` | 場所の追加・外す・一覧・編集・出力 | 変更 |
| `report.js` / `report.css` | 複数の場所のレポート表示 | 変更 |
| `manage.html` / `manage.js` / `manage.css` | 管理画面の場所表示・検索・JSON | 変更 |
| `tests/frames.test.cjs` / `tests/panel.test.cjs` / `tests/background.test.cjs` | `model.js` を読み込むよう setup を直し、テストを足す | 変更 |
| `tests/manage.test.cjs` / `tests/report.test.cjs` | 管理画面・レポートのテスト | 新規 |
| `CHANGELOG.md` / `README.md` / `package.json` | 版と説明 | 変更 |

---

### Task 1: 共通モジュール `model.js`

**Files:**
- Create: `model.js`
- Create: `tests/model.test.cjs`
- Modify: `package.json`（`check` に `node --check model.js` を足す）

**Interfaces:**
- Produces（グローバル `ReviewModel`、および `module.exports`）:
  - `TARGET_KEYS: string[]` = `["kind","selector","framePath","tag","text","quote","range","image"]`
  - `toTarget(data: object) -> Target` — `data` から `TARGET_KEYS` だけを取り出す。`kind` が無ければ `"element"`、`framePath` が無ければ `[]`、`image` が無ければ `""`。`quote`/`range` は `kind === "text"` のときだけ残す。
  - `normalize(c: Comment) -> Comment` — `targets` が配列なら `c` をそのまま返す（同じ参照）。無ければ `toTarget(c)` を 1 つ持つ `targets` を作り、`TARGET_KEYS` を除いた新しいオブジェクトを返す。
  - `normalizeAll(list: Comment[]) -> { list: Comment[], changed: boolean }`
  - `label(i: number) -> string` — 0→"A"、25→"Z"、26→"AA"、27→"AB"
  - `pinLabel(no: number, i: number, count: number) -> string` — count 1 → `"3"`、2 以上 → `"3B"`
  - `sameTarget(a: Target, b: Target) -> boolean` — kind・selector・framePath が同じで、文字なら quote と `range.start` も同じ
  - `targetSummary(t: Target) -> string` — 文字：`「<quote の空白を 1 つにしたもの>」`、要素：text があれば `「text」`、無ければ `<tag>`（いまの `renderTarget` の文字部分と同じ）
  - `jsonItem(c: Comment, no: number) -> object` — spec 7 章の形
  - `byOrder(a, b) -> number` — `(a.order ?? a.createdAt) - (b.order ?? b.createdAt)`

- [ ] **Step 1: 失敗するテストを書く** — `tests/model.test.cjs`（`const M = require('../model.js')`）

```js
test('normalize moves legacy element fields into targets and is idempotent', () => {
  const old = { id: 'a', pageKey: 'k', selector: '#x', tag: 'p', text: 'Hi', image: 'img', comment: 'c', createdAt: 1 };
  const n = M.normalize(old);
  assert.deepEqual(n.targets, [{ kind: 'element', selector: '#x', framePath: [], tag: 'p', text: 'Hi', image: 'img' }]);
  assert.equal('selector' in n, false);
  assert.equal(n.comment, 'c');
  assert.equal(M.normalize(n), n);
});
test('normalize keeps quote and range for legacy text comments', () => {
  const n = M.normalize({ id: 'b', kind: 'text', selector: 'h1', framePath: ['#f'], tag: 'h1', text: 'ユーザ', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' } });
  assert.deepEqual(n.targets[0], { kind: 'text', selector: 'h1', framePath: ['#f'], tag: 'h1', text: 'ユーザ', quote: 'ユーザ一覧', range: { start: 0, prefix: '', suffix: 'ページ' }, image: '' });
});
test('normalizeAll reports whether anything changed', () => {
  assert.equal(M.normalizeAll([{ id: 'a', selector: '#x' }]).changed, true);
  assert.equal(M.normalizeAll([{ id: 'a', targets: [] }]).changed, false);
});
test('labels and pin labels', () => {
  assert.deepEqual([0, 1, 25, 26, 27].map(M.label), ['A', 'B', 'Z', 'AA', 'AB']);
  assert.equal(M.pinLabel(3, 0, 1), '3');
  assert.equal(M.pinLabel(3, 1, 2), '3B');
});
test('sameTarget compares place identity, not image or text', () => {
  const a = { kind: 'text', selector: 'p', framePath: [], quote: 'x', range: { start: 2 } };
  assert.equal(M.sameTarget(a, { ...a, image: 'i', range: { start: 2, prefix: 'z' } }), true);
  assert.equal(M.sameTarget(a, { ...a, range: { start: 5 } }), false);
  assert.equal(M.sameTarget({ kind: 'element', selector: '#a', framePath: ['#f'] }, { kind: 'element', selector: '#a', framePath: [] }), false);
});
test('jsonItem uses targets with labels even for a single place', () => {
  const c = M.normalize({ id: 'a', kind: 'text', selector: 'h1', tag: 'h1', text: 'ユ', quote: 'ユーザ一覧', range: { start: 0 }, comment: 'c', author: '山田', resolved: true, resolution: 'r' });
  assert.deepEqual(M.jsonItem(c, 2), { no: 2, comment: 'c', resolution: 'r', author: '山田', resolved: true,
    targets: [{ label: 'A', kind: 'text', selector: 'h1', framePath: [], tag: 'h1', text: 'ユーザ一覧', image: '' }] });
});
```

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/model.test.cjs` / Expected: FAIL（`Cannot find module '../model.js'`）
- [ ] **Step 3: `model.js` を実装する** — 即時関数で包み、最後に `globalThis.ReviewModel = api; if (typeof module !== "undefined") module.exports = api;`。`package.json` の `check` の先頭に `node --check model.js &&` を足す。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test && npm run check` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git add model.js tests/model.test.cjs package.json && git commit -m "feat: コメントの場所を targets 配列で扱う共通モジュールを追加"`

---

### Task 2: 更新時の移し替え（バックグラウンド）

**Files:**
- Modify: `background.js:1-4`（先頭で `importScripts("model.js")`、`onInstalled` に移し替え）
- Modify: `tests/background.test.cjs`（`worker()` の context に `importScripts` と `chrome.storage.local` を足す）

**Interfaces:**
- Consumes: `ReviewModel.normalizeAll`
- Produces: なし（保存データが新しい形になる）

- [ ] **Step 1: 失敗するテストを書く** — `worker()` を `vm.createContext` 方式にし、`importScripts: f => vm.runInContext(fs.readFileSync(f, 'utf8'), ctx)` と `chrome.storage.local = { get: async () => state, set: async p => Object.assign(state, p) }` を渡す。`worker({ comments })` で初期データを渡せるようにする。

```js
test('updating the extension migrates stored comments to targets', async () => {
  const w = worker({ comments: [{ id: 'a', selector: '#x', tag: 'p', text: 't', comment: 'c' }] });
  await Promise.all(w.chrome.runtime.onInstalled.fns.map(f => f({ reason: 'update' })));
  assert.deepEqual(w.state.comments[0].targets[0].selector, '#x');
  assert.equal('selector' in w.state.comments[0], false);
});
test('migration does not write when nothing changed', async () => {
  const w = worker({ comments: [{ id: 'a', targets: [] }] });
  let writes = 0; const set = w.chrome.storage.local.set; w.chrome.storage.local.set = async p => { writes++; return set(p); };
  await Promise.all(w.chrome.runtime.onInstalled.fns.map(f => f({ reason: 'update' })));
  assert.equal(writes, 0);
});
```

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/background.test.cjs` / Expected: 新しい 2 件が FAIL、既存は PASS
- [ ] **Step 3: 実装する** — `onInstalled` のリスナーを `async ({ reason })` にし、`setPanelBehavior` はそのまま、`reason === "update"` のとき `comments` を読んで `normalizeAll`、`changed` のときだけ書き戻す。リスナーは Promise を返す（テストが待てるように）。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: 拡張の更新時に保存済みコメントを新しい形へ移し替える"`

---

### Task 3: コンテンツスクリプトを場所単位に（ピン・光らせる・撮影位置）

**Files:**
- Modify: `manifest.json`（`content_scripts.js` を `["model.js", "frames.js", "content.js"]`）
- Modify: `content.js` — `owns`（11 行目）、`targetOf`（105-130）、`load`（469-485、読み込み直後に `normalize`、`byOrder` は `ReviewModel.byOrder` を使う）、`renderPins`（540-579）、`flash`（581-600）、`beginShot`（609-630）、`frameTargets`（665-690）
- Modify: `tests/frames.test.cjs`（setup で `frames.js` の前に `model.js` を eval）
- Modify: `sidepanel.css` は触らない（ピンの CSS は `content.js` の Shadow DOM 内）

**Interfaces:**
- Consumes: `ReviewModel.normalize`, `byOrder`, `pinLabel`
- Produces:
  - `owns(t: Target) -> boolean`（場所の `framePath` で判定）
  - `targetOf(t: Target) -> { el, rects, text } | null`（場所 1 つ）
  - `focus` メッセージ：`{ type: "focus", id: string, index?: number }`
  - `shot-begin` の返す `targets` と `shot-frame-begin` の返す配列の 1 件：`{ id: string, index: number, text: boolean, rects: Rect[] }`

- [ ] **Step 1: 失敗するテストを書く** — `tests/frames.test.cjs` に足す

```js
test('a comment with places in the top page and a nested frame gets lettered pins in each frame', async () => {
  const s = setup();
  try {
    s.state.comments = [
      { id: 'one', pageKey: 'https://claude.ai/artifact/example', targets: [{ kind: 'element', selector: '#same', framePath: [] }], createdAt: 1 },
      { id: 'two', pageKey: 'https://claude.ai/artifact/example', createdAt: 2, targets: [
        { kind: 'element', selector: '#same', framePath: [] },
        { kind: 'element', selector: '#same', framePath: ['#outer', '#inner'] }] },
    ];
    s.changed.forEach(f => f({ comments: {} }));
    await wait(100);
    const pins = w => [...w.document.querySelector('div').shadowRoot.querySelectorAll('.pin')].map(p => p.textContent);
    assert.deepEqual(pins(s.top), ['1', '2A']);
    assert.deepEqual(pins(s.nested), ['2B']);
  } finally { s.close(); }
});
test('focus with an index scrolls only that place; without an index it scrolls to A', async () => {
  // 上と同じデータ。index: 1 → nested のボタンと top の #outer がスクロール、top のボタンはしない。
  // index なし → top のボタンがスクロールし、nested のボタンはしない
});
test('PDF targets are reported per place with their index', async () => {
  // 上と同じデータで shot-begin を request し、top の targets に { id: 'two', index: 0 } があり、
  // collect-frame-targets 用に nested で shot-frame-begin を request すると { id: 'two', index: 1 } が返る
});
```
2 件目・3 件目は既存の「pins with identical element selectors…」「PDF frame targets use parent page coordinates…」と同じ書き方で、コメントに書いた期待値を `assert` にする。既存テスト（古い形のデータ）がそのまま通ることも確かめる（Review Focus 1）。

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/frames.test.cjs` / Expected: 新しい 3 件が FAIL
- [ ] **Step 3: 実装する**
  - `comments` は `normalize` 済み。ピンは `comments.forEach((c, i) => c.targets.forEach((t, j) => …))` で、`owns(t)` かつ見えている場所に `pinLabel(i + 1, j, c.targets.length)`。
  - 2 文字以上のピンは横長にする：`.pin` に `min-width:22px;width:auto;padding:0 6px;border-radius:11px;box-sizing:border-box`（1 文字のときの見た目は変えない）。
  - `flash(msg)`：`index` があればその場所だけ。無ければスクロールは A（`targets[0]`）、光らせるのは自分のフレームが持つ全部の場所。子フレームにある場所へのスクロール（いまの `path.length > ownPath.length` の処理）は、スクロール対象の場所の `framePath` で判定する。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test && npm run check` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: ピン・スクロール・撮影位置を場所ごとに扱う"`

---

### Task 4: コンテンツスクリプトの Shift 連続選択

**Files:**
- Modify: `content.js` — `pickElement`（245-262）、`pickText`（264-285）、`onUp`（292-298）、`onKey`（300-317）、`emitPicked`（210-221）、`pick-key` の受け取り（695 付近）
- Modify: `tests/frames.test.cjs`

**Interfaces:**
- Produces:
  - `picked` メッセージ：`{ type: "picked", data: {…場所の項目, pageKey, url, title, framePath}, clip, add: boolean }`（`add` は Shift で選んだか）
  - `pick-key` メッセージ：`{ type: "pick-key", key: string, shift?: boolean }`
  - `pickElement(el, add = false)`、`pickText(range, add = false)` — `add` のときは `stopPick()` を呼ばない

- [ ] **Step 1: 失敗するテストを書く**

```js
test('Shift+click adds a place and keeps picking; a plain click ends picking', async () => {
  // start-pick → mousemove → Shift 付き mouseup（button 0）→ picked が add:true で 1 件、
  // top の document.documentElement.style.cursor が 'crosshair' のまま。
  // もう一度 mousemove → Shift なし mouseup → picked が add:false で 2 件目、cursor が '' に戻る
});
test('Shift+Enter from the page or the panel adds the highlighted element and keeps picking', async () => {
  // keydown { key: 'Enter', shiftKey: true } → add:true、選択継続。
  // pick-key { key: 'Enter', shift: true } でも add:true
});
test('adding text with Shift clears the selection so the next drag starts fresh', async () => {
  // start-pick → 本文の文字に選択範囲を作り Shift 付き mouseup → picked.kind === 'text' かつ add:true、
  // その直後 top.getSelection().isCollapsed === true
});
```
（各テストのコメントの内容を、既存の「Enter picks the highlighted element…」と同じ書き方で `assert` にする。文字のテストは `button` の中身を使って範囲を作る）

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/frames.test.cjs` / Expected: 新しい 3 件が FAIL
- [ ] **Step 3: 実装する** — `onUp` と `onKey` で `e.shiftKey` を `add` として渡す。`add` のときは選んだあと `getSelection()?.removeAllRanges()` と `hideHl()`（次のホバーでまた出る）。要素の撮影でオーバーレイを隠す処理は、`add` でも同じ（`clip-done` で戻る）。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: 選択中の Shift で場所を続けて選べるようにする"`

---

### Task 5: サイドパネル — 新しい形で保存し、場所を足す・外す

**Files:**
- Modify: `sidepanel.html`（`#form` の `#target` を場所の並び `#targets` にし、その下に `<button id="addTarget">＋ 場所を追加</button>`。`<script src="model.js">` を `sidepanel.js` の前に）
- Modify: `sidepanel.js` — `getAll`（28、読み込み直後に `normalizeAll(...).list`）、`renderTarget`（55-68）、`onPicked`（440-464）、メッセージ受け取り（378-397）、`#pick` のクリック（326-347）、`resetPickButton`（350-353）
- Modify: `sidepanel.css`（場所の並び・チップ・×）
- Modify: `tests/panel.test.cjs`（setup で `model.js` を eval してから `sidepanel.js`）

**Interfaces:**
- Consumes: `ReviewModel.toTarget`, `normalizeAll`, `sameTarget`, `label`, `targetSummary`
- Produces（`sidepanel.js` 内。Task 6・7 が使う）:
  - `let addTo = null` — 次に選んだ場所を足す先のコメント id（null なら新規）
  - `startPick(to: string | null)` — いまの `#pick` クリックの中身を関数にしたもの。`addTo = to` にして選択を始める
  - `addTarget(id: string, target: Target, pageKey: string) -> Promise<boolean>` — 同じ場所・別ページなら `notice` を出して false
  - `removeTarget(id: string, index: number) -> Promise<void>` — 1 か所しかないときは何もしない
  - `renderTargets(box: Element, c: Comment, { removable: boolean, onFocus?: (index) => void })` — 場所を並べる。2 か所以上なら各行の先頭に名前のチップ、`removable` かつ 2 か所以上なら ×
  - `endPicking()` — ボタン表示を戻し、全フレームに `stop-pick`、`addTo = null`

- [ ] **Step 1: 失敗するテストを書く**（`panel()` を使う。`receive({ type: 'picked', data, add })`）

```js
test('a plain pick saves a new comment with one place and opens the form', async () => {
  // picked（add なし）→ state.comments[0].targets.length === 1、targets[0].framePath が ['#artifact']、
  // コメント本体に selector が無い。#form が表示、#targets にチップ（A）が無い
});
test('Shift picks collect places into one comment and the button shows the count', async () => {
  // picked add:true（#a）→ add:true（#b）→ add:false（#c）→ comments が 1 件で targets の selector が ['#a','#b','#c']。
  // 2 回目の後、#pick の文字が「選択中：2 か所（Shift で追加、Enter・Esc で終了）」。
  // add:true の間は stop-pick が送られず、最後の add:false で送られる
});
test('Escape while collecting keeps the collected places', async () => {
  // add:true を 2 回 → pick-cancelled → comments[0].targets.length === 2、#form が表示のまま
});
test('the add button appends to the comment in the form', async () => {
  // picked（#a）→ #addTarget.onclick() → picked（#b）→ targets が 2 件、チップが A・B
});
test('picking the same place again or a place on another page does not add it', async () => {
  // #a を 2 回 → targets 1 件、#notice が「その場所はすでに入っています」。
  // tab.url を別ページに変えて picked → 「別のページの場所は追加できません」
});
test('Shift+Enter pressed in the panel is forwarded with shift', async () => {
  // 選択中にパネルで keydown { key: 'Enter', shiftKey: true } → sent に { type:'pick-key', key:'Enter', shift:true }
});
test('removing a place relabels the rest and the last place cannot be removed', async () => {
  // 3 か所 → B の × → selector が ['#a','#c']、チップが A・B。1 か所になったら × が出ない
});
```
既存の「first frame selection wins…」は、`state.comments[0].targets[0].framePath` を見るように直す。

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/panel.test.cjs` / Expected: 新しい 7 件と直した 1 件が FAIL
- [ ] **Step 3: 実装する**
  - `onPicked(data, clip, add)`：`add` でなければ `endPicking()`。撮影は場所ごと（いまと同じ `captureClip`）。`toTarget(data)` を作り、`addTo` があれば `addTarget`、無ければ新規コメント `{ id, pageKey, url, title, targets: [target], comment: "", author, createdAt, resolved: false }` を保存して `formId` に。`add` なら `addTo = その id`。`add` のときは `#text` にフォーカスしない。終わったら（`add` でない）`#text` にフォーカス。
  - いまの「最初に届いた picked だけ受け取る」（`picking` クラスの判定）は残す。`add` で選択が続く間は `picking` のまま。
  - `pick-cancelled` は `endPicking()`（集めた場所は消さない）。
  - パネル側の keydown で Enter を転送するときに `shift: e.shiftKey` を付ける（Task 4 の `pick-key`）。
  - 届いた `picked` は 1 件ずつ順番に処理する（前の撮影・保存が終わるまで次を待つ）。撮影は前回の `captureVisibleTab` から 500ms 以上あける。撮れなかったら画像なしで足す。
  - 古い `#target` の `renderTarget(box, c)` は「場所 1 つ」を描く `renderTarget(box, t)` にし、`renderTargets` から呼ぶ。チップの文字は `label(i)`。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test && npm run check` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: サイドパネルで場所を足す・外す"`

---

### Task 6: サイドパネル — 一覧と編集

**Files:**
- Modify: `sidepanel.js` — `refresh` の項目描画（230-322）、`editor`（166-210）、`cancelEdit`（159-164）、編集開始（`edit.onclick`）、パネルの keydown（363-372）
- Modify: `sidepanel.css`
- Modify: `tests/panel.test.cjs`

**Interfaces:**
- Consumes: Task 5 の `renderTargets`, `startPick`, `removeTarget`
- Produces:
  - `editing` に `origTargets: Target[]` を足す（編集開始時に `structuredClone(c.targets)`）
  - 一覧の項目クリック：`send({ type: "focus", id })`、チップのクリック：`send({ type: "focus", id, index })`（`stopPropagation`）

- [ ] **Step 1: 失敗するテストを書く**

```js
test('list items show lettered places and focus all or one place', async () => {
  // 2 か所のコメント → li の .quote にチップ A・B。li.onclick() → sent に { type:'focus', id } で index なし。
  // チップ B の click → { type:'focus', id, index: 1 }
});
test('cancelling a list edit restores both the text and the places', async () => {
  // 1 か所のコメントを編集 → #addTarget 相当（編集欄の「＋ 場所を追加」）→ picked #b → targets 2 件（その場で保存済み）。
  // 編集欄のキャンセル → targets 1 件、comment も元に戻る
});
test('Escape while picking from a list edit ends picking but keeps the edit open', async () => {
  // 編集欄から「＋ 場所を追加」→ 編集欄の textarea で keydown Escape → stop-pick が送られ、編集欄（.edit）が残る
});
test('resolved comments cannot add or remove places', async () => {
  // resolved:true の 2 か所のコメント → 解決コメントの編集欄に「＋ 場所を追加」も × も無い
});
```

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/panel.test.cjs` / Expected: 新しい 4 件が FAIL
- [ ] **Step 3: 実装する**
  - 項目の `.quote` を `renderTargets(quote, c, { removable: false, onFocus })` に。
  - 本文の編集欄（`field === "comment"`）に場所の並び（`removable: true`）と「＋ 場所を追加」（`startPick(c.id)`）を足す。
  - `cancelEdit` は `{ [field]: orig, targets: origTargets }` を書き戻す（`origTargets` があるときだけ targets を戻す）。
  - 編集欄の textarea の Escape と、パネルの keydown の Escape は、選択中（`#pick.picking`）なら `endPicking()` だけ。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: 一覧と編集で複数の場所を扱う"`

---

### Task 7: AI用コピーと JSON 出力（サイドパネル）

**Files:**
- Modify: `sidepanel.js` — `aiMarkdown`（512-541）、`#json`（581-610）
- Modify: `tests/panel.test.cjs`

**Interfaces:**
- Consumes: `ReviewModel.jsonItem`, `label`
- Produces: JSON ファイルの形 `{ version: 2, title, url, items: jsonItem[] }`

- [ ] **Step 1: 失敗するテストを書く**

```js
test('AI copy lists lettered places for a multi-place comment', async () => {
  // 2 か所（A: 要素 <button>「送信」 selector 'form > button.primary'、B: 文字「お問い合わせはこちら」 framePath ['iframe#help'] selector 'p.lead'）
  assert.match(copied, /## 1\. 2か所（A・B）\n### A：<button>「送信」\n- 場所：`form > button.primary`\n### B：文字「お問い合わせはこちら」\n- iframe：`iframe#help`\n- 場所：`p.lead`\n- 前後の文：…【お問い合わせはこちら】…\n- コメント：B のボタンの色を A に合わせる/);
  assert.match(copied, /1 件に場所が複数あるときは A・B… と名前を付けています/);
});
test('JSON export has version 2 and targets', async () => {
  // a.click を差し替えて Blob の中身を読む → data.version === 2、items[0].targets[1].label === 'B'
});
```
既存の「AI copy puts the visible comments…」は古い形のデータのまま、変更なしで通ること（1 か所の出力が変わらない）。

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/panel.test.cjs` / Expected: 新しい 2 件が FAIL
- [ ] **Step 3: 実装する** — 1 か所なら見出しと項目はいまの形（`c.targets[0]` を使う）。2 か所以上なら見出しを `## ${no}. ${n}か所（${A・B…}）${解決済み}`、場所ごとに `### ${label}：${見出しの対象部分}` と、その場所の iframe・場所・前後の文・画像の行。そのあとにコメント・どう直したか・記入者。冒頭の説明行は、載せるコメントに 2 か所以上のものがあるときだけ足す（文言は spec 7 章）。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git commit -am "feat: AI用コピーと JSON 出力を複数の場所に対応"`

---

### Task 8: PDF 出力とレポート

**Files:**
- Modify: `sidepanel.js` — `drawMarks`（655-688）、`#pdf`（691-750）
- Modify: `report.html`（`report.js` の前に `<script src="model.js">`）、`report.js` — `target`（10-21）、項目の描画（66-80）
- Modify: `report.css`
- Create: `tests/report.test.cjs`
- Modify: `tests/panel.test.cjs`

**Interfaces:**
- Consumes: Task 3 の位置 1 件 `{ id, index, text, rects }`、`ReviewModel.pinLabel`, `label`
- Produces: レポートの 1 項目 `{ y, no, found, resolved, comment, resolution, author, createdAt, targets: [{ label, kind, target, tag, targetImage, found }] }`（`label` は 1 か所なら `""`）

- [ ] **Step 1: 失敗するテストを書く**

```js
// panel.test.cjs
test('PDF report items carry per-place labels and found flags', async () => {
  // 2 か所のコメント。shot-begin の返事を { docH:800, vw:1000, vh:800, targets:[{ id, index:0, rects:[{x:0,y:300,w:10,h:10}] }, { id, index:1, rects:[] }] }、
  // captureVisibleTab と OffscreenCanvas を差し替える → get-report で返る report.items[0] が
  // y === 300、found === true、targets.map(t => [t.label, t.found]) が [['A', true], ['B', false]]
});
// report.test.cjs（report.html を jsdom で開き、chrome.runtime.sendMessage が上の形の report を返す）
test('report lists lettered places and names the ones missing from the image', async () => {
  // .target が 2 つ、先頭に A・B。.missing の文字が「※ B は撮影時に画面に見えていなかったため、左の図に印はありません」
});
test('report keeps the current note when no place was visible', async () => {
  // 1 か所・found:false → 「※ 撮影時に画面に見えていなかったため、左の図に印はありません」
});
```

- [ ] **Step 2: 失敗を確かめる** — Run: `npm test` / Expected: 新しい 3 件が FAIL
- [ ] **Step 3: 実装する** — `drawMarks` は位置 1 件ごとに `pinLabel(no, index, count)` を描く（`count` はコメントの場所の数）。2 文字以上の円は横長の角丸にする。項目の `y` は見つかった場所のいちばん上、`found` はどれか 1 つでも見つかったか。注記の場所が複数なら「※ B・C は…」。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test && npm run check` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: PDF 出力を複数の場所に対応"`

---

### Task 9: 管理画面

**Files:**
- Modify: `manage.html`（`<script src="model.js">` を `manage.js` の前に）、`manage.js` — `load`（17-23、読み込み直後に `normalizeAll`）、`byOrder`（12、`ReviewModel.byOrder` に）、検索（57）、`targetBox`（62-76）、`pageJson`（136-152）、`#exportAll`（172-178）
- Modify: `manage.css`
- Create: `tests/manage.test.cjs`

**Interfaces:**
- Consumes: `ReviewModel.normalizeAll`, `jsonItem`, `targetSummary`, `label`, `byOrder`
- Produces: `pageJson(g)` → `{ version: 2, title, url, items }`、すべて出力 → `{ version: 2, exportedAt, pages: [{ title, url, items }] }`

- [ ] **Step 1: 失敗するテストを書く**（`manage.html` を jsdom で開き、`chrome.storage.local.get` が古い形と新しい形の混ざったデータを返す）

```js
test('manage page shows every place and searches their text', async () => {
  // 2 か所のコメント（B の quote が「探したい文言」）→ ページを開くと .target が 2 つ。#q に「探したい文言」でそのページが残る
});
test('manage JSON exports use the shared item shape with version 2', async () => {
  // 「すべてJSON出力」→ data.version === 2、pages[0].items[0].targets[0].label === 'A'。古い形のコメントも targets で出る
});
```

- [ ] **Step 2: 失敗を確かめる** — Run: `node --test tests/manage.test.cjs` / Expected: FAIL
- [ ] **Step 3: 実装する** — 一覧の対象表示は、2 か所以上なら名前付きで並べる（サイドパネルと同じ見た目の規則）。
- [ ] **Step 4: 通ることを確かめる** — Run: `npm test && npm run check` / Expected: すべて PASS
- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: 管理画面を複数の場所に対応"`

---

### Task 10: 版と文書

**Files:**
- Modify: `manifest.json`、`package.json`（`"version": "1.5.0"`）
- Modify: `CHANGELOG.md`（先頭に `## v1.5.0（2026-11-30）`）
- Modify: `README.md`（「現在の版」、2. コメントを付ける、3. コメントを管理する、5. 出力、JSON の形、ファイル構成に `model.js`）

- [ ] **Step 1: CHANGELOG を書く** — 新機能（複数の場所、＋ 場所を追加、Shift で続けて選ぶ、ピン 1A・1B、出力）、変更（JSON の形が `version: 2` に。前の版では読めない）、注意（更新すると保存済みのコメントを新しい形に移し替える。念のため更新前に管理画面の「すべてJSON出力」を）。
- [ ] **Step 2: README を直す** — 上の各節に、spec 6・7 章の操作と出力の説明を、いまの README の書き方（短い箇条書き・表）で足す。
- [ ] **Step 3: 確かめる** — Run: `npm test && npm run check && grep -n '1.5.0' manifest.json package.json README.md` / Expected: すべて PASS、3 ファイルに 1.5.0
- [ ] **Step 4: Commit** — `git add -A && git commit -m "v1.5.0: 1つのコメントに複数の場所をひもづける"`
