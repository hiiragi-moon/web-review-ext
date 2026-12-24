// サイドパネルと管理画面で共通の部品(アイコンのボタン)。見た目は ui.css
globalThis.UI = (() => {
  const ICONS = {
    edit: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4",
    trash: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6M10 11v6M14 11v6",
    open: "M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4",
    download: "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14",
    import: "M12 15V4M7.5 8.5 12 4l4.5 4.5M5 20h14",
    list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
    bottom: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 14h18",
    side: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM15 4v16",
    add: "M12 5v14M5 12h14",
    close: "M6 6l12 12M18 6 6 18",
    back: "M15 5l-7 7 7 7",
    chevron: "M9 5l7 7-7 7",
  };
  const svg = (name, size = 16) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

  // アイコンだけのボタン。文字は title と読み上げ用のラベルに入れる
  function iconButton(name, label, onClick) {
    const b = document.createElement("button");
    b.className = `icon icon-${name}`;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.innerHTML = svg(name);
    b.onclick = (e) => {
      e.stopPropagation(); // 行のクリックと重ねない
      return onClick();
    };
    return b;
  }

  // HTML に書いた data-icon="名前" のボタンの先頭にアイコンを入れる
  document.querySelectorAll("[data-icon]").forEach((el) => el.insertAdjacentHTML("afterbegin", svg(el.dataset.icon, 14)));

  // お知らせを画面に重ねて出し、読み終わるくらいの時間で消す(文字数に応じて約2.5〜6秒)。
  // keep: 作業が終わるまで出しておくもの(終わったら空の msg で呼んで消す)
  let noticeTimer = 0;
  const noticeTime = (msg) => Math.min(6000, 2000 + msg.length * 40);
  function notice(el, msg, { keep = false } = {}) {
    clearTimeout(noticeTimer); // 前のお知らせの時間切れで、新しいものを消さない
    if (msg) el.textContent = msg; // 消すときは文字を残す(先に空にすると、薄れていく途中で枠が縮む)
    el.classList.toggle("show", !!msg);
    if (msg && !keep) noticeTimer = setTimeout(() => notice(el, ""), noticeTime(msg));
  }

  return { svg, iconButton, notice };
})();
