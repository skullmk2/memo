/* 메모 앱 화면 */
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ls = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
};
const PAGE = 80, MAX_MB = 20, MAX_FILES = 10, FILE_CACHE = 'memo-files-v1';
const isPic = f => /^image\//.test(f.mime || '');
const msg = e => String((e && e.message) || e);

let memos = [], full = false, limitN = PAGE, loaded = false, fromCache = true;
let settings = {}, tokens = [], worker = {}, push = 'off';
let atts = [], sending = 0;
const progress = {}, opened = new Set();
let look = document.documentElement.dataset.look, sel = '';      // 모양(post·chat·line), 메뉴를 연 메모
let jumpTo = readHash();

/* ---------- 목록 ---------- */
const pad = n => String(n).padStart(2, '0');
const dayKey = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
function dayLabel(t) {
  const d = new Date(t), now = new Date(), y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dayKey(d) === dayKey(now)) return '오늘';
  if (dayKey(d) === dayKey(y)) return '어제';
  return (d.getFullYear() !== now.getFullYear() ? d.getFullYear() + '년 ' : '') + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + '일월화수목금토'[d.getDay()] + '요일';
}
const timeLabel = t => new Date(t).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
const shortDay = t => { const l = dayLabel(t); return l === '오늘' ? '' : l.replace(/ .요일$/, ''); };
const sizeLabel = n => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB';
function linkify(s) {
  let out = '', last = 0;
  s.replace(/https?:\/\/[^\s<>"']+/g, (u, i) => {
    const t = u.replace(/[.,)\]}!?]+$/, '');
    out += esc(s.slice(last, i)) + `<a href="${esc(t)}" target="_blank" rel="noopener">${esc(t)}</a>`;
    last = i + t.length; return u;
  });
  return out + esc(s.slice(last));
}
function fileState(m, f) {
  if (f.status === 'ok') return '';
  if (f.status === 'fail') return '저장 실패';
  if (progress[m.id] != null) return '올리는 중 ' + progress[m.id] + '%';
  return Date.now() - m.created > 15 * 60000 ? '아직 저장 안 됨' : '저장하는 중';
}
const svg = d => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const IC = {
  pc: svg('<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M9 20h6"/>'), ph: svg('<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>'), ok: svg('<path d="m5 13 4.5 4.5L19 7"/>'),
  todo: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>'), del: svg('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>'),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/>')
};
const isPhone = m => !/^(PC|맥)$/.test(m.by || '');
// 서버 저장이 늦어질 때만 '보내는 중' 표시 (금방 끝나면 안 보여줌)
const SLOW = 3000, waiting = new Map();
let slowT = 0;
function trackPending() {
  const now = Date.now(), live = new Set(memos.filter(m => m.pending).map(m => m.id));
  waiting.forEach((t, id) => { if (!live.has(id)) waiting.delete(id); });
  live.forEach(id => { if (!waiting.has(id)) waiting.set(id, now); });
  const left = [...waiting.values()].map(t => t + SLOW - now).filter(n => n > 0);
  clearTimeout(slowT);
  if (left.length) slowT = setTimeout(render, Math.min(...left) + 20);
}
const isSlow = m => m.pending && Date.now() - (waiting.get(m.id) || Date.now()) >= SLOW;
function memoHtml(m) {
  const pics = m.files.filter(f => isPic(f) && f.thumb), rest = m.files.filter(f => !(isPic(f) && f.thumb));
  const long = m.text.length > 700 || m.text.split('\n').length > 16;
  const open = opened.has(m.id), on = sel === m.id;
  let h = '<div class="bub">';
  if (pics.length) h += `<div class="pics ${pics.length === 1 ? 'one' : ''}">` + pics.map(f => {
    const st = fileState(m, f);
    return `<button class="pic" data-file="${f.id}" aria-label="${esc(f.name)} 크게 보기"><img src="${esc(f.thumb)}" ${f.w ? `width="${f.w}" height="${f.h}"` : ''} alt="">${st ? `<i>${st}</i>` : ''}</button>`;
  }).join('') + '</div>';
  if (rest.length) h += '<div class="files">' + rest.map(f => `<button class="file" data-file="${f.id}">${IC.file}
    <span><b>${esc(f.name)}</b><small>${[sizeLabel(f.size), fileState(m, f)].filter(Boolean).join(', ')}</small></span></button>`).join('') + '</div>';
  if (m.text) h += `<div class="txt ${long && !open ? 'cut' : ''}">${linkify(m.text)}</div>` + (long ? `<button class="link more" data-act="more">${open ? '접기' : '더 보기'}</button>` : '');
  if (m.todo && look === 'line') h += `<div class="tag-l">✓ ${esc(m.todo)}로 보냄</div>`;
  h += '</div>';
  // 쪽지는 날짜 구분줄이 없어서 오늘이 아니면 날짜를 적고, 메뉴를 열면 시각까지 보여줌
  const day = look === 'post' ? shortDay(m.created) : '', time = timeLabel(m.created);
  const when = isSlow(m) ? '보내는 중' : day && !on ? day : (day ? day + ' ' : '') + time;
  h += `<div class="meta"><button class="tm" data-act="menu" aria-expanded="${on}" aria-label="${esc(m.by)}에서 ${esc(day)} ${time}, 메뉴">${look === 'chat' ? '' : isPhone(m) ? IC.ph : IC.pc}<span>${when}</span></button>`
    + (m.todo && look !== 'line' ? `<span class="tag">${look === 'chat' ? '✓ ' : IC.todo}${esc(m.todo)}</span>` : '') + '</div>';
  if (m.text && look !== 'chat') h += `<button class="cp" data-act="copy" aria-label="복사" title="복사">${IC.copy}</button>`;
  if (on) h += '<div class="menu-w"><div class="menu">' + (m.text && look === 'chat' ? `<button data-act="copy">${IC.copy}복사</button>` : '')
    + `<button data-act="todo">${IC.todo}할일로</button><button data-act="del">${IC.del}삭제</button></div></div>`;
  return h;
}
const nodes = new Map();
const newestTop = () => look !== 'chat';
function atNew() { const b = $('list'); return newestTop() ? b.scrollTop < 60 : b.scrollHeight - b.scrollTop - b.clientHeight < 80; }
function render() {
  trackPending();
  const box = $('list'), wrap = $('msgs'), top = newestTop();
  const near = atNew(), edge = box.getBoundingClientRect().top;
  // 읽던 자리: 화면 맨 위에 걸친 메모를 기억해 뒀다가 그대로 맞춤
  const hold = [...wrap.children].find(e => e.dataset.id && e.getBoundingClientRect().bottom > edge + 1), holdY = hold && hold.getBoundingClientRect().top;
  const list = memos.filter(m => !m.deletedAt).sort((a, b) => top ? b.created - a.created : a.created - b.created);
  const newest = list.length ? list[top ? 0 : list.length - 1].id : '';
  const today = dayKey(new Date());
  $('ttl').textContent = look === 'line' ? (new Date().getMonth() + 1) + '월 ' + new Date().getDate() + '일' : '메모';
  const want = [], older = ['older', '', '<button class="link">이전 메모 더 보기</button>', 'day'];
  if (full && !top) want.push(older);
  if (!list.length && loaded) want.push(['empty', '', '아직 메모가 없어요.<br>여기에 남기면 로그인한 모든 기기에 바로 떠요.', 'empty']);
  let day = look === 'line' ? today : '', prevDev = '';
  list.forEach(m => {
    const k = dayKey(new Date(m.created));
    if (look !== 'post' && k !== day) { day = k; prevDev = ''; want.push(['d' + k, '', dayLabel(m.created), 'day']); }
    want.push([m.id, m.id, memoHtml(m), 'm' + (m.dev === FB.devId ? ' mine' : '') + (isPhone(m) ? ' ph' : '') + (prevDev && prevDev !== m.dev ? ' turn' : '') + (sel === m.id ? ' sel' : '')]);
    prevDev = m.dev;
  });
  if (full && top) want.push(older);
  const keep = new Set(want.map(w => w[0]));
  nodes.forEach((n, k) => { if (!keep.has(k)) { n.el.remove(); nodes.delete(k); } });
  let prev = null, added = false;
  want.forEach(([k, id, html, cls]) => {
    let n = nodes.get(k);
    if (!n) { n = { el: document.createElement('div'), html: null, cls: '' }; if (id) { n.el.dataset.id = id; added = added || id === newest; } nodes.set(k, n); }
    if (n.cls !== cls) { n.el.className = cls; n.cls = cls; }
    if (n.html !== html) {
      const focus = n.el.contains(document.activeElement) && document.activeElement.dataset.act === 'menu';
      n.el.innerHTML = html; n.html = html;
      if (focus) n.el.querySelector('.tm').focus({ preventScroll: true });
    }
    const next = prev ? prev.nextSibling : wrap.firstChild;
    if (next !== n.el) wrap.insertBefore(n.el, next);
    prev = n.el;
  });
  layout();
  const keepPlace = () => { if (hold && hold.isConnected) box.scrollTop += hold.getBoundingClientRect().top - holdY; };
  if (render.older) { keepPlace(); render.older = false; }
  else if (render.stick || (near && (!top || added))) { toNew(); render.stick = false; }
  else if (!near) { keepPlace(); if (added) $('newPill').hidden = false; }
  if (jumpTo && nodes.has(jumpTo)) { const id = jumpTo; jumpTo = ''; setTimeout(() => highlight(id), 60); }
  renderSync();
}
/** 붙임쪽지: 높이가 다른 쪽지를 빈틈없이 채우기 */
function layout() {
  const els = [...$('msgs').children];
  if (look !== 'post') { els.forEach(e => { e.style.gridRowEnd = ''; }); return; }
  const gap = innerWidth >= 700 ? 16 : 12;
  const hs = els.map(e => e.getBoundingClientRect().height);
  els.forEach((e, i) => { const v = 'span ' + Math.ceil((hs[i] + gap) / 4); if (e.style.gridRowEnd !== v) e.style.gridRowEnd = v; });
}
let layW = 0;
new ResizeObserver(() => { const w = $('msgs').clientWidth; if (w !== layW) { layW = w; layout(); } }).observe($('msgs'));
function toNew(smooth) {
  const b = $('list');
  b.scrollTo({ top: newestTop() ? 0 : b.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  $('newPill').hidden = true;
}
$('list').addEventListener('scroll', () => { if (atNew()) $('newPill').hidden = true; }, { passive: true });

/* ---------- 모양 ---------- */
const BAR = { post: ['#d5dcd8', '#1b1f1d'], chat: ['#ffffff', '#121214'], line: ['#ffffff', '#17202a'] };
function setLook(v) {
  look = v; ls.set('memo_look', v); document.documentElement.dataset.look = v;
  document.querySelectorAll('meta[name=theme-color]').forEach((m, i) => { m.content = BAR[v][i]; });
  sel = ''; $('newPill').hidden = true; render.stick = true; render(); grow();
}
function select(id) {
  sel = sel === id ? '' : id; render();
  const n = sel && nodes.get(sel);
  if (n) n.el.scrollIntoView({ block: 'nearest' });
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sel && !document.querySelector('dialog[open]')) select(sel); });
function highlight(id) {
  const n = nodes.get(id); if (!n) return;
  n.el.scrollIntoView({ block: 'center' });
  n.el.classList.add('hit'); setTimeout(() => n.el.classList.remove('hit'), 2200);
}
function readHash() { const m = location.hash.match(/#m=([^&]+)/); if (m) history.replaceState(null, '', location.pathname); return m ? decodeURIComponent(m[1]) : ''; }
function openMemo(id) { if (!id) return; if (nodes.has(id)) highlight(id); else jumpTo = id; }
window.addEventListener('hashchange', () => openMemo(readHash()));
function renderSync() {
  $('sync').textContent = !navigator.onLine ? '오프라인이에요. 연결되면 보내져요' : !loaded || (fromCache && !memos.length) ? '불러오는 중' : '';
}
window.addEventListener('online', renderSync); window.addEventListener('offline', renderSync);

$('msgs').addEventListener('click', e => {
  const b = e.target.closest('button'), el = e.target.closest('[data-id]');
  if (!b) {
    if (e.target.closest('a') || String(getSelection())) return;      // 링크 열기, 글자 선택은 그대로
    if (el) select(el.dataset.id); else if (sel) select(sel);
    return;
  }
  if (!el) { render.older = true; limitN += PAGE; FB.listen(limitN); return; }
  const m = memos.find(x => x.id === el.dataset.id); if (!m) return;
  if (b.dataset.file) return openFile(m, m.files.find(f => f.id === b.dataset.file));
  const a = b.dataset.act;
  if (a === 'copy') copy(m.text, b);
  else if (a === 'menu') select(m.id);
  else if (a === 'todo') openTodo(m);
  else if (a === 'more') { opened.has(m.id) ? opened.delete(m.id) : opened.add(m.id); render(); }
  else if (a === 'del') {
    sel = '';
    FB.remove(m.id).catch(fail('지우지 못했어요'));
    toast('메모를 지웠어요', '되돌리기', () => FB.restore(m.id).catch(fail('되돌리지 못했어요')), true);
  }
});
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    if (!ok) return toast('복사하지 못했어요');
  }
  const icon = btn.classList.contains('cp'), old = btn.dataset.old || (btn.dataset.old = btn.innerHTML);
  btn.innerHTML = IC.ok + (icon ? '' : '복사됨'); if (icon) btn.setAttribute('aria-label', '복사됨');
  clearTimeout(btn.t); btn.t = setTimeout(() => { btn.innerHTML = old; if (icon) btn.setAttribute('aria-label', '복사'); }, 1400);
}

