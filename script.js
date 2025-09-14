/* Quiz — auto-loads TSV + submit results to "results" sheet
   Column A (Sheet1): Language (prompt), Column B: English (answer)
   Each Qn cell: "selection | language | english | G|P"
*/

const DEFAULT_TSV_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vThBWT_1KwDvuQr8VFbiQn_-FuAE9q33jN48op90E-nbR7r8TJx93FVk_Bg3USsGps_JeLDcmI8NEyz/pub?output=tsv";

/* GAS Web App (JSON only) */
const SCRIPT_ENDPOINT = "https://script.google.com/macros/s/AKfycbxt-WHWBBvhajtBo9FcsOOVLkMwU1gNC0YfrZqLjHesZFE8Vx-a-5fjMDdwwDE6qfY93Q/exec";

/* ---- Global runtime error logger ---- */
window.addEventListener('error', (e)=>{
  console.error('[quiz] runtime error:', e.error || e.message, e.filename, e.lineno);
});

let DATA = [];
const DEMO_DATA = (() => {
  const a = [];
  for (let i = 0; i < 200; i++) a.push({ prompt: `Word ${i + 1}`, answer: `Meaning ${i + 1}` });
  return a;
})();

/* ---------- small helpers ---------- */
const todayKey = () => new Date().toISOString().slice(0, 10);
function localDateYMD(){ const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function mulberry32(a){return function(){let t=a+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296}}
function seededShuffle(arr, seed){ if(!Array.isArray(arr)) arr=[]; const r=mulberry32(seed|0); const a=arr.slice(); for(let i=a.length-1;i>0;i--){const j=Math.floor(r()*(i+1)); [a[i],a[j]]=[a[j],a[i]]} return a; }
function hashStr(s){ s=String(s); let h=0; for(let i=0;i<s.length;i++){ h=(h<<5)-h+s.charCodeAt(i); h|=0 } return Math.abs(h) }
const $ = (sel)=>document.querySelector(sel);
const esc = (s)=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
function idx(n){ const nn = Number.isFinite(n) ? Math.max(0, Math.min(100000, Math.floor(n))) : 0; return Array.from({length: nn}, (_,i)=>i); }
const toStr=(v)=>v==null?'':String(v);
const tenFalse=()=>Array.from({length:10},()=>false);

/* Mobile detection */
const isMobile = () =>
  (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) ||
  (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches);

/* ---------- SAFE localStorage ---------- */
const ls = {
  get(k){ try{ return localStorage.getItem(k); } catch { return null; } },
  set(k,v){ try{ localStorage.setItem(k,v); } catch {} },
  remove(k){ try{ localStorage.removeItem(k); } catch {} },
};

/* ---------- BRAND helpers ---------- */
function getBrandEl(){
  return document.querySelector('.brand') ||
         document.getElementById('brand') ||
         document.querySelector('[data-brand]');
}
function normalizeBrand(s){
  const txt = String(s || '').trim();
  if (!txt) return 'Quiz';
  if (/daily\s*10[-\s]?word\s*quiz/i.test(txt)) return 'Quiz';
  return txt;
}
function setBrandTitle(title){
  const el = getBrandEl();
  if (!el) { console.warn('[brand] element not found'); return; }
  let t = el.querySelector('.title');
  if (!t) { t = document.createElement('span'); t.className = 'title'; el.appendChild(t); }
  const finalTitle = normalizeBrand(title);
  t.textContent = finalTitle;
  try { document.title = finalTitle; } catch {}
}

/* URL helpers */
function toTSVUrlStrict(sourceUrl) {
  try {
    const u = new URL(sourceUrl);
    if (u.pathname.includes("/export") && u.searchParams.get("format") === "tsv") return sourceUrl;
    if (u.pathname.includes("/pub") && u.searchParams.get("output") === "tsv") return sourceUrl;
    const m = u.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    const id = m && m[1];
    const gid = u.searchParams.get("gid") || "0";
    if (id) return `https://docs.google.com/spreadsheets/d/${id}/export?format=tsv&gid=${gid}`;
  } catch {}
  return null;
}
function googleSheetToTSV(url){
  try{
    const u = new URL(url);
    if(u.pathname.includes("/export") && u.searchParams.get("format")==="tsv") return url;
    if(u.pathname.includes("/pub") && u.searchParams.get("output")==="tsv") return url;
    const m = u.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    const id = m && m[1];
    const gid = u.searchParams.get("gid") || "0";
    if(id) return `https://docs.google.com/spreadsheets/d/${id}/export?format=tsv&gid=${gid}`;
    return url;
  }catch{ return url; }
}
function getDocIdFromUrl(url){
  try{
    const m = String(url||"").match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return (m && m[1]) ? m[1] : "";
  }catch{ return ""; }
}

/* ----- TSV fetch ----- */
function parseTSV(text){
  const lines = String(text).split(/\r?\n/).filter(l=>l.trim().length>0);
  const items=[];
  for(let i=0;i<lines.length;i++){
    const row=lines[i].split('\t');
    if(row.length<2) continue;
    let lang=row[0]?row[0].trim():'';
    let eng =row[1]?row[1].trim():'';
    if(i===0){
      const a=lang.toLowerCase(), b=eng.toLowerCase();
      if((a.includes('language')||a.includes('word')) || b.includes('english')) continue;
    }
    if(lang && eng) items.push({prompt:lang, answer:eng});
  }
  return items;
}
async function fetchTSV(url,{timeoutMs=12000}={}){
  const ctrl=new AbortController(); const t=setTimeout(()=>ctrl.abort(), timeoutMs);
  try{
    const res=await fetch(url,{cache:"no-store", signal:ctrl.signal, mode:'cors'});
    if(!res.ok) throw new Error(`HTTP ${res.status}`);
    const text=await res.text();
    return parseTSV(text);
  } finally { clearTimeout(t); }
}

/* ---- GAS fetch helper (lenient parser) ---- */
async function gsGetJSON(params){
  const bust = `_t=${Date.now()}`;
  const url   = `${SCRIPT_ENDPOINT}?${params}${params.includes('?') || params.includes('&') ? '&' : ''}${bust}`;

  const tryFetch = async (cred) => {
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      mode: 'cors',
      credentials: cred, // 'omit' first, then 'include'
      redirect: 'follow',
      referrerPolicy: 'no-referrer'
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    // Read as TEXT and parse manually (GAS may send text/plain or wrap/escape)
    const raw = await res.text();
    if (!raw) throw new Error('Empty response');

    // Try plain JSON
    let json = null;
    try { json = JSON.parse(raw); }
    catch {
      // Strip common anti-XSSI prefix: )]}'
      const cleaned = raw.replace(/^\)\]\}'\s*/, '').trim();

      // Try JSONP: callback({...});
      const m = cleaned.match(/^[a-zA-Z_$][\w$]*\(([\s\S]+)\)\s*;?$/);
      if (m && m[1]) {
        try { json = JSON.parse(m[1]); } catch {}
      }
      if (!json) {
        try { json = JSON.parse(cleaned); } catch {}
      }
    }

    if (!json || typeof json !== 'object') {
      throw new Error('Response not parseable as JSON');
    }
    return json;
  };

  try { return await tryFetch('omit'); }
  catch (e1) {
    console.warn('[GAS] anonymous fetch failed; retrying with cookies:', e1?.message || e1);
    return tryFetch('include');
  }
}

