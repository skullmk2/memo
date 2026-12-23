/*
 * 메모 앱 ↔ Firebase 연결층 (화면 코드는 window.FB 로만 씀)
 * - 할일 앱과 같은 프로젝트, 데이터는 users/{uid}/memos 에 따로
 * - meta/memoState(설정), meta/memoPush(푸시 기기), uploads(파일 조각), jobs(작업 담당에게 맡기는 일)
 * - 작업 담당 = 할일 앱의 Apps Script 웹앱 (주소는 config/app)
 */
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, updateDoc, writeBatch, getDoc, query, orderBy, limit
} from 'firebase/firestore';
import { getMessaging, getToken, isSupported } from 'firebase/messaging';
import { firebaseConfig, VAPID_KEY } from './config.js';

// 이름을 따로 줘서 로그인·오프라인 저장이 할일 앱과 섞이지 않게 함
const app = initializeApp(firebaseConfig, 'memo');
const auth = getAuth(app);
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  db = initializeFirestore(app, {});
}

let uid = '';
const at = (...p) => doc(db, 'users', uid, ...p);
const col = name => collection(db, 'users', uid, name);
const rid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ls = {
  get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } },
  set(k, v) { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch (e) {} }
};

/* ---------- 이 기기 ---------- */
let devId = ls.get('memo_dev');
if (!devId) { devId = rid('d'); ls.set('memo_dev', devId); }
const ua = navigator.userAgent;
const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const device = /iPhone/.test(ua) ? '아이폰' : isIOS ? '아이패드' : /Android/.test(ua) ? '안드로이드' : /Mac/.test(ua) ? '맥' : 'PC';

/* ---------- 작업 담당(Apps Script)에 알리기 ---------- */
let workerUrl = '', pend = null, pendTimer = null, needRetry = false, H = {};
const worker = { url: '', ok: null, ready: null, error: '' };
const emitWorker = () => H.onWorker && H.onWorker(Object.assign({}, worker));
async function call(req) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(workerUrl, { method: 'POST', body: JSON.stringify(Object.assign({ idToken }, req)), headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
  const out = await res.json();
  if (!out.ok) throw new Error(out.error || '작업 담당 오류');
  return out;
}
function poke() { pend = pend || {}; clearTimeout(pendTimer); pendTimer = setTimeout(flush, 150); }
async function flush() {
  if (!pend) return;
  if (!workerUrl || !auth.currentUser) { needRetry = true; return; }
  pend = null;
  try {
    const out = await call({});
    needRetry = false;
    Object.assign(worker, { ok: true, ready: !!out.memo, error: '' });
  } catch (e) {
    needRetry = true;
    Object.assign(worker, { ok: false, error: String((e && e.message) || e) });
  }
  emitWorker();
}
const retry = () => { if (needRetry) poke(); };
window.addEventListener('online', retry);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retry(); });

/* ---------- 로그인 ---------- */
const onAuth = cb => onAuthStateChanged(auth, u => { uid = u ? u.uid : ''; cb(u); });
const login = (email, pw) => signInWithEmailAndPassword(auth, email, pw);
async function logout() { await disablePush().catch(() => {}); stop(); return signOut(auth); }
const resetPassword = email => sendPasswordResetEmail(auth, email);

