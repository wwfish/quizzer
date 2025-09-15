/* ============================================================================
   Quiz app — Fast CSV pairs (first sheet) + pubHTML "info" tab (background)
============================================================================ */

/* ====== CONFIG ====== */
const DEFAULT_PUBHTML_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vThBWT_1KwDvuQr8VFbiQn_-FuAE9q33jN48op90E-nbR7r8TJx93FVk_Bg3USsGps_JeLDcmI8NEyz/pubhtml";

const SCRIPT_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxt-WHWBBvhajtBo9FcsOOVLkMwU1gNC0YfrZqLjHesZFE8Vx-a-5fjMDdwwDE6qfY93Q/exec";

/* ====== DIAGNOSTICS ====== */
window.addEventListener("error", (e) => {
  console.error("[quiz] runtime error:", e.error || e.message, e.filename, e.lineno);
});

/* ====== HELPERS (declare BEFORE state) ====== */
const todayKey = () => new Date().toISOString().slice(0, 10);
function localDateYMD() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function seededShuffle(arr, seed) {
  const a = Array.isArray(arr) ? arr.slice() : [];
  const r = mulberry32(seed >>> 0);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function hashStr(s) {
  s = String(s);
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h);
}
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const toStr = (v) => (v == null ? "" : String(v));
const idx = (n) => Array.from({ length: Math.max(0, Math.min(100000, Math.floor(Number(n) || 0))) }, (_, i) => i);
function tenFalse() { return Array.from({ length: 10 }, () => false); } // HOISTED

const isMobile = () =>
  (typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) ||
  (typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches);

const ls = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  remove(k) { try { localStorage.removeItem(k); } catch {} },
};

/* ====== STATE & DATA ====== */
let DATA = [];
let INFO_ROWS_CACHE = new Map();
let CURRENT_SOURCE_PUBHTML = "";
let recentSets = [];

const state = {
  mode: "mcq",
  swap: false,
  daily: [],
  i: 0,
  history: [],
  finished: false,
  hints: tenFalse(),
  retrySalt: 0,
};

/* Demo fallback */
const DEMO_DATA = (() => {
  const a = [];
  for (let i = 0; i < 200; i++) a.push({ prompt: `Word ${i + 1}`, answer: `Meaning ${i + 1}` });
  return a;
})();

/* ====== VIEWPORT / KEYBOARD ====== */
function setVHVar() {
  const h = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  document.documentElement.style.setProperty("--app-vh", `${h}px`);
}
function updateKeyboardUI() {
  let keyboardOpen = false;
  try {
    if ("visualViewport" in window) {
      const vv = window.visualViewport;
      const delta = window.innerHeight - vv.height;
      keyboardOpen = delta > 120;
    }
  } catch {}
  const forceCompact = state.mode === "type" && isMobile();
  document.documentElement.classList.toggle("keyboard-open", forceCompact || keyboardOpen);
  setVHVar();
}
if ("visualViewport" in window) {
  window.visualViewport.addEventListener("resize", updateKeyboardUI);
  window.visualViewport.addEventListener("scroll", updateKeyboardUI);
}
window.addEventListener("resize", setVHVar);
window.addEventListener("orientationchange", updateKeyboardUI);

/* ====== TOUCH HOVER FIX ====== */
(function enableNoHoverFlag() {
  const root = document.documentElement;
  const setNoHover = () => root.classList.add("no-hover");
  const maybeRemoveNoHover = (e) => {
    if (e.key === "Tab" || e.key.startsWith("Arrow")) root.classList.remove("no-hover");
  };
  window.addEventListener("touchstart", setNoHover, { passive: true, once: true });
  window.addEventListener("keydown", maybeRemoveNoHover, { passive: true });
})();

/* ====== BRAND ====== */
function getBrandEl() {
  return document.querySelector(".brand") || document.getElementById("brand") || document.querySelector("[data-brand]");
}
function setBrandTitle(title) {
  const el = getBrandEl();
  if (!el) { console.warn("[brand] element not found"); return; }
  let t = el.querySelector(".title");
  if (!t) {
    t = document.createElement("span");
    t.className = "title";
    el.appendChild(t);
  }
  t.textContent = title || "Quiz";
}

