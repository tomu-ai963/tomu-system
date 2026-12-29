import { jsonRes } from "./http.js";

// A-6: Anthropic /v1/messages へのプロキシ。opts.stream === true のとき SSE をそのままフォワードする。
// stream を指定しない既存の呼び出し元は従来通り JSON を受け取る（挙動不変）。
// Standard/Full アプリ共通のモデル。更新するときはここだけ変える（士業は routes/advisor.js、Light は routes/chat.js）
export var SONNET_MODEL = "claude-sonnet-5-6";
// Sonnet 5.6 は thinking を止められず、effort 未指定だと medium。チャット用途は low で十分なので明示する。
export var SONNET_EFFORT = "low";

// Sonnet 5.6 は常に thinking するため、content の先頭に中身が空の thinking ブロックが来ることがある。
// フロントの多くが content[0].text で読むので、Worker から返す前に thinking 系ブロックを取り除く。
export function stripThinking(data) {
  if (data && Array.isArray(data.content)) {
    data.content = data.content.filter(function(b) {
      return b.type !== "thinking" && b.type !== "redacted_thinking";
    });
  }
  return data;
}

// Worker 内で回答テキストを取り出すときは位置ではなく type で読む
export function extractText(data) {
  return ((data && data.content) || []).filter(function(b) { return b.type === "text"; })
    .map(function(b) { return b.text; }).join("");
}

// 出力上限（max_tokens）で途中終了した回答に付けるお知らせ。
// 既定では付けない。回答を文章として表示するアプリがリクエストに "notice": true を付けたときだけ付ける
// （JSON として読むアプリの出力を壊さないため）
var TRUNCATION_NOTICE = "※回答が長くなったため途中で終了しました。";

export function wantsNotice(body) {
  return !!body && body.notice === true;
}

// 画面にそのまま表示するテキスト用。notice が true かつ途中終了ならお知らせを末尾に付ける
export function displayText(data, notice) {
  var text = extractText(data);
  if (notice === true && data && data.stop_reason === "max_tokens") text += (text ? "\n\n" : "") + TRUNCATION_NOTICE;
  return text;
}

// Anthropic 形式のまま返す /api/chat 用。notice が true かつ途中終了なら最後の text ブロックにお知らせを付ける
// （content[0].text で読むフロントにも届くよう、text ブロックがなければ新たに追加する）
function appendTruncationNotice(data, notice) {
  if (notice !== true || !data || data.stop_reason !== "max_tokens" || !Array.isArray(data.content)) return data;
  for (var i = data.content.length - 1; i >= 0; i--) {
    if (data.content[i].type === "text") {
      data.content[i].text += "\n\n" + TRUNCATION_NOTICE;
      return data;
    }
  }
  data.content.push({ type: "text", text: TRUNCATION_NOTICE });
  return data;
}

export async function anthropicChat(env, corsH, opts) {
  var wantStream = opts.stream === true;
  var reqBody = {
    model: opts.model || SONNET_MODEL,
    max_tokens: opts.max_tokens,
    system: opts.system,
    messages: opts.messages,
    stream: wantStream,
  };
  // モデル指定のない呼び出し（= SONNET_MODEL）は low。モデルを指定する場合は effort も呼び出し側が渡す
  var effort = opts.effort || (opts.model ? null : SONNET_EFFORT);
  if (effort) reqBody.output_config = { effort: effort };
  var aiRes;
  try {
    aiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(reqBody),
    });
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
  if (!aiRes.ok) {
    return jsonRes({ error: "Anthropic API error", detail: await aiRes.text() }, aiRes.status, corsH);
  }
  if (wantStream) {
    return new Response(aiRes.body, {
      status: 200,
      headers: Object.assign({}, corsH, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      }),
    });
  }
  var aiText = await aiRes.text();
  try {
    aiText = JSON.stringify(appendTruncationNotice(stripThinking(JSON.parse(aiText)), opts.notice === true));
  } catch (e) {
    // パースできない場合は受け取ったまま返す
  }
  return new Response(aiText, {
    status: 200,
    headers: Object.assign({}, corsH, { "Content-Type": "application/json" }),
  });
}
