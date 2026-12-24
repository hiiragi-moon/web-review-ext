const KEY = "comments";
const $ = (s) => document.querySelector(s);
const { toTarget, normalize, normalizeAll, sameTarget, label, targetSummary, byOrder, pinLabel } = ReviewModel; // model.js

let tab = null;
let pageKey = "";

const keyOf = (u) => {
  try { const x = new URL(u); return x.origin + x.pathname; } catch { return u || ""; }
};

// 下パネル(ページ内の iframe)として開かれているか。下パネルでは、置かれているタブだけを扱う
const DOCK = new URLSearchParams(location.search).has("dock");
if (DOCK) {
  document.body.classList.add("dock");
  $("#list").before($("#filter")); // 「すべて選択」を一覧の上に置き、各コメントのチェックと縦に揃える
}
let dockTab = null; // 「横に表示」でクリック直後に同期でサイドパネルを開くため、先に取っておく
if (DOCK) chrome.tabs.getCurrent().then((t) => (dockTab = t));

async function currentTab() {
  const t = DOCK
    ? await chrome.tabs.getCurrent()
    // 最後に操作したウィンドウではなく、このパネルがあるウィンドウのタブを見る。
    // lastFocusedWindow だと、別ウィンドウで操作中に届いた更新で、そちらのタブに切り替わってしまう
    : (await chrome.tabs.query({ active: true, windowId: (await chrome.windows.getCurrent()).id }))[0];
  tab = t;
  pageKey = t ? keyOf(t.url) : "";
}
// 読み込んだ直後に新しい形(場所を targets に持つ)へそろえる。更新直後で移し替えが終わる前でも壊れない
async function getAll() { return normalizeAll((await chrome.storage.local.get(KEY))[KEY]).list; }
async function setAll(v) { await chrome.storage.local.set({ [KEY]: v }); }
// id のコメントに patch を書き込む
async function update(id, patch) {
  const all = await getAll();
  const t = all.find((x) => x.id === id);
  if (!t) return;
  Object.assign(t, patch);
  await setAll(all);
}

const notice = (msg, options) => UI.notice($("#notice"), msg, options); // ui.js

function send(msg) {
  if (!tab) return Promise.resolve(false);
  return chrome.tabs.sendMessage(tab.id, msg).then(() => true).catch(() => false);
}

function ask(msg) {
  if (!tab) return Promise.resolve(null);
  return chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
}

// 場所 1 つの表示(文字なら選んだ文字、画像ならその画像・撮影した要素、それ以外は要素内の文字かタグ名)
// 長い文字は省略せず、枠の中でスクロールして読む
function renderTarget(box, t) {
  box.textContent = "";
  box.classList.toggle("has-image", !!t.image);
  if (t.image) {
    const img = document.createElement("img");
    img.src = t.image;
    img.alt = t.text || "";
    img.onerror = () => { box.classList.remove("has-image"); box.textContent = `<${t.tag}>`; };
    box.appendChild(img);
    return;
  }
  box.textContent = targetSummary(t);
}

// コメントの場所を並べる。2 か所以上なら先頭に名前(A, B…)を付ける。
// onRemove があれば × で外せる(最後の 1 か所は外せない)。onFocus があれば、名前を押すとその場所へ飛ぶ
function renderTargets(box, c, { onRemove, onFocus } = {}) {
  box.textContent = "";
  box.classList.add("targets");
  const many = c.targets.length > 1;
  c.targets.forEach((t, i) => {
    const row = document.createElement("div");
    row.className = "place";
    if (many) {
      const chip = document.createElement(onFocus ? "button" : "span");
      chip.className = "chip";
      chip.textContent = label(i);
      if (onFocus) {
        chip.title = `${label(i)} の場所を表示`;
        chip.onclick = (e) => { e.stopPropagation(); onFocus(i); };
      }
      row.append(chip);
    }
    const target = document.createElement("div");
    target.className = "target-box";
    renderTarget(target, t);
    row.append(target);
    if (onRemove && many) {
      const x = iconButton("close", `場所 ${label(i)} を外す`, () => onRemove(i));
      x.classList.add("remove");
      x.onmousedown = (e) => e.preventDefault(); // 押しても入力欄からフォーカスを外さない
      row.append(x);
    }
    box.append(row);
  });
}

// id のコメントを探す。書きかけ(別のページの分も)と、保存済みの両方を見る
async function findComment(id) {
  if (draft?.id === id) return draft;
  return (await getAll()).find((c) => c.id === id) || Object.values(await getDrafts()).find((d) => d.id === id);
}

// id のコメントに場所を足す。同じ場所・別のページの場所は足さない
async function addTarget(id, target, key) {
  const c = await findComment(id);
  if (!c) return; // 取り消し・削除された
  if (c.pageKey !== key) return notice("別のページの場所は追加できません");
  if (c.targets.some((t) => sameTarget(t, target))) return notice("その場所はすでに入っています");
  await setTargets(id, (targets) => [...targets, target]);
}

// id のコメントから index の場所を外す(後ろの名前は繰り上がる)。最後の 1 か所は残す
const removeTarget = (id, index) =>
  setTargets(id, (targets) => (targets.length > 1 ? targets.filter((_, i) => i !== index) : targets));

// 場所を変えて保存し、表示中の入力欄を描き直す。書きかけは drafts、保存済みは一覧にある
async function setTargets(id, change) {
  if (draft?.id === id) {
    draft.targets = change(draft.targets);
    renderDraft();
    return writeDraft();
  }
  const c = (await getAll()).find((x) => x.id === id);
  if (!c) return;
  await update(id, { targets: change(c.targets), updatedAt: Date.now() });
  if (editing?.id === id) await refresh(); // 編集欄にフォーカスがあると、保存の通知では描き直されないため
}

