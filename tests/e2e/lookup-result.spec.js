// 신청 정보·조 편성 조회 결과 카드(레이아웃 회귀). 서버 응답은 가상 값으로 흉내 내며 실제 API·개인정보를 쓰지 않는다.
// 확인 항목: 결과가 종이 안 결과 카드에 표시, 길이만큼 카드가 늘어남, 긴 문구 줄바꿈, 가로 넘침 없음,
// 상태별 안내(성공/확인 불가(미확인·동명이인 공통)/조 미배정/준비 중/요청 제한/자동 입력 방지/서버 오류), 재조회·입력 수정 시 이전 결과 제거.
import { test, expect } from '@playwright/test';
import { noHorizontalOverflow } from './helpers.js';

const API = 'http://127.0.0.1:54321';
const LONG = '가상보건환경융합과학부바이오의공학전공및보건정책관리학부연계전공아주긴이름의가상조';
const GENERIC = '조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.';

async function mockApi(page, { stubCaptcha = true } = {}) {
  // 카카오톡 UA면 첫 방문 때 외부 브라우저(kakaotalk://)로 넘기려 한다. 넘어가지 못하고 인앱에 남은 경우를 확인한다.
  await page.addInitScript(() => { try { sessionStorage.setItem('saeteo-external', '1'); } catch (e) {} });
  if (stubCaptcha) {
    // 자동화 브라우저는 실제 Turnstile 토큰을 받을 수 없으므로 화면 테스트에서만 가짜 위젯을 쓴다(서버 검증과 무관).
    await page.route('**/turnstile/v0/api.js*', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.addInitScript(() => {
      const t = { render(el, o) { this.o = o; return 1; }, reset() {}, execute() { setTimeout(() => this.o.callback('test-token'), 5); } };
      Object.defineProperty(window, 'turnstile', { get: () => t, set() {} });
    });
  }
  await page.route(`${API}/rest/v1/**`, r => r.fulfill({ json: [] }));
  await page.route(`${API}/rest/v1/saeteo_settings*`, r => r.fulfill({ json: [{ registration_lookup_enabled: true, group_lookup_enabled: true, qna_submission_enabled: true }] }));
  const state = { next: null, bodies: [] };
  await page.route(`${API}/functions/v1/participant-lookup`, r => { state.bodies.push(r.request().postDataJSON()); return r.fulfill(state.next); });
  return state;
}

/** 종이(.paper) 밖으로 나간 요소, 둥근 모서리 클립과 실제 높이 차이, 가로 스크롤 여부 */
const layout = (page, mode) => page.evaluate(sel => {
  const paper = document.querySelector(sel + ' .paper'), pr = paper.getBoundingClientRect();
  const out = [];
  paper.querySelectorAll('*').forEach(e => {
    const r = e.getBoundingClientRect();
    if (r.width && (r.right > pr.right + .5 || r.left < pr.left - .5 || r.bottom > pr.bottom + .5)) out.push(e.tagName + '.' + e.className);
  });
  const res = paper.querySelector('.result'), rr = res.getBoundingClientRect();
  const inside = [...res.children].every(c => { const b = c.getBoundingClientRect(); return b.right <= rr.right + .5 && b.bottom <= rr.bottom + .5 && c.scrollWidth <= c.clientWidth + 1; });
  const nums = (paper.style.clipPath.match(/[\d.]+/g) || []).map(Number);
  const clipBottom = Math.max(...nums.filter((_, i) => i % 2 === 1));
  return { out, inside, clipOk: !paper.style.clipPath || Math.abs(clipBottom - paper.offsetHeight) < 1, formAbove: res.previousElementSibling.tagName === 'FORM' };
}, '.p-' + mode);

async function ask(page, mode, state, resp, name = '가상', phone = '0007') {
  state.next = resp;
  const p = page.locator('.p-' + mode);
  await p.getByLabel('이름').fill(name);
  await p.getByLabel('전화번호 뒷자리 4개').fill(phone);
  await p.locator('form button.btn').click();
  await expect(p.locator('form button.btn')).toHaveText(mode === 'group' ? '조 편성 조회' : '신청 정보 조회');
  return p.locator('.result:not(.roster)');
}

for (const mode of ['lookup', 'group']) {
  test(`${mode}: 상태별 결과 카드가 종이 안에서 늘어나고 넘치지 않음`, async ({ page }, info) => {
    const state = await mockApi(page);
    await page.goto('/#' + mode);
    const p = page.locator('.p-' + mode);
    await expect(p.locator('form button.btn')).toBeEnabled();
    const res = p.locator('.result:not(.roster)');
    await expect(res).toBeHidden();

    const ok = mode === 'group' ? [['조', LONG]] : [['신청 상태', '참가 확정']];
    const cases = [
      ['성공', { json: { ok: true, items: ok } }, mode === 'group' ? '조 편성 결과' : '신청 정보 확인 결과', ''],
      ['확인 불가', { json: { ok: false, error: GENERIC } }, '신청 정보를 확인할 수 없습니다', 'warn'],
      ['준비 중', { json: { ok: false, error: '현재 조회 준비 중입니다.' } }, '지금은 조회할 수 없습니다', 'warn'],
      ['요청 제한', { status: 429, json: { ok: false, message: '요청이 많습니다.' } }, '요청이 많습니다', 'err'],
      ['자동 입력 방지', { status: 403, json: { ok: false, message: '확인 실패' } }, '자동 입력 방지 확인을 하지 못했습니다', 'err'],
      ['서버 오류', { status: 503, json: { ok: false, message: '잠시 후 다시 시도해 주세요.' } }, '조회하지 못했습니다', 'err'],
      ['응답 깨짐', { status: 502, body: '<html>bad gateway</html>', contentType: 'text/html' }, '조회하지 못했습니다', 'err'],
      ['연결 끊김', { status: 0 }, '조회하지 못했습니다', 'err'],
    ];
    if (mode === 'group') cases.splice(1, 0, ['조 미배정', { json: { ok: true, items: [] } }, '아직 배정된 조가 없습니다', 'warn']);
    else cases.splice(1, 0, ['취소된 신청', { json: { ok: true, items: [['신청 상태', '취소']] } }, '신청 정보 확인 결과', 'warn']);

    let lastHeight = 0;
    for (const [label, resp, title, kind] of cases) {
      if (resp.status === 0) await page.route(`${API}/functions/v1/participant-lookup`, r => r.abort('failed'), { times: 1 });
      const r = await ask(page, mode, state, resp.status === 0 ? { json: {} } : resp);
      await expect(r, label).toBeVisible();
      await expect(r.locator('h3'), label).toHaveText(title);
      // 이전 결과 문구가 남지 않음: 카드에는 제목 1개만, 결과 행은 성공일 때만
      await expect(r.locator('h3'), label).toHaveCount(1);
      expect(await r.getAttribute('class'), label).toBe('res result' + (kind ? ' ' + kind : ''));
      if (label === '성공' || label === '취소된 신청') await expect(r.locator('dd')).toHaveText(ok[0][0] === '조' ? LONG : (label === '성공' ? '참가 확정' : '취소'));
      else await expect(r.locator('dl'), label).toHaveCount(0);
      await expect(p.locator('form .msg'), label).toBeHidden(); // 결과는 폼 안내줄이 아니라 카드에만
      const L = await layout(page, mode);
      expect(L.out, `${label}: 종이 밖으로 나간 요소`).toEqual([]);
      expect(L.inside, `${label}: 카드 안 줄바꿈`).toBe(true);
      expect(L.formAbove, `${label}: 폼 바로 아래 카드`).toBe(true);
      await expect.poll(async () => (await layout(page, mode)).clipOk, `${label}: 둥근 모서리 클립이 늘어난 높이를 따라감`).toBe(true);
      expect(await noHorizontalOverflow(page), `${label}: 가로 스크롤`).toBe(true);
      const hgt = await r.evaluate(e => e.offsetHeight);
      expect(hgt).toBeGreaterThan(60);
      lastHeight = hgt;
      if (label === '성공' || label === '확인 불가') await r.screenshot({ path: `test-results/lookup-result-${mode}-${label === '성공' ? 'ok' : 'none'}-${info.project.name}.png` });
    }
    expect(lastHeight).toBeGreaterThan(0);

    // 입력을 고치면 이전 결과가 바로 사라짐
    await ask(page, mode, state, { json: { ok: true, items: ok } });
    await expect(res).toBeVisible();
    await p.getByLabel('전화번호 뒷자리 4개').fill('1234');
    await expect(res).toBeHidden();
    await expect(res).toBeEmpty();
    // 형식 오류는 서버에 보내지 않고 폼 안내줄에 표시, 결과 카드는 비움
    const before = state.bodies.length;
    await p.getByLabel('전화번호 뒷자리 4개').fill('12');
    await p.locator('form button.btn').click();
    await expect(p.locator('form .msg')).toHaveText('전화번호 뒷자리 4개를 숫자로 입력해 주세요.');
    await expect(res).toBeHidden();
    expect(state.bodies.length).toBe(before);
    // 다른 화면으로 나가면 결과·뒷자리 삭제
    await ask(page, mode, state, { json: { ok: true, items: ok } });
    await page.locator('.p-' + mode + ' .home').click();
    await page.goto('/#' + mode);
    await expect(res).toBeHidden();
    await expect(p.getByLabel('전화번호 뒷자리 4개')).toHaveValue('');
    // 서버에는 이름·뒷자리·모드·토큰만 전달(개인 조회코드 없음)
    expect(Object.keys(state.bodies[0]).sort()).toEqual(['captcha_token', 'mode', 'name', 'phone']);
  });
}

// 사람 확인 문제가 뜨는 경우(Cloudflare 공식 테스트 키: 항상 확인 상자 표시). 320px에서 기본 위젯(300px)이 입력 칸(240px)보다 넓어
// 종이 모서리에서 잘리던 문제 → 좁은 화면에서는 compact 위젯을 쓴다. Cloudflare 스크립트를 실제로 불러온다(서버 호출 없음).
test('좁은 화면: 사람 확인 위젯이 종이 안에 들어감', async ({ page }, info) => {
  test.skip(!['w320', 'w390', 'webkit-iphone', 'kakao-ios', 'kakao-android'].includes(info.project.name), '모바일 폭만 확인');
  await page.route('**/config.js', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace('1x00000000000000000000AA', '3x00000000000000000000FF') });
  });
  await mockApi(page, { stubCaptcha: false });
  await page.goto('/#lookup');
  const p = page.locator('.p-lookup');
  await expect(p.locator('form button.btn')).toBeEnabled();
  await p.getByLabel('이름').fill('가상');
  await p.getByLabel('전화번호 뒷자리 4개').fill('0007');
  await p.locator('form button.btn').click();
  // 위젯 iframe은 Cloudflare의 닫힌 shadow root 안에 있으므로 바깥 상자(.cf의 자식) 크기로 확인한다
  const box = p.locator('.cf > *').first();
  await expect.poll(async () => (await box.boundingBox())?.height ?? 0, { timeout: 20000 }).toBeGreaterThan(50);
  await page.waitForTimeout(1500);
  await p.locator('.paper').screenshot({ path: `test-results/lookup-captcha-${info.project.name}.png` });
  const fits = await page.evaluate(() => {
    const paper = document.querySelector('.p-lookup .paper'), pr = paper.getBoundingClientRect();
    const inner = pr.right - parseFloat(getComputedStyle(paper).paddingRight);
    const f = paper.querySelector('.cf > *').getBoundingClientRect();
    return { right: Math.round(f.right - inner), width: Math.round(f.width), height: Math.round(f.height), compactNeeded: paper.querySelector('form').clientWidth < 300 };
  });
  expect(fits.right, `widget ${fits.width}px`).toBeLessThanOrEqual(0);
  // 폼이 300px보다 좁으면 compact(150×140)여야 한다. 기본 위젯(300×65)은 바깥 상자만 폼 폭으로 줄고 안쪽 내용이 잘린다.
  if (fits.compactNeeded) expect(fits.height, 'compact widget (tall)').toBeGreaterThan(110);
  else expect(fits.height, 'normal widget').toBeLessThan(110);
  expect(await noHorizontalOverflow(page)).toBe(true);
});

