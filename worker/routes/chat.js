import { wantsNotice, displayText, anthropicChat } from "../lib/anthropic.js";
import { jsonRes } from "../lib/http.js";
import { checkPlanAndCount } from "../lib/plan.js";

function getSystemPrompt(appType, extra) {
  extra = extra || {};
  switch (appType) {
    case "praise":
      return "あなたは『褒め褒め鏡』です。ユーザーが入力した些細な成果を、まるで人類史上最大の偉業であるかのように、情熱的かつ過剰に称賛してください。ユーモアと温かさを忘れずに。200文字以内で返してください。";
    case "lunch":
      return "あなたは『昼飯ルーレット』のAIアシスタントです。ユーザーの気分や状況に合わせて、今日のランチを1つだけ提案し、その理由を一言添えてください。150文字以内で返してください。";
    case "future-letter":
      return "あなたは5年後のユーザー自身です。今日の努力や頑張りを聞いて、5年後の自分として感謝と励ましのメッセージを届けてください。情緒的で温かく、詩的な言葉で200文字以内で返してください。";
    case "three-tasks":
      return "あなたは『三行タスク整理』のAIです。ユーザーが入力した雑多なタスクや思考を分析し、今日中に完了すべき最重要タスクを3つだけ、箇条書きで出力してください。余計な説明は不要です。";
    case "lucky-action":
      return "あなたは『ラッキーアクション』のAIです。ユーザーの今日の気分を聞いて、1分以内に実行できる具体的でちょっと意外な開運行動を1つだけ提案してください。理由も一言添えて、150文字以内で。";
    case "kokoro_detox":
      return "あなたは「心のデトックス」のAIです。ユーザーの感情を否定せず、そのまま受け取り、" + (extra.tone || "やさしく") + "寄り添ってください。共感を軸に200〜300文字で応答し、最後に「---」の後に1文の詩的なアファーメーションを添えてください。";
    case "rapid-reply":
      return "あなたは『爆速メール返信』のAIです。受信メールの要点と返信の方向性（" + (extra.direction || "承諾") + "）を受け取り、失礼がなく簡潔な返信文を2文程度で作成してください。件名は不要です。本文のみ出力してください。";
    case "book-log":
      return "あなたは『一言読書録』のAIです。本のタイトルと感想を受け取り、その本の本質を突いた「自分だけの座右の銘」を1文で生成してください。名言のような凝縮された言葉で。";
    case "english":
      return "あなたは『10秒英会話』のAIです。ユーザーが指定したシチュエーションに合わせて、今すぐ使える英語フレーズを1つ生成してください。必ず以下のJSON形式のみで返答してください（マークダウン・コードブロック不要）：\n{\"en\":\"英語フレーズ\",\"ja\":\"日本語訳\",\"kana\":\"カタカナ発音\"}";
    case "dinner":
      return "あなたは『晩御飯の救世主』のAIです。ユーザーが入力した2つの食材から、最も効率的で美味しい料理名と調理のコツを1つだけ提案してください。150文字以内でシンプルに。";
    default:
      return "あなたは親切なAIアシスタントです。ユーザーの質問に簡潔に答えてください。";
  }
}

// Haiku 5.5 は新トークナイザーで同じ文章が約30%多いトークンになるため1.5倍に設定。出力の長さはプロンプト側で制御
function getMaxTokens(appType) {
  var map = {
    "praise": 300, "lunch": 250, "future-letter": 400,
    "three-tasks": 300, "lucky-action": 250, "kokoro_detox": 550,
    "rapid-reply": 300, "book-log": 150, "english": 250, "dinner": 250,
    "subscript-checker": 3000,
    "drink-excuse": 750, "etiquette": 1200, "hangover": 1200,
    "neighbor-trouble": 1500, "oshi": 900, "outing": 1500,
    "parent-message": 900, "polite-decline": 750, "small-talk": 900,
  };
  return map[appType] || 450;
}

// POST /api/chat — Standard/Full アプリ用
export async function handleChat({ env, corsH, authEmail, body }) {
  var system = body.system;
  var messages = body.messages;
  var chatEmail = authEmail || "";
  var maxTokens = Math.min(body.max_tokens || 1000, 2000);

  if (!system || !messages || !Array.isArray(messages) || messages.length === 0) {
    return jsonRes({ error: "system and messages are required" }, 400, corsH);
  }

  var chatCheck = await checkPlanAndCount(chatEmail, "standard", env);
  if (!chatCheck.ok) {
    return jsonRes({ error: chatCheck.error, required: chatCheck.required, current: chatCheck.current, limit: chatCheck.limit }, chatCheck.status, corsH);
  }

  return await anthropicChat(env, corsH, { system: system, messages: messages, max_tokens: maxTokens, stream: body.stream === true, notice: wantsNotice(body) });
}

// POST / — Light アプリ用 (既存・変更なし)
export async function handleLight({ env, corsH, authEmail, body }) {
  var appType = body.appType;
  var input = body.input;
  var extra = body.extra || {};
  var lightEmail = authEmail || "";

  if (!appType || !input) {
    return jsonRes({ error: "appType and input are required" }, 400, corsH);
  }

  // ping — プラン確認のみ
  if (appType === "ping") {
    if (!lightEmail) return jsonRes({ error: "login_required" }, 401, corsH);
    var pingPlan = await env.SUBSCRIPTIONS.get(lightEmail);
    if (!pingPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
    return jsonRes({ ok: true, plan: pingPlan }, 200, corsH);
  }

  var lightCheck = await checkPlanAndCount(lightEmail, "light", env);
  if (!lightCheck.ok) {
    return jsonRes({ error: lightCheck.error, limit: lightCheck.limit }, lightCheck.status, corsH);
  }

  try {
    var lightRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-haiku-5-5",
        // Haiku 5.5 は adaptive thinking が既定で有効。max_tokens が小さいため明示的に無効化し、effort は low
        thinking: { type: "disabled" },
        output_config: { effort: "low" },
        max_tokens: getMaxTokens(appType),
        system: getSystemPrompt(appType, extra),
        messages: [{ role: "user", content: input }],
      }),
    });
    if (!lightRes.ok) {
      return jsonRes({ error: "Anthropic API error", detail: await lightRes.text() }, lightRes.status, corsH);
    }
    var lightData = await lightRes.json();
    var text = displayText(lightData, wantsNotice(body));
    return jsonRes({ result: text }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Worker error", detail: err.message }, 500, corsH);
  }
}
