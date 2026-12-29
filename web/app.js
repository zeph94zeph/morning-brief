// モーニングブリーフのアプリ画面。
// brief.json（今日の分）と archive.json（過去の分）は毎朝 GitHub Actions が書き出す。
// config.json は src/settings.ts の reader から作る（リンクなど）。
// 保存した記事・通知の登録内容は、この端末の中だけに置く。
const SECTIONS = [
  ["world_news", "世界"],
  ["political_economic_news", "日本の政治・経済"],
  ["ai_news", "AI"],
  ["entertainment_news", "エンタメ"],
  ["sports_news", "スポーツ"],
];
const SPEEDS = [1, 1.1, 1.25, 1.5, 1.75, 2];

const $ = (id) => document.getElementById(id);
const view = $("view");

/* ── 端末に覚えておくもの ── */
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  },
};

/* ── 画面づくりの小道具 ── */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}
let toastTimer;
function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("on"), 2200);
}
const dateText = (iso, options = { month: "long", day: "numeric", weekday: "short" }) =>
  new Date(iso).toLocaleDateString("ja-JP", { ...options, timeZone: "Asia/Tokyo" });
const dayKey = (iso) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
const isWeb = (url) => /^https?:\/\//.test(url);

/* ── 状態 ── */
let config = { links: [], repoUrl: "" };
let brief = null;         // 今日の分
let days = [];            // 過去の分（新しい順。今日も含む）
let current = "today";    // today / past / day / saved / settings
let openDay = null;       // 「過去」で開いている日
let query = "";
let loadedAt = 0;

/* ── 記事 ── */
const itemId = (item) => (item.sources && item.sources[0]) || item.title;

function article(item, meta) {
  const id = itemId(item);
  const links = [...new Set((item.sources || []).filter(isWeb))];
  const names = item.source_names || [];
  const saved = store.get("saved", []).some((s) => itemId(s) === id);

  const save = el("button", {
    class: "icon", "aria-label": "保存", "aria-pressed": String(saved),
    onclick: () => {
      const list = store.get("saved", []);
      const rest = list.filter((s) => itemId(s) !== id);
      const removing = rest.length < list.length;
      store.set("saved", removing ? rest : [{ ...item, date: item.date || meta.date, label: item.label || meta.label }, ...rest]);
      save.setAttribute("aria-pressed", String(!removing));
      toast(removing ? "保存を外しました" : "保存しました");
      if (removing && current === "saved") render();
    },
  }, icon("saved"));

  const share = el("button", {
    class: "icon", "aria-label": "共有",
    onclick: async () => {
      const text = [item.title, ...(item.details || [])].join("\n");
      try {
        if (navigator.share) await navigator.share({ text, url: links[0] });
        else { await navigator.clipboard.writeText([text, links[0]].filter(Boolean).join("\n")); toast("コピーしました"); }
      } catch {}
    },
  }, icon("share"));

  return el("article", {
    class: meta.play && "playable",
    // 記事のどこを押しても、そこから読み上げる（リンク・保存・共有と、文字を選んでいるときは除く）
    onclick: (e) => {
      if (meta.play && !e.target.closest("a, .icon") && !String(getSelection())) meta.play();
    },
  },
    meta.show && el("p", { class: "meta" }, `${dateText(meta.date)}　${meta.label}`),
    el("h3", {}, meta.play ? el("button", { class: "title", title: "ここから読み上げる" }, item.title) : item.title),
    ...(item.details || []).map((d) => el("p", {}, d)),
    el("div", { class: "foot" },
      el("div", { class: "sources" },
        ...links.map((url, i) =>
          el("a", { href: url, target: "_blank", rel: "noopener" }, linkName(url, i, links, names)))),
      share, save));
}
function linkName(url, i, links, names) {
  if (links.length === names.length) return names[i];
  if (names.length === 1) return i ? `${names[0]}（${i + 1}）` : names[0]; // 同じ媒体の記事が2本
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "元の記事"; }
}

