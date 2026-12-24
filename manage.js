// 拡張機能の管理画面。コメントしたページを一覧し、開く・書き出す・消すができる
const KEY = "comments";
const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const fmt = (t) => (t ? new Date(t).toLocaleString("ja-JP") : "");
const { normalizeAll, targetSummary, label, byOrder } = ReviewModel;

const opened = new Set(); // 中身を開いているページ(描き直しても保つ)
let all = [];
const selected = new Set(); // チェックしたページ(pageKey)
let shown = [];             // いま一覧に出ているページ

async function load() {
  all = normalizeAll((await chrome.storage.local.get(KEY))[KEY]).list; // 古い形でも新しい形にそろえて扱う
  render();
  const bytes = await chrome.storage.local.getBytesInUse(null);
  summaryBytes = bytes;
  renderSummary();
}

let summaryBytes = 0;
function renderSummary(pages = groups()) {
  const mb = (summaryBytes / 1024 / 1024).toFixed(summaryBytes < 1024 * 1024 ? 2 : 1);
  $("#summary").textContent = `${pages.length} ページ ・ コメント ${all.length} 件 ・ 保存容量 ${mb} MB`;
}

// ページごとにまとめる(最後に更新したページが上)
function groups() {
  const map = new Map();
  for (const c of all) {
    if (!map.has(c.pageKey)) map.set(c.pageKey, []);
    map.get(c.pageKey).push(c);
  }
  return [...map.entries()]
    .map(([key, list]) => {
      list.sort(byOrder);
      const latest = list.reduce((a, c) => ((c.createdAt || 0) > (a.createdAt || 0) ? c : a), list[0]);
      return {
        key,
        list,
        title: latest.title || "",
        url: latest.url || key,
        updated: Math.max(...list.map((c) => c.updatedAt || c.createdAt || 0)),
      };
    })
    .sort((a, b) => b.updated - a.updated);
}