/* ====== PUBHTML / CSV helpers ====== */
function extractPubId(url) {
  const m = String(url || "").match(/\/spreadsheets\/d\/e\/([^/]+)/);
  return m ? m[1] : "";
}
function extractDocId(url) {
  const m = String(url || "").match(/\/spreadsheets\/d\/(?!e\/)([a-zA-Z0-9-_]+)/);
  return m ? m[1] : "";
}
function normalizeToPubHtml(src) {
  const s = toStr(src).trim();
  if (!s) return "";
  if (/\/pubhtml(\?|#|$)/.test(s)) return s.split("#")[0];
  const pubId = extractPubId(s);
  if (pubId) return `https://docs.google.com/spreadsheets/d/e/${pubId}/pubhtml`;
  const docId = extractDocId(s);
  if (docId) return `https://docs.google.com/spreadsheets/d/${docId}/pubhtml`;
  return s;
}
async function fetchPubHtml(url, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal, mode: "cors" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally { clearTimeout(t); }
}
function parseSheetItemsFromPubHtml(html) {
  const out = [];
  const s = String(html || "");
  const re = /items\.push\(\{\s*name:\s*"([^"]+)"\s*,\s*pageUrl:\s*"([^"]+)"\s*,\s*gid:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const name = m[1];
    let rawUrl = m[2];
    const gid = m[3];
    rawUrl = rawUrl.replace(/\\\//g, "/").replace(/\\x3d/g, "=").replace(/\\x26/g, "&");
    const pageUrl = rawUrl.startsWith("http") ? rawUrl : `https://docs.google.com${rawUrl.startsWith("/") ? "" : "/"}${rawUrl}`;
    out.push({ name, gid, pageUrl });
  }
  return out;
}
function buildPublishedCsvUrl(pubId, gid) {
  return `https://docs.google.com/spreadsheets/d/e/${pubId}/pub?gid=${gid}&single=true&output=csv`;
}
function parseCSVRows(text) {
  const out = [];
  let i = 0, s = String(text || "");
  let row = [], cell = "", inQ = false;
  function pushCell() { row.push(cell); cell = ""; }
  function pushRow() { out.push(row.slice()); row.length = 0; }
  while (i < s.length) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQ = false; i++; continue;
      } else { cell += ch; i++; continue; }
    }
    if (ch === '"') { inQ = true; i++; continue; }
    if (ch === ",") { pushCell(); i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") { pushCell(); pushRow(); i++; continue; }
    cell += ch; i++;
  }
  pushCell();
  if (row.length) pushRow();
  return out;
}
function tidyPairsAB(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const a = toStr(rows[i][0] || "").trim();
    const b = toStr(rows[i][1] || "").trim();
    if (!a || !b) continue;
    out.push({ prompt: a, answer: b });
  }
  if (out.length) {
    const a0 = out[0].prompt.toLowerCase(), b0 = out[0].answer.toLowerCase();
    if ((a0.includes("language") || a0.includes("word")) || b0.includes("english")) out.shift();
  }
  return out;
}
function parseCellsFromRow(trHtml) {
  const cells = [];
  const cellRe = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
  let c;
  while ((c = cellRe.exec(trHtml)) !== null) {
    cells.push(
      String(c[1] || "")
        .replace(/<[^>]*>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .trim()
    );
  }
  return cells;
}
function isPureRowNumber(s) { return /^[0-9]+$/.test(String(s || "").trim()); }
function parseFirstColumnFromSheetHtml(html) {
  const out = [];
  const body = (String(html || "").match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i) || [null, html])[1] || html;
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(body)) !== null) {
    const cells = parseCellsFromRow(tr[1] || "");
    if (!cells.length) continue;
    if (isPureRowNumber(cells[0]) && cells.length >= 2) {
      if (cells[1]) out.push(cells[1]);
    } else if (cells[0]) {
      out.push(cells[0]);
    }
  }
  if (out.length && /^info\s*$/i.test(out[0])) out.shift();
  return out;
}

/* ====== LOADERS ====== */
async function loadQuizPairsAndBrand(pubhtmlRoot) {
  const normRoot = normalizeToPubHtml(pubhtmlRoot);
  const pubId = extractPubId(normRoot);
  if (!pubId) throw new Error("Not a published sheet (no /d/e/<pubId>/).");

  const rootHtml = await fetchPubHtml(`https://docs.google.com/spreadsheets/d/e/${pubId}/pubhtml`);
  const items = parseSheetItemsFromPubHtml(rootHtml);
  if (!items.length) throw new Error("Couldn’t parse sheet tabs.");

  const first = items[0];
  const firstGid = first.gid || "0";
  const brandName = first.name || "Quiz";

  const csvUrl = buildPublishedCsvUrl(pubId, firstGid);
  const csv = await fetch(csvUrl, { cache: "no-store", mode: "cors" });
  if (!csv.ok) throw new Error(`CSV HTTP ${csv.status}`);
  const csvText = await csv.text();
  const rows = parseCSVRows(csvText);
  const pairs = tidyPairsAB(rows);

  return { pairs, brandName, items, pubId };
}

