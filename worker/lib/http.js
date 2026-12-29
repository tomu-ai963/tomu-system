export var ALLOWED_ORIGINS = [
  "https://tomu-ai963.github.io",
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "http://localhost:3000",
];

export function getCorsHeaders(origin) {
  var allow = ALLOWED_ORIGINS.indexOf(origin) !== -1 ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Customer-Email, X-Device-Token",
    "Vary": "Origin",
  };
}

// OAuth ディスカバリと /mcp は claude.ai 等の任意オリジンから叩かれるため CORS を全許可にする
export var OAUTH_CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Token, MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function isOauthOrMcpPath(pathname) {
  return pathname === "/mcp" ||
    pathname === "/register" ||
    pathname === "/oauth/authorize" ||
    pathname === "/oauth/token" ||
    pathname === "/.well-known/openid-configuration" ||
    pathname.indexOf("/.well-known/oauth-") === 0;
}

export function jsonRes(data, status, corsH) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({}, corsH, { "Content-Type": "application/json" }),
  });
}

export function htmlRes(html) {
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