function renderDay(day, { chips }) {
  segs = [];
  const nodes = [];
  const addArticle = (item, label, text) => {
    const index = segs.length;
    const node = article(item, { date: day.generatedAt, label, play: () => playFrom(index) });
    nodes.push(node);
    segs.push({ node, text });
  };
  if (day.notice) nodes.push(el("p", { class: "notice" }, day.notice));
  const nav = [];
  for (const [key, label] of SECTIONS) {
    const items = day.analysis[key] || [];
    if (!items.length) continue;
    const heading = el("h2", { id: `sec-${key}` }, label);
    nav.push([label, heading]);
    nodes.push(heading);
    items.forEach((item, i) =>
      addArticle(item, label, (i ? "" : `${label}のニュース。`) + [item.title, ...(item.details || [])].join("。")));
  }
  const tools = day.analysis.tool_recommendations || [];
  if (tools.length) {
    const heading = el("h2", { id: "sec-tools" }, "AIツール");
    nav.push(["AIツール", heading]);
    nodes.push(heading);
    tools.forEach((tool, i) => {
      const title = tool.category === "watched" ? `${tool.tool}：${tool.verdict}` : `${tool.tool}（新規発見）`;
      addArticle({ title, details: [tool.reason], sources: tool.sources, source_names: [] }, "AIツール",
        (i ? "" : "AIツール。") + `${tool.tool}。${tool.reason}`);
    });
  }
  view.replaceChildren(...nodes);
  $("chips").hidden = !chips;
  $("chips").replaceChildren(...nav.map(([label, heading]) =>
    el("button", { onclick: () => heading.scrollIntoView({ behavior: "smooth" }) }, label)));
}

/* ── 各画面 ── */
const screens = {
  today() {
    if (!brief) {
      $("title").textContent = "モーニングブリーフ";
      view.replaceChildren(el("p", { class: "empty" }, "ニュースを読み込めませんでした。電波のよい場所で開き直してください。"));
      return;
    }
    $("title").textContent = dateText(brief.generatedAt);
    renderDay(brief, { chips: true });
    if (dayKey(brief.generatedAt) !== dayKey(new Date())) {
      view.prepend(el("p", { class: "notice" }, "今日の分はまだ届いていません。前回の内容を表示しています。"));
    }
    warnIfPushLost();
  },
  day() {
    $("title").textContent = dateText(openDay.generatedAt);
    renderDay(openDay, { chips: true });
  },
  past() {
    $("title").textContent = "過去・検索";
    const results = el("div");
    const input = el("input", {
      class: "search", type: "search", placeholder: "過去のニュースを検索", "aria-label": "過去のニュースを検索",
      oninput: () => { query = input.value; showResults(results); },
    });
    input.value = query;
    view.replaceChildren(input, results);
    showResults(results);
  },
  saved() {
    $("title").textContent = "保存した記事";
    const list = store.get("saved", []);
    view.replaceChildren(...(list.length
      ? list.map((item) => article(item, { date: item.date, label: item.label, show: true }))
      : [el("p", { class: "empty" }, "記事の右下にあるしおりを押すと、ここに残ります。")]));
  },
  settings: renderSettings,
};

function showResults(box) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) {
    box.replaceChildren(...(days.length ? days.map((day) => {
      const first = SECTIONS.map(([key]) => (day.analysis[key] || [])[0]).find(Boolean);
      return el("button", { class: "day", onclick: () => { openDay = day; go("day"); } },
        el("b", {}, dateText(day.generatedAt)), el("span", {}, first ? first.title : ""));
    }) : [el("p", { class: "empty" }, "過去の分はまだありません。毎朝1日分ずつ増えていきます。")]));
    return;
  }
  const hits = [];
  for (const day of days) {
    for (const [key, label] of SECTIONS) {
      for (const item of day.analysis[key] || []) {
        const text = [item.title, ...(item.details || []), ...(item.source_names || [])].join(" ").toLowerCase();
        if (words.every((w) => text.includes(w))) hits.push(article(item, { date: day.generatedAt, label, show: true }));
      }
    }
  }
  box.replaceChildren(...(hits.length ? hits : [el("p", { class: "empty" }, `「${query.trim()}」に合うニュースはありません。`)]));
}

