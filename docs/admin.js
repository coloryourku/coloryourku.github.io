// ColorYourKU 운영진 관리 화면.
// 보안 원칙: 비밀값 없음(공개 URL/publishable key만), 세션 토큰은 메모리에만(새로고침 시 재로그인),
// 모든 권한 판단은 서버(saeteo-admin Edge Function)가 매 요청 수행, 렌더링은 textContent만 사용.
// 저장 실패/응답 유실 시 자동 재시도하지 않고 목록을 다시 불러와 확인하게 한다.
import * as CSV from './admin-csv.js';
import * as XLSX from './admin-xlsx.js';

const C = window.SAETEO_CONFIG || {};
const AUTH = C.supabaseUrl + '/auth/v1';
const FN = C.supabaseUrl + '/functions/v1/saeteo-admin';
const IDLE_MS = 30 * 60 * 1000;
const main = document.getElementById('main');

/* ───────── DOM helpers (textContent only) ───────── */
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const field = (label, input, hint) => el('label', null, label, input, hint ? el('span', { class: 'note', text: hint }) : null);
const btn = (text, onclick, cls = 'btn') => el('button', { type: 'button', class: cls, text, onclick });
const fmt = t => t ? new Date(t).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }) : '-';
const STATUS_KO = { pending: '접수', confirmed: '참가 확정', cancelled: '취소' };
/* 학부(코드·이름)는 서버(divisions.list)에서 한 번 받아 둔다. */
let DIVS = null;
async function divisions() {
  if (!DIVS) DIVS = (await api('divisions.list')).items;
  return DIVS;
}
const divName = code => (DIVS && DIVS.find(d => d.code === code) || {}).name || (code ? code : '미지정');
const Q_KO = { pending: '미답변', answered: '답변 완료', closed: '종료' };
let toastTimer;
function toast(msg, bad) {
  const t = document.querySelector('.toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 9000 : 4000);
}
function table(head, rows) {
  return el('div', { class: 'table-wrap' }, el('table', null,
    el('thead', null, el('tr', null, head.map(h => el('th', { text: h })))),
    el('tbody', null, rows)));
}
/** 버튼 중복 클릭 방지 래퍼. */
async function pending(button, fn) {
  if (button.disabled) return;
  const label = button.textContent;
  button.disabled = true; button.textContent = '처리 중…';
  try { return await fn(); } finally { button.disabled = false; button.textContent = label; }
}

/* ───────── Auth (Supabase Auth REST, 메모리 세션) ───────── */
let session = null;      // { access, refresh, expiresAt }
let refreshTimer = null, idleTimer = null, me = { role: null, email: '' };

async function authFetch(path, { method = 'GET', body, token } = {}) {
  const headers = { apikey: C.publishableKey, 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(AUTH + path, { method, headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', credentials: 'omit' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.msg || d.error_description || d.message || '인증 요청에 실패했습니다.');
    e.status = r.status; e.code = d.error_code || d.error; throw e;
  }
  return d;
}
function claims(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; }
}
function setSession(d) {
  session = { access: d.access_token, refresh: d.refresh_token, expiresAt: Date.now() + (d.expires_in || 3600) * 1000 };
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshSession, Math.max(30000, session.expiresAt - Date.now() - 120000));
}
async function refreshSession() {
  if (!session) return;
  try { setSession(await authFetch('/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: session.refresh } })); }
  catch { endSession('세션이 만료되었습니다. 다시 로그인해 주세요.'); }
}
function endSession(msg) {
  const s = session; session = null; me = { role: null, email: '' };
  current = 'dashboard'; // 다음 로그인 사용자가 이전 사용자의 메뉴(예: owner 전용)로 시작하지 않도록
  clearTimeout(refreshTimer); clearTimeout(idleTimer);
  if (s) authFetch('/logout', { method: 'POST', token: s.access }).catch(() => {});
  document.querySelector('.who').hidden = true;
  renderLogin(msg);
}
function touch() {
  clearTimeout(idleTimer);
  if (session) idleTimer = setTimeout(() => endSession('30분 동안 사용하지 않아 로그아웃했습니다.'), IDLE_MS);
}
['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, touch, { passive: true }));
document.querySelector('[data-act=logout]').onclick = () => endSession('로그아웃했습니다.');

/* ───────── 관리자 API ───────── */
class ApiError extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
async function api(action, payload = {}) {
  if (!session) throw new ApiError(401, 'unauthorized', '로그인이 필요합니다.');
  touch();
  let r;
  try {
    r = await fetch(FN, {
      method: 'POST', cache: 'no-store', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', apikey: C.publishableKey, Authorization: 'Bearer ' + session.access },
      body: JSON.stringify({ action, payload }),
    });
  } catch {
    throw new ApiError(0, 'network', '서버 응답을 확인하지 못했습니다. 같은 작업을 반복하지 말고 목록을 새로 불러와 반영 여부를 먼저 확인해 주세요.');
  }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { endSession('다시 로그인해 주세요.'); throw new ApiError(401, 'unauthorized', '다시 로그인해 주세요.'); }
  if (!r.ok || !d.ok) throw new ApiError(r.status, d.error || 'error', d.message || '요청을 처리하지 못했습니다.');
  if (d.role) me.role = d.role;
  return d.result;
}
/** 저장 계열 공통 오류 표시: 409는 최신 데이터 다시 불러오기 유도. */
function showError(e, reload) {
  if (e.status === 409) { toast(e.message + '\n최신 내용을 다시 불러왔습니다. 변경 사항을 비교한 뒤 다시 저장해 주세요.', true); reload && reload(); }
  else if (e.status === 0) { toast(e.message, true); reload && reload(); }
  else if (e.status !== 401) toast(e.message, true);
}

/* ───────── 로그인 / 비밀번호 설정 / MFA ───────── */
function renderLogin(msg) {
  const email = el('input', { type: 'email', autocomplete: 'username', required: true, maxlength: '254' });
  const pw = el('input', { type: 'password', autocomplete: 'current-password', required: true, maxlength: '128' });
  const err = el('p', { class: 'err', role: 'alert' });
  const submit = btn('로그인', () => pending(submit, async () => {
    err.textContent = '';
    try {
      setSession(await authFetch('/token?grant_type=password', { method: 'POST', body: { email: email.value.trim(), password: pw.value } }));
      pw.value = ''; await afterPassword();
    } catch (e) { err.textContent = e.status === 429 ? '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' : '이메일 또는 비밀번호를 확인해 주세요.'; }
  }));
  const forgot = btn('비밀번호 재설정 메일 받기', () => pending(forgot, async () => {
    if (!email.value.trim()) { err.textContent = '이메일을 먼저 입력해 주세요.'; return; }
    try { await authFetch('/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { method: 'POST', body: { email: email.value.trim() } }); } catch { /* 존재 여부 비노출 */ }
    err.textContent = '';
    toast('계정이 있다면 재설정 메일이 발송됩니다. 메일이 오지 않으면 owner에게 문의해 주세요.');
  }), 'link');
  pw.addEventListener('keydown', e => { if (e.key === 'Enter') submit.click(); });
  main.replaceChildren(el('section', { class: 'card narrow' },
    el('h1', { text: '운영진 로그인' }),
    el('p', { class: 'note', text: '운영진으로 등록된 계정만 사용할 수 있습니다. 로그인 후 OTP 앱(2단계 인증)으로 한 번 더 확인합니다.' }),
    msg ? el('p', { class: 'warn', text: msg }) : null,
    field('이메일', email), field('비밀번호', pw), submit, el('div', null, forgot), err));
  email.focus();
}

function renderSetPassword(token, kind) {
  const pw = el('input', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128' });
  const pw2 = el('input', { type: 'password', autocomplete: 'new-password', minlength: '12', maxlength: '128' });
  const err = el('p', { class: 'err', role: 'alert' });
  const submit = btn('비밀번호 저장', () => pending(submit, async () => {
    err.textContent = '';
    if (pw.value.length < 12 || !/[a-z]/.test(pw.value) || !/[A-Z]/.test(pw.value) || !/[0-9]/.test(pw.value)) {
      err.textContent = '12자 이상, 영문 대문자·소문자·숫자를 모두 포함해 주세요.'; return;
    }
    if (pw.value !== pw2.value) { err.textContent = '두 비밀번호가 다릅니다.'; return; }
    try {
      await authFetch('/user', { method: 'PUT', token, body: { password: pw.value } });
      pw.value = pw2.value = '';
      toast('비밀번호를 저장했습니다. 다시 로그인해 주세요.');
      renderLogin();
    } catch (e) { err.textContent = e.message; }
  }));
  main.replaceChildren(el('section', { class: 'card narrow' },
    el('h1', { text: kind === 'invite' ? '운영진 계정 비밀번호 설정' : '비밀번호 재설정' }),
    el('p', { class: 'note', text: '다른 사이트와 다른 비밀번호를 사용하세요. 비밀번호는 누구에게도 공유하지 않습니다.' }),
    field('새 비밀번호', pw), field('새 비밀번호 확인', pw2), submit, err));
}

async function afterPassword() {
  const user = await authFetch('/user', { token: session.access });
  me.email = user.email || '';
  const totp = (user.factors || []).filter(f => f.factor_type === 'totp');
  const verified = totp.find(f => f.status === 'verified');
  if (verified) return renderMfaVerify(verified.id);
  // 이전에 등록하다 만 미인증 OTP는 정리 후 새로 등록
  for (const f of totp) await authFetch('/factors/' + f.id, { method: 'DELETE', token: session.access }).catch(() => {});
  const enroll = await authFetch('/factors', { method: 'POST', token: session.access, body: { factor_type: 'totp', friendly_name: 'ColorYourKU-' + Date.now(), issuer: 'ColorYourKU' } });
  renderMfaVerify(enroll.id, enroll.totp);
}


/* Supabase Auth는 TOTP QR을 SVG 원문(<?xml …<svg …>) 또는 data URI로 돌려준다.
   SVG는 innerHTML에 넣지 않고 <img>의 data URI로만 표시한다(이미지 안의 스크립트는 실행되지 않음). */
function qrSrc(q) {
  if (typeof q !== 'string') return '';
  if (/^data:image\/svg\+xml[;,]/.test(q)) return q;
  const s = q.trim();
  if (s.startsWith('<') && /<svg[\s>]/i.test(s)) return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s);
  return '';
}
function renderMfaVerify(factorId, enroll) {
  const code = el('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', pattern: '[0-9]{6}' });
  const err = el('p', { class: 'err', role: 'alert' });
  const submit = btn('확인', () => pending(submit, async () => {
    err.textContent = '';
    if (!/^[0-9]{6}$/.test(code.value)) { err.textContent = '6자리 숫자를 입력해 주세요.'; return; }
    try {
      const ch = await authFetch(`/factors/${factorId}/challenge`, { method: 'POST', token: session.access, body: {} });
      setSession(await authFetch(`/factors/${factorId}/verify`, { method: 'POST', token: session.access, body: { challenge_id: ch.id, code: code.value } }));
      if (claims(session.access).aal !== 'aal2') throw new Error('2단계 인증이 완료되지 않았습니다.');
      await enterApp();
    } catch (e) { code.value = ''; err.textContent = e.status === 429 ? '시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.' : '코드가 올바르지 않거나 만료되었습니다.'; }
  }));
  code.addEventListener('keydown', e => { if (e.key === 'Enter') submit.click(); });
  main.replaceChildren(el('section', { class: 'card narrow' },
    el('h1', { text: enroll ? 'OTP 2단계 인증 등록' : 'OTP 2단계 인증' }),
    enroll ? [
      el('p', { class: 'note', text: 'Google Authenticator, Microsoft Authenticator 등 OTP 앱으로 아래 QR을 스캔하세요.\nQR을 스캔할 수 없으면 아래 설정 키를 앱에 직접 입력합니다. 이 화면은 다른 사람에게 보여 주지 마세요.' }),
      el('img', { class: 'qr', alt: 'OTP 등록 QR 코드', src: qrSrc(enroll.qr_code) }),
      el('p', { class: 'note' }, '설정 키: ', el('code', { text: enroll.secret }), ' ',
        btn('설정 키 복사', () => navigator.clipboard.writeText(enroll.secret).then(() => toast('복사했습니다.'), () => {}), 'link')),
    ] : el('p', { class: 'note', text: 'OTP 앱에 표시된 6자리 코드를 입력하세요.' }),
    field('6자리 코드', code), submit, err,
    el('div', null, btn('처음으로', () => endSession(), 'link'))));
  code.focus();
}

/* ───────── 앱 셸 ───────── */
const TABS = [
  ['dashboard', '대시보드'], ['notices', '공지'], ['qa', 'FAQ·공개 Q&A'], ['questions', '문의 답변'],
  ['participants', '신청 명단'], ['groups', '조 편성'],
  ['settings', '공개 설정', 'owner'], ['admins', '운영진', 'owner'], ['audit', '작업 이력', 'owner'],
];
let current = 'dashboard';
const view = el('div');
async function enterApp() {
  let dash;
  try { dash = await api('dashboard.get'); } catch (e) {
    if (e.status === 403) { endSession(e.code === 'mfa_required' ? 'OTP 인증을 완료해 주세요.' : '운영진 권한이 없거나 비활성화된 계정입니다.'); return; }
    throw e;
  }
  me.role = dash.role;
  const who = document.querySelector('.who');
  who.querySelector('.who-name').textContent = `${me.email} · ${me.role === 'owner' ? 'owner' : 'editor'}`;
  who.hidden = false;
  touch();
  const nav = el('nav', { class: 'tabs', 'aria-label': '관리 메뉴' },
    TABS.filter(t => !t[2] || me.role === 'owner').map(([k, label]) =>
      el('button', { type: 'button', 'data-tab': k, text: label, onclick: () => show(k) })));
  main.replaceChildren(nav, view);
  // 권한에 없는 메뉴로는 시작하지 않는다(서버도 거부하지만 화면에 오류를 남기지 않도록)
  if (!TABS.some(t => t[0] === current && (!t[2] || me.role === 'owner'))) current = 'dashboard';
  show(current, current === 'dashboard' ? dash : undefined);
}
function show(tab, preload) {
  current = tab;
  document.querySelectorAll('nav.tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  view.replaceChildren(el('p', { class: 'note', text: '불러오는 중…' }));
  const fn = { dashboard, notices, qa, questions, participants, groups, settings, admins, audit }[tab];
  Promise.resolve(fn(preload)).catch(e => { view.replaceChildren(el('p', { class: 'err', text: e.message })); });
}

/* ───────── 대시보드 ───────── */
async function dashboard(pre) {
  const d = pre || await api('dashboard.get');
  const s = d.settings || {};
  const stat = (n, label) => el('div', { class: 'stat' }, el('b', { text: String(n) }), el('span', { text: label }));
  const onoff = (v, label) => el('span', { class: 'tag ' + (v ? 'on' : 'off'), text: `${label} ${v ? 'ON' : 'OFF'}` });
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '현황' }),
    el('div', { class: 'stats' },
      stat(d.pending, '신청 접수'), stat(d.confirmed, '참가 확정'), stat(d.cancelled, '취소'),
      stat(d.unassigned_confirmed, '미배정 확정자'), stat(d.questions_pending, '미답변 문의')),
    el('h3', { text: '공개 상태' }),
    el('div', { class: 'btns' }, onoff(s.registration_lookup_enabled, '신청 조회'), onoff(s.group_lookup_enabled, '조 편성 조회'),
      onoff(s.qna_submission_enabled, '질문 접수')),
    el('p', { class: 'note', text: `조 편성 revision ${s.group_revision} · 최근 반영 ${fmt(s.group_batch_applied_at)}` }),
    btn('새로 고침', () => show('dashboard'), 'btn sub')));
}

/* ───────── 공지 / FAQ·공개 Q&A (공통 편집기) ───────── */
const toLocal = t => { if (!t) return ''; const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
function pubState(x) {
  if (!x.is_published) return el('span', { class: 'tag off', text: '초안' });
  if (new Date(x.published_at) > new Date()) return el('span', { class: 'tag warn', text: '예약 ' + fmt(x.published_at) });
  return el('span', { class: 'tag on', text: '발행' });
}
function publishControls(x) {
  const mode = el('select', null,
    el('option', { value: 'draft', text: '초안(비공개)' }), el('option', { value: 'now', text: '발행' }), el('option', { value: 'later', text: '예약 발행' }));
  const at = el('input', { type: 'datetime-local' });
  if (x && x.is_published) { mode.value = new Date(x.published_at) > new Date() ? 'later' : 'now'; at.value = toLocal(x.published_at); }
  const sync = () => { at.closest('label').hidden = mode.value !== 'later'; };
  const wrap = el('div', { class: 'row' }, field('공개 상태', mode), field('예약 시각', at));
  mode.onchange = sync; queueMicrotask(sync);
  return {
    wrap,
    value() {
      if (mode.value === 'draft') return { is_published: false, published_at: null };
      if (mode.value === 'later') {
        if (!at.value) throw new Error('예약 시각을 입력해 주세요.');
        return { is_published: true, published_at: new Date(at.value).toISOString() };
      }
      // 이미 발행된 글은 기존 발행 시각 유지
      return { is_published: true, published_at: x && x.is_published && new Date(x.published_at) <= new Date() ? x.published_at : null };
    },
  };
}

async function notices() {
  const { items } = await api('notices.list');
  const reload = () => show('notices');
  const editor = el('div');
  const open = x => {
    const title = el('input', { maxlength: '150', value: x ? x.title : '' });
    const body = el('textarea', { maxlength: '10000' }); body.value = x ? x.body : '';
    const summary = el('input', { maxlength: '240', value: x && x.home_summary ? x.home_summary : '' });
    const showHome = el('input', { type: 'checkbox', checked: !!(x && x.show_home) });
    const pinned = el('input', { type: 'checkbox', checked: !!(x && x.pinned) });
    const pub = publishControls(x);
    const id = x ? x.id : crypto.randomUUID();     // 신규: 브라우저 UUID(중복 클릭 시 서버가 409)
    const save = btn(x ? '저장' : '등록', () => pending(save, async () => {
      try {
        if (showHome.checked && !summary.value.trim()) throw new Error('홈 노출에는 홈 요약 문구가 필요합니다.');
        await api('notices.save', { id, expected_row_version: x ? x.row_version : null, data: {
          title: title.value.trim(), body: body.value.trim(), home_summary: summary.value.trim() || null,
          show_home: showHome.checked, pinned: pinned.checked, ...pub.value() } });
        toast('저장했습니다. 공개 화면은 다음 새로 고침(최대 약 1분) 때 반영됩니다.'); reload();
      } catch (e) { e instanceof ApiError ? showError(e, reload) : toast(e.message, true); }
    }));
    editor.replaceChildren(el('section', { class: 'card' },
      el('h2', { text: x ? '공지 수정' : '새 공지' }),
      el('p', { class: 'note', text: '개인정보(이름·연락처 등)를 공지에 쓰지 마세요.' }),
      field('제목', title), field('본문', body),
      field('홈 요약(안내 페이지 맨 위에 보이는 한 줄)', summary),
      el('div', null, el('label', { class: 'inline' }, showHome, '안내 페이지에 노출'), el('label', { class: 'inline' }, pinned, '상단 고정')),
      pub.wrap, el('div', { class: 'btns' }, save, btn('닫기', () => editor.replaceChildren(), 'btn sub'))));
    title.focus();
  };
  const rows = items.map(x => el('tr', null,
    el('td', null, x.pinned ? el('span', { class: 'tag', text: '고정' }) : null, ' ', x.title),
    el('td', null, pubState(x)), el('td', { text: x.show_home ? '노출' : '-' }), el('td', { text: fmt(x.updated_at) }),
    el('td', null, el('div', { class: 'btns' },
      btn('수정', () => open(x), 'btn sub'),
      x.is_published
        ? btn('발행 해제', ev => pending(ev.target, () => api('notices.unpublish', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))), 'btn sub')
        : btn('지금 발행', ev => pending(ev.target, () => api('notices.publish', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))), 'btn sub'),
      btn('삭제', ev => { if (confirm(`"${x.title}" 공지를 삭제할까요? 되돌릴 수 없습니다.`)) pending(ev.target, () => api('notices.delete', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))); }, 'btn danger')))));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '공지사항' }),
    el('p', { class: 'note', text: '발행된 공지는 "공지사항 · FAQ" 화면에, 안내 페이지 노출을 켠 공지의 홈 요약은 안내 페이지 맨 위에 보입니다.' }),
    btn('새 공지', () => open(null)),
    table(['제목', '상태', '안내 페이지', '수정', ''], rows)), editor);
}