async function pageComments() {
  const all = await getAll();
  return all.filter((c) => c.pageKey === pageKey).sort(byOrder);
}

// id のコメントを beforeId の前へ動かし(null なら一番下)、番号を振り直す
async function move(id, beforeId) {
  if (id === beforeId) return;
  const list = await pageComments();
  const from = list.findIndex((c) => c.id === id);
  if (from < 0) return;
  const [m] = list.splice(from, 1);
  const to = beforeId ? list.findIndex((c) => c.id === beforeId) : list.length;
  list.splice(to < 0 ? list.length : to, 0, m);
  const order = new Map(list.map((c, i) => [c.id, i]));
  const all = await getAll();
  all.forEach((c) => { if (order.has(c.id)) c.order = order.get(c.id); });
  await setAll(all);
}

// ---- ドラッグで並べ替え(個々の項目ではなく座標で落とす位置を判定するので、一番上・一番下にも入れられる) ----
let dragId = null;
let dropBefore = null; // この id の前に入れる。null は一番下
const dropLine = document.createElement("li");
dropLine.className = "drop-line";

// 下パネルでは一覧が横並びなので、左右の位置で判定する
function placeDropLine(e) {
  const ul = $("#list");
  const p = DOCK ? e.clientX : e.clientY;
  const items = [...ul.querySelectorAll("li.item:not(.dragging)")];
  const next = items.find((li) => {
    const r = li.getBoundingClientRect();
    return DOCK ? p < r.left + r.width / 2 : p < r.top + r.height / 2;
  });
  dropBefore = next ? next.dataset.id : null;
  ul.insertBefore(dropLine, next || null);
  // 端に近づいたら自動でスクロール
  const r = ul.getBoundingClientRect();
  const [start, end] = DOCK ? [r.left, r.right] : [r.top, r.bottom];
  const d = p < start + 40 ? -12 : p > end - 40 ? 12 : 0;
  if (DOCK) ul.scrollLeft += d;
  else ul.scrollTop += d;
}

function endDrag() {
  dragId = null;
  dropLine.remove();
  document.querySelectorAll("li.dragging").forEach((x) => x.classList.remove("dragging"));
}

// 一覧の枠の外でも受け付ける。端に入れようとすると枠を少し越えやすく、枠内だけだと離しても無視されるため。
// 位置は座標で決まるので、上(下パネルでは左)に越えれば一番上、下(右)に越えれば一番下に入る
document.addEventListener("dragover", (e) => {
  if (!dragId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  placeDropLine(e);
});
document.addEventListener("drop", (e) => {
  if (!dragId) return;
  e.preventDefault();
  const id = dragId, before = dropBefore;
  endDrag();
  move(id, before);
});
document.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) dropLine.remove(); // パネルの外に出た
});

// 編集中の状態(一覧が描き直されても編集を続けられるよう保持する)
// 入力は自動で保存する(「保存」を押し忘れても残る)。「キャンセル」/Esc は編集前に戻す
// 場所も変えられる。origTargets は編集前の場所(キャンセルで戻す)
let editing = null; // { id, draft, saved, orig, origTargets, fresh }
let editTimer = 0;

async function writeEdit(e = editing) {
  clearTimeout(editTimer);
  if (!e) return;
  const comment = e.draft.trim();
  if (comment === e.saved) return;
  e.saved = comment;
  await update(e.id, { comment, updatedAt: Date.now() });
}

// 保存して編集を終える。待っている間に別のコメントの編集が始まることがあるので、先に editing を空ける
async function saveEdit() {
  const e = editing;
  editing = null;
  if (!e) return;
  endPickingInto(e.id);
  await pickQueue; // 受け取り途中の場所も入れてから閉じる
  await writeEdit(e);
  if (!editing) refresh(); // 別の編集が始まっていれば、そちらが描き直す
}

// 編集欄の外を押したら、保存して編集を終える。
// 編集中のコメントの場所(A・B と ×)と、その編集に足す場所を選んでいる間の選択ボタンは、編集の続きとして扱う
const inEdit = (el) => !!el?.closest?.(".edit, .remove, .chip")?.closest("li.item")?.querySelector(".edit") ||
  (!!el?.closest?.("#pick") && isPicking() && addTo === editing?.id);
let pressedOn = null;  // 押し始めた部品。入力欄の文字をドラッグで選んで外で離したときは、編集を終えない
let pressing = false;  // 押している間は描き直さない(押した部品が消えて、クリックが効かなくなるため)
document.addEventListener("mousedown", (e) => { pressedOn = e.target; pressing = true; }, true);
const release = () => setTimeout(() => { // クリックの処理が済んでから
  pressing = false;
  if (deferred) refreshSoon();
}, 0);
document.addEventListener("mouseup", release, true);
document.addEventListener("dragend", release, true);
document.addEventListener("click", (e) => {
  const from = pressedOn;
  pressedOn = null;
  if (editing && !inEdit(e.target) && !inEdit(from)) saveEdit();
}, true);

async function cancelEdit() {
  clearTimeout(editTimer);
  const e = editing;
  editing = null;
  if (!e) return;
  // 場所を足している最中なら終える。受け取り済みの場所が、戻したあとに加わらないよう待つ
  endPickingInto(e.id);
  await pickQueue;
  await update(e.id, { comment: e.orig, targets: e.origTargets });
  refresh();
}