/* ---------- 알림 막대 ---------- */
let toastT = 0;
function toast(text, label, fn, stay) {
  clearTimeout(toastT);
  const t = $('toast'); t.innerHTML = `<span>${esc(text)}</span>` + (label ? `<button>${esc(label)}</button>` : '') + (stay ? '<button aria-label="닫기">✕</button>' : '');
  const bs = t.querySelectorAll('button');
  if (label) bs[0].onclick = () => { t.hidden = true; fn(); };
  if (stay) bs[bs.length - 1].onclick = () => { t.hidden = true; };
  t.style.bottom = Math.max(20, window.innerHeight - (look === 'line' ? $('app').getBoundingClientRect().bottom - 10 : $('comp').getBoundingClientRect().top - 10)) + 'px';
  t.hidden = false;
  if (!stay) toastT = setTimeout(() => { t.hidden = true; }, 3500);
}
const fail = what => e => toast(what + ': ' + msg(e));

/* ---------- 쓰기 ---------- */
const inp = $('inp');
function grow() { inp.style.height = 'auto'; inp.style.height = inp.scrollHeight + 'px'; $('sendBtn').disabled = !inp.value.trim() && !atts.length; }
inp.addEventListener('input', () => { ls.set('memo_draft', inp.value); grow(); });
const pcKeys = matchMedia('(hover:hover) and (pointer:fine)');
inp.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && pcKeys.matches) { e.preventDefault(); submit(); }
});
$('form').addEventListener('submit', e => { e.preventDefault(); submit(); });
function submit() {
  const text = inp.value.trim(), files = atts;
  if (!text && !files.length) return;
  inp.value = ''; ls.set('memo_draft', ''); atts = []; renderAtts(); grow();
  render.stick = true;
  const mode = settings.alert || 'ask';
  if (files.length) sending++;
  FB.send({ text, files, push: mode === 'always' || (mode === 'ask' && ls.get('memo_bell') !== 'off') }, (id, p) => {
    if (p == null) delete progress[id]; else progress[id] = p;
    render();
  }).catch(e => {
    if (!inp.value) { inp.value = text; ls.set('memo_draft', text); }
    if (files.length && !atts.length) { atts = files; renderAtts(); }
    grow(); toast('다 보내지 못했어요: ' + msg(e));
  }).finally(() => { if (files.length) sending--; });
  if (pcKeys.matches) inp.focus();
}
window.addEventListener('beforeunload', e => { if (sending) e.preventDefault(); });

