// 운영 흐름 E2E(로컬·가상 데이터): 관리자 로그인+TOTP 등록 → 공개 설정 → 공지 발행 → 명단 CSV → 조 편성 CSV
// → 전체 발표 → 참가자 조회(Turnstile 테스트 위젯) → 익명 질문/답변. CSV는 메모리 버퍼로만 만들고 디스크에 저장하지 않는다.
import { test, expect } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { localEnv, rest, localEmailHash } from './helpers.js';
import { xlsx } from './xlsx-fixture.js';
import http from 'node:http';

const env = localEnv();
const RUN = Date.now().toString(36);
const EMAIL = `e2e-owner-${RUN}@example.invalid`;
const PASSWORD = `Local-E2E-${RUN}-Aa1`;
const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('\ufeff' + text, 'utf8') });

test.describe.configure({ mode: 'serial' });
let admin, site, ticket, ownerTotp;

test.beforeAll(async ({ browser }) => {
  const count = await rest(env, 'saeteo_participants?select=id');
  if (count.length) throw new Error('run on an empty local DB (supabase db reset --local)');
  const r = await fetch(`${env.API_URL}/auth/v1/admin/users`, {
    method: 'POST', headers: { apikey: env.SECRET_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, email_confirm: true }),
  });
  const u = await r.json();
  if (!r.ok) throw new Error('create user failed ' + r.status);
  await rest(env, 'saeteo_admins', { method: 'POST', body: { user_id: u.id, display_name: 'E2E 가상 owner', role: 'owner', active: true } });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1140, height: 900 } });
  admin = await ctx.newPage();
  admin.on('dialog', d => d.accept());
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  site = await ctx2.newPage();
});

const toast = () => admin.locator('.toast');

test('관리자 로그인 + OTP 등록(aal2)', async () => {
  await admin.goto('/admin.html');
  await expect(admin.locator('.env-badge')).toContainText('local 환경');
  await admin.getByLabel('이메일').fill(EMAIL);
  await admin.getByLabel('비밀번호').fill(PASSWORD);
  await admin.getByRole('button', { name: '로그인' }).click();
  await expect(admin.getByRole('heading', { name: 'OTP 2단계 인증 등록' })).toBeVisible();
  await expect(admin.locator('img.qr')).toBeVisible();
  // CSS 크기만으로 '보임'이 되지 않도록 실제로 그려진 이미지인지 확인
  await expect.poll(() => admin.locator('img.qr').evaluate(i => i.complete && i.naturalWidth > 0)).toBe(true);
  const secret = await admin.locator('code').textContent();
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret.trim()), digits: 6, period: 30 });
  ownerTotp = totp;
  await admin.getByLabel('6자리 코드').fill(totp.generate());
  await admin.getByRole('button', { name: '확인' }).click();
  await expect(admin.getByRole('heading', { name: '현황' })).toBeVisible();
  await expect(admin.locator('.who-name')).toContainText('owner');
  await admin.screenshot({ path: 'test-results/flow-admin-dashboard.png' });
});

test('공개 설정 열기 + 공지 발행 → 참가자 화면 반영', async () => {
  await admin.getByRole('button', { name: '공개 설정' }).click();
  await admin.getByLabel('신청 정보 조회 열기').check();
  await admin.getByLabel('익명 질문 접수 열기').check();
  await admin.getByRole('button', { name: '저장' }).click();
  await expect(toast()).toContainText('저장했습니다');

  await admin.getByRole('button', { name: '공지', exact: true }).click();
  await admin.getByRole('button', { name: '새 공지' }).click();
  await admin.getByLabel('제목').fill('E2E 가상 공지');
  await admin.getByLabel('본문').fill('가상 공지 본문입니다.');
  await admin.getByLabel('홈 요약(안내 페이지 맨 위에 보이는 한 줄)').fill('E2E 홈 요약 공지');
  await admin.getByLabel('안내 페이지에 노출').check();
  await admin.getByLabel('공개 상태').selectOption('now');
  await admin.getByRole('button', { name: '등록' }).click();
  await expect(toast()).toContainText('저장했습니다');
  await expect(admin.locator('table')).toContainText('E2E 가상 공지');

  await site.goto('/#home');
  await expect(site.locator('#home-notices')).toContainText('E2E 홈 요약 공지');
  await site.goto('about:blank'); await site.goto('/#faq');
  await expect(site.locator('#faq')).toContainText('E2E 가상 공지');
});

