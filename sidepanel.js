const KEY = "comments";
const $ = (s) => document.querySelector(s);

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
async function getAll() { return (await chrome.storage.local.get(KEY))[KEY] || []; }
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

// 対象の表示(文字なら選んだ文字、画像ならその画像・撮影した要素、それ以外は要素内の文字かタグ名)
// 長い文字は省略せず、枠の中でスクロールして読む
function renderTarget(box, c) {
  box.textContent = "";
  box.classList.toggle("has-image", !!c.image);
  if (c.image) {
    const img = document.createElement("img");
    img.src = c.image;
    img.alt = c.text || "";
    img.onerror = () => { box.classList.remove("has-image"); box.textContent = `<${c.tag}>`; };
    box.appendChild(img);
    return;
  }
  const shown = c.kind === "text" ? c.quote.replace(/\s+/g, " ") : c.text;
  box.textContent = shown || `<${c.tag}>`;
}

// レビュー番号の並び(並べ替えた順 order → なければ作成順)
const byOrder = (a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt);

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
let editing = null; // { id, draft, orig, fresh }
let editTimer = 0;

async function writeEdit() {
  clearTimeout(editTimer);
  if (!editing) return;
  await update(editing.id, { comment: editing.draft.trim(), updatedAt: Date.now() });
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
  if (e) await update(e.id, { comment: e.orig });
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
    if (deferred) refresh();
  };
  ta.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEdit();
    if (e.key === "Escape") cancelEdit();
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
  box.append(ta, row);
  if (editing.fresh) { // 開いたときだけフォーカスする(描き直しのたびに奪わない)
    editing.fresh = false;
    setTimeout(() => ta.focus(), 0);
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
  if (editing && gone.has(editing.id)) {
    clearTimeout(editTimer);
    editing = null;
  }
  ids.forEach((id) => selected.delete(id));
  await setAll((await getAll()).filter((c) => !gone.has(c.id)));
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
    quote.className = "quote target-box";
    renderTarget(quote, c);

    const isEditing = editing?.id === c.id;
    const body = isEditing ? editor(c, li) : document.createElement("div");
    if (!isEditing) {
      body.className = "body" + (c.comment ? "" : " empty");
      body.textContent = c.comment || "(コメント未入力)";
    }

    const actions = document.createElement("div");
    actions.className = "actions";
    const edit = iconButton("edit", "編集", async () => {
      const value = c.comment || "";
      editing = { id: c.id, draft: value, orig: value, fresh: true };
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
    li.onclick = () => send({ type: "focus", id: c.id, selector: c.selector, framePath: c.framePath || [] });
    ul.appendChild(li);
  });
  renderSelection();
}

// ---- 要素選択 → コメント入力 ----
$("#pick").onclick = async () => {
  // 選択中にもう一度押したら中止
  if ($("#pick").classList.contains("picking")) {
    await send({ type: "stop-pick" });
    resetPickButton();
    return;
  }
  await currentTab();
  if (!tab || !/^https?:/.test(tab.url || "")) {
    notice("このページでは使えません(http/https のページを開いてください)");
    return;
  }
  notice("");
  $("#pick").classList.add("picking");
  $("#pick").textContent = "要素や文字を選択してください";
  const ok = await send({ type: "start-pick" });
  if (!ok) {
    resetPickButton();
    notice("ページを再読み込みしてからもう一度お試しください");
  }
};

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

