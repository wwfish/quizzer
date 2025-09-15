/* ============================================================================
   QUIZ App — Fast CSV for quiz pairs + pubHTML(GAS) for "info" overlay text
   - First sheet (A,B) = quiz pairs via CSV (gviz), fallback GAS quizpairs
   - "info" sheet (col A) via GAS (pubHTML parsing), loaded in background
   - Results POST goes to your GAS endpoint
   - Retry Today reshuffles option order; New 10 gives a fresh set of 10
   - Clear wipes all localStorage & reloads default source
============================================================================ */

/* ===== CONFIG ===== */
const DEFAULT_SOURCE_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vThBWT_1KwDvuQr8VFbiQn_-FuAE9q33jN48op90E-nbR7r8TJx93FVk_Bg3USsGps_JeLDcmI8NEyz/pubhtml";

const SCRIPT_ENDPOINT =
  "https://script.google.com/macros/s/AKfycbxt-WHWBBvhajtBo9FcsOOVLkMwU1gNC0YfrZqLjHesZFE8Vx-a-5fjMDdwwDE6qfY93Q/exec";

/* ===== Diagnostics ===== */
window.addEventListener('error', (e)=>{
  console.error('[quiz] runtime error:', e.error || e.message, e.filename, e.lineno);
});

/* ===== Data ===== */
let DATA = []; // [{prompt, answer}]
let INFO_ROWS_CACHE = new Map(); // key: pubhtml → rows[]
let CURRENT_SOURCE_PUBHTML = '';

const DEMO_DATA = (() => {
  const a = [];
  for (let i = 0; i < 200; i++) a.push({ prompt: `Word ${i + 1}`, answer: `Meaning ${i + 1}` });
  return a;
})();

/* ===== Utils ===== */
const toStr = (v)=> v==null?'':String(v);
const esc = (s)=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const $ = (sel)=> document.querySelector(sel);

const todayKey = () => new Date().toISOString().slice(0, 10);
function localDateYMD(){ const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }

function mulberry32(a){return function(){let t=a+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296}}
function hashStr(s){ s=String(s); let h=0; for(let i=0;i<s.length;i++){ h=(h<<5)-h+s.charCodeAt(i); h|=0 } return Math.abs(h) }
function seededShuffle(arr, seed){ if(!Array.isArray(arr)) arr=[]; const r=mulberry32(seed|0); const a=arr.slice(); for(let i=a.length-1;i>0;i--){const j=Math.floor(r()*(i+1)); [a[i],a[j]]=[a[j],a[i]]} return a; }
function idx(n){ const nn = Number.isFinite(n) ? Math.max(0, Math.min(100000, Math.floor(n))) : 0; return Array.from({length: nn}, (_,i)=>i); }
const tenFalse = ()=> Array.from({length:10}, ()=>false);

const isMobile = () =>
  (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) ||
  (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches);

const ls = {
  get(k){ try{ return localStorage.getItem(k); } catch { return null; } },
  set(k,v){ try{ localStorage.setItem(k,v); } catch {} },
  remove(k){ try{ localStorage.removeItem(k); } catch {} },
  clear(){ try{ localStorage.clear(); } catch {} },
};