async function qa() {
  const { items } = await api('publicQa.list');
  const reload = () => show('qa');
  const editor = el('div');
  const open = x => {
    const kind = el('select', null, el('option', { value: 'faq', text: 'FAQ(자주 묻는 질문)' }), el('option', { value: 'qna', text: '공개 Q&A' }));
    kind.value = x ? x.kind : 'faq';
    const category = el('input', { maxlength: '40', value: x ? x.category : '기타' });
    const question = el('input', { maxlength: '300', value: x ? x.question : '' });
    const answer = el('textarea', { maxlength: '10000' }); answer.value = x ? x.answer : '';
    const order = el('input', { type: 'number', value: String(x ? x.sort_order : 0), step: '1' });
    const pub = publishControls(x);
    const id = x ? x.id : crypto.randomUUID();
    const save = btn(x ? '저장' : '등록', () => pending(save, async () => {
      try {
        await api('publicQa.save', { id, expected_row_version: x ? x.row_version : null, data: {
          kind: kind.value, category: category.value.trim(), question: question.value.trim(), answer: answer.value.trim(),
          sort_order: Number(order.value) | 0, ...pub.value() } });
        toast('저장했습니다.'); reload();
      } catch (e) { e instanceof ApiError ? showError(e, reload) : toast(e.message, true); }
    }));
    editor.replaceChildren(el('section', { class: 'card' },
      el('h2', { text: x ? '항목 수정' : '새 항목' }),
      el('p', { class: 'note', text: '공개용으로 작성한 문구만 넣습니다. 비공개 문의 원문·접수번호·개인정보를 붙여 넣지 마세요.' }),
      el('div', { class: 'row' }, field('구분', kind), field('분류', category), field('순서(작을수록 위)', order)),
      field('질문', question), field('답변', answer), pub.wrap,
      el('div', { class: 'btns' }, save, btn('닫기', () => editor.replaceChildren(), 'btn sub'))));
  };
  const rows = items.map(x => el('tr', null,
    el('td', { text: x.kind === 'faq' ? 'FAQ' : 'Q&A' }), el('td', { text: x.category }), el('td', { class: 'pre', text: x.question }),
    el('td', { text: String(x.sort_order) }), el('td', null, pubState(x)),
    el('td', null, el('div', { class: 'btns' },
      btn('수정', () => open(x), 'btn sub'),
      x.is_published
        ? btn('발행 해제', ev => pending(ev.target, () => api('publicQa.unpublish', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))), 'btn sub')
        : btn('지금 발행', ev => pending(ev.target, () => api('publicQa.publish', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))), 'btn sub'),
      btn('삭제', ev => { if (confirm('이 항목을 삭제할까요?')) pending(ev.target, () => api('publicQa.delete', { id: x.id, expected_row_version: x.row_version }).then(reload, e => showError(e, reload))); }, 'btn danger')))));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: 'FAQ · 공개 Q&A' }), btn('새 항목', () => open(null)),
    table(['구분', '분류', '질문', '순서', '상태', ''], rows)), editor);
}