const BELL = '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 0 0 4 0"/>';
function renderBell() {
  const on = ls.get('memo_bell') !== 'off', b = $('bell');
  b.hidden = (settings.alert || 'ask') !== 'ask';
  b.classList.toggle('on', on);
  b.innerHTML = `<svg viewBox="0 0 24 24">${BELL}${on ? '' : '<path d="M3 3l18 18"/>'}</svg>`;
  b.setAttribute('aria-label', '보낼 때 알림'); b.setAttribute('aria-pressed', on); b.title = on ? '알림과 함께 보내기' : '알림 없이 보내기';
}
function toggleBell() {
  const on = ls.get('memo_bell') === 'off'; ls.set('memo_bell', on ? 'on' : 'off'); renderBell();
  toast(on ? '다른 기기에 알림이 가요' : '알림 없이 보내요');
}

/* 붙이기 */
async function addFiles(list) {
  for (const file of [...list]) {
    if (worker.ready === false) { toast('파일을 보내려면 Apps Script를 새 버전으로 배포해야 해요'); return; }
    if (file.size > MAX_MB * 1048576) { toast(file.name + ': ' + MAX_MB + 'MB까지 보낼 수 있어요'); continue; }
    if (!file.size) { toast((file.name || '파일') + ': 빈 파일이거나 폴더예요'); continue; }
    if (atts.length >= MAX_FILES) { toast('한 번에 ' + MAX_FILES + '개까지 보낼 수 있어요'); break; }
    const a = { file, thumb: '', w: 0, h: 0 };
    atts.push(a);
    if (/^image\//.test(file.type)) Object.assign(a, await thumbOf(file));
  }
  renderAtts(); grow();
}
function thumbOf(file) {
  return new Promise(done => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const w = im.naturalWidth, h = im.naturalHeight, k = Math.min(1, 480 / Math.max(w, h));
      const c = document.createElement('canvas'); c.width = Math.max(1, w * k); c.height = Math.max(1, h * k);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); done({ thumb: c.toDataURL('image/jpeg', .72), w, h });
    };
    im.onerror = () => { URL.revokeObjectURL(url); done({}); };
    im.src = url;
  });
}
function renderAtts() {
  $('atts').hidden = !atts.length;
  $('atts').innerHTML = atts.map((a, i) => `<div class="att">${a.thumb ? `<img src="${a.thumb}" alt="">` : ''}<span>${esc(a.file.name)}</span><button type="button" data-i="${i}" aria-label="빼기">✕</button></div>`).join('');
}
$('atts').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { atts.splice(+b.dataset.i, 1); renderAtts(); grow(); } });
$('pick').addEventListener('change', e => { addFiles(e.target.files).then(() => { e.target.value = ''; }); });
document.addEventListener('paste', e => { const f = e.clipboardData && e.clipboardData.files; if (f && f.length && $('login').hidden) { e.preventDefault(); addFiles(f); } });
let dragN = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragenter', e => { if (hasFiles(e)) { dragN++; $('drop').hidden = false; } });
document.addEventListener('dragleave', e => { if (hasFiles(e) && --dragN <= 0) { dragN = 0; $('drop').hidden = true; } });
document.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener('drop', e => { if (hasFiles(e)) { e.preventDefault(); dragN = 0; $('drop').hidden = true; addFiles(e.dataTransfer.files); } });

