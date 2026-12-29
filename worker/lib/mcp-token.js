// トークン照合用の定数時間比較（長さの一致だけは早期に判定する）
export function timingSafeEqual(a, b) {
  var sa = String(a == null ? "" : a);
  var sb = String(b == null ? "" : b);
  if (sa.length !== sb.length) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

// 現在の MCP_TOKEN の指紋。発行済み OAuth トークンに埋め、
// MCP_TOKEN を差し替えたら過去のトークンが一括失効するようにする
export async function mcpTokenFingerprint(env) {
  if (!env.MCP_TOKEN) return "";
  var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("mcp-token-fp-v1:" + env.MCP_TOKEN));
  return Array.from(new Uint8Array(digest)).slice(0, 8)
    .map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
}

// 発行時に記録した指紋が現行 MCP_TOKEN のものと一致するか。
// 記録が無い / 空、または現行 MCP_TOKEN が未設定なら、比較するまでもなく不一致として扱う。
// （"" === "" で素通りしないよう、両側を独立に falsy 判定する）
export async function mcpFingerprintMatches(env, rec) {
  var recorded = rec && rec.mcp_fp;
  if (!recorded) return false;
  var current = await mcpTokenFingerprint(env);
  if (!current) return false;
  return recorded === current;
}