function editor(c, li) {
  li.draggable = false; // テキストを選べるようにする
  const box = document.createElement("div");
  box.className = "edit";
  box.onclick = (e) => e.stopPropagation();
  const ta = document.createElement("textarea");
  ta.rows = 3;
  ta.value = editing.draft;
  ta.oninput = () => {
    editing.draft = ta.value;
    clearTimeout(editTimer);
    editTimer = setTimeout(writeEdit, 400);
  };
  ta.onblur = () => {
    writeEdit();
    if (deferred) refreshSoon();
  };
  ta.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEdit();
    if (e.key === "Escape" && !isPicking()) cancelEdit(); // 選択中の Esc は選択を終えるだけ
  };
  const row = document.createElement("div");
  row.className = "row";
  row.onmousedown = (e) => e.preventDefault(); // ボタンを押しても入力欄からフォーカスを外さない
  const ok = document.createElement("button");
  ok.className = "primary";
  ok.textContent = "保存";
  ok.onclick = saveEdit;
  const cancel = document.createElement("button");
  cancel.textContent = "キャンセル";
  cancel.onclick = cancelEdit;
  row.append(ok, cancel);
  const add = document.createElement("button");
  add.className = "add-target plain";
  add.innerHTML = UI.svg("add", 14) + "場所を追加";
  add.title = $("#addTarget").title;
  add.onmousedown = (e) => e.preventDefault();
  add.onclick = () => (isPicking() ? undefined : startPick(c.id));
  box.append(add, ta, row);
  if (editing.fresh) { // 開いたときだけフォーカスする(描き直しのたびに奪わない)
    const e = editing;
    setTimeout(() => {
      if (!ta.isConnected) return; // 続けて描き直されたら、新しい入力欄のほうでフォーカスする
      e.fresh = false;
      ta.focus();
    }, 0);
  }
  return box;
}

const { iconButton } = UI; // ui.js

// ---- チェックで選んでまとめて削除 ----
const selected = new Set(); // チェックしたコメントの id(一覧を描き直しても保つ)
let shownIds = [];          // いま一覧に出ているコメントの id

const deleteSelected = iconButton("trash", "選択したコメントを削除", async () => {
  const ids = [...selected];
  if (!ids.length) return;
  if (!confirm(`選択したコメント ${ids.length} 件を削除しますか?\n元に戻せないので、必要なら先に「JSON」で書き出してください。`)) return;
  await removeComments(ids);
});
deleteSelected.id = "deleteSelected";
deleteSelected.classList.add("bulk");
$("#filter .right").append(deleteSelected);

function renderSelection() {
  const n = selected.size, total = shownIds.length;
  const all = $("#selectAll");
  all.checked = total > 0 && n === total;
  all.indeterminate = n > 0 && n < total;
  all.disabled = !total;
  deleteSelected.disabled = !n;
  $("#count").textContent = n ? `${n} / ${total} 件を選択中` : `${total} 件`;
}

$("#selectAll").onchange = () => {
  selected.clear();
  if ($("#selectAll").checked) shownIds.forEach((id) => selected.add(id));
  document.querySelectorAll("#list li.item").forEach((li) => {
    const on = selected.has(li.dataset.id);
    li.classList.toggle("selected", on);
    li.querySelector(".check").checked = on;
  });
  renderSelection();
};

async function removeComments(ids) {
  const gone = new Set(ids);
  ids.forEach(endPickingInto); // 場所を足している最中のコメントなら、選択も終える
  if (editing && gone.has(editing.id)) {
    clearTimeout(editTimer);
    editing = null;
  }
  ids.forEach((id) => selected.delete(id));
  await setAll((await getAll()).filter((c) => !gone.has(c.id)));
}

// 入力中に一覧を描き直すと入力欄が作り直されるので、入力欄から離れるまで待つ(押している間も同じ)
let deferred = false;
function refreshSoon() {
  if (pressing || document.activeElement?.closest?.("#list .edit")) {
    deferred = true;
    return;
  }
  refresh();
}

async function refresh() {
  deferred = false;
  await currentTab();
  await syncDraft();
  const list = await pageComments();
  shownIds = list.map((c) => c.id);
  // 消えたコメント・別のページのコメントは選択から外す(見えないものを一括削除しないため)
  for (const id of selected) if (!shownIds.includes(id)) selected.delete(id);
  const ul = $("#list");
  ul.innerHTML = "";
  list.forEach((c, i) => {
    const li = document.createElement("li");
    li.className = "item" + (selected.has(c.id) ? " selected" : "");
    li.dataset.id = c.id;
    li.draggable = true;
    li.ondragstart = (e) => {
      dragId = c.id;
      e.dataTransfer.setData("text/plain", c.id);
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => li.classList.add("dragging"), 0); // ドラッグ中の半透明画像は元の見た目で出す
    };
    li.ondragend = endDrag;

    // つまみ(ここを持ってドラッグ。CSS で右端に置く)
    const grip = document.createElement("div");
    grip.className = "grip";
    grip.title = "ドラッグで並べ替え";
    grip.textContent = "⋮⋮";
    const content = document.createElement("div");
    content.className = "content";

    const meta = document.createElement("div");
    meta.className = "meta";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "check";
    check.checked = selected.has(c.id);
    check.setAttribute("aria-label", `${i + 1} 番のコメントを選択`);
    check.onclick = (e) => e.stopPropagation();
    check.onchange = () => {
      check.checked ? selected.add(c.id) : selected.delete(c.id);
      li.classList.toggle("selected", check.checked);
      renderSelection();
    };
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = i + 1;
    const when = document.createElement("span");
    when.className = "when";
    when.textContent = new Date(c.createdAt).toLocaleString("ja-JP");

    const quote = document.createElement("div");
    quote.className = "quote";
    const isEditing = editing?.id === c.id;
    // 編集中は場所を外せる。項目のクリックは A へ、A・B のボタンはその場所へ飛ぶ
    renderTargets(quote, c, {
      onRemove: isEditing && ((index) => removeTarget(c.id, index)),
      onFocus: (index) => send({ type: "focus", id: c.id, index }),
    });
    const body = isEditing ? editor(c, li) : document.createElement("div");
    if (!isEditing) {
      body.className = "body" + (c.comment ? "" : " empty");
      body.textContent = c.comment || "(コメント未入力)";
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const edit = iconButton("edit", "編集", async () => {
      const value = c.comment || "";
      editing = { id: c.id, draft: value, saved: value, orig: value, origTargets: c.targets, fresh: true };
      refresh();
    });
    const del = iconButton("trash", "削除", async () => {
      if (confirm("このコメントを削除しますか?")) await removeComments([c.id]);
    });
    actions.append(edit, del);
    if (isEditing) actions.style.display = "none";
    meta.append(check, num, when, actions);

    content.append(meta, quote, body);
    li.append(grip, content);
    li.onclick = () => send({ type: "focus", id: c.id });
    ul.appendChild(li);
  });
  renderSelection();
}

