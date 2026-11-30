const KEY = "comments";
const $ = (s) => document.querySelector(s);
const { toTarget, normalizeAll, sameTarget, label, targetSummary, byOrder, pinLabel, jsonItem } = ReviewModel;

let tab = null;
let pageKey = "";

const keyOf = (u) => {
  try { const x = new URL(u); return x.origin + x.pathname; } catch { return u || ""; }
};

// 下パネル(ページ内の iframe)として開かれているか。下パネルでは、置かれているタブだけを扱う
const DOCK = new URLSearchParams(location.search).has("dock");
if (DOCK) document.body.classList.add("dock");
let dockTab = null; // 「横に戻す」でクリック直後に同期でサイドパネルを開くため、先に取っておく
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

function notice(msg) {
  const n = $("#notice");
  n.hidden = !msg;
  n.textContent = msg || "";
}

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

// コメントの場所を並べる。2 か所以上なら先頭に名前(A, B…)のチップを付ける。
// removable なら × で外せる(最後の 1 か所は外せない)。onFocus があればチップでその場所へ飛ぶ
function renderTargets(box, c, { removable = false, onFocus = null } = {}) {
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
      row.appendChild(chip);
    }
    const q = document.createElement("div");
    q.className = "quote";
    renderTarget(q, t);
    row.appendChild(q);
    if (removable && many) {
      const x = document.createElement("button");
      x.className = "remove";
      x.title = "この場所を外す";
      x.textContent = "×";
      x.onclick = async (e) => { e.stopPropagation(); await removeTarget(c.id, i); };
      row.appendChild(x);
    }
    box.appendChild(row);
  });
}

// id のコメントに場所を足す。同じ場所・別のページの場所は足さない
async function addTarget(id, target, key) {
  const all = await getAll();
  const c = all.find((x) => x.id === id);
  if (!c) { notice("コメントが見つからないため、場所を追加できませんでした"); return false; }
  if (c.resolved) { notice("解決済みのコメントには場所を追加できません"); return false; }
  if (key && c.pageKey !== key) { notice("別のページの場所は追加できません"); return false; }
  if (c.targets.some((t) => sameTarget(t, target))) { notice("その場所はすでに入っています"); return false; }
  c.targets.push(target);
  c.updatedAt = Date.now();
  await setAll(all);
  await afterTargetsChanged(id);
  return true;
}

// id のコメントから index の場所を外す(後ろの名前は繰り上がる)。1 か所しかなければ何もしない
async function removeTarget(id, index) {
  const all = await getAll();
  const c = all.find((x) => x.id === id);
  if (!c || c.targets.length < 2 || c.resolved) return;
  c.targets.splice(index, 1);
  c.updatedAt = Date.now();
  await setAll(all);
  await afterTargetsChanged(id);
}

// 場所が変わったら、入力欄と一覧を描き直す
async function afterTargetsChanged(id) {
  if (id === formId) await renderForm();
  if (editing?.id === id) await refresh(); // 描き終えてからフォーカスを戻す(描き直しで入力欄が作り直されるため)
}

