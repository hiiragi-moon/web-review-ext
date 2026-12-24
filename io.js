// JSON の書き出しと読み込み(サイドパネルと管理画面で共通)
globalThis.IO = (() => {
  const KEY = "comments";
  const { jsonItem, normalizeAll } = ReviewModel; // model.js
  const keyOf = (u) => {
    const x = new URL(u);
    return x.origin + x.pathname;
  };

  // 1ページ分。title/url をメタデータ、コメントを items に並べる
  const pageBody = ({ title, url, list }) => ({ title, url, items: list.map((c, i) => jsonItem(c, i + 1)) });
  const pageJson = (page) => ({ version: 2, ...pageBody(page) });
  // 複数のページ(ページ一覧からの書き出し)
  const pagesJson = (pages) => ({ version: 2, exportedAt: new Date().toISOString(), pages: pages.map(pageBody) });

  function fileName(key) {
    try {
      const u = new URL(key);
      return `review-${u.hostname}${u.pathname}`.replace(/[^\w.-]+/g, "-").replace(/-+$/g, "");
    } catch {
      return "review-comments";
    }
  }

  function download(name, data) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    a.download = name + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ほかの人のファイルをそのまま信用しない。使う項目だけを、決まった型にして取り出す
  const str = (v, max = 20000) => (typeof v === "string" ? v.slice(0, max) : "");
  function toPlace(it) {
    const selector = str(it?.selector);
    if (!selector) return null;
    // 文字と画像の項目名は、v1.8.1 までは targetText / targetImage
    const text = str(it.text ?? it.targetText);
    const image = str(it.image ?? it.targetImage, 20e6);
    const isText = it.kind === "text" && !!text;
    return {
      kind: isText ? "text" : "element",
      selector,
      framePath: Array.isArray(it.framePath) ? it.framePath.filter((f) => typeof f === "string") : [],
      tag: str(it.tag, 50) || "要素",
      text: isText ? text.replace(/\s+/g, " ").slice(0, 80) : text,
      ...(isText ? {
        quote: text,
        // 古い版の JSON には range がない。その場合は、要素の中で最初に一致する文字に付く
        range: { start: Number.isInteger(it.range?.start) ? it.range.start : 0, prefix: str(it.range?.prefix), suffix: str(it.range?.suffix) },
      } : {}),
      image: /^(data:image\/|https?:\/\/)/i.test(image) ? image : "",
    };
  }
  // 場所は targets に並ぶ。v1.8.1 までの JSON は、コメントの項目そのものが 1 つの場所を持つ
  function toComment(it, page) {
    const targets = (Array.isArray(it?.targets) ? it.targets : [it]).map(toPlace).filter(Boolean);
    if (!targets.length) return null;
    return {
      id: crypto.randomUUID(),
      ...page,
      targets,
      comment: str(it.comment),
      createdAt: Number.isFinite(it.createdAt) ? it.createdAt : Date.now(),
    };
  }

  // 1ページ分の JSON と、管理画面の「すべてJSON出力」の両方を読める
  function parse(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("JSONファイルとして読めませんでした");
    }
    const pages = Array.isArray(data?.pages) ? data.pages : [data];
    const out = [];
    for (const p of pages) {
      if (!Array.isArray(p?.items) || !/^https?:\/\//i.test(str(p.url))) continue;
      let pageKey;
      try { pageKey = keyOf(p.url); } catch { continue; }
      const page = { pageKey, url: p.url, title: str(p.title, 500) };
      out.push(...p.items.map((it) => toComment(it, page)).filter(Boolean));
    }
    if (!out.length) throw new Error("この拡張機能で書き出したコメントが見つかりませんでした");
    return out;
  }

  const place = (t) => [t.kind || "element", t.selector, t.framePath || [], ...(t.kind === "text" ? [t.quote, t.range?.start || 0] : [])];
  const same = (c) => JSON.stringify([c.pageKey, c.targets.map(place), c.comment || ""]);
  const rank = (c) => c.order ?? c.createdAt;

  // 今あるコメントは残したまま、各ページの最後に加える。同じ対象・同じ内容のものは加えない
  async function importText(text) {
    const incoming = parse(text);
    const all = normalizeAll((await chrome.storage.local.get(KEY))[KEY]).list;
    const seen = new Set(all.map(same));
    const last = new Map();
    for (const c of all) last.set(c.pageKey, Math.max(last.get(c.pageKey) ?? -1, rank(c)));
    const added = [];
    for (const c of incoming) {
      if (seen.has(same(c))) continue;
      seen.add(same(c));
      c.order = (last.get(c.pageKey) ?? -1) + 1;
      last.set(c.pageKey, c.order);
      added.push(c);
    }
    if (added.length) await chrome.storage.local.set({ [KEY]: [...all, ...added] });
    return { added, skipped: incoming.length - added.length };
  }

  // 複数のファイルを順に読み込む。読めないファイルがあっても、残りは読み込む
  async function importFiles(files) {
    const added = [], errors = [];
    let skipped = 0;
    for (const f of files) {
      try {
        const r = await importText(await f.text());
        added.push(...r.added);
        skipped += r.skipped;
      } catch (e) {
        errors.push(`${f.name}：${e.message}`);
      }
    }
    return { added, skipped, errors };
  }

  // ファイルを選ぶ画面を開いて読み込む(複数選択可)。選ばずに閉じたら何もしない
  function pickAndImport(onDone) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.multiple = true;
    input.onchange = async () => onDone(await importFiles([...input.files]));
    input.click();
  }

  // 画面のどこにファイルを落としても読み込む
  function acceptDrop(onDone) {
    let own = false; // この画面の中の画像などを動かしている(画像のドラッグにも "Files" が付く)
    const isFile = (e) => !own && [...(e.dataTransfer?.types || [])].includes("Files");
    const mark = (on) => document.body.classList.toggle("file-drop", on);
    document.addEventListener("dragstart", () => (own = true), true);
    document.addEventListener("dragend", () => (own = false), true);
    document.addEventListener("dragover", (e) => {
      if (!isFile(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      mark(true);
    });
    document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) mark(false); });
    document.addEventListener("drop", async (e) => {
      if (!isFile(e)) return;
      e.preventDefault(); // 止めないと、落としたファイルがブラウザで開いてしまう
      mark(false);
      const files = [...e.dataTransfer.files]; // await の後では読めなくなるので先に取り出す
      if (files.length) onDone(await importFiles(files));
    });
  }

  // 読み込みの結果を伝える文
  function summary({ added, skipped, errors }, currentKey) {
    const out = [];
    if (added.length) {
      const pages = new Map(added.map((c) => [c.pageKey, c.title || c.pageKey]));
      const elsewhere = currentKey !== undefined && [...pages.keys()].some((k) => k !== currentKey);
      out.push(`${added.length} 件を読み込みました` + (elsewhere ? `（${[...pages.values()].slice(0, 3).join("、")}${pages.size > 3 ? " ほか" : ""}）。別のページのコメントは「ページ一覧」から開けます` : ""));
    }
    if (skipped) out.push(`すでにある ${skipped} 件は加えていません`);
    return [...out, ...errors].join("。\n");
  }

  return { pageJson, pagesJson, fileName, download, importText, pickAndImport, acceptDrop, summary };
})();