/* ===== Link helpers ===== */
function extractDocId(url){ const m=String(url||'').match(/\/spreadsheets\/d\/(?!e\/)([a-zA-Z0-9-_]+)/); return m?m[1]:''; }
function extractGid(url){
  const s = String(url||'');
  const mQ = s.match(/[?&]gid=(-?\d+)/);
  const mH = s.match(/#gid=(-?\d+)/);
  return (mQ && mQ[1]) || (mH && mH[1]) || '0';
}
function extractPubId(url){ const m=String(url||'').match(/\/spreadsheets\/d\/e\/([^\/]+)/); return m?m[1]:''; }
function normalizeToPubHtml(src){
  const s = toStr(src).trim();
  if (!s) return '';
  if (/\/pubhtml(\?|#|$)/.test(s)) return s;
  const pubId = extractPubId(s);
  const gid = extractGid(s);
  if (pubId) return `https://docs.google.com/spreadsheets/d/e/${pubId}/pubhtml?gid=${gid}`;
  const docId = extractDocId(s);
  if (docId) return `https://docs.google.com/spreadsheets/d/${docId}/pubhtml?gid=${gid}`;
  return s; // as-is
}

/* ===== Brand ===== */
function getBrandEl(){
  return document.querySelector('.brand') ||
         document.getElementById('brand') ||
         document.querySelector('[data-brand]');
}
function setBrandTitle(title){
  const el = getBrandEl();
  if (!el) { console.warn('[brand] element not found'); return; }
  let t = el.querySelector('.title');
  if (!t) { t = document.createElement('span'); t.className = 'title'; el.appendChild(t); }
  t.textContent = title || 'Quiz';
}

/* ===== GAS JSON helper ===== */
async function gsGetJSON(params){
  const bust = `_t=${Date.now()}`;
  const url   = `${SCRIPT_ENDPOINT}?${params}${params.includes('?') || params.includes('&') ? '&' : ''}${bust}`;
  const tryFetch = async (cred) => {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      mode: 'cors',
      credentials: cred, // 'omit' then 'include'
      redirect: 'follow',
      referrerPolicy: 'no-referrer'
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) {
      const txt = await res.text().catch(()=>'(unreadable)');
      throw new Error(`Non-JSON (${ct || 'unknown'}) → ${txt.slice(0,120)}`);
    }
    return res.json();
  };
  try { return await tryFetch('omit'); }
  catch (e1) { return tryFetch('include'); }
}

/* ===== CSV parsing (robust) ===== */
function parseCSVRows(text){
  const out = [];
  const s = String(text||'');
  let i = 0, cell = '', row = [], inQ = false;
  const pushCell = ()=>{ row.push(cell); cell=''; };
  const pushRow  = ()=>{ out.push(row.slice()); row.length=0; };
  while (i < s.length) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i+1] === '"') { cell+='"'; i+=2; continue; }
        inQ = false; i++; continue;
      } else { cell += ch; i++; continue; }
    }
    if (ch === '"') { inQ=true; i++; continue; }
    if (ch === ',') { pushCell(); i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { pushCell(); pushRow(); i++; continue; }
    cell += ch; i++;
  }
  pushCell(); if (row.length) pushRow();
  return out;
}
function rowsABtoItems(rows){
  const items = [];
  for (let i=0;i<rows.length;i++){
    const a = toStr(rows[i][0]||'').trim();
    const b = toStr(rows[i][1]||'').trim();
    if (!a || !b) continue;
    // Drop header if looks like "Language | English"
    if (i===0) {
      const al=a.toLowerCase(), bl=b.toLowerCase();
      if ((al.includes('language')||al.includes('word')) || bl.includes('english')) continue;
    }
    items.push({ prompt: a, answer: b });
  }
  return items;
}