// ---- 要素選択 → コメント入力 ----
// 次に選んだ場所を足す先のコメント id(null なら新しいコメントを作る)。
// 「＋ 場所を追加」と、Shift で続けて選んでいる間に使う
let addTo = null;
const isPicking = () => $("#pick").classList.contains("picking");

// 選択を終える(集めた場所はそのまま残す)。足す先(addTo)は、受け取り待ちの場所を処理し終えてから外す。
// すぐに外すと、直前の Shift 選択がまだ処理中のとき、その場所が別のコメントになってしまう
function endPicking() {
  resetPickButton();
  pickQueue = pickQueue.then(() => { addTo = null; });
  return send({ type: "stop-pick" });
}

// そのコメントに場所を足している最中なら選択を終える(取り消し・削除・編集のキャンセルのとき)
function endPickingInto(id) {
  if (id && addTo === id && isPicking()) endPicking();
}

$("#pick").onclick = async () => {
  // 選択中にもう一度押したら終える
  if (isPicking()) return endPicking();
  await startPick(null);
};
$("#addTarget").onclick = () => (draft && !isPicking() ? startPick(draft.id) : undefined);

// 選択を始める。to があれば、選んだ場所をそのコメントに足す
async function startPick(to) {
  await pickQueue; // 前の選択の後片付け(addTo を外す)を先に済ませる
  addTo = to;
  await currentTab();
  if (!tab || !/^https?:/.test(tab.url || "")) {
    addTo = null;
    notice("このページでは使えません(http/https のページを開いてください)");
    return;
  }
  notice("");
  $("#pick").classList.add("picking");
  $("#pick").textContent = "要素や文字を選択してください";
  const ok = await send({ type: "start-pick" });
  if (!ok) {
    resetPickButton();
    addTo = null;
    notice("ページを再読み込みしてからもう一度お試しください");
  }
}

let shortcut = "";
function resetPickButton() {
  $("#pick").classList.remove("picking");
  $("#pick").textContent = "要素・文字を選択" + (shortcut ? `（${shortcut}）` : "");
}

// 割り当て中のショートカットをボタンに表示(chrome://extensions/shortcuts で変更できる)
// 下パネルの iframe では chrome.commands が使えないので、バックグラウンドに問い合わせる
chrome.runtime.sendMessage({ type: "get-shortcut" }).then((s) => {
  // Mac では "⌥C" のように返るので、同時押しとわかるよう "⌥+C" にする(Windows は元から "Alt+C")
  shortcut = (s || "").replace(/([⌘⌥⇧⌃])(?=.)/g, "$1+");
  if (!$("#pick").classList.contains("picking")) resetPickButton();
}).catch(() => {});

// 選択中は、パネル側で押した ↑↓(外側・内側の要素)・Enter(決定、Shift で足して続ける)・Esc(終了)も
// ページで押したのと同じにする。Esc は選択を終えるだけで、入力欄や編集のキャンセルにはならない
addEventListener("keydown", (e) => {
  if (!isPicking()) return;
  if (e.key === "ArrowUp" || e.key === "ArrowDown" || (e.key === "Enter" && !e.isComposing && !/^(TEXTAREA|INPUT)$/.test(e.target.tagName))) {
    e.preventDefault();
    send({ type: "pick-key", key: e.key, shift: e.shiftKey });
  } else if (e.key === "Escape") {
    e.preventDefault();
    endPicking();
  }
});

// ショートカットが押されたら、ボタンを押したのと同じ動きをする(選択中なら中止)
// 下パネルは自分のタブ宛てだけ、サイドパネルは自分のウィンドウで下パネルでないタブ宛てだけ受け取る
async function takePickRequest() {
  const { pickRequest: r, dockTabs = [] } = await chrome.storage.session.get(["pickRequest", "dockTabs"]);
  if (!r || Date.now() - r.at > 5000) return;
  if (DOCK) {
    if (r.tabId !== (await chrome.tabs.getCurrent())?.id) return;
  } else {
    if (r.windowId !== (await myWindow).id || dockTabs.includes(r.tabId)) return;
  }
  await chrome.storage.session.remove("pickRequest");
  $("#pick").click();
}
chrome.storage.session.onChanged.addListener((ch) => { if (ch.pickRequest?.newValue) takePickRequest(); });

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === "get-report" && report && msg.id === report.id) reply(report);
  // ページからの通知は、いま扱っているタブのものだけ受け取る(別のパネルと取り合わない)
  if (sender.tab && tab && sender.tab.id !== tab.id) return;
  if (msg.type === "picked" && sender.tab && isPicking()) {
    const url = sender.tab.url || tab?.url || "";
    // Shift なしなら、ここで(同期で)選択を終える。ほかのフレームから続けて届いた分は受け取らない
    if (!msg.add) resetPickButton();
    const data = { ...msg.data, pageKey: keyOf(url), url, title: sender.tab.title || "" };
    const frameId = sender.frameId ?? 0;
    pickQueue = pickQueue.then(() => onPicked(data, msg.clip, !!msg.add, frameId)).catch(() => {});
  }
  if (msg.type === "pick-error" && sender.tab) {
    endPicking();
    notice(msg.error || "フレーム内の要素を選択できませんでした");
  }
  if (msg.type === "pick-cancelled" && sender.tab) {
    pickQueue = pickQueue.then(async () => {
      const id = addTo;
      await endPicking();
      focusInput(id);
    });
  }
});