// 入力欄に、書いているコメントの場所を出す
async function renderForm() {
  const c = (await getAll()).find((x) => x.id === formId);
  if (c) renderTargets($("#targets"), c, { removable: true });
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

// ---- ドラッグで並べ替え(一覧全体で落とす位置を判定するので、一番上・一番下にも入れられる) ----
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

$("#list").addEventListener("dragover", (e) => {
  if (!dragId) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = "move";
  placeDropLine(e);
});
$("#list").addEventListener("drop", (e) => {
  if (!dragId) return;
  e.preventDefault();
  const id = dragId, before = dropBefore;
  endDrag();
  move(id, before);
});
$("#list").addEventListener("dragleave", (e) => {
  if (!$("#list").contains(e.relatedTarget)) dropLine.remove();
});

// 編集中の状態(一覧が描き直されても編集を続けられるよう保持する)
// field: "comment"=コメント本文(未解決のみ) / "resolution"=解決コメント(解決済みのみ)
// 入力は自動で保存する(「保存」を押し忘れても残る)。「キャンセル」/Esc は編集前に戻す
// 本文の編集では場所も変えられる。origTargets は編集前の場所(キャンセルで戻す)
let editing = null; // { id, field, draft, orig, origTargets?, fresh }
let editTimer = 0;

async function writeEdit() {
  clearTimeout(editTimer);
  if (!editing) return;
  await update(editing.id, { [editing.field]: editing.draft.trim(), updatedAt: Date.now() });
}

async function saveEdit() {
  await writeEdit();
  editing = null;
  refresh();
}

async function cancelEdit() {
  clearTimeout(editTimer);
  const e = editing;
  editing = null;
  endPickingInto(e?.id); // キャンセルしたあとに選んだ場所が残らないようにする
  if (e) await update(e.id, { [e.field]: e.orig, ...(e.origTargets ? { targets: e.origTargets } : {}) });
  refresh();
}

function editor(c, li) {
  li.draggable = false; // テキストを選べるようにする
  const box = document.createElement("div");
  box.className = "edit";
  box.onclick = (e) => e.stopPropagation();
  const ta = document.createElement("textarea");
  ta.rows = 3;
  if (editing.field === "resolution") {
    box.classList.add("resolution-edit");
    ta.placeholder = "解決コメント(どう直したか など)";
  }
  ta.value = editing.draft;
  ta.oninput = () => {
    editing.draft = ta.value;
    clearTimeout(editTimer);
    editTimer = setTimeout(writeEdit, 400);
  };
  ta.onblur = () => {
    writeEdit();
    if (deferred) refresh();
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
  if (editing.origTargets) {
    const add = document.createElement("button");
    add.className = "add-target";
    add.textContent = "＋ 場所を追加";
    add.title = "このコメントに場所を足す(選択中に Shift を押しながら選んでも足せます)";
    add.onclick = () => (isPicking() ? undefined : startPick(c.id));
    row.append(add);
  }
  box.append(ta, row);
  if (editing.fresh) { // 開いたときだけフォーカスする(描き直しのたびに奪わない)
    editing.fresh = false;
    setTimeout(() => ta.focus(), 0);
  }
  return box;
}

// 入力中に一覧を描き直すと入力欄が作り直されるので、入力欄から離れるまで待つ
let deferred = false;
function refreshSoon() {
  if (document.activeElement?.closest?.("#list .edit")) {
    deferred = true;
    return;
  }
  refresh();
}

async function refresh() {
  deferred = false;
  const fid = formId; // 読み込み中に新しいコメントへ切り替わった場合は判定しない
  await currentTab();
  const list = await pageComments();
  // 入力欄のコメントが消えた・別のページに移ったときは入力欄を閉じる(内容は保存済み)
  if (fid && fid === formId && !list.some((c) => c.id === fid)) closeForm();
  const showDone = $("#showDone").checked;
  const ul = $("#list");
  ul.innerHTML = "";
  list.forEach((c, i) => {
    if (c.resolved && !showDone) return;
    const li = document.createElement("li");
    li.className = "item" + (c.resolved ? " done" : "") + (c.id === formId ? " writing" : "");
    li.dataset.id = c.id;
    li.draggable = true;
    li.ondragstart = (e) => {
      dragId = c.id;
      e.dataTransfer.setData("text/plain", c.id);
      e.dataTransfer.effectAllowed = "move";
      setTimeout(() => li.classList.add("dragging"), 0); // ドラッグ中の半透明画像は元の見た目で出す
    };
    li.ondragend = endDrag;

    // 左端のつまみ(ここを持ってドラッグ)
    const grip = document.createElement("div");
    grip.className = "grip";
    grip.title = "ドラッグで並べ替え";
    grip.textContent = "⋮⋮";
    const content = document.createElement("div");
    content.className = "content";

    const meta = document.createElement("div");
    meta.className = "meta";
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = i + 1;
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = `${c.author || "匿名"} ・ ${new Date(c.createdAt).toLocaleString("ja-JP")}`;
    meta.append(num, who);

    const quote = document.createElement("div");

    // 未解決は本文、解決済みは解決コメントだけを編集できる
    if (editing?.id === c.id && (editing.field === "resolution") !== !!c.resolved) editing = null;
    const isEditing = editing && editing.id === c.id;
    // 本文の編集中は場所を外せる(項目のクリックは A へ、チップはその場所へ飛ぶ)
    renderTargets(quote, c, {
      removable: !!(isEditing && editing.origTargets),
      onFocus: (index) => send({ type: "focus", id: c.id, index }),
    });
    const body = isEditing && editing.field === "comment" ? editor(c, li) : document.createElement("div");
    if (!(isEditing && editing.field === "comment")) {
      body.className = "body" + (c.comment ? "" : " empty");
      body.textContent = c.comment || "(コメント未入力)";
    }
    let resolution = null;
    if (isEditing && editing.field === "resolution") resolution = editor(c, li);
    else if (c.resolved && c.resolution) {
      resolution = document.createElement("div");
      resolution.className = "resolution";
      resolution.textContent = c.resolution;
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const done = document.createElement("button");
    done.textContent = c.resolved ? "再開" : "解決";
    done.onclick = async (e) => {
      e.stopPropagation();
      const all = await getAll();
      const t = all.find((x) => x.id === c.id);
      if (t) t.resolved = !t.resolved;
      await setAll(all);
    };
    const edit = document.createElement("button");
    edit.textContent = c.resolved ? (c.resolution ? "解決コメントを編集" : "解決コメント") : "編集";
    edit.onclick = async (e) => {
      e.stopPropagation();
      if (c.id === formId) await closeForm(); // 上の入力欄と同じコメントは二重に編集しない
      const field = c.resolved ? "resolution" : "comment";
      const value = c[field] || "";
      editing = { id: c.id, field, draft: value, orig: value, fresh: true };
      if (field === "comment") editing.origTargets = JSON.parse(JSON.stringify(c.targets));
      refresh();
    };
    const del = document.createElement("button");
    del.textContent = "削除";
    del.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm("このコメントを削除しますか?")) return;
      endPickingInto(c.id);
      await setAll((await getAll()).filter((x) => x.id !== c.id));
    };
    actions.append(edit, done, del);
    if (isEditing) actions.style.display = "none";

    content.append(meta, quote, body);
    if (resolution) content.append(resolution);
    content.append(actions);
    li.append(grip, content);
    li.onclick = () => send({ type: "focus", id: c.id });
    ul.appendChild(li);
  });
  const open = list.filter((c) => !c.resolved).length;
  $("#count").textContent = `未解決 ${open} / ${list.length}`;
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
$("#addTarget").onclick = () => (formId && !isPicking() ? startPick(formId) : undefined);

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
  $("#pick").textContent = "＋ 要素・文字を選んでコメント" + (shortcut ? ` (${shortcut})` : "");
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

// 選んだ時点でコメントを保存し(本文が空でも残す)、入力も自動で保存する。
// 「保存」を押し忘れて次の対象を選んだり、パネルを閉じたりしても消えない
let formId = null; // 入力欄で書いているコメントの id
let formTimer = 0;

function saveForm() {
  clearTimeout(formTimer);
  if (!formId) return Promise.resolve();
  return update(formId, { comment: $("#text").value.trim(), author: $("#author").value.trim(), updatedAt: Date.now() });
}

async function closeForm() {
  await saveForm();
  formId = null;
  $("#form").hidden = true;
  $("#list .writing")?.classList.remove("writing");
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
  if (!to) await closeForm(); // 新しいコメントなら、前に書いていたコメントを確定する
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
    const author = $("#author").value.trim();
    chrome.storage.local.set({ author });
    const { pageKey, url, title } = data;
    const c = { id: crypto.randomUUID(), pageKey, url, title, targets: [target], comment: "", author, createdAt: Date.now(), resolved: false };
    const all = await getAll();
    all.push(c);
    await setAll(all);
    id = formId = c.id;
    notice("");
    await renderForm();
    $("#form").hidden = false;
    $("#text").value = "";
  }
  if (add && isPicking()) {
    // 続けて選ぶ。入力欄にはまだフォーカスを移さない(ページ上で続けて選べるように)
    addTo = id;
    const c = (await getAll()).find((x) => x.id === id);
    if (c) $("#pick").textContent = `選択中：${c.targets.length} か所（Shift で追加、Esc で終了）`;
  } else {
    focusInput(id);
  }
}

// 選択を終えたら、場所を足したコメントの入力欄へフォーカスを戻す(一覧の編集なら編集欄、新しいコメントなら入力欄)
function focusInput(id) {
  if (editing && (!id || editing.id === id)) {
    editing.fresh = true; // 描き直したときにフォーカスする
    refresh();
  } else if (formId && !$("#form").hidden) {
    $("#text").focus();
  }
}

$("#text").oninput = () => {
  clearTimeout(formTimer);
  formTimer = setTimeout(saveForm, 400);
};
$("#text").onblur = () => saveForm();
$("#text").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("#save").click();
};

