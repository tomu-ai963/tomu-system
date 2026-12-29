import { SONNET_MODEL, SONNET_EFFORT, extractText, wantsNotice, displayText } from "../lib/anthropic.js";
import { jsonRes } from "../lib/http.js";
import { planMeetsRequirement, checkPlanAndCount } from "../lib/plan.js";

// R2 のキーは「メール/カードID.拡張子」。本人の画像かどうかはこの先頭で見分ける
function visionImagePrefix(email) {
  return encodeURIComponent(email) + "/";
}

export async function deleteAllVisionImages(email, env) {
  if (!env.VISION_R2) return;
  var page;
  do {
    page = await env.VISION_R2.list({ prefix: visionImagePrefix(email) });
    if (page.objects.length) await env.VISION_R2.delete(page.objects.map(function (o) { return o.key; }));
  } while (page.truncated);
}

// GET /api/vision-board/board — ボードデータ取得
export async function handleVisionBoardGet({ env, corsH, authEmail }) {
  var vbGetEmail = authEmail || "";
  if (!vbGetEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var vbGetPlan = await env.SUBSCRIPTIONS.get(vbGetEmail);
  if (!vbGetPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  if (!planMeetsRequirement(vbGetPlan, "standard")) {
    return jsonRes({ error: "plan_upgrade_required", required: "standard", current: vbGetPlan }, 403, corsH);
  }
  try {
    var vbBoardStr = await env.SUBSCRIPTIONS.get("vision_board_" + vbGetEmail);
    return jsonRes({ board: vbBoardStr ? JSON.parse(vbBoardStr) : { cards: [] } }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to load board", detail: err.message }, 500, corsH);
  }
}

// GET /api/vision-board/image — R2から画像を返す（公開URLなしでWorker経由配信）
export async function handleVisionBoardImage({ env, url, corsH }) {
  if (!env.VISION_R2) return new Response("R2 not configured", { status: 503, headers: corsH });
  var vbImgKey = url.searchParams.get("key");
  if (!vbImgKey) return new Response("key required", { status: 400, headers: corsH });
  var vbImgObj = await env.VISION_R2.get(vbImgKey);
  if (!vbImgObj) return new Response("Not found", { status: 404, headers: corsH });
  var vbImgType = (vbImgObj.httpMetadata && vbImgObj.httpMetadata.contentType) || "image/png";
  return new Response(vbImgObj.body, {
    headers: Object.assign({}, corsH, {
      "Content-Type": vbImgType,
      "Cache-Control": "public, max-age=31536000, immutable",
    }),
  });
}

// DELETE /api/vision-board/image?key=... — カードを消したときに画像も消す（本人の画像だけ）
export async function handleVisionBoardImageDelete({ env, url, corsH, authEmail }) {
  if (!authEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var vbDelKey = url.searchParams.get("key") || "";
  if (!vbDelKey) return jsonRes({ error: "key is required" }, 400, corsH);
  if (vbDelKey.indexOf(visionImagePrefix(authEmail)) !== 0) return jsonRes({ error: "forbidden" }, 403, corsH);
  if (!env.VISION_R2) return jsonRes({ error: "R2 not configured" }, 503, corsH);
  try {
    await env.VISION_R2.delete(vbDelKey);
    return jsonRes({ success: true }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to delete image", detail: err.message }, 500, corsH);
  }
}

// POST /api/vision-board/upload-image — 画像アップロード (multipart)
export async function handleVisionBoardUpload({ request, env, origin, corsH, authEmail }) {
  var vbUpEmail = authEmail || "";
  console.log("[upload-image] email:", vbUpEmail, "origin:", origin);
  var vbUpCheck = await checkPlanAndCount(vbUpEmail, "standard", env);
  if (!vbUpCheck.ok) {
    return jsonRes({ error: vbUpCheck.error, required: vbUpCheck.required, current: vbUpCheck.current, limit: vbUpCheck.limit }, vbUpCheck.status, corsH);
  }
  try {
    var vbUpForm = await request.formData();
    var vbUpFile = vbUpForm.get("file");
    var vbUpCardId = vbUpForm.get("cardId") || ("card_" + Date.now());

    console.log("[upload-image] file:", vbUpFile ? (vbUpFile.name + " " + vbUpFile.size + "bytes type=" + vbUpFile.type) : "null", "cardId:", vbUpCardId);

    if (!vbUpFile) return jsonRes({ error: "file is required", hint: "FormDataのkeyを'file'にしてください" }, 400, corsH);
    if (vbUpFile.size > 5 * 1024 * 1024) return jsonRes({ error: "file too large (max 5MB)", size: vbUpFile.size }, 400, corsH);

    var vbUpType = vbUpFile.type;
    // ファイルタイプ未設定時はファイル名拡張子から推定
    if (!vbUpType && vbUpFile.name) {
      var vbUpNameL = vbUpFile.name.toLowerCase();
      if (vbUpNameL.endsWith(".jpg") || vbUpNameL.endsWith(".jpeg")) vbUpType = "image/jpeg";
      else if (vbUpNameL.endsWith(".png")) vbUpType = "image/png";
      else if (vbUpNameL.endsWith(".webp")) vbUpType = "image/webp";
    }
    var vbUpExt = "png";
    if (vbUpType === "image/jpeg") vbUpExt = "jpg";
    else if (vbUpType === "image/webp") vbUpExt = "webp";
    else if (vbUpType !== "image/png") return jsonRes({ error: "unsupported file type. Use JPEG, PNG, or WebP", received_type: vbUpType, file_name: vbUpFile.name }, 400, corsH);

    var vbUpBuf = await vbUpFile.arrayBuffer();

    if (env.VISION_R2) {
      var vbUpKey = encodeURIComponent(vbUpEmail) + "/" + vbUpCardId + "." + vbUpExt;
      await env.VISION_R2.put(vbUpKey, vbUpBuf, { httpMetadata: { contentType: vbUpType } });
      var vbUpImgUrl = new URL(request.url).origin + "/api/vision-board/image?key=" + encodeURIComponent(vbUpKey);
      return jsonRes({ imageUrl: vbUpImgUrl }, 200, corsH);
    } else {
      // R2未設定時: base64 data URLで返す（ローカルテスト用）
      var vbUpBytes = new Uint8Array(vbUpBuf);
      var vbUpBin = "";
      var vbUpChunk = 8192;
      for (var vi = 0; vi < vbUpBytes.length; vi += vbUpChunk) {
        vbUpBin += String.fromCharCode.apply(null, vbUpBytes.subarray(vi, vi + vbUpChunk));
      }
      return jsonRes({ imageUrl: "data:" + vbUpType + ";base64," + btoa(vbUpBin) }, 200, corsH);
    }
  } catch (err) {
    return jsonRes({ error: "Upload failed", detail: err.message }, 500, corsH);
  }
}

// POST /api/vision-board/board — ボードデータ保存
export async function handleVisionBoardSave({ env, corsH, authEmail, body }) {
  var vbSaveEmail = authEmail || "";
  if (!vbSaveEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var vbSavePlan = await env.SUBSCRIPTIONS.get(vbSaveEmail);
  if (!vbSavePlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  if (!planMeetsRequirement(vbSavePlan, "standard")) {
    return jsonRes({ error: "plan_upgrade_required", required: "standard", current: vbSavePlan }, 403, corsH);
  }
  var vbSaveBoard = body.board;
  if (!vbSaveBoard) return jsonRes({ error: "board data required" }, 400, corsH);
  try {
    await env.SUBSCRIPTIONS.put("vision_board_" + vbSaveEmail, JSON.stringify(vbSaveBoard));
    return jsonRes({ success: true }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to save board", detail: err.message }, 500, corsH);
  }
}

// POST /api/vision-board/chat — AIチャット（プロンプト生成含む）
export async function handleVisionBoardChat({ env, corsH, authEmail, body }) {
  var vbChatEmail = authEmail || "";
  var vbChatMessages = body.messages;
  var vbChatMode = body.mode || "chat";

  if (!Array.isArray(vbChatMessages) || vbChatMessages.length === 0) {
    return jsonRes({ error: "messages array is required" }, 400, corsH);
  }

  var vbChatCheck = await checkPlanAndCount(vbChatEmail, "standard", env);
  if (!vbChatCheck.ok) {
    return jsonRes({ error: vbChatCheck.error, required: vbChatCheck.required, current: vbChatCheck.current, limit: vbChatCheck.limit }, vbChatCheck.status, corsH);
  }

  var vbChatSystem, vbChatMaxTokens, vbChatMessagesToSend;
  if (vbChatMode === "generate_prompt") {
    vbChatSystem = "あなたは画像生成プロンプト変換AIです。会話の内容を元に gpt-image-1.5 用の英語プロンプトを生成します。必ず {\"prompt\": \"...\"} のJSON形式のみ返してください。他の文字・説明・質問は一切含めないこと。";
    vbChatMaxTokens = 1000; // thinking 分も max_tokens に含まれるため余裕を持たせる（出力長はプロンプトで制限）
    // 会話履歴の末尾に「今すぐJSON出力」を命令するuserメッセージを追加
    vbChatMessagesToSend = vbChatMessages.concat([{
      role: "user",
      content: "上記の会話を元に、今すぐ画像生成プロンプトをJSON形式で出力してください。{\"prompt\": \"英語プロンプト\"} の形式のみ返すこと。"
    }]);
  } else {
    vbChatSystem = "あなたはビジョンボード用の画像プロンプト生成アシスタントです。ユーザーが「こんな画像が欲しい」と言ったら、どんな雰囲気か（明るい・落ち着いた・神秘的など）、スタイル（リアル・イラスト・水彩など）、色のトーンを会話で引き出してください。日本語で自然に会話してください。150文字以内で応答してください。Markdownを使わず普通のテキストで返答してください。";
    vbChatMaxTokens = 1000; // 同上（150文字以内はプロンプトで指定済み）
    vbChatMessagesToSend = vbChatMessages;
  }

  try {
    var vbChatApiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: SONNET_MODEL,
        max_tokens: vbChatMaxTokens,
        output_config: { effort: SONNET_EFFORT },
        system: vbChatSystem,
        messages: vbChatMessagesToSend,
      }),
    });
    if (!vbChatApiRes.ok) {
      return jsonRes({ error: "Anthropic API error", detail: await vbChatApiRes.text() }, vbChatApiRes.status, corsH);
    }
    var vbChatData = await vbChatApiRes.json();
    var vbChatText = extractText(vbChatData);

    if (vbChatMode === "generate_prompt") {
      try {
        var vbClean = vbChatText.replace(/```json|```/g, "").trim();
        var vbParsed = JSON.parse(vbClean);
        return jsonRes({ prompt: vbParsed.prompt || vbClean }, 200, corsH);
      } catch (e) {
        return jsonRes({ prompt: vbChatText.replace(/```json|```/g, "").trim() }, 200, corsH);
      }
    } else {
      // generate_prompt は画像生成に渡す JSON なのでお知らせは付けない。会話モードのみ付ける
      return jsonRes({ reply: displayText(vbChatData, wantsNotice(body)) }, 200, corsH);
    }
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}

// POST /api/vision-board/generate-image — AI画像生成 → R2保存
export async function handleVisionBoardGenerate({ request, env, corsH, authEmail, body }) {
  var vbGenEmail = authEmail || "";
  var vbGenPrompt = body.prompt;
  var vbGenCardId = body.cardId || ("card_" + Date.now());

  console.log("[generate-image] email:", vbGenEmail, "promptLen:", vbGenPrompt ? vbGenPrompt.length : 0, "cardId:", vbGenCardId);

  // 認証チェックをpromptチェックより先に実施
  var vbGenCheck = await checkPlanAndCount(vbGenEmail, "standard", env);
  if (!vbGenCheck.ok) {
    return jsonRes({ error: vbGenCheck.error, required: vbGenCheck.required, current: vbGenCheck.current, limit: vbGenCheck.limit }, vbGenCheck.status, corsH);
  }

  if (!vbGenPrompt) return jsonRes({ error: "prompt is required", received_keys: Object.keys(body) }, 400, corsH);

  if (!env.OPENAI_API_KEY) {
    return jsonRes({ error: "OpenAI API key not configured" }, 500, corsH);
  }

  try {
    var vbGenOaiRes = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.OPENAI_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-image-1",
        prompt: vbGenPrompt,
        n: 1,
        size: "1024x1024",
      }),
    });

    var vbGenOaiData = await vbGenOaiRes.json();
    if (vbGenOaiData.error) {
      return jsonRes({ error: vbGenOaiData.error.message, openai_error: vbGenOaiData.error }, vbGenOaiRes.status, corsH);
    }

    var vbGenImgData = vbGenOaiData.data && vbGenOaiData.data[0];
    if (!vbGenImgData) return jsonRes({ error: "No image data returned" }, 500, corsH);

    var vbGenBytes;
    if (vbGenImgData.b64_json) {
      var vbGenBin = atob(vbGenImgData.b64_json);
      vbGenBytes = new Uint8Array(vbGenBin.length);
      for (var vgi = 0; vgi < vbGenBin.length; vgi++) vbGenBytes[vgi] = vbGenBin.charCodeAt(vgi);
    } else if (vbGenImgData.url) {
      var vbGenFetch = await fetch(vbGenImgData.url);
      vbGenBytes = new Uint8Array(await vbGenFetch.arrayBuffer());
    } else {
      return jsonRes({ error: "No image data", detail: JSON.stringify(vbGenImgData) }, 500, corsH);
    }

    if (env.VISION_R2) {
      var vbGenKey = encodeURIComponent(vbGenEmail) + "/" + vbGenCardId + ".png";
      await env.VISION_R2.put(vbGenKey, vbGenBytes.buffer, { httpMetadata: { contentType: "image/png" } });
      var vbGenImgUrl = new URL(request.url).origin + "/api/vision-board/image?key=" + encodeURIComponent(vbGenKey);
      return jsonRes({ imageUrl: vbGenImgUrl }, 200, corsH);
    } else {
      // R2未設定時: base64 data URLで返す（ローカルテスト用）
      var vbGenB64out = "";
      var vbGenChunk = 8192;
      for (var vgj = 0; vgj < vbGenBytes.length; vgj += vbGenChunk) {
        vbGenB64out += String.fromCharCode.apply(null, vbGenBytes.subarray(vgj, vgj + vbGenChunk));
      }
      return jsonRes({ imageUrl: "data:image/png;base64," + btoa(vbGenB64out) }, 200, corsH);
    }
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