/* ───────── 익명 문의 답변 ───────── */
async function questions(pre, statusFilter = 'pending', pageNo = 0) {
  const r = await api('questions.list', { status: statusFilter || undefined, page: pageNo, page_size: 30 });
  const reload = () => questions(null, statusFilter, pageNo);
  const filter = el('select', { onchange: () => questions(null, filter.value, 0) },
    el('option', { value: 'pending', text: '미답변' }), el('option', { value: 'answered', text: '답변 완료' }),
    el('option', { value: 'closed', text: '종료' }), el('option', { value: '', text: '전체' }));
  filter.value = statusFilter;
  const cards = r.items.map(q => {
    const ans = el('textarea', { maxlength: '10000' }); ans.value = q.answer || '';
    const save = btn(q.answer ? '답변 수정' : '답변 저장', () => pending(save, () =>
      api('questions.answer', { id: q.id, expected_row_version: q.row_version, answer: ans.value.trim() })
        .then(() => { toast('답변을 저장했습니다. 질문자는 접수번호로 확인합니다(공개되지 않음).'); reload(); }, e => showError(e, reload))));
    const close = btn('종료', () => pending(close, () =>
      api('questions.close', { id: q.id, expected_row_version: q.row_version }).then(reload, e => showError(e, reload))), 'btn sub');
    const pubBox = el('div');
    const toPublic = btn('공개 Q&A로 정리', () => {
      const pq = el('input', { maxlength: '300' }), pa = el('textarea', { maxlength: '10000' });
      const pc = el('input', { maxlength: '40', value: q.category });
      const checked = el('input', { type: 'checkbox' }), publishNow = el('input', { type: 'checkbox' });
      const go = btn('공개용 항목 만들기', () => pending(go, () =>
        api('questions.publishPublic', { id: q.id, expected_row_version: q.row_version, public_id: crypto.randomUUID(),
          category: pc.value.trim(), question: pq.value.trim(), answer: pa.value.trim(),
          confirmed_no_personal_info: checked.checked, publish: publishNow.checked })
          .then(() => { toast('공개 Q&A 항목을 만들었습니다. FAQ·공개 Q&A 메뉴에서 확인하세요.'); reload(); }, e => showError(e, reload))));
      pubBox.replaceChildren(el('div', { class: 'qcard' },
        el('p', { class: 'warn', text: '원문을 그대로 복사하지 말고 개인정보를 뺀 공개용 문구를 새로 작성하세요. 원문·접수번호는 공개되지 않습니다.' }),
        field('분류', pc), field('공개용 질문', pq), field('공개용 답변', pa),
        el('label', { class: 'inline' }, checked, '개인정보·식별 가능한 내용이 없음을 확인했습니다'),
        el('label', { class: 'inline' }, publishNow, '바로 발행'), go));
    }, 'btn sub');
    return el('div', { class: 'qcard' },
      el('div', { class: 'meta' }, `${fmt(q.created_at)} · ${q.category} · `, el('span', { class: 'tag', text: Q_KO[q.status] || q.status }),
        q.public_item_id ? el('span', { class: 'tag on', text: '공개 항목 연결됨' }) : null),
      el('p', { class: 'text', text: q.question }),
      field('답변(질문자만 확인)', ans),
      el('div', { class: 'btns' }, save, q.status !== 'closed' ? close : null, q.public_item_id ? null : toPublic), pubBox);
  });
  const pages = Math.max(1, Math.ceil((r.total || 0) / 30));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '익명 문의 답변' }),
    el('p', { class: 'note', text: '문의 원문에는 개인정보가 들어 있을 수 있습니다. 외부로 옮기거나 캡처하지 마세요.' }),
    el('div', { class: 'row' }, field('상태', filter)),
    cards.length ? cards : el('p', { class: 'note', text: '해당하는 문의가 없습니다.' }),
    el('div', { class: 'pager' },
      pageNo > 0 ? btn('이전', () => questions(null, statusFilter, pageNo - 1), 'btn sub') : null,
      el('span', { text: `${pageNo + 1} / ${pages} (총 ${r.total ?? 0}건)` }),
      pageNo + 1 < pages ? btn('다음', () => questions(null, statusFilter, pageNo + 1), 'btn sub') : null)));
}

/* ───────── 신청 명단 ───────── */
const pstate = { q: '', field: 'name', status: '', division: '', page: 0 };
async function participants() {
  await divisions();
  const [r, stats] = await Promise.all([
    api('participants.list', { q: pstate.q, field: pstate.field, status: pstate.status, division: pstate.division, page: pstate.page, page_size: 50 }),
    api('participants.stats')]);
  const reload = () => show('participants');
  const editor = el('div'), importer = el('div');
  const q = el('input', { type: 'search', value: pstate.q, maxlength: '80' });
  const f = el('select', null, ['name:이름', 'application_ref:신청 ID', 'phone_last4:뒷자리'].map(s => {
    const [v, t] = s.split(':'); return el('option', { value: v, text: t }); }));
  f.value = ['name', 'application_ref', 'phone_last4'].includes(pstate.field) ? pstate.field : 'name';
  const st = el('select', null, el('option', { value: '', text: '전체 상태' }),
    Object.entries(STATUS_KO).map(([v, t]) => el('option', { value: v, text: t })));
  st.value = pstate.status;
  const dv = el('select', null, el('option', { value: '', text: '전체 소속 학부' }),
    DIVS.map(d => el('option', { value: d.code, text: d.name })), el('option', { value: 'NONE', text: '소속 학부 미지정' }));
  dv.value = pstate.division;
  const search = btn('검색', () => { Object.assign(pstate, { q: q.value, field: f.value, status: st.value, division: dv.value, page: 0 }); reload(); });
  q.addEventListener('keydown', e => { if (e.key === 'Enter') search.click(); });

  const open = x => {
    const ref = el('input', { maxlength: '160', value: x ? x.application_ref : '' });
    const name = el('input', { maxlength: '40', value: x ? x.name : '' });
    const phone = el('input', { maxlength: '4', inputmode: 'numeric', value: x ? x.phone_last4 : '' });
    const status = el('select', null, Object.entries(STATUS_KO).map(([v, t]) => el('option', { value: v, text: t })));
    status.value = x ? x.application_status : 'pending';
    const div = el('select', null, el('option', { value: '', text: '소속 학부 선택' }), DIVS.map(d => el('option', { value: d.code, text: d.name })));
    div.value = x && x.division_code ? x.division_code : '';
    const consent = el('input', { type: 'checkbox' }); consent.checked = !!(x && x.name_public);
    const email = el('input', { type: 'email', maxlength: '254', placeholder: x && x.has_email ? '등록됨(바꿀 때만 입력)' : '조원 확인 인증용 이메일' });
    const id = x ? x.id : crypto.randomUUID();
    const save = btn(x ? '저장' : '추가', () => pending(save, async () => {
      if (!/^[0-9]{4}$/.test(phone.value)) { toast('전화번호 뒷자리는 숫자 4자리(앞자리 0 포함)로 입력해 주세요.', true); return; }
      if (!div.value) { toast('소속 학부를 선택해 주세요.', true); return; }
      const changesDiv = x && x.division_code && div.value && div.value !== x.division_code;
      const changesRoster = x && (status.value !== x.application_status || ref.value.trim() !== x.application_ref || changesDiv);
      if (changesRoster && !confirm(changesDiv
        ? `소속 학부를 ${divName(x.division_code)} → ${divName(div.value)}(으)로 바꾸면 이 참가자의 조 배정이 해제되고, 두 학부의 조 편성을 다시 반영해야 합니다. 조 편성 발표도 닫힙니다. 계속할까요?`
        : '신청 상태 또는 신청 ID를 바꾸면 현재 조 편성 발표가 자동으로 닫히고, 이 학부의 조 편성 CSV를 다시 반영해야 합니다. 계속할까요?')) return;
      try {
        await api('participants.save', { id, expected_row_version: x ? x.row_version : null, data: {
          application_ref: ref.value.trim(), name: name.value.trim(), phone_last4: phone.value,
          // 소속 학부 하나로 통합: 기존 DB의 학과 칸에도 같은 학부 이름을 저장한다.
          department: divName(div.value), division: div.value, application_status: status.value,
          name_public: consent.checked, ...(consent.checked && email.value.trim() ? { email: email.value.trim() } : {}) } });
        toast('저장했습니다.'); reload();
      } catch (e) { showError(e, reload); }
    }));
    editor.replaceChildren(el('section', { class: 'card' },
      el('h2', { text: x ? '참가자 수정' : '참가자 추가' }),
      el('p', { class: 'note', text: '전체 전화번호·생년월일·주소는 저장하지 않습니다. 신청 ID를 비우면 서버가 manual-ID를 발급합니다(신규만).' }),
      el('div', { class: 'row' }, field('신청 ID', ref), field('이름', name), field('전화번호 뒷자리 4개', phone)),
      el('div', { class: 'row' }, field('소속 학부', div), field('신청 상태', status)),
      el('div', { class: 'row' }, el('label', { class: 'inline' }, consent, '개인정보 활용 동의(같은 조 조원에게 이름 공개·이메일 인증)'), field('이메일', email)),
      el('p', { class: 'note', text: '동의를 끄면 이름이 비공개가 되고 저장된 이메일(해시)도 지워집니다. 이메일은 다시 화면에 보이지 않습니다.' }),
      el('div', { class: 'btns' }, save, btn('닫기', () => editor.replaceChildren(), 'btn sub'))));
  };
  const rows = r.items.map(x => el('tr', null,
    el('td', { class: 'mono', text: x.application_ref }), el('td', { text: x.name }), el('td', { class: 'mono', text: x.phone_last4 }),
    el('td', { text: x.division_code ? divName(x.division_code) : '' }, x.division_code ? null : el('span', { class: 'tag warn', text: '소속 학부 미지정' })),
    el('td', null, el('span', { class: 'tag ' + (x.name_public ? 'on' : ''), text: x.name_public ? (x.has_email ? '공개·이메일' : '공개(이메일 없음)') : '비공개' })),
    el('td', null, el('span', { class: 'tag ' + (x.application_status === 'confirmed' ? 'on' : x.application_status === 'cancelled' ? 'off' : ''), text: STATUS_KO[x.application_status] })),
    el('td', { text: x.saeteo_groups ? `${x.saeteo_groups.group_name} (${x.saeteo_groups.group_code})` : '-' }),
    el('td', null, el('div', { class: 'btns' }, btn('수정', () => open(x), 'btn sub'),
      x.application_status !== 'cancelled' ? btn('취소 처리', ev => {
        if (confirm(`${x.name}(${x.application_ref}) 신청을 취소할까요? 조 배정도 함께 해제되고 조 편성 발표가 닫힙니다.`))
          pending(ev.target, () => api('participants.cancel', { id: x.id, expected_row_version: x.row_version }).then(() => { toast('취소 처리했습니다.'); reload(); }, e => showError(e, reload)));
      }, 'btn danger') : null))));
  const pages = Math.max(1, Math.ceil((r.total || 0) / 50));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '신청 명단' }),
    statsTable(stats, (division, status) => { Object.assign(pstate, { division, status, page: 0 }); reload(); }),
    el('div', { class: 'row' }, field('검색 항목', f), field('검색어', q), field('상태', st), field('소속 학부', dv), el('div', { class: 'shrink' }, search)),
    el('div', { class: 'btns' }, btn('참가자 추가', () => open(null)), btn('Excel·CSV 가져오기', () => openImport(importer, reload), 'btn sub'),
      btn('Google Forms 응답 가져오기', ev => pending(ev.target, () => openForms(importer, reload)), 'btn sub'),
      btn('Excel 양식 다운로드', () => downloadParticipantTemplate(), 'btn sub'),
      btn('빈 CSV 양식', () => CSV.download('신청명단_양식.csv', CSV.toCSV(CSV.PARTICIPANT_HEADER, [])), 'btn sub'),
      me.role === 'owner' ? btn('명단 내보내기(owner)', ev => exportParticipants(ev.target), 'btn sub') : null),
    table(['신청 ID', '이름', '뒷자리', '소속 학부', '조원 공개', '상태', '조', ''], rows),
    el('div', { class: 'pager' },
      pstate.page > 0 ? btn('이전', () => { pstate.page--; reload(); }, 'btn sub') : null,
      el('span', { text: `${pstate.page + 1} / ${pages} (총 ${r.total ?? 0}명)` }),
      pstate.page + 1 < pages ? btn('다음', () => { pstate.page++; reload(); }, 'btn sub') : null)),
  editor, importer);
}

