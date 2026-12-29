var LEGAL_NAV_LOGO = `<nav>
  <a href="https://tomu-ai963.github.io/tomu-system/" class="nav-logo">とむ<span>SYSTEM</span></a>
</nav>`;

var LEGAL_STYLE = `<style>
:root {
  --ink: #1a1612;
  --paper: #f7f3ee;
  --warm: #f0e8dc;
  --accent: #b87333;
  --accent2: #7a9e7e;
  --muted: #8a7e72;
  --border: #ddd5c8;
  --surface: #ffffff;
}
*, *::before, *::after { margin:0; padding:0; box-sizing:border-box; }
html { scroll-behavior: smooth; }
body {
  background: var(--paper);
  color: var(--ink);
  font-family: 'Noto Sans JP', sans-serif;
  font-weight: 300;
  line-height: 1.8;
  min-height: 100vh;
}
nav {
  position: fixed;
  top: 0; left: 0; right: 0;
  z-index: 100;
  padding: 20px 48px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: rgba(247,243,238,0.88);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--border);
}
.nav-logo {
  font-family: 'Cormorant Garamond', serif;
  font-size: 1.25rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  color: var(--ink);
  text-decoration: none;
}
.nav-logo span { color: var(--accent); }
@media(max-width:640px){ nav { padding: 16px 20px; } }
main {
  max-width: 760px;
  margin: 0 auto;
  padding: 120px 1.5rem 5rem;
}
h1 {
  font-family: 'Cormorant Garamond', serif;
  font-size: 2rem;
  font-weight: 600;
  color: var(--ink);
  letter-spacing: 0.06em;
  margin-bottom: 2rem;
  padding-bottom: 1rem;
  border-bottom: 2px solid var(--accent);
}
h2 {
  font-family: 'Cormorant Garamond', serif;
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--ink);
  letter-spacing: 0.04em;
  margin: 2.5rem 0 0.75rem;
}
p { margin-bottom: 1rem; font-size: 0.875rem; }
ul { margin: 0.5rem 0 1rem 1.4rem; font-size: 0.875rem; }
ul li { padding: 0.15rem 0; }
table {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 3rem;
  font-size: 0.875rem;
}
th, td {
  padding: 1rem 1.2rem;
  text-align: left;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
th {
  width: 34%;
  background: var(--warm);
  font-weight: 400;
  color: var(--muted);
  letter-spacing: 0.04em;
}
td { background: var(--surface); }
.price-list { margin: 0; padding: 0; list-style: none; }
.price-list li { padding: 0.25rem 0; display: flex; align-items: baseline; gap: 0.6rem; }
.price-badge {
  display: inline-block;
  background: var(--accent);
  color: var(--paper);
  font-size: 0.65rem;
  padding: 0.1rem 0.55rem;
  border-radius: 3px;
  letter-spacing: 0.06em;
  white-space: nowrap;
}
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  color: var(--accent);
  text-decoration: none;
  font-size: 0.85rem;
  letter-spacing: 0.04em;
  border-bottom: 1px solid transparent;
  transition: border-color .2s;
}
.back-link:hover { border-color: var(--accent); }
.effective-date {
  font-size: 0.8rem;
  color: var(--muted);
  margin-bottom: 2.5rem;
}
footer {
  background: var(--ink);
  border-top: 1px solid rgba(255,255,255,.06);
  padding: 40px 48px;
  text-align: center;
}
.footer-copy {
  font-size: 0.65rem;
  color: rgba(247,243,238,.25);
  letter-spacing: 0.15em;
  text-transform: uppercase;
}
@media(max-width:640px){
  main { padding-top: 90px; }
  footer { padding: 32px 20px; }
  th { width: 40%; }
}
</style>`;

var LEGAL_HEAD_LINKS = `<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,600;1,300;1,400&family=Noto+Sans+JP:wght@200;300;400;500&display=swap" rel="stylesheet"/>`;

export var TOKUSHOHO_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>特定商取引法に基づく表記 — とむSYSTEM</title>
${LEGAL_HEAD_LINKS}
${LEGAL_STYLE}
</head>
<body>
${LEGAL_NAV_LOGO}
<main>
  <h1>特定商取引法に基づく表記</h1>
  <table>
    <tr>
      <th>運営者・運営責任者</th>
      <td>藤山　博史</td>
    </tr>
    <tr>
      <th>所在地・電話番号</th>
      <td>請求があった場合には速やかに開示いたします</td>
    </tr>
    <tr>
      <th>メールアドレス</th>
      <td>Inverted.triangle.leef@gmail.com</td>
    </tr>
    <tr>
      <th>販売価格</th>
      <td>
        <ul class="price-list">
          <li><span class="price-badge">ライト</span>月額 480円（税込）</li>
          <li><span class="price-badge">スタンダード</span>月額 980円（税込）</li>
          <li><span class="price-badge">フル</span>月額 1,480円（税込）</li>
        </ul>
      </td>
    </tr>
    <tr>
      <th>支払方法</th>
      <td>クレジットカード（Stripe決済）</td>
    </tr>
    <tr>
      <th>サービス提供時期</th>
      <td>決済完了後即時</td>
    </tr>
    <tr>
      <th>返金・キャンセル</th>
      <td>月途中のキャンセルによる返金は行いません</td>
    </tr>
  </table>
  <a href="https://tomu-ai963.github.io/tomu-system/" class="back-link">← トップページに戻る</a>
