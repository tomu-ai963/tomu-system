import { ALLOWED_ORIGINS, jsonRes, htmlRes, escapeHtml } from "../lib/http.js";
import { isAdmin } from "../lib/plan.js";
import { checkAuthRateLimit, getBearer, getSessionEmail } from "../lib/session.js";

// ===== 認証 — マジックリンク + Bearerセッション（tomu-mystic方式） =====
// KVキー（SUBSCRIPTIONS を流用）:
//   auth:link:<uuid> → {"email","redirect"}  TTL 15分・検証時に削除（ワンタイム）
//   session:<uuid>   → {"email","expiry"}    TTL 30日
//   rate:<type>:<id>:<YYYY-MM-DD-HH> → 回数  TTL 1時間
// クロスサイト構成（フロント=github.io / API=workers.dev）のため Cookie ではなく
// Authorization: Bearer <sessionId> でセッションを伝送する。
// 保護ルートはクライアント申告の X-Customer-Email / body.email を信頼せず、
// セッション由来のメールのみを使う。

var MAGIC_LINK_TTL_SECONDS = 15 * 60;

var SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

var DEFAULT_REDIRECT_URL = "https://tomu-ai963.github.io/tomu-system/";

// リダイレクト先を許可originに限定（オープンリダイレクト＋セッション漏洩の防止）
function sanitizeRedirect(raw) {
  try {
    if (!raw) return DEFAULT_REDIRECT_URL;
    var u = new URL(raw);
    if (ALLOWED_ORIGINS.indexOf(u.origin) !== -1) return u.origin + u.pathname;
  } catch (e) { /* ignore */ }
  return DEFAULT_REDIRECT_URL;
}

async function sendMagicLinkEmail(env, to, link) {
  var res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + env.RESEND_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "とむSYSTEM <noreply@tomu-ai.dev>",
      to: [to],
      subject: "とむSYSTEM ログインリンク",
      html: magicLinkEmailHtml(link),
    }),
  });
  if (!res.ok) {
    console.error("マジックリンク送信失敗 (" + to + "): " + (await res.text()));
    throw new Error("メール送信に失敗しました");
  }
}

function magicLinkEmailHtml(link) {
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#f7f3ee;font-family:'Hiragino Sans','Noto Sans JP',sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f3ee;">
    <tr><td align="center" style="padding:40px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
        <tr><td style="padding:0 28px 24px;text-align:center;">
          <p style="margin:0;font-size:15px;letter-spacing:.12em;color:#1a1612;">とむ<span style="color:#b87333;">SYSTEM</span></p>
        </td></tr>
        <tr><td style="padding:0 28px 24px;">
          <div style="background:#ffffff;border:1px solid #ddd5c8;border-radius:14px;padding:28px;text-align:center;">
            <p style="margin:0 0 20px;font-size:14px;line-height:1.9;color:#1a1612;">下のボタンから、とむSYSTEMにログインできます。<br/>このリンクの有効期限は15分・1回限り有効です。</p>
            <a href="${link}" style="display:inline-block;background:#1a1612;color:#f7f3ee;text-decoration:none;font-size:14px;letter-spacing:.08em;padding:14px 32px;border-radius:40px;">ログインする</a>
            <p style="margin:20px 0 0;font-size:11px;line-height:1.8;color:#8a7e72;">このメールに心当たりがない場合は、破棄してください。</p>
          </div>
        </td></tr>
        <tr><td style="padding:4px 28px 0;text-align:center;">
          <p style="margin:0;font-size:10px;letter-spacing:.15em;color:#8a7e72;">© 2026 とむSYSTEM</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
}

function authResultPage(message) {
  return `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<title>とむSYSTEM</title></head>
<body style="margin:0;background:#f7f3ee;color:#1a1612;font-family:'Hiragino Sans','Noto Sans JP',sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;">
  <div style="max-width:420px;padding:2rem;text-align:center;">
    <p style="font-size:14px;letter-spacing:.12em;margin:0 0 1.5rem;">とむ<span style="color:#b87333;">SYSTEM</span></p>
    <p style="font-size:14px;line-height:1.9;color:#c0392b;">${escapeHtml(message)}</p>
    <p style="margin-top:2rem;"><a href="${DEFAULT_REDIRECT_URL}" style="color:#b87333;font-size:13px;">トップへ戻る</a></p>
  </div>
</body></html>`;
}