async function ensureInfoForSource(pubhtmlRoot) {
  const normRoot = normalizeToPubHtml(pubhtmlRoot);
  if (INFO_ROWS_CACHE.has(normRoot)) return INFO_ROWS_CACHE.get(normRoot);

  const pubId = extractPubId(normRoot);
  if (!pubId) { INFO_ROWS_CACHE.set(normRoot, []); return []; }

  try {
    const rootHtml = await fetchPubHtml(`https://docs.google.com/spreadsheets/d/e/${pubId}/pubhtml`);
    const items = parseSheetItemsFromPubHtml(rootHtml);
    const infoItem = items.find((it) => String(it.name || "").toLowerCase().trim() === "info");
    if (!infoItem) { INFO_ROWS_CACHE.set(normRoot, []); return []; }

    let infoHtml = "";
    try {
      infoHtml = await fetchPubHtml(infoItem.pageUrl);
    } catch {
      infoHtml = await fetchPubHtml(
        `https://docs.google.com/spreadsheets/d/e/${pubId}/pubhtml?gid=${infoItem.gid}&single=true&chrome=false`
      );
    }
    const rows = parseFirstColumnFromSheetHtml(infoHtml);
    INFO_ROWS_CACHE.set(normRoot, rows);
    return rows;
  } catch (e) {
    console.warn("[info] background load failed:", e?.message || e);
    INFO_ROWS_CACHE.set(normRoot, []);
    return [];
  }
}
function pickRandomInfo(pubhtmlRoot) {
  const rows = INFO_ROWS_CACHE.get(normalizeToPubHtml(pubhtmlRoot)) || [];
  if (!rows.length) return "";
  const i = Math.floor(Math.random() * rows.length);
  return toStr(rows[i]);
}

/* ====== SAVE / LOAD TODAY ====== */
function loadToday() {
  const k = `dailyQuiz_${todayKey()}`;
  try { const r = ls.get(k); return r ? JSON.parse(r) : null; } catch { return null; }
}
function saveToday() { try { ls.set(`dailyQuiz_${todayKey()}`, JSON.stringify(state)); } catch {} }
function safePickDaily() {
  try {
    const n = Array.isArray(DATA) ? DATA.length : 0;
    if (n < 1) return [];
    const base = idx(Math.min(n, 100000));
    const seed = hashStr(todayKey());
    return seededShuffle(base, seed).slice(0, Math.min(10, n));
  } catch (e) {
    console.warn("[pickDaily] failed:", e?.message || e);
    return idx(Math.min(10, Array.isArray(DATA) ? DATA.length : 0));
  }
}

/* ====== DOM REFS ====== */
const refs = {
  appRoot: $("#app"),
  dateLabel: $("#dateLabel"),     // we won't set this anymore (removes date from header)
  progress: $("#progress"),
  prompt: $("#prompt"),
  choices: $("#choices"),
  typewrap: $("#typewrap"),
  typed: $("#typed"),
  check: $("#check"),
  hintBtn: $("#hintBtn"),
  swapToggle: $("#swapToggle"),
  card: $("#card"),
  cardBody: $("#cardBody"),
  resultOverlay: $("#resultOverlay"),
  score: $("#score"),
  summary: $("#summary"),
  resultsList: $("#resultsList"),
  closeOverlay: $("#closeOverlay"),
  retry: $("#retry"),
  shuffle: $("#shuffle"),
  modeMcq: $("#modeMcq"),
  modeType: $("#modeType"),
  clearDay: $("#clearDay"),
  dataBtn: $("#dataBtn"),
  dataOverlay: $("#dataOverlay"),
  closeDataOverlay: $("#closeDataOverlay"),
  dataUrl: $("#dataUrl"),
  loadDataBtn: $("#loadDataBtn"),
  cancelDataBtn: $("#cancelDataBtn"),
  dataStatus: $("#dataStatus"),
  submitEmail: $("#submitEmail"),
  submitResults: $("#submitResults"),
  submitStatus: $("#submitStatus"),
};

function showLoading(msg) { if (refs.prompt) refs.prompt.textContent = msg; }
function showInlineStatus(msg) { if (refs.dataStatus) refs.dataStatus.textContent = msg; }

/* ====== UI FX ====== */
function triggerShake() {
  refs.cardBody?.classList.remove("shake");
  requestAnimationFrame(() => {
    refs.cardBody?.classList.add("shake");
    setTimeout(() => refs.cardBody?.classList.remove("shake"), 320);
  });
}

/* ====== CLASSIFICATION ====== */
function classifyQuestion(rec, hintFlag = false) {
  if (!rec) return hintFlag ? "fixed" : "na";
  const attempts = rec.attempts || 0;
  const hintUsed = rec.hintUsed || hintFlag;
  if (rec.correct && attempts <= 1 && !hintUsed) return "ok";
  if (attempts === 2 || hintUsed) return "fixed";
  if (attempts > 2) return "bad";
  return "na";
}

