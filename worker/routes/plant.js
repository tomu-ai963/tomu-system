import { SONNET_MODEL, SONNET_EFFORT, stripThinking, extractText } from "../lib/anthropic.js";
import { jsonRes } from "../lib/http.js";
import { planMeetsRequirement, checkPlanAndCount } from "../lib/plan.js";
import { getHistory, saveSession } from "../lib/supabase.js";

// POST /api/plant-diagnose — 植物診断アプリ用（Standardプラン以上・履歴機能はFullプラン専用）
export async function handlePlantDiagnose({ env, corsH, authEmail, body }) {
  var plantEmail = authEmail || "";
  var plantCheck = await checkPlanAndCount(plantEmail, "standard", env);
  if (!plantCheck.ok) {
    return jsonRes({ error: plantCheck.error, required: plantCheck.required, current: plantCheck.current, limit: plantCheck.limit }, plantCheck.status, corsH);
  }
  var plantIsFull = planMeetsRequirement(plantCheck.plan, "full");

  try {
    // 過去3件の診断履歴を取得してシステムプロンプトに注入（Fullプランのみ）
    var plantHistory = plantIsFull ? await getHistory(plantEmail, "plant-doctor", 3, env) : [];
    var plantBody = Object.assign({}, body);
    if (plantHistory.length > 0) {
      var historyLines = plantHistory.map(function(h, i) {
        var sd = h.session_data || {};
        return "診断" + (i + 1) + "（" + new Date(h.created_at).toLocaleDateString("ja-JP") + "）: " +
          (sd.plantName || "不明") + " / 状態: " + (sd.overallLabel || sd.overallStatus || "不明") +
          (sd.overallAdvice ? " / " + sd.overallAdvice.slice(0, 60) + "…" : "");
      }).join("\n");
      plantBody.system = (plantBody.system || "") +
        "\n\n【このユーザーの過去の診断履歴】\n" + historyLines +
        "\n継続的なケアの観点から、前回の状態と比較しながらアドバイスしてください。";
    }

    // モデルはサーバー側で決める（クライアントの指定は使わない）
    plantBody.model = SONNET_MODEL;
    plantBody.output_config = { effort: SONNET_EFFORT };
    var plantRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(plantBody),
    });
    if (!plantRes.ok) {
      return jsonRes({ error: "Anthropic API error", detail: await plantRes.text() }, plantRes.status, corsH);
    }

    var plantText = await plantRes.text();
    try {
      plantText = JSON.stringify(stripThinking(JSON.parse(plantText)));
    } catch (e) {
      // パースできない場合は受け取ったまま返す
    }

    // 診断結果をパースしてSupabaseに保存（Fullプランのみ）
    if (plantIsFull) {
    try {
      var plantData = JSON.parse(plantText);
      var rawResult = extractText(plantData);
      var stripped = rawResult.replace(/```json|```/g, "").trim();
      var jStart = stripped.indexOf("{");
      var jEnd = stripped.lastIndexOf("}");
      if (jStart !== -1 && jEnd !== -1) {
        var parsedDiag = JSON.parse(stripped.slice(jStart, jEnd + 1));
        await saveSession(plantEmail, "plant-doctor", {
          plantName: parsedDiag.plantName,
          overallStatus: parsedDiag.overallStatus,
          overallLabel: parsedDiag.overallLabel,
          overallAdvice: parsedDiag.overallAdvice,
          items: parsedDiag.items,
          diagnosedAt: new Date().toISOString(),
        }, env);
      }
    } catch (saveErr) {
      console.error("Session save error:", saveErr.message);
    }
    }

    return new Response(plantText, {
      status: 200,
      headers: Object.assign({}, corsH, { "Content-Type": "application/json" }),
    });
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