/** 학부 × 상태 인원표. 숫자를 누르면 그 조건으로 목록을 거른다. */
function statsTable(s, go) {
  const cell = (n, division, status) => el('td', null, n ? el('button', { type: 'button', class: 'linkbtn', text: String(n),
    'aria-label': `${division === 'NONE' ? '소속 학부 미지정' : division ? divName(division) : '전체'} ${status ? STATUS_KO[status] : '전체'} ${n}명 보기`,
    onclick: () => go(division, status) }) : '0');
  const rows = [...s.divisions.map(d => ({ code: d.code, name: d.name, ...d })), { code: 'NONE', name: '소속 학부 미지정', ...s.no_division }];
  const sum = k => rows.reduce((a, r) => a + Number(r[k]), 0);
  return table(['소속 학부', '접수', '참가 확정', '취소', '합계'], [
    ...rows.map(r => el('tr', null, el('td', { text: r.name }), cell(Number(r.pending), r.code, 'pending'),
      cell(Number(r.confirmed), r.code, 'confirmed'), cell(Number(r.cancelled), r.code, 'cancelled'),
      cell(Number(r.pending) + Number(r.confirmed) + Number(r.cancelled), r.code, ''))),
    el('tr', null, el('th', { text: '전체' }), cell(sum('pending'), '', 'pending'), cell(sum('confirmed'), '', 'confirmed'),
      cell(sum('cancelled'), '', 'cancelled'), cell(Number(s.total), '', ''))]);
}

async function exportParticipants(button) {
  await divisions();
  if (!confirm('전체 명단(이름·뒷자리·소속 학부·상태·조)을 내려받습니다. 개인정보 파일이므로 승인된 안전한 곳에만 보관하고 GitHub·메신저에 올리지 마세요. 이 작업은 기록됩니다. 계속할까요?')) return;
  await pending(button, async () => {
    try {
      const { rows } = await api('participants.export');
      CSV.download(`신청명단_${new Date().toISOString().slice(0, 10)}.csv`, CSV.toCSV(
        ['application_ref', 'name', 'phone_last4', 'division', 'application_status', 'group_code', 'group_name'],
        rows.map(x => [x.application_ref, x.name, x.phone_last4, x.division_code ? divName(x.division_code) : '', x.application_status,
          x.saeteo_groups ? x.saeteo_groups.group_code : '', x.saeteo_groups ? x.saeteo_groups.group_name : ''])));
    } catch (e) { showError(e); }
  });
}

/** CSV 또는 Excel(.xlsx)을 브라우저에서만 읽는다. 결과: { header, rows, numeric?, sheet? } */
async function readFile(input, { excel = false } = {}) {
  const file = input.files && input.files[0];
  if (!file) throw new Error(excel ? 'Excel(.xlsx) 또는 CSV 파일을 선택해 주세요.' : 'CSV 파일을 선택해 주세요.');
  try {
    if (/\.xlsx$/i.test(file.name)) {
      if (!excel) throw new Error('이 화면은 CSV만 받습니다. 엑셀은 "CSV UTF-8"로 저장해 올려 주세요.');
      if (file.size > XLSX.MAX_FILE_BYTES) throw new Error('파일이 너무 큽니다(최대 5MB).');
      return await XLSX.readXlsx(await file.arrayBuffer());
    }
    if (/\.(xls|ods|numbers)$/i.test(file.name)) {
      throw new Error(excel ? '예전 .xls·.ods 형식은 읽지 않습니다. Excel에서 ".xlsx" 또는 "CSV UTF-8"로 저장해 주세요.' : '엑셀 파일은 "CSV UTF-8(쉼표로 분리)"로 저장한 뒤 올려 주세요.');
    }
    if (file.size > CSV.MAX_BYTES) throw new Error('파일이 너무 큽니다(최대 2MB).');
    return CSV.parseCSV(await file.text());
  } finally {
    input.value = '';   // 원본 파일 참조 해제
  }
}
function mappingUI(header, fields, labels, initial) {
  const selects = {};
  const ui = el('div', { class: 'row' }, fields.map(fl => {
    const s = el('select', null, el('option', { value: '-1', text: '(없음)' }), header.map((h, i) => el('option', { value: String(i), text: h || `(${i + 1}열)` })));
    s.value = String(initial[fl] ?? -1); selects[fl] = s;
    return field(labels[fl], s);
  }));
  return { ui, get: () => Object.fromEntries(fields.map(fl => [fl, Number(selects[fl].value)])) };
}

const IMPORT_MAX = 1000;
const RESULT_KO = { new: '신규', changed: '수정', unchanged: '변경 없음', error: '오류' };
const FIELD_KO = { name: '이름', phone_last4: '뒷자리', department: '소속 학부 표기', application_status: '상태', division_code: '소속 학부', name_public: '조원 공개', email: '이메일' };
const showVal = (k, v) => k === 'application_status' ? (STATUS_KO[v] || v) : k === 'division_code' ? (v ? divName(v) : '미지정')
  : k === 'name_public' ? (v ? '공개' : '비공개') : v;

/**
 * 가져오기 검토 표(Excel·CSV·Google Forms 공통).
 * items: [{ row, issues, preview, line }] — row는 보낼 값, preview는 서버 미리보기 결과.
 * - 오류 행은 선택할 수 없다. 파일은 오류가 하나라도 있으면 저장 불가(strict), 폼은 오류 응답만 빼고 저장 가능.
 * - 신규·수정은 기본 선택, 같은 이름+뒷자리(중복 가능)는 기본 제외.
 * - 이미 참가 확정인 사람의 상태·학부를 바꾸는 행은 기본 제외, "확정자 변경 승인"을 체크해야 포함(confirm_change).
 */
function importReview(items, { strict, lineLabel, onCommit }) {
  const kind = it => it.issues.length || it.preview.result === 'error' ? 'error' : it.preview.result;
  const errorsOf = it => [...it.issues, ...(it.preview.errors || [])];
  const count = k => items.filter(it => kind(it) === k).length;
  const dups = items.filter(it => kind(it) !== 'error' && it.preview.duplicate).length;
  const guards = items.filter(it => kind(it) !== 'error' && it.preview.needs_confirm).length;
  const boxes = [];
  const summary = el('p', { class: 'note' });
  const commit = btn('선택한 행 저장', () => pending(commit, async () => {
    const chosen = boxes.filter(b => b.input.checked).map(b => b.it);
    if (!chosen.length) { toast('저장할 행을 선택해 주세요.', true); return; }
    if (chosen.length > IMPORT_MAX) { toast(`한 번에 최대 ${IMPORT_MAX}행까지 저장할 수 있습니다.`, true); return; }
    const nNew = chosen.filter(it => kind(it) === 'new').length, nCh = chosen.length - nNew;
    const nGuard = chosen.filter(it => it.preview.needs_confirm).length;
    if (!confirm(`신규 ${nNew}명, 수정 ${nCh}명을 한 번에 저장합니다.${nGuard ? `\n그중 ${nGuard}명은 이미 참가 확정인 사람의 상태 또는 학부를 바꿉니다(조 배정 해제).` : ''}\n하나라도 실패하면 아무것도 저장되지 않습니다. 계속할까요?`)) return;
    await onCommit(chosen.map(it => ({ ...it.row, expected_row_version: it.preview.expected_row_version ?? null,
      ...(it.preview.needs_confirm ? { confirm_change: true } : {}) })));
  }));
  const refresh = () => {
    const n = boxes.filter(b => b.input.checked).length;
    summary.textContent = `선택 ${n}행 저장 예정`;
    commit.disabled = !n || (strict && count('error') > 0);
  };
  const trs = items.map(it => {
    const k = kind(it);
    const p = it.preview;
    let pick = null;
    if (k === 'new' || k === 'changed') {
      const input = el('input', { type: 'checkbox', 'aria-label': `${it.row.application_ref} 저장 선택` });
      input.checked = !p.duplicate && !p.needs_confirm;
      input.addEventListener('change', refresh);
      boxes.push({ input, it });
      pick = el('label', { class: 'inline' }, input, p.needs_confirm ? '확정자 변경 승인' : p.duplicate ? '그래도 추가' : '저장');
    }
    const notes = [errorsOf(it).join(', '),
      k === 'changed' && p.current ? '변경: ' + p.changed_fields.map(f => f === 'email' ? (it.row.name_public ? '이메일 등록/변경' : '이메일 삭제(비동의)')
        : `${FIELD_KO[f] || f} ${showVal(f, p.current[f])} → ${showVal(f, f === 'division_code' ? p.division_code : it.row[f])}`).join(', ') : '',
      p.needs_confirm ? '이미 참가 확정인 사람의 상태 또는 소속 학부가 바뀝니다. 자동으로 반영하지 않으며, 승인하면 조 배정이 해제됩니다.' : '',
      p.duplicate ? (p.duplicate_in_db ? '같은 이름+뒷자리가 이미 명단에 있습니다(중복 신청 또는 동명이인). 기본 제외' : '같은 이름+뒷자리가 파일 안에 또 있습니다. 기본 제외') : ''].filter(Boolean).join('\n');
    return el('tr', { class: 'r-' + (k === 'error' ? 'error' : p.needs_confirm ? 'guard' : p.duplicate ? 'dup' : k) },
      el('td', { text: String(it.line) }), el('td', { class: 'mono', text: it.row.application_ref }), el('td', { text: it.row.name }),
      el('td', { class: 'mono', text: it.row.phone_last4 }), el('td', { text: p.division_code ? divName(p.division_code) : (k === 'error' ? '' : '미지정') }),
      el('td', { text: STATUS_KO[it.row.application_status] || '' }),
      el('td', { text: it.row.name_public === undefined ? '-' : it.row.name_public ? ('공개' + (it.row.email || it.has_email ? '·이메일' : '')) : '비공개' }),
      el('td', null, el('span', { class: 'tag ' + (k === 'error' ? 'off' : p.needs_confirm || p.duplicate ? 'warn' : k === 'new' ? 'on' : ''), text: RESULT_KO[k] + (p.duplicate && k !== 'error' ? '·중복' : '') })),
      el('td', null, pick), el('td', { class: 'pre', text: notes }));
  });
  refresh();
  const bad = count('error');
  return el('div', null,
    el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('b', { text: String(count('new')) }), el('span', { text: '신규' })),
      el('div', { class: 'stat' }, el('b', { text: String(count('changed')) }), el('span', { text: '수정' })),
      el('div', { class: 'stat' }, el('b', { text: String(count('unchanged')) }), el('span', { text: '변경 없음' })),
      el('div', { class: 'stat' }, el('b', { text: String(dups) }), el('span', { text: '중복 의심' })),
      el('div', { class: 'stat' }, el('b', { text: String(bad) }), el('span', { text: '오류' }))),
    bad ? el('p', { class: 'err', text: strict ? `오류 ${bad}행: 파일을 고친 뒤 다시 올려 주세요. 오류가 있으면 저장할 수 없습니다.` : `오류 ${bad}행은 저장할 수 없습니다(폼 응답을 고치거나 개별 추가로 처리).` } ) : el('p', { class: 'ok', text: '오류 없음' }),
    guards ? el('p', { class: 'warn', text: `참가 확정자의 상태·소속 학부 변경 ${guards}행은 자동으로 반영하지 않습니다. 맞는 경우에만 "확정자 변경 승인"을 체크하세요.` }) : null,
    table([lineLabel, '신청 ID', '이름', '뒷자리', '소속 학부', '상태', '조원 공개', '결과', '선택', '비고'], trs),
    summary, commit);
}