/* ====== MODE / SWAP ====== */
function blurIfChoiceFocused() {
  const ae = document.activeElement;
  if (ae && ae.classList && ae.classList.contains("choice")) { try { ae.blur(); } catch {} }
}
function setMode(m) {
  state.mode = m;
  refs.modeMcq?.setAttribute("aria-pressed", m === "mcq");
  refs.modeType?.setAttribute("aria-pressed", m === "type");
  if (refs.typewrap) refs.typewrap.hidden = m !== "type";
  updateHintButtonState();
  saveToday();
  renderItem();
  updateKeyboardUI();
}
function setSwap(t) {
  state.swap = t;
  refs.swapToggle?.setAttribute("aria-pressed", String(t));
  saveToday();
  renderItem();
}

/* ====== PROGRESS ====== */
function renderProgress() {
  if (!refs.progress) return;
  refs.progress.innerHTML = "";
  for (let k = 0; k < 10; k++) {
    const btn = document.createElement("button");
    let cls = "dot";
    const rec = state.history[k] || null;
    const cat = classifyQuestion(rec, state.hints[k]);
    if (cat === "ok") cls += " ok";
    else if (cat === "fixed") cls += " fixed";
    else if (cat === "bad") cls += " bad";
    if (k === state.i) cls += " active";
    btn.className = cls;
    btn.type = "button";
    btn.title = `Question ${k + 1}`;
    btn.addEventListener("click", () => { gotoQuestion(k, k > state.i ? "forward" : "back"); });
    refs.progress.appendChild(btn);
  }
}
function gotoQuestion(k, dir = "forward") {
  if (k < 0 || k > 9 || k === state.i) return;
  animateTransition(() => { state.i = k; saveToday(); renderItem(); }, dir);
}

/* ====== ITEMS & CHOICES ====== */
function itemText(idxVal) {
  const it = DATA[idxVal] || { prompt: "", answer: "" };
  return { prompt: state.swap ? it.answer : it.prompt, answer: state.swap ? it.prompt : it.answer };
}
function basePair(idxVal) {
  const it = DATA[idxVal] || { prompt: "", answer: "" };
  return { word: it.prompt, meaning: it.answer };
}
function buildChoices(idxVal) {
  const pool = idx(Array.isArray(DATA) ? DATA.length : 0).filter((i) => i !== idxVal);
  const seed = hashStr(todayKey() + "#" + idxVal + "#" + (state.retrySalt || 0));
  const picks = seededShuffle(pool, seed).slice(0, 3);
  const opts = [idxVal, ...picks];
  const shuffled = seededShuffle(opts, seed + 7);
  return shuffled.map((ii) => ({ idx: ii, label: itemText(ii).answer }));
}
function clampChoiceLabels() {
  const els = refs.choices?.querySelectorAll(".label-clamp");
  if (!els || !els.length) return;
  els.forEach((el) => {
    const parent = el.closest(".choice");
    if (!parent) return;
    let fs = 1.05;
    const maxPass = 5;
    let pass = 0;
    while (pass < maxPass && parent.scrollHeight > parent.clientHeight + 2) {
      fs -= 0.12;
      el.style.fontSize = `${Math.max(0.72, fs)}rem`;
      pass++;
    }
    el.style.wordBreak = "break-word";
  });
}
function rebuildChoicesUI(idxVal, rec) {
  if (!refs.choices) return;
  const options = buildChoices(idxVal);
  const correctLabel = itemText(idxVal).answer;
  refs.choices.innerHTML = "";

  options.forEach((o) => {
    const b = document.createElement("button");
    b.className = "choice slide in-active";
    b.innerHTML = `<span class="label label-clamp">${esc(o.label)}</span>`;
    b.dataset.choiceIdx = String(o.idx);

    if (rec && rec.user && rec.user === o.label) {
      b.classList.add("chosen", rec.correct ? "correct" : "wrong");
      if (!rec.correct) b.classList.add("eliminated");
    }
    if (rec && rec.correct && correctLabel === o.label) b.classList.add("chosen", "correct");

    b.addEventListener("click", () => {
      if (state.mode === "type") return;
      if (b.classList.contains("eliminated")) return;
      const ok = o.idx === idxVal;
      markAnswer(ok, o.label);
      b.classList.add(ok ? "correct" : "wrong", "chosen");
      setTimeout(() => { try { b.blur(); } catch {} }, 0);
      if (!ok) { b.classList.add("eliminated"); renderProgress(); triggerShake(); }
      else { setTimeout(() => next(), 220); }
    });
    refs.choices.appendChild(b);
  });

  const isType = state.mode === "type";
  if (isType) refs.choices.classList.toggle("blurred", !(rec && rec.correct));
  else refs.choices.classList.remove("blurred");

  clampChoiceLabels();
}

