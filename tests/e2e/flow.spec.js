// 운영 흐름 E2E(로컬·가상 데이터): 관리자 로그인+TOTP 등록 → 공개 설정 → 공지 발행 → 명단 CSV → 조 편성 CSV
// → 전체 발표 → 참가자 조회(Turnstile 테스트 위젯) → 익명 질문/답변. CSV는 메모리 버퍼로만 만들고 디스크에 저장하지 않는다.
import { test, expect } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { localEnv, rest } from './helpers.js';

const env = localEnv();
const RUN = Date.now().toString(36);
const EMAIL = `e2e-owner-${RUN}@example.invalid`;
const PASSWORD = `Local-E2E-${RUN}-Aa1`;
const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from('\ufeff' + text, 'utf8') });

test.describe.configure({ mode: 'serial' });
let admin, site, ticket;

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
  await admin.getByRole('button', { name: 'CSV 일괄 가져오기' }).click();
  const header = '신청 ID,이름,전화번호,학과,상태\n';
  await admin.getByLabel('CSV 파일').setInputFiles(csv('bad.csv', header +
    'E2E-001,가상학생,010-0000-0007,가상학과,참가 확정\nE2E-002,가상동명,010-1111-1111,가상학과,confirmed\nE2E-003,가상동명,010-2222-1111,다른가상학과,접수\nE2E-004,가상오류,12,가상학과,\n'));
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('오류 1행');
  await expect(admin.locator('.pv')).toContainText('동명이인 가능');
  await expect(admin.locator('.pv button')).toBeDisabled();

  await admin.getByLabel('CSV 파일').setInputFiles(csv('good.csv', header +
    'E2E-001,가상학생,010-0000-0007,가상학과,참가 확정\nE2E-002,가상동명,010-1111-1111,가상학과,confirmed\nE2E-003,가상동명,010-2222-1111,다른가상학과,접수\n'));
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('오류 없음');
  await admin.locator('.pv button').click();
  await expect(toast()).toContainText('신규 3');
  await expect(admin.locator('table').first()).toContainText('E2E-003');
  await expect(admin.locator('table').first()).toContainText('0007');
});

test('조 편성: 양식 다운로드 → 전체 CSV 반영 → owner 전체 발표', async () => {
  await admin.getByRole('button', { name: '조 편성', exact: true }).click();
  const dlp = admin.waitForEvent('download');
  await admin.getByRole('button', { name: '조 편성 양식 다운로드(owner)' }).click();
  const dl = await dlp;
  const text = (await (await dl.createReadStream()).toArray()).join('');
  const lines = text.replace(/^\ufeff/, '').trim().split(/\r?\n/);
  expect(lines[0]).toBe('application_ref,name,department,group_code,group_name');
  expect(lines.length).toBe(3);  // 확정자 2명만
  await dl.delete();             // 개인정보 파일 즉시 삭제
  await admin.getByLabel('CSV 파일').setInputFiles(csv('groups.csv',
    'application_ref,name,department,group_code,group_name\nE2E-001,가상학생,가상학과,G01,1조\nE2E-002,가상동명,가상학과,G02,2조\n'));
  await admin.getByRole('button', { name: '파일 읽기' }).click();
  await admin.getByRole('button', { name: '미리보기(검증)' }).click();
  await expect(admin.locator('.pv')).toContainText('검증 통과: 확정자 2명 전원 포함');
  await admin.getByLabel('기존 조 편성 전체를 이 CSV로 교체합니다(부분 반영 없음)').check();
  await admin.getByRole('button', { name: '전체 조 편성 반영' }).click();
  await expect(toast()).toContainText('반영 완료');
  await expect(admin.locator('.stat').nth(1)).toContainText('0');
  await admin.getByRole('button', { name: '조 편성 전체 발표' }).click();
  await expect(toast()).toContainText('전체 발표했습니다');
  await expect(admin.locator('.stat').nth(2)).toContainText('공개 중');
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
  await expect(site.locator('.p-group .res dd')).toHaveText('1조', { timeout: 30_000 });
  form = await lookup('group', '가상동명', '1111');
  await expect(form.locator('.msg')).toHaveText('조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.', { timeout: 30_000 });
  await expect(site.locator('.p-group .res')).toBeHidden();
  // 다른 화면으로 나가면 결과가 지워진다
  form = await lookup('lookup', '가상학생', '0007');
  await expect(site.locator('.p-lookup .res dd')).toHaveText('참가 확정', { timeout: 30_000 });
  await site.locator('.p-lookup [data-go=home]').click();
  await expect(site.locator('.p-lookup .res')).toBeHidden();
  await expect(site.locator('#lookup-phone')).toHaveValue('');
});

test('익명 질문 → 접수번호 1회 표시 → 운영진 답변 → 접수번호로 확인', async () => {
  await site.goto('about:blank'); await site.goto('/#faq');
  await expect(site.locator('#qna-q')).toBeEnabled({ timeout: 10_000 });
  await site.locator('#qna-cat').selectOption('준비물');
  await site.locator('#qna-q').fill('가상 질문: 수건을 챙겨야 하나요?');
  await site.getByRole('button', { name: '질문 보내기' }).click();
  await expect(site.locator('dd.ticket')).toBeVisible({ timeout: 30_000 });
  ticket = (await site.locator('dd.ticket').textContent()).trim();
  expect(ticket).toMatch(/^[A-Za-z0-9_-]{22}$/);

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

test('명단 상태 변경 시 조 발표 자동 종료, 작업 이력에 개인정보 없음', async () => {
  await admin.getByRole('button', { name: '신청 명단' }).click();
  const row = admin.locator('tr', { hasText: 'E2E-002' });
  await row.getByRole('button', { name: '취소 처리' }).click();
  await expect(toast()).toContainText('취소 처리했습니다');
  await admin.getByRole('button', { name: '조 편성', exact: true }).click();
  await expect(admin.locator('.stat').nth(2)).toContainText('비공개');
  await expect(admin.locator('.card').first()).toContainText('유효한 전체 조 편성이 없습니다');
  await admin.getByRole('button', { name: '작업 이력' }).click();
  const audit = admin.locator('table');
  await expect(audit).toContainText('groups.publishAll');
  await expect(audit).toContainText('participants.cancel');
  await expect(audit).not.toContainText('가상학생');
  await admin.getByRole('button', { name: '로그아웃' }).click();
  await expect(admin.getByRole('heading', { name: '운영진 로그인' })).toBeVisible();
});