/* ---------- Brand + meta ---------- */
async function fetchSheetMeta(tsvUrl){
  const r = await gsGetJSON(`action=sheetMeta&tsv=${encodeURIComponent(tsvUrl)}`);
  const sheetTitle = toStr(r && (r.sheetTitle || r.title)).trim();
  const docId = toStr(r && r.docId).trim() || getDocIdFromUrl(tsvUrl) || "";
  return { sheetTitle, docId };
}
async function setBrandFromMeta(sourceUrl){
  const tsvUrl = toTSVUrlStrict(sourceUrl) || googleSheetToTSV(sourceUrl);
  const meta = await fetchSheetMeta(tsvUrl);
  setBrandTitle(meta.sheetTitle || "Quiz");
  if (meta.docId) ls.set('currentDocId', meta.docId);
  return meta;
}

/* ---------- Info text (per doc) ---------- */
const infoCache = Object.create(null);

function infoKeysFor(sourceUrl, docId){
  const tsv = toTSVUrlStrict(sourceUrl) || googleSheetToTSV(sourceUrl);
  const keys = [];
  if (docId) keys.push(docId);
  if (tsv) keys.push(tsv);
  if (sourceUrl) keys.push(sourceUrl);
  return [...new Set(keys.map(toStr))];
}
function cacheInfoText(sourceUrl, docId, text){
  const t = toStr(text||'');
  infoKeysFor(sourceUrl, docId).forEach(k => { infoCache[k] = t; });
}
function getCachedInfo(sourceUrl, docId){
  const keys = infoKeysFor(sourceUrl, docId);
  for (const k of keys) {
    const v = infoCache[k];
    if (v && String(v).trim()) return String(v).trim();
  }
  return "";
}
async function fetchInfoText(sourceUrl, docId){
  const tsvUrl = toTSVUrlStrict(sourceUrl) || googleSheetToTSV(sourceUrl);
  try {
    const r = await gsGetJSON(`action=infoText&tsv=${encodeURIComponent(tsvUrl)}`);
    const txt = toStr(r && r.text).trim();
    cacheInfoText(sourceUrl, docId, txt);
    return txt;
  } catch (e1){
    if (docId) {
      try {
        const r2 = await gsGetJSON(`action=infoText&doc=${encodeURIComponent(docId)}`);
        const txt2 = toStr(r2 && r2.text).trim();
        cacheInfoText(sourceUrl, docId, txt2);
        return txt2;
      } catch(e2){
        cacheInfoText(sourceUrl, docId, "");
        return "";
      }
    }
    cacheInfoText(sourceUrl, docId, "");
    return "";
  }
}
async function ensureInfoReadyFor(sourceUrl, docId, timeoutMs=1500){
  const cached = getCachedInfo(sourceUrl, docId);
  if (cached) return cached;
  let done = false, val = "";
  const timeout = new Promise(res => setTimeout(()=>{ if(!done) res(""); }, timeoutMs));
  const fetchP = (async ()=>{ try{ val = await fetchInfoText(sourceUrl, docId); } catch{ val=""; } done=true; return val; })();
  const out = await Promise.race([fetchP, timeout]);
  return out || val || "";
}