// 選択中は、パネル側で押した ↑↓(外側・内側の要素)・Enter(決定)・Esc(中止)もページで押したのと同じにする
addEventListener("keydown", (e) => {
  if (!$("#pick").classList.contains("picking")) return;
  if (e.key === "ArrowUp" || e.key === "ArrowDown" || (e.key === "Enter" && !e.isComposing && !/^(TEXTAREA|INPUT)$/.test(e.target.tagName))) {
    e.preventDefault();
    send({ type: "pick-key", key: e.key });
  } else if (e.key === "Escape") {
    e.preventDefault();
    $("#pick").click();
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
  if (msg.type === "picked" && sender.tab && $("#pick").classList.contains("picking")) {
    const url = sender.tab.url || tab?.url || "";
    onPicked({ ...msg.data, pageKey: keyOf(url), url, title: sender.tab.title || "" }, msg.clip);
  }
  if (msg.type === "pick-error" && sender.tab) {
    resetPickButton();
    send({ type: "stop-pick" });
    notice(msg.error || "フレーム内の要素を選択できませんでした");
  }
  if (msg.type === "pick-cancelled" && sender.tab) {
    resetPickButton();
    send({ type: "stop-pick" });
  }
});

// ---- 書きかけのコメント ----
// 対象を選んでから「保存」を押すまでは、一覧(comments)とは別の drafts にページごとに1件だけ持つ。
// パネルを閉じたり別のページへ移ったりしても、同じページでパネルを開けば続きを書ける
const DRAFTS = "drafts"; // { [pageKey]: コメント }
let draft = null;        // 入力欄で書いているコメント
let formTimer = 0;
const closedDrafts = new Set(); // 保存・取り消しが済んだ id(読み込みの行き違いで入力欄が戻らないように)

async function getDrafts() { return (await chrome.storage.local.get(DRAFTS))[DRAFTS] || {}; }

async function writeDraft() {
  clearTimeout(formTimer);
  const d = draft;
  if (!d) return;
  d.comment = $("#text").value;
  const drafts = await getDrafts();
  if (closedDrafts.has(d.id)) return; // 読み込んでいる間に保存・取り消しされた
  await chrome.storage.local.set({ [DRAFTS]: { ...drafts, [d.pageKey]: d } });
}

function showDraft(d) {
  draft = d;
  renderTarget($("#target"), d);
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

// 要素の見えている範囲をタブの画面から切り出す
async function captureClip(clip) {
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

async function onPicked(data, clip) {
  resetPickButton();
  await send({ type: "stop-pick" });
  // 書きかけのまま次の対象を選んだときは、書いた内容があれば保存し、空なら捨てる
  await closeDraft(!!$("#text").value.trim());
  if (clip) {
    await send({ type: "hide-overlays" });
    try {
      await sleep(80);
      data.image = await captureClip(clip).catch(() => "");
    } finally {
      send({ type: "clip-done" });
    }
  }
  const d = { id: crypto.randomUUID(), ...data, comment: "", createdAt: Date.now() };
  await chrome.storage.local.set({ [DRAFTS]: { ...(await getDrafts()), [d.pageKey]: d } });
  showDraft(d);
  $("#text").focus();
}

$("#text").oninput = () => {
  clearTimeout(formTimer);
  formTimer = setTimeout(writeDraft, 400);
};
$("#text").onblur = () => writeDraft();
$("#text").onkeydown = (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) $("#save").click();
};

$("#save").onclick = () => closeDraft(true);

// キャンセル = 選んだ対象ごと取り消す
$("#cancel").onclick = async () => {
  if ($("#text").value.trim() && !confirm("入力中のコメントを取り消しますか?")) return;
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
  list.forEach((c, i) => {
    const isText = c.kind === "text";
    const target = clip(isText ? c.quote : c.text, isText ? 200 : 60);
    const name = target ? `「${target}」` : c.tag === "img" ? "画像" : `<${c.tag || "要素"}>`;
    const comment = (c.comment || "").trim().split("\n").join("\n   ") || "(コメント未入力)";
    out.push("", `${i + 1}. ${name} → ${comment}`);
    const place = [...(c.framePath || []).map((f) => `iframe ${f}`), c.selector].filter(Boolean).join(" の中の ");
    if (place) out.push(`   場所: ${place}`);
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
function drawMarks(ctx, k, targets, numbers) {
  targets.forEach((t) => {
    const no = numbers.get(t.id);
    if (!no || !t.rects.length) return;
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
    const r0 = t.rects[0];
    const rad = 13;
    const cx = Math.max(rad, r0.x * k), cy = Math.max(rad, r0.y * k);
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = "#dc2626";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    ctx.fillStyle = "#fff";
    ctx.font = "bold 13px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(no), cx, cy + 1);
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
  let found = new Set();
  let tops = new Map(); // 対象の上端(ページ座標)。レポートで修正箇所を対象の横に並べるのに使う
  let vw = 0;
  try {
    const info = await ask({ type: "shot-begin" });
    if (!info) throw new Error("begin failed");
    const { cv, ctx, k } = await captureFullPage(info, (i, n) => (btn.textContent = `撮影中 ${i}/${n}`));
    const numbers = new Map(targets.map(({ c, no }) => [c.id, no]));
    drawMarks(ctx, k, info.targets, numbers);
    found = new Set(info.targets.filter((t) => t.rects.length).map((t) => t.id));
    tops = new Map(info.targets.filter((t) => t.rects.length).map((t) => [t.id, Math.min(...t.rects.map((r) => r.y))]));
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
    items: targets.map(({ c, no }) => ({
      y: tops.has(c.id) ? tops.get(c.id) : null,
      no,
      found: found.has(c.id),
      kind: c.kind || "element",
      target: c.kind === "text" ? c.quote.replace(/\s+/g, " ") : c.text,
      tag: c.tag,
      targetImage: c.image || "",
      comment: c.comment,
      createdAt: c.createdAt,
    })),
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