function go(name) {
  if (name !== current || name === "day") { stopSpeech(); window.scrollTo(0, 0); }
  current = name;
  render();
}
function render() {
  $("chips").hidden = true;
  $("back").hidden = current !== "day";
  $("links").replaceChildren(...(current === "today" ? config.links : []).filter((l) => isWeb(l.url)).map((l) =>
    el("a", { href: l.url, target: "_blank", rel: "noopener" }, l.name)));
  for (const tab of $("tabs").children) {
    const on = tab.dataset.view === current || (current === "day" && tab.dataset.view === "past");
    on ? tab.setAttribute("aria-current", "page") : tab.removeAttribute("aria-current");
  }
  segs = [];
  screens[current]();
  updatePlayer();
}
$("tabs").addEventListener("click", (e) => {
  const tab = e.target.closest("button");
  if (tab) go(tab.dataset.view);
});
$("back").addEventListener("click", () => go("past"));

/* ── 読み上げ ──
   今日の分は brief.mp3 を普通の音声として再生する（画面を消しても止まらない）。
   音声が無い日と過去の分は、端末内蔵の読み上げ機能を使う。
   brief.marks は、各ニュースが音声の何秒から始まるか（画面の並びと同じ順）。 */
let segs = [];            // 表示中の日の { node, text }
let audio = null;
let speaking = -1;        // 端末の読み上げで話している番号。止まっているときは -1
let resumeAt = 0;
let speechOnly = false;   // 音声はあるが開始時刻が分からず、端末の読み上げに切り替えているとき
let speed = store.get("speed", 1.1);
const synth = "SpeechSynthesisUtterance" in window ? window.speechSynthesis : null;
if (synth) synth.getVoices();

const usesAudio = () => Boolean(audio) && current !== "day" && !speechOnly;
const marks = () => (current === "today" && brief && brief.marks && brief.marks.length === segs.length ? brief.marks : null);
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function setupAudio() {
  const src = brief && brief.audio ? `${brief.audio}?v=${encodeURIComponent(brief.generatedAt)}` : "";
  if (audio && audio.dataset.src === src) return;
  if (audio) audio.pause();
  audio = null;
  if (!src) return;
  audio = new Audio(src);
  audio.dataset.src = src;
  audio.preload = "metadata";
  audio.playbackRate = audio.defaultPlaybackRate = speed;
  for (const type of ["play", "pause", "ended", "timeupdate", "loadedmetadata"]) audio.addEventListener(type, updatePlayer);
  if ("mediaSession" in navigator) {
    const session = navigator.mediaSession;
    session.metadata = new MediaMetadata({
      title: `モーニングブリーフ ${dateText(brief.generatedAt)}`,
      artwork: [{ src: "icons/icon-512.png", sizes: "512x512", type: "image/png" }],
    });
    session.setActionHandler("play", () => audio.play());
    session.setActionHandler("pause", () => audio.pause());
    session.setActionHandler("seekbackward", () => jump(-15));
    session.setActionHandler("seekforward", () => jump(15));
  }
}
function jump(sec) {
  audio.currentTime = Math.max(0, Math.min(audio.duration || 0, audio.currentTime + sec));
}
// 押されたニュースから読み上げる
function playFrom(index) {
  if (audio && marks()) {
    if (speaking >= 0) pauseSpeech();
    speechOnly = false;
    audio.currentTime = marks()[index];
    playAudio();
  } else if (synth) {
    if (audio) audio.pause();
    speechOnly = true;
    speak(index);
  } else toast("この端末では読み上げできません");
}
function playAudio() {
  audio.play().catch(() => toast("音声を再生できませんでした"));
}
function updatePlayer() {
  const byAudio = usesAudio();
  if (byAudio && marks()) {
    const at = audio.currentTime > 0 ? marks().filter((t) => t <= audio.currentTime + 0.05).length - 1 : -1;
    segs.forEach((s, i) => s.node.classList.toggle("reading", i === at));
  }
  const bySpeech = !byAudio && synth && segs.length > 0;
  $("player").hidden = !(byAudio || bySpeech);
  $("skip").hidden = !byAudio;
  const playing = byAudio ? !audio.paused : speaking >= 0;
  $("play").firstElementChild.firstElementChild.setAttribute("href", playing ? "#i-pause" : "#i-play");
  $("play").setAttribute("aria-label", playing ? "一時停止" : "再生");
  $("speed").textContent = `${speed}倍`;
  if (byAudio) {
    const total = audio.duration || 0;
    $("seek").disabled = !total;
    $("seek").value = total ? (audio.currentTime / total) * 1000 : 0;
    $("now").textContent = clock(audio.currentTime);
    $("total").textContent = total ? clock(total) : "";
  } else if (bySpeech) {
    const at = speaking >= 0 ? speaking : resumeAt;
    $("seek").disabled = false;
    $("seek").value = (at / segs.length) * 1000;
    $("now").textContent = `${Math.min(at + 1, segs.length)}件目`;
    $("total").textContent = `全${segs.length}件`;
  }
}
// 1件ずつ話す。長文を一度に渡すと Android の Chrome で途中で止まることがあるため
function speak(index) {
  synth.cancel();
  segs.forEach((s, i) => s.node.classList.toggle("reading", i === index));
  if (index >= segs.length) { speaking = -1; resumeAt = 0; updatePlayer(); return; }
  speaking = resumeAt = index;
  segs[index].node.scrollIntoView({ behavior: "smooth", block: "center" });
  const u = new SpeechSynthesisUtterance(segs[index].text);
  u.lang = "ja-JP";
  u.rate = speed;
  const ja = synth.getVoices().filter((v) => v.lang && v.lang.startsWith("ja"));
  if (ja.length) u.voice = ja.find((v) => /google/i.test(v.name)) || ja[0];
  const token = (speak.token = {});
  u.onend = () => { if (speak.token === token) speak(index + 1); };
  synth.speak(u);
  updatePlayer();
}
function pauseSpeech() {
  speak.token = null;
  if (synth) synth.cancel();
  speaking = -1;
  updatePlayer();
}
function stopSpeech() {
  if (speaking >= 0) pauseSpeech();
  resumeAt = 0;
  speechOnly = false;
}
$("play").addEventListener("click", () => {
  if (usesAudio()) {
    if (audio.paused) playAudio();
    else audio.pause();
  } else if (speaking >= 0) pauseSpeech();
  else {
    if (audio) audio.pause();
    speak(resumeAt);
  }
});
$("skip").addEventListener("click", () => jump(-15));
$("seek").addEventListener("change", () => {
  const ratio = $("seek").value / 1000;
  if (usesAudio()) audio.currentTime = ratio * (audio.duration || 0);
  else {
    const index = Math.min(segs.length - 1, Math.floor(ratio * segs.length));
    if (speaking >= 0) speak(index);
    else { resumeAt = index; updatePlayer(); }
  }
});
$("speed").addEventListener("click", () => {
  speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
  store.set("speed", speed);
  if (audio) audio.playbackRate = audio.defaultPlaybackRate = speed;
  if (speaking >= 0) speak(speaking);
  updatePlayer();
});

