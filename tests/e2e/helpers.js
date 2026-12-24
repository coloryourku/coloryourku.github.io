// 로컬 Supabase 키는 `supabase status -o env`에서 읽고 출력하지 않는다. 127.0.0.1이 아니면 중단.
import { execFileSync } from 'node:child_process';
export function localEnv() {
  const out = execFileSync('supabase', ['status', '-o', 'env'], { cwd: new URL('../..', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const env = {};
  for (const line of out.split('\n')) { const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim()); if (m) env[m[1]] = m[2]; }
  if (new URL(env.API_URL).hostname !== '127.0.0.1') throw new Error('refusing: not local');
  return env;
}
export async function rest(env, path, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(`${env.API_URL}/rest/v1/${path}`, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { apikey: env.SECRET_KEY, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
  });
  if (!r.ok) throw new Error(`rest ${method} ${path} ${r.status}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}
export const setSettings = (env, s) => rest(env, 'saeteo_settings?id=eq.1', { method: 'PATCH', body: s });
/** 화면이 가로로 넘치지 않는지(모바일 레이아웃 회귀). */
export async function noHorizontalOverflow(page) {
  return page.evaluate(() => {
    const app = document.getElementById('app') || document.scrollingElement;
    return app.scrollWidth <= app.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
  });
}
/** 로컬 임시 EMAIL_HMAC_KEY(supabase/functions/.env, gitignored)로 서버와 같은 이메일 해시를 만든다. 키는 출력하지 않는다. */
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
export function localEmailHash(email) {
  const envFile = readFileSync(new URL('../../supabase/functions/.env', import.meta.url), 'utf8');
  const key = /^EMAIL_HMAC_KEY=(.+)$/m.exec(envFile)?.[1]?.trim();
  if (!key) throw new Error('EMAIL_HMAC_KEY missing in local functions .env');
  return createHmac('sha256', key).update(`participant-email\u0000${email.trim().toLowerCase()}`).digest('hex');
}