/* ===== Fast path: CSV by docId & gid ===== */
function buildGVizCSV(docId, gid){
  return `https://docs.google.com/spreadsheets/d/${docId}/gviz/tq?gid=${gid}&tqx=out:csv`;
}
function buildExportCSV(docId, gid){
  return `https://docs.google.com/spreadsheets/d/${docId}/export?format=csv&gid=${gid}`;
}
async function fetchCSVItems(csvUrl, timeoutMs=12000){
  const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(), timeoutMs);
  try{
    const res = await fetch(csvUrl, { mode:'cors', cache:'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return rowsABtoItems(parseCSVRows(text));
  } finally { clearTimeout(t); }
}

/* ===== Info rows (via GAS, pubHTML) ===== */
function cacheInfoRows(key, rows){
  INFO_ROWS_CACHE.set(key, Array.isArray(rows)?rows:[]);
  return INFO_ROWS_CACHE.get(key);
}
async function ensureInfoForSource(pubhtmlUrl){
  if (INFO_ROWS_CACHE.has(pubhtmlUrl)) return INFO_ROWS_CACHE.get(pubhtmlUrl);
  try{
    const r = await gsGetJSON(`action=inforows&url=${encodeURIComponent(pubhtmlUrl)}`);
    const rows = Array.isArray(r && r.rows) ? r.rows : [];
    console.log('[info] rows via GAS/pubhtml:', rows.length);
    return cacheInfoRows(pubhtmlUrl, rows);
  }catch(e){
    console.warn('[info] fetch failed:', e?.message || e);
    return cacheInfoRows(pubhtmlUrl, []);
  }
}
function pickRandomInfo(pubhtmlUrl){
  const rows = INFO_ROWS_CACHE.get(pubhtmlUrl) || [];
  if (!rows.length) return '';
  const i = Math.floor(Math.random()*rows.length);
  return toStr(rows[i]);
}

/* ===== Brand (first tab title) via GAS ===== */
async function fetchAndSetBrandTitle(pubhtmlUrl){
  try {
    const qpBrand = new URL(location.href).searchParams.get('brand');
    if (qpBrand) { setBrandTitle(qpBrand.trim()); return; }
  } catch {}
  try{
    const r = await gsGetJSON(`action=sheetmeta&url=${encodeURIComponent(pubhtmlUrl)}`);
    const tab = toStr(r && (r.sheetTitle || r.title)).trim();
    if (tab) { setBrandTitle(tab); return; }
  }catch(e){ console.warn('[brand] sheetmeta failed →', e?.message || e); }
  setBrandTitle('Quiz');
}

/* ===== State ===== */
const state = {
  mode:'mcq',
  swap:false,
  daily:[],
  i:0,
  history:[],
  finished:false,
  hints:tenFalse(),
  retrySalt:0
};
function loadToday(){
  const k=`dailyQuiz_${todayKey()}`;
  try{ const r=ls.get(k); return r?JSON.parse(r):null }catch{ return null }
}
function saveToday(){
  try{ ls.set(`dailyQuiz_${todayKey()}`, JSON.stringify(state)); } catch {}
}

/* ===== DOM refs ===== */
const refs={
  appRoot:$('#app'),
  progress:$('#progress'),
  prompt:$('#prompt'),
  choices:$('#choices'),
  typewrap:$('#typewrap'),
  typed:$('#typed'),
  check:$('#check'),
  hintBtn:$('#hintBtn'),
  swapToggle:$('#swapToggle'),
  card:$('#card'),
  cardBody:$('#cardBody'),
  resultOverlay:$('#resultOverlay'),
  score:$('#score'),
  summary:$('#summary'),
  resultsList:$('#resultsList'),
  closeOverlay:$('#closeOverlay'),
  // possible button IDs
  retry:$('#retry'),
  shuffle:$('#shuffle'),
  retryToday:$('#retryToday'),
  newTen:$('#newTen'),
  clearDay:$('#clearDay'),
  // data overlay
  dataBtn:$('#dataBtn'),
  dataOverlay:$('#dataOverlay'),
  closeDataOverlay:$('#closeDataOverlay'),
  dataUrl:$('#dataUrl'),
  loadDataBtn:$('#loadDataBtn'),
  cancelDataBtn:$('#cancelDataBtn'),
  dataStatus:$('#dataStatus'),
  // submit
  submitEmail:$('#submitEmail'),
  submitResults:$('#submitResults'),
  submitStatus:$('#submitStatus'),
};

function showLoading(msg){ if(refs.prompt) refs.prompt.textContent=msg; }
function showInlineStatus(msg){ if(refs.dataStatus) refs.dataStatus.textContent=msg; }

/* ===== Keyboard/viewport ===== */
function setVHVar() {
  const h = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
  document.documentElement.style.setProperty('--app-vh', `${h}px`);
}
function updateKeyboardUI() {
  let keyboardOpen = false;
  try {
    if ('visualViewport' in window) {
      const vv = window.visualViewport;
      const delta = window.innerHeight - vv.height;
      keyboardOpen = delta > 120;
    }
  } catch {}
  const forceCompact = state.mode === 'type' && isMobile();
  document.documentElement.classList.toggle('keyboard-open', forceCompact || keyboardOpen);
  setVHVar();
}
if ('visualViewport' in window) {
  window.visualViewport.addEventListener('resize', updateKeyboardUI);
  window.visualViewport.addEventListener('scroll', updateKeyboardUI);
}
window.addEventListener('resize', setVHVar);
window.addEventListener('orientationchange', updateKeyboardUI);

/* ===== Touch hover fix ===== */
(function enableNoHoverFlag(){
  const root = document.documentElement;
  const setNoHover = ()=> root.classList.add('no-hover');
  const maybeRemoveNoHover = (e)=>{
    if(e.key==='Tab' || (e.key||'').startsWith('Arrow')){
      root.classList.remove('no-hover');
    }
  };
  window.addEventListener('touchstart', setNoHover, { passive:true, once:true });
  window.addEventListener('keydown', maybeRemoveNoHover, { passive:true });
})();

/* ===== UI effects ===== */
function triggerShake(){
  refs.cardBody?.classList.remove('shake');
  requestAnimationFrame(()=>{ refs.cardBody?.classList.add('shake'); setTimeout(()=>refs.cardBody?.classList.remove('shake'),320); });
}
function blurIfChoiceFocused(){
  const ae = document.activeElement;
  if (ae && ae.classList && ae.classList.contains('choice')) {
    try { ae.blur(); } catch {}
  }
}

/* ===== Classify dot colours ===== */
function classifyQuestion(rec, hintFlag=false){
  if(!rec){ return hintFlag ? 'fixed' : 'na'; }
  const attempts = rec.attempts || 0;
  const hintUsed = rec.hintUsed || hintFlag;

  if (rec.correct && attempts <= 1 && !hintUsed) return 'ok';  // green
  if ((attempts === 2) || hintUsed) return 'fixed';            // purple
  if (attempts > 2) return 'bad';                              // red
  return 'na';
}

/* ===== Mode/Swap ===== */
function setMode(m){
  state.mode=m;
  $('#modeMcq')?.setAttribute('aria-pressed', m==='mcq');
  $('#modeType')?.setAttribute('aria-pressed', m==='type');
  if (refs.typewrap) refs.typewrap.hidden = m!=='type';
  updateHintButtonState(); saveToday();
  renderItem(); updateKeyboardUI();
}
function setSwap(t){ state.swap=t; refs.swapToggle?.setAttribute('aria-pressed', String(t)); saveToday(); renderItem(); }

/* ===== Progress ===== */
function renderProgress(){
  if (!refs.progress) return;
  refs.progress.innerHTML='';
  for(let k=0;k<10;k++){
    const btn=document.createElement('button');
    let cls='dot';
    const rec = state.history[k] || null;
    const cat = classifyQuestion(rec, state.hints[k]);

    if (cat === 'ok') cls += ' ok';
    else if (cat === 'fixed') cls += ' fixed';
    else if (cat === 'bad') cls += ' bad';

    if(k===state.i) cls+=' active';
    btn.className=cls; btn.type='button'; btn.title=`Question ${k+1}`;
    btn.addEventListener('click',()=>{ gotoQuestion(k, k>state.i?'forward':'back'); });
    refs.progress.appendChild(btn);
  }
}
function gotoQuestion(k,dir='forward'){ if(k<0||k>9||k===state.i) return; animateTransition(()=>{state.i=k; saveToday(); renderItem();},dir); }

/* ===== Items & Choices ===== */
function itemText(idx){ const it=DATA[idx]||{prompt:'',answer:''}; return {prompt:state.swap?it.answer:it.prompt, answer:state.swap?it.prompt:it.answer}; }
function basePair(idx){ const it=DATA[idx]||{prompt:'',answer:''}; return {word:it.prompt, meaning:it.answer}; }

function buildChoices(idxVal){
  const n = Array.isArray(DATA) ? DATA.length : 0;
  const pool = idx(n).filter(i=>i!==idxVal);
  const seed=hashStr(todayKey()+':'+idxVal+':'+(state.retrySalt||0)); // retrySalt reshuffles
  const picks=seededShuffle(pool,seed).slice(0,3);
  const opts=[idxVal,...picks];
  const shuffled=seededShuffle(opts,seed+7);
  return shuffled.map(ii=>({idx:ii, label:itemText(ii).answer}));
}

function rebuildChoicesUI(idxVal, rec){
  if (!refs.choices) return;
  const options=buildChoices(idxVal);
  const correctLabel=itemText(idxVal).answer;
  refs.choices.innerHTML='';

  options.forEach(o=>{
    const b=document.createElement('button');
    b.className='choice slide in-active';
    b.innerHTML=`<span class="label label-clamp">${esc(o.label)}</span>`;
    b.dataset.choiceIdx=String(o.idx);

    if(rec && rec.user && rec.user===o.label){
      b.classList.add('chosen', rec.correct?'correct':'wrong');
      if(!rec.correct) b.classList.add('eliminated');
    }
    if(rec && rec.correct && correctLabel===o.label){ b.classList.add('chosen','correct'); }

    b.addEventListener('click',()=>{
      if(state.mode==='type') return;
      if(b.classList.contains('eliminated')) return;
      const ok=(o.idx===idxVal);
      markAnswer(ok,o.label);
      b.classList.add(ok?'correct':'wrong','chosen');
      setTimeout(()=>{ try{ b.blur(); }catch{} }, 0);
      if(!ok){ b.classList.add('eliminated'); renderProgress(); triggerShake(); }
      else { setTimeout(()=>next(),220); }
    });
    refs.choices.appendChild(b);
  });

  const isType=state.mode==='type';
  if(isType){ refs.choices.classList.toggle('blurred', !(rec && rec.correct)); }
  else { refs.choices.classList.remove('blurred'); }

  clampChoiceLabels();
}

/* Auto clamp labels font if overflowing */
function clampChoiceLabels(){
  const els = refs.choices?.querySelectorAll('.label-clamp');
  if (!els || !els.length) return;
  els.forEach(el=>{
    const parent = el.closest('.choice');
    if (!parent) return;
    let fs = 1.05;
    let pass = 0;
    while (pass < 6 && parent.scrollHeight > parent.clientHeight + 2) {
      fs -= 0.12;
      el.style.fontSize = `${Math.max(0.72, fs)}rem`;
      pass++;
    }
    el.style.wordBreak = 'break-word';
  });
}

/* ===== Render ===== */
function renderItem(){
  if(!Array.isArray(DATA)) DATA=[];
  if (refs.card) refs.card.style.boxShadow = '';
  blurIfChoiceFocused();
  refs.cardBody?.classList.remove('slide','out-left','out-right','in-left','in-right','in-active');

  if(state.daily.length<10){
    showLoading('Add at least 10 rows in your sheet to start.');
    if (refs.choices) refs.choices.innerHTML='';
    if (refs.typewrap) refs.typewrap.hidden=true;
    return;
  }
  if(state.i>=10){ return showResult(); }

  renderProgress();

  const idxVal=state.daily[state.i], txt=itemText(idxVal), rec=state.history[state.i]||null;
  if (refs.prompt) refs.prompt.textContent=txt.prompt;
  updateHintButtonState();
  rebuildChoicesUI(idxVal, rec);

  if(state.mode==='type'){
    if (refs.typewrap) refs.typewrap.hidden=false;
    if (refs.typed) {
      refs.typed.value='';
      if(state.hints[state.i]) applyHintType();
      try{ refs.typed.focus({ preventScroll: true }); } catch { refs.typed.focus(); }
    }
    refs.appRoot?.scrollIntoView({ block: 'start', behavior: 'auto' });
  } else {
    if (refs.typewrap) refs.typewrap.hidden=true;
  }

  updateKeyboardUI();
}

/* ===== Answers ===== */
function markAnswer(ok,user){
  const q=state.i, idxVal=state.daily[q], prev=state.history[q] || null;
  const attempts = (prev?.attempts || 0) + 1;
  const everWrong = prev ? (prev.everWrong || !ok) : !ok;
  const hintUsed  = (prev?.hintUsed || state.hints[q]) ? true : false;

  state.history[q] = {
    ...(prev || {}),
    idx: idxVal,
    correct: !!ok,
    user: toStr(user),
    everWrong,
    attempts,
    hintUsed
  };
  saveToday();

  if (refs.card) {
    const color = ok ? 'var(--ok)' : 'var(--bad)';
    const prevShadow = refs.card.style.boxShadow;
    refs.card.style.boxShadow = `0 0 0 3px ${color}, var(--shadow-card)`;
    setTimeout(()=>{ refs.card.style.boxShadow = prevShadow || ''; }, 300);
  }

  renderProgress();
}

/* ===== Transitions ===== */
function animateTransition(fn,dir='forward'){
  const out=dir==='forward'?'out-left':'out-right', inf=dir==='forward'?'in-right':'in-left';
  refs.cardBody?.classList.add('slide',out);
  setTimeout(()=>{ refs.cardBody?.classList.remove(out); fn(); blurIfChoiceFocused(); refs.cardBody?.classList.add(inf);
    requestAnimationFrame(()=>{ refs.cardBody?.classList.add('in-active'); setTimeout(()=>{ refs.cardBody?.classList.remove('slide','in-active',inf); },280); });
  },180);
}
function next(){ if(state.i<9){ animateTransition(()=>{state.i++; saveToday(); renderItem();},'forward'); } else { showResult(); } }
function prev(){ if(state.i>0){ animateTransition(()=>{state.i--; saveToday(); renderItem();},'back'); } }

/* ===== Results ===== */
function showResult(){
  state.finished=true; saveToday();

  // Only pure greens count as correct
  let greens = 0;
  for(let k=0;k<10;k++){
    const rec = state.history[k] || null;
    if (classifyQuestion(rec, state.hints[k]) === 'ok') greens++;
  }
  if (refs.score) refs.score.textContent=`${greens}/10 correct`;

  // Info text now (random pick from cache; default if empty)
  const info = pickRandomInfo(CURRENT_SOURCE_PUBHTML);
  if (refs.summary) refs.summary.textContent = info || 'Nice work — check your selections below.';

  if (refs.resultsList) refs.resultsList.innerHTML='';
  state.daily.forEach((idxVal,k)=>{
    const rec=state.history[k]||{user:''}; const base=basePair(idxVal);
    const cat = classifyQuestion(rec, state.hints[k]);
    let chipClass=''; let label='';
    if(rec.user){
      if(cat==='ok'){ chipClass='ok'; label='Correct (first try)'; }
      else if(cat==='fixed'){ chipClass='fixed'; label='Corrected / Hint'; }
      else if(cat==='bad'){ chipClass='bad'; label='Incorrect'; }
    }
    const selected = rec.user ? `<span class="chip ${chipClass}" title="${label}" aria-label="${label}">${esc(rec.user)}</span>` : '—';
    const row=document.createElement('div');
    row.className='rt-row';
    row.innerHTML=`<div>${esc(base.word)}</div><div>${esc(base.meaning)}</div><div>${selected}</div>`;
    refs.resultsList?.appendChild(row);
  });

  if (refs.resultOverlay) refs.resultOverlay.hidden=false;
}

/* ===== Reset helpers ===== */
function safePickDaily(){
  try {
    const n = Array.isArray(DATA) ? DATA.length : 0;
    if (n < 1) return [];
    const base = idx(Math.min(n, 100000));
    const seed = hashStr(todayKey());
    return seededShuffle(base, seed).slice(0, Math.min(10, n));
  } catch (e) {
    console.warn('[pickDaily] failed:', e?.message || e);
    return idx(Math.min(10, Array.isArray(DATA)?DATA.length:0));
  }
}
function pickNewTenDifferent(){
  const n = Array.isArray(DATA) ? DATA.length : 0;
  if (n < 10) return safePickDaily();
  const currentKey = (state.daily||[]).join(',');
  let tries = 0;
  while (tries < 14) {
    const seed = (Math.random()*1e9|0) ^ Date.now();
    const set = seededShuffle(idx(n), seed).slice(0,10);
    const key = set.join(',');
    if (key !== currentKey) return set;
    tries++;
  }
  return safePickDaily();
}
function resetToday(newSet=null){
  state.i=0; state.history=[]; state.finished=false; state.hints=tenFalse();
  state.daily = newSet ?? safePickDaily();
  saveToday();
  if (refs.resultOverlay) refs.resultOverlay.hidden=true;
  renderItem();
}

/* ===== Hints ===== */
function updateHintButtonState(){ const used=!!state.hints[state.i]; if (refs.hintBtn) { refs.hintBtn.disabled=used; refs.hintBtn.title=used?'Hint already used':'Hint'; } }
function applyHintMCQ(){
  const idxVal=state.daily[state.i], correct=itemText(idxVal).answer;
  const btns=[...(refs.choices?.querySelectorAll('.choice')||[])];
  const wrong=btns.filter(b=>b.textContent!==correct && !b.classList.contains('eliminated'));
  if(wrong.length<=1) return;
  const seed=hashStr(todayKey()+'::hint::'+state.i), selected=seededShuffle(wrong,seed).slice(0,2);
  selected.forEach(b=>b.classList.add('eliminated'));
}
function applyHintType(){ const idxVal=state.daily[state.i], txt=itemText(idxVal); if(refs.typed && !refs.typed.value) refs.typed.value=toStr(txt.answer).slice(0,2); }
function useHint(){
  if(state.hints[state.i]) return;
  if(state.mode==='mcq') applyHintMCQ(); else applyHintType();

  state.hints[state.i] = true;

  const q = state.i, idxVal = state.daily[q], prev = state.history[q] || null;
  state.history[q] = prev
    ? { ...prev, idx: idxVal, hintUsed: true, attempts: prev.attempts || 0 }
    : { idx: idxVal, correct: false, user: '', everWrong: false, attempts: 0, hintUsed: true };

  saveToday();
  updateHintButtonState();
  renderProgress();
}

/* ===== Submit ===== */
function isValidEmail(s){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }
function buildPerQString(){
  let out='';
  for(let k=0;k<10;k++){
    const rec = state.history[k] || null;
    const cat = classifyQuestion(rec, state.hints[k]);
    out += (cat === 'ok') ? 'C' : 'I';
  }
  return out;
}
function buildDetailCells(){
  const safe=(s)=>(s==null?'':String(s)).replace(/\r?\n/g,' ').trim();
  const out=[];
  for(let k=0;k<10;k++){
    const idxVal=state.daily[k], rec=state.history[k]||{}, base=basePair(idxVal);
    const cat = classifyQuestion(rec, state.hints[k]);
    const mark = (cat === 'ok') ? 'G' : 'P';
    const selection=safe(rec.user||'');
    out.push([selection, safe(base.word), safe(base.meaning), mark].join(' | '));
  }
  return out;
}
async function submitResults(){
  const email=toStr(refs.submitEmail?.value).trim();
  if(!email){ if (refs.submitStatus) refs.submitStatus.textContent='Please enter your email.'; return; }
  if(!isValidEmail(email)){ if (refs.submitStatus) refs.submitStatus.textContent='That email doesn’t look valid.'; return; }
  const date=localDateYMD(), perQ=buildPerQString();
  let totalCorrect=0; for(let i=0;i<perQ.length;i++) if(perQ[i]==='C') totalCorrect++;
  const cells=buildDetailCells();
  const body=new URLSearchParams({ userId:email, date, perQ, totalCorrect:String(totalCorrect) });
  cells.forEach((c,i)=>body.append(`q${i+1}`, c));
  if (refs.submitResults) refs.submitResults.disabled=true;
  if (refs.submitStatus) refs.submitStatus.textContent='Submitting…';
  try{
    const res=await fetch(SCRIPT_ENDPOINT,{method:'POST', body});
    if(!res.ok) throw new Error(`HTTP ${res.status}`);
    if (refs.submitStatus) refs.submitStatus.textContent='Submitted ✔';
  }catch(err){
    if (refs.submitStatus) refs.submitStatus.textContent=`Failed to submit: ${err.message}`;
  } finally {
    if (refs.submitResults) refs.submitResults.disabled=false;
  }
}

/* ===== Retry / New 10 (now call resetToday so overlay closes & state resets) ===== */
function onRetryToday(e){
  if (e) e.preventDefault();
  state.retrySalt = (state.retrySalt || 0) + 1; // reshuffle options
  resetToday(state.daily.slice());              // keep same 10, hide overlay
}
function onNewTen(e){
  if (e) e.preventDefault();
  if (!Array.isArray(DATA) || DATA.length < 10) return;
  state.retrySalt = 0;
  resetToday(pickNewTenDifferent());            // brand-new 10, hide overlay
}

/* Direct bindings (if specific IDs exist) */
document.getElementById('retry')?.addEventListener('click', onRetryToday);
document.getElementById('retryToday')?.addEventListener('click', onRetryToday);
document.getElementById('shuffle')?.addEventListener('click', onNewTen);
document.getElementById('newTen')?.addEventListener('click', onNewTen);

/* Delegation fallback (works for data-action or id matches anywhere) */
document.addEventListener('click', (e) => {
  const t = e.target.closest?.('button, a, [role="button"]');
  if (!t) return;
  const action = (t.dataset && t.dataset.action) || t.id || '';
  if (!action) return;

  const a = action.toLowerCase();
  if (a === 'retry' || a === 'retrytoday') { onRetryToday(e); }
  if (a === 'new10' || a === 'shuffle')    { onNewTen(e); }

  // Also allow explicit data-action values
  if ((t.dataset?.action||'').toLowerCase() === 'retry') { onRetryToday(e); }
  if ((t.dataset?.action||'').toLowerCase() === 'new10') { onNewTen(e); }
});

/* Other controls */
$('#modeMcq')?.addEventListener('click',()=>setMode('mcq'));
$('#modeType')?.addEventListener('click',()=>setMode('type'));
refs.swapToggle?.addEventListener('click',()=>{ const p=refs.swapToggle.getAttribute('aria-pressed')==='true'; setSwap(!p); });
refs.hintBtn?.addEventListener('click',useHint);
refs.clearDay?.addEventListener('click', ()=>{
  // fast clear and hard reload default sheet
  try { ls.clear(); } catch {}
  const base = location.origin + location.pathname; // drop query/hash
  location.replace(base); // fast reload (no extra history entry)
});
refs.check?.addEventListener('click',()=>{
  const idxVal=state.daily[state.i], txt=itemText(idxVal);
  const user=toStr(refs.typed?.value).trim(), answer=toStr(txt.answer);
  function near(a,b){
    a=toStr(a); b=toStr(b);
    if(Math.abs(a.length-b.length)>1) return false;
    if(a.length>256||b.length>256) return false;
    const m=[]; for(let j=0;j<=b.length;j++) m.push(j);
    for(let i=1;i<=a.length;i++){
      const n=[i];
      for(let j=1;j<=b.length;j++){
        const cost=(a[i-1]===b[j-1])?0:1;
        n[j]=Math.min(m[j]+1,n[j-1]+1,m[j-1]+cost);
      }
      for(let j=0;j<=b.length;j++) m[j]=n[j];
    }
    return m[b.length]<=1;
  }
  const ok = user.localeCompare(answer,undefined,{sensitivity:'base'})===0 || near(user,answer);
  markAnswer(ok,user);
  if(ok){ refs.choices?.classList.remove('blurred'); setTimeout(()=>next(),220); }
  else{
    if (refs.typed) {
      refs.typed.value='';
      if(state.hints[state.i]) applyHintType();
      try{ refs.typed.focus({ preventScroll: true }); } catch { refs.typed.focus(); }
    }
    refs.appRoot?.scrollIntoView({ block: 'start', behavior: 'auto' });
    triggerShake();
  }
});
refs.typed?.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); refs.check?.click(); } });
refs.typed?.addEventListener('focus', updateKeyboardUI);
refs.typed?.addEventListener('blur',  updateKeyboardUI);