test('같은 조 조원 보기(가상 응답): 긴 이름·비공개 조원·나 표시가 종이 안에서 넘치지 않음, 세션은 저장하지 않음', async ({ page }) => {
  const state = await mockApi(page);
  await page.route(`${API}/rest/v1/saeteo_settings*`, r => r.fulfill({ json: [{ registration_lookup_enabled: true, group_lookup_enabled: true, group_roster_enabled: true, qna_submission_enabled: true }] }));
  const calls = [];
  const roster = { ok: true, division: '보건환경융합과학부', group_name: LONG, group_code: '12', member_count: 4, me_public: true,
    members: [{ name: '가상긴이름참가자가상긴이름참가자가상긴이름', me: true }, { name: '가상조원', me: false }, { name: null, me: false }, { name: null, me: false }] };
  await page.route(`${API}/functions/v1/participant-roster`, r => {
    const b = r.request().postDataJSON(); calls.push(b);
    if (b.action === 'start') return r.fulfill({ json: { ok: true, message: 'sent' } });
    if (b.action === 'verify') return r.fulfill({ json: { ...roster, session: 'eyJ.fake.session', expires_in: 3600 } });
    if (b.action === 'consent') return r.fulfill({ json: { ...roster, me_public: b.name_public, members: roster.members.map(m => m.me ? m : { ...m, name: b.name_public ? m.name : null }) } });
    return r.fulfill({ json: { ok: true } });
  });
  await page.goto('/#group');
  const p = page.locator('.p-group');
  await expect(p.locator('form button.btn')).toBeEnabled();
  await ask(page, 'group', state, { json: { ok: true, items: [['학부', '보건환경융합과학부'], ['조', LONG], ['조 번호', '12'], ['조원 수', '4명']] } });
  await p.getByRole('button', { name: '같은 조 조원 보기' }).click();
  await p.getByLabel('신청할 때 적은 이메일').fill('virtual@example.invalid');
  await p.getByRole('button', { name: '인증번호 받기' }).click();
  await p.getByLabel('인증번호 6자리').fill('123456');
  await p.getByRole('button', { name: '확인' }).click();
  const box = p.locator('.res.roster');
  await expect(box.locator('ul.members li')).toHaveText(['가상긴이름참가자가상긴이름참가자가상긴이름 나', '가상조원', '비공개 조원', '비공개 조원']);
  expect(calls.find(c => c.action === 'start')).toMatchObject({ name: '가상', phone: '0007', email: 'virtual@example.invalid', captcha_token: 'test-token' });
  // 넘침 없음
  const over = await page.evaluate(() => {
    const paper = document.querySelector('.p-group .paper'), pr = paper.getBoundingClientRect(), out = [];
    paper.querySelectorAll('*').forEach(e => { const r = e.getBoundingClientRect(); if (r.width && (r.right > pr.right + .5 || r.left < pr.left - .5)) out.push(e.tagName + '.' + e.className); });
    return out;
  });
  expect(over).toEqual([]);
  await noHorizontalOverflow(page);
  // 상호 공개 토글: 끄면 다른 조원 이름 숨김
  await box.getByLabel('조원에게 내 이름 공개').uncheck();
  await expect(box.locator('ul.members li').nth(1)).toHaveText('비공개 조원');
  expect(calls.at(-1)).toMatchObject({ action: 'consent', session: 'eyJ.fake.session', name_public: false });
  // 세션 토큰은 저장소·주소에 남지 않고, 입력을 고치면 명단이 사라지며 세션 종료 요청
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href)).not.toContain('eyJ');
  await p.getByLabel('전화번호 뒷자리 4개').fill('0008');
  await expect(box).toBeHidden();
  await expect.poll(() => calls.at(-1).action).toBe('logout');
});