/* ── 通知と設定 ── */
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  if (current === "settings") render();
});
window.addEventListener("appinstalled", () => { installPrompt = null; if (current === "settings") render(); });

const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromBase64Url = (text) =>
  Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

// 通知を送るための鍵はこの端末で作る。秘密の鍵は「登録コード」に入れて GitHub に預けるだけで、ページには載らない
async function vapidKeys() {
  const saved = store.get("vapid", null);
  if (saved) return saved;
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const keys = {
    publicKey: toBase64Url(await crypto.subtle.exportKey("raw", pair.publicKey)),
    privateKey: (await crypto.subtle.exportKey("jwk", pair.privateKey)).d,
  };
  store.set("vapid", keys);
  return keys;
}
async function currentSubscription() {
  if (!canPush()) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return registration ? registration.pushManager.getSubscription() : null;
}
async function turnOnPush() {
  try {
    if ((await Notification.requestPermission()) !== "granted") { toast("通知が許可されていません"); return render(); }
    const registration = await navigator.serviceWorker.ready;
    const old = await registration.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    const vapid = await vapidKeys();
    await registration.pushManager.subscribe({
      userVisibleOnly: true, applicationServerKey: fromBase64Url(vapid.publicKey),
    });
  } catch {
    toast("通知を設定できませんでした");
  }
  render();
}
// iPhone は、押してから間が空くとコピーを拒む。待つ処理をはさまずに書き込む
async function copyCode(subscription) {
  const { endpoint, keys } = subscription.toJSON();
  try {
    await navigator.clipboard.writeText(JSON.stringify({ endpoint, keys, vapid: store.get("vapid", null) }));
    store.set("registered", endpoint);
    toast("登録コードをコピーしました");
  } catch { toast("コピーできませんでした"); }
}
// 端末側で通知の登録が消えたり変わったりすると届かなくなる。開いたときに気づけるようにする
async function warnIfPushLost() {
  const registered = store.get("registered", null);
  if (!registered) return;
  const subscription = await currentSubscription().catch(() => null);
  if (current !== "today" || (subscription && subscription.endpoint === registered)) return;
  view.prepend(el("div", { class: "notice" }, "この端末の通知の登録が切れています。",
    el("button", { onclick: () => go("settings") }, "設定で登録し直す")));
}