/* ====== RENDER ====== */
function renderItem() {
  if (!Array.isArray(DATA)) DATA = [];
  if (refs.card) refs.card.style.boxShadow = "";
  blurIfChoiceFocused();
  refs.cardBody?.classList.remove("slide", "out-left", "out-right", "in-left", "in-right", "in-active");

  if (state.daily.length < 10) {
    showLoading("Add at least 10 rows in your sheet to start.");
    if (refs.choices) refs.choices.innerHTML = "";
    if (refs.typewrap) refs.typewrap.hidden = true;
    return;
  }
  if (state.i >= 10) return showResult();

  renderProgress();

  const idxVal = state.daily[state.i], txt = itemText(idxVal), rec = state.history[state.i] || null;
  if (refs.prompt) refs.prompt.textContent = txt.prompt;
  updateHintButtonState();
  rebuildChoicesUI(idxVal, rec);

  if (state.mode === "type") {
    if (refs.typewrap) refs.typewrap.hidden = false;
    if (refs.typed) {
      refs.typed.value = "";
      if (state.hints[state.i]) applyHintType();
      try { refs.typed.focus({ preventScroll: true }); } catch { refs.typed.focus(); }
    }
    refs.appRoot?.scrollIntoView({ block: "start", behavior: "auto" });
  } else {
    if (refs.typewrap) refs.typewrap.hidden = true;
  }
  updateKeyboardUI();
}

/* ====== ANSWERS ====== */
function markAnswer(ok, user) {
  const q = state.i, idxVal = state.daily[q], prev = state.history[q] || null;
  const attempts = (prev?.attempts || 0) + 1;
  const everWrong = prev ? prev.everWrong || !ok : !ok;
  const hintUsed = (prev?.hintUsed || state.hints[q]) ? true : false;

  state.history[q] = {
    ...(prev || {}),
    idx: idxVal,
    correct: !!ok,
    user: toStr(user),
    everWrong,
    attempts,
    hintUsed,
  };
  saveToday();

  if (refs.card) {
    const color = ok ? "var(--ok)" : "var(--bad)";
    const prevShadow = refs.card.style.boxShadow;
    refs.card.style.boxShadow = `0 0 0 3px ${color}, var(--shadow-card)`;
    setTimeout(() => { refs.card.style.boxShadow = prevShadow || ""; }, 300);
  }

  renderProgress();
}

/* ====== TRANSITIONS ====== */
function animateTransition(fn, dir = "forward") {
  const out = dir === "forward" ? "out-left" : "out-right", inf = dir === "forward" ? "in-right" : "in-left";
  refs.cardBody?.classList.add("slide", out);
  setTimeout(() => {
    refs.cardBody?.classList.remove(out);
    fn(); blurIfChoiceFocused(); refs.cardBody?.classList.add(inf);
    requestAnimationFrame(() => {
      refs.cardBody?.classList.add("in-active");
      setTimeout(() => { refs.cardBody?.classList.remove("slide", "in-active", inf); }, 280);
    });
  }, 180);
}
function next() { if (state.i < 9) animateTransition(() => { state.i++; saveToday(); renderItem(); }, "forward"); else showResult(); }
function prev() { if (state.i > 0) animateTransition(() => { state.i--; saveToday(); renderItem(); }, "back"); }

/* ====== RESULTS OVERLAY ====== */
function showResult() {
  state.finished = true; saveToday();

  let greens = 0;
  for (let k = 0; k < 10; k++) {
    const rec = state.history[k] || null;
    if (classifyQuestion(rec, state.hints[k]) === "ok") greens++;
  }
  if (refs.score) refs.score.textContent = `${greens}/10 correct`;

  const info = pickRandomInfo(CURRENT_SOURCE_PUBHTML);
  if (refs.summary) refs.summary.textContent = info || "Nice work — check your selections below.";

  if (refs.resultsList) refs.resultsList.innerHTML = "";
  state.daily.forEach((idxVal, k) => {
    const rec = state.history[k] || { user: "" };
    const base = basePair(idxVal);
    const cat = classifyQuestion(rec, state.hints[k]);
    let chipClass = "", label = "";
    if (rec.user) {
      if (cat === "ok") { chipClass = "ok"; label = "Correct (first try)"; }
      else if (cat === "fixed") { chipClass = "fixed"; label = "Corrected / Hint"; }
      else if (cat === "bad") { chipClass = "bad"; label = "Incorrect"; }
    }
    const selected = rec.user
      ? `<span class="chip ${chipClass}" title="${label}" aria-label="${label}">${esc(rec.user)}</span>`
      : "—";
    const row = document.createElement("div");
    row.className = "rt-row";
    row.innerHTML = `<div>${esc(base.word)}</div><div>${esc(base.meaning)}</div><div>${selected}</div>`;
    refs.resultsList?.appendChild(row);
  });

  if (refs.resultOverlay) refs.resultOverlay.hidden = false;
}

