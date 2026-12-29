import { jsonRes } from "../lib/http.js";
import { checkPlanAndCount } from "../lib/plan.js";

// POST /hair-sim — ヘアーシミュレーター用（dall-e-2 edits）
export async function handleHairSim({ request, env, corsH, authEmail }) {
  var hairEmail = authEmail || "";
  var hairCheck = await checkPlanAndCount(hairEmail, "standard", env);
  if (!hairCheck.ok) {
    return jsonRes({ error: hairCheck.error, required: hairCheck.required, current: hairCheck.current, limit: hairCheck.limit }, hairCheck.status, corsH);
  }

  if (!env.OPENAI_API_KEY) {
    return jsonRes({ error: "OpenAI API key not configured" }, 500, corsH);
  }

  try {
    var hairForm = await request.formData();
    var hairImage = hairForm.get("image");
    var hairMask  = hairForm.get("mask");
    var hairLength  = hairForm.get("length")  || "";
    var hairTexture = hairForm.get("texture") || "";
    var hairColor   = hairForm.get("color")   || "";
    var hairCustom  = hairForm.get("customPrompt") || "";

    console.log("[hair-sim] image:", hairImage ? hairImage.size + "bytes" : "null");
    console.log("[hair-sim] mask:", hairMask ? hairMask.size + "bytes" : "null");
    console.log("[hair-sim] length:", hairLength || "empty");
    console.log("[hair-sim] texture:", hairTexture || "empty");
    console.log("[hair-sim] color:", hairColor || "empty");

    if (!hairImage || (!hairLength && !hairTexture)) {
      return jsonRes({
        error: "image and at least one of length or texture are required",
        debug: {
          hasImage: !!hairImage,
          imageSize: hairImage ? hairImage.size : null,
          length: hairLength,
          texture: hairTexture,
        }
      }, 400, corsH);
    }

    // プロンプト構築：顔・背景を変えないことを明示
    var hairParts = [];
    if (hairLength)  hairParts.push(hairLength);
    if (hairTexture) hairParts.push(hairTexture);
    if (hairColor)   hairParts.push(hairColor);
    if (hairCustom)  hairParts.push(hairCustom);
    var hairDesc = hairParts.length > 0 ? hairParts.join(", ") : "natural hair";

    var hairPrompt =
      "Portrait photo retouching: change ONLY the hairstyle to " + hairDesc + ". " +
      "Preserve exactly: the person's face shape, eyes, nose, mouth, skin tone, " +
      "facial expression, age appearance, and identity. " +
      "Preserve exactly: background, lighting, clothing, shoulders and below. " +
      "Only the hair region above the forehead should change. " +
      "Output must look like the identical person after a hair salon visit.";

    console.log("[hair-sim] prompt:", hairPrompt);

    var hairBuf = await hairImage.arrayBuffer();
    var hairBlob = new Blob([new Uint8Array(hairBuf)], { type: "image/png" });

    var oaiForm = new FormData();
    oaiForm.append("model", "gpt-image-1.5");
    oaiForm.append("image", hairBlob, "image.png");

    if (hairMask) {
      var maskBuf = await hairMask.arrayBuffer();
      var maskBlob = new Blob([new Uint8Array(maskBuf)], { type: "image/png" });
      oaiForm.append("mask", maskBlob, "mask.png");
    }

    oaiForm.append("prompt", hairPrompt);
    oaiForm.append("n", "1");
    oaiForm.append("size", "1024x1024");

    var oaiRes = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { "Authorization": "Bearer " + env.OPENAI_API_KEY },
      body: oaiForm,
    });

    var oaiData = await oaiRes.json();
    console.log("[hair-sim] OpenAI status:", oaiRes.status);
    console.log('[hair-sim] oaiData:', JSON.stringify(oaiData));

    if (oaiData.error) {
      return jsonRes({
        error: oaiData.error.message,
        openai_error: oaiData.error,
      }, oaiRes.status, corsH);
    }

    // data[0]の中身を確認
    const imageData = oaiData.data?.[0];
    const imageUrl = imageData?.url;
    const imageB64 = imageData?.b64_json;

    let base64;
    if (imageB64) {
      // b64_jsonで返ってきた場合はそのまま使う
      base64 = imageB64;
    } else if (imageUrl) {
      // urlで返ってきた場合はfetchしてbase64に変換
      const imageRes = await fetch(imageUrl);
      const imageBuffer = await imageRes.arrayBuffer();
      const uint8 = new Uint8Array(imageBuffer);
      let binary = '';
      const chunkSize = 8192;
      for (let i = 0; i < uint8.length; i += chunkSize) {
        binary += String.fromCharCode(...uint8.subarray(i, i + chunkSize));
      }
      base64 = btoa(binary);
    } else {
      return jsonRes({ error: 'no image data', detail: JSON.stringify(imageData) }, 500, corsH);
    }

    return jsonRes({ image_base64: base64 }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message, stack: err.stack }, 500, corsH);
  }
}