/* ---------- 파일 보기 ---------- */
let viewUrl = '';
$('view').addEventListener('close', () => { if (viewUrl) URL.revokeObjectURL(viewUrl); viewUrl = ''; $('vB').innerHTML = ''; });
async function fetchFile(m, f) {
  const key = './_file/' + f.id;
  const c = await caches.open(FILE_CACHE).catch(() => null);
  const hit = c && await c.match(key).catch(() => null);
  if (hit) return hit.blob();
  const b = await FB.getFile(m.id, f);
  if (c) (async () => { await c.put(key, new Response(b, { headers: { 'Content-Type': f.mime } })); const ks = await c.keys(); for (const k of ks.slice(0, Math.max(0, ks.length - 40))) await c.delete(k); })().catch(() => {});
  return b;
}
async function openFile(m, f) {
  if (!f) return;
  if (f.status !== 'ok') {
    return toast(f.status === 'fail' ? '드라이브에 저장하지 못한 파일이에요. 다시 보내 주세요' : Date.now() - m.created > 15 * 60000 ? '끝까지 올라오지 않은 파일이에요. 다시 보내 주세요' : '아직 저장하는 중이에요. 잠시 뒤에 열어 주세요');
  }
  const pic = isPic(f) && f.thumb, drive = 'https://drive.google.com/file/d/' + encodeURIComponent(f.driveId) + '/view';
  $('vT').textContent = f.name;
  $('vB').innerHTML = (pic ? `<img id="vImg" src="${esc(f.thumb)}" alt="${esc(f.name)}">` : '') + `<p id="vS">${sizeLabel(f.size)}, 불러오는 중</p>
    <div class="row"><button class="btn pri" id="vSave" disabled>저장</button><a class="btn" style="text-decoration:none;color:inherit" href="${drive}" target="_blank" rel="noopener">드라이브에서 열기</a></div>`;
  $('view').showModal();
  const mine = $('vS');
  try {
    const blob = await fetchFile(m, f);
    if (!mine.isConnected) return;
    viewUrl = URL.createObjectURL(blob);
    if (pic) { const im = new Image(); im.onload = () => { if ($('vImg')) $('vImg').src = im.src; }; im.src = viewUrl; }
    mine.textContent = sizeLabel(f.size);
    const file = new File([blob], f.name, { type: f.mime });
    const share = !pcKeys.matches && navigator.canShare && navigator.canShare({ files: [file] });
    const b = $('vSave'); b.disabled = false; b.textContent = share ? '저장·공유' : '저장';
    b.onclick = () => {
      if (share) return navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') toast('공유하지 못했어요: ' + msg(e)); });
      const a = document.createElement('a'); a.href = viewUrl; a.download = f.name; a.click();
    };
  } catch (e) { if (mine.isConnected) mine.textContent = '여기서 불러오지 못했어요. 드라이브에서 열어 주세요. (' + msg(e) + ')'; }
}

