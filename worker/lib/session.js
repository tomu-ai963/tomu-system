import { getPinSessionEmail } from "./pin-auth.js";

var AUTH_RATE_LIMITS = { magic: 5, magicip: 20, oauthreg: 10, oauthauth: 20 };

function rateBucket() {
  // "2026-07-02T07:23:45.000Z" → "2026-07-02-07"（UTC時単位のバケット）
  return new Date().toISOString().slice(0, 13).replace("T", "-");
}

export async function checkAuthRateLimit(env, type, identifier) {
  var limit = AUTH_RATE_LIMITS[type];
  if (!limit || !identifier) return true;
  var key = "rate:" + type + ":" + identifier + ":" + rateBucket();
  try {
    var current = parseInt(await env.SUBSCRIPTIONS.get(key), 10) || 0;
    if (current >= limit) return false;
    await env.SUBSCRIPTIONS.put(key, String(current + 1), { expirationTtl: 3600 });
    return true;
  } catch (e) {
    return true; // KV障害時は可用性優先で通過
  }
}

export function getBearer(request) {
  var auth = request.headers.get("Authorization") || "";
  var m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

// PIN ログインで発行したセッション（D1）は wsb_ で始まる。それ以外はログインリンクのセッション（KV）
export function isPinSession(sessionId) {
  return /^wsb_/.test(sessionId || "");
}

// Bearerセッション → 認証済みメール（小文字）。無効なら null。
export async function getSessionEmail(request, env) {
  var sessionId = getBearer(request);
  if (!sessionId) return null;
  try {
    if (isPinSession(sessionId)) return await getPinSessionEmail(request, env);
    var raw = await env.SUBSCRIPTIONS.get("session:" + sessionId);
    if (!raw) return null;
    var session = JSON.parse(raw);
    if (session.expiry && session.expiry < Date.now()) {
      await env.SUBSCRIPTIONS.delete("session:" + sessionId);
      return null;
    }
    return session.email || null;
  } catch (e) {
    return null;
  }
}
