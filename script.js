/* DAILY 10-WORD QUIZ — auto-loads TSV + submit results to Sheet2
   Column A (Sheet1): Language (prompt), Column B: English (answer)
   Submission (Sheet2): [date, userId, perQ, totalCorrect, Q1..Q10]
   Each Qn cell: "selection | language | english | G|P"
*/

const DEFAULT_TSV_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vThBWT_1KwDvuQr8VFbiQn_-FuAE9q33jN48op90E-nbR7r8TJx93FVk_Bg3USsGps_JeLDcmI8NEyz/pub?output=tsv";

/* ✅ Apps Script Web App (writes to Sheet2) */
const SCRIPT_ENDPOINT = "https://script.google.com/macros/s/AKfycbyJReHMs3Jdac-gwG1yVFr7eBNdcy9WhUiy-WToFib0PaYB6QEr60k8vPbahCocymveKQ/exec";

let DATA = []; // filled from TSV or fallback
const DEMO_DATA = (() => {
  const a = [];
  for (let i = 0; i < 200; i++) a.push({ prompt: `Word ${i + 1}`, answer: `Meaning ${i + 1}` });
  return a;
})();

/* ----- utils ----- */
const todayKey = () => new Date().toISOString().slice(0, 10);
function localDateYMD(){
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const da = String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${da}`;
}
function mulberry32(a){return function(){let t=a+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296}}
function seededShuffle(arr, seed){
  if (!Array.isArray(arr)) arr = [];
  const r=mulberry32(seed|0);
  const a = [];
  for (let i=0;i<arr.length;i++) a.push(arr[i]); // copy without slice()
  for(let i=a.length-1;i>0;i--){
    const j=Math.floor(r()*(i+1));
    const tmp=a[i]; a[i]=a[j]; a[j]=tmp;
  }
  return a;
}
function hashStr(s){ s=String(s); let h=0; for(let i=0;i<s.length;i++){ h=(h<<5)-h+s.charCodeAt(i); h|=0 } return Math.abs(h) }
const $ = (sel) => document.querySelector(sel);

// Escape HTML when injecting labels into buttons
const esc = (s) => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");

// Build [0..n-1] WITHOUT Array(n)
function idx(n) {
  n = Math.floor(Number(n));
  if (!Number.isFinite(n) || n < 0) n = 0;
  if (n > 100000) n = 100000; // cap
  const out = [];
  for (let i = 0; i < n; i++) out.push(i);
  return out;
}
const toStr = (v) => (v == null ? '' : String(v));
const tenFalse = () => { const a=[]; for(let i=0;i<10;i++) a.push(false); return a; };

/* ----- TSV helpers ----- */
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
function parseTSV(text){
  const lines = String(text).split(/\r?\n/).filter(l => l.trim().length>0);
  const items = [];
  for (let i=0;i<lines.length;i++){
    const row = lines[i].split('\t');
    if (row.length < 2) continue;
    let lang = row[0] ? row[0].trim() : '';
    let eng  = row[1] ? row[1].trim() : '';
    if(i===0){
      const a = lang.toLowerCase(), b = eng.toLowerCase();
      if((a.includes('language')||a.includes('word')) || b.includes('english')) continue;
    }
    if(lang && eng) items.push({ prompt: lang, answer: eng });
  }
  return items;
}
async function fetchTSV(url, {timeoutMs=12000}={}){
  const ctrl = new AbortController();
  const t = setTimeout(()=>ctrl.abort(), timeoutMs);
  try{
    const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
    if(!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return parseTSV(text);
  } finally { clearTimeout(t); }
}

/* ----- state ----- */
const state = { mode:'mcq', swap:false, daily:[], i:0, history:[], finished:false, hints:tenFalse() };

function loadToday(){ const k=`dailyQuiz_${todayKey()}`; try{ const r=localStorage.getItem(k); return r?JSON.parse(r):null }catch{ return null } }
function saveToday(){ localStorage.setItem(`dailyQuiz_${todayKey()}`, JSON.stringify(state)); }
function pickDaily(){
  const n = Array.isArray(DATA) ? DATA.length : 0;
  if(n < 10) return [];
  const seed = hashStr(todayKey());
  return seededShuffle(idx(n), seed).slice(0, 10);
}

/* ----- refs ----- */
const refs = {
  appRoot:$('#app'), dateLabel:$('#dateLabel'), progress:$('#progress'),
  prompt:$('#prompt'), choices:$('#choices'), typewrap:$('#typewrap'),
  typed:$('#typed'), check:$('#check'), hintBtn:$('#hintBtn'), swapToggle:$('#swapToggle'),
  card:$('#card'), cardBody:$('#cardBody'),
  resultOverlay:$('#resultOverlay'), score:$('#score'), summary:$('#summary'),
  resultsList:$('#resultsList'), closeOverlay:$('#closeOverlay'),
  retry:$('#retry'), shuffle:$('#shuffle'), modeMcq:$('#modeMcq'), modeType:$('#modeType'),
  clearDay:$('#clearDay'),
  // Data overlay (optional)
  dataBtn:$('#dataBtn'), dataOverlay:$('#dataOverlay'), closeDataOverlay:$('#closeDataOverlay'),
  dataUrl:$('#dataUrl'), loadDataBtn:$('#loadDataBtn'), cancelDataBtn:$('#cancelDataBtn'),
  dataStatus:$('#dataStatus'),
  // Submission widgets
  submitEmail:$('#submitEmail'), submitResults:$('#submitResults'), submitStatus:$('#submitStatus'),
};

function showLoading(msg){ if(refs.prompt) refs.prompt.textContent = msg; }
function showInlineStatus(msg){ if(refs.dataStatus) refs.dataStatus.textContent = msg; }

/* ----- small UI effects ----- */
function triggerShake(){
  refs.cardBody.classList.remove('shake');
  requestAnimationFrame(()=> {
    refs.cardBody.classList.add('shake');
    setTimeout(()=>refs.cardBody.classList.remove('shake'), 320);
  });
}

/* ----- mode / swap ----- */
function setMode(m){
  state.mode=m;
  refs.modeMcq.setAttribute('aria-pressed', m==='mcq');
  refs.modeType.setAttribute('aria-pressed', m==='type');

  refs.typewrap.hidden = m!=='type'; // Type input only in Type mode
  updateHintButtonState();
  saveToday();
  renderItem();
}
function setSwap(t){ state.swap=t; refs.swapToggle.setAttribute('aria-pressed', String(t)); saveToday(); renderItem(); }

/* ----- progress ----- */
function renderProgress(){
  refs.progress.innerHTML='';
  for(let k=0;k<10;k++){
    const btn=document.createElement('button');
    const rec=state.history[k];
    let cls='dot';
    if(rec){ if(rec.correct&&rec.everWrong) cls+=' fixed'; else if(rec.correct) cls+=' ok'; else cls+=' bad'; }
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
  const pool = idx(DATA && DATA.length).filter(i => i !== idxVal);
  const seed=hashStr(todayKey()+"#"+idxVal);
  const picks=seededShuffle(pool,seed).slice(0,3);
  const opts=[idxVal,...picks];
  const shuffled=seededShuffle(opts,seed+7);
  const out=[];
  for(let i=0;i<shuffled.length;i++){
    const ii = shuffled[i];
    out.push({ idx: ii, label: itemText(ii).answer });
  }
  return out;
}

/* Build MCQ UI */
function rebuildChoicesUI(idxVal, rec){
  const options = buildChoices(idxVal);
  const correctLabel = itemText(idxVal).answer;

  refs.choices.innerHTML = '';

  for(let q=0;q<options.length;q++){
    const o = options[q];
    const b=document.createElement('button');
    b.className='choice slide in-active';
    b.innerHTML = `<span class="label">${esc(o.label)}</span>`;
    b.dataset.choiceIdx=String(o.idx);

    if(rec && rec.user && rec.user === o.label){
      b.classList.add('chosen', rec.correct ? 'correct' : 'wrong');
      if(!rec.correct){ b.classList.add('eliminated'); }
    }
    if(rec && rec.correct && correctLabel === o.label){
      b.classList.add('chosen','correct');
    }

    b.addEventListener('click',()=>{
      if(state.mode==='type') return;                 // lock in Type mode
      if(b.classList.contains('eliminated')) return;  // ignore eliminated
      const ok=(o.idx===idxVal);
      markAnswer(ok,o.label);
      b.classList.add(ok?'correct':'wrong','chosen');

      if(!ok){
        b.classList.add('eliminated');
        renderProgress();
        triggerShake();
      } else {
        setTimeout(()=>next(),220);
      }
    });

    refs.choices.appendChild(b);
  }

  // In Type mode: blur text and make choices inert until solved
  const isType = state.mode==='type';
  if(isType){
    refs.choices.classList.toggle('blurred', !(rec && rec.correct));
  } else {
    refs.choices.classList.remove('blurred');
  }
}

/* ----- render ----- */
function renderItem(){
  if(!Array.isArray(DATA)) DATA = [];
  if(state.daily.length < 10){
    showLoading('Add at least 10 rows in your sheet to start.');
    refs.choices.innerHTML = '';
    refs.typewrap.hidden = true;
    return;
  }
  if(state.i>=10){ return showResult(); }

  renderProgress();

  const idxVal=state.daily[state.i];
  const txt=itemText(idxVal);
  const rec=state.history[state.i]||null;

  refs.prompt.textContent=txt.prompt;
  updateHintButtonState();

  // Always rebuild choices to match current question
  rebuildChoicesUI(idxVal, rec);

  if(state.mode==='type'){
    refs.typewrap.hidden = false;
    refs.typed.value = '';                      // clear on load
    if(state.hints[state.i]) applyHintType();   // add 2-char prefix if used
    refs.typed.focus();
  } else {
    refs.typewrap.hidden = true;
  }
}

/* ----- answers ----- */
function markAnswer(ok,user){
  const q=state.i, idxVal=state.daily[q], prev=state.history[q];
  if(!prev){ state.history[q]={idx:idxVal,correct:!!ok,user:toStr(user),everWrong:!ok}; }
  else { state.history[q]={...prev,idx:idxVal,correct:!!ok,user:toStr(user),everWrong:prev.everWrong||!ok}; }
  saveToday();

  const color = ok ? 'var(--ok)' : 'var(--bad)';
  const prevShadow = refs.card.style.boxShadow;
  refs.card.style.boxShadow = `0 0 0 3px ${color}, var(--shadow-card)`;
  setTimeout(()=>{ refs.card.style.boxShadow = prevShadow; }, 300);

  renderProgress();
}

/* ----- transitions ----- */
function animateTransition(fn,dir='forward'){
  const out=dir==='forward'?'out-left':'out-right', inf=dir==='forward'?'in-right':'in-left';
  refs.cardBody.classList.add('slide',out);
  setTimeout(()=>{
    refs.cardBody.classList.remove(out); fn(); refs.cardBody.classList.add(inf);
    requestAnimationFrame(()=>{
      refs.cardBody.classList.add('in-active');
      setTimeout(()=>{ refs.cardBody.classList.remove('slide','in-active',inf); },280);
    });
  },180);
}
function next(){ if(state.i<9){ animateTransition(()=>{state.i++; saveToday(); renderItem();},'forward'); } else { showResult(); } }
function prev(){ if(state.i>0){ animateTransition(()=>{state.i--; saveToday(); renderItem();},'back'); } }

/* ----- results overlay ----- */
function showResult(){
  state.finished=true; saveToday();
  const total=state.history.filter(h=>h && h.correct).length;
  refs.score.textContent=`${total}/10 correct`;
  refs.summary.textContent= total===10 ? 'Perfect! See you tomorrow.' : 'Nice work — check your selections below.';

  refs.resultsList.innerHTML='';
  for(let k=0;k<state.daily.length;k++){
    const idxVal=state.daily[k];
    const rec=state.history[k]||{user:''}; const base=basePair(idxVal);
    let chipClass='', label='';
    if(rec.user){
      if(rec.correct && rec.everWrong){ chipClass='fixed'; label='Corrected'; }
      else if(rec.correct){ chipClass='ok'; label='Correct'; }
      else { chipClass='bad'; label='Incorrect'; }
    }
    const selected = rec.user ? `<span class="chip ${chipClass}" title="${label}" aria-label="${label}">${esc(rec.user)}</span>` : '—';
    const row=document.createElement('div');
    row.className='rt-row';
    row.innerHTML=`<div>${esc(base.word)}</div><div>${esc(base.meaning)}</div><div>${selected}</div>`;
    refs.resultsList.appendChild(row);
  }
  refs.resultOverlay.hidden=false;
}

/* ----- reset helpers ----- */
function resetToday(newSet=null){
  state.i=0; state.history=[]; state.finished=false; state.hints=tenFalse();
  state.daily = newSet ?? pickDaily();
  saveToday();
  refs.resultOverlay.hidden=true;
  renderItem();
}

/* ----- hints ----- */
function updateHintButtonState(){ const used=!!state.hints[state.i]; refs.hintBtn.disabled=used; refs.hintBtn.title=used?'Hint already used':'Hint'; }
function applyHintMCQ(){
  const idxVal=state.daily[state.i], correct=itemText(idxVal).answer;
  const btns=[]; { const arr = refs.choices.querySelectorAll('.choice'); for(let i=0;i<arr.length;i++) btns.push(arr[i]); }
  const wrong=btns.filter(b=>b.textContent!==correct && !b.classList.contains('eliminated'));
  if(wrong.length<=1) return;
  const seed=hashStr(todayKey()+'::hint::'+state.i), selected=seededShuffle(wrong,seed).slice(0,2);
  for(let i=0;i<selected.length;i++){ selected[i].classList.add('eliminated'); }
}
function applyHintType(){ const idxVal=state.daily[state.i], txt=itemText(idxVal); if(!refs.typed.value) refs.typed.value=toStr(txt.answer).slice(0,2); }
function useHint(){ if(state.hints[state.i]) return; if(state.mode==='mcq') applyHintMCQ(); else applyHintType(); state.hints[state.i]=true; saveToday(); updateHintButtonState(); }

/* ----- submission helpers ----- */
function isValidEmail(s){ return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }
function buildPerQString(){
  let out=''; for(let k=0;k<10;k++){ const rec=state.history[k]; out += (rec && rec.correct) ? 'C' : 'I'; } return out;
}
// Build 10 cells (Q1..Q10), each: "selection | language | english | G/P"
function buildDetailCells(){
  const safe = (s)=> (s == null ? '' : String(s)).replace(/\r?\n/g,' ').trim();
  const out = [];
  for(let k=0;k<10;k++){
    const idxVal = state.daily[k];
    const rec    = state.history[k] || {};
    const base   = basePair(idxVal); // {word: language, meaning: english}
    const mark   = (rec && rec.correct && rec.everWrong) ? 'P' : 'G'; // P=needed attempts, G=first go
    const selection = safe(rec.user || '');
    out.push([selection, safe(base.word), safe(base.meaning), mark].join(' | '));
  }
  return out;
}

async function submitResults(){
  const email = toStr(refs.submitEmail?.value).trim();
  if(!email){ refs.submitStatus.textContent = 'Please enter your email.'; return; }
  if(!isValidEmail(email)){ refs.submitStatus.textContent = 'That email doesn’t look valid.'; return; }

  const date = localDateYMD();
  const perQ = buildPerQString();
  let totalCorrect = 0; for(let i=0;i<perQ.length;i++) if(perQ[i]==='C') totalCorrect++;

  // NEW: one cell per question (q1..q10)
  const cells = buildDetailCells(); // length 10

  const body = new URLSearchParams({
    userId: email,
    date,
    perQ,
    totalCorrect: String(totalCorrect),
    mode: 'summary' // harmless hint; server ignores for this option
  });
  for(let i=0;i<cells.length;i++){
    body.append(`q${i+1}`, cells[i]);  // q1..q10
  }

  refs.submitResults.disabled = true;
  refs.submitStatus.textContent = 'Submitting…';
  try{
    const res = await fetch(SCRIPT_ENDPOINT, { method: 'POST', body });
    if(!res.ok){ throw new Error(`HTTP ${res.status}`); }
    refs.submitStatus.textContent = 'Submitted ✔';
  }catch(err){
    refs.submitStatus.textContent = `Failed to submit: ${err.message}`;
  }finally{
    refs.submitResults.disabled = false;
  }
}

/* ----- wire up UI ----- */
refs.modeMcq.addEventListener('click',()=>setMode('mcq'));
refs.modeType.addEventListener('click',()=>setMode('type'));
refs.swapToggle.addEventListener('click',()=>{ const p=refs.swapToggle.getAttribute('aria-pressed')==='true'; setSwap(!p); });
refs.hintBtn.addEventListener('click',useHint);
refs.clearDay.addEventListener('click', ()=> { resetToday(state.daily); });

refs.check.addEventListener('click',()=>{
  const idxVal=state.daily[state.i], txt=itemText(idxVal);
  const user=toStr(refs.typed.value).trim();
  const answer=toStr(txt.answer);

  // Safe, bounded near (Levenshtein <=1) with no preallocated arrays
  function near(a,b){
    a=toStr(a); b=toStr(b);
    if(Math.abs(a.length-b.length)>1) return false;
    if(a.length>256 || b.length>256) return false;
    const m=[]; for(let j=0;j<=b.length;j++) m.push(j);
    for(let i=1;i<=a.length;i++){
      const n=[i];
      for(let j=1;j<=b.length;j++){
        const cost = (a[i-1]===b[j-1]) ? 0 : 1;
        const ins = m[j] + 1;
        const del = n[j-1] + 1;
        const sub = m[j-1] + cost;
        n[j] = ins < del ? (ins < sub ? ins : sub) : (del < sub ? del : sub);
      }
      for(let j=0;j<=b.length;j++) m[j]=n[j];
    }
    return m[b.length]<=1;
  }

  const ok = user.localeCompare(answer,undefined,{sensitivity:'base'})===0 || near(user, answer);
  markAnswer(ok,user);

  if(ok){
    refs.choices.classList.remove('blurred'); // reveal crisp text then advance
    setTimeout(()=>next(),220);
  }else{
    refs.typed.value = '';
    if(state.hints[state.i]) applyHintType();
    refs.typed.focus();
    triggerShake();
  }
});
refs.typed.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); refs.check.click(); } });

refs.closeOverlay.addEventListener('click',()=>{ refs.resultOverlay.hidden=true; });
refs.retry.addEventListener('click',()=>resetToday(state.daily));
refs.shuffle.addEventListener('click',()=>{
  const seed=Math.floor(Math.random()*1e9);
  const set=seededShuffle(idx(DATA && DATA.length),seed).slice(0,10);
  resetToday(set);
});

/* Results submission */
refs.submitResults.addEventListener('click', submitResults);

/* Optional data overlay controls */
if(refs.dataBtn){
  refs.dataBtn.addEventListener('click', ()=>{
    refs.dataUrl && (refs.dataUrl.value = localStorage.getItem('tsvSourceURL') || DEFAULT_TSV_URL);
    showInlineStatus('');
    if(refs.dataOverlay) refs.dataOverlay.hidden = false;
    refs.dataUrl && refs.dataUrl.focus();
  });
}
refs.closeDataOverlay && refs.closeDataOverlay.addEventListener('click', ()=>{ refs.dataOverlay.hidden=true; });
refs.cancelDataBtn && refs.cancelDataBtn.addEventListener('click', ()=>{ refs.dataOverlay.hidden=true; });
refs.loadDataBtn && refs.loadDataBtn.addEventListener('click', async ()=>{
  const v = toStr(refs.dataUrl.value).trim();
  if(!v){ showInlineStatus('Paste a Google Sheet link or TSV URL.'); return; }
  showInlineStatus('Loading…');
  try{
    const items = await fetchTSV(googleSheetToTSV(v));
    if(!Array.isArray(items) || items.length < 10){ showInlineStatus('Need ≥ 10 rows (Language + English).'); return; }
    localStorage.setItem('tsvSourceURL', googleSheetToTSV(v));
    DATA = items;
    resetToday(pickDaily());
    showInlineStatus(`Loaded ${items.length} rows.`);
    setTimeout(()=>{ refs.dataOverlay.hidden=true; }, 400);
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
  refs.appRoot.addEventListener('touchstart',onStart,{passive:true});
  refs.appRoot.addEventListener('touchmove',onMove,{passive:true});
  refs.appRoot.addEventListener('touchend',onEnd,{passive:true});
})();

/* Init: AUTO-LOAD TSV */
refs.dateLabel.textContent=new Date().toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric'});

(async function init(){
  showLoading('Loading word list…');
  let sourceUrl = localStorage.getItem('tsvSourceURL') || DEFAULT_TSV_URL;
  let items = [];
  try{ items = await fetchTSV(googleSheetToTSV(sourceUrl)); }
  catch(e){
    if(sourceUrl !== DEFAULT_TSV_URL){
      try{ items = await fetchTSV(DEFAULT_TSV_URL); sourceUrl = DEFAULT_TSV_URL; } catch{}
    }
  }
  DATA = (Array.isArray(items) && items.length >= 10) ? items : DEMO_DATA;
  if(Array.isArray(items) && items.length >= 10) localStorage.setItem('tsvSourceURL', sourceUrl);

  const saved = loadToday();
  if(saved && Array.isArray(saved.daily) && saved.daily.length===10){
    Object.assign(state,saved);
    if(!Array.isArray(state.hints)||state.hints.length!==10) state.hints=tenFalse();
    const maxIdx = Math.max.apply(null, state.daily);
    if(!Number.isFinite(maxIdx) || maxIdx >= DATA.length){
      state.daily = pickDaily();
      state.i = 0; state.history = []; state.hints = tenFalse(); state.finished=false; saveToday();
    }
    setMode(state.mode);
    if(state.finished){ showResult(); }
  } else {
    state.daily = pickDaily();
    saveToday();
    setMode('mcq');
  }
})();