// ---- 書きかけのコメント ----
// 対象を選んでから「保存」を押すまでは、一覧(comments)とは別の drafts にページごとに1件だけ持つ。
// パネルを閉じたり別のページへ移ったりしても、同じページでパネルを開けば続きを書ける
const DRAFTS = "drafts"; // { [pageKey]: コメント }
let draft = null;        // 入力欄で書いているコメント
let formTimer = 0;
const closedDrafts = new Set(); // 保存・取り消しが済んだ id(読み込みの行き違いで入力欄が戻らないように)

async function getDrafts() {
  const saved = (await chrome.storage.local.get(DRAFTS))[DRAFTS] || {};
  return Object.fromEntries(Object.entries(saved).map(([key, d]) => [key, normalize(d)]));
}

async function writeDraft() {
  clearTimeout(formTimer);
  const d = draft;
  if (!d) return;
  d.comment = $("#text").value;
  const drafts = await getDrafts();
  if (closedDrafts.has(d.id)) return; // 読み込んでいる間に保存・取り消しされた
  await chrome.storage.local.set({ [DRAFTS]: { ...drafts, [d.pageKey]: d } });
}

const renderDraft = () => renderTargets($("#targets"), draft, { onRemove: (i) => removeTarget(draft.id, i) });

function showDraft(d) {
  draft = d;
  renderDraft();
  $("#text").value = d.comment;
  $("#form").hidden = false;
}

function hideDraft() {
  clearTimeout(formTimer);
  draft = null;
  $("#form").hidden = true;
}

// 書きかけを終える。keep なら一覧に加え、そうでなければ捨てる
async function closeDraft(keep) {
  const d = draft;
  if (!d) return;
  const comment = $("#text").value.trim();
  closedDrafts.add(d.id);
  hideDraft();
  const drafts = await getDrafts();
  if (drafts[d.pageKey]?.id === d.id) delete drafts[d.pageKey];
  const patch = { [DRAFTS]: drafts };
  if (keep) {
    const all = await getAll();
    // 作成日時は保存した時刻にする(書いている間に増えたコメントより後ろに並ぶ)
    if (!all.some((c) => c.id === d.id)) patch[KEY] = [...all, { ...d, comment, createdAt: Date.now() }];
  }
  await chrome.storage.local.set(patch);
}

// 入力欄を、いま開いているページの書きかけに合わせる
async function syncDraft() {
  const d = draft;
  if (d && d.pageKey !== pageKey) { // 別のページに移った(書きかけは元のページに残す)
    await writeDraft();
    if (draft === d) hideDraft();
  }
  const saved = (await getDrafts())[pageKey];
  if (d && d === draft && saved?.id !== d.id) hideDraft(); // 別のパネルで保存・取り消しされた
  if (!draft && saved && saved.pageKey === pageKey && !closedDrafts.has(saved.id)) showDraft(saved);
}

// 要素の見えている範囲をタブの画面から切り出す。
// captureVisibleTab は1秒に2回までなので、Shift で続けて選んだときは前の撮影から間をあける
// (ちょうど 500ms だと上限にかかることがあるので余裕を持たせる)。
// 待っている間にスクロールされてもずれないよう、撮る直前に relocate で範囲を聞き直す。
// relocate が null を返したら(要素が見えなくなった)撮らない
let lastClipAt = 0;
async function captureClip(clip, relocate = null) {
  await sleep(Math.max(0, lastClipAt + 600 - Date.now()));
  if (relocate) {
    const now = await relocate();
    if (now === null) return "";
    if (now) clip = now;
  }
  lastClipAt = Date.now();
  const bmp = await captureBitmap();
  const s = bmp.width / clip.vw;
  const [sx, sy, sw, sh] = [clip.x * s, clip.y * s, clip.w * s, clip.h * s];
  // 保存容量を抑えるため、Retina でも等倍(CSSピクセル)にし、さらに 600×900 に収まるよう縮小して WebP で保存する
  const k = Math.min(1 / s, 600 / sw, 900 / sh);
  const cv = new OffscreenCanvas(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)));
  const ctx = cv.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return toDataURL(await cv.convertToBlob({ type: "image/webp", quality: 0.7 }));
}

// 選んだ場所を受け取る(届いた順に 1 件ずつ)。add は Shift で選んだか(選択を続ける)
let pickQueue = Promise.resolve();
// 選んだフレームに、場所 t がいま見えている範囲を聞く。null = 見えていない、undefined = 答えがない(古いスクリプトなど)
async function askClip(frameId, t) {
  const r = await chrome.tabs.sendMessage(tab.id, { type: "clip-of", target: t }, { frameId }).catch(() => undefined);
  return r && "clip" in r ? r.clip : undefined;
}

