import { SONNET_MODEL, SONNET_EFFORT, wantsNotice, displayText } from "../lib/anthropic.js";
import { jsonRes } from "../lib/http.js";
import { checkPlanAndCount } from "../lib/plan.js";

// 画面の「まとめて」モードの上限と同じ
var COORD_MAX_IMAGES = 10;

var COORD_CATEGORY_LABELS = {
  tops: "トップス",
  bottoms: "ボトムス",
  outer: "アウター",
  accessory: "アクセサリー",
  shoes: "靴",
};

var COORD_SYSTEM_PROMPT = "あなたはファッションコーディネーターのAIです。\nユーザーがアップロードした服・小物の写真と、行く場所・シチュエーションを見て、\n手持ちのアイテムの中から最適なコーディネートをアドバイスしてください。\n- 具体的にどのアイテムとどのアイテムを合わせると良いか\n- その組み合わせが良い理由\n- 改善点や小物の足し方のアドバイス\nを日本語で答えてください。";

// POST /coord-ai — Coord AI（コーデ提案・Standardプラン以上）
// body: { images: [{ category, data, mediaType }], situation, season, weather, notice }
export async function handleCoordAi({ env, corsH, authEmail, body }) {
  var images = body.images;
  if (!Array.isArray(images) || images.length === 0 || images.length > COORD_MAX_IMAGES ||
      !images.every(function(img) { return img && typeof img.data === "string" && img.data; })) {
    return jsonRes({ error: "invalid_images", max: COORD_MAX_IMAGES }, 400, corsH);
  }
  if (typeof body.situation !== "string" || !body.situation.trim()) {
    return jsonRes({ error: "situation is required" }, 400, corsH);
  }

  var check = await checkPlanAndCount(authEmail, "standard", env);
  if (!check.ok) {
    return jsonRes({ error: check.error, required: check.required, current: check.current, limit: check.limit }, check.status, corsH);
  }

  var content = [];
  images.forEach(function(img, i) {
    content.push({ type: "text", text: "[写真 " + (i + 1) + ": " + (COORD_CATEGORY_LABELS[img.category] || "アイテム") + "]" });
    content.push({ type: "image", source: { type: "base64", media_type: img.mediaType || "image/jpeg", data: img.data } });
  });
  content.push({
    type: "text",
    text: "シチュエーション: " + body.situation.trim() +
      (body.season ? "\n季節: " + body.season : "") +
      (body.weather ? "\n天気: " + body.weather : "") +
      "\n\n上記の服・小物の写真を見て、このシチュエーションに合う最適なコーディネートをアドバイスしてください。",
  });

  try {
    var res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: SONNET_MODEL,
        max_tokens: 2000, // thinking 分も含まれる
        output_config: { effort: SONNET_EFFORT },
        system: COORD_SYSTEM_PROMPT,
        messages: [{ role: "user", content: content }],
      }),
    });
    if (!res.ok) {
      return jsonRes({ error: "Anthropic API error", detail: await res.text() }, res.status, corsH);
    }
    var advice = displayText(await res.json(), wantsNotice(body));
    if (!advice) return jsonRes({ error: "empty_response" }, 502, corsH);
    return jsonRes({ advice: advice }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
