// ColorYourKU 브라우저 회귀 테스트. 로컬 정적 서버(127.0.0.1:8080) + 로컬 Supabase 전용.
import { defineConfig, devices } from '@playwright/test';

const vp = (width, height) => ({ viewport: { width, height } });
export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://127.0.0.1:8080', trace: 'off', screenshot: 'off', locale: 'ko-KR' },
  projects: [
    { name: 'w320', testMatch: /public\.spec/, use: { ...devices['Desktop Chrome'], ...vp(320, 640), isMobile: true, hasTouch: true } },
    { name: 'w390', testMatch: /public\.spec/, use: { ...devices['Desktop Chrome'], ...vp(390, 844), isMobile: true, hasTouch: true } },
    { name: 'w768', testMatch: /public\.spec/, use: { ...devices['Desktop Chrome'], ...vp(768, 1024) } },
    { name: 'w1140', testMatch: /public\.spec|unconfigured\.spec/, use: { ...devices['Desktop Chrome'], ...vp(1140, 900) } },
    { name: 'webkit-iphone', testMatch: /public\.spec/, use: { ...devices['iPhone 13'] } },
    { name: 'flow', testMatch: /flow\.spec/, use: { ...devices['Desktop Chrome'], ...vp(1140, 900), acceptDownloads: true } },
  ],
});