$("#save").onclick = closeForm;

// キャンセル = 選んだ対象ごと取り消す(自動保存したコメントを消す)
$("#cancel").onclick = async () => {
  const id = formId;
  if ($("#text").value.trim() && !confirm("入力中のコメントを取り消しますか?")) return;
  endPickingInto(id);
  clearTimeout(formTimer);
  formId = null;
  $("#form").hidden = true;
  if (id) await setAll((await getAll()).filter((x) => x.id !== id));
};

// パネルを閉じる・隠れるときは入力途中の内容を書き込む
addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return;
  saveForm();
  writeEdit();
});

// ---- このページのコメントを全削除 ----
$("#clearAll").onclick = async () => {
  await currentTab();
  const list = await pageComments();
  if (!list.length) return notice("削除するコメントがありません");
  if (!confirm(`このページのコメント ${list.length} 件をすべて削除しますか?\n解決済みも含みます。元に戻せないので、必要なら先に「JSON出力」で書き出してください。`)) return;
  clearTimeout(formTimer);
  formId = null;
  $("#form").hidden = true;
  editing = null;
  const ids = new Set(list.map((c) => c.id));
  await setAll((await getAll()).filter((c) => !ids.has(c.id)));
  notice("");
};

// ---- エクスポート ----
// 「AI用コピー」: 表示中のコメントを、AIに貼り付けてそのまま修正を頼める Markdown にする。
// 番号は一覧・ピンと同じ。解決済みは「解決済みも表示」にチェックがあるときだけ含める
function aiMarkdown(list, { title, url, showDone }) {
  const clip = (s, n = 300) => {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const lines = (s) => (s || "").trim().split("\n").join("\n  ");
  const items = list.map((c, i) => ({ c, no: i + 1 })).filter(({ c }) => showDone || !c.resolved);
  const open = list.filter((c) => !c.resolved).length;
  const out = [
    `# レビューコメント：${title || url}`,
    "",
    `- URL：${url}`,
    `- 件数：未解決 ${open} 件 / 全 ${list.length} 件${showDone ? "（解決済みも含めて載せています）" : "（未解決のみ載せています）"}`,
    "- 「場所」は CSS セレクタです。対象の文言とあわせて、コードの該当箇所を探してください。",
  ];
  // 場所 1 つ分の行(見出しの対象部分と、iframe・場所・前後の文・画像)
  const head = (t) => {
    const isText = t.kind === "text";
    const target = isText ? clip(t.quote, 200) : clip(t.text, 120);
    return `${isText ? "文字" : `<${t.tag || "要素"}>`}${target ? `「${target}」` : ""}`;
  };
  const where = (t) => {
    const rows = [];
    if (t.framePath?.length) rows.push(`- iframe：\`${t.framePath.join("` → `")}\``);
    if (t.selector) rows.push(`- 場所：\`${t.selector}\``);
    if (t.kind === "text" && t.range) rows.push(`- 前後の文：…${clip(t.range.prefix, 40)}【${clip(t.quote, 200)}】${clip(t.range.suffix, 40)}…`);
    if (t.kind !== "text" && t.image && !t.image.startsWith("data:")) rows.push(`- 画像：${t.image}`);
    return rows;
  };
  if (items.some(({ c }) => c.targets.length > 1)) out.push("- 1 件に場所が複数あるときは A・B… と名前を付けています。コメント中の A・B はこの名前です。");
  for (const { c, no } of items) {
    const done = c.resolved ? "（解決済み）" : "";
    if (c.targets.length > 1) {
      out.push("", `## ${no}. ${c.targets.length}か所（${c.targets.map((_, i) => label(i)).join("・")}）${done}`);
      c.targets.forEach((t, i) => out.push(`### ${label(i)}：${head(t)}`, ...where(t)));
    } else {
      out.push("", `## ${no}. ${head(c.targets[0])}${done}`, ...where(c.targets[0]));
    }
    out.push(`- コメント：${lines(c.comment) || "(コメント未入力)"}`);
    if (c.resolved && c.resolution) out.push(`- どう直したか：${lines(c.resolution)}`);
    if (c.author) out.push(`- 記入者：${c.author}`);
  }
  if (!items.length) out.push("", "(載せるコメントはありません)");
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
  await saveForm(); // 書きかけのコメントも含める
  await writeEdit();
  await currentTab();
  const list = await pageComments();
  if (!list.length) return notice("このページにはコメントがありません");
  const showDone = $("#showDone").checked;
  const md = aiMarkdown(list, {
    title: (tab && tab.title) || list[0].title || "",
    url: tab ? tab.url : pageKey,
    showDone,
  });
  if (!(await copyText(md))) return notice("コピーできませんでした。もう一度お試しください");
  const n = list.filter((c) => showDone || !c.resolved).length;
  const msg = `${n} 件を Markdown でコピーしました。AI に貼り付けて使えます`;
  notice(msg);
  setTimeout(() => { if ($("#notice").textContent === msg) notice(""); }, 3000);
};

$("#json").onclick = async () => {
  // 表示中のページ1件分を、title/url をメタデータ、コメントを items に並べて出力
  await currentTab();
  const list = await pageComments();
  const data = {
    version: 2,
    title: (tab && tab.title) || (list[0] && list[0].title) || "",
    url: tab ? tab.url : pageKey,
    items: list.map((c, i) => jsonItem(c, i + 1)),
  };
  let name = "review-comments";
  try {
    const u = new URL(pageKey);
    name = `review-${u.hostname}${u.pathname}`.replace(/[^\w.-]+/g, "-").replace(/-+$/g, "");
  } catch {}
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name + ".json";
  a.click();
};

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
      resolution: c.resolved ? c.resolution || "" : "",
      author: c.author,
      createdAt: c.createdAt,
      resolved: !!c.resolved,
    };
  });
}