test('신청 명단 CSV: 오류 행 차단 → 수정본 일괄 등록', async () => {
  await admin.getByRole('button', { name: '신청 명단' }).click();
  await admin.getByRole('button', { name: 'Excel·CSV 가져오기' }).click();
  // 이전 형식 파일(학부·학과 두 열)도 그대로 읽는다: 값이 있는 쪽을 소속 학부로, 둘이 다르면 오류
  const header = '신청 ID,이름,전화번호,학부,학과,상태\n';
  await admin.getByLabel('Excel 또는 CSV 파일').setInputFiles(csv('bad.csv', header +
    'E2E-001,가상학생,010-0000-0007,바이오의공학부,바이오의공학부,참가 확정\nE2E-002,가상동명,010-1111-1111,보건정책관리학부,,confirmed\nE2E-003,가상동명,010-2222-1111,,바이오시스템의과학부,접수\nE2E-004,가상오류,12,,,\nE2E-005,가상불일치,010-5555-5555,바이오의공학부,보건환경융합과학부,참가 확정\n'));
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('오류 2행');
  await expect(admin.locator('.pv')).toContainText('학부(바이오의공학부)와 학과(보건환경융합과학부) 값이 다릅니다');
  await expect(admin.locator('.pv')).toContainText('소속 학부 없음');
  await expect(admin.locator('.pv thead')).toContainText('소속 학부');
  await expect(admin.locator('.pv thead')).not.toContainText('학과');
  await expect(admin.locator('.pv')).toContainText('같은 이름+뒷자리가 파일 안에 또 있습니다');
  await expect(admin.getByRole('button', { name: '선택한 행 저장' })).toBeDisabled();

  await admin.getByLabel('Excel 또는 CSV 파일').setInputFiles(csv('good.csv', header +
    'E2E-001,가상학생,010-0000-0007,바이오의공학부,바이오의공학부,참가 확정\nE2E-002,가상동명,010-1111-1111,보건정책관리학부,,confirmed\nE2E-003,가상동명,010-2222-1111,,바이오시스템의과학부,접수\n'));
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('오류 없음');
  // 같은 이름+뒷자리 두 행(동명이인)은 기본 제외 → 확인 후 포함
  await expect(admin.locator('.pv .stat').nth(3)).toContainText('2');
  for (const ref of ['E2E-002', 'E2E-003']) await admin.getByLabel(`${ref} 저장 선택`).check();
  await admin.getByRole('button', { name: '선택한 행 저장' }).click();
  await expect(toast()).toContainText('신규 3');
  await expect(admin.locator('tr', { hasText: 'E2E-003' })).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'E2E-001' })).toContainText('0007');
  await expect(admin.locator('tr', { hasText: 'E2E-002' })).toContainText('보건정책관리학부');
  await expect(admin.locator('tr', { hasText: 'E2E-003' })).toContainText('바이오시스템의과학부');
  // 명단 표는 소속 학부만(학과 열 없음), 검색 항목에도 학과 없음
  const head = admin.locator('section.card table thead').filter({ hasText: '신청 ID' }).first();
  await expect(head).toContainText('소속 학부');
  await expect(head).not.toContainText('학과');
  await expect(admin.getByLabel('검색 항목').locator('option')).toHaveText(['이름', '신청 ID', '뒷자리']);
  await expect(admin.getByRole('combobox', { name: '소속 학부', exact: true }).first().locator('option')).toHaveText(['전체 소속 학부', '바이오의공학부', '보건정책관리학부', '바이오시스템의과학부', '보건환경융합과학부', '소속 학부 미지정']);
  // 개별 등록·수정: 소속 학부 하나(학과 입력 없음), 필터로 학부별 조회
  await admin.getByRole('button', { name: '참가자 추가' }).click();
  const ed = admin.locator('section.card').filter({ has: admin.getByRole('heading', { name: '참가자 추가' }) });
  await expect(ed.getByRole('combobox', { name: '소속 학부' })).toBeVisible();
  await expect(ed.getByText('학과', { exact: true })).toHaveCount(0);
  await ed.getByLabel('이름', { exact: true }).fill('가상수정');
  await ed.getByLabel('전화번호 뒷자리 4개').fill('0909');
  await ed.getByRole('button', { name: '추가' }).click();
  await expect(toast()).toContainText('소속 학부를 선택해 주세요');
  await ed.getByRole('combobox', { name: '소속 학부' }).selectOption({ label: '보건환경융합과학부' });
  await ed.getByLabel('신청 ID', { exact: true }).fill('E2E-ED1');
  await ed.getByRole('button', { name: '추가' }).click();
  await expect(toast()).toContainText('저장했습니다');
  await admin.getByRole('combobox', { name: '소속 학부', exact: true }).first().selectOption({ label: '보건환경융합과학부' });
  await admin.getByRole('button', { name: '검색' }).click();
  await expect(admin.locator('tr', { hasText: 'E2E-ED1' })).toContainText('보건환경융합과학부');
  await expect(admin.locator('tr', { hasText: 'E2E-001' })).toHaveCount(0);
  // 수정: 소속 학부 변경
  await admin.locator('tr', { hasText: 'E2E-ED1' }).getByRole('button', { name: '수정' }).click();
  await admin.locator('section.card').filter({ has: admin.getByRole('heading', { name: '참가자 수정' }) }).getByRole('combobox', { name: '소속 학부' }).selectOption({ label: '바이오시스템의과학부' });
  let asked = '';
  admin.once('dialog', d => { asked = d.message(); }); // 수락은 전역 핸들러가 한다
  await admin.locator('section.card').filter({ has: admin.getByRole('heading', { name: '참가자 수정' }) }).getByRole('button', { name: '저장', exact: true }).click();
  await expect.poll(() => asked).toContain('소속 학부를 보건환경융합과학부 → 바이오시스템의과학부');
  await expect(toast()).toContainText('저장했습니다');
  await expect(admin.locator('section.card').filter({ has: admin.getByRole('heading', { name: '참가자 수정' }) })).toHaveCount(0);
  await admin.getByRole('combobox', { name: '소속 학부', exact: true }).first().selectOption({ label: '바이오시스템의과학부' });
  await admin.getByRole('button', { name: '검색' }).click();
  await expect(admin.locator('tr', { hasText: 'E2E-ED1' })).toBeVisible();
  // 정리: 다음 단계 집계에 영향 없게 취소 처리 후 필터 해제
  await admin.locator('tr', { hasText: 'E2E-ED1' }).getByRole('button', { name: '취소 처리' }).click();
  await expect(toast()).toContainText('취소 처리했습니다');
  await admin.getByRole('combobox', { name: '소속 학부', exact: true }).first().selectOption({ label: '전체 소속 학부' });
  await admin.getByRole('button', { name: '검색' }).click();
});