/* ---------- 실시간 동기화 ---------- */
const memos = new Map();
let unsubs = [], unMemos = null, pushTokens = [];
function listen(n) {
  if (unMemos) unMemos();
  unMemos = onSnapshot(query(col('memos'), orderBy('created', 'desc'), limit(n)), { includeMetadataChanges: true }, snap => {
    memos.clear();
    snap.forEach(d => memos.set(d.id, Object.assign({ text: '', files: [], deletedAt: 0, todo: '' }, d.data(), { id: d.id, pending: d.metadata.hasPendingWrites })));
    H.onMemos([...memos.values()], { fromCache: snap.metadata.fromCache, full: snap.size >= n });
  }, e => H.onError && H.onError(e));
}
function start(h, n) {
  stop(); H = h;
  setDoc(doc(db, 'users', uid), { email: (auth.currentUser && auth.currentUser.email) || '', at: Date.now() }, { merge: true }).catch(() => {});
  listen(n);
  unsubs.push(onSnapshot(at('meta', 'memoState'), s => H.onSettings(s.exists() ? s.data() : {}), () => {}));
  unsubs.push(onSnapshot(at('meta', 'memoPush'), s => { pushTokens = (s.exists() && s.data().tokens) || []; H.onPush && H.onPush(pushTokens); }, () => {}));
  unsubs.push(onSnapshot(doc(db, 'config', 'app'), s => {
    const url = (s.exists() && s.data().workerUrl) || '';
    const changed = url !== workerUrl;
    workerUrl = worker.url = url;
    if (url && changed) poke();          // 연결 확인 + 밀린 일 처리
    emitWorker();
  }, () => {}));
  refreshToken().catch(() => {});
}
function stop() {
  if (unMemos) { unMemos(); unMemos = null; }
  unsubs.forEach(u => u()); unsubs = []; memos.clear(); workerUrl = ''; pend = null; H = {};
}

/* ---------- 보내기 ---------- */
const PART = 675000;            // 3의 배수 → base64 조각을 그대로 이어 붙일 수 있음 (한 조각 90만 글자, 문서 1MB 제한)
const toB64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(r.error); r.readAsDataURL(blob);
});
/** files: [{ file, thumb, w, h }] */
async function send({ text, files = [], push }, onProgress) {
  const id = rid('m'), now = Date.now();
  const list = files.map(f => ({ id: rid('f'), name: f.file.name || '파일', mime: f.file.type || 'application/octet-stream', size: f.file.size,
    thumb: f.thumb || '', w: f.w || 0, h: f.h || 0, status: 'up', driveId: '' }));
  const jobs = b => {
    list.forEach((f, i) => b.set(at('jobs', rid('j')), { type: 'memoFile', fid: f.id, at: Date.now() + i }));
    if (push) b.set(at('jobs', rid('j')), { type: 'memoPush', id, from: devId, at: Date.now() + list.length });
  };
  const b = writeBatch(db);
  b.set(at('memos', id), { text, created: now, by: device, dev: devId, push: !!push, files: list, todo: '', deletedAt: 0 });
  if (!list.length) jobs(b);
  const saved = b.commit();
  if (!list.length) { saved.then(() => { if (push) poke(); }, () => {}); return saved; }
  await saved;
  const total = files.reduce((s, f) => s + f.file.size, 0) || 1;
  let done = 0;
  for (let k = 0; k < list.length; k++) {
    const file = files[k].file, f = list[k], n = Math.max(1, Math.ceil(file.size / PART));
    for (let i = 0; i < n; i++) {
      const part = file.slice(i * PART, (i + 1) * PART);
      await setDoc(at('uploads', f.id, 'chunks', String(i).padStart(3, '0')), { i, d: await toB64(part) });
      done += part.size; onProgress && onProgress(id, Math.round(done / total * 100));
    }
    await setDoc(at('uploads', f.id), { memoId: id, name: f.name, mime: f.mime, n, at: Date.now() });
  }
  const b2 = writeBatch(db); jobs(b2); await b2.commit();
  onProgress && onProgress(id, null);
  poke();
  // 드라이브로 다 옮겨졌는지 보고, 남았으면 다시 깨움
  (async () => {
    for (let i = 0; i < 6; i++) {
      await sleep(10000);
      const m = memos.get(id);
      if (!m || !m.files.some(f => f.status === 'up')) return;
      poke();
    }
  })();
  return id;
}
const remove = id => updateDoc(at('memos', id), { deletedAt: Date.now() });
const restore = id => updateDoc(at('memos', id), { deletedAt: 0 });

