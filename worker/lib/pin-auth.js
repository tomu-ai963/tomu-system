// PIN ログインの土台（@tomu-ai/workers-auth）。D1（AUTH_DB）と secret（DEVICE_AUTH_SECRET）を使う。
// フロント（github.io）と API（workers.dev）でサイトが違い Cookie が届かないため、
// セッションと端末のトークンは JSON で返し、Authorization / X-Device-Token で受け取る（transport: "response"）。
// 利用者の ID は、ほかの保存データと同じくメールアドレス（小文字）。
import { createAuth } from "@tomu-ai/workers-auth";
import { d1DeviceAuthStore, deviceAuth, deviceBoundSessionStore } from "@tomu-ai/workers-auth/device-auth";
import { readBearerSession, revokeBearerSession, sessionBearer } from "@tomu-ai/workers-auth/session-bearer";
import { d1SessionStore } from "@tomu-ai/workers-auth/store/d1";

function stores(env) {
  var devices = d1DeviceAuthStore(env.AUTH_DB);
  // 端末の登録を取り消すと、その端末のセッションもすぐ使えなくなる
  return { devices: devices, sessions: deviceBoundSessionStore(d1SessionStore(env.AUTH_DB), devices) };
}

export function buildDeviceAuth(env, sendCode, onSendError) {
  var s = stores(env);
  return deviceAuth({
    auth: createAuth({
      providers: [sessionBearer({ store: s.sessions })],
      store: s.sessions,
      // 失敗と制限だけを残す。アドレスは書かない
      onEvent: function (event) {
        if (/failed|locked|rate_limited/.test(event.type)) console.warn("auth: " + event.type);
      },
    }),
    store: s.devices,
    transport: "response",
    secret: env.DEVICE_AUTH_SECRET,
    sendCode: sendCode,
    onSendError: onSendError,
    // PIN を変えたら、ほかの端末と全セッションを無効にする（端末をなくしたときの立て直し）
    pin: { revokeOtherDevicesOnChange: true },
  });
}

// PIN ログインのセッション → メール。無効なら null
export async function getPinSessionEmail(request, env) {
  if (!env.AUTH_DB) return null;
  var session = await readBearerSession(stores(env).sessions, request);
  return session ? session.userId : null;
}

export async function revokePinSession(request, env) {
  if (env.AUTH_DB) await revokeBearerSession(stores(env).sessions, request);
}

// 本人のログイン情報（PIN・端末・セッション）をすべて消す。
// auth_rate_limits はハッシュと端末 ID だけの記録で、消すと回数制限を戻せてしまうため期限切れに任せる
export async function deletePinAuthData(email, env) {
  if (!env.AUTH_DB) return;
  await env.AUTH_DB.batch([
    ["auth_sessions", "user_id"],
    ["auth_trusted_devices", "account_id"],
    ["auth_credentials", "account_id"],
    ["auth_login_guards", "account_id"],
    ["auth_email_codes", "email"],
  ].map(function (t) {
    return env.AUTH_DB.prepare("DELETE FROM " + t[0] + " WHERE " + t[1] + " = ?1").bind(email);
  }));
}

// 1日1回の掃除（期限の切れたセッション・コード・端末と、1日たった回数制限の記録）
export async function cleanUpPinAuth(env) {
  var s = stores(env);
  await Promise.all([s.sessions.cleanup(), s.devices.cleanup()]);
}