</main>
<footer>
  <div class="footer-copy">© 2026 とむSYSTEM. All rights reserved.</div>
</footer>
</body>
</html>`;

export var PRIVACY_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>プライバシーポリシー — とむSYSTEM</title>
${LEGAL_HEAD_LINKS}
${LEGAL_STYLE}
</head>
<body>
${LEGAL_NAV_LOGO}
<main>
  <h1>プライバシーポリシー</h1>
  <p class="effective-date">制定日：2026年1月1日／最終改定日：2026年12月29日</p>

  <p>とむSYSTEM（以下「本サービス」）は、ユーザーの個人情報の取り扱いについて以下のとおり定めます。</p>

  <h2>1. 収集する個人情報</h2>
  <p>本サービスは、以下の情報を収集する場合があります。</p>
  <ul>
    <li>メールアドレス（ログイン・サブスクリプション管理・お問い合わせ時）</li>
    <li>ログインに使う情報（PIN、登録した端末の識別情報。PINは元の数字に戻せない形に変換して保存します）</li>
    <li>決済関連情報（Stripe社を通じた処理。カード番号等はStripe社が管理し、本サービスは保持しません）</li>
    <li>サービス利用状況（AI機能の利用回数・プラン情報）</li>
    <li>各アプリに入力・保存された内容（相談の履歴、夢日記、ビジョンボードの文章と画像、掲示板への投稿など）</li>
  </ul>

  <h2>2. 利用目的</h2>
  <p>収集した個人情報は、以下の目的で利用します。</p>
  <ul>
    <li>本サービスの提供・運営・改善</li>
    <li>サブスクリプションプランの管理</li>
    <li>利用制限・不正利用の検知</li>
    <li>お問い合わせへの対応</li>
    <li>重要なお知らせの送信</li>
  </ul>

  <h2>3. 第三者への提供</h2>
  <p>本サービスは、以下の場合を除き、個人情報を第三者に提供しません。</p>
  <ul>
    <li>法令に基づき開示が必要な場合</li>
    <li>ユーザーの同意がある場合</li>
  </ul>
  <p>なお、本サービスは以下の外部サービスを利用しています。</p>
  <ul>
    <li>Stripe, Inc.（決済処理）</li>
    <li>Anthropic, PBC（AI機能）</li>
    <li>OpenAI（画像生成。ヘアシミュレーターの写真と、ビジョンボードの画像生成の指示文を送信します）</li>
    <li>Supabase, Inc.（アプリの利用履歴の保存）</li>
    <li>Cloudflare, Inc.（インフラ・ホスティング、データの保存）</li>
    <li>Resend（ログイン用メールの送信）</li>
    <li>Google LLC（フォント配信）</li>
  </ul>
  <p>AI機能（OpenAIによる画像生成を除く）に入力された内容（文章・画像）とAIの回答は、回答の生成のためAnthropic, PBCに送信され、同社のシステムに最長30日間保持されたのち削除されます。ただし、同社の利用規約違反の疑いがあると判定された場合や、法令上必要な場合などは、これより長く（規約違反の疑いの場合は最長2年間）保持されることがあります。</p>

  <h2>4. Cookie・アクセス解析</h2>
  <p>本サービスのページはGoogleフォント等のCDNを利用しており、これらのサービスがCookieを設定する場合があります。本サービス独自のアクセス解析ツールは現時点では導入していません。</p>

  <h2>5. 個人情報の管理</h2>
  <p>収集した個人情報は、Cloudflare（Workers KV・D1・R2）およびSupabaseのデータベースにて管理し、適切なアクセス制御を実施しています。アプリの利用履歴はSupabaseに、その他の情報は主にCloudflareに保存されます。削除のご依頼をいただいた場合は、速やかに対応します。</p>
  <p>各アプリに保存したデータは、ログイン中メニューの「保存したデータをすべて削除」からいつでも削除できます（掲示板の投稿は本文を残し、投稿者の情報のみ削除します）。プランの解約だけでは、保存したデータは削除されません。</p>

  <h2>6. ポリシーの変更</h2>
  <p>本ポリシーの内容は、法令の改正やサービス変更に応じて予告なく変更する場合があります。変更後の内容は、本ページに掲載した時点から効力を生じます。</p>

  <h2>7. お問い合わせ</h2>
  <p>個人情報の取り扱いに関するお問い合わせは、下記メールアドレスまでご連絡ください。</p>
  <p>Inverted.triangle.leef@gmail.com</p>

  <a href="https://tomu-ai963.github.io/tomu-system/" class="back-link" style="margin-top:2rem;">← トップページに戻る</a>
</main>
<footer>
  <div class="footer-copy">© 2026 とむSYSTEM. All rights reserved.</div>
</footer>
</body>
</html>`;
