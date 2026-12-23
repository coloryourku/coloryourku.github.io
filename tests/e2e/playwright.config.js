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
    { name: 'w320', testMatch: /public\.spec|lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['Desktop Chrome'], ...vp(320, 640), isMobile: true, hasTouch: true } },
    { name: 'w390', testMatch: /public\.spec|lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['Desktop Chrome'], ...vp(390, 844), isMobile: true, hasTouch: true } },
    { name: 'w768', testMatch: /public\.spec|lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['Desktop Chrome'], ...vp(768, 1024) } },
    { name: 'w1140', testMatch: /public\.spec|unconfigured\.spec|lookup-result\.spec|qna-ticket\.spec|xlsx\.spec/, use: { ...devices['Desktop Chrome'], ...vp(1140, 900) } },
    { name: 'w1440', testMatch: /lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['Desktop Chrome'], ...vp(1440, 900) } },
    { name: 'webkit-ipad', testMatch: /lookup-result\.spec|qna-ticket\.spec|xlsx\.spec/, use: { ...devices['iPad Mini'] } },
    { name: 'webkit-iphone', testMatch: /public\.spec|lookup-result\.spec|qna-ticket\.spec|xlsx\.spec/, use: { ...devices['iPhone 13'] } },
    // 카카오톡 인앱 브라우저 흉내(UA만 같음, 실제 앱 아님): iOS는 WebKit, Android는 Chromium WebView 계열
    { name: 'kakao-ios', testMatch: /lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['iPhone SE'], userAgent: devices['iPhone SE'].userAgent + ' KAKAOTALK 10.9.0' } },
    { name: 'kakao-android', testMatch: /lookup-result\.spec|qna-ticket\.spec/, use: { ...devices['Pixel 5'], userAgent: devices['Pixel 5'].userAgent.replace('Chrome/', 'Version/4.0 Chrome/') + ';KAKAOTALK 2410900' } },
    { name: 'flow', testMatch: /flow\.spec/, use: { ...devices['Desktop Chrome'], ...vp(1140, 900), acceptDownloads: true } },
  ],
});
