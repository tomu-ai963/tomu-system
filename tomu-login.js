/**
 * tomu-login.js — とむSYSTEM 共通認証モジュール v2.0（マジックリンク方式）
 * 使い方: <script src="../tomu-login.js"></script> を</body>直前に追加
 * Standardアプリは直前に <script>window.TOMU_REQUIRED_PLAN = 'standard';</script> を追加
 * 各アプリのfetch呼び出しでemailを渡すには TomuAuth.getEmail() を使う
 * プラン取得: TomuAuth.getPlan() → "light" | "standard" | "full" | null
 *
 * 認証: メールに届くワンタイムリンク → Worker がセッションIDを発行し
 * #tomu_sid=... で元ページへリダイレクト。セッションIDは localStorage に保持し、
 * 下の fetch インターセプタが Worker 宛リクエストへ Authorization: Bearer を自動付与する。
 * （各アプリが送る X-Customer-Email / body.email は Worker 側で無視される）
 */

(function () {
  const WORKER_URL = 'https://orange-sound-354b.inverted-triangle-leef.workers.dev/';
  const STORAGE_KEY = 'tomu_email';
  const PLAN_KEY = 'tomu_plan';
  const SID_KEY = 'tomu_sid';
  const REQUIRED_PLAN = window.TOMU_REQUIRED_PLAN || 'light';

  // /api/auth/verify からのリダイレクト着地：#tomu_sid=... を取り込んでURLから消す
  (function captureSession() {
    const m = location.hash.match(/[#&]tomu_sid=([^&]+)/);
    if (!m) return;
    try { localStorage.setItem(SID_KEY, decodeURIComponent(m[1])); } catch (e) { /* ignore */ }
    const rest = location.hash.replace(/[#&]tomu_sid=[^&]+/, '');
    history.replaceState(null, '', location.pathname + location.search + (rest === '#' ? '' : rest));
  })();

  // Worker宛の全fetchに Authorization: Bearer を自動付与。
  // 既存アプリ（59本）のfetch呼び出しを書き換えずに認証を通すための共通レイヤー。
  const WORKER_ORIGIN = new URL(WORKER_URL).origin;
  const _origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input
        : (input instanceof URL ? input.href : (input && input.url) || '');
      if (url.indexOf(WORKER_ORIGIN) === 0) {
        const sid = localStorage.getItem(SID_KEY);
        if (sid) {
          const headers = new Headers(
            (init && init.headers) || (input instanceof Request ? input.headers : undefined)
          );
          if (!headers.has('Authorization')) headers.set('Authorization', 'Bearer ' + sid);
          init = Object.assign({}, init, { headers });
        }
      }
    } catch (e) { /* 付与に失敗した場合は素のfetchで続行 */ }
    return _origFetch(input, init);
  };

  const PLAN_RANK = { light: 1, standard: 2, full: 3 };

  function planMeetsRequirement(userPlan, required) {
    return (PLAN_RANK[userPlan] || 0) >= (PLAN_RANK[required] || 1);
  }

  const STRIPE_LINKS = {
    light:    'https://buy.stripe.com/3cI00i8nQf5Sd1c3T58Zq01',
    standard: 'https://buy.stripe.com/8x214mcE6f5S2my1KX8Zq02',
    full:     'https://buy.stripe.com/3cIcN4dIag9W2my4X98Zq03',
  };

  const PLAN_LABELS = {
    light:    { name: 'Light — 全10アプリ',    price: '¥480/月' },
    standard: { name: 'Standard — 全20アプリ', price: '¥980/月' },
    full:     { name: 'Full — 完全無制限',      price: '¥1,480/月' },
  };

  // ============================================================
  // CSS インジェクション
  // ============================================================
  const style = document.createElement('style');
  style.textContent = `
    #tomu-auth-overlay {
      display: none;
      position: fixed;
      inset: 0;
      z-index: 10000;
      background: rgba(26,22,18,0.72);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    #tomu-auth-overlay.active { display: flex; }

    #tomu-auth-modal {
      background: #f7f3ee;
      border: 1px solid #ddd5c8;
      border-radius: 24px;
      padding: 48px 40px 40px;
      width: 100%;
      max-width: 420px;
      position: relative;
      box-shadow: 0 32px 80px rgba(26,22,18,0.18);
      animation: tomuModalIn 0.3s cubic-bezier(0.16,1,0.3,1);
    }
    @keyframes tomuModalIn {
      from { opacity:0; transform: translateY(16px) scale(0.97); }
      to   { opacity:1; transform: translateY(0) scale(1); }
    }

    #tomu-auth-modal .tomu-modal-logo {
      font-family: 'Cormorant Garamond', Georgia, serif;
      font-size: 1.1rem;
      font-weight: 600;
      letter-spacing: 0.08em;
      color: #1a1612;
      margin-bottom: 28px;
      text-align: center;
    }
    #tomu-auth-modal .tomu-modal-logo span { color: #b87333; }

    #tomu-auth-modal h2 {
      font-family: 'Cormorant Garamond', Georgia, serif;
      font-size: 1.6rem;
      font-weight: 300;
      letter-spacing: 0.03em;
      color: #1a1612;
      margin-bottom: 8px;
      line-height: 1.3;
    }
    #tomu-auth-modal .tomu-modal-sub {
      font-size: 0.78rem;
      color: #8a7e72;
      line-height: 1.8;
      margin-bottom: 32px;
    }
    #tomu-auth-modal label {
      display: block;
      font-size: 0.68rem;
      letter-spacing: 0.2em;
      text-transform: uppercase;
      color: #8a7e72;
      margin-bottom: 8px;
    }
    #tomu-auth-modal input[type="email"] {
      width: 100%;
      padding: 14px 16px;
      border: 1px solid #ddd5c8;
      border-radius: 12px;
      background: #fff;
      font-family: 'Noto Sans JP', sans-serif;
      font-size: 0.88rem;
      font-weight: 300;
      color: #1a1612;
      outline: none;
      transition: border-color .2s;
      box-sizing: border-box;
    }
    #tomu-auth-modal input[type="email"]:focus { border-color: #b87333; }

    #tomu-auth-btn {
      width: 100%;
      margin-top: 16px;
      padding: 15px 24px;
      background: #1a1612;
      color: #f7f3ee;
      border: none;
      border-radius: 12px;
      font-family: 'Noto Sans JP', sans-serif;
      font-size: 0.82rem;
      font-weight: 300;
      letter-spacing: 0.15em;
      cursor: pointer;
      transition: background .2s, transform .1s;
      position: relative;
    }
    #tomu-auth-btn:hover { background: #2e2820; }
    #tomu-auth-btn:active { transform: scale(0.99); }
    #tomu-auth-btn:disabled { opacity: 0.6; cursor: not-allowed; }
    #tomu-auth-btn .tomu-btn-loading {
      display: none; gap: 4px;
      justify-content: center; align-items: center;
    }
    #tomu-auth-btn.loading .tomu-btn-text { display: none; }
    #tomu-auth-btn.loading .tomu-btn-loading { display: flex; }
    #tomu-auth-btn .tomu-btn-loading span {
      width: 5px; height: 5px; border-radius: 50%;
      background: #f7f3ee;
      animation: tomuDot 1.2s ease-in-out infinite;
    }
    #tomu-auth-btn .tomu-btn-loading span:nth-child(2) { animation-delay: 0.2s; }
    #tomu-auth-btn .tomu-btn-loading span:nth-child(3) { animation-delay: 0.4s; }
    @keyframes tomuDot {
      0%,80%,100% { transform: scale(0.7); opacity: 0.5; }
      40% { transform: scale(1); opacity: 1; }
    }

    #tomu-auth-error {
      display: none;
      margin-top: 12px;
      padding: 12px 16px;
      background: #fff5f5;
      border: 1px solid #fccaca;
      border-radius: 10px;
      font-size: 0.76rem;
      color: #c0392b;
      line-height: 1.6;
    }
    #tomu-auth-error.visible { display: block; }

    /* プランアップグレード案内 */
    #tomu-pricing-panel {
      display: none;
      margin-top: 24px;
      padding-top: 24px;
      border-top: 1px solid #ddd5c8;
    }
    #tomu-pricing-panel.visible { display: block; }
    #tomu-pricing-panel .tomu-pricing-title {
      font-size: 0.7rem;
      letter-spacing: 0.2em;
      text-transform: uppercase;
      color: #8a7e72;
      margin-bottom: 12px;
      text-align: center;
    }
    .tomu-plan-btn {
      display: flex;
      align-items: center;
      justify-content: space-between;
      width: 100%;
      padding: 13px 16px;
      border: 1px solid #ddd5c8;
      border-radius: 10px;
      background: #fff;
      cursor: pointer;
      font-family: 'Noto Sans JP', sans-serif;
      font-size: 0.8rem;
      font-weight: 300;
      color: #1a1612;
      text-decoration: none;
      margin-bottom: 8px;
      transition: all .2s;
      box-sizing: border-box;
    }
    .tomu-plan-btn:last-child { margin-bottom: 0; }
    .tomu-plan-btn:hover:not(.tomu-plan-disabled) { border-color: #b87333; background: #fdf8f3; }
    .tomu-plan-btn.tomu-plan-required { border-color: #b87333; background: #fdf8f3; }
    .tomu-plan-btn .tomu-plan-name { font-weight: 400; letter-spacing: 0.05em; }
    .tomu-plan-btn .tomu-plan-price { color: #b87333; font-family: 'Cormorant Garamond', Georgia, serif; font-size: 1rem; }
    .tomu-plan-disabled {
      opacity: 0.4; cursor: not-allowed; pointer-events: none; background: #f0ece7;
    }
    .tomu-plan-disabled .tomu-plan-price { color: #aaa; }

    /* ログイン中の表示（入力欄に重ならないよう、画面下部には固定しない） */
    #tomu-user-badge {
      display: none;
      position: relative;
      font-family: 'Noto Sans JP', sans-serif;
      letter-spacing: normal;
    }
    #tomu-user-badge.active { display: block; }
    /* 共通ヘッダーがある画面: 上部バーの右端 */
    #tomu-user-badge.tomu-badge-in-header { margin-left: auto; }
    /* 共通ヘッダーがない画面: ページの末尾（スクロールに追従しない） */
    #tomu-user-badge.tomu-badge-in-page {
      width: 100%;
      flex-shrink: 0;
      grid-column: 1 / -1;
      padding: 12px 0;
      text-align: center;
    }
    #tomu-badge-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      width: auto;
      height: 44px;
      margin: 0;
      padding: 0 16px;
      background: none;
      border: none;
      font-family: inherit;
      font-size: 12px;
      font-weight: 400;
      line-height: 1;
      color: #eee6d8;
      white-space: nowrap;
      cursor: pointer;
    }
    .tomu-badge-in-page #tomu-badge-btn {
      background: #f7f3ee;
      border: 1px solid #ddd5c8;
      border-radius: 40px;
      color: #6b6055;
    }
    #tomu-user-badge .tomu-badge-dot {
      width: 6px; height: 6px; border-radius: 50%;
      background: #7a9e7e; flex-shrink: 0;
    }
    #tomu-badge-menu {
      position: absolute;
      top: 100%; right: 8px;
      z-index: 1;
      width: max-content;
      max-width: calc(100vw - 16px);
      padding: 14px 16px;
      background: #f7f3ee;
      border: 1px solid #ddd5c8;
      border-radius: 12px;
      box-shadow: 0 8px 24px rgba(26,22,18,0.2);
      box-sizing: border-box;
      text-align: left;
    }
    #tomu-badge-menu[hidden] { display: none; }
    .tomu-badge-in-page #tomu-badge-menu {
      top: auto; bottom: 100%; right: auto; left: 50%;
      transform: translateX(-50%);
      z-index: 9000;
    }
    #tomu-badge-label {
      font-size: 12px;
      line-height: 1.6;
      color: #6b6055;
      overflow-wrap: anywhere;
    }
    #tomu-badge-logout {
      display: block;
      width: 100%;
      min-height: 44px;
      margin: 10px 0 0;
      padding: 0 16px;
      background: #fff;
      border: 1px solid #ddd5c8;
      border-radius: 10px;
      font-family: inherit;
      font-size: 13px;
      color: #c0392b;
      cursor: pointer;
    }

    body.tomu-locked .tomu-lockable {
      pointer-events: none;
      filter: blur(3px);
      opacity: 0.4;
      user-select: none;
    }
    @media (max-width: 480px) {
      #tomu-auth-modal { padding: 36px 24px 32px; }
    }
  `;
  document.head.appendChild(style);

  // ============================================================
  // HTML インジェクション
  // ============================================================
  const overlay = document.createElement('div');
  overlay.id = 'tomu-auth-overlay';
  overlay.innerHTML = `
    <div id="tomu-auth-modal">
      <div class="tomu-modal-logo">とむ<span>SYSTEM</span></div>
      <h2 id="tomu-modal-title">メールアドレスで<br>ログイン</h2>
      <p class="tomu-modal-sub" id="tomu-modal-sub">ご登録のメールアドレスを入力してください。<br>ログイン用のリンクをメールでお送りします。</p>
      <label for="tomu-email-input">メールアドレス</label>
      <input type="email" id="tomu-email-input" placeholder="you@example.com" autocomplete="email" />
      <button id="tomu-auth-btn">
        <span class="tomu-btn-text">ログインリンクを送信</span>
        <span class="tomu-btn-loading"><span></span><span></span><span></span></span>
      </button>
      <div id="tomu-auth-error"></div>
      <div id="tomu-pricing-panel">
        <p class="tomu-pricing-title">プランを選んで始める</p>
        <div id="tomu-plan-buttons"></div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const badge = document.createElement('div');
  badge.id = 'tomu-user-badge';
  badge.innerHTML = `
    <button type="button" id="tomu-badge-btn" aria-expanded="false" aria-controls="tomu-badge-menu">
      <span class="tomu-badge-dot"></span>ログイン中<span aria-hidden="true">▾</span>
    </button>
    <div id="tomu-badge-menu" hidden>
      <div id="tomu-badge-label"></div>
      <button type="button" id="tomu-badge-logout">ログアウト</button>
    </div>
  `;

  function setBadgeMenuOpen(open) {
    document.getElementById('tomu-badge-menu').hidden = !open;
    document.getElementById('tomu-badge-btn').setAttribute('aria-expanded', String(open));
  }

  // 共通ヘッダー（common/header.js）は後から差し込まれることがあるため、表示する時点で置き場所を決める
  function placeBadge() {
    const header = document.getElementById('tomu-global-header');
    badge.classList.toggle('tomu-badge-in-header', !!header);
    badge.classList.toggle('tomu-badge-in-page', !header);
    (header || document.body).appendChild(badge);
  }

  // ============================================================
  // プランボタンを動的生成（必要プラン以上を強調）
  // ============================================================
  function renderPlanButtons(email) {
    const container = document.getElementById('tomu-plan-buttons');
    container.innerHTML = '';
    ['light', 'standard', 'full'].forEach(plan => {
      const meetsReq = planMeetsRequirement(plan, REQUIRED_PLAN);
      const label = PLAN_LABELS[plan];
      if (meetsReq) {
        const a = document.createElement('a');
        a.className = 'tomu-plan-btn' + (plan === REQUIRED_PLAN ? ' tomu-plan-required' : '');
        a.href = `${STRIPE_LINKS[plan]}?prefilled_email=${encodeURIComponent(email)}`;
        a.target = '_blank';
        a.rel = 'noopener';
        a.innerHTML = `<span class="tomu-plan-name">${label.name}</span><span class="tomu-plan-price">${label.price}</span>`;
        container.appendChild(a);
      } else {
        const div = document.createElement('div');
        div.className = 'tomu-plan-btn tomu-plan-disabled';
        div.innerHTML = `<span class="tomu-plan-name">${label.name}</span><span class="tomu-plan-price">${label.price}</span>`;
        container.appendChild(div);
      }
    });
  }

  // ============================================================
  // ロジック
  // ============================================================
  const TomuAuth = {
    _email: null,
    _plan: null,

    getEmail() { return this._email || localStorage.getItem(STORAGE_KEY) || null; },
    getPlan()  { return this._plan  || localStorage.getItem(PLAN_KEY)    || null; },

    getSessionId() { return localStorage.getItem(SID_KEY) || null; },

    _setEmail(email) { this._email = email; localStorage.setItem(STORAGE_KEY, email); },
    _setPlan(plan)   { this._plan  = plan;  localStorage.setItem(PLAN_KEY, plan); },
    _clear() {
      this._email = null; this._plan = null;
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(PLAN_KEY);
      localStorage.removeItem(SID_KEY);
    },

    // マジックリンクの送信をリクエスト（メール内リンク → /api/auth/verify → このページに戻る）
    async _requestLink(email) {
      const res = await fetch(WORKER_URL + 'api/auth/request-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, redirect: location.href }),
      });
      return res.status;
    },

    // Bearerセッションでログイン状態とプランを取得（未ログイン・失効なら null）
    async _fetchMe() {
      if (!this.getSessionId()) return null;
      const res = await fetch(WORKER_URL + 'api/auth/me');
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return data && data.email ? data : null;
    },

    showOverlay() {
      overlay.classList.add('active');
      document.body.classList.add('tomu-locked');
      setTimeout(() => document.getElementById('tomu-email-input')?.focus(), 100);
    },

    hideOverlay() {
      overlay.classList.remove('active');
      document.body.classList.remove('tomu-locked');
    },

    showBadge(email, plan) {
      placeBadge();
      const label = document.getElementById('tomu-badge-label');
      const planText = plan ? ` | ${plan.toUpperCase()}プラン` : '';
      if (label) label.textContent = email + planText;
      badge.classList.add('active');
      const navLogout = document.getElementById('tomu-nav-logout');
      if (navLogout) navLogout.style.display = '';
    },

    logout() {
      // _clear() の前に送る（fetchインターセプタがセッションIDを参照するため）
      if (this.getSessionId()) {
        fetch(WORKER_URL + 'api/auth/logout', { method: 'POST' }).catch(() => {});
      }
      this._clear();
      setBadgeMenuOpen(false);
      badge.classList.remove('active');
      const navLogout = document.getElementById('tomu-nav-logout');
      if (navLogout) navLogout.style.display = 'none';
      resetAuthUi();
      if (!window.TOMU_NO_GATE) {
        this.showOverlay();
      }
    },

    async init() {
      if (this.getSessionId()) {
        const me = await this._fetchMe();
        if (me) {
          this._setEmail(me.email);
          if (me.plan) this._setPlan(me.plan);
          else { this._plan = null; localStorage.removeItem(PLAN_KEY); }

          if (me.plan && planMeetsRequirement(me.plan, REQUIRED_PLAN)) {
            this.showBadge(me.email, me.plan);
            document.dispatchEvent(new CustomEvent('tomu:unlocked', { detail: { email: me.email, plan: me.plan } }));
            return;
          }
          // ログイン済みだが未課金 or プラン不足 → TOMU_NO_GATE 時はオーバーレイを出さない
          if (!window.TOMU_NO_GATE) {
            if (me.plan) this._showPlanUpgradeError(me.email, me.plan);
            else this._showSubscribeRequired(me.email);
            this.showOverlay();
          }
          return;
        }
        // セッション失効・無効
        this._clear();
      }
      // TOMU_NO_GATE 時は自動オーバーレイをスキップ（掲示板などで手動呼び出し）
      if (!window.TOMU_NO_GATE) {
        this.showOverlay();
      }
    },

    _showSubscribeRequired(email) {
      document.getElementById('tomu-modal-title').textContent = 'サブスクリプションが必要です';
      document.getElementById('tomu-modal-sub').textContent =
        'ログインは完了しました。アプリを使用するにはプランのご登録が必要です。';
      document.getElementById('tomu-email-input').value = email;
      renderPlanButtons(email);
      document.getElementById('tomu-pricing-panel').classList.add('visible');
    },

    _showPlanUpgradeError(email, currentPlan) {
      document.getElementById('tomu-modal-title').textContent = 'プランのアップグレードが\n必要です';
      document.getElementById('tomu-modal-sub').textContent =
        `このアプリは${REQUIRED_PLAN.charAt(0).toUpperCase() + REQUIRED_PLAN.slice(1)}プラン以上が必要です。\n現在のプラン: ${currentPlan.toUpperCase()}`;
      document.getElementById('tomu-email-input').value = email;
      const errorEl = document.getElementById('tomu-auth-error');
      errorEl.textContent = `このアプリを使うには${REQUIRED_PLAN}プラン以上が必要です。`;
      errorEl.classList.add('visible');
      renderPlanButtons(email);
      document.getElementById('tomu-pricing-panel').classList.add('visible');
    },
  };

  // ============================================================
  // イベントハンドラ
  // ============================================================
  let resendTimer = null;

  function setAuthBtnText(text) {
    const t = document.querySelector('#tomu-auth-btn .tomu-btn-text');
    if (t) t.textContent = text;
  }

  function startResendCooldown(btn, seconds) {
    let left = seconds;
    btn.disabled = true;
    setAuthBtnText('再送信（' + left + '秒後）');
    clearInterval(resendTimer);
    resendTimer = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(resendTimer);
        btn.disabled = false;
        setAuthBtnText('再送信');
      } else {
        setAuthBtnText('再送信（' + left + '秒後）');
      }
    }, 1000);
  }

  function resetAuthUi() {
    clearInterval(resendTimer);
    const btn = document.getElementById('tomu-auth-btn');
    btn.disabled = false;
    btn.classList.remove('loading');
    setAuthBtnText('ログインリンクを送信');
    document.getElementById('tomu-modal-title').textContent = 'メールアドレスでログイン';
    document.getElementById('tomu-modal-sub').textContent =
      'ご登録のメールアドレスを入力してください。ログイン用のリンクをメールでお送りします。';
    document.getElementById('tomu-pricing-panel').classList.remove('visible');
    document.getElementById('tomu-auth-error').classList.remove('visible');
    document.getElementById('tomu-email-input').value = '';
  }

  document.getElementById('tomu-auth-btn').addEventListener('click', async () => {
    const emailInput = document.getElementById('tomu-email-input');
    const btn = document.getElementById('tomu-auth-btn');
    const errorEl = document.getElementById('tomu-auth-error');
    const pricingPanel = document.getElementById('tomu-pricing-panel');
    const email = emailInput.value.trim().toLowerCase();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errorEl.textContent = 'メールアドレスを正しく入力してください。';
      errorEl.classList.add('visible');
      return;
    }

    btn.classList.add('loading');
    btn.disabled = true;
    errorEl.classList.remove('visible');
    pricingPanel.classList.remove('visible');

    try {
      const status = await TomuAuth._requestLink(email);

      if (status === 200) {
        document.getElementById('tomu-modal-title').textContent = 'メールを送信しました';
        document.getElementById('tomu-modal-sub').textContent =
          email + ' 宛にログインリンクを送りました。メール内のリンクを開くと、このページに戻ってログインが完了します。（有効期限15分）';
        btn.classList.remove('loading');
        startResendCooldown(btn, 60);
        return;
      }
      if (status === 429) {
        errorEl.textContent = '送信回数の上限に達しました。しばらく時間をおいてお試しください。';
      } else {
        errorEl.textContent = 'メールを送信できませんでした。しばらくしてからもう一度お試しください。';
      }
      errorEl.classList.add('visible');
    } catch (e) {
      errorEl.textContent = 'ネットワークエラーが発生しました。接続を確認してください。';
      errorEl.classList.add('visible');
    }
    btn.classList.remove('loading');
    btn.disabled = false;
  });

  // 別タブでマジックリンクを開いた場合、このタブも自動でログイン状態を反映する
  window.addEventListener('storage', (e) => {
    if (e.key === SID_KEY && e.newValue) location.reload();
  });

  document.getElementById('tomu-email-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('tomu-auth-btn').click();
  });

  badge.addEventListener('click', (e) => {
    if (e.target.closest('#tomu-badge-btn')) {
      setBadgeMenuOpen(document.getElementById('tomu-badge-menu').hidden);
    }
  });
  document.addEventListener('click', (e) => {
    if (!badge.contains(e.target)) setBadgeMenuOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setBadgeMenuOpen(false);
  });

  badge.querySelector('#tomu-badge-logout').addEventListener('click', () => {
    if (confirm('ログアウトしますか？')) {
      TomuAuth.logout();
    }
  });

  const navLogoutEl = document.getElementById('tomu-nav-logout');
  if (navLogoutEl) {
    navLogoutEl.addEventListener('click', () => {
      if (confirm('ログアウトしますか？')) {
        TomuAuth.logout();
      }
    });
  }

  // ============================================================
  // 初期化 & グローバル公開
  // ============================================================
  window.TomuAuth = TomuAuth;
  document.addEventListener('DOMContentLoaded', () => TomuAuth.init());
})();