refs.closeOverlay?.addEventListener('click',()=>{ if (refs.resultOverlay) refs.resultOverlay.hidden=true; });
refs.submitResults?.addEventListener('click', submitResults);

/* Data overlay (pubHTML-first) */
refs.dataBtn?.addEventListener('click', ()=>{
  const existing = ls.get('pubSourceURL') || DEFAULT_SOURCE_URL;
  if (refs.dataUrl) refs.dataUrl.value = existing;
  showInlineStatus('');
  if (refs.dataOverlay) refs.dataOverlay.hidden = false;
  refs.dataUrl?.focus();
});
refs.closeDataOverlay?.addEventListener('click', ()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; });
refs.cancelDataBtn?.addEventListener('click', ()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; });
refs.loadDataBtn?.addEventListener('click', async (e)=>{
  e?.preventDefault?.();
  const v=toStr(refs.dataUrl?.value).trim();
  if(!v){ showInlineStatus('Paste a Google Sheet link (we’ll use CSV + pubHTML).'); return; }
  showInlineStatus('Loading…');
  try{
    const pubhtml = normalizeToPubHtml(v);
    // Brand title (first tab)
    await fetchAndSetBrandTitle(pubhtml);

    // Resolve docId & gid guess
    const docId = extractDocId(v) || extractDocId(pubhtml);
    const gid   = extractGid(v) || extractGid(pubhtml) || '0';

    // Quiz data via CSV (gviz → export fallback → GAS)
    const items = await loadQuizDataForCSV(docId, gid, pubhtml);
    if(!Array.isArray(items) || items.length<10){ showInlineStatus('Need ≥ 10 rows (Language + English).'); return; }

    // Save & reset
    ls.set('pubSourceURL', pubhtml);
    CURRENT_SOURCE_PUBHTML = pubhtml;

    DATA=items;
    state.retrySalt = 0;
    resetToday(pickNewTenDifferent()); // new set immediately
    showInlineStatus(`Loaded ${items.length} rows.`);

    // Preload info rows (async)
    ensureInfoForSource(pubhtml).catch(()=>{});

    setTimeout(()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; }, 300);
  }catch(err){
    showInlineStatus(`Error: ${err.message}`);
  }
});