/* ====== RESET / NEW TEN / CLEAR ====== */
function resetToday(newSet = null) {
  state.i = 0; state.history = []; state.finished = false; state.hints = tenFalse(); state.retrySalt = 0;
  state.daily = newSet ?? safePickDaily();
  saveToday();
  if (refs.resultOverlay) refs.resultOverlay.hidden = true;
  renderItem();
}
function pickNewTenDifferent() {
  const n = Array.isArray(DATA) ? DATA.length : 0;
  if (n < 10) return state.daily || [];
  const recent = new Set(recentSets);
  const maxTries = 60; let tries = 0, set = [];
  while (tries < maxTries) {
    const seed = (Math.random() * 0xffffffff) >>> 0;
    const shuffled = seededShuffle(idx(n), seed);
    set = shuffled.slice(0, 10);
    const key = set.join(",");
    if (!recent.has(key)) {
      recentSets.unshift(key);
      if (recentSets.length > 12) recentSets.length = 12;
      return set;
    }
    tries++;
  }
  return set;
}
function newTen() {
  if (!Array.isArray(DATA) || DATA.length < 10) return;
  state.i = 0; state.history = []; state.hints = tenFalse(); state.finished = false; state.retrySalt = 0;
  state.daily = pickNewTenDifferent();
  saveToday();
  renderItem();
}
async function clearAll() {
  if (refs.resultOverlay) refs.resultOverlay.hidden = true;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith("dailyQuiz_") || k === "pubSourceURL" || k === "tsvSourceURL") {
        localStorage.removeItem(k); i--;
      }
    }
  } catch {}

  recentSets = [];
  state.mode = "mcq"; state.swap = false; state.finished = false; state.history = [];
  state.hints = tenFalse(); state.i = 0; state.retrySalt = 0;

  const defaultPub = normalizeToPubHtml(DEFAULT_PUBHTML_URL);
  CURRENT_SOURCE_PUBHTML = defaultPub;

  setBrandTitle("Loading…"); showLoading("Loading word list…");

  try {
    const { pairs, brandName } = await loadQuizPairsAndBrand(defaultPub);
    setBrandTitle(brandName); DATA = pairs;
  } catch (e) {
    console.warn("[clear] default load failed → DEMO:", e?.message || e);
    setBrandTitle("Quiz"); DATA = DEMO_DATA;
  }

  ensureInfoForSource(defaultPub).catch(() => {});
  state.daily = pickNewTenDifferent();
  saveToday();
  setMode("mcq");
}

/* ====== HINTS ====== */
function updateHintButtonState() {
  const used = !!state.hints[state.i];
  if (refs.hintBtn) { refs.hintBtn.disabled = used; refs.hintBtn.title = used ? "Hint already used" : "Hint"; }
}
function applyHintMCQ() {
  const idxVal = state.daily[state.i], correct = itemText(idxVal).answer;
  const btns = [...(refs.choices?.querySelectorAll(".choice") || [])];
  const wrong = btns.filter((b) => b.textContent !== correct && !b.classList.contains("eliminated"));
  if (wrong.length <= 1) return;
  const seed = hashStr(todayKey() + "::hint::" + state.i + "#" + (state.retrySalt || 0));
  const selected = seededShuffle(wrong, seed).slice(0, 2);
  selected.forEach((b) => b.classList.add("eliminated"));
}
function applyHintType() {
  const idxVal = state.daily[state.i], txt = itemText(idxVal);
  if (refs.typed && !refs.typed.value) refs.typed.value = toStr(txt.answer).slice(0, 2);
}
function useHint() {
  if (state.hints[state.i]) return;
  if (state.mode === "mcq") applyHintMCQ(); else applyHintType();
  state.hints[state.i] = true;

  const q = state.i, idxVal = state.daily[q], prev = state.history[q] || null;
  state.history[q] = prev
    ? { ...prev, idx: idxVal, hintUsed: true, attempts: prev.attempts || 0 }
    : { idx: idxVal, correct: false, user: "", everWrong: false, attempts: 0, hintUsed: true };

  saveToday(); updateHintButtonState(); renderProgress();
}

