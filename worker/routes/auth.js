import { Hono } from "hono";
import { ALLOWED_ORIGINS, jsonRes, htmlRes, escapeHtml } from "../lib/http.js";
import { isAdmin } from "../lib/plan.js";
import { buildDeviceAuth, revokePinSession } from "../lib/pin-auth.js";
import { checkAuthRateLimit, getBearer, getSessionEmail, isPinSession } from "../lib/session.js";

// ===== 認証 — PIN + 登録済みの端末（/api/auth/device/*） =====
//   はじめての端末: メールの6桁コード → 端末を登録 → PIN を決める
//   登録済みの端末: PIN だけ。3回続けて間違えると、メールコードが通るまで PIN は使えない
// 仕組みは @tomu-ai/workers-auth の device-auth。設定は worker/lib/pin-auth.js。
export async function handleDeviceAuth(request, env, corsH) {
  var sendFailed = false;
  var device;
  try {
    if (!env.AUTH_DB || !env.RESEND_API_KEY) throw new Error("AUTH_DB か RESEND_API_KEY が未設定です");
    device = buildDeviceAuth(env, function (email, code) {
      return sendMail(env, email, "とむSYSTEM ログインコード", loginCodeEmailHtml(code));
    }, function (e) {
      sendFailed = true;
      console.error("ログインコードを送信できませんでした:", e.message);
    });
  } catch (e) {
    console.error("PIN ログインの設定に問題があります:", e.message);
    return jsonRes({ error: "auth_not_configured" }, 500, corsH);
  }
  var res;
  try {
    res = await new Hono().route("/api/auth/device", device.routes())
      .onError(function (e) { throw e; }).fetch(request, env);
  } catch (e) {
    console.error("PIN ログインの処理に失敗しました:", e.message);
    return jsonRes({ error: "auth_failed" }, 500, corsH);
  }
  // SDK は送信の失敗を伝えないので、届かないコードを待たせないようここで知らせる
  if (sendFailed) return jsonRes({ error: "send_failed" }, 502, corsH);
  var headers = new Headers(res.headers);
  Object.keys(corsH).forEach(function (k) { headers.set(k, corsH[k]); });
  return new Response(res.body, { status: res.status, headers: headers });
}

// ===== 旧方式 — マジックリンク + Bearerセッション（tomu-mystic方式） =====
// 画面は PIN 方式に切り替え済み。発行済みのリンクと、古い画面を開いたままの人のために残している。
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

async function sendMail(env, to, subject, html) {
  var res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + env.RESEND_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "とむSYSTEM <noreply@tomu-ai.dev>",
      to: [to],
      subject: subject,
      html: html,
    }),
  });
  if (!res.ok) {
    // 宛先や応答の本文は記録しない
    throw new Error("Resend " + res.status);
  }
}

function magicLinkEmailHtml(link) {
  return emailHtml(`
            <p style="margin:0 0 20px;font-size:14px;line-height:1.9;color:#1a1612;">下のボタンから、とむSYSTEMにログインできます。<br/>このリンクの有効期限は15分・1回限り有効です。</p>
            <a href="${link}" style="display:inline-block;background:#1a1612;color:#f7f3ee;text-decoration:none;font-size:14px;letter-spacing:.08em;padding:14px 32px;border-radius:40px;">ログインする</a>`);
}

function loginCodeEmailHtml(code) {
  return emailHtml(`
            <p style="margin:0 0 20px;font-size:14px;line-height:1.9;color:#1a1612;">とむSYSTEMのログインコードです。<br/>10分間使えます。ほかの人には教えないでください。</p>
            <p style="margin:0;font-size:32px;font-weight:bold;letter-spacing:.2em;color:#1a1612;">${code}</p>`);
}

function emailHtml(content) {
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
          <div style="background:#ffffff;border:1px solid #ddd5c8;border-radius:14px;padding:28px;text-align:center;">${content}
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
    await sendMail(env, email, "とむSYSTEM ログインリンク", magicLinkEmailHtml(link));
  } catch (e) {
    console.error("マジックリンクを送信できませんでした:", e.message);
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
    try {
      if (isPinSession(sessionId)) await revokePinSession(request, env);
      else await env.SUBSCRIPTIONS.delete("session:" + sessionId);
    } catch (e) { /* ignore */ }
  }
  return jsonRes({ success: true }, 200, corsH);
}