/* ---------- 할일로 보내기 ---------- */
function dialog(title, html) { $('dlgT').textContent = title; $('dlgB').innerHTML = html; if (!$('dlg').open) $('dlg').showModal(); }
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
async function openTodo(m) {
  const lines = (m.text || m.files.map(f => f.name).join(', ')).split('\n').map(s => s.trim());
  const i = lines.findIndex(Boolean), title = lines[i] || '메모', rest = lines.slice(i + 1).join('\n').trim();
  const cats = await FB.todoCats();
  dialog('할일로 보내기', `<p style="color:var(--text)">${esc(title)}</p>${rest ? '<p>나머지 줄은 할일의 메모로 들어가요.</p>' : ''}${m.files.length ? '<p>사진·파일은 메모 앱에만 남아요.</p>' : ''}
    ${m.todo ? `<p>이미 ${esc(m.todo)}로 보낸 메모예요. 다시 보내면 하나 더 생겨요.</p>` : ''}<h3>어디에 넣을까요?</h3><div class="row">${cats.map(c => `<button class="btn">${esc(c)}</button>`).join('')}</div>`);
  $('dlgB').querySelectorAll('.row .btn').forEach((b, k) => b.onclick = () => {
    $('dlg').close();
    FB.toTodo(m.id, cats[k], title, rest).catch(fail('할일로 보내지 못했어요'));
    toast('할일 앱의 ' + cats[k] + '에 넣었어요');
  });
}