/* ====== SUBMIT RESULTS ====== */
function isValidEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }
function buildPerQString() {
  let out = "";
  for (let k = 0; k < 10; k++) {
    const rec = state.history[k] || null;
    const cat = classifyQuestion(rec, state.hints[k]);
    out += cat === "ok" ? "C" : "I";
  }
  return out;
}
function buildDetailCells() {
  const safe = (s) => (s == null ? "" : String(s)).replace(/\r?\n/g, " ").trim();
  const out = [];
  for (let k = 0; k < 10; k++) {
    const idxVal = state.daily[k], rec = state.history[k] || {}, base = basePair(idxVal);
    const cat = classifyQuestion(rec, state.hints[k]); const mark = cat === "ok" ? "G" : "P";
    const selection = safe(rec.user || "");
    out.push([selection, safe(base.word), safe(base.meaning), mark].join(" | "));
  }
  return out;
}
async function submitResults() {
  const email = toStr(refs.submitEmail?.value).trim();
  if (!email) { if (refs.submitStatus) refs.submitStatus.textContent = "Please enter your email."; return; }
  if (!isValidEmail(email)) { if (refs.submitStatus) refs.submitStatus.textContent = "That email doesn’t look valid."; return; }
  const date = localDateYMD(), perQ = buildPerQString();
  let totalCorrect = 0; for (let i = 0; i < perQ.length; i++) if (perQ[i] === "C") totalCorrect++;
  const cells = buildDetailCells();
  const body = new URLSearchParams({ userId: email, date, perQ, totalCorrect: String(totalCorrect) });
  cells.forEach((c, i) => body.append(`q${i + 1}`, c));
  if (refs.submitResults) refs.submitResults.disabled = true;
  if (refs.submitStatus) refs.submitStatus.textContent = "Submitting…";
  try {
    const res = await fetch(SCRIPT_ENDPOINT, { method: "POST", body });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (refs.submitStatus) refs.submitStatus.textContent = "Submitted ✔";
  } catch (err) {
    if (refs.submitStatus) refs.submitStatus.textContent = `Failed to submit: ${err.message}`;
  } finally {
    if (refs.submitResults) refs.submitResults.disabled = false;
  }
}

/* ====== WIRE UP ====== */
refs.modeMcq?.addEventListener("click", () => setMode("mcq"));
refs.modeType?.addEventListener("click", () => setMode("type"));
refs.swapToggle?.addEventListener("click", () => {
  const p = refs.swapToggle.getAttribute("aria-pressed") === "true";
  setSwap(!p);
});
refs.hintBtn?.addEventListener("click", useHint);

// Retry reshuffles options
refs.retry?.addEventListener("click", () => {
  state.i = 0; state.history = []; state.hints = tenFalse(); state.finished = false;
  state.retrySalt = (state.retrySalt || 0) + 1;
  saveToday(); renderItem();
});

// New 10 always fresh
refs.shuffle?.addEventListener("click", newTen);

// Clear all (fast)
refs.clearDay?.addEventListener("click", clearAll);

// Type mode check
refs.check?.addEventListener("click", () => {
  const idxVal = state.daily[state.i], txt = itemText(idxVal);
  const user = toStr(refs.typed?.value).trim(), answer = toStr(txt.answer);
  function near(a, b) {
    a = toStr(a); b = toStr(b);
    if (Math.abs(a.length - b.length) > 1) return false;
    if (a.length > 256 || b.length > 256) return false;
    const m = []; for (let j = 0; j <= b.length; j++) m.push(j);
    for (let i = 1; i <= a.length; i++) {
      const n = [i];
      for (let j = 1; j <= b.length; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        n[j] = Math.min(m[j] + 1, n[j - 1] + 1, m[j - 1] + cost);
      }
      for (let j = 0; j <= b.length; j++) m[j] = n[j];
    }
    return m[b.length] <= 1;
  }
  const ok = user.localeCompare(answer, undefined, { sensitivity: "base" }) === 0 || near(user, answer);
  markAnswer(ok, user);
  if (ok) { refs.choices?.classList.remove("blurred"); setTimeout(() => next(), 220); }
  else {
    if (refs.typed) {
      refs.typed.value = "";
      if (state.hints[state.i]) applyHintType();
      try { refs.typed.focus({ preventScroll: true }); } catch { refs.typed.focus(); }
    }
    refs.appRoot?.scrollIntoView({ block: "start", behavior: "auto" });
    triggerShake();
  }
});
refs.typed?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); refs.check?.click(); } });
refs.typed?.addEventListener("focus", updateKeyboardUI);
refs.typed?.addEventListener("blur", updateKeyboardUI);

// Overlay close
refs.closeOverlay?.addEventListener("click", () => { if (refs.resultOverlay) refs.resultOverlay.hidden = true; });

