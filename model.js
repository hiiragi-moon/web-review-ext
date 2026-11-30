// コメントのデータの形(サイドパネル・ページ・管理画面・レポート・バックグラウンドで共通)
// コメントは場所(要素 or 文字)を targets に 1 つ以上持つ。並び順がそのまま A, B, C…
(() => {
  // 場所 1 つが持つ項目。v1.4.0 まではコメント本体に直接持っていた
  const TARGET_KEYS = ["kind", "selector", "framePath", "tag", "text", "quote", "range", "image"];

  // 選んだときのデータや古いコメントから、場所の項目だけを取り出す
  function toTarget(data) {
    const kind = data.kind || "element";
    const t = { kind, selector: data.selector, framePath: data.framePath || [], tag: data.tag, text: data.text };
    if (kind === "text") {
      t.quote = data.quote;
      t.range = data.range;
    }
    t.image = data.image || "";
    return t;
  }

  // 古い形(場所の項目を本体に持つ)なら targets に移す。新しい形ならそのまま返す
  function normalize(c) {
    if (Array.isArray(c.targets)) return c;
    const n = { ...c, targets: [toTarget(c)] };
    TARGET_KEYS.forEach((k) => delete n[k]);
    return n;
  }

  function normalizeAll(list) {
    let changed = false;
    const out = (list || []).map((c) => {
      const n = normalize(c);
      if (n !== c) changed = true;
      return n;
    });
    return { list: out, changed };
  }

  // 場所の名前。0 → A … 25 → Z、26 → AA
  function label(i) {
    let s = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  }

  // ピンの文字。場所が 1 つなら番号だけ、2 つ以上なら「3B」
  const pinLabel = (no, i, count) => (count > 1 ? `${no}${label(i)}` : String(no));

  // 同じ場所か(画像や表示用の文字は見ない)
  function sameTarget(a, b) {
    if ((a.kind || "element") !== (b.kind || "element") || a.selector !== b.selector) return false;
    if (JSON.stringify(a.framePath || []) !== JSON.stringify(b.framePath || [])) return false;
    if ((a.kind || "element") !== "text") return true;
    return a.quote === b.quote && a.range?.start === b.range?.start;
  }

  // 対象の表示(文字なら選んだ文字、要素なら要素内の文字かタグ名)
  function targetSummary(t) {
    const shown = t.kind === "text" ? (t.quote || "").replace(/\s+/g, " ") : t.text;
    return shown ? `「${shown}」` : `<${t.tag}>`;
  }

  // JSON 出力の 1 件(サイドパネルと管理画面で共通)
  function jsonItem(c, no) {
    return {
      no,
      comment: c.comment,
      resolution: c.resolved ? c.resolution || "" : "",
      author: c.author,
      resolved: !!c.resolved,
      targets: normalize(c).targets.map((t, i) => ({
        label: label(i),
        kind: t.kind || "element",
        selector: t.selector,
        framePath: t.framePath || [],
        tag: t.tag,
        text: t.kind === "text" ? t.quote : t.text,
        image: t.image || "",
      })),
    };
  }

  // レビュー番号の並び(並べ替えた順 order → なければ作成順)
  const byOrder = (a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt);

  const api = { TARGET_KEYS, toTarget, normalize, normalizeAll, label, pinLabel, sameTarget, targetSummary, jsonItem, byOrder };
  globalThis.ReviewModel = api;
  if (typeof module !== "undefined") module.exports = api;
})();