async function onPicked(data, clip, add, frameId = 0) {
  const to = addTo;
  if (!add) await endPicking();
  // 書きかけのまま次の対象を選んだときは、書いた内容があれば保存し、空なら捨てる
  if (!to) await closeDraft(!!$("#text").value.trim());
  if (clip) {
    await send({ type: "hide-overlays" });
    try {
      await sleep(80);
      const t = toTarget(data);
      data.image = await captureClip(clip, () => askClip(frameId, t)).catch(() => "");
    } finally {
      send({ type: "clip-done" });
    }
  }
  const target = toTarget(data);
  let id = to;
  if (to) {
    await addTarget(to, target, data.pageKey);
  } else {
    const { pageKey, url, title } = data;
    const d = { id: crypto.randomUUID(), pageKey, url, title, targets: [target], comment: "", createdAt: Date.now() };
    await chrome.storage.local.set({ [DRAFTS]: { ...(await getDrafts()), [d.pageKey]: d } });
    showDraft(d);
    id = d.id;
  }
  if (add) addTo = id; // 続けて届いた分も同じコメントに足す(選択を終えたあと、endPicking が外す)
  if (add && isPicking()) {
    // 続けて選ぶ。入力欄にはまだフォーカスを移さない(ページ上で続けて選べるように)
    const n = (await findComment(id))?.targets.length;
    if (n) $("#pick").textContent = `選択中：${n} か所（Shift で追加、Esc で終了）`;
  } else {
    focusInput(id);
  }
}

// 選択を終えたら、場所を足したコメントの入力欄へフォーカスを戻す(一覧の編集なら編集欄、新しいコメントなら入力欄)
function focusInput(id) {
  if (editing && (!id || editing.id === id)) {
    editing.fresh = true; // 描き直したときにフォーカスする
    refresh();
  } else if (draft) {
    $("#text").focus();
  }
}

$("#text").oninput = () => {
  clearTimeout(formTimer);
  formTimer = setTimeout(writeDraft, 400);
};
$("#text").onblur = () => writeDraft();
$("#text").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("#save").click();
};

$("#save").onclick = async () => {
  endPickingInto(draft?.id);
  await pickQueue; // 受け取り途中の場所も入れてから保存する
  await closeDraft(true);
};

// キャンセル = 選んだ対象ごと取り消す
$("#cancel").onclick = async () => {
  if ($("#text").value.trim() && !confirm("入力中のコメントを取り消しますか?")) return;
  endPickingInto(draft?.id);
  await closeDraft(false);
};

// パネルを閉じる・隠れるときは入力途中の内容を書き込む
addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return;
  writeDraft();
  writeEdit();
});

// ---- エクスポート ----
// 「forAI」: 表示中のページのコメントを、AI にそのまま貼り付けて頼める短い文章にする。
// 1件につき「番号. 「対象」 → コメント」と、コードを探すための場所(CSSセレクタ)だけを載せる
function aiText(list, { title, url }) {
  const clip = (s, n) => {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const out = [`${title ? `「${title}」` : "次のページ"}を、下のコメントのとおりに修正してください。`, url];
  const nameOf = (t) => {
    const isText = t.kind === "text";
    const target = clip(isText ? t.quote : t.text, isText ? 200 : 60);
    return target ? `「${target}」` : t.tag === "img" ? "画像" : `<${t.tag || "要素"}>`;
  };
  list.forEach((c, i) => {
    // 場所が 2 つ以上なら A・B… を付ける(コメントの中で「A を B に合わせる」のように書けるように)
    const mark = (j) => (c.targets.length > 1 ? label(j) : "");
    const comment = (c.comment || "").trim().split("\n").join("\n   ") || "(コメント未入力)";
    out.push("", `${i + 1}. ${c.targets.map((t, j) => mark(j) + nameOf(t)).join("、")} → ${comment}`);
    c.targets.forEach((t, j) => {
      const place = [...(t.framePath || []).map((f) => `iframe ${f}`), t.selector].filter(Boolean).join(" の中の ");
      if (place) out.push(`   場所${mark(j)}: ${place}`);
    });
  });
  return out.join("\n") + "\n";
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // 下パネル(ページ内の iframe)などで Clipboard API が使えないときの予備
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

$("#copyAi").onclick = async () => {
  await writeEdit();
  await currentTab();
  const list = await pageComments();
  if (!list.length) return notice("このページにはコメントがありません");
  const text = aiText(list, {
    title: (tab && tab.title) || list[0].title || "",
    url: tab ? tab.url : pageKey,
  });
  if (!(await copyText(text))) return notice("コピーできませんでした。もう一度お試しください");
  const msg = `${list.length} 件をコピーしました。AI に貼り付けて使えます`;
  notice(msg);
};

$("#json").onclick = async () => {
  await currentTab();
  const list = await pageComments();
  IO.download(IO.fileName(pageKey), IO.pageJson({
    title: (tab && tab.title) || (list[0] && list[0].title) || "",
    url: tab ? tab.url : pageKey,
    list,
  }));
};

// サイドパネル用と下パネル用で、上のボタンの並び順が違うので2つある
const onImported = async (result) => {
  await currentTab();
  notice(IO.summary(result, pageKey));
};
document.querySelectorAll(".import-json").forEach((x) => (x.onclick = () => IO.pickAndImport(onImported)));
IO.acceptDrop(onImported); // JSON ファイルをパネルに落としても読み込める

// ---- PDF出力(ページ全体を撮って番号の印を描き、右に修正箇所を並べたレポートを印刷) ----
let report = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toDataURL = (blob) =>
  new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result);
    fr.readAsDataURL(blob);
  });

