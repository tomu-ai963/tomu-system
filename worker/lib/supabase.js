// ===== Supabase ヘルパー =====
export async function supabaseRequest(method, path, body, env) {
  var url = env.SUPABASE_URL + "/rest/v1" + path;
  var headers = {
    "Content-Type": "application/json",
    "apikey": env.SUPABASE_SERVICE_KEY,
    "Authorization": "Bearer " + env.SUPABASE_SERVICE_KEY,
    "Accept": "application/json",
  };
  if (method === "POST") headers["Prefer"] = "return=minimal";
  var opts = { method: method, headers: headers };
  if (body) opts.body = JSON.stringify(body);
  return fetch(url, opts);
}

export async function getHistory(userId, appId, limit, env) {
  try {
    var path = "/app_sessions?user_id=eq." + encodeURIComponent(userId) +
               "&app_id=eq." + encodeURIComponent(appId) +
               "&order=created_at.desc&limit=" + (limit || 5);
    var res = await supabaseRequest("GET", path, null, env);
    var rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    console.error("getHistory error:", e.message);
    return [];
  }
}

export async function saveSession(userId, appId, sessionData, env) {
  try {
    await supabaseRequest("POST", "/app_sessions", {
      user_id: userId,
      app_id: appId,
      session_data: sessionData,
    }, env);
  } catch (e) {
    console.error("saveSession error:", e.message);
  }
}