/* Swipe (optional) */
(function initSwipeWholeScreen(){
  let startX=0,startY=0,dx=0,dy=0,active=false; const th=60, restr=80;
  const ignore=t=> t.closest && (t.closest('input,textarea,select')||t.closest('.typewrap'));
  const onStart=e=>{ const t=e.touches?e.touches[0]:null, target=e.target; if(t){ if(ignore(target)) return; active=true; startX=t.clientX; startY=t.clientY; dx=0; dy=0; } };
  const onMove=e=>{ if(!active) return; const t=e.touches?e.touches[0]:null; if(t){ dx=t.clientX-startX; dy=t.clientY-startY; } };
  const onEnd=()=>{ if(!active) return; active=false; const horiz=Math.abs(dx)>=th && Math.abs(dy)<=restr; if(!horiz) return; if(dx<0) next(); else prev(); };
  refs.appRoot?.addEventListener('touchstart',onStart,{passive:true});
  refs.appRoot?.addEventListener('touchmove',onMove,{passive:true});
  refs.appRoot?.addEventListener('touchend',onEnd,{passive:true});
})();

/* ===== Data loaders ===== */
async function loadQuizDataForCSV(docId, gid, pubhtmlUrl){
  // Try gviz CSV
  if (docId) {
    try {
      const url1 = buildGVizCSV(docId, gid || '0');
      const items1 = await fetchCSVItems(url1);
      if (items1 && items1.length >= 10) { console.log('[csv] gviz OK:', items1.length); return items1; }
    } catch(e){ console.warn('[csv] gviz failed →', e?.message || e); }

    // Try export CSV
    try {
      const url2 = buildExportCSV(docId, gid || '0');
      const items2 = await fetchCSVItems(url2);
      if (items2 && items2.length >= 10) { console.log('[csv] export OK:', items2.length); return items2; }
    } catch(e){ console.warn('[csv] export failed →', e?.message || e); }
  }

  // Fallback: GAS (pubhtml) quizpairs
  try{
    const r = await gsGetJSON(`action=quizpairs&url=${encodeURIComponent(pubhtmlUrl)}`);
    if (r && Array.isArray(r.rows)) {
      const items = rowsABtoItems(r.rows);
      if (items && items.length >= 10) { console.log('[quizPairs] GAS OK:', items.length); return items; }
    }
  }catch(e){ console.warn('[quizPairs] GAS failed →', e?.message || e); }

  console.warn('[quizPairs] DEMO fallback');
  return DEMO_DATA;
}