function openImport(box, reload) {
  const file = el('input', { type: 'file', accept: '.xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const out = el('div');
  const load = btn('파일 읽기', () => pending(load, async () => {
    let parsed;
    try { parsed = await readFile(file, { excel: true }); } catch (e) { toast(e.message, true); return; }
    if (parsed.rows.length > IMPORT_MAX) { toast(`한 번에 최대 ${IMPORT_MAX}행까지 가져올 수 있습니다(현재 ${parsed.rows.length}행). 파일을 나눠 주세요.`, true); return; }
    if (!parsed.rows.length) { toast('머리글 아래에 데이터 행이 없습니다.', true); return; }
    const fields = ['application_ref', 'division', 'name', 'phone_last4', 'phone_full', 'department', 'application_status', 'email', 'consent'];
    const labels = { application_ref: '신청 ID 열(없으면 자동 생성)', name: '이름 열', phone_last4: '전화번호 뒷자리 4개 열', phone_full: '전체 전화번호 열(뒷자리만 추출)', division: '소속 학부 열(학부·소속 열)', department: '학과 열(이전 파일 호환: 학부와 다르면 오류)', application_status: '신청 상태 열',
      email: '이메일 열(조원 확인 인증용)', consent: '개인정보 활용 동의 열' };
    const map = mappingUI(parsed.header, fields, labels, CSV.guessMapping(parsed.header, fields));
    const def = el('select', null, el('option', { value: 'pending', text: '접수' }), el('option', { value: '', text: '(지정 안 함: 상태 열 필수)' }));
    const genRefs = parsed.rows.map(() => CSV.newRef(parsed.sheet ? 'XL' : 'CS'));
    const previewBtn = btn('미리보기(검증)', () => pending(previewBtn, () => preview(parsed, map.get(), def.value, genRefs)));
    out.replaceChildren(
      el('h3', { text: `열 매핑 (${parsed.sheet ? `시트 "${parsed.sheet}", ` : ''}${parsed.rows.length}행)` }), map.ui,
      el('div', { class: 'row' }, field('상태 열이 없을 때 기본 상태', def)),
      el('p', { class: 'note', text: '소속 학부는 바이오의공학부·보건정책관리학부·바이오시스템의과학부·보건환경융합과학부 중 하나입니다. 이전 파일처럼 학부와 학과 열이 함께 있으면 둘 중 값이 있는 것을 쓰고, 둘이 다르면 덮어쓰지 않고 오류로 표시합니다.\n개인정보 활용 동의 열을 지정하면 거부(비동의·동의하지 않음)라고 답한 사람을 뺀 모두가 같은 조 조원에게 이름이 공개되고, 이메일로 조원 확인 인증을 할 수 있습니다. 이메일은 서버에서 해시로만 저장되고 화면에 다시 보이지 않습니다. 동의 열을 지정하지 않으면 기존 동의 정보는 그대로 둡니다.\n전체 전화번호 열을 지정하면 브라우저에서 끝 4자리만 추출해 보내며 원본 번호는 서버로 보내지 않습니다.\n신청 ID 열이 없으면 이번에 읽은 행마다 새 ID를 만듭니다. 같은 파일을 다시 올리면 새 ID가 생기므로, 이미 있는 같은 이름+뒷자리는 "중복"으로 표시되고 기본 제외됩니다.' }),
      previewBtn, el('div', { class: 'pv' }));
  }));
  async function preview(parsed, mapping, defaultStatus, genRefs) {
    await divisions();
    const pv = out.querySelector('.pv');
    const useFull = mapping.phone_full >= 0 && mapping.phone_last4 < 0;
    if (mapping.name < 0 || (mapping.phone_last4 < 0 && mapping.phone_full < 0)) { toast('이름 열과 전화번호(뒷자리 또는 전체) 열을 지정해 주세요.', true); return; }
    // 신청 ID 칸이 비어 있으면(열이 없거나 빈 칸) 파일을 읽을 때 만든 새 ID를 쓴다.
    const { rows, issues } = CSV.participantRows(parsed, mapping, useFull, { defaultStatus, genRefs });
    let server;
    try { server = (await api('participants.importPreview', { rows })).rows; } catch (e) { showError(e); return; }
    const items = rows.map((row, i) => ({ row, issues: issues[i], preview: server[i], line: parsed.rowNumbers ? parsed.rowNumbers[i] : i + 2 }));
    pv.replaceChildren(importReview(items, { strict: true, lineLabel: parsed.rowNumbers ? 'Excel 행' : 'CSV 행', onCommit: async sel => {
      try {
        const res = await api('participants.importCommit', { rows: sel });
        toast(`저장 완료: 신규 ${res.created}, 수정 ${res.updated}, 변경 없음 ${res.unchanged}`); reload();
      } catch (e) {
        if (e.status === 409) toast('미리보기 이후 다른 변경이 있었습니다. 다시 미리보기 해 주세요.', true); else showError(e);
      }
    } }));
  }
  box.replaceChildren(el('section', { class: 'card', 'aria-label': '신청 명단 가져오기' },
    el('h2', { text: '신청 명단 가져오기 (Excel·CSV)' }),
    el('p', { class: 'note', text: 'Excel(.xlsx) 또는 CSV UTF-8 파일을 올립니다. Google 스프레드시트의 응답은 "파일 → 다운로드 → Microsoft Excel(.xlsx)"로 받은 파일을 그대로 올릴 수 있습니다(시트를 공개로 바꾸지 마세요).\n필수: 이름, 전화번호(뒷자리 4개 또는 전체 번호), 소속 학부(4개 학부 중 하나). 상태는 접수/참가 확정/취소.\n미리보기에서 신규·수정·중복·오류를 확인하고, 선택한 행만 한 번에 저장합니다. 오류가 있으면 아무것도 저장되지 않습니다.\n이미 참가 확정인 사람의 상태·소속 학부는 파일로 자동으로 바뀌지 않습니다(행별 승인 필요).\n파일은 브라우저에서만 읽고 저장소·로그에 남기지 않습니다. 다 쓴 개인정보 파일은 삭제하세요.' }),
    field('Excel 또는 CSV 파일', file), load, out, btn('닫기', () => box.replaceChildren(), 'btn sub')));
}

function downloadParticipantTemplate() {
  const blob = XLSX.writeXlsx({
    sheetName: '신청명단', header: CSV.PARTICIPANT_XLSX_HEADER, blankRows: 1000,
    columns: [{ width: 22 }, { width: 22, list: CSV.DIVISIONS.map(d => d.name) }, { width: 14 }, { width: 16 }, { width: 14, list: ['접수', '참가 확정', '취소'] },
      { width: 28 }, { width: 18, list: ['동의', '비동의'] }],
  });
  const a = document.createElement('a'), url = URL.createObjectURL(blob);
  a.href = url; a.download = '신청명단_양식.xlsx'; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ───────── Google Forms 응답 가져오기 ─────────
   owner: 폼 연결(폼 ID) + 질문 매핑(이름·전화번호·소속 학부). 운영진: 응답 가져오기 → 미리보기 → 선택 행 저장.
   응답 ID(responseId)로 신청 ID(GF-…)를 만들어 같은 응답은 다시 등록되지 않고, 응답을 수정하면 "수정"으로 보인다.
   폼 응답은 신청 상태를 바꾸지 않는다(새 응답은 접수, 기존 사람은 현재 상태 유지). */
async function openForms(box, reload) {
  let st;
  try { st = await api('forms.status'); } catch (e) { showError(e); return; }
  const cfg = st.config;
  const owner = me.role === 'owner';
  const out = el('div');
  const parts = [el('h2', { text: 'Google Forms 응답 가져오기' })];
  if (!st.configured) {
    parts.push(el('p', { class: 'warn', text: '서버에 Google 서비스 계정 키가 아직 설정되지 않았습니다. README의 "Google Forms 연동 설정" 순서대로 owner가 설정해야 합니다. 그 전에는 Google 스프레드시트에서 Excel로 다운로드해 "Excel·CSV 가져오기"를 쓰세요.' }));
  } else {
    parts.push(el('p', { class: 'note', text: `연결 계정(폼 공유 대상): ${st.service_account_email}\n폼 편집 화면 → 공유(공동작업자 추가)에서 이 주소를 편집자로 추가해야 응답을 읽을 수 있습니다. 폼·시트를 전체 공개하지 마세요.` }));
  }
  parts.push(el('p', { class: 'note', text: cfg.form_id
    ? `연결된 폼: ${cfg.form_title || '(제목 없음)'} · 전화번호 ${cfg.phone_mode === 'last4' ? '뒷자리 4개' : '전체 번호(뒷자리만 저장)'} · 마지막 가져오기 ${fmt(cfg.last_synced_at)}`
    : '연결된 폼이 없습니다.' }));
  if (owner && st.configured) {
    const formId = el('input', { value: cfg.form_id || '', placeholder: 'https://docs.google.com/forms/d/…/edit 또는 폼 ID', maxlength: '400' });
    const qbox = el('div');
    const loadQ = btn('질문 불러오기', () => pending(loadQ, async () => {
      let q;
      try { q = await api('forms.questions', { form_id: formId.value }); } catch (e) { showError(e); return; }
      const opts = sel => { const s = el('select', null, el('option', { value: '', text: '(없음)' }), q.questions.map(x => el('option', { value: x.questionId, text: x.title || x.questionId }))); s.value = sel || ''; return s; };
      const guess = w => (q.questions.find(x => w.some(k => x.title.includes(k))) || {}).questionId;
      const m = cfg.mapping || {};
      const sName = opts(m.name || guess(['이름', '성명'])), sPhone = opts(m.phone || guess(['전화', '연락처', '휴대폰'])),
        sDiv = opts(m.division || guess(['소속 학부', '학부', '소속'])), sDept = opts(m.department || guess(['학과', '전공'])),
        sEmail = opts(m.email || guess(['이메일', '메일'])), sConsent = opts(m.consent || guess(['개인정보', '동의']));
      const mode = el('select', null, el('option', { value: 'full', text: '전체 전화번호(뒷자리만 저장)' }), el('option', { value: 'last4', text: '뒷자리 4개' }));
      mode.value = cfg.phone_mode || 'full';
      const save = btn('이 폼 연결 저장(owner)', () => pending(save, async () => {
        if (!sName.value || !sPhone.value || !sDiv.value) { toast('이름·전화번호·소속 학부 질문을 지정해 주세요.', true); return; }
        try {
          await api('forms.saveConfig', { form_id: formId.value, form_title: q.title, phone_mode: mode.value, expected_row_version: cfg.row_version,
            mapping: { name: sName.value, phone: sPhone.value, division: sDiv.value, department: sDept.value || null,
              email: sEmail.value || null, consent: sConsent.value || null } });
          toast('폼 연결을 저장했습니다.'); openForms(box, reload);
        } catch (e) { showError(e, () => openForms(box, reload)); }
      }));
      qbox.replaceChildren(el('p', { class: 'note', text: `폼 "${q.title}" 질문 ${q.questions.length}개. 이름·전화번호·소속 학부와 개인정보 활용 동의·이메일(해시로만)만 가져옵니다. 다른 답은 저장하지 않습니다.` }),
        el('div', { class: 'row' }, field('이름 질문', sName), field('전화번호 질문', sPhone), field('전화번호 형식', mode)),
        el('div', { class: 'row' }, field('소속 학부 질문', sDiv), field('학과 질문(이전 폼 호환, 선택 — 학부와 다르면 오류)', sDept)),
        el('div', { class: 'row' }, field('개인정보 활용 동의 질문', sConsent), field('이메일 질문(폼이 이메일을 자동 수집하면 비워도 됨)', sEmail)),
        el('p', { class: 'note', text: '동의 질문을 지정하면 거부라고 답한 사람을 뺀 모두가 같은 조 조원에게 이름이 공개되고 이메일 인증을 쓸 수 있습니다. 이메일은 해시로만 저장됩니다.' }), save);
    }));
    parts.push(el('details', { open: cfg.form_id ? null : '' }, el('summary', { text: '폼 연결·질문 매핑(owner)' }),
      el('div', { class: 'row' }, field('Google 폼 편집 주소 또는 ID', formId), el('div', { class: 'shrink' }, loadQ)), qbox,
      cfg.form_id ? btn('연결 해제', ev => {
        if (confirm('폼 연결을 해제할까요? 이미 가져온 명단은 그대로 남습니다.')) pending(ev.target, () => api('forms.saveConfig', { form_id: null, mapping: {}, expected_row_version: cfg.row_version })
          .then(() => { toast('연결을 해제했습니다.'); openForms(box, reload); }, e => showError(e)));
      }, 'btn danger') : null));
  }
  const sync = btn('응답 가져오기(미리보기)', () => pending(sync, async () => {
    let r;
    try { r = await api('forms.syncPreview'); } catch (e) { showError(e); return; }
    await divisions();
    if (!r.items.length) { out.replaceChildren(el('p', { class: 'note', text: '아직 응답이 없습니다.' })); return; }
    // 소속 학부 하나로 통합: 학부·학과 답이 함께 있고 다르면 덮어쓰지 않고 오류(서버 규칙과 같음)
    const items = r.items.map((x, i) => {
      const u = CSV.unifyDivision(x.division, x.department === x.division ? '' : x.department);
      return { row: { application_ref: x.application_ref, name: x.name, phone_last4: x.phone_last4, department: u.name || x.department, division: u.name || x.division,
        application_status: x.application_status, ...(x.name_public === undefined ? {} : { name_public: x.name_public }) },
        has_email: x.has_email, issues: [...(x.issues || []), ...(u.error && !(x.issues || []).includes(u.error) ? [u.error] : [])], preview: x.preview, line: i + 1 };
    });
    out.replaceChildren(el('p', { class: 'note', text: `폼 "${r.form_title}" 응답 ${r.total}개를 읽었습니다. 아직 저장되지 않았습니다.` }),
      importReview(items, { strict: false, lineLabel: '응답', onCommit: async sel => {
        try {
          const res = await api('forms.syncCommit', { snapshot: r.snapshot, rows: sel.map(x => ({ application_ref: x.application_ref, expected_row_version: x.expected_row_version, confirm_change: x.confirm_change === true })) });
          toast(`저장 완료: 신규 ${res.created}, 수정 ${res.updated}, 변경 없음 ${res.unchanged}`); reload();
        } catch (e) {
          if (e.status === 409) toast('미리보기 이후 폼 응답이나 명단이 바뀌었습니다. 다시 가져오기 해 주세요.', true); else showError(e);
        }
      } }));
  }));
  sync.disabled = !st.configured || !cfg.form_id;
  parts.push(el('div', { class: 'btns' }, sync), out, btn('닫기', () => box.replaceChildren(), 'btn sub'));
  box.replaceChildren(el('section', { class: 'card', 'aria-label': 'Google Forms 응답 가져오기' }, ...parts));
}

/* ───────── 조 편성: 학부별 CSV 반영 → 전체 검수 → owner 일괄 발표 ─────────
   학부마다 그 학부 참가 확정자 전원을 한 번에 교체합니다(다른 학부 배정은 그대로). 같은 조 번호를 학부마다 쓸 수 있습니다.
   서버로는 신청 ID·조 코드·조명(·소속 학부 확인용)만 보내고, 이름 열은 화면 확인용입니다. */
const gstate = { div: null };
const groupTable = list => table(['조 코드', '조명', '인원'], list.map(g => el('tr', null,
  el('td', { class: 'mono', text: g.group_code }), el('td', { text: g.group_name }), el('td', { text: String(g.count) }))));

/** CSV 업로드 → 열 매핑 → 미리보기 → 반영. division=null이면 전체 학부(기존 방식). */
function groupUploader(division, reload) {
  const label = division ? divName(division) : '전체 학부';
  const out = el('div');
  const file = el('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': `${label} 조 편성 CSV 파일` });
  const load = btn('파일 읽기', () => pending(load, async () => {
    let parsed;
    try { parsed = await readFile(file); } catch (e) { toast(e.message, true); return; }
    if (parsed.rows.length > 2000) { toast('최대 2,000행까지 반영할 수 있습니다.', true); return; }
    const fields = ['application_ref', 'group_code', 'group_name', 'division'];
    const map = mappingUI(parsed.header, fields,
      { application_ref: '신청 ID 열', group_code: '조 코드(번호) 열', group_name: '조명 열', division: '소속 학부 열(있으면 학부 일치 확인)' },
      CSV.guessMapping(parsed.header, fields));
    const pvBtn = btn('미리보기(검증)', () => pending(pvBtn, () => preview(CSV.groupRows(parsed, map.get()))));
    out.replaceChildren(el('h3', { text: `열 매핑 (${parsed.rows.length}행)` }), map.ui,
      el('p', { class: 'note', text: '서버로는 신청 ID, 조 코드, 조명(과 학부 확인용 소속 학부 열)만 보냅니다. 이름 열은 전송하지 않습니다.' }),
      pvBtn, el('div', { class: 'pv' }));
  }));
  async function preview(rows) {
    const pv = out.querySelector('.pv');
    let p;
    try { p = await api('groups.importPreview', division ? { division, rows } : { rows }); } catch (e) { showError(e); return; }
    const ok = !p.errors.length && !p.missing_confirmed_refs.length && p.row_count === p.confirmed_total
      && (division || !p.confirmed_without_division);
    const expected = division ? p.division_revision : p.group_revision;
    const agree = el('input', { type: 'checkbox' });
    const apply = btn(division ? `${label} 조 편성 반영` : '전체 조 편성 반영', () => pending(apply, async () => {
      if (!agree.checked) { toast('기존 조 편성을 교체한다는 항목에 체크해 주세요.', true); return; }
      try {
        await api('groups.applyBatch', { ...(division ? { division } : {}), rows, expected_revision: expected, confirm_replace_all: true });
        toast(`${label} 반영 완료. 조회는 아직 비공개입니다. 모든 학부를 검수한 뒤 owner가 전체 발표합니다.`); reload();
      } catch (e) {
        if (e.status === 409) { toast('미리보기 이후 명단이나 조 편성이 바뀌었습니다. 다시 미리보기 해 주세요.', true); reload(); } else showError(e);
      }
    }));
    apply.disabled = !ok;
    const groups = division ? p.groups : p.groups.map(g => ({ ...g, group_code: `${divName(g.division_code)} · ${g.group_code}` }));
    pv.replaceChildren(
      el('p', { class: ok ? 'ok' : 'err', text: ok ? `검증 통과: ${label} 참가 확정자 ${p.confirmed_total}명 전원 포함, 중복 없음` : 'CSV를 수정해야 반영할 수 있습니다.' }),
      el('p', { class: 'note', text: `${label} 참가 확정 ${p.confirmed_total}명 · CSV ${p.row_count}행 · 미리보기 revision ${expected}` }),
      !division && p.confirmed_without_division ? el('p', { class: 'err', text: `학부 미지정 참가 확정자 ${p.confirmed_without_division}명: 신청 명단에서 학부를 지정해야 합니다.` }) : null,
      p.missing_confirmed_refs.length ? el('p', { class: 'err', text: `CSV에 없는 확정자(배정 누락) ${p.missing_confirmed_refs.length}명: ${p.missing_confirmed_refs.slice(0, 50).join(', ')}${p.missing_confirmed_refs.length > 50 ? ' …' : ''}` }) : null,
      p.errors.length ? table(['CSV 행', '오류'], p.errors.slice(0, 300).map(x => el('tr', { class: 'r-error' }, el('td', { text: String(x.row + 1) }), el('td', { text: x.errors.join(', ') })))) : null,
      el('h3', { text: '조별 인원(미리보기)' }), groupTable(groups),
      el('label', { class: 'inline' }, agree, division
        ? `${label}의 기존 조 편성을 이 CSV로 교체합니다(다른 학부는 그대로, 부분 반영 없음)`
        : '4개 학부 전체의 기존 조 편성을 이 CSV로 교체합니다(부분 반영 없음)'), apply);
  }
  return el('div', null, field('CSV 파일', file), load, out);
}

async function downloadTemplate(division) {
  const label = division ? divName(division) : '전체 학부';
  if (!confirm(`${label} 참가 확정자 명단(신청 ID·이름·소속 학부)이 담긴 파일을 내려받습니다. 조 편성 작업 후 안전하게 삭제하세요. 이 작업은 기록됩니다.`)) return;
  try {
    const { rows } = await api('participants.assignmentTemplate', division ? { division } : {});
    CSV.download(`조편성_양식_${division ? divName(division) : '전체'}.csv`, CSV.toCSV(CSV.GROUP_TEMPLATE_HEADER,
      rows.map(r => [r.application_ref, r.name, r.division_code ? divName(r.division_code) : '', '', ''])));
  } catch (e) { showError(e); }
}

async function groups() {
  await divisions();
  const s = await api('groups.summary');
  const reload = () => show('groups');
  const st = s.settings;
  const owner = me.role === 'owner';
  if (!gstate.div || !s.divisions.some(d => d.code === gstate.div)) gstate.div = s.divisions[0].code;
  const D = s.divisions.find(d => d.code === gstate.div);
  const state = d => !d.confirmed ? ['확정자 없음', ''] : d.applied_at && !d.unassigned ? ['반영 완료', 'on'] : d.applied_at ? ['미배정 있음', 'warn'] : ['미반영', 'warn'];

  const overview = table(['학부', '참가 확정', '배정', '미배정', '조 수', '상태'], s.divisions.map(d => {
    const [txt, cls] = state(d);
    return el('tr', { 'aria-current': d.code === gstate.div ? 'true' : null },
      el('td', { text: d.name }), el('td', { text: String(d.confirmed) }), el('td', { text: String(d.assigned) }),
      el('td', { text: String(d.unassigned) }), el('td', { text: String(d.groups.length) }),
      el('td', null, el('span', { class: 'tag ' + cls, text: txt })));
  }));
  const sub = el('nav', { class: 'subtabs', 'aria-label': '학부 선택' }, s.divisions.map(d =>
    el('button', { type: 'button', text: d.name, 'aria-current': d.code === gstate.div ? 'page' : 'false', onclick: () => { gstate.div = d.code; reload(); } })));

  const [dTxt, dCls] = state(D);
  const divisionCard = el('section', { class: 'card', 'aria-label': `${D.name} 조 편성` },
    el('h2', { text: `${D.name} 조 편성` }),
    el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('b', { text: String(D.confirmed) }), el('span', { text: '참가 확정' })),
      el('div', { class: 'stat' }, el('b', { text: String(D.assigned) }), el('span', { text: '조 배정' })),
      el('div', { class: 'stat' }, el('b', { text: String(D.unassigned) }), el('span', { text: '미배정' })),
      el('div', { class: 'stat' }, el('b', null, el('span', { class: 'tag ' + dCls, text: dTxt })), el('span', { text: `최근 반영 ${fmt(D.applied_at)}` }))),
    D.confirmed && !D.applied_at ? el('p', { class: 'warn', text: '이 학부의 유효한 조 편성이 없습니다(아직 반영하지 않았거나 이 학부 명단이 바뀌어 무효화됨). CSV를 반영해 주세요.' }) : null,
    el('h3', { text: '현재 조별 인원' }),
    D.groups.length ? groupTable(D.groups) : el('p', { class: 'note', text: '배정된 조가 없습니다.' }),
    el('div', { class: 'btns' }, owner ? btn(`${D.name} 양식 다운로드(owner)`, ev => pending(ev.target, () => downloadTemplate(D.code)), 'btn sub')
      : el('p', { class: 'note', text: '양식 다운로드와 전체 발표는 owner가 합니다.' })),
    el('h3', { text: `${D.name} 조 편성 CSV 업로드` }),
    D.confirmed ? groupUploader(D.code, reload) : el('p', { class: 'note', text: '이 학부에는 참가 확정자가 없습니다.' }));

  // 최종 검수 + 일괄 발표
  const checks = [
    ...s.divisions.filter(d => d.confirmed).map(d => [`${d.name}: 확정자 ${d.confirmed}명 전원 배정·반영`, !!d.applied_at && !d.unassigned]),
    [`학부 미지정 참가 확정자 0명 (현재 ${s.confirmed_without_division}명)`, !s.confirmed_without_division],
    [`전체 미배정 확정자 0명 (현재 ${s.unassigned_confirmed}명)`, !s.unassigned_confirmed],
    ['참가 확정자 1명 이상', s.confirmed_total > 0],
  ];
  const publish = btn('조 편성 전체 발표', ev => {
    if (!confirm(`4개 학부 참가 확정자 ${s.confirmed_total}명 전원의 조 편성을 한꺼번에 공개합니다. 참가자는 이름+뒷자리로 자신의 조명만 확인할 수 있습니다. 발표할까요?`)) return;
    pending(ev.target, () => api('groups.publishAll', { expected_revision: st.group_revision }).then(() => { toast('전체 발표했습니다.'); reload(); }, e => showError(e, reload)));
  });
  const hide = btn('발표 취소(전체 비공개)', ev => pending(ev.target, () =>
    api('groups.hideAll', { expected_revision: st.group_revision }).then(() => { toast('조 편성 조회를 닫았습니다.'); reload(); }, e => showError(e, reload))), 'btn danger');
  publish.disabled = !s.complete || !st.group_batch_applied_at || st.group_lookup_enabled;
  const rosterBtn = btn(st.group_roster_enabled ? '조원 명단 공개 끄기' : '조원 명단 공개 켜기', ev => {
    const on = !st.group_roster_enabled;
    if (on && !confirm('같은 조 참가 확정자가 이메일 인증 후 서로의 조원 명단을 볼 수 있게 합니다. 이름은 개인정보 활용에 동의한 조원끼리만 보이고, 나머지는 "비공개 조원"으로 표시됩니다. 켤까요?')) return;
    pending(ev.target, () => api('groups.rosterSet', { enabled: on }).then(() => { toast(on ? '조원 명단 공개를 켰습니다.' : '조원 명단 공개를 껐습니다.'); reload(); }, e => showError(e, reload)));
  }, st.group_roster_enabled ? 'btn danger' : 'btn sub');
  rosterBtn.disabled = !st.group_lookup_enabled && !st.group_roster_enabled;
  // 이메일 인증 조원 명단은 SMTP 설정 전까지 보류(config.js memberRoster). 이미 켜져 있다면 끄기는 계속 가능.
  const rosterAvail = C.memberRoster === true || st.group_roster_enabled;
  const finalCard = el('section', { class: 'card', 'aria-label': '최종 검수 및 전체 발표' },
    el('h2', { text: '최종 검수 및 전체 발표' }),
    el('ul', { class: 'checks' }, checks.map(([txt, okv]) => el('li', { class: okv ? 'ok' : 'err', text: (okv ? '✓ ' : '✗ ') + txt }))),
    el('p', { class: 'note', text: `조 편성 조회: ${st.group_lookup_enabled ? '공개 중' : '비공개'} · 조원 명단: ${st.group_roster_enabled ? '공개 중(이메일 인증)' : C.memberRoster === true ? '비공개' : '사용 안 함(운영진 별도 안내)'} · 전체 revision ${st.group_revision}\n` +
      (C.memberRoster === true ? '조원 명단은 조 편성 발표 뒤에만 켤 수 있고, 발표가 닫히면(명단 변경 포함) 자동으로 꺼집니다.' : '참가자 이메일 인증(메일 발송) 설정 전이라 조원 명단 조회 기능은 꺼 두었습니다. 조원 명단은 운영진이 별도로 안내해 주세요.') }),
    el('div', { class: 'btns' }, owner ? publish : null, owner && st.group_lookup_enabled ? hide : null, owner && rosterAvail ? rosterBtn : null,
      owner ? btn('전체 학부 양식 다운로드(owner)', ev => pending(ev.target, () => downloadTemplate(null)), 'btn sub') : null),
    el('details', null, el('summary', { text: '전체 학부 CSV 한 번에 반영(기존 방식)' }),
      el('p', { class: 'note', text: '4개 학부 확정자 전원이 들어 있는 CSV 하나로 모든 학부를 한 번에 교체합니다. 각 행의 학부는 신청 명단의 학부를 따릅니다.' }),
      groupUploader(null, reload)));

  view.replaceChildren(
    el('section', { class: 'card' },
      el('h2', { text: '조 편성 (학부별)' }),
      el('p', { class: 'note', text: '순서: ① 신청 명단에서 학부·참가 확정 검수 → ② 학부를 골라 양식 다운로드(owner) → ③ 그 학부 확정자 전원에게 조 코드(번호)·조명 입력 후 CSV UTF-8 저장 → ④ 업로드·미리보기 → ⑤ 학부 반영 → 4개 학부 반복 → ⑥ 최종 검수 → ⑦ owner 전체 발표.\n학부마다 같은 조 번호(1, 2, 3…)를 써도 됩니다. 한 학부를 다시 반영해도 다른 학부 배정은 지워지지 않습니다. 명단의 상태·학부·신청 ID가 바뀌면 그 학부 반영과 전체 발표가 자동으로 닫힙니다.' }),
      el('div', { class: 'stats' },
        el('div', { class: 'stat' }, el('b', { text: String(s.confirmed_total) }), el('span', { text: '전체 참가 확정' })),
        el('div', { class: 'stat' }, el('b', { text: String(s.unassigned_confirmed) }), el('span', { text: '미배정 확정자' })),
        el('div', { class: 'stat' }, el('b', { text: String(s.confirmed_without_division) }), el('span', { text: '학부 미지정 확정자' })),
        el('div', { class: 'stat' }, el('b', { text: st.group_lookup_enabled ? '공개 중' : '비공개' }), el('span', { text: '조 편성 조회' }))),
      s.confirmed_without_division ? el('p', { class: 'warn', text: `학부가 지정되지 않은 참가 확정자 ${s.confirmed_without_division}명이 있습니다. 신청 명단에서 학부를 지정해야 조 편성·발표를 할 수 있습니다.` }) : null,
      el('h3', { text: '학부별 현황' }), overview, sub),
    divisionCard, finalCard);
}

