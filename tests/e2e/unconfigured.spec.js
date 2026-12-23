// API 미구성 환경(localhost → 비어 있는 staging 프로필): 원본 정적 문구 유지, 조회·질문은 '준비 중', 오류 없음.
import { test, expect } from '@playwright/test';

test('미구성 환경에서 원본 동작 보존', async ({ page }) => {
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (!r.url().startsWith('http://localhost:8080/')) requests.push(r.url()); });
  await page.goto('http://localhost:8080/#faq');
  await expect(page.locator('html')).toHaveAttribute('data-view', 'faq');
  await expect(page.locator('#faq')).toContainText('2027 새내기새로배움터는 2027년 2월 18일부터 20일까지 엘리시안 강촌에서 진행합니다.');
  await expect(page.locator('#faq')).toContainText('신청 정보 조회에서 이름과 전화번호 뒷자리로 확인할 수 있습니다.');
  await expect(page.locator('#faq .qna')).toContainText('질문하기는 준비 중입니다.');
  await page.goto('http://localhost:8080/#lookup');
  await expect(page.locator('.p-lookup .msg')).toHaveText('신청 정보 조회는 준비 중입니다.');
  await page.goto('http://localhost:8080/#home');
  await expect(page.locator('#home-notices')).toHaveText('세부 일정과 준비물은 확정되는 대로 안내합니다.');
  expect(requests, 'no external API calls when unconfigured').toEqual([]);
  expect(errors).toEqual([]);
});