$("#pdf").onclick = async () => {
  await currentTab();
  const showDone = $("#showDone").checked;
  const all = await pageComments();
  const targets = all.map((c, i) => ({ c, no: i + 1 })).filter(({ c }) => showDone || !c.resolved);
  if (!targets.length) return notice("出力するコメントがありません");
  if (!(await send({ type: "ping" }))) return notice("ページを再読み込みしてからもう一度お試しください");
  notice("撮影中はタブを切り替えないでください");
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
    btn.textContent = "PDF出力";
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
$("#showDone").onchange = refresh;
chrome.storage.onChanged.addListener((ch) => { if (ch[KEY]) refreshSoon(); });
// 別ウィンドウのタブ切り替え・別のタブの更新では描き直さない(書きかけの入力欄を閉じないため)
if (!DOCK) chrome.tabs.onActivated.addListener(async (info) => {
  if (info.windowId === (await chrome.windows.getCurrent()).id) refreshSoon();
});
chrome.tabs.onUpdated.addListener((id, info) => {
  if (tab && id !== tab.id) return;
  if (info.status === "complete" || info.url) refreshSoon();
});

chrome.storage.local.get("author", (r) => { $("#author").value = r.author || ""; });
refresh();
takePickRequest(); // ショートカットでパネルを開いた場合