/* ───────── owner: 공개 설정 / 운영진 / 작업 이력 ───────── */
async function settings() {
  const s = await api('settings.get');
  const reg = el('input', { type: 'checkbox', checked: s.registration_lookup_enabled });
  const qna = el('input', { type: 'checkbox', checked: s.qna_submission_enabled });
  const save = btn('저장', () => pending(save, async () => {
    if (reg.checked && !s.registration_lookup_enabled &&
      !confirm('이름 + 전화번호 뒷자리 4개는 강한 본인 확인이 아닙니다. 아는 사람이 다른 사람의 신청 상태를 확인할 수 있는 위험을 운영진이 승인했고, 개인정보 안내가 게시되어 있나요?')) return;
    try { await api('settings.update', { registration_lookup_enabled: reg.checked, qna_submission_enabled: qna.checked }); toast('저장했습니다.'); show('settings'); }
    catch (e) { showError(e, () => show('settings')); }
  }));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '공개 설정' }),
    el('label', { class: 'inline' }, reg, '신청 정보 조회 열기'),
    el('label', { class: 'inline' }, qna, '익명 질문 접수 열기'),
    el('p', { class: 'note', text: `조 편성 조회: ${s.group_lookup_enabled ? '공개 중' : '비공개'} (조 편성 메뉴의 전체 발표/발표 취소로만 바꿀 수 있습니다)\n질문 접수를 닫아도 이미 받은 접수번호로 답변 확인은 계속 가능합니다.\n장애나 개인정보 사고가 의심되면 여기서 조회·질문 접수를 즉시 닫으세요.` }),
    save));
}