/* ---------- 설정 ---------- */
const LOOKS = [
  ['post', '붙임쪽지', '<rect width="90" height="72" fill="#d5dcd8"/><path d="M8 9h34v19l-5 5H8zM8 38h34v20l-5 5H8z" fill="#ffe27a"/><path d="M48 9h34v27l-5 5H48z" fill="#bfe0f5"/><path d="M48 46h34v12l-5 5H48z" fill="#ffe27a"/>'],
  ['chat', '말풍선', '<rect width="90" height="72" fill="#fff"/><rect x="8" y="10" width="42" height="13" rx="6.5" fill="#e4e4e8"/><rect x="34" y="29" width="48" height="13" rx="6.5" fill="#ffc2cf"/><rect x="8" y="48" width="32" height="13" rx="6.5" fill="#e4e4e8"/>'],
  ['line', '줄노트', '<rect width="90" height="72" fill="#fff"/><path d="M0 18h90v1H0zM0 36h90v1H0zM0 54h90v1H0z" fill="#b9cadb"/><path d="M22 0h1.5v72H22z" fill="#f0a3a3"/><path d="M30 8h34v3H30zM30 26h44v3H30zM30 44h26v3H30zM30 62h38v3H30z" fill="#16283c"/>']
];
let setOpen = false;
$('dlg').addEventListener('close', () => { setOpen = false; });
function openSettings() { setOpen = true; renderSettings(); }
const PUSH_TEXT = {
  on: '이 기기에서 알림을 받고 있어요.', off: '이 기기는 알림을 받지 않아요.',
  needHome: '아이폰은 홈 화면에 추가한 앱에서만 알림을 받을 수 있어요. 사파리의 공유 버튼에서 홈 화면에 추가를 누른 뒤, 그 아이콘으로 열어 주세요.',
  denied: '알림이 막혀 있어요. 기기나 브라우저 설정에서 이 앱의 알림을 허용해 주세요.', unsupported: '이 브라우저는 알림을 지원하지 않아요.'
};
function workerText() {
  return !worker.url ? '할일 앱 설정에 작업 담당 주소가 없어요. 주소를 넣어야 알림과 파일을 쓸 수 있어요.'
    : worker.ok === null ? '연결을 확인하는 중이에요.' : worker.ok === false ? '작업 담당에 연결하지 못했어요: ' + worker.error
    : worker.ready ? '' : 'Apps Script가 예전 버전이에요. 새 코드로 배포하면 알림과 파일을 쓸 수 있어요.';
}
function renderSettings() {
  const mode = settings.alert || 'ask', w = workerText();
  dialog('설정', `${w ? `<h3>확인이 필요해요</h3><p>${esc(w)}</p>` : ''}
    <h3>모양</h3><div class="looks">${LOOKS.map(([v, l, d]) => `<label><input type="radio" name="look" value="${v}" ${look === v ? 'checked' : ''}><svg viewBox="0 0 90 72" aria-hidden="true">${d}</svg><span>${l}</span></label>`).join('')}</div>
    <p>이 기기에만 적용돼요.</p>
    <h3>이 기기 (${esc(FB.device)})</h3><p>${PUSH_TEXT[push]}</p>
    <div class="row">${push === 'off' ? '<button class="btn pri" data-s="on">알림 받기</button>' : ''}${push === 'on' ? '<button class="btn" data-s="test">테스트 알림</button><button class="btn" data-s="off">알림 끄기</button>' : ''}</div>
    <h3>메모를 보낼 때 알림</h3>
    ${[['ask', '보낼 때마다 종 버튼으로 고르기'], ['always', '항상 알리기'], ['never', '알리지 않기']].map(([v, l]) => `<label class="opt"><input type="radio" name="al" value="${v}" ${mode === v ? 'checked' : ''}>${l}</label>`).join('')}
    <p>보낸 기기에는 알림이 가지 않아요.</p>
    <h3>알림 받는 기기</h3><p>${tokens.length ? tokens.map(t => esc(t.device) + (t.dev === FB.devId ? ' (이 기기)' : '')).join(', ') : '아직 없어요'}</p>
    <h3>계정</h3><p>${esc(FB.email())}</p><div class="row"><button class="btn" data-s="logout">로그아웃</button></div>`);
}
$('dlgB').addEventListener('change', e => { if (e.target.name === 'look') return setLook(e.target.value); if (e.target.name === 'al') { settings.alert = e.target.value; renderBell(); FB.saveSettings({ alert: e.target.value }).catch(fail('저장하지 못했어요')); } });
$('dlgB').addEventListener('click', async e => {
  const s = e.target.dataset && e.target.dataset.s; if (!s) return;
  e.target.disabled = true;
  if (s === 'on') await turnOn();
  if (s === 'off') { await FB.disablePush().catch(fail('끄지 못했어요')); push = await FB.pushStatus(); }
  if (s === 'test') { FB.testPush().catch(fail('보내지 못했어요')); toast('곧 이 기기로 알림이 와요'); }
  if (s === 'logout') { $('dlg').close(); return FB.logout(); }
  if (setOpen) renderSettings();
  renderNote();
});
async function turnOn() {
  try { push = await FB.enablePush(); if (push === 'on') toast('이제 이 기기로 알림이 와요'); } catch (e) { toast('알림을 켜지 못했어요: ' + msg(e)); }
}

