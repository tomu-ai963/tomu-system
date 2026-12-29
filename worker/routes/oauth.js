import { jsonRes, htmlRes, escapeHtml } from "../lib/http.js";
import { timingSafeEqual, mcpTokenFingerprint, mcpFingerprintMatches } from "../lib/mcp-token.js";
import { checkAuthRateLimit } from "../lib/session.js";

// ===== OAuth2 / PKCE (Claude.ai Webコネクタ向け、既存の ?token= 認証と並存) =====

export function oauthIssuer(request) {
  return new URL(request.url).origin;
}

function randomToken(bytes) {
  var arr = new Uint8Array(bytes || 32);
  crypto.getRandomValues(arr);
  return Array.from(arr).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}

async function sha256Base64Url(input) {
  var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  var bytes = new Uint8Array(digest);
  var bin = "";
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function oauthGetJson(env, key) {
  var raw = await env.SUBSCRIPTIONS.get(key);
  return raw ? JSON.parse(raw) : null;
}

export function handleOauthMetadata(request, env, corsH) {
  var issuer = oauthIssuer(request);
  return jsonRes({
    issuer: issuer,
    authorization_endpoint: issuer + "/oauth/authorize",
    token_endpoint: issuer + "/oauth/token",
    registration_endpoint: issuer + "/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    scopes_supported: ["mcp"],
  }, 200, corsH);
}

export function handleOauthProtectedResource(request, env, corsH) {
  var issuer = oauthIssuer(request);
  return jsonRes({
    resource: issuer + "/mcp",
    authorization_servers: [issuer],
  }, 200, corsH);
}

// 認可コードの送り先。https と loopback のみ許可し、平文 http や javascript:/data: を弾く
function isAllowedRedirectUri(raw) {
  if (typeof raw !== "string" || raw.length > 512) return false;
  var u;
  try { u = new URL(raw); } catch (e) { return false; }
  if (u.hash) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" &&
    (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]");
}

export async function handleOauthRegister(request, env, corsH) {
  // 未認証で叩けるので IP 単位で登録数を絞る（KV への無制限書き込み防止）
  if (!(await checkAuthRateLimit(env, "oauthreg", request.headers.get("CF-Connecting-IP") || ""))) {
    return jsonRes({ error: "rate_limited" }, 429, corsH);
  }

  var body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonRes({ error: "invalid_client_metadata", error_description: "Invalid JSON" }, 400, corsH);
  }

  var redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : [];
  if (redirectUris.length === 0 || redirectUris.length > 5) {
    return jsonRes({ error: "invalid_redirect_uri", error_description: "redirect_uris is required (max 5)" }, 400, corsH);
  }
  if (!redirectUris.every(isAllowedRedirectUri)) {
    return jsonRes({ error: "invalid_redirect_uri", error_description: "redirect_uri must be https or loopback, without fragment" }, 400, corsH);
  }

  var clientId = randomToken(16);
  var client = {
    client_id: clientId,
    client_name: body.client_name || "MCP Client",
    redirect_uris: redirectUris,
    created_at: Date.now(),
  };
  await env.SUBSCRIPTIONS.put("oauth:client:" + clientId, JSON.stringify(client), { expirationTtl: 60 * 60 * 24 * 365 });

  return jsonRes({
    client_id: clientId,
    client_name: client.client_name,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }, 201, corsH);
}

var OAUTH_PARAM_KEYS = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "response_type", "scope"];