async function admins() {
  const { items, orphans = [] } = await api('admins.list');
  const reload = () => show('admins');
  const roleSelect = (value = 'editor', isNew = false) => {
    const s = el('select', null, el('option', { value: 'editor', text: isNew ? 'editor (기본)' : 'editor' }), el('option', { value: 'owner', text: 'owner' }));
    s.value = value; return s;
  };
  const when = v => v ? new Date(v).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' }) : '-';
  const STATUS = {
    invited: ['warn', '초대 메일 발송됨 · 수락 전'], mfa_pending: ['warn', '비밀번호 설정 · OTP 미등록'],
    ready: ['on', '사용 가능'], disabled: ['off', '비활성'], missing: ['off', '계정 없음'],
  };
  /* owner 지정은 체크박스로 한 번 더 확인 */
  const ownerGuard = (select, alreadyOwner = false) => {
    const box = el('input', { type: 'checkbox' });
    const wrap = el('label', { class: 'note' }, box, ' owner는 운영진 초대·권한 변경·명단 내보내기·조 발표까지 할 수 있습니다. 이 사람을 owner로 지정합니다.');
    const needed = () => select.value === 'owner' && !alreadyOwner; // 이미 owner인 계정 유지에는 확인 불필요
    const sync = () => { wrap.hidden = !needed(); if (wrap.hidden) box.checked = false; };
    select.addEventListener('change', sync); sync();
    return { wrap, ok: () => !needed() || box.checked };
  };
  const failMsg = e => e.status === 429 ? e.message : e.message || '요청을 처리하지 못했습니다.';

  // ── 새 운영진 초대 ──
  const iEmail = el('input', { type: 'email', maxlength: '254', autocomplete: 'off' });
  const iName = el('input', { maxlength: '80', autocomplete: 'off' });
  const iRole = roleSelect('editor', true);
  const iGuard = ownerGuard(iRole);
  const iMsg = el('p', { class: 'err', role: 'alert' });
  const invite = btn('초대 메일 보내기', () => pending(invite, async () => {
    iMsg.textContent = '';
    if (!iGuard.ok()) { iMsg.textContent = 'owner 지정 확인란에 체크해 주세요.'; return; }
    try {
      await api('admins.invite', { email: iEmail.value.trim(), display_name: iName.value.trim(), role: iRole.value, confirm_owner: iRole.value === 'owner' });
      toast('초대 메일을 보냈습니다. 받는 사람이 메일의 링크로 비밀번호를 정하고 OTP를 등록하면 사용할 수 있습니다.');
      reload();
    } catch (e) { iMsg.textContent = '초대 실패: ' + failMsg(e); } // 실패 사유가 사라지지 않도록 화면을 다시 그리지 않는다
  }));

  // ── 운영진 목록 ──
  const rows = items.map(a => {
    const r = roleSelect(a.role);
    const g = ownerGuard(r, a.role === 'owner');
    const [cls, label] = STATUS[a.status] || ['off', a.status];
    const act = [];
    if (a.can_resend && a.active) act.push(btn('초대 재발송', ev => pending(ev.target, () => api('admins.inviteResend', { user_id: a.user_id })
      .then(() => { toast('초대 메일을 다시 보냈습니다.'); reload(); }, e => toast('재발송 실패: ' + failMsg(e), true))), 'btn sub'));
    if (a.can_cancel) act.push(btn('초대 취소', ev => {
      if (confirm(`${a.display_name}님의 초대를 취소할까요? 초대 링크가 무효가 되고 계정이 삭제됩니다.`)) pending(ev.target, () => api('admins.inviteCancel', { user_id: a.user_id })
        .then(() => { toast('초대를 취소했습니다.'); reload(); }, e => showError(e, reload)));
    }, 'btn danger'));
    act.push(btn('권한 저장', ev => {
      if (!g.ok()) { toast('owner 지정 확인란에 체크해 주세요.', true); return; }
      pending(ev.target, () => api('admins.save', { user_id: a.user_id, display_name: a.display_name, role: r.value, active: a.active, confirm_owner: r.value === 'owner' && a.role !== 'owner' })
        .then(() => { toast('저장했습니다.'); reload(); }, e => showError(e, reload)));
    }, 'btn sub'));
    if (!a.can_cancel) act.push(a.active
      ? btn('비활성화', ev => { if (confirm(`${a.display_name} 계정을 비활성화할까요? 즉시 관리자 페이지를 사용할 수 없게 됩니다.`)) pending(ev.target, () => api('admins.disable', { user_id: a.user_id }).then(reload, e => showError(e, reload))); }, 'btn danger')
      : btn('다시 활성화', ev => pending(ev.target, () => api('admins.save', { user_id: a.user_id, display_name: a.display_name, role: a.role, active: true, confirm_owner: false }).then(reload, e => showError(e, reload))), 'btn sub'));
    return el('tr', null, el('td', { text: a.display_name }), el('td', { text: a.email || '-' }),
      el('td', null, r, g.wrap), el('td', null, el('span', { class: 'tag ' + cls, text: label })),
      el('td', { text: a.status === 'invited' ? '초대 ' + when(a.invited_at) : '최근 로그인 ' + when(a.last_sign_in_at) }),
      el('td', null, el('div', { class: 'btns' }, act)));
  });

  // ── 권한 등록 실패 초대(복구) ──
  const orphanRows = orphans.map(o => {
    const n = el('input', { maxlength: '80', placeholder: '운영진 이름' });
    const r = roleSelect('editor', true);
    const g = ownerGuard(r);
    return el('tr', null, el('td', { text: o.email || '-' }), el('td', { text: '초대 ' + when(o.invited_at) }),
      el('td', null, n, r, g.wrap),
      el('td', null, el('div', { class: 'btns' },
        btn('권한 등록 재시도', ev => {
          if (!g.ok()) { toast('owner 지정 확인란에 체크해 주세요.', true); return; }
          pending(ev.target, () => api('admins.inviteRepair', { user_id: o.user_id, display_name: n.value.trim(), role: r.value, confirm_owner: r.value === 'owner' })
            .then(() => { toast('권한을 등록했습니다.'); reload(); }, e => showError(e, reload)));
        }, 'btn sub'),
        btn('초대 취소', ev => { if (confirm('이 초대를 취소할까요?')) pending(ev.target, () => api('admins.inviteCancel', { user_id: o.user_id }).then(reload, e => showError(e, reload))); }, 'btn danger'))));
  });

  // ── 이미 가입된 계정에 권한 지정(예외적인 경우) ──
  const xEmail = el('input', { type: 'email', maxlength: '254', autocomplete: 'off' }), xName = el('input', { maxlength: '80' });
  const xRole = roleSelect('editor', true);
  const xGuard = ownerGuard(xRole);
  const assign = btn('권한 지정', () => {
    if (!xGuard.ok()) { toast('owner 지정 확인란에 체크해 주세요.', true); return; }
    pending(assign, () => api('admins.save', { email: xEmail.value.trim(), display_name: xName.value.trim(), role: xRole.value, confirm_owner: xRole.value === 'owner' })
      .then(() => { toast('지정했습니다. 해당 계정이 OTP를 등록하면 사용할 수 있습니다.'); reload(); }, e => showError(e, reload)));
  });

  view.replaceChildren(
    el('section', { class: 'card', 'aria-label': '운영진 초대' },
      el('h2', { text: '운영진 초대' }),
      el('p', { class: 'note', text: '이메일로 초대 메일을 보냅니다. 받는 사람은 메일의 링크로 비밀번호를 정하고, 처음 로그인할 때 OTP 앱을 등록한 뒤 사용할 수 있습니다.\n현재 메일 발송(SMTP)을 따로 설정하지 않아 초대·비밀번호 재설정 메일이 늦거나 오지 않을 수 있습니다. 이때는 관리자 매뉴얼의 "메일이 오지 않을 때"를 따라 주세요.\n이미 운영진이거나 이미 가입된 계정은 덮어쓰지 않습니다. 공개 회원가입은 계속 꺼져 있습니다.' }),
      el('div', { class: 'row' }, field('이메일', iEmail), field('운영진 이름', iName), field('역할', iRole), el('div', { class: 'shrink' }, invite)),
      iGuard.wrap, iMsg),
    el('section', { class: 'card', 'aria-label': '운영진 계정' },
      el('h2', { text: '운영진 계정' }),
      el('p', { class: 'note', text: '수락 전 초대는 재발송·취소할 수 있고, 수락한 계정은 비활성화합니다. OTP까지 마친 활성 owner가 최소 1명 남아야 합니다.' }),
      table(['이름', '이메일', '역할', '상태', '기록', ''], rows),
      orphans.length ? [el('h3', { text: '권한 등록이 끝나지 않은 초대' }),
        el('p', { class: 'warn', text: '초대 메일은 발송됐지만 권한 등록에 실패한 계정입니다. 권한을 다시 등록하거나 초대를 취소해 주세요.' }),
        table(['이메일', '기록', '이름·역할', ''], orphanRows)] : null),
    el('section', { class: 'card', 'aria-label': '기존 계정에 권한 지정' },
      el('details', null, el('summary', { text: '이미 가입된 계정에 권한 지정' }),
        el('p', { class: 'note', text: '초대 없이 이미 Supabase Auth 계정이 있는 경우에만 사용합니다. 기존 운영진은 위 목록에서 수정합니다.' }),
        el('div', { class: 'row' }, field('계정 이메일', xEmail), field('운영진 이름', xName), field('역할', xRole), el('div', { class: 'shrink' }, assign)),
        xGuard.wrap)));
}

