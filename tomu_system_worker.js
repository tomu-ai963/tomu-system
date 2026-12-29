/**
 * とむSYSTEM — Cloudflare Worker (API Proxy + Stripe Webhook)
 * 環境変数: env.ANTHROPIC_API_KEY, env.STRIPE_WEBHOOK_SECRET
 * KV バインディング: SUBSCRIPTIONS
 *
 * エンドポイント:
 *   POST /               — Light アプリ用 (appType + input)
 *   POST /api/chat       — Standard/Full アプリ用 (system + messages を自由指定)
 *   POST /stripe-webhook — Stripe Webhook
 *   ほかは下の handleRequest を参照
 *
 * このファイルは入口とルートの振り分けだけ。処理は worker/routes/、共通の部品は worker/lib/ にある。
 * 判定は上から順に行うので、並べ替えると動作が変わることがある。
 */

import { getCorsHeaders, OAUTH_CORS, isOauthOrMcpPath, jsonRes, htmlRes } from "./worker/lib/http.js";
import { cleanUpPinAuth } from "./worker/lib/pin-auth.js";
import { getSessionEmail } from "./worker/lib/session.js";
import { handleAdvisor } from "./worker/routes/advisor.js";
import { handleDeviceAuth, handleAuthRequestLink, handleAuthVerify, handleAuthMe, handleAuthLogout } from "./worker/routes/auth.js";
import { handleBoardList, handleBoardDetail, handleBoardDelete, handleBoardCreate, handleBoardReply } from "./worker/routes/board.js";
import { handleChat, handleLight } from "./worker/routes/chat.js";
import { handleCoordAi } from "./worker/routes/coord-ai.js";
import { handleDreamsGet, handleDreamsDelete, handleDreamsSave } from "./worker/routes/dreams.js";
import { handleFlyerScan } from "./worker/routes/flyer.js";
import { handleHairSim } from "./worker/routes/hair-sim.js";
import { handleHistoryGet, handleHistoryDelete, handleHistorySave } from "./worker/routes/history.js";
import { TOKUSHOHO_HTML, PRIVACY_HTML } from "./worker/routes/legal.js";
import { handleMcp } from "./worker/routes/mcp.js";
import { handleMysticBridge } from "./worker/routes/mystic.js";
import { handleOauthMetadata, handleOauthProtectedResource, handleOauthRegister, handleOauthAuthorize, handleOauthToken } from "./worker/routes/oauth.js";
import { handlePlantDiagnose } from "./worker/routes/plant.js";
import { handleStripeWebhook } from "./worker/routes/stripe.js";
import { handleVisionBoardGet, handleVisionBoardImage, handleVisionBoardImageDelete, handleVisionBoardUpload, handleVisionBoardSave, handleVisionBoardChat, handleVisionBoardGenerate } from "./worker/routes/vision-board.js";
import { handleAccountDataDelete } from "./worker/routes/account.js";
import { handleYamaCalendar } from "./worker/routes/yama-calendar.js";

// ===== メインハンドラー =====
export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env);
  },
  // 1日1回（wrangler.toml の crons）
  async scheduled(event, env, ctx) {
    await cleanUpPinAuth(env);
  },
};

