// 익명 질문 접수번호 안내·접수 완료 카드(가상 응답). 실제 API·개인정보를 쓰지 않는다.
// 확인: 작성 화면 안내, 성공 응답일 때만 번호 카드, 번호 강조, 복사 성공/실패 안내, 답변 확인 이동,
// 중복 클릭 시 요청 1회, 번호가 주소·저장소·콘솔에 남지 않음, 좁은 화면 넘침 없음.
import { test, expect } from '@playwright/test';
import { noHorizontalOverflow } from './helpers.js';

const API = 'http://127.0.0.1:54321';
const CODE = 'AbCdEfGhIjKlMnOpQrSt_-'; // 가상 22자리

async function setup(page, { clipboard = 'ok' } = {}) {
  await page.addInitScript(() => { try { sessionStorage.setItem('saeteo-external', '1'); } catch (e) {} });
  await page.route('**/turnstile/v0/api.js*', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.addInitScript(mode => {
    const t = { render(el, o) { this.o = o; return 1; }, reset() {}, execute() { setTimeout(() => this.o.callback('test-token'), 5); } };
    Object.defineProperty(window, 'turnstile', { get: () => t, set() {} });
    window.__copied = null;
    const write = mode === 'ok' ? (s => { window.__copied = s; return Promise.resolve(); }) : (() => Promise.reject(new Error('denied')));
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => ({ writeText: write }) }); } catch (e) {}
    if (mode !== 'ok') document.execCommand = () => false;
  }, clipboard);
  await page.route(`${API}/rest/v1/**`, r => r.fulfill({ json: [] }));
  await page.route(`${API}/rest/v1/saeteo_settings*`, r => r.fulfill({ json: [{ registration_lookup_enabled: false, group_lookup_enabled: false, qna_submission_enabled: true }] }));
  const state = { calls: 0, next: { json: { ok: true, ticket_code: CODE } }, delay: 0 };
  await page.route(`${API}/functions/v1/qna-submit`, async r => {
    state.calls++;
    if (state.delay) await new Promise(ok => setTimeout(ok, state.delay));
    return r.fulfill(state.next);
  });
  const logs = [];
  page.on('console', m => logs.push(m.text()));
  await page.goto('/#faq');
  await expect(page.locator('#qna-q')).toBeEnabled();
  return { state, logs };
}
const send = async (page, text = '가상 질문입니다.') => {
  await page.locator('#qna-q').fill(text);
  await page.getByRole('button', { name: '질문 보내기' }).click();
  await expect(page.getByRole('button', { name: '질문 보내기' })).toBeEnabled();
};