/* ---------- viewport + keyboard ---------- */
function setVHVar(){ const h = (window.visualViewport && window.visualViewport.height) || window.innerHeight; document.documentElement.style.setProperty('--app-vh', `${h}px`); }
function updateKeyboardUI(){
  let keyboardOpen=false;
  try { if ('visualViewport' in window){ const vv=window.visualViewport; const delta=window.innerHeight - vv.height; keyboardOpen = delta > 120; } } catch {}
  const forceCompact = state.mode === 'type' && isMobile();
  document.documentElement.classList.toggle('keyboard-open', forceCompact || keyboardOpen);
  setVHVar(); scheduleAutosizeChoices();
}
if ('visualViewport' in window) {
  window.visualViewport.addEventListener('resize', updateKeyboardUI);
  window.visualViewport.addEventListener('scroll', updateKeyboardUI);
}
window.addEventListener('resize', setVHVar);
window.addEventListener('orientationchange', updateKeyboardUI);

/* ----- kill sticky hover on touch ----- */
(function enableNoHoverFlag(){
  const root=document.documentElement;
  const setNoHover=()=> root.classList.add('no-hover');
  const maybeRemoveNoHover=(e)=>{ if(e && (e.key==='Tab' || (typeof e.key==='string' && e.key.startsWith('Arrow')))){ root.classList.remove('no-hover'); } };
  window.addEventListener('touchstart', setNoHover, { passive:true, once:true });
  window.addEventListener('keydown', maybeRemoveNoHover, { passive:true });
})();

/* ----- small UI effects ----- */
function triggerShake(){
  refs.cardBody?.classList.remove('shake');
  requestAnimationFrame(()=>{ refs.cardBody?.classList.add('shake'); setTimeout(()=>refs.cardBody?.classList.remove('shake'),320); });
}