/* ===== Init ===== */
(async function init(){
  setVHVar();
  showLoading('Loading word list…');

  // Source preference: saved pubSourceURL → default
  let sourceUrl = ls.get('pubSourceURL') || DEFAULT_SOURCE_URL;
  CURRENT_SOURCE_PUBHTML = normalizeToPubHtml(sourceUrl);

  // Brand
  await fetchAndSetBrandTitle(CURRENT_SOURCE_PUBHTML);

  // Resolve docId & gid guess from either saved link or pubhtml
  const docId = extractDocId(sourceUrl) || extractDocId(CURRENT_SOURCE_PUBHTML);
  const gid   = extractGid(sourceUrl) || extractGid(CURRENT_SOURCE_PUBHTML) || '0';

  // Quiz via CSV (fast) with fallbacks
  let items = [];
  try { items = await loadQuizDataForCSV(docId, gid, CURRENT_SOURCE_PUBHTML); }
  catch(e){
    console.warn('[init] quiz load failed, DEMO fallback:', e?.message || e);
    items = DEMO_DATA;
  }
  DATA = (Array.isArray(items) && items.length >= 10) ? items : DEMO_DATA;

  // Preload info (non-blocking)
  ensureInfoForSource(CURRENT_SOURCE_PUBHTML).catch(()=>{});

  // Daily set
  const saved = loadToday();
  if(saved && Array.isArray(saved.daily) && saved.daily.length===10){
    Object.assign(state,saved);
    if(!Array.isArray(state.hints)||state.hints.length!==10) state.hints=tenFalse();
    const maxIdx = Math.max.apply(null, state.daily);
    if(!Number.isFinite(maxIdx) || maxIdx >= DATA.length){
      state.daily = pickNewTenDifferent();
      state.i = 0; state.history = []; state.hints = tenFalse(); state.finished=false; saveToday();
    }
    setMode(state.mode);
    if(state.finished){ showResult(); } else { renderItem(); }
  } else {
    state.daily = pickNewTenDifferent(); // fresh set on first load
    state.i = 0; state.history = []; state.hints = tenFalse(); state.finished=false;
    saveToday();
    setMode('mcq');
    renderItem();
  }

  updateKeyboardUI();
})();