test('신청 명단 Excel: 양식 다운로드 → .xlsx 업로드 → 오류 차단 → 중복·확정자 보호 → 선택 행만 저장, 학부별 집계', async () => {
  await admin.getByRole('button', { name: '신청 명단' }).click();
  const dlp = admin.waitForEvent('download');
  await admin.getByRole('button', { name: 'Excel 양식 다운로드' }).click();
  const dl = await dlp;
  expect(dl.suggestedFilename()).toBe('신청명단_양식.xlsx');
  const buf = Buffer.concat(await (await dl.createReadStream()).toArray());
  expect(buf.subarray(0, 2).toString()).toBe('PK');
  await dl.delete();
  const H = ['신청 ID(비우면 자동)', '소속 학부', '이름', '전화번호 뒷자리', '신청 상태'];
  const file = (name, rows) => ({ name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx(H, rows) });
  const upload = async f => {
    await admin.getByRole('button', { name: 'Excel·CSV 가져오기' }).click();
    await admin.getByLabel('Excel 또는 CSV 파일').setInputFiles(f);
    await admin.getByRole('button', { name: '파일 읽기' }).click();
    await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  };
  const ok = [
    ['', '보건환경융합과학부', '가상엑셀', '0420', '접수'],        // 신규
    ['E2E-001', '바이오의공학부', '가상학생', '0007', '접수'],     // 이미 참가 확정 → 자동 반영 안 함
    ['', '바이오의공학부', '가상학생', '0007', '접수'],            // 같은 이름+뒷자리 이미 있음 → 중복, 기본 제외
  ];
  await upload(file('bad.xlsx', [...ok, ['', '바이오의공학부', '가상숫자', 7, '접수']]));
  await expect(admin.locator('.pv')).toContainText('오류 1행');
  await expect(admin.locator('.pv')).toContainText('Excel 숫자 칸입니다');
  await expect(admin.getByRole('button', { name: '선택한 행 저장' })).toBeDisabled();

  await upload(file('good.xlsx', ok));
  const pv = admin.locator('.pv');
  await expect(pv).toContainText('오류 없음');
  await expect(pv).toContainText('참가 확정자의 상태·소속 학부 변경 1행은 자동으로 반영하지 않습니다');
  await expect(pv.locator('tr', { hasText: 'E2E-001' })).toContainText('상태 참가 확정 → 접수');
  await expect(pv.getByLabel('E2E-001 저장 선택')).not.toBeChecked();
  await expect(pv.locator('tr', { hasText: '이미 명단에 있습니다' })).toHaveCount(1);
  await expect(pv).toContainText('선택 1행 저장 예정');
  await admin.screenshot({ path: 'test-results/flow-xlsx-preview.png', fullPage: true });
  await admin.getByRole('button', { name: '선택한 행 저장' }).click();
  await expect(toast()).toContainText('저장 완료: 신규 1, 수정 0');
  await expect(admin.locator('tr', { hasText: 'E2E-001' })).toContainText('참가 확정');
  await expect(admin.locator('tr', { hasText: '가상엑셀' })).toContainText('보건환경융합과학부');
  // 학부 × 상태 집계, 숫자를 누르면 그 조건으로 목록 필터
  await admin.getByRole('button', { name: '보건환경융합과학부 접수 1명 보기' }).click();
  await expect(admin.locator('tr', { hasText: '가상엑셀' })).toBeVisible();
  await expect(admin.locator('tr', { hasText: 'E2E-001' })).toHaveCount(0);
  await admin.getByRole('button', { name: '전체 전체 5명 보기' }).click(); // 4명 + 개별 등록 후 취소한 1명
  await expect(admin.locator('tr', { hasText: 'E2E-001' })).toBeVisible();

  // 예전 양식(이메일·개인정보 동의 열 포함): 두 열은 읽지 않고 무시, 안내만 표시, 나머지는 정상 저장. 이메일은 서버로 가지 않는다.
  const OLD = [...H, '이메일', '개인정보 활용 동의'];
  const sent = [];
  const watch = r => { if (r.url().includes('/functions/v1/saeteo-admin')) sent.push(r.postData() || ''); };
  admin.on('request', watch);
  await admin.getByRole('button', { name: 'Excel·CSV 가져오기' }).click();
  await admin.getByLabel('Excel 또는 CSV 파일').setInputFiles({ name: 'old.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: xlsx(OLD, [['E2E-OLD1', '바이오시스템의과학부', '가상옛양식', '0421', '접수', 'old-form@example.invalid', '동의']]) });
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await expect(admin.getByText('신청자 이메일·동의 정보는 수집하지 않아 다음 열은 읽지 않고 무시합니다: 이메일, 개인정보 활용 동의')).toBeVisible();
  await expect(admin.getByLabel('이메일 열(조원 확인 인증용)')).toHaveCount(0);
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('오류 없음');
  await expect(admin.locator('.pv')).not.toContainText('old-form@example.invalid');
  await admin.getByRole('button', { name: '선택한 행 저장' }).click();
  // 앞 저장의 같은 토스트 문구와 구분하려고, 목록에 새 행이 나타날 때까지 기다린다
  await expect(admin.locator('tr', { hasText: 'E2E-OLD1' })).toBeVisible();
  admin.off('request', watch);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.join('\n')).not.toContain('old-form@example.invalid');
  expect(sent.join('\n')).not.toContain('name_public');
  await expect.poll(async () => (await rest(env, 'saeteo_participants?select=name_public,email_hash&application_ref=eq.E2E-OLD1'))[0])
    .toEqual({ name_public: false, email_hash: null });
  // 다음 테스트에 영향이 없도록 취소 처리(확정자가 아니므로 조 편성과 무관)
  await admin.locator('tr', { hasText: 'E2E-OLD1' }).getByRole('button', { name: '취소 처리' }).click();
  await expect(toast()).toContainText('취소 처리했습니다');
});

test('Google Forms: owner 폼 연결·질문 매핑 → 응답 가져오기 미리보기 → 저장 → 재가져오기 시 중복 없음 (로컬 가짜 Google 서버)', async () => {
  // 로컬 함수(.env의 SAETEO_GOOGLE_TEST_BASE)가 이 가짜 서버로만 요청한다. 실제 Google로는 나가지 않는다.
  const FORM = `1FAIpQLSdE2EForm${RUN}`;
  const ans = v => ({ textAnswers: { answers: [{ value: v }] } });
  const responses = [
    { responseId: `E2Ea${RUN}`, lastSubmittedTime: '2026-12-24T01:00:00Z', answers: { qn: ans('가상폼'), qp: ans('010-3333-0303'), qd: ans('바이오시스템의과학부') } },
    { responseId: `E2Eb${RUN}`, lastSubmittedTime: '2026-12-24T01:01:00Z', answers: { qn: ans('가상폼오류'), qp: ans('없음'), qd: ans('바이오시스템의과학부') } },
  ];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (u.pathname === '/token') return send(200, { access_token: 'local-fake-token', expires_in: 3600 });
    if (req.headers.authorization !== 'Bearer local-fake-token') return send(401, {});
    if (u.pathname === `/v1/forms/${FORM}`) return send(200, { info: { title: '가상 E2E 신청 폼' }, items: [
      { title: '이름을 적어 주세요', questionItem: { question: { questionId: 'qn', textQuestion: {} } } },
      { title: '휴대전화 번호', questionItem: { question: { questionId: 'qp', textQuestion: {} } } },
      { title: '소속 학부', questionItem: { question: { questionId: 'qd', choiceQuestion: {} } } }] });
    if (u.pathname === `/v1/forms/${FORM}/responses`) return send(200, { responses });
    return send(404, {});
  });
  await new Promise(r => server.listen(54399, '0.0.0.0', r));
  try {
    await admin.getByRole('button', { name: '신청 명단' }).click();
    await admin.getByRole('button', { name: 'Google Forms 응답 가져오기' }).click();
    const panel = admin.getByRole('region', { name: 'Google Forms 응답 가져오기' });
    await expect(panel).toContainText('local-test@example.invalid');
    await expect(panel.getByRole('button', { name: '응답 가져오기(미리보기)' })).toBeDisabled();
    await panel.getByLabel('Google 폼 편집 주소 또는 ID').fill(`https://docs.google.com/forms/d/${FORM}/edit`);
    await panel.getByRole('button', { name: '질문 불러오기' }).click();
    await expect(panel).toContainText('질문 3개');
    await expect(panel.getByLabel('이름 질문')).toHaveValue('qn');
    await expect(panel.getByLabel('전화번호 질문')).toHaveValue('qp');
    await expect(panel.getByLabel('학부 질문')).toHaveValue('qd');
    await expect(panel.getByText(/이메일 질문|개인정보 활용 동의 질문/)).toHaveCount(0); // 신청자 이메일 미수집
    await panel.getByRole('button', { name: '이 폼 연결 저장(owner)' }).click();
    await expect(toast()).toContainText('폼 연결을 저장했습니다');
    await expect(panel).toContainText('연결된 폼: 가상 E2E 신청 폼');
    await panel.getByRole('button', { name: '응답 가져오기(미리보기)' }).click();
    await expect(panel).toContainText('응답 2개를 읽었습니다');
    await expect(panel).toContainText('오류 1행은 저장할 수 없습니다');
    await expect(panel.locator('tr', { hasText: '가상폼오류' })).toContainText('전화번호');
    await expect(panel).toContainText('선택 1행 저장 예정');
    await panel.getByRole('button', { name: '선택한 행 저장' }).click();
    await expect(toast()).toContainText('저장 완료: 신규 1');
    await expect(admin.locator('tr', { hasText: '가상폼' }).first()).toContainText(`GF-E2Ea${RUN}`);
    // 다시 가져오면 같은 응답은 "변경 없음"
    await admin.getByRole('button', { name: 'Google Forms 응답 가져오기' }).click();
    await panel.getByRole('button', { name: '응답 가져오기(미리보기)' }).click();
    await expect(panel.locator('tr', { hasText: `GF-E2Ea${RUN}` })).toContainText('변경 없음');
    await expect(panel.getByRole('button', { name: '선택한 행 저장' })).toBeDisabled();
    await panel.getByRole('button', { name: '닫기' }).last().click();
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('학부별 조 편성: 학부 양식 → 학부별 반영(같은 조 번호) → 다른 학부 거부 → 최종 검수 → 전체 발표', async () => {
  await admin.getByRole('button', { name: '조 편성', exact: true }).click();
  await expect(admin.getByRole('heading', { name: '조 편성 (학부별)' })).toBeVisible();
  const finalCard = admin.getByRole('region', { name: '최종 검수 및 전체 발표' });
  await expect(finalCard.getByRole('button', { name: '조 편성 전체 발표' })).toBeDisabled();
  const upload = async (div, name, body) => {
    await admin.getByRole('navigation', { name: '학부 선택' }).getByRole('button', { name: div }).click();
    const card = admin.getByRole('region', { name: `${div} 조 편성` });
    await expect(card).toBeVisible();
    await card.getByLabel(`${div} 조 편성 CSV 파일`).setInputFiles(csv(name, body));
    await card.getByRole('button', { name: '파일 읽기' }).click();
    await card.getByRole('button', { name: '미리보기(검증)' }).click();
    return card;
  };
  // 바이오의공학부 양식: 그 학부 확정자만, 학부 열 포함
  let card = admin.getByRole('region', { name: '바이오의공학부 조 편성' });
  const dlp = admin.waitForEvent('download');
  await card.getByRole('button', { name: '바이오의공학부 양식 다운로드(owner)' }).click();
  const dl = await dlp;
  const text = (await (await dl.createReadStream()).toArray()).join('');
  const lines = text.replace(/^\ufeff/, '').trim().split(/\r?\n/);
  expect(lines[0]).toBe('application_ref,name,division,group_code,group_name'); // 소속 학부 하나(학과 열 없음)
  expect(lines.length).toBe(2);  // 이 학부 확정자 1명만
  expect(lines[1]).toContain('E2E-001');
  expect(lines[1]).toContain('바이오의공학부');
  await dl.delete();             // 개인정보 파일 즉시 삭제
  // 이전 양식(학과 열 포함)으로 작성한 파일도 그대로 반영 가능(하위 호환). 학과 열은 서버로 보내지 않는다.
  const H = 'application_ref,name,department,division,group_code,group_name\n';

  // 다른 학부 참가자를 섞으면 미리보기 오류, 반영 버튼 비활성
  card = await upload('바이오의공학부', 'bme-bad.csv', H + 'E2E-001,가상학생,가상학과,바이오의공학부,1,1조\nE2E-002,가상동명,가상학과,보건정책관리학부,1,1조\n');
  await expect(card.locator('.pv')).toContainText('다른 학부 참가자(보건정책관리학부)');
  await expect(card.getByRole('button', { name: '바이오의공학부 조 편성 반영' })).toBeDisabled();

  card = await upload('바이오의공학부', 'bme.csv', H + 'E2E-001,가상학생,가상학과,바이오의공학부,1,1조\n');
  await expect(card.locator('.pv')).toContainText('검증 통과: 바이오의공학부 참가 확정자 1명 전원 포함');
  await card.getByLabel('바이오의공학부의 기존 조 편성을 이 CSV로 교체합니다(다른 학부는 그대로, 부분 반영 없음)').check();
  await card.getByRole('button', { name: '바이오의공학부 조 편성 반영' }).click();
  await expect(toast()).toContainText('바이오의공학부 반영 완료');
  await expect(finalCard.getByRole('button', { name: '조 편성 전체 발표' })).toBeDisabled(); // 보건정책관리학부 미반영

  // 보건정책관리학부: 같은 조 번호 1 사용
  card = await upload('보건정책관리학부', 'hpm.csv', H + 'E2E-002,가상동명,가상학과,보건정책관리학부,1,1조\n');
  await expect(card.locator('.pv')).toContainText('검증 통과');
  await card.getByLabel(/보건정책관리학부의 기존 조 편성을/).check();
  await card.getByRole('button', { name: '보건정책관리학부 조 편성 반영' }).click();
  await expect(toast()).toContainText('보건정책관리학부 반영 완료');
  card = admin.getByRole('region', { name: '보건정책관리학부 조 편성' });
  await expect(card.locator('table').first()).toContainText('1조');
  const overview = admin.locator('section.card').first();
  await expect(overview.locator('tr', { hasText: '바이오의공학부' })).toContainText('반영 완료');
  await expect(overview.locator('tr', { hasText: '보건정책관리학부' })).toContainText('반영 완료');
  await expect(finalCard.locator('li.err')).toHaveCount(0);
  await admin.screenshot({ path: 'test-results/flow-groups-1140.png', fullPage: true });
  await finalCard.getByRole('button', { name: '조 편성 전체 발표' }).click();
  await expect(toast()).toContainText('전체 발표했습니다');
  await expect(finalCard).toContainText('조 편성 조회: 공개 중');
});

async function lookup(view, name, phone) {
  await site.goto('about:blank'); await site.goto(`/#${view}`);
  const form = site.locator(`.p-${view} form`);
  await expect(form.locator('input[name=name]')).toBeEnabled({ timeout: 10_000 });
  await form.locator('input[name=name]').fill(name);
  await form.locator('input[name=phone]').fill(phone);
  await form.locator('button.btn').click();
  return form;
}

test('참가자 조회: 신청 상태·조명만, 동명이인 거부 (Turnstile 테스트 위젯)', async () => {
  let form = await lookup('lookup', '가상학생', '0007');
  await expect(site.locator('.p-lookup .res dd')).toHaveText('참가 확정', { timeout: 30_000 });
  await expect(site.locator('.p-lookup .res dt')).toHaveText('신청 상태');
  await site.screenshot({ path: 'test-results/flow-lookup.png', fullPage: true });
  form = await lookup('group', '가상학생', '0007');
  // 기본 조회: 학부·조·조 번호·조원 수만(이름 없음). 조원 명단 공개 전이라 "같은 조 조원 보기" 없음
  await expect(site.locator('.p-group .res.result dd')).toHaveText(['바이오의공학부', '1조', '1', '1명'], { timeout: 30_000 });
  await expect(site.locator('.p-group .res.result dt')).toHaveText(['소속 학부', '조', '조 번호', '조원 수']); // 관리자 화면과 같은 명칭
  await expect(site.locator('.p-group').getByRole('button', { name: '같은 조 조원 보기' })).toHaveCount(0);
  form = await lookup('group', '가상동명', '1111');
  // 동명이인(같은 이름·뒷자리 2명)은 '찾지 못함'과 같은 안내로 거부 — 결과 카드에 표시, 조 이름 없음
  await expect(site.locator('.p-group .result h3')).toHaveText('신청 정보를 확인할 수 없습니다', { timeout: 30_000 });
  await expect(site.locator('.p-group .result dd')).toHaveCount(0);
  await expect(form.locator('.msg')).toBeHidden();
  // 다른 화면으로 나가면 결과가 지워진다
  form = await lookup('lookup', '가상학생', '0007');
  await expect(site.locator('.p-lookup .res dd')).toHaveText('참가 확정', { timeout: 30_000 });
  await site.locator('.p-lookup [data-go=home]').click();
  await expect(site.locator('.p-lookup .res')).toBeHidden();
  await expect(site.locator('#lookup-phone')).toHaveValue('');
});

test('같은 조 조원 보기(서버 기능 회귀, 운영 화면에서는 숨김): 동의·이메일 해시 준비(로컬 DB) → owner 명단 공개 ON → 이메일 6자리 인증 → 명단(나 표시) → 상호 공개 → 닫기', async () => {
  const email = `e2e-roster-${RUN}@example.invalid`;
  // 관리 화면에서는 신청자 이메일을 더 이상 받지 않는다: 편집 창에 동의·이메일 칸이 없어야 한다.
  await admin.getByRole('button', { name: '신청 명단' }).click();
  await admin.locator('tr', { hasText: 'E2E-001' }).getByRole('button', { name: '수정' }).click();
  const editor = admin.locator('section.card', { has: admin.getByRole('heading', { name: '참가자 수정' }) });
  await expect(editor.locator('input[type=email]')).toHaveCount(0);
  await expect(editor).not.toContainText('개인정보 활용 동의');
  await editor.getByRole('button', { name: '닫기' }).click();
  await expect(admin.locator('table').first()).not.toContainText('조원 공개');
  // 서버 기능 회귀용 준비: 로컬 DB에 직접 동의 + 이메일 HMAC(로컬 임시 키) 저장
  const [me] = await rest(env, 'saeteo_participants?select=id&application_ref=eq.E2E-001');
  await rest(env, `saeteo_participants?id=eq.${me.id}`, { method: 'PATCH', body: { name_public: true, email_hash: localEmailHash(email) } });
  // owner: 조원 명단 공개 켜기(발표 중일 때만 가능)
  await admin.getByRole('button', { name: '조 편성', exact: true }).click();
  const finalCard = admin.getByRole('region', { name: '최종 검수 및 전체 발표' });
  await finalCard.getByRole('button', { name: '조원 명단 공개 켜기' }).click();
  await expect(toast()).toContainText('조원 명단 공개를 켰습니다');
  await expect(finalCard).toContainText('조원 명단: 공개 중');

  // 참가자: 기본 조회 → 같은 조 조원 보기 → 이메일 → 인증번호(로컬 Mailpit) → 명단
  await lookup('group', '가상학생', '0007');
  await expect(site.locator('.p-group .res.result dd').first()).toHaveText('바이오의공학부', { timeout: 30_000 });
  await site.locator('.p-group').getByRole('button', { name: '같은 조 조원 보기' }).click();
  await site.getByLabel('신청할 때 적은 이메일').fill(email);
  await site.getByRole('button', { name: '인증번호 받기' }).click();
  await expect(site.getByLabel('인증번호 6자리')).toBeVisible({ timeout: 30_000 });
  let code = '';
  await expect.poll(async () => {
    const r = await (await fetch(`${MAIL()}/api/v1/search?query=${encodeURIComponent('to:' + email)}`)).json();
    const id = r.messages?.[0]?.ID;
    if (!id) return false;
    const m = await (await fetch(`${MAIL()}/api/v1/message/${id}`)).json();
    code = /\b(\d{6})\b/.exec(String(m.Text))?.[1] ?? '';
    return !!code;
  }, { timeout: 30_000 }).toBe(true);
  await site.getByLabel('인증번호 6자리').fill(code === '000000' ? '111111' : '000000');
  await site.getByRole('button', { name: '확인' }).click();
  await expect(site.locator('.roster .msg')).toContainText('인증번호가 맞지 않거나 만료', { timeout: 30_000 });
  await site.getByLabel('인증번호 6자리').fill(code);
  await site.getByRole('button', { name: '확인' }).click();
  const roster = site.locator('.res.roster');
  await expect(roster.getByRole('heading', { name: '같은 조 조원' })).toBeVisible({ timeout: 30_000 });
  await expect(roster.locator('dd')).toHaveText(['바이오의공학부', '1조', '1', '1명']);
  await expect(roster.locator('dt')).toHaveText(['소속 학부', '조', '조 번호', '조원 수']);
  await expect(roster.locator('ul.members li')).toHaveText(['가상학생 나']);
  await expect(roster).not.toContainText('0007');
  await expect(roster).not.toContainText(email);
  await site.screenshot({ path: 'test-results/flow-roster-390.png', fullPage: true });
  // 세션은 저장소·주소에 남지 않는다
  expect(await site.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + location.href)).not.toContain('eyJ');
  // 내 이름 비공개로 바꾸기(상호 공개 안내)
  await roster.getByLabel('조원에게 내 이름 공개').uncheck();
  await expect(roster).toContainText('내 이름을 공개하지 않으면 다른 조원의 이름도 볼 수 없습니다');
  await roster.getByLabel('조원에게 내 이름 공개').check();
  await expect(roster).toContainText('개인정보 활용에 동의한 조원끼리만');
  await roster.getByRole('button', { name: '명단 닫기' }).click();
  await expect(roster).toBeHidden();
});

/* 정식 오픈(SMTP 보류) 설정 재현: config.js memberRoster=false. 서버 스위치가 켜져 있어도 참가자 버튼은 없고,
   관리자는 끄기만 할 수 있으며 끈 뒤에는 켜기 버튼이 사라진다. 조 조회 자체는 그대로 된다. */
const rosterOff = async ctx => ctx.route('**/config.js', async r => {
  const res = await r.fetch(); const body = (await res.text()).replace(/memberRoster: true/g, 'memberRoster: false');
  if (!/memberRoster: false/.test(body)) throw new Error('config.js memberRoster flag missing');
  await r.fulfill({ response: res, body });
});
test('조원 명단 보류(memberRoster=false): 참가자 버튼 숨김·조 조회 유지, 관리자 켜기 버튼 숨김', async ({ browser }) => {
  const sctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await rosterOff(sctx);
  const s2 = await sctx.newPage();
  await s2.goto('/#group');
  const form = s2.locator('.p-group form');
  await expect(form.locator('input[name=name]')).toBeEnabled({ timeout: 10_000 });
  expect(await s2.evaluate(() => window.SAETEO_CONFIG.memberRoster)).toBe(false);
  await form.locator('input[name=name]').fill('가상학생'); await form.locator('input[name=phone]').fill('0007');
  await form.locator('button.btn').click();
  await expect(s2.locator('.p-group .res.result dd').first()).toHaveText('바이오의공학부', { timeout: 30_000 });
  await expect(s2.locator('.p-group .res.result:not(.roster)')).toContainText('조원 명단은 운영진이 별도로 안내합니다.');
  await expect(s2.getByRole('button', { name: '같은 조 조원 보기' })).toHaveCount(0);
  await sctx.close();

  const actx = await browser.newContext({ viewport: { width: 1140, height: 900 } });
  await rosterOff(actx);
  const a2 = await actx.newPage(); a2.on('dialog', d => d.accept());
  await a2.goto('/admin.html');
  await a2.getByLabel('이메일').fill(EMAIL); await a2.getByLabel('비밀번호').fill(PASSWORD);
  await a2.getByRole('button', { name: '로그인' }).click();
  await a2.getByLabel('6자리 코드').fill(ownerTotp.generate());
  await a2.getByRole('button', { name: '확인' }).click();
  await expect(a2.getByRole('heading', { name: '현황' })).toBeVisible();
  await a2.getByRole('button', { name: '조 편성', exact: true }).click();
  const card = a2.getByRole('region', { name: '최종 검수 및 전체 발표' });
  // 이미 켜져 있던 스위치는 끌 수 있어야 한다(안전 방향)
  await card.getByRole('button', { name: '조원 명단 공개 끄기' }).click();
  await expect(a2.locator('.toast')).toContainText('조원 명단 공개를 껐습니다');
  await expect(card).toContainText('조원 명단: 사용 안 함(운영진 별도 안내)');
  await expect(card.getByRole('button', { name: /조원 명단 공개/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: '발표 취소(전체 비공개)' })).toBeVisible(); // 조 편성 발표는 그대로
  await a2.getByRole('button', { name: '로그아웃' }).click();
  await actx.close();
});

test('익명 질문 → 접수번호 1회 표시 → 운영진 답변 → 접수번호로 확인', async () => {
  await site.goto('about:blank'); await site.goto('/#faq');
  await expect(site.locator('#qna-q')).toBeEnabled({ timeout: 10_000 });
  await site.locator('#qna-cat').selectOption('준비물');
  await site.locator('#qna-q').fill('가상 질문: 수건을 챙겨야 하나요?');
  await site.getByRole('button', { name: '질문 보내기' }).click();
  // 실제(로컬) 서버가 접수에 성공한 뒤에만 번호 카드가 뜬다
  await expect(site.locator('.ticket-card h3')).toHaveText('질문이 정상적으로 접수되었습니다.', { timeout: 30_000 });
  ticket = (await site.locator('.ticket-code').textContent()).trim();
  expect(ticket).toMatch(/^[A-Za-z0-9_-]{22}$/);
  // DB에는 번호 원문이 아니라 HMAC 해시만 저장된다(공개 테이블·로그에 번호 없음)
  const rows = await rest(env, 'saeteo_qna_private?select=*');
  expect(JSON.stringify(rows)).not.toContain(ticket);
  // 답변 확인으로 이동 → 번호가 채워짐
  await site.getByRole('button', { name: '답변 확인하러 가기' }).click();
  await expect(site.locator('#qna-ticket')).toHaveValue(ticket);
  await expect(site.locator('#qna-ticket')).toBeFocused();

  await admin.getByRole('button', { name: '문의 답변' }).click();
  await expect(admin.locator('.qcard').first()).toContainText('가상 질문: 수건을 챙겨야 하나요?');
  await admin.getByLabel('답변(질문자만 확인)').first().fill('가상 답변: 숙소에 수건이 있습니다.');
  await admin.getByRole('button', { name: '답변 저장' }).first().click();
  await expect(toast()).toContainText('답변을 저장했습니다');

  await site.goto('about:blank'); await site.goto('/#faq');
  await expect(site.locator('#qna-ticket')).toBeEnabled({ timeout: 10_000 });
  await site.locator('#qna-ticket').fill(ticket);
  await site.getByRole('button', { name: '답변 확인' }).click();
  await expect(site.locator('.qna .res').last()).toContainText('가상 답변: 숙소에 수건이 있습니다.', { timeout: 30_000 });
  await expect(site.locator('.qna .res').last()).toContainText('답변 완료');
  // 원문 질문은 공개 FAQ에 나타나지 않는다
  await expect(site.locator('#faq details')).not.toContainText(['가상 질문: 수건을 챙겨야 하나요?']);
  await site.screenshot({ path: 'test-results/flow-qna.png', fullPage: true });
});

test('XSS: 공지·요약에 넣은 HTML/스크립트는 관리자·참가자 화면 모두 글자로만 표시', async () => {
  const X = `<img src=x onerror="window.__xss=1"><script>window.__xss=1</script><svg onload="window.__xss=1">`;
  await admin.getByRole('button', { name: '공지', exact: true }).click();
  await admin.getByRole('button', { name: '새 공지' }).click();
  await admin.getByLabel('제목').fill('XSS ' + X);
  await admin.getByLabel('본문').fill('본문 ' + X + ' javascript:alert(1)');
  await admin.getByLabel('홈 요약(안내 페이지 맨 위에 보이는 한 줄)').fill('요약 ' + X);
  await admin.getByLabel('안내 페이지에 노출').check();
  await admin.getByLabel('공개 상태').selectOption('now');
  await admin.getByRole('button', { name: '등록' }).click();
  await expect(toast()).toContainText('저장했습니다');
  await expect(admin.locator('table')).toContainText('XSS <img src=x');
  await site.goto('about:blank'); await site.goto('/#home');
  await expect(site.locator('#home-notices')).toContainText('요약 <img src=x');
  await site.goto('about:blank'); await site.goto('/#faq');
  await expect(site.locator('#faq')).toContainText('XSS <img src=x');
  await site.waitForTimeout(500);
  for (const pg of [admin, site]) {
    expect(await pg.evaluate(() => window.__xss)).toBeUndefined();
    expect(await pg.locator('main img[src="x"], main svg[onload], #faq img[src="x"]').count()).toBe(0);
  }
});

test('명단 상태 변경 시 조 발표 자동 종료, 작업 이력에 개인정보 없음', async () => {
  await admin.getByRole('button', { name: '신청 명단' }).click();
  const row = admin.locator('tr', { hasText: 'E2E-002' });
  await row.getByRole('button', { name: '취소 처리' }).click();
  await expect(toast()).toContainText('취소 처리했습니다');
  await admin.getByRole('button', { name: '조 편성', exact: true }).click();
  const finalCard = admin.getByRole('region', { name: '최종 검수 및 전체 발표' });
  await expect(finalCard).toContainText('조 편성 조회: 비공개');
  await expect(finalCard).toContainText('조원 명단: 비공개'); // 발표가 닫히면 조원 명단 공개도 자동 OFF
  // 취소한 사람의 학부(보건정책관리학부)만 바뀌고, 바이오의공학부 반영은 그대로
  const overview = admin.locator('section.card').first();
  await expect(overview.locator('tr', { hasText: '보건정책관리학부' })).toContainText('확정자 없음');
  await expect(overview.locator('tr', { hasText: '바이오의공학부' })).toContainText('반영 완료');
  await admin.getByRole('button', { name: '작업 이력' }).click();
  const audit = admin.locator('table');
  await expect(audit).toContainText('groups.publishAll');
  await expect(audit).toContainText('participants.cancel');
  await expect(audit).not.toContainText('가상학생');
  await admin.getByRole('button', { name: '로그아웃' }).click();
  await expect(admin.getByRole('heading', { name: '운영진 로그인' })).toBeVisible();
});

/* 운영진 초대: owner가 관리 화면에서 초대 → 메일 링크 → 비밀번호 설정 → 로그인 → OTP 등록 → editor 화면.
   메일은 로컬 Mailpit(127.0.0.1:54324)에서만 읽는다. */
const MAIL = () => env.API_URL.replace(':54321', ':54324');
async function inviteLinkFor(to) {
  let id;
  await expect.poll(async () => {
    const r = await (await fetch(`${MAIL()}/api/v1/search?query=${encodeURIComponent('to:' + to)}`)).json();
    id = r.messages?.[0]?.ID; return !!id;
  }).toBe(true);
  const m = await (await fetch(`${MAIL()}/api/v1/message/${id}`)).json();
  return /href="([^"]+\/auth\/v1\/verify[^"]+)"/.exec(m.HTML)[1].replaceAll('&amp;', '&');
}

test('운영진 초대: owner 확인 필수 → editor 초대 → 비밀번호·OTP 설정 → editor로 사용, 초대 취소', async ({ browser }) => {
  const INVITEE = `e2e-invitee-${RUN}@example.invalid`;
  const PW2 = `Local-E2E-${RUN}-Bb2`;
  // 앞 테스트가 로그아웃하므로 owner로 다시 로그인(비밀번호 + OTP)
  await admin.getByLabel('이메일').fill(EMAIL);
  await admin.getByLabel('비밀번호').fill(PASSWORD);
  await admin.getByRole('button', { name: '로그인' }).click();
  await expect(admin.getByRole('heading', { name: 'OTP 2단계 인증' })).toBeVisible();
  await admin.getByLabel('6자리 코드').fill(ownerTotp.generate());
  await admin.getByRole('button', { name: '확인' }).click();
  await expect(admin.getByRole('heading', { name: '현황' })).toBeVisible();
  await admin.getByRole('button', { name: '운영진', exact: true }).click();
  const form = admin.getByRole('region', { name: '운영진 초대' });
  await expect(form.getByRole('heading', { name: '운영진 초대' })).toBeVisible();
  await form.getByLabel('이메일').fill(INVITEE);
  await form.getByLabel('운영진 이름').fill('E2E 가상 초대');
  await expect(form.getByLabel('역할')).toHaveValue('editor');
  // owner 선택 시 별도 확인 없이 보내지 않음
  await form.getByLabel('역할').selectOption('owner');
  await form.getByRole('button', { name: '초대 메일 보내기' }).click();
  await expect(form.locator('.err')).toContainText('owner 지정 확인란');
  await form.getByLabel('역할').selectOption('editor');
  await form.getByRole('button', { name: '초대 메일 보내기' }).click();
  await expect(toast()).toContainText('초대 메일을 보냈습니다');
  await expect(admin.locator('tr', { hasText: INVITEE })).toContainText('초대 메일 발송됨');
  // 같은 이메일 다시 초대 → 덮어쓰지 않고 거부
  await form.getByLabel('이메일').fill(INVITEE);
  await form.getByLabel('운영진 이름').fill('덮어쓰기 시도');
  await form.getByRole('button', { name: '초대 메일 보내기' }).click();
  await expect(form.locator('.err')).toContainText('이미 운영진');

  // 초대받은 사람(별도 브라우저)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const inv = await ctx.newPage();
  await inv.goto(await inviteLinkFor(INVITEE));
  await expect(inv.getByRole('heading', { name: '운영진 계정 비밀번호 설정' })).toBeVisible();
  expect(new URL(inv.url()).hash, 'token removed from address bar').toBe('');
  await inv.getByLabel('새 비밀번호', { exact: true }).fill(PW2);
  await inv.getByLabel('새 비밀번호 확인').fill(PW2);
  await inv.getByRole('button', { name: '비밀번호 저장' }).click();
  await expect(inv.getByRole('heading', { name: '운영진 로그인' })).toBeVisible();
  await inv.getByLabel('이메일').fill(INVITEE);
  await inv.getByLabel('비밀번호').fill(PW2);
  await inv.getByRole('button', { name: '로그인' }).click();
  await expect(inv.getByRole('heading', { name: 'OTP 2단계 인증 등록' })).toBeVisible();
  await expect.poll(() => inv.locator('img.qr').evaluate(i => i.complete && i.naturalWidth > 0)).toBe(true);
  const secret = (await inv.locator('code').textContent()).trim();
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30 });
  await inv.getByLabel('6자리 코드').fill(totp.generate());
  await inv.getByRole('button', { name: '확인' }).click();
  await expect(inv.getByRole('heading', { name: '현황' })).toBeVisible();
  await expect(inv.locator('.who-name')).toContainText('editor');
  await expect(inv.locator('nav.tabs')).not.toContainText('운영진');
  await inv.screenshot({ path: 'test-results/flow-invitee-editor-390.png' });
  await ctx.close();

  // owner 화면: 상태 갱신, 다른 초대를 만들어 취소
  await admin.getByRole('button', { name: '운영진', exact: true }).click();
  await expect(admin.locator('tr', { hasText: INVITEE })).toContainText('사용 가능');
  const CANCEL = `e2e-cancel-${RUN}@example.invalid`;
  await form.getByLabel('이메일').fill(CANCEL);
  await form.getByLabel('운영진 이름').fill('E2E 취소 대상');
  await form.getByRole('button', { name: '초대 메일 보내기' }).click();
  await expect(toast()).toContainText('초대 메일을 보냈습니다');
  await admin.locator('tr', { hasText: CANCEL }).getByRole('button', { name: '초대 취소' }).click();
  await expect(toast()).toContainText('초대를 취소했습니다');
  await expect(admin.locator('tr', { hasText: CANCEL })).toHaveCount(0);
  await admin.screenshot({ path: 'test-results/flow-admins-1140.png', fullPage: true });
});