// POST /api/auth/request-link { email, redirect }
export async function handleAuthRequestLink(request, env, corsH) {
  if (!env.RESEND_API_KEY) {
    console.error("RESEND_API_KEY が未設定のため認証を実行できません");
    return jsonRes({ error: "auth_not_configured" }, 500, corsH);
  }
  var body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonRes({ error: "Invalid JSON" }, 400, corsH);
  }
  var email = (typeof body.email === "string" ? body.email : "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonRes({ error: "invalid_email" }, 400, corsH);
  }
  var ip = request.headers.get("CF-Connecting-IP") || "";
  if (!(await checkAuthRateLimit(env, "magic", email)) ||
      !(await checkAuthRateLimit(env, "magicip", ip))) {
    return jsonRes({ error: "rate_limited" }, 429, corsH);
  }
  var token = crypto.randomUUID();
  await env.SUBSCRIPTIONS.put("auth:link:" + token, JSON.stringify({
    email: email,
    redirect: sanitizeRedirect(body.redirect),
  }), { expirationTtl: MAGIC_LINK_TTL_SECONDS });
  var link = new URL(request.url).origin + "/api/auth/verify?token=" + encodeURIComponent(token);
  try {
    await sendMagicLinkEmail(env, email, link);
  } catch (e) {
    return jsonRes({ error: "send_failed" }, 502, corsH);
  }
  // 登録有無に関わらず success を返す（メールアドレスの存在を漏らさない）
  return jsonRes({ success: true }, 200, corsH);
}

// GET /api/auth/verify?token=xxx → セッション発行 & 元のページへリダイレクト
export async function handleAuthVerify(request, env) {
  var token = new URL(request.url).searchParams.get("token") || "";
  if (!/^[0-9a-f-]{36}$/.test(token)) {
    return htmlRes(authResultPage("リンクが無効です。お手数ですが、もう一度ログインしてください。"));
  }
  var key = "auth:link:" + token;
  var raw = await env.SUBSCRIPTIONS.get(key);
  if (!raw) {
    return htmlRes(authResultPage("リンクが無効か、有効期限（15分）が切れています。お手数ですが、もう一度ログインしてください。"));
  }
  await env.SUBSCRIPTIONS.delete(key); // ワンタイム使用
  var data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return htmlRes(authResultPage("エラーが発生しました。もう一度ログインしてください。"));
  }
  var sessionId = crypto.randomUUID();
  await env.SUBSCRIPTIONS.put("session:" + sessionId, JSON.stringify({
    email: data.email,
    expiry: Date.now() + SESSION_TTL_SECONDS * 1000,
  }), { expirationTtl: SESSION_TTL_SECONDS });
  var dest = sanitizeRedirect(data.redirect) + "#tomu_sid=" + encodeURIComponent(sessionId);
  return new Response(null, { status: 302, headers: { "Location": dest } });
}

// GET /api/auth/me（Bearer）→ ログイン状態とプラン
export async function handleAuthMe(request, env, corsH) {
  var meEmail = await getSessionEmail(request, env);
  if (!meEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var mePlan = await env.SUBSCRIPTIONS.get(meEmail);
  return jsonRes({ email: meEmail, plan: mePlan || null, admin: isAdmin(meEmail) }, 200, corsH);
}

// POST /api/auth/logout（Bearer）→ セッション削除
export async function handleAuthLogout(request, env, corsH) {
  var sessionId = getBearer(request);
  if (sessionId) {
    try { await env.SUBSCRIPTIONS.delete("session:" + sessionId); } catch (e) { /* ignore */ }
  }
  return jsonRes({ success: true }, 200, corsH);
}
