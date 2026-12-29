/**
 * tomu-login.js — とむSYSTEM 共通認証モジュール v3.0（PIN方式）
 * 使い方: <script src="../tomu-login.js"></script> を</body>直前に追加
 * Standardアプリは直前に <script>window.TOMU_REQUIRED_PLAN = 'standard';</script> を追加
 * 各アプリのfetch呼び出しでemailを渡すには TomuAuth.getEmail() を使う
 * プラン取得: TomuAuth.getPlan() → "light" | "standard" | "full" | null
 *
 * 認証: はじめての端末はメールの6桁コードで確認し、PIN を決める。次からはその端末と PIN だけで入れる。
 * セッションID（12時間）と端末のトークンは localStorage に保持し、
 * 下の fetch インターセプタが Worker 宛リクエストへ Authorization: Bearer を自動付与する。
 * （各アプリが送る X-Customer-Email / body.email は Worker 側で無視される）
 */

(function () {
  const WORKER_URL = 'https://orange-sound-354b.inverted-triangle-leef.workers.dev/';
  const STORAGE_KEY = 'tomu_email';
  const PLAN_KEY = 'tomu_plan';
  const SID_KEY = 'tomu_sid';
  const DEVICE_KEY = 'tomu_device'; // {"token","email","pin"} — この端末の登録。ログアウトしても残す
  const REQUIRED_PLAN = window.TOMU_REQUIRED_PLAN || 'light';

  // 旧ログインリンク（/api/auth/verify）からのリダイレクト着地：#tomu_sid=... を取り込んでURLから消す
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
  window.fetch = async function (input, init) {
    let sentSid = null;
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
          if (url.indexOf('/api/auth/') === -1) sentSid = sid;
          init = Object.assign({}, init, { headers });
        }
      }
    } catch (e) { /* 付与に失敗した場合は素のfetchで続行 */ }
    const res = await _origFetch(input, init);
    // 使っている途中でログインの期限が切れたら、画面はそのままで PIN を聞き直す
    if (sentSid && res.status === 401) {
      const data = await res.clone().json().catch(() => null);
      if (data && data.error === 'login_required') TomuAuth._onSessionExpired(sentSid);
    }
    return res;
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
      overflow-y: auto;
    }
    #tomu-auth-overlay.active { display: flex; }

    #tomu-auth-modal {
      background: #f7f3ee;
      border: 1px solid #ddd5c8;
      border-radius: 24px;
      padding: 48px 40px 40px;
      width: 100%;
      max-width: 420px;
      margin: auto; /* 画面より高いときも上端まで届く */
      box-sizing: border-box;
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
    #tomu-auth-modal [hidden] { display: none !important; }
    #tomu-modal-title, #tomu-modal-sub { overflow-wrap: anywhere; white-space: pre-line; }
    #tomu-auth-form { margin: 0; padding: 0; }
    #tomu-auth-modal .tomu-field + .tomu-field { margin-top: 16px; }
    #tomu-auth-modal .tomu-field input.tomu-digits {
      font-size: 1.25rem;
      letter-spacing: 0.3em;
      text-align: center;
    }
    #tomu-auth-links { margin-top: 12px; text-align: center; }
    #tomu-auth-links button {
      display: block;
      width: 100%;
      min-height: 44px;
      margin: 0;
      padding: 0 8px;
      background: none;
      border: none;
      font-family: 'Noto Sans JP', sans-serif;
      font-size: 13px;
      letter-spacing: normal;
      color: #6b6055;
      text-decoration: underline;
      cursor: pointer;
    }
    #tomu-auth-links button:disabled { opacity: 0.6; text-decoration: none; cursor: default; }
    #tomu-auth-modal .tomu-field input {
      width: 100%;
      padding: 14px 16px;
      border: 1px solid #ddd5c8;
      border-radius: 12px;
      background: #fff;
      font-family: 'Noto Sans JP', sans-serif;
      font-size: 16px; /* 16px 未満だと iPhone が入力時に拡大する */
      font-weight: 300;
      color: #1a1612;
      outline: none;
      transition: border-color .2s;
      box-sizing: border-box;
    }
    #tomu-auth-modal .tomu-field input:focus { border-color: #b87333; }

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

    /* 保存データの全削除 */
    #tomu-badge-delete, #tomu-overlay-delete {
      display: block;
      width: 100%;
      min-height: 44px;
      margin: 6px 0 0;
      padding: 0 8px;
      background: none;
      border: none;
      font-family: inherit;
      font-size: 12px;
      color: #6b6055;
      text-decoration: underline;
      cursor: pointer;
    }
    #tomu-overlay-delete { margin-top: 16px; }
    #tomu-overlay-delete[hidden] { display: none; }
    #tomu-delete-overlay {
      position: fixed;
      inset: 0;
      z-index: 10001;
      display: flex;
      padding: 16px;
      overflow-y: auto;
      background: rgba(26,22,18,0.72);
      font-family: 'Noto Sans JP', sans-serif;
      letter-spacing: normal;
    }
    #tomu-delete-overlay[hidden] { display: none; }
    #tomu-delete-modal {
      width: 100%;
      max-width: 420px;
      margin: auto;
      padding: 28px 24px;
      background: #f7f3ee;
      border-radius: 16px;
      box-sizing: border-box;
      text-align: left;
      font-size: 14px;
      line-height: 1.7;
      color: #1a1612;
    }
    #tomu-delete-modal h2 { margin: 0 0 12px; font-family: inherit; font-size: 18px; font-weight: 500; line-height: 1.5; color: #1a1612; }
    #tomu-delete-modal p { margin: 0 0 12px; font-size: 14px; color: #1a1612; }
    #tomu-delete-modal ul { margin: 0 0 12px; padding-left: 1.3em; list-style: disc; }
    #tomu-delete-modal li { margin: 0; font-size: 14px; color: #1a1612; }
    #tomu-delete-email { font-weight: 500; overflow-wrap: anywhere; }
    #tomu-delete-modal label {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 44px;
      margin: 0;
      font-size: 14px;
      letter-spacing: normal;
      text-transform: none;
      color: #1a1612;
      cursor: pointer;
    }
    #tomu-delete-check { width: 20px; height: 20px; margin: 0; flex-shrink: 0; accent-color: #c0392b; }
    #tomu-delete-msg { margin: 8px 0 0; color: #c0392b; }
    #tomu-delete-msg:empty { display: none; }
    #tomu-delete-actions { display: flex; gap: 10px; margin-top: 12px; }
    #tomu-delete-actions button {
      flex: 1;
      min-height: 48px;
      margin: 0;
      padding: 0 8px;
      border-radius: 10px;
      font-family: inherit;
      font-size: 14px;
      cursor: pointer;
    }
    #tomu-delete-cancel { background: #fff; border: 1px solid #ddd5c8; color: #1a1612; }
    #tomu-delete-run { background: #c0392b; border: 1px solid #c0392b; color: #fff; }
    #tomu-delete-run:disabled { opacity: 0.4; cursor: not-allowed; }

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
    <div id="tomu-auth-modal" role="dialog" aria-modal="true" aria-labelledby="tomu-modal-title">
      <div class="tomu-modal-logo">とむ<span>SYSTEM</span></div>
      <h2 id="tomu-modal-title"></h2>
      <p class="tomu-modal-sub" id="tomu-modal-sub"></p>
      <form id="tomu-auth-form" novalidate>
        <div class="tomu-field" data-step="email">
          <label for="tomu-email-input">メールアドレス</label>
          <input type="email" id="tomu-email-input" placeholder="you@example.com" autocomplete="email" />
        </div>
        <div class="tomu-field" data-step="code" hidden>
          <label for="tomu-code-input">6桁のコード</label>
          <input type="text" id="tomu-code-input" class="tomu-digits" inputmode="numeric" autocomplete="one-time-code" />
        </div>
        <div class="tomu-field" data-step="pin" hidden>
          <label for="tomu-pin-input">PIN（6桁の数字）</label>
          <input type="password" id="tomu-pin-input" class="tomu-digits" inputmode="numeric" autocomplete="current-password" />
        </div>
        <div class="tomu-field" data-step="setpin" hidden>
          <label for="tomu-newpin-input">新しいPIN（6桁の数字）</label>
          <input type="password" id="tomu-newpin-input" class="tomu-digits" inputmode="numeric" autocomplete="new-password" />
        </div>
        <div class="tomu-field" data-step="setpin" hidden>
          <label for="tomu-newpin2-input">もう一度入力</label>
          <input type="password" id="tomu-newpin2-input" class="tomu-digits" inputmode="numeric" autocomplete="new-password" />
        </div>
        <button type="submit" id="tomu-auth-btn">
          <span class="tomu-btn-text"></span>
          <span class="tomu-btn-loading"><span></span><span></span><span></span></span>
        </button>
      </form>
      <div id="tomu-auth-error" role="alert"></div>
      <div id="tomu-auth-links">
        <button type="button" id="tomu-link-resend" data-step="code">コードを再送信</button>
        <button type="button" id="tomu-link-back" data-step="code">メールアドレスを変える</button>
        <button type="button" id="tomu-link-forgot" data-step="pin">PINを忘れた</button>
        <button type="button" id="tomu-link-switch" data-step="pin">別のメールアドレスを使う</button>
        <button type="button" id="tomu-link-skip" data-step="setpin"></button>
      </div>
      <div id="tomu-pricing-panel">
        <p class="tomu-pricing-title">プランを選んで始める</p>
        <div id="tomu-plan-buttons"></div>
      </div>
      <button type="button" id="tomu-overlay-delete" hidden>保存したデータをすべて削除</button>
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
      <button type="button" id="tomu-badge-delete">保存したデータをすべて削除</button>
    </div>
  `;

  const deleteOverlay = document.createElement('div');
  deleteOverlay.id = 'tomu-delete-overlay';
  deleteOverlay.hidden = true;
  deleteOverlay.innerHTML = `
    <div id="tomu-delete-modal" role="dialog" aria-modal="true" aria-labelledby="tomu-delete-title">
      <h2 id="tomu-delete-title">保存したデータをすべて削除しますか？</h2>
      <div id="tomu-delete-body">
        <p><span id="tomu-delete-email"></span> の次のデータを削除します。<strong>元に戻せません。</strong></p>
        <ul>
          <li>相談や診断などの履歴</li>
          <li>夢日記</li>
          <li>ビジョンボードの文章と画像</li>
          <li>この端末に保存した読書記録</li>
          <li>ログイン用のPINと、登録した端末</li>
        </ul>
        <p>掲示板の投稿は本文を残し、投稿者名を「退会したユーザー」に変えます。</p>
        <p id="tomu-delete-plan-note">プランの契約と支払いは続きます。解約は別にお手続きください。</p>
        <label><input type="checkbox" id="tomu-delete-check">元に戻せないことを確認しました</label>
      </div>
      <p id="tomu-delete-msg" role="alert"></p>
      <div id="tomu-delete-actions">
        <button type="button" id="tomu-delete-cancel">やめる</button>
        <button type="button" id="tomu-delete-run" disabled>削除する</button>
      </div>
    </div>
  `;
  document.body.appendChild(deleteOverlay);

  function setBadgeMenuOpen(open) {
    badge.querySelector('#tomu-badge-menu').hidden = !open;
    badge.querySelector('#tomu-badge-btn').setAttribute('aria-expanded', String(open));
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
    _activeEmail: null, // この画面を使えている人（途中で期限が切れたら、同じ人が入り直すまで画面を残す）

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

    _getDevice() {
      try {
        const d = JSON.parse(localStorage.getItem(DEVICE_KEY));
        return d && d.token && d.email ? d : null;
      } catch (e) { return null; }
    },
    _setDevice(d) { localStorage.setItem(DEVICE_KEY, JSON.stringify(d)); },

    // PIN・コードの送信先（Worker の /api/auth/device/*）
    async _deviceApi(path, body) {
      const headers = { 'Content-Type': 'application/json' };
      const device = this._getDevice();
      if (device) headers['X-Device-Token'] = device.token;
      const res = await fetch(WORKER_URL + 'api/auth/device/' + path, {
        method: 'POST', headers, body: JSON.stringify(body || {}),
      });
      return { status: res.status, data: (await res.json().catch(() => null)) || {} };
    },

    // メールを先に書く（ほかのタブは SID の変化を見て、同じ人かどうかをメールで判断する）
    _setSession(email, sid) {
      this._setEmail(email);
      localStorage.setItem(SID_KEY, sid);
    },

    _onSessionExpired(sid) {
      if (localStorage.getItem(SID_KEY) === sid) localStorage.removeItem(SID_KEY);
      if (this.getSessionId() || overlay.classList.contains('active')) return;
      this.showOverlay();
      showAuthError('ログインの期限が切れました。もう一度ログインしてください。');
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
      // 未ログインで開くときは、この端末に PIN があれば PIN から始める
      if (!this.getSessionId() && !overlay.classList.contains('active')) {
        const device = this._getDevice();
        resetAuthUi();
        setStep(device && device.pin ? 'pin' : 'email');
      }
      overlay.classList.add('active');
      document.body.classList.add('tomu-locked');
      setTimeout(focusStep, 100);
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
      this._activeEmail = null;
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
            this._activeEmail = me.email;
            this.showBadge(me.email, me.plan);
            document.dispatchEvent(new CustomEvent('tomu:unlocked', { detail: { email: me.email, plan: me.plan } }));
            return;
          }
          // ログイン済みだが未課金 or プラン不足 → TOMU_NO_GATE 時はオーバーレイを出さない
          // （ログアウトやデータ削除は解約後も要るので、メニューは出す）
          if (window.TOMU_NO_GATE) {
            this._activeEmail = me.email;
            this.showBadge(me.email, me.plan);
          } else {
            document.getElementById('tomu-overlay-delete').hidden = false;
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
  const $ = (id) => document.getElementById(id);
  let resendTimer = null;
  let step = 'email';       // email → code →（PIN がなければ setpin）/ 登録済みの端末は pin
  let loginEmail = '';      // コードを送ったアドレス
  let resetPin = false;     // メールで確認したあと、PIN を決め直してもらう
  let busy = false;

  const STEPS = {
    email:  { title: 'メールアドレスで\nログイン', button: '確認コードを送信', focus: 'tomu-email-input',
              sub: () => 'ご登録のメールアドレスを入力してください。\n6桁の確認コードをメールでお送りします。' },
    code:   { title: 'コードを入力', button: '確認する', focus: 'tomu-code-input',
              sub: () => loginEmail + ' 宛に6桁のコードを送りました。（有効期限10分）' },
    setpin: { title: 'PINを決める', button: 'このPINにする', focus: 'tomu-newpin-input',
              sub: () => '次からは、この端末ではPINだけでログインできます。' },
    pin:    { title: 'PINでログイン', button: 'ログイン', focus: 'tomu-pin-input',
              sub: () => (TomuAuth._getDevice() || {}).email || '' },
  };

  function setStep(next) {
    step = next;
    $('tomu-modal-title').textContent = STEPS[step].title;
    $('tomu-modal-sub').textContent = STEPS[step].sub();
    document.querySelector('#tomu-auth-btn .tomu-btn-text').textContent = STEPS[step].button;
    document.querySelectorAll('#tomu-auth-modal [data-step]').forEach((el) => { el.hidden = el.dataset.step !== step; });
    ['code', 'pin', 'newpin', 'newpin2'].forEach((n) => { $('tomu-' + n + '-input').value = ''; });
    $('tomu-pricing-panel').classList.remove('visible');
    hideAuthError();
    focusStep();
  }

  function focusStep() {
    if (overlay.classList.contains('active')) $(STEPS[step].focus).focus();
  }

  function showAuthError(text) {
    $('tomu-auth-error').textContent = text;
    $('tomu-auth-error').classList.add('visible');
  }
  function hideAuthError() { $('tomu-auth-error').classList.remove('visible'); }

  function resetAuthUi() {
    clearInterval(resendTimer);
    resetPin = false;
    $('tomu-overlay-delete').hidden = true;
    $('tomu-email-input').value = '';
    setStep('email');
  }

  // メールでの確認に切り替える（PIN を忘れた・3回間違えた・端末の登録が切れた）
  function verifyByEmail(message) {
    const device = TomuAuth._getDevice();
    resetPin = true;
    $('tomu-email-input').value = (device && device.email) || loginEmail;
    setStep('email');
    if (message) showAuthError(message);
  }

  function startResendCooldown(seconds) {
    const btn = $('tomu-link-resend');
    let left = seconds;
    const draw = () => {
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? 'コードを再送信（' + left + '秒後）' : 'コードを再送信';
      if (left-- <= 0) clearInterval(resendTimer);
    };
    clearInterval(resendTimer);
    resendTimer = setInterval(draw, 1000);
    draw();
  }

  function waitText(sec) {
    if (!sec) return 'しばらく';
    if (sec < 60) return sec + '秒ほど';
    if (sec < 3600) return Math.ceil(sec / 60) + '分ほど';
    return Math.ceil(sec / 3600) + '時間ほど';
  }

  function errorText({ status, data }) {
    if (status === 429) return '回数の上限に達しました。' + waitText(data.retryAfterSec) + 'おいてお試しください。';
    switch (data.error) {
      case 'invalid_request': return '入力内容を確認してください。';
      case 'invalid_code': return 'コードが違うか、有効期限が切れています。';
      case 'invalid_pin': return 'PINが違います。あと' + data.attemptsRemaining + '回間違えると、メールでの確認が必要になります。';
      case 'weak_pin': return '推測されやすいPINです。連番やぞろ目などを避けて、別の数字にしてください。';
      case 'send_failed': return 'メールを送信できませんでした。1分ほどおいてもう一度お試しください。';
      default: return '処理できませんでした。しばらくしてからもう一度お試しください。';
    }
  }

  // PIN とコードの欄は、数字だけを6桁まで受け付ける。全角の数字は半角に直し、空白などは取り除く
  const digits = (id) => $(id).value.normalize('NFKC').replace(/\D/g, '').slice(0, 6);
  document.querySelectorAll('#tomu-auth-modal .tomu-digits').forEach((el) => {
    const clean = () => { const v = digits(el.id); if (el.value !== v) el.value = v; };
    // 日本語入力の変換中に書き換えると二重に入るので、確定してから整える
    el.addEventListener('input', (e) => { if (!e.isComposing) clean(); });
    el.addEventListener('compositionend', clean);
  });

  // ログイン完了。使っている途中だった人は、入力中の内容を残すため再読み込みしない
  function finishLogin() {
    if (TomuAuth._activeEmail && TomuAuth._activeEmail === TomuAuth.getEmail()) {
      resetAuthUi();
      TomuAuth.hideOverlay();
      return;
    }
    location.reload();
  }

  async function sendCode() {
    const email = $('tomu-email-input').value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showAuthError('メールアドレスを正しく入力してください。');
      return;
    }
    const r = await TomuAuth._deviceApi('email/start', { email });
    if (r.status !== 200) { showAuthError(errorText(r)); return; }
    loginEmail = email;
    setStep('code');
    startResendCooldown(60);
  }

  async function verifyCode() {
    const code = digits('tomu-code-input');
    if (!/^\d{6}$/.test(code)) { showAuthError('6桁の数字を入力してください。'); return; }
    const r = await TomuAuth._deviceApi('email/verify', { email: loginEmail, code });
    if (r.status !== 200) { showAuthError(errorText(r)); return; }
    const known = TomuAuth._getDevice();
    // 登録済みの端末のときは、トークンは返ってこない（今のものを使い続ける）
    const token = r.data.deviceToken || (known && known.token);
    TomuAuth._setDevice({ token, email: loginEmail, pin: r.data.pinSet });
    TomuAuth._setSession(loginEmail, r.data.sessionToken);
    if (r.data.pinSet && !resetPin) { finishLogin(); return; }
    $('tomu-link-skip').textContent = r.data.pinSet ? '今のPINを使い続ける' : 'あとで決める（次回もメールで確認）';
    setStep('setpin');
  }

  async function savePin() {
    const pin = digits('tomu-newpin-input');
    if (!/^\d{6}$/.test(pin)) { showAuthError('PINは6桁の数字にしてください。'); return; }
    if (pin !== digits('tomu-newpin2-input')) { showAuthError('2回の入力が一致しません。'); return; }
    const r = await TomuAuth._deviceApi('pin', { pin });
    if (r.status === 401) { verifyByEmail('確認から時間がたちました。もう一度メールで確認してください。'); return; }
    if (r.status !== 200) { showAuthError(errorText(r)); return; }
    TomuAuth._setDevice({ ...TomuAuth._getDevice(), pin: true });
    // PIN を変えると全端末がログアウトになるので、この端末は新しい PIN で入り直す
    if (r.data.signedOut) await loginWithPin(pin);
    else finishLogin();
  }

  async function loginWithPin(pin) {
    const r = await TomuAuth._deviceApi('pin/login', { pin });
    if (r.status === 200) {
      TomuAuth._setSession(r.data.user.id, r.data.sessionToken);
      finishLogin();
    } else if (r.data.error === 'email_verification_required') {
      verifyByEmail('この端末のPINは今使えません。メールで確認してください。');
    } else {
      if (step !== 'pin') setStep('pin');
      $('tomu-pin-input').value = '';
      showAuthError(errorText(r));
      focusStep();
    }
  }

  async function submitPin() {
    const pin = digits('tomu-pin-input');
    if (!/^\d{6}$/.test(pin)) { showAuthError('PINは6桁の数字です。'); return; }
    await loginWithPin(pin);
  }

  async function runAuth(action) {
    if (busy) return;
    const btn = $('tomu-auth-btn');
    busy = true;
    btn.classList.add('loading');
    btn.disabled = true;
    hideAuthError();
    try {
      await action();
    } catch (e) {
      showAuthError('通信できませんでした。接続を確認して、もう一度お試しください。');
    }
    busy = false;
    btn.classList.remove('loading');
    btn.disabled = false;
  }

  $('tomu-auth-form').addEventListener('submit', (e) => {
    e.preventDefault();
    runAuth({ email: sendCode, code: verifyCode, setpin: savePin, pin: submitPin }[step]);
  });
  $('tomu-link-resend').addEventListener('click', () => runAuth(async () => {
    const r = await TomuAuth._deviceApi('email/start', { email: loginEmail });
    if (r.status !== 200) { showAuthError(errorText(r)); return; }
    startResendCooldown(60);
  }));
  $('tomu-link-back').addEventListener('click', () => { if (!busy) setStep('email'); });
  $('tomu-link-forgot').addEventListener('click', () => { if (!busy) verifyByEmail(); });
  $('tomu-link-skip').addEventListener('click', () => { if (!busy) finishLogin(); });
  $('tomu-link-switch').addEventListener('click', () => runAuth(async () => {
    // この端末の登録を取り消してから、別のアドレスで始める
    const r = await TomuAuth._deviceApi('device/forget');
    if (r.status !== 200) { showAuthError(errorText(r)); return; }
    localStorage.removeItem(DEVICE_KEY);
    resetAuthUi();
  }));

  // 別のタブでログインしたら、このタブにも反映する。同じ人が使っている途中なら再読み込みしない
  window.addEventListener('storage', (e) => {
    if (e.key !== SID_KEY || !e.newValue) return;
    if (TomuAuth._activeEmail && TomuAuth._activeEmail === localStorage.getItem(STORAGE_KEY)) {
      if (overlay.classList.contains('active')) finishLogin();
    } else {
      location.reload();
    }
  });

  setStep('email');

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

  // ── 保存データの全削除 ──
  const del = (id) => document.getElementById('tomu-delete-' + id);
  let deleteState = 'closed'; // closed → confirm → running → done
  let deleteOpener = null;

  function openDeleteDialog(e) {
    deleteOpener = e.currentTarget;
    setBadgeMenuOpen(false);
    del('email').textContent = TomuAuth.getEmail() || '';
    del('plan-note').hidden = !TomuAuth.getPlan();
    del('check').checked = false;
    del('run').disabled = true;
    del('msg').textContent = '';
    deleteOverlay.hidden = false;
    deleteState = 'confirm';
    del('cancel').focus();
  }

  function closeDeleteDialog() {
    if (deleteState === 'running') return;
    if (deleteState === 'done') { location.reload(); return; }
    deleteOverlay.hidden = true;
    deleteState = 'closed';
    if (deleteOpener && deleteOpener.offsetParent) deleteOpener.focus();
    else badge.querySelector('#tomu-badge-btn').focus();
  }

  async function runDelete() {
    deleteState = 'running';
    del('run').disabled = del('cancel').disabled = del('check').disabled = true;
    del('run').textContent = '削除中…';
    del('msg').textContent = '';
    let error = '';
    try {
      const res = await fetch(WORKER_URL + 'api/account/data', { method: 'DELETE' });
      if (res.status === 401) error = 'ログインの期限が切れています。ログインし直してからお試しください。';
      else if (!res.ok) error = '一部のデータを削除できませんでした。もう一度「削除する」を押してください。';
    } catch (e) {
      error = '通信できませんでした。接続を確認して、もう一度お試しください。';
    }
    del('cancel').disabled = del('check').disabled = false;
    del('run').textContent = '削除する';
    if (error) {
      deleteState = 'confirm';
      del('run').disabled = false;
      del('msg').textContent = error;
      return;
    }
    TomuAuth._clear();
    try { localStorage.removeItem(DEVICE_KEY); localStorage.removeItem('book_log_history'); } catch (e) { /* ignore */ }
    deleteState = 'done';
    del('title').textContent = '削除しました';
    del('body').textContent = '保存したデータを削除し、ログアウトしました。';
    del('run').hidden = true;
    del('cancel').textContent = '閉じる';
    del('cancel').focus();
  }

  badge.querySelector('#tomu-badge-delete').addEventListener('click', openDeleteDialog);
  document.getElementById('tomu-overlay-delete').addEventListener('click', openDeleteDialog);
  del('check').addEventListener('change', () => { del('run').disabled = !del('check').checked; });
  del('cancel').addEventListener('click', closeDeleteDialog);
  del('run').addEventListener('click', runDelete);
  deleteOverlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDeleteDialog();
    if (e.key !== 'Tab') return;
    // 確認画面の外へフォーカスを出さない
    const items = [...deleteOverlay.querySelectorAll('input, button')].filter(x => !x.disabled && !x.hidden && x.offsetParent);
    const edge = e.shiftKey ? items[0] : items[items.length - 1];
    if (document.activeElement === edge) {
      e.preventDefault();
      items[e.shiftKey ? items.length - 1 : 0]?.focus();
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
