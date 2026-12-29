import { jsonRes } from "../lib/http.js";
import { planMeetsRequirement } from "../lib/plan.js";
import { supabaseRequest, getHistory, saveSession } from "../lib/supabase.js";

// GET /api/history — セッション履歴取得（Fullプラン専用）
export async function handleHistoryGet({ env, url, corsH, authEmail }) {
  var histEmail = authEmail || "";
  var histAppId = url.searchParams.get("app_id") || "plant-doctor";
  var histLimit = parseInt(url.searchParams.get("limit") || "5");
  if (!histEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var histPlan = await env.SUBSCRIPTIONS.get(histEmail);
  if (!histPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  if (!planMeetsRequirement(histPlan, "full")) {
    return jsonRes({ error: "plan_upgrade_required", required: "full", current: histPlan }, 403, corsH);
  }
  try {
    var sessions = await getHistory(histEmail, histAppId, histLimit, env);
    return jsonRes({ sessions: sessions }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to load history", detail: err.message }, 500, corsH);
  }
}

// DELETE /api/history — セッション履歴削除（Fullプラン専用）
export async function handleHistoryDelete({ env, url, corsH, authEmail }) {
  var delEmail = authEmail || "";
  var delId = url.searchParams.get("id") || "";
  if (!delEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  if (!delId) return jsonRes({ error: "id is required" }, 400, corsH);
  var delPlan = await env.SUBSCRIPTIONS.get(delEmail);
  if (!delPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  if (!planMeetsRequirement(delPlan, "full")) {
    return jsonRes({ error: "plan_upgrade_required", required: "full", current: delPlan }, 403, corsH);
  }
  try {
    var delPath = "/app_sessions?id=eq." + encodeURIComponent(delId) +
                 "&user_id=eq." + encodeURIComponent(delEmail);
    var delRes = await supabaseRequest("DELETE", delPath, null, env);
    if (!delRes.ok) {
      return jsonRes({ error: "Failed to delete", detail: await delRes.text() }, delRes.status, corsH);
    }
    return jsonRes({ success: true }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}

// POST /api/history — セッション保存（Fullプラン専用）
export async function handleHistorySave({ env, corsH, authEmail, body }) {
  var histSaveEmail = authEmail || "";
  var histSaveAppId = body.app_id || "";
  var histSaveData = body.session_data;
  if (!histSaveEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  if (!histSaveAppId || !histSaveData) return jsonRes({ error: "app_id and session_data are required" }, 400, corsH);
  var histSavePlan = await env.SUBSCRIPTIONS.get(histSaveEmail);
  if (!histSavePlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  if (!planMeetsRequirement(histSavePlan, "full")) {
    return jsonRes({ error: "plan_upgrade_required", required: "full", current: histSavePlan }, 403, corsH);
  }
  try {
    await saveSession(histSaveEmail, histSaveAppId, histSaveData, env);
    return jsonRes({ success: true }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