async function renderSettings() {
  $("title").textContent = "設定";
  view.replaceChildren();
  const subscription = await currentSubscription().catch(() => null);
  if (current !== "settings") return;
  const nodes = [];

  if (!isInstalled()) {
    nodes.push(el("h2", {}, "ホーム画面に追加"));
    if (installPrompt) {
      nodes.push(el("p", {}, "アプリとして開けるようになります。"),
        el("button", { class: "primary", onclick: () => installPrompt.prompt() }, "ホーム画面に追加"));
    } else {
      nodes.push(el("p", {}, isApple
        ? "Safari の共有ボタンから「ホーム画面に追加」を選んでください。追加したアイコンから開くと、通知を設定できます。"
        : "Chrome 右上のメニューから「ホーム画面に追加」または「アプリをインストール」を選んでください。"));
    }
  }

  nodes.push(el("h2", {}, "朝の通知"));
  if (!canPush()) {
    nodes.push(el("p", {}, isApple && !isInstalled()
      ? "先にホーム画面に追加し、そのアイコンから開いてください。"
      : "このブラウザは通知に対応していません。Chrome で開いてください。"));
  } else if (Notification.permission === "denied") {
    nodes.push(el("p", {}, "通知が止められています。端末の設定で、このアプリ（または Chrome のこのサイト）の通知を許可してください。"));
  } else if (!subscription || !store.get("vapid", null)) {
    nodes.push(el("p", {}, "オンにすると、ニュースができた時点でこの端末に知らせます。"),
      el("button", { class: "primary", onclick: turnOnPush }, "通知をオンにする"));
  } else {
    nodes.push(
      el("p", {}, store.get("registered", null) === subscription.endpoint
        ? "この端末の登録コードはコピー済みです。GitHub への登録がまだなら、続きから進めてください。"
        : "この端末で通知を受け取れます。最初の1回だけ、次の登録が必要です。"),
      el("ol", { class: "steps" },
        el("li", {}, "この端末の登録コードをコピーします。", el("br"),
          el("button", { class: "primary", onclick: () => copyCode(subscription) }, "登録コードをコピー")),
        el("li", {}, "GitHub の登録画面を開きます。", el("br"),
          el("a", { class: "primary", href: `${config.repoUrl}/settings/secrets/actions/new`, target: "_blank", rel: "noopener" }, "GitHub を開く")),
        el("li", {}, "Name に ", el("code", {}, "PUSH_TARGETS"), " と入れ、Secret に貼り付けて「Add secret」を押します。")),
      el("p", { class: "hint" }, "登録が済むと、翌朝から LINE ではなくこのアプリに届きます。アプリに送れなかった日だけ LINE に届きます。登録コードは、ほかの人やチャットに送らないでください。"),
      el("p", { class: "hint" }, "2台目は、Name を ", el("code", {}, "PUSH_TARGETS_2"), " にして同じように登録します。"));
  }
  view.replaceChildren(...nodes);
}

/* ── 読み込み ── */
const load = (file) => fetch(file, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
async function refresh() {
  loadedAt = Date.now();
  const [today, archive, settings] = await Promise.allSettled([load("brief.json"), load("archive.json"), load("config.json")]);
  if (settings.status === "fulfilled") config = settings.value;
  const before = brief && brief.generatedAt;
  if (today.status === "fulfilled") brief = today.value;
  if (archive.status === "fulfilled") days = archive.value.days;
  setupAudio();
  if (before === (brief && brief.generatedAt) && before) return;
  // 読んでいる途中の画面は作り直さない
  if (current === "today") stopSpeech();
  if (current === "today" || (current === "past" && !query)) render();
}
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => {
    if (e.data === "refresh") { go("today"); refresh(); }
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - loadedAt > 10 * 60_000) refresh();
});
for (const tab of $("tabs").children) if (tab.dataset.view === "today") tab.setAttribute("aria-current", "page");
refresh();