/* ---------- classify for dots ---------- */
function classifyQuestion(rec, hintFlag=false){
  if(!rec){ return hintFlag ? 'fixed' : 'na'; }
  const attempts = rec.attempts || 0;
  const hintUsed = rec.hintUsed || hintFlag;

  if (rec.correct && attempts <= 1 && !hintUsed) return 'ok';  // green
  if ((attempts === 2) || hintUsed) return 'fixed';            // purple
  if (attempts > 2) return 'bad';                              // red
  return 'na';
}

/* Utility: blur choice focus */
function blurIfChoiceFocused(){ const ae=document.activeElement; if (ae && ae.classList && ae.classList.contains('choice')) { try{ ae.blur(); }catch{} } }

/* -------- Auto-fit long choice labels -------- */
let _autosizeRaf = 0;
function autosizeChoiceLabel(choiceEl) {
  if (!choiceEl) return;
  const label = choiceEl.querySelector('.label'); if (!label) return;
  label.style.fontSize = ''; choiceEl.classList.remove('tight','clamped');

  const btnRect = choiceEl.getBoundingClientRect();
  const maxW = Math.max(0, btnRect.width - 16);
  const maxH = Math.max(0, btnRect.height - 16);
  if (!maxW || !maxH) return;

  const basePx = parseFloat(getComputedStyle(label).fontSize) || 16;
  let size = basePx;
  const min = Math.max(11, basePx * 0.70);
  const fits = () => (label.scrollWidth <= maxW && label.scrollHeight <= maxH);
  let guard = 24;

  while (!fits() && size > min && guard--) {
    size = Math.max(min, size * 0.90);
    label.style.fontSize = size + 'px';
  }
  if (!fits()) choiceEl.classList.add('tight','clamped');
}
function autosizeChoices(){
  if (!refs.choices) return;
  refs.choices.classList.add('measuring');
  requestAnimationFrame(()=>{
    [...refs.choices.querySelectorAll('.choice')].forEach(autosizeChoiceLabel);
    refs.choices.classList.remove('measuring');
  });
}
function scheduleAutosizeChoices(){
  if (_autosizeRaf) cancelAnimationFrame(_autosizeRaf);
  _autosizeRaf = requestAnimationFrame(()=>{
    if (document.fonts && typeof document.fonts.ready?.then === 'function') {
      document.fonts.ready.then(autosizeChoices).catch(autosizeChoices);
    } else autosizeChoices();
  });
}
window.addEventListener('resize', scheduleAutosizeChoices);
if ('visualViewport' in window) {
  window.visualViewport.addEventListener('resize', scheduleAutosizeChoices);
  window.visualViewport.addEventListener('scroll', scheduleAutosizeChoices);
}

/* ----- state ----- */
const state={mode:'mcq', swap:false, daily:[], i:0, history:[], finished:false, hints:tenFalse()};
function loadToday(){ const k=`dailyQuiz_${todayKey()}`; try{ const r=ls.get(k); return r?JSON.parse(r):null }catch{ return null } }
function saveToday(){ try{ ls.set(`dailyQuiz_${todayKey()}`, JSON.stringify(state)); } catch {} }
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

/* ----- refs ----- */
const refs={
  appRoot:$('#app'), dateLabel:$('#dateLabel'), progress:$('#progress'),
  prompt:$('#prompt'), choices:$('#choices'), typewrap:$('#typewrap'),
  typed:$('#typed'), check:$('#check'), hintBtn:$('#hintBtn'), swapToggle:$('#swapToggle'),
  card:$('#card'), cardBody:$('#cardBody'),
  resultOverlay:$('#resultOverlay'), score:$('#score'), summary:$('#summary'),
  resultsList:$('#resultsList'), closeOverlay:$('#closeOverlay'),
  retry:$('#retry'), shuffle:$('#shuffle'), modeMcq:$('#modeMcq'), modeType:$('#modeType'),
  clearDay:$('#clearDay'),
  dataBtn:$('#dataBtn'), dataOverlay:$('#dataOverlay'), closeDataOverlay:$('#closeDataOverlay'),
  dataUrl:$('#dataUrl'), loadDataBtn:$('#loadDataBtn'), cancelDataBtn:$('#cancelDataBtn'),
  dataStatus:$('#dataStatus'),
  submitEmail:$('#submitEmail'), submitResults:$('#submitResults'), submitStatus:$('#submitStatus'),
};