test('작성 화면 안내 + 접수 성공 카드 + 복사 + 답변 확인 이동', async ({ page }, info) => {
  const { state, logs } = await setup(page);
  await expect(page.locator('.qna .ticket-note')).toHaveText('질문 접수가 완료되면 접수번호가 표시됩니다.\n이후 접수번호를 통해 운영진의 답변을 확인할 수 있으니 반드시 보관해 주세요.');
  await expect(page.locator('.ticket-card')).toBeHidden();

  // 중복 클릭 방지: 응답이 늦어도 요청 1회
  state.delay = 600;
  await page.locator('#qna-q').fill('가상 질문입니다.');
  const btn = page.getByRole('button', { name: '질문 보내기' });
  await btn.click();
  await page.locator('.qna form button.btn').first().click({ force: true }).catch(() => {});
  await page.locator('.qna form').first().evaluate(f => f.requestSubmit());
  await expect(btn).toBeEnabled();
  expect(state.calls).toBe(1);
  state.delay = 0;

  const card = page.locator('.ticket-card');
  await expect(card.locator('h3')).toHaveText('질문이 정상적으로 접수되었습니다.');
  await expect(card).toContainText('아래 접수번호를 복사해 보관해 주세요.');
  await expect(card).toContainText('접수번호를 분실하면 기존 문의를 다시 확인하기 어렵습니다.');
  await expect(card.locator('.ticket-code')).toHaveText(CODE);
  await expect(page.locator('#qna-q')).toHaveValue('');
  // 번호 강조: 카드 안, 큰 고정폭 글자, 테두리
  const st = await card.locator('.ticket-code').evaluate(e => { const s = getComputedStyle(e); return { fs: parseFloat(s.fontSize), bw: parseFloat(s.borderTopWidth), fw: +s.fontWeight }; });
  expect(st.fs).toBeGreaterThanOrEqual(13); expect(st.bw).toBeGreaterThan(1); expect(st.fw).toBeGreaterThanOrEqual(700);
  const fit = await card.evaluate(c => { const r = c.getBoundingClientRect(); return [...c.children].filter(k => { const b = k.getBoundingClientRect(); return b.width && (b.right > r.right + .5 || b.left < r.left - .5); }).map(k => k.tagName + '.' + k.className + ' ' + Math.round(k.getBoundingClientRect().left - r.left) + '/' + Math.round(k.getBoundingClientRect().right - r.right)); });
  expect(fit).toEqual([]);
  // 번호는 한 줄로(잘못 옮겨 적지 않도록)
  const lines = await card.locator('.ticket-code').evaluate(e => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size; });
  expect(lines, 'ticket on one line').toBeLessThanOrEqual(1);
  expect(await noHorizontalOverflow(page)).toBe(true);

  await card.getByRole('button', { name: '접수번호 복사' }).click();
  await expect(card.locator('.copy-msg')).toHaveText('접수번호를 복사했습니다. 메모장 등 안전한 곳에 붙여 넣어 보관해 주세요.');
  expect(await page.evaluate(() => window.__copied)).toBe(CODE);
  await card.screenshot({ path: `test-results/qna-ticket-${info.project.name}.png` });

  await card.getByRole('button', { name: '답변 확인하러 가기' }).click();
  await expect(page.locator('#qna-ticket')).toHaveValue(CODE);
  await expect(page.locator('#qna-ticket')).toBeFocused();

  // 번호가 주소·저장소·콘솔에 남지 않음
  expect(page.url()).not.toContain(CODE);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
  expect(stored).not.toContain(CODE);
  expect(logs.join('\n')).not.toContain(CODE);

  // 다른 화면에 갔다 오면 번호 카드·입력값 삭제
  await page.locator('.p-faq .home').click();
  await page.goto('/#faq');
  await expect(card).toBeHidden();
  await expect(page.locator('#qna-ticket')).toHaveValue('');
});

test('복사 실패 시 직접 복사 안내', async ({ page }) => {
  await setup(page, { clipboard: 'fail' });
  await send(page);
  const card = page.locator('.ticket-card');
  await card.getByRole('button', { name: '접수번호 복사' }).click();
  await expect(card.locator('.copy-msg')).toHaveText('자동으로 복사하지 못했습니다. 위 번호를 길게 눌러 직접 복사하거나 적어 두세요.');
  await expect(card.locator('.copy-msg')).toHaveClass(/fail/);
  await expect(card.locator('.ticket-code')).toHaveText(CODE); // 번호는 그대로 보임
});

test('서버가 접수에 성공하지 않으면 번호를 보여 주지 않음', async ({ page }) => {
  const { state } = await setup(page);
  const cases = [
    [{ json: { ok: false, error: '현재 질문 접수 기간이 아닙니다.' } }, '현재 질문 접수 기간이 아닙니다.'],
    [{ status: 429, json: { ok: false } }, '요청이 많습니다. 잠시 후 다시 시도해 주세요.'],
    [{ status: 503, json: { ok: false, message: '잠시 후 다시 시도해 주세요.' } }, '잠시 후 다시 시도해 주세요.'],
    [{ json: { ok: true } }, '잠시 후 다시 시도해 주세요.'],                         // 번호 없음
    [{ json: { ok: true, ticket_code: 'short' } }, '잠시 후 다시 시도해 주세요.'],    // 형식 이상
    [{ json: { ok: 'true', ticket_code: CODE } }, '잠시 후 다시 시도해 주세요.'],     // ok가 true가 아님
    [{ status: 502, body: 'bad gateway', contentType: 'text/html' }, '잠시 후 다시 시도해 주세요.'],
  ];
  for (const [resp, msg] of cases) {
    state.next = resp;
    await send(page);
    await expect(page.locator('.ticket-card')).toBeHidden();
    await expect(page.locator('.qna form .msg').first()).toHaveText(msg);
    await expect(page.locator('#qna-q')).toHaveValue('가상 질문입니다.'); // 실패하면 입력 내용 유지
  }
  // 성공 뒤 다시 실패하면 이전 번호 카드가 남지 않음
  state.next = { json: { ok: true, ticket_code: CODE } };
  await send(page);
  await expect(page.locator('.ticket-card')).toBeVisible();
  state.next = { status: 503, json: { ok: false } };
  await send(page, '두 번째 가상 질문');
  await expect(page.locator('.ticket-card')).toBeHidden();
  await expect(page.locator('.ticket-card')).toBeEmpty();
});