async function handleRequest(request, env) {
  var url = new URL(request.url);
  var origin = request.headers.get("Origin") || "";
  var corsH = getCorsHeaders(origin);

  if (request.method === "OPTIONS") {
    return new Response(null, { headers: isOauthOrMcpPath(url.pathname) ? OAUTH_CORS : corsH });
  }

  // ===== 認証（PIN + 登録済みの端末 / 旧マジックリンク + Bearerセッション） =====
  if (url.pathname.indexOf("/api/auth/device/") === 0) {
    return handleDeviceAuth(request, env, corsH);
  }
  if (url.pathname === "/api/auth/request-link" && request.method === "POST") {
    return handleAuthRequestLink(request, env, corsH);
  }
  if (url.pathname === "/api/auth/verify" && request.method === "GET") {
    return handleAuthVerify(request, env);
  }
  if (url.pathname === "/api/auth/me" && request.method === "GET") {
    return handleAuthMe(request, env, corsH);
  }
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    return handleAuthLogout(request, env, corsH);
  }

  // 以降の保護ルートはこの authEmail のみを信頼する
  // （クライアント申告の X-Customer-Email / body.email は使わない）
  var authEmail = await getSessionEmail(request, env);

  // 各ルートに渡す共通の値。body は JSON を読んだあとに入る
  var c = { request, env, url, origin, corsH, authEmail, body: undefined };

  if (url.pathname === "/stripe-webhook" && request.method === "POST") return handleStripeWebhook(c);
  if (url.pathname === "/api/vision-board/board" && request.method === "GET") return handleVisionBoardGet(c);
  if (url.pathname === "/api/board" && request.method === "GET") return handleBoardList(c);
  if (request.method === "GET" && /^\/api\/board\/[^/]+$/.test(url.pathname)) return handleBoardDetail(c);
  if (url.pathname === "/api/vision-board/image" && request.method === "GET") return handleVisionBoardImage(c);
  if (url.pathname === "/api/vision-board/image" && request.method === "DELETE") return handleVisionBoardImageDelete(c);
  if (url.pathname === "/api/account/data" && request.method === "DELETE") return handleAccountDataDelete(c);
  if (url.pathname === "/api/history" && request.method === "GET") return handleHistoryGet(c);
  if (url.pathname === "/api/history" && request.method === "DELETE") return handleHistoryDelete(c);
  if (request.method === "DELETE" && /^\/api\/board\/[^/]+$/.test(url.pathname)) return handleBoardDelete(c);
  if (url.pathname === "/api/dreams" && request.method === "GET") return handleDreamsGet(c);
  if (url.pathname === "/api/dreams" && request.method === "DELETE") return handleDreamsDelete(c);

  // GET /legal/tokushoho — 特定商取引法に基づく表記
  if (url.pathname === "/legal/tokushoho" && request.method === "GET") {
    return htmlRes(TOKUSHOHO_HTML);
  }

  // GET /legal/privacy — プライバシーポリシー
  if (url.pathname === "/legal/privacy" && request.method === "GET") {
    return htmlRes(PRIVACY_HTML);
  }

  // /mcp — とむSYSTEM MCPサーバー (JSON-RPC 2.0、GETはサーバー情報を返す)
  if (url.pathname === "/mcp") {
    return handleMcp(request, env);
  }

  // OAuth2 / PKCE — Claude.ai Webコネクタ向け (?token= 認証と並存)
  if (url.pathname === "/.well-known/oauth-authorization-server" ||
      url.pathname === "/.well-known/openid-configuration") {
    return handleOauthMetadata(request, env, OAUTH_CORS);
  }
  if (url.pathname === "/.well-known/oauth-protected-resource" ||
      url.pathname === "/.well-known/oauth-protected-resource/mcp") {
    return handleOauthProtectedResource(request, env, OAUTH_CORS);
  }
  if (url.pathname === "/register" && request.method === "POST") {
    return handleOauthRegister(request, env, OAUTH_CORS);
  }
  if (url.pathname === "/oauth/authorize" && (request.method === "GET" || request.method === "POST")) {
    return handleOauthAuthorize(request, env);
  }
  if (url.pathname === "/oauth/token" && request.method === "POST") {
    return handleOauthToken(request, env, OAUTH_CORS);
  }

  // PUT は夢日記の保存だけ。処理は下の PUT /api/dreams にある
  if (request.method !== "POST" && !(request.method === "PUT" && url.pathname === "/api/dreams")) {
    return jsonRes({ error: "Method not allowed" }, 405, corsH);
  }

  if (url.pathname === "/hair-sim") return handleHairSim(c);
  if (url.pathname === "/api/vision-board/upload-image") return handleVisionBoardUpload(c);

  if (!env.ANTHROPIC_API_KEY) {
    return jsonRes({ error: "API key not configured" }, 500, corsH);
  }

  // ここから下は JSON の body を受け取るルート
  try {
    c.body = await request.json();
  } catch (e) {
    return jsonRes({ error: "Invalid JSON" }, 400, corsH);
  }

  if (url.pathname === "/api/history" && request.method === "POST") return handleHistorySave(c);
  if (url.pathname === "/api/dreams" && request.method === "PUT") return handleDreamsSave(c);
  if (url.pathname === "/api/board") return handleBoardCreate(c);
  if (/^\/api\/board\/[^/]+\/reply$/.test(url.pathname)) return handleBoardReply(c);
  if (url.pathname === "/api/vision-board/board") return handleVisionBoardSave(c);
  if (url.pathname === "/api/vision-board/chat") return handleVisionBoardChat(c);
  if (url.pathname === "/api/vision-board/generate-image") return handleVisionBoardGenerate(c);
  if (url.pathname === "/api/plant-diagnose") return handlePlantDiagnose(c);

  // POST /api/yama-calendar — 山の暦（月齢×カレンダー農作業提案）
  if (url.pathname === "/api/yama-calendar") {
    return handleYamaCalendar(c.body, corsH, env, authEmail);
  }

  // POST /api/advisor/:name — 士業アドバイザー統合（Fullプラン専用）
  // body: { mode: "general"|"pro", messages, stream }
  // systemプロンプトは ADVISOR_APPS で管理し、クライアントからは受け取らない。
  // 旧 /api/{name}-advisor も互換エイリアスとして受ける（旧フロントの system は無視、
  // mode は旧フロントの唯一の信号である max_tokens>=2000 から専門家モードを推定する）。
  var advMatch = url.pathname.match(/^\/api\/advisor\/([a-z-]+)$/) || url.pathname.match(/^\/api\/([a-z-]+)-advisor$/);
  if (advMatch) return handleAdvisor(c, advMatch[1]);

  if (url.pathname === "/mystic-bridge") return handleMysticBridge(c);
  if (url.pathname === "/flyer-scan") return handleFlyerScan(c);
  if (url.pathname === "/coord-ai") return handleCoordAi(c);
  if (url.pathname === "/api/chat") return handleChat(c);

  return handleLight(c);
}