async function audit(pre, pageNo = 0) {
  const r = await api('audit.list', { page: pageNo, page_size: 100 });
  const pages = Math.max(1, Math.ceil((r.total || 0) / 100));
  view.replaceChildren(el('section', { class: 'card' },
    el('h2', { text: '작업 이력' }),
    el('p', { class: 'note', text: '작업 종류·담당자·대상 ID·건수만 기록합니다(개인정보·문의 내용은 기록하지 않음).' }),
    table(['시각', '담당자', '작업', '대상', '건수'], r.items.map(a => el('tr', null,
      el('td', { text: fmt(a.created_at) }), el('td', { text: a.saeteo_admins ? a.saeteo_admins.display_name : '(삭제된 계정)' }),
      el('td', { class: 'mono', text: a.action }), el('td', { class: 'mono', text: a.entity_type + (a.entity_id ? ' ' + a.entity_id.slice(0, 8) : '') }),
      el('td', { text: String(a.affected_count) })))),
    el('div', { class: 'pager' },
      pageNo > 0 ? btn('이전', () => audit(null, pageNo - 1), 'btn sub') : null,
      el('span', { text: `${pageNo + 1} / ${pages}` }),
      pageNo + 1 < pages ? btn('다음', () => audit(null, pageNo + 1), 'btn sub') : null)));
}

/* ───────── 시작 ───────── */
(function start() {
  const badge = document.querySelector('.env-badge');
  if (C.env && C.env !== 'production') { badge.textContent = `${C.env} 환경 — 실제 참가자 정보를 넣지 마세요(가상 데이터만).`; badge.hidden = false; }
  if (!C.supabaseUrl || !C.publishableKey) {
    main.replaceChildren(el('section', { class: 'card narrow' }, el('h1', { text: '준비 중' }),
      el('p', { class: 'note', text: '이 환경의 Supabase 연결 정보가 아직 설정되지 않았습니다(docs/config.js).' })));
    return;
  }
  // 초대/비밀번호 재설정 링크: #access_token=...&type=invite|recovery (토큰은 즉시 주소에서 제거)
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.has('access_token') || h.has('error_description')) {
    history.replaceState(null, '', location.pathname + location.search);
    const type = h.get('type');
    if (h.get('access_token') && (type === 'invite' || type === 'recovery')) return renderSetPassword(h.get('access_token'), type);
    return renderLogin(h.get('error_description') ? '링크가 만료되었거나 올바르지 않습니다. 다시 요청해 주세요.' : null);
  }
  renderLogin();
})();
