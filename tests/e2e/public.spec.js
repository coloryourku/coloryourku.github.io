// 참가자 화면 회귀: 초대장 열기/저장, 화면 전환·뒤로 가기, 일정·준비물, DB 공지/FAQ, 조회 '준비 중', 모바일 레이아웃.
import { test, expect } from '@playwright/test';
import { localEnv, noHorizontalOverflow, setSettings } from './helpers.js';

const env = localEnv();
test.beforeAll(async () => { await setSettings(env, { registration_lookup_enabled: false, qna_submission_enabled: false }); });

test('초대장 → 안내 → 각 화면 → 뒤로 가기, 레이아웃', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-view', 'letter');
  await page.locator('#open').click();
  await expect(page.locator('main')).toHaveAttribute('data-stage', 'open', { timeout: 10_000 });
  await expect(page.locator('.letter .ev')).toHaveText('2027 보건과학대학 새내기새로배움터');
  await page.screenshot({ path: `test-results/${info.project.name}-letter.png` });

  // 초대장 이미지 저장: 데스크톱은 다운로드, iOS/인앱은 미리보기 시트
  const dl = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
  await page.locator('.save').click();
  const d = await dl;
  if (d) expect(d.suggestedFilename()).toMatch(/\.png$/);
  else { await expect(page.locator('.sheet img')).toBeVisible(); await page.locator('.sheet .shut').click(); }

  await page.locator('.go').click();
  await expect(page.locator('html')).toHaveAttribute('data-view', 'home');
  // DB 발행 공지(시드)의 홈 요약이 보인다(정적 원본 문구 대신 DB 값)
  await expect(page.locator('#home-notices')).toContainText('세부 일정과 준비물은 확정되는 대로 안내합니다.');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `test-results/${info.project.name}-home.png`, fullPage: true });

  for (const [tile, view, heading] of [['schedule', 'schedule', '행사 일정표'], ['prepare', 'prepare', '준비물 · 장소'],
    ['faq', 'faq', '공지사항 · FAQ'], ['group', 'group', '조 편성 조회'], ['lookup', 'lookup', '신청 정보 조회']]) {
    await page.locator(`.tile[data-go=${tile}]`).click();
    await expect(page.locator('html')).toHaveAttribute('data-view', view);
    await expect(page.locator(`.p-${view} h2`)).toHaveText(heading);
    expect(await noHorizontalOverflow(page)).toBe(true);
    if (view === 'faq') {
      await expect(page.locator('#faq')).toContainText('행사는 언제 진행되나요?');
      await expect(page.locator('#faq')).toContainText('2027 새내기새로배움터 행사 안내');
      await expect(page.locator('#faq .qna')).toContainText('질문하기');
      await expect(page.locator('#qna-q')).toBeDisabled();
      await expect(page.locator('#faq .qna')).toContainText('현재 질문 접수 기간이 아닙니다.');
      await page.screenshot({ path: `test-results/${info.project.name}-faq.png`, fullPage: true });
    }
    if (view === 'group' || view === 'lookup') {
      const form = page.locator(`.p-${view} form`);
      await expect(form.locator('.msg')).toHaveText(view === 'group' ? '조 편성 조회는 준비 중입니다.' : '신청 정보 조회는 준비 중입니다.');
      await expect(form.locator('input[name=name]')).toBeDisabled();
      // 개인 조회코드 입력칸이 없다: 이름 + 뒷자리 두 칸만
      await expect(form.locator('input')).toHaveCount(2);
    }
    await page.goBack();
    await expect(page.locator('html')).toHaveAttribute('data-view', 'home');
  }
  // 해시 링크로 새로 접속(원본: 첫 로드 때 해시를 읽음)
  await page.goto('about:blank');
  await page.goto('/#prepare');
  await expect(page.locator('html')).toHaveAttribute('data-view', 'prepare');
  await expect(page.locator('#prepare')).toContainText('엘리시안 강촌');
  expect(errors).toEqual([]);
});