function showLoading(msg){ if(refs.prompt) refs.prompt.textContent=msg; }
function showInlineStatus(msg){ if(refs.dataStatus) refs.dataStatus.textContent=msg; }

/* ----- mode / swap ----- */
function setMode(m){
  state.mode=m;
  refs.modeMcq?.setAttribute('aria-pressed', m==='mcq');
  refs.modeType?.setAttribute('aria-pressed', m==='type');
  if (refs.typewrap) refs.typewrap.hidden = m!=='type';
  updateHintButtonState(); saveToday();
  renderItem();
  updateKeyboardUI();
}
function setSwap(t){ state.swap=t; refs.swapToggle?.setAttribute('aria-pressed', String(t)); saveToday(); renderItem(); }

/* ----- progress ----- */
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

/* ----- items & choices ----- */
function itemText(idx){ const it=DATA[idx]||{prompt:'',answer:''}; return {prompt:state.swap?it.answer:it.prompt, answer:state.swap?it.prompt:it.answer}; }
function basePair(idx){ const it=DATA[idx]||{prompt:'',answer:''}; return {word:it.prompt, meaning:it.answer}; }
function buildChoices(idxVal){
  const pool = idx(Array.isArray(DATA) ? DATA.length : 0).filter(i=>i!==idxVal);
  const seed=hashStr(todayKey()+"#"+idxVal);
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
    b.innerHTML=`<span class="label">${esc(o.label)}</span>`;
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

  scheduleAutosizeChoices();
}

/* ----- render ----- */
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
  scheduleAutosizeChoices();
}

/* ----- answers ----- */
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

/* ----- transitions ----- */
function animateTransition(fn,dir='forward'){
  const out=dir==='forward'?'out-left':'out-right', inf=dir==='forward'?'in-right':'in-left';
  refs.cardBody?.classList.add('slide',out);
  setTimeout(()=>{ refs.cardBody?.classList.remove(out); fn(); blurIfChoiceFocused(); refs.cardBody?.classList.add(inf);
    requestAnimationFrame(()=>{ refs.cardBody?.classList.add('in-active'); setTimeout(()=>{ refs.cardBody?.classList.remove('slide','in-active',inf); },280); });
  },180);
}
function next(){ if(state.i<9){ animateTransition(()=>{state.i++; saveToday(); renderItem();},'forward'); } else { showResult(); } }
function prev(){ if(state.i>0){ animateTransition(()=>{state.i--; saveToday(); renderItem();},'back'); } }

/* ----- results overlay ----- */
async function showResult(){
  state.finished=true; saveToday();

  let greens = 0;
  for(let k=0;k<10;k++){
    const rec = state.history[k] || null;
    if (classifyQuestion(rec, state.hints[k]) === 'ok') greens++;
  }
  if (refs.score) refs.score.textContent=`${greens}/10 correct`;

  // Ensure info text is READY even on slow mobile before overlay shows
  const currentSrc = ls.get('tsvSourceURL') || DEFAULT_TSV_URL;
  const currentDocId = ls.get('currentDocId') || getDocIdFromUrl(currentSrc) || "";

  let infoText = getCachedInfo(currentSrc, currentDocId);
  if (!infoText) {
    infoText = await ensureInfoReadyFor(currentSrc, currentDocId, 1800);
  }

  const defaultSummary = 'Nice work — check your selections below.';
  if (refs.summary) refs.summary.textContent = infoText || defaultSummary;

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

  const hintEl = document.querySelector('.result-overlay .hint');
  if (hintEl) hintEl.innerHTML = 'Results submit to <strong>results</strong> of your Google Sheet.';

  if (refs.resultOverlay) refs.resultOverlay.hidden=false;
}

/* ----- reset helpers ----- */
function resetToday(newSet=null){
  state.i=0; state.history=[]; state.finished=false; state.hints=tenFalse();
  state.daily = newSet ?? safePickDaily();
  saveToday(); if (refs.resultOverlay) refs.resultOverlay.hidden=true; renderItem();
}

/* ----- hints ----- */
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

/* ----- submission helpers ----- */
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