/* ---------- 할일로 보내기 (할일 앱의 항목 형식 그대로) ---------- */
async function todoCats() {
  const s = await getDoc(at('meta', 'state')).catch(() => null);
  const c = s && s.exists() && s.data().cats;
  return c && c.length ? c : ['할거', '볼거', '살거'];
}
function toTodo(memoId, cat, text, memo) {
  const id = rid('i'), now = Date.now(), b = writeBatch(db);
  b.set(at('items', id), { cat, text, memo, done: false, created: now, doneAt: 0, due: '', alertAt: null, star: false, order: now,
    qty: '', price: '', repeat: '', archived: false, subs: [], photos: [], eventId: '', actual: '', preview: null, deletedAt: 0,
    pre: [], sendQ: [], nextAt: null, autoAt: null, by: 'memo' });
  b.update(at('memos', memoId), { todo: cat });
  const link = /https?:\/\//.test(text + ' ' + memo);
  if (link) b.set(at('jobs', rid('j')), { type: 'preview', id, at: now });
  return b.commit().then(() => { if (link) poke(); });
}

const saveSettings = p => setDoc(at('meta', 'memoState'), p, { merge: true });
/** 드라이브에 있는 파일 내용 받기 → Blob */
async function getFile(memoId, f) {
  if (!workerUrl) throw new Error('작업 담당 주소가 없어요');
  const out = await call({ memoGet: { id: memoId, fid: f.id } });
  return (await fetch('data:application/octet-stream;base64,' + out.data)).blob().then(b => new Blob([b], { type: f.mime }));
}

/* ---------- 푸시 ---------- */
const swReady = (async () => {
  if (!('serviceWorker' in navigator)) return null;
  try { await navigator.serviceWorker.register('./sw.js', { scope: './' }); return await navigator.serviceWorker.ready; } catch (e) { return null; }
})();
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
async function pushStatus() {
  const ok = await isSupported().catch(() => false);
  if (!ok || !('Notification' in window)) return isIOS && !isStandalone() ? 'needHome' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return Notification.permission === 'granted' && ls.get('memo_push') ? 'on' : 'off';
}
async function register() {
  const reg = await swReady;
  if (!reg) throw new Error('알림 준비에 실패했어요. 앱을 새로고침해 주세요');
  const t = await getToken(getMessaging(app), { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
  const s = await getDoc(at('meta', 'memoPush'));
  const cur = (s.exists() && s.data().tokens) || [];
  if (!cur.some(x => x.t === t && x.dev === devId)) {
    await setDoc(at('meta', 'memoPush'), { tokens: cur.filter(x => x.dev !== devId && x.t !== t).concat([{ t, dev: devId, device, at: Date.now() }]) }, { merge: true });
  }
  ls.set('memo_push', t);
}
async function enablePush() {
  const st = await pushStatus();
  if (st === 'needHome' || st === 'unsupported' || st === 'denied') return st;
  if (await Notification.requestPermission() !== 'granted') return pushStatus();
  await register();
  return 'on';
}
/** 앱을 열 때마다: 기기의 푸시 주소가 바뀌었으면 새로 등록 */
async function refreshToken() { if (await pushStatus() === 'on') await register(); }
async function disablePush() {
  ls.set('memo_push', '');
  if (!uid) return;
  const s = await getDoc(at('meta', 'memoPush'));
  const cur = (s.exists() && s.data().tokens) || [];
  if (cur.some(x => x.dev === devId)) await setDoc(at('meta', 'memoPush'), { tokens: cur.filter(x => x.dev !== devId) }, { merge: true });
}
const testPush = () => setDoc(at('jobs', rid('j')), { type: 'memoTest', dev: devId, at: Date.now() }).then(poke);

window.FB = {
  onAuth, login, logout, resetPassword, start, stop, listen, send, remove, restore, todoCats, toTodo, saveSettings, getFile,
  pushStatus, enablePush, disablePush, testPush, swReady, isIOS, device, devId,
  email: () => (auth.currentUser && auth.currentUser.email) || '',
  worker: () => Object.assign({}, worker)
};
window.dispatchEvent(new Event('fb-ready'));