/* 위쪽 안내: 처음 한 번 알림 켜기 */
function renderNote() {
  const show = loaded && !ls.get('memo_note') && (push === 'off' || push === 'needHome');
  $('note').hidden = !show; if (!show) return;
  $('noteText').textContent = push === 'off' ? '메모가 오면 이 기기로 알려드릴까요?' : '홈 화면에 추가하면 앱처럼 쓰고 알림도 받을 수 있어요';
  $('noteBtn').textContent = push === 'off' ? '알림 받기' : '방법 보기';
  $('noteBtn').onclick = async () => { if (push === 'off') { await turnOn(); renderNote(); } else openSettings(); };
}
$('noteX').onclick = () => { ls.set('memo_note', '1'); renderNote(); };

/* ---------- 로그인 ---------- */
$('lgForm').addEventListener('submit', e => {
  e.preventDefault(); $('lgErr').textContent = ''; $('lgBtn').disabled = true;
  FB.login($('lgEmail').value.trim(), $('lgPw').value).then(() => { $('lgPw').value = ''; }).catch(err => {
    const c = String((err && err.code) || '');
    $('lgErr').textContent = /invalid-credential|wrong-password|user-not-found|invalid-email/.test(c) ? '이메일 또는 비밀번호가 맞지 않아요'
      : /too-many-requests/.test(c) ? '시도가 너무 많아요. 잠시 후 다시 해 주세요' : /network/.test(c) ? '인터넷 연결을 확인해 주세요' : '로그인하지 못했어요: ' + msg(err);
  }).finally(() => { $('lgBtn').disabled = false; });
});
$('lgReset').onclick = () => {
  const em = $('lgEmail').value.trim();
  if (!em) { $('lgErr').textContent = '이메일을 먼저 입력해 주세요'; return; }
  FB.resetPassword(em).then(() => toast('재설정 메일을 보냈어요')).catch(e => { $('lgErr').textContent = '보내지 못했어요: ' + msg(e); });
};

