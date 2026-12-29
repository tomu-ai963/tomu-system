import { SONNET_MODEL, SONNET_EFFORT, wantsNotice, displayText } from "../lib/anthropic.js";
import { jsonRes } from "../lib/http.js";
import { checkPlanAndCount } from "../lib/plan.js";

// POST /flyer-scan — チラシスキャナー（Standardプラン）
export async function handleFlyerScan({ env, corsH, authEmail, body }) {
  var fsEmail = authEmail || "";
  var fsCheck = await checkPlanAndCount(fsEmail, "standard", env);
  if (!fsCheck.ok) {
    return jsonRes({ error: fsCheck.error, required: fsCheck.required, current: fsCheck.current, limit: fsCheck.limit }, fsCheck.status, corsH);
  }

  var fsImage = body.image;
  var fsMediaType = body.media_type || "image/jpeg";
  var fsMode = body.mode || "full";

  if (!fsImage) return jsonRes({ error: "image は必須です" }, 400, corsH);

  var FLYER_PROMPTS = {
    full: "このチラシ画像から以下の情報を抽出して日本語で答えてください：\n\n1. 📅 日付・期間\n2. 🏪 店舗名・場所\n3. 🛒 目玉商品・特売内容（上位5点）\n4. 🍽️ このチラシの特売品を使ったおすすめ献立を1つ提案してください（材料と簡単な作り方も）\n\n情報が読み取れない場合はその旨を教えてください。",
    menu: "このチラシの特売品を使ったおすすめ献立を2〜3つ提案してください。\n材料と簡単な作り方も含めて日本語で答えてください。",
    items: "このチラシ画像から特売品・目玉商品を抽出してください。\n商品名、価格（分かれば）、セール情報を箇条書きで日本語で答えてください。",
  };

  var fsPrompt = FLYER_PROMPTS[fsMode] || FLYER_PROMPTS.full;

  try {
    var fsApiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: SONNET_MODEL,
        max_tokens: 1024,
        output_config: { effort: SONNET_EFFORT },
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: fsMediaType, data: fsImage },
              },
              { type: "text", text: fsPrompt },
            ],
          },
        ],
      }),
    });
    if (!fsApiRes.ok) {
      var fsErr = await fsApiRes.json().catch(function() { return {}; });
      return jsonRes({ error: (fsErr.error && fsErr.error.message) || ("Anthropic API error: " + fsApiRes.status) }, 502, corsH);
    }
    var fsData = await fsApiRes.json();
    var fsResult = displayText(fsData, wantsNotice(body));
    return jsonRes({ result: fsResult }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error: " + err.message }, 500, corsH);
  }
}