const MAX_W = 1400;   // 出力画像の最大幅(px)
const MAX_H = 16000;  // 大きすぎると表示・印刷が重くなるので抑える

async function captureBitmap() {
  const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  return createImageBitmap(await (await fetch(url)).blob());
}

// スクロールしながら撮って1枚に貼り合わせる
async function captureFullPage(info, progress) {
  const { docH, vw, vh } = info;
  const steps = Math.max(1, Math.ceil(docH / vh));
  let cv = null, ctx = null, k = 1;
  for (let i = 0; i < steps; i++) {
    progress(i + 1, steps);
    const pos = await ask({ type: "shot-scroll", y: i * vh, index: i });
    if (!pos) throw new Error("scroll failed");
    if (i) await sleep(550); // captureVisibleTab は1秒に2回まで
    const bmp = await captureBitmap();
    if (!cv) {
      k = Math.min(bmp.width / vw, MAX_W / vw, MAX_H / docH);
      cv = new OffscreenCanvas(Math.round(vw * k), Math.round(docH * k));
      ctx = cv.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, cv.width, cv.height);
    }
    ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, Math.round(pos.y * k), Math.round(vw * k), Math.round(vh * k));
    if (pos.y + vh >= docH) break;
  }
  return { cv, ctx, k };
}

// 対象に印(文字=黄色マーカー / 要素=赤枠)と番号のピンを描く
// targets は場所ごとの位置 { id, index, text, rects }。numbers は id → 番号、counts は id → 場所の数
function drawMarks(ctx, k, targets, numbers, counts) {
  targets.forEach((t) => {
    const no = numbers.get(t.id);
    if (!no || !t.rects?.length) return;
    t.rects.forEach((r) => {
      const [x, y, w, h] = [r.x * k, r.y * k, r.w * k, r.h * k];
      if (t.text) {
        ctx.fillStyle = "rgba(250,204,21,.35)";
        ctx.fillRect(x, y, w, h);
        ctx.fillStyle = "#eab308";
        ctx.fillRect(x, y + h - 2, w, 2);
      } else {
        ctx.strokeStyle = "#dc2626";
        ctx.lineWidth = 3;
        ctx.strokeRect(x, y, w, h);
      }
    });
    // 番号のピン。2 文字以上(「3B」など)は横長の角丸にする
    const text = pinLabel(no, t.index || 0, counts?.get(t.id) || 1);
    const r0 = t.rects[0];
    const rad = 13;
    ctx.font = "bold 13px system-ui, sans-serif";
    const half = Math.max(0, (ctx.measureText?.(text)?.width || 0) / 2 + 6 - rad);
    const cx = Math.max(rad + half, r0.x * k), cy = Math.max(rad, r0.y * k);
    ctx.beginPath();
    if (half) {
      ctx.arc(cx - half, cy, rad, Math.PI / 2, Math.PI * 1.5);
      ctx.arc(cx + half, cy, rad, Math.PI * 1.5, Math.PI / 2);
      ctx.closePath();
    } else {
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    }
    ctx.fillStyle = "#dc2626";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, cx, cy + 1);
  });
}

// レポートの修正箇所。コメント 1 件につき 1 項目で、場所を名前付きで並べる(1 か所なら名前なし)。
// y は見つかった場所のいちばん上、found はどれか 1 つでも撮影時に見えていたか
function reportItems(targets, positions) {
  return targets.map(({ c, no }) => {
    const places = c.targets.map((t, i) => {
      const rects = positions.filter((p) => p.id === c.id && (p.index || 0) === i).flatMap((p) => p.rects || []);
      return { t, i, rects };
    });
    const seen = places.flatMap((p) => p.rects);
    return {
      y: seen.length ? Math.min(...seen.map((r) => r.y)) : null,
      no,
      found: seen.length > 0,
      targets: places.map(({ t, i, rects }) => ({
        label: c.targets.length > 1 ? label(i) : "",
        kind: t.kind || "element",
        target: t.kind === "text" ? (t.quote || "").replace(/\s+/g, " ") : t.text,
        tag: t.tag,
        targetImage: t.image || "",
        found: rects.length > 0,
      })),
      comment: c.comment,
      createdAt: c.createdAt,
    };
  });
}

$("#pdf").onclick = async () => {
  await currentTab();
  const all = await pageComments();
  const targets = all.map((c, i) => ({ c, no: i + 1 }));
  if (!targets.length) return notice("出力するコメントがありません");
  if (!(await send({ type: "ping" }))) return notice("ページを再読み込みしてからもう一度お試しください");
  notice("撮影中はタブを切り替えないでください", { keep: true });
  const btn = $("#pdf");
  btn.disabled = true;
  let image = null;
  let positions = []; // 場所ごとの位置(ページ座標)。レポートで修正箇所を対象の横に並べるのに使う
  let vw = 0;
  try {
    const info = await ask({ type: "shot-begin" });
    if (!info) throw new Error("begin failed");
    const { cv, ctx, k } = await captureFullPage(info, (i, n) => (btn.textContent = `撮影中 ${i}/${n}`));
    const numbers = new Map(targets.map(({ c, no }) => [c.id, no]));
    const counts = new Map(targets.map(({ c }) => [c.id, c.targets.length]));
    positions = (info.targets || []).filter((t) => t?.id);
    drawMarks(ctx, k, positions, numbers, counts);
    vw = info.vw;
    image = await toDataURL(await cv.convertToBlob({ type: "image/jpeg", quality: 0.85 }));
  } catch {
    notice("撮影できませんでした。ページを再読み込みしてもう一度お試しください");
  } finally {
    await send({ type: "shot-end" });
    btn.disabled = false;
    btn.textContent = "PDF";
  }
  if (!image) return;
  notice("");
  report = {
    id: crypto.randomUUID(),
    title: tab.title || "",
    url: tab.url || pageKey,
    createdAt: Date.now(),
    image,
    vw,
    items: reportItems(targets, positions),
  };
  chrome.tabs.create({ url: `report.html?id=${report.id}` });
};

