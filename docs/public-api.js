/* ColorYourKU 공개 API 연결 (참가자용 index.html).
   - 공개 데이터(설정·발행 공지·FAQ/공개 Q&A)는 publishable key로 RLS가 허용한 행만 읽는다.
   - 개인 조회·문의는 Edge Function POST JSON + Turnstile 토큰. 입력값은 URL/저장소/로그에 남기지 않는다. */
(function () {
  var C = window.SAETEO_CONFIG || { configured: false };
  var TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  var turnstileReady = null;

  function loadTurnstile() {
    if (turnstileReady) return turnstileReady;
    turnstileReady = new Promise(function (ok, no) {
      if (window.turnstile) return ok(window.turnstile);
      var s = document.createElement('script');
      s.src = TURNSTILE_SRC; s.async = true; s.defer = true; s.referrerPolicy = 'no-referrer';
      s.onload = function () { window.turnstile ? ok(window.turnstile) : no(new Error('turnstile')); };
      s.onerror = function () { turnstileReady = null; no(new Error('turnstile')); };
      document.head.appendChild(s);
    });
    return turnstileReady;
  }

  /* 폼마다 위젯 1개(실행 시점 토큰 발급). 토큰은 1회용이므로 요청마다 reset 후 execute. */
  function Captcha(container, action) {
    this.container = container; this.action = action; this.id = null; this.waiters = [];
  }
  Captcha.prototype.token = function () {
    var self = this;
    return loadTurnstile().then(function (ts) {
      return new Promise(function (ok, no) {
        var timer = setTimeout(function () { no(new Error('captcha-timeout')); }, 120000);
        var done = function (fn, v) { clearTimeout(timer); fn(v); };
        self.waiters = [{ ok: function (t) { done(ok, t); }, no: function (e) { done(no, e); } }];
        var settle = function (kind, v) { var w = self.waiters.shift(); if (w) w[kind](v); };
        if (self.id === null) {
          self.container.hidden = false;
          self.id = ts.render(self.container, {
            sitekey: C.turnstileSiteKey, action: self.action, execution: 'execute', appearance: 'interaction-only',
            // 확인 위젯(기본 300px)이 좁은 화면(320px 등)의 입력 칸보다 넓으면 종이 모서리에서 잘리므로 작은 크기를 쓴다.
            // (빈 위젯 상자는 CSS로 숨겨져 폭이 0이므로 감싸는 폼의 폭을 잰다.)
            size: (function (w) { return w && w < 300 ? 'compact' : 'normal'; })(self.container.parentElement && self.container.parentElement.clientWidth),
            language: 'ko', 'refresh-expired': 'manual',
            callback: function (t) { settle('ok', t); },
            'error-callback': function () { settle('no', new Error('captcha-error')); return true; },
            'expired-callback': function () {},
          });
        } else {
          ts.reset(self.id);
        }
        ts.execute(self.id);
      });
    });
  };

  function headers() {
    return { 'Content-Type': 'application/json', apikey: C.publishableKey };
  }

  /* Edge Function POST. 결과를 {ok, ...} 또는 {ok:false, error:'사용자에게 보여 줄 문장'}으로 정규화. */
  function post(fn, body) {
    return fetch(C.supabaseUrl + '/functions/v1/' + fn, {
      method: 'POST', headers: headers(), body: JSON.stringify(body),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok && d && typeof d === 'object') return d;
        if (r.status === 429) return { ok: false, status: 429, error: '요청이 많습니다. 잠시 후 다시 시도해 주세요.' };
        return { ok: false, status: r.status, error: (d && d.message) || '잠시 후 다시 시도해 주세요.' };
      });
    });
  }

  function rest(path) {
    return fetch(C.supabaseUrl + '/rest/v1/' + path, {
      headers: { apikey: C.publishableKey, Accept: 'application/json' },
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    }).then(function (r) {
      if (!r.ok) throw new Error('rest ' + r.status);
      return r.json();
    });
  }

  window.SaeteoAPI = {
    configured: !!C.configured,
    Captcha: Captcha,
    post: post,
    settings: function () {
      return rest('saeteo_settings?select=registration_lookup_enabled,group_lookup_enabled,group_roster_enabled,qna_submission_enabled&id=eq.1')
        .then(function (rows) { return rows[0] || {}; });
    },
    content: function () {
      return Promise.all([
        rest('saeteo_notices?select=id,title,body,home_summary,show_home,pinned,published_at&order=pinned.desc,published_at.desc'),
        rest('saeteo_public_qa?select=id,kind,category,question,answer,sort_order,published_at&order=kind.asc,sort_order.asc,published_at.desc'),
      ]).then(function (r) { return { notices: r[0], qa: r[1] }; });
    },
  };
})();