/* ---------- 키보드가 올라오면 화면 높이 맞추기 ---------- */
const vv = window.visualViewport;
function fit() {
  const b = $('list'), end = !newestTop() && atNew();
  document.documentElement.style.setProperty('--h', vv.height + 'px');
  $('app').style.transform = vv.offsetTop ? `translateY(${vv.offsetTop}px)` : '';
  $('app').classList.toggle('kb', window.innerHeight - vv.height > 120);
  if (end) b.scrollTop = b.scrollHeight;
}
if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); }

/* ---------- 시작 ---------- */
function boot() {
  if (vv) fit();
  document.querySelectorAll('meta[name=theme-color]').forEach((m, i) => { m.content = BAR[look][i]; });
  inp.value = ls.get('memo_draft'); grow(); renderBell();
  FB.onAuth(async user => {
    $('login').hidden = !!user;
    if (!user) { FB.stop(); memos = []; loaded = false; full = false; tokens = []; render(); renderNote(); return; }
    FB.start({
      onMemos(list, st) { memos = list; full = st.full; fromCache = st.fromCache; if (!loaded && (list.length || !st.fromCache)) { loaded = true; render.stick = true; renderNote(); }
        if (list.some(m => !m.deletedAt) && !ls.get('memo_tip')) { ls.set('memo_tip', '1'); toast('메모를 누르면 할일로 보내거나 지울 수 있어요'); } render(); },
      onSettings(s) { settings = s; renderBell(); if (setOpen) renderSettings(); },
      onPush(t) { tokens = t; if (setOpen) renderSettings(); },
      onWorker(w) { worker = w; if (setOpen) renderSettings(); },
      onError(e) { toast(/permission/.test(String(e.code)) ? '이 계정은 쓸 수 없어요' : '불러오지 못했어요: ' + msg(e)); }
    }, limitN);
    push = await FB.pushStatus(); renderNote();
  });
  FB.swReady.then(reg => {
    if (!reg) return;
    navigator.serviceWorker.addEventListener('message', e => {
      const d = e.data || {};
      if (d.type === 'open-memo') return openMemo(d.id);
      // 같은 브라우저에서 할일 앱 푸시가 이 창으로 넘어오면 대신 띄워줌 (안 그러면 알림이 사라짐)
      const link = (d.fcmOptions && d.fcmOptions.link) || '';
      if (d.isFirebaseMessaging && d.messageType === 'push-received' && d.notification && !link.includes('/memo/')) {
        reg.showNotification(d.notification.title, { body: d.notification.body, icon: d.notification.icon, tag: d.notification.tag, data: { link } });
      }
    });
  });
  // 자정이 지나면 '오늘' 표시 고치기
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && loaded) render(); });
}
if (window.FB) boot(); else window.addEventListener('fb-ready', boot, { once: true });