// ---- ページ側にパネルが開いていることを伝える(接続が切れる=パネルを閉じた) ----
const myWindow = chrome.windows.getCurrent();
chrome.runtime.onConnect.addListener(async (p) => {
  // ページが戻る・進むのキャッシュに入ると Chrome が接続を切る。エラーとして出さないよう受け止める。
  // 使わない接続(各フレームの "review-frame")や、下の await 中に切れた接続も対象なので最初に登録する
  p.onDisconnect.addListener(() => void chrome.runtime.lastError);
  if (p.name !== "pins") return;
  const ok = DOCK
    ? p.sender?.tab?.id === (await chrome.tabs.getCurrent())?.id
    : p.sender?.tab?.windowId === (await myWindow).id; // 別ウィンドウのタブは対象外
  if (!ok) return p.disconnect();
  p.postMessage({ type: "panel-ok" });
});
if (!DOCK) {
  myWindow.then(async (win) => {
    for (const t of await chrome.tabs.query({ windowId: win.id })) {
      chrome.tabs.sendMessage(t.id, { type: "panel-opened" }).catch(() => {});
    }
  });
}

// ---- 下パネルの「出力」: 出力のボタンをメニューとして出す(外側のクリック・Esc で閉じる) ----
if (DOCK) {
  const menu = $("#export"), opener = $("#openExport");
  menu.setAttribute("popover", "auto");
  opener.setAttribute("popovertarget", "export");
  menu.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    const r = opener.getBoundingClientRect();
    menu.style.top = r.bottom + 4 + "px";
    menu.style.left = Math.max(8, Math.min(r.left, innerWidth - 138)) + "px";
    menu.style.maxHeight = innerHeight - r.bottom - 10 + "px";
  });
  menu.addEventListener("click", (e) => { if (e.target.closest("button")) menu.hidePopover(); });
}

// ---- 下パネルの左右の境目(コメント入力側の幅)をドラッグで変える ----
if (DOCK) {
  const setLeft = (w) => {
    w = Math.round(Math.max(260, Math.min(w, innerWidth - 300)));
    document.body.style.setProperty("--left", w + "px");
    return w;
  };
  chrome.storage.local.get("dockLeft", (r) => r.dockLeft && setLeft(r.dockLeft));
  $("#splitter").addEventListener("mousedown", (e) => {
    e.preventDefault();
    const sp = $("#splitter");
    sp.classList.add("on");
    let w = 0;
    const move = (ev) => (w = setLeft(ev.clientX));
    const up = () => {
      sp.classList.remove("on");
      removeEventListener("mousemove", move);
      removeEventListener("mouseup", up);
      if (w) chrome.storage.local.set({ dockLeft: w });
    };
    addEventListener("mousemove", move);
    addEventListener("mouseup", up);
  });
}

// ---- 表示場所の切り替え(サイドパネル ⇄ ページ下部の下パネル) ----
async function setDocked(tabId, on) {
  const { dockTabs = [] } = await chrome.storage.session.get("dockTabs");
  const next = dockTabs.filter((t) => t !== tabId);
  if (on) next.push(tabId);
  await chrome.storage.session.set({ dockTabs: next });
}

$("#toBottom").onclick = async () => {
  await currentTab();
  if (!tab || !(await send({ type: "ping" }))) return notice("このページでは下に表示できません(ページを再読み込みしてください)");
  await setDocked(tab.id, true);
  await send({ type: "dock-open" });
  window.close(); // サイドパネルを閉じる
};

$("#toSide").onclick = async () => {
  if (dockTab) chrome.sidePanel.open({ windowId: dockTab.windowId }).catch(() => {}); // await より前に呼ぶ必要がある
  await currentTab();
  await setDocked(tab.id, false);
  send({ type: "dock-close" }); // この iframe ごと消える
};

// 管理画面(コメントしたページの一覧)を開く。元のタブへ戻れるよう、いま見ているタブを渡す
// すでに管理画面のタブがあれば、それを使い回す
$("#manage").onclick = async () => {
  await currentTab();
  const base = chrome.runtime.getURL("manage.html");
  const url = base + (tab ? `?from=${tab.id}` : "");
  const old = (await chrome.tabs.query({})).find((t) => (t.url || "").startsWith(base));
  if (old) {
    await chrome.tabs.update(old.id, { url, active: true });
    chrome.windows.update(old.windowId, { focused: true });
  } else {
    chrome.tabs.create({ url, ...(tab ? { windowId: tab.windowId, index: tab.index + 1 } : {}) });
  }
};

$("#closeDock").onclick = async () => {
  await currentTab();
  await setDocked(tab.id, false);
  send({ type: "dock-close" });
};

// ---- 追従 ----
chrome.storage.onChanged.addListener((ch) => { if (ch[KEY]) refreshSoon(); });
// 別ウィンドウのタブ切り替え・別のタブの更新では描き直さない(書きかけの入力欄を閉じないため)
if (!DOCK) chrome.tabs.onActivated.addListener(async (info) => {
  if (info.windowId === (await chrome.windows.getCurrent()).id) refreshSoon();
});
chrome.tabs.onUpdated.addListener((id, info) => {
  if (tab && id !== tab.id) return;
  if (info.status === "complete" || info.url) refreshSoon();
});

refresh();
takePickRequest(); // ショートカットでパネルを開いた場合