function matches(g, q) {
  if (!q) return true;
  const hay = [g.title, g.key, ...g.list.map((c) => `${c.comment || ""} ${c.targets.map((t) => `${t.text || ""} ${t.quote || ""}`).join(" ")}`)]
    .join("\n").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

// 場所 1 つの表示
function targetBox(t) {
  const box = el("div", "target-box");
  if (t.image) {
    box.classList.add("has-image");
    const img = el("img");
    img.src = t.image;
    img.alt = t.text || "";
    img.onerror = () => { box.classList.remove("has-image"); box.textContent = `<${t.tag}>`; };
    box.appendChild(img);
  } else {
    box.textContent = targetSummary(t);
  }
  return box;
}

// コメントの場所を並べる。2 か所以上なら先頭に名前(A, B…)のチップ(サイドパネルと同じ規則)
function placesBox(c) {
  const box = el("div", "targets");
  c.targets.forEach((t, i) => {
    const row = el("div", "place");
    if (c.targets.length > 1) row.appendChild(el("span", "chip", label(i)));
    row.appendChild(targetBox(t));
    box.appendChild(row);
  });
  return box;
}

function render() {
  const q = $("#q").value.trim();
  const pages = groups();
  shown = pages.filter((g) => matches(g, q));
  // 消えたページ・絞り込みで隠れたページは選択から外す(見えないものを一括削除しないため)
  const keys = new Set(shown.map((g) => g.key));
  for (const key of selected) if (!keys.has(key)) selected.delete(key);
  const ul = $("#pages");
  ul.innerHTML = "";
  $("#empty").hidden = shown.length > 0;
  $("#empty").textContent = pages.length ? "条件に合うページはありません。" : "コメントしたページはまだありません。";

  for (const g of shown) {
    const li = el("li", "page" + (opened.has(g.key) ? " open" : "") + (selected.has(g.key) ? " selected" : ""));
    li.dataset.key = g.key;
    const head = el("div", "page-head");
    const check = el("input", "check");
    check.type = "checkbox";
    check.checked = selected.has(g.key);
    check.setAttribute("aria-label", `「${g.title || g.key}」を選択`);
    check.onclick = (e) => e.stopPropagation(); // 行を開かない
    check.onchange = () => {
      check.checked ? selected.add(g.key) : selected.delete(g.key);
      li.classList.toggle("selected", check.checked);
      renderSelection();
    };
    const info = el("div", "info");
    const link = el("a", "url", g.url);
    link.href = g.url;
    link.target = "_blank";
    link.onclick = (e) => e.stopPropagation();
    info.append(el("div", "title", g.title || "(タイトルなし)"), link, el("div", "updated", `最終更新 ${fmt(g.updated)}`));
    const badge = el("span", "badge", `${g.list.length} 件`);

    const ops = el("div", "ops");
    ops.append(
      UI.iconButton("open", "ページを開く", () => openPage(g)),
      UI.iconButton("download", "JSON出力", () => IO.download(IO.fileName(g.key), IO.pageJson(g))),
      UI.iconButton("trash", "このページのコメントを削除", async () => {
        if (!confirm(`「${g.title || g.key}」のコメント ${g.list.length} 件をすべて削除しますか?\n元に戻せません。必要なら先に「JSON出力」してください。`)) return;
        await removePages([g.key]);
      }),
    );
    const caret = el("span", "caret");
    caret.innerHTML = UI.svg("chevron", 14);
    head.append(check, info, badge, ops, caret);
    head.onclick = () => {
      opened.has(g.key) ? opened.delete(g.key) : opened.add(g.key);
      li.classList.toggle("open");
    };

    const cl = el("ul", "comments");
    g.list.forEach((c, i) => {
      const item = el("li");
      const body = el("div", "c-body");
      body.append(placesBox(c), el("div", "text" + (c.comment ? "" : " empty"), c.comment || "(コメント未入力)"));
      body.append(el("div", "when", fmt(c.createdAt)));
      item.append(el("span", "num", i + 1), body);
      cl.appendChild(item);
    });
    li.append(head, cl);
    ul.appendChild(li);
  }
  $("#pages").hidden = !shown.length;
  renderSelection();
  renderSummary(pages);
}

// ---- チェックで選んで、まとめて書き出す・削除する ----
const exportSelected = UI.iconButton("download", "選択したページをJSON出力", () =>
  downloadPages("review-selected", shown.filter((g) => selected.has(g.key))));
const deleteSelected = UI.iconButton("trash", "選択したページのコメントを削除", async () => {
  const pages = shown.filter((g) => selected.has(g.key));
  if (!pages.length) return;
  const n = pages.reduce((sum, g) => sum + g.list.length, 0);
  if (!confirm(`選択した ${pages.length} ページのコメント ${n} 件をすべて削除しますか?\n元に戻せません。必要なら先に「JSON出力」してください。`)) return;
  await removePages(pages.map((g) => g.key));
});
exportSelected.id = "exportSelected";
deleteSelected.id = "deleteSelected";
exportSelected.classList.add("bulk");
deleteSelected.classList.add("bulk");
$("#selection .right").append(exportSelected, deleteSelected);

function renderSelection() {
  const n = selected.size, total = shown.length;
  $("#selection").hidden = !total;
  const box = $("#selectAll");
  box.checked = total > 0 && n === total;
  box.indeterminate = n > 0 && n < total;
  exportSelected.disabled = deleteSelected.disabled = !n;
  $("#count").textContent = n ? `${n} / ${total} ページを選択中` : `${total} ページ`;
}

$("#selectAll").onchange = () => {
  selected.clear();
  if ($("#selectAll").checked) shown.forEach((g) => selected.add(g.key));
  document.querySelectorAll("#pages > li").forEach((li) => {
    const on = selected.has(li.dataset.key);
    li.classList.toggle("selected", on);
    li.querySelector(".check").checked = on;
  });
  renderSelection();
};

async function removePages(keys) {
  const gone = new Set(keys);
  const now = (await chrome.storage.local.get(KEY))[KEY] || [];
  await chrome.storage.local.set({ [KEY]: now.filter((c) => !gone.has(c.pageKey)) });
}

function downloadPages(prefix, pages) {
  if (!pages.length) return alert("出力するコメントがありません");
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  IO.download(`${prefix}-${ymd}`, IO.pagesJson(pages));
}
const onImported = (result) => UI.notice($("#notice"), IO.summary(result));
$("#importJson").onclick = () => IO.pickAndImport(onImported);
IO.acceptDrop(onImported); // JSON ファイルを画面に落としても読み込める
$("#exportAll").onclick = () => downloadPages("review-all", groups());

// ---- 元のページ(管理画面を開く前に見ていたタブ)に戻る ----
const fromId = Number(new URLSearchParams(location.search).get("from"));

async function activate(t) {
  await chrome.tabs.update(t.id, { active: true });
  await chrome.windows.update(t.windowId, { focused: true });
}

async function setupBack() {
  const from = fromId ? await chrome.tabs.get(fromId).catch(() => null) : null;
  const back = $("#back");
  back.hidden = !from;
  if (!from) return;
  back.title = from.title || from.url || "";
  back.onclick = async () => {
    const t = await chrome.tabs.get(fromId).catch(() => null);
    if (!t) return (back.hidden = true); // 元のタブがもう閉じられている
    const me = await chrome.tabs.getCurrent();
    await activate(t);
    if (me) chrome.tabs.remove(me.id); // 管理画面のタブは閉じる
  };
}
chrome.tabs.onRemoved.addListener((id) => { if (id === fromId) $("#back").hidden = true; });

// すでにそのページを開いているタブがあれば切り替え、なければ新しいタブで開く
const keyOf = (u) => {
  try { const x = new URL(u); return x.origin + x.pathname; } catch { return u || ""; }
};
async function openPage(g) {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.id === fromId && keyOf(x.url) === g.key) || tabs.find((x) => keyOf(x.url) === g.key);
  if (t) return activate(t);
  chrome.tabs.create({ url: g.url });
}

$("#q").oninput = render;
chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch[KEY]) load(); });
load();
setupBack();