// Submit
refs.submitResults?.addEventListener("click", submitResults);

// Data overlay
refs.dataBtn?.addEventListener("click", () => {
  const existing = ls.get("pubSourceURL") || DEFAULT_PUBHTML_URL;
  if (refs.dataUrl) refs.dataUrl.value = existing;
  showInlineStatus("");
  if (refs.dataOverlay) refs.dataOverlay.hidden = false;
  refs.dataUrl?.focus();
});
refs.closeDataOverlay?.addEventListener("click", () => { if (refs.dataOverlay) refs.dataOverlay.hidden = true; });
refs.cancelDataBtn?.addEventListener("click", () => { if (refs.dataOverlay) refs.dataOverlay.hidden = true; });
refs.loadDataBtn?.addEventListener("click", async () => {
  const v = toStr(refs.dataUrl?.value).trim();
  if (!v) { showInlineStatus("Paste a Google Sheet link (we’ll use its published CSV)."); return; }
  showInlineStatus("Loading…");
  try {
    const pubhtml = normalizeToPubHtml(v);
    CURRENT_SOURCE_PUBHTML = pubhtml;

    const { pairs, brandName } = await loadQuizPairsAndBrand(pubhtml);
    if (!Array.isArray(pairs) || pairs.length < 10) { showInlineStatus("Need ≥ 10 rows (Language + English)."); return; }

    ls.set("pubSourceURL", pubhtml);
    DATA = pairs;
    setBrandTitle(brandName);

    recentSets = [];
    resetToday(pickNewTenDifferent());
    showInlineStatus(`Loaded ${pairs.length} rows.`);

    ensureInfoForSource(pubhtml).catch(() => {});
    setTimeout(() => { if (refs.dataOverlay) refs.dataOverlay.hidden = true; }, 350);
  } catch (err) {
    showInlineStatus(`Error: ${err.message}`);
  }
});

/* Swipe */
(function initSwipeWholeScreen() {
  let startX = 0, startY = 0, dx = 0, dy = 0, active = false;
  const th = 60, restr = 80;
  const ignore = (t) => t.closest && (t.closest("input,textarea,select") || t.closest(".typewrap"));
  const onStart = (e) => {
    const t = e.touches ? e.touches[0] : null, target = e.target;
    if (t) { if (ignore(target)) return; active = true; startX = t.clientX; startY = t.clientY; dx = 0; dy = 0; }
  };
  const onMove = (e) => { if (!active) return; const t = e.touches ? e.touches[0] : null; if (t) { dx = t.clientX - startX; dy = t.clientY - startY; } };
  const onEnd = () => { if (!active) return; active = false; const horiz = Math.abs(dx) >= th && Math.abs(dy) <= restr; if (!horiz) return; if (dx < 0) next(); else prev(); };
  refs.appRoot?.addEventListener("touchstart", onStart, { passive: true });
  refs.appRoot?.addEventListener("touchmove", onMove, { passive: true });
  refs.appRoot?.addEventListener("touchend", onEnd, { passive: true });
})();

/* ====== INIT ====== */
(async function init() {
  setVHVar();
  showLoading("Loading word list…");

  let sourceUrl = ls.get("pubSourceURL") || DEFAULT_PUBHTML_URL;
  CURRENT_SOURCE_PUBHTML = normalizeToPubHtml(sourceUrl);

  try {
    const { pairs, brandName } = await loadQuizPairsAndBrand(CURRENT_SOURCE_PUBHTML);
    DATA = pairs; setBrandTitle(brandName);
  } catch (e) {
    console.warn("[init] load failed → DEMO:", e?.message || e);
    DATA = DEMO_DATA; setBrandTitle("Quiz");
  }

  ensureInfoForSource(CURRENT_SOURCE_PUBHTML).catch(() => {});

  const saved = loadToday();
  if (saved && Array.isArray(saved.daily) && saved.daily.length === 10) {
    Object.assign(state, saved);
    if (!Array.isArray(state.hints) || state.hints.length !== 10) state.hints = tenFalse();
    const maxIdx = Math.max.apply(null, state.daily);
    if (!Number.isFinite(maxIdx) || maxIdx >= DATA.length) {
      state.daily = safePickDaily();
      state.i = 0; state.history = []; state.hints = tenFalse(); state.finished = false; state.retrySalt = 0; saveToday();
    }
    setMode(state.mode);
    if (state.finished) showResult();
  } else {
    state.daily = safePickDaily();
    state.i = 0; state.history = []; state.hints = tenFalse(); state.finished = false; state.retrySalt = 0; saveToday();
    setMode("mcq");
  }

  renderItem();
  updateKeyboardUI();
})();