/* ----- wire up UI ----- */
refs.modeMcq?.addEventListener('click',()=>setMode('mcq'));
refs.modeType?.addEventListener('click',()=>setMode('type'));
refs.swapToggle?.addEventListener('click',()=>{ const p=refs.swapToggle.getAttribute('aria-pressed')==='true'; setSwap(!p); });
refs.hintBtn?.addEventListener('click',useHint);
refs.clearDay?.addEventListener('click',()=>resetToday(state.daily));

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
refs.retry?.addEventListener('click',()=>resetToday(state.daily));
refs.shuffle?.addEventListener('click',()=>{
  const seed=Math.floor(Math.random()*1e9);
  resetToday(seededShuffle(idx(Array.isArray(DATA)?DATA.length:0),seed).slice(0,10));
});
refs.submitResults?.addEventListener('click', submitResults);

/* Data overlay */
refs.dataBtn?.addEventListener('click', ()=>{
  if (refs.dataUrl) refs.dataUrl.value = ls.get('tsvSourceURL') || DEFAULT_TSV_URL;
  showInlineStatus(''); if (refs.dataOverlay) refs.dataOverlay.hidden = false; refs.dataUrl?.focus();
});
refs.closeDataOverlay?.addEventListener('click', ()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; });
refs.cancelDataBtn?.addEventListener('click', ()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; });
refs.loadDataBtn?.addEventListener('click', async ()=>{
  const v=toStr(refs.dataUrl?.value).trim();
  if(!v){ showInlineStatus('Paste a Google Sheet link or TSV URL.'); return; }
  showInlineStatus('Loading…');
  try{
    const items=await fetchTSV(googleSheetToTSV(v));
    if(!Array.isArray(items) || items.length<10){ showInlineStatus('Need ≥ 10 rows (Language + English).'); return; }
    const normalized = googleSheetToTSV(v);
    ls.set('tsvSourceURL', normalized);
    DATA=items; resetToday(safePickDaily());
    showInlineStatus(`Loaded ${items.length} rows.`);

    // Brand/meta + info prefetch
    setBrandTitle('Quiz');
    const meta = await setBrandFromMeta(v);
    await fetchInfoText(v, meta.docId);

    setTimeout(()=>{ if (refs.dataOverlay) refs.dataOverlay.hidden=true; }, 400);
  }catch(err){
    showInlineStatus(`Error: ${err.message}`);
  }
});

/* Swipe */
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

/* Init */
if (refs.dateLabel) refs.dateLabel.textContent=new Date().toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});

(async function init(){
  setVHVar();

  showLoading('Loading word list…');
  let sourceUrl = ls.get('tsvSourceURL') || DEFAULT_TSV_URL;
  let items = [];
  try{ items = await fetchTSV(googleSheetToTSV(sourceUrl)); }
  catch(e){
    if(sourceUrl !== DEFAULT_TSV_URL){
      try{ items = await fetchTSV(DEFAULT_TSV_URL); sourceUrl = DEFAULT_TSV_URL; } catch{}
    }
  }
  DATA = (Array.isArray(items) && items.length >= 10) ? items : DEMO_DATA;
  if(Array.isArray(items) && items.length >= 10) ls.set('tsvSourceURL', sourceUrl);

  // Brand/meta + info prefetch (awaited so it's ready for results)
  setBrandTitle('Quiz');
  const meta = await setBrandFromMeta(sourceUrl);
  await fetchInfoText(sourceUrl, meta.docId);

  // Daily set
  if (!Array.isArray(state.daily) || state.daily.length !== 10) {
    state.daily = safePickDaily();
    state.i = 0; state.history = []; state.hints = tenFalse(); state.finished = false;
  }
  renderItem();

  // Load saved state
  const saved = loadToday();
  if(saved && Array.isArray(saved.daily) && saved.daily.length===10){
    Object.assign(state,saved);
    if(!Array.isArray(state.hints)||state.hints.length!==10) state.hints=tenFalse();
    const maxIdx = Math.max.apply(null, state.daily);
    if(!Number.isFinite(maxIdx) || maxIdx >= DATA.length){
      state.daily = safePickDaily();
      state.i = 0; state.history = []; state.hints = tenFalse(); state.finished=false; saveToday();
    }
    setMode(state.mode);
    if(state.finished){ await showResult(); }
  } else {
    saveToday();
    setMode('mcq');
  }

  updateKeyboardUI();
})();