function oauthAuthorizeForm(params, error, client) {
  var hidden = OAUTH_PARAM_KEYS.map(function (k) {
    return params[k] ? '<input type="hidden" name="' + k + '" value="' + escapeHtml(params[k]) + '">' : "";
  }).join("\n");
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>とむSYSTEM - 連携の許可</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f7f5f2;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;}
.card{background:#fff;border-radius:16px;padding:32px;max-width:380px;width:90%;box-shadow:0 4px 24px rgba(0,0,0,.08);}
h1{font-size:18px;margin:0 0 8px;}
p{font-size:14px;color:#555;line-height:1.6;}
input[type=password]{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #ddd;border-radius:8px;font-size:14px;margin:12px 0;}
button{width:100%;padding:12px;border:none;border-radius:8px;background:#2d2a26;color:#fff;font-size:15px;cursor:pointer;}
.err{color:#c0392b;font-size:13px;}
.meta{font-size:13px;color:#333;background:#f2efe9;border-radius:8px;padding:8px 10px;word-break:break-all;}
</style></head><body>
<div class="card">
<h1>とむSYSTEM への連携を許可しますか?</h1>
<p><strong>${escapeHtml((client && client.client_name) || "不明なクライアント")}</strong> が、あなたのとむSYSTEMへの接続をリクエストしています。</p>
<p class="meta">認可コードの送信先: <code>${escapeHtml((function () { try { return new URL(params.redirect_uri).origin; } catch (e) { return params.redirect_uri || "(不明)"; } })())}</code></p>
<p>心当たりのないアプリ名・送信先であれば、<strong>トークンを入力せずにこのページを閉じてください。</strong>入力するとこのアプリにあなたのとむSYSTEMへのアクセスを許可することになります。</p>
${error ? '<p class="err">' + escapeHtml(error) + '</p>' : ""}
<form method="POST">
${hidden}
<input type="password" name="mcp_token" placeholder="アクセストークン" required autofocus>
<button type="submit">許可する</button>
</form>
</div>
</body></html>`;
}

export async function handleOauthAuthorize(request, env) {
  var url = new URL(request.url);
  var isPost = request.method === "POST";
  var params = {};
  var enteredToken = "";

  if (isPost) {
    var form = await request.formData();
    OAUTH_PARAM_KEYS.forEach(function (k) { params[k] = form.get(k) || ""; });
    enteredToken = form.get("mcp_token") || "";
  } else {
    OAUTH_PARAM_KEYS.forEach(function (k) { params[k] = url.searchParams.get(k) || ""; });
  }

  if (params.response_type && params.response_type !== "code") {
    return jsonRes({ error: "unsupported_response_type" }, 400, {});
  }
  if (!params.client_id || !params.redirect_uri) {
    return jsonRes({ error: "invalid_request", error_description: "client_id and redirect_uri are required" }, 400, {});
  }

  var client = await oauthGetJson(env, "oauth:client:" + params.client_id);
  if (!client || client.redirect_uris.indexOf(params.redirect_uri) === -1) {
    return jsonRes({ error: "invalid_client", error_description: "Unknown client_id or redirect_uri" }, 400, {});
  }

  // メタデータで S256 のみ広告しているので、plain や PKCE 無しへの格下げを拒否する
  if (!params.code_challenge || params.code_challenge_method !== "S256") {
    return jsonRes({ error: "invalid_request", error_description: "code_challenge with code_challenge_method=S256 is required" }, 400, {});
  }

  if (!isPost) {
    return htmlRes(oauthAuthorizeForm(params, null, client));
  }

  // 同意画面は MCP_TOKEN を外部から試せる唯一の口なので、IP 単位で試行を絞る
  if (!(await checkAuthRateLimit(env, "oauthauth", request.headers.get("CF-Connecting-IP") || ""))) {
    return htmlRes(oauthAuthorizeForm(params, "試行回数が上限に達しました。しばらく待ってからやり直してください。", client));
  }

  if (!env.MCP_TOKEN || !timingSafeEqual(enteredToken, env.MCP_TOKEN)) {
    return htmlRes(oauthAuthorizeForm(params, "トークンが正しくありません。もう一度お試しください。", client));
  }

  var code = randomToken(32);
  await env.SUBSCRIPTIONS.put("oauth:code:" + code, JSON.stringify({
    client_id: params.client_id,
    redirect_uri: params.redirect_uri,
    code_challenge: params.code_challenge,
    code_challenge_method: "S256",
  }), { expirationTtl: 600 });

  var redirect = new URL(params.redirect_uri);
  redirect.searchParams.set("code", code);
  if (params.state) redirect.searchParams.set("state", params.state);
  return new Response(null, { status: 302, headers: { "Location": redirect.toString() } });
}

var OAUTH_ACCESS_TTL = 60 * 60 * 24 * 90;

var OAUTH_REFRESH_TTL = 60 * 60 * 24 * 365;

async function oauthIssueTokens(env, clientId) {
  // MCP_TOKEN 未設定のまま発行すると mcp_fp が空のレコードができるので、その手前で止める
  var fp = await mcpTokenFingerprint(env);
  if (!fp) return null;
  var accessToken = randomToken(32);
  var refreshToken = randomToken(32);
  var rec = JSON.stringify({ client_id: clientId, issued_at: Date.now(), mcp_fp: fp });
  await env.SUBSCRIPTIONS.put("oauth:token:" + accessToken, rec, { expirationTtl: OAUTH_ACCESS_TTL });
  await env.SUBSCRIPTIONS.put("oauth:refresh:" + refreshToken, rec, { expirationTtl: OAUTH_REFRESH_TTL });
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: OAUTH_ACCESS_TTL,
    refresh_token: refreshToken,
    scope: "mcp",
  };
}

export async function handleOauthToken(request, env, corsH) {
  var contentType = request.headers.get("Content-Type") || "";
  var data = {};
  try {
    if (contentType.indexOf("application/json") !== -1) {
      data = await request.json();
    } else {
      var form = await request.formData();
      form.forEach(function (v, k) { data[k] = v; });
    }
  } catch (e) {
    return jsonRes({ error: "invalid_request", error_description: "Invalid request body" }, 400, corsH);
  }

  if (data.grant_type === "refresh_token") {
    var refreshKey = "oauth:refresh:" + (data.refresh_token || "");
    var refreshRec = await oauthGetJson(env, refreshKey);
    if (!refreshRec) {
      return jsonRes({ error: "invalid_grant", error_description: "Unknown or expired refresh_token" }, 400, corsH);
    }
    if (data.client_id && data.client_id !== refreshRec.client_id) {
      return jsonRes({ error: "invalid_grant", error_description: "client_id mismatch" }, 400, corsH);
    }
    if (!(await mcpFingerprintMatches(env, refreshRec))) {
      await env.SUBSCRIPTIONS.delete(refreshKey);
      return jsonRes({ error: "invalid_grant", error_description: "Token revoked" }, 400, corsH);
    }
    await env.SUBSCRIPTIONS.delete(refreshKey);
    var refreshed = await oauthIssueTokens(env, refreshRec.client_id);
    if (!refreshed) {
      return jsonRes({ error: "temporarily_unavailable", error_description: "Server is not configured for MCP access" }, 503, corsH);
    }
    return jsonRes(refreshed, 200, corsH);
  }

  if (data.grant_type !== "authorization_code") {
    return jsonRes({ error: "unsupported_grant_type" }, 400, corsH);
  }

  var codeKey = "oauth:code:" + (data.code || "");
  var stored = await oauthGetJson(env, codeKey);
  if (!stored) {
    return jsonRes({ error: "invalid_grant", error_description: "Unknown or expired code" }, 400, corsH);
  }
  await env.SUBSCRIPTIONS.delete(codeKey);

  if (data.client_id !== stored.client_id || data.redirect_uri !== stored.redirect_uri) {
    return jsonRes({ error: "invalid_grant", error_description: "client_id/redirect_uri mismatch" }, 400, corsH);
  }

  if (!stored.code_challenge || (await sha256Base64Url(data.code_verifier || "")) !== stored.code_challenge) {
    return jsonRes({ error: "invalid_grant", error_description: "PKCE verification failed" }, 400, corsH);
  }

  var issued = await oauthIssueTokens(env, stored.client_id);
  if (!issued) {
    return jsonRes({ error: "temporarily_unavailable", error_description: "Server is not configured for MCP access" }, 503, corsH);
  }
  return jsonRes(issued, 200, corsH);
}
