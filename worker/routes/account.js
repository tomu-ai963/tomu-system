import { jsonRes } from "../lib/http.js";
import { deletePinAuthData } from "../lib/pin-auth.js";
import { getBearer } from "../lib/session.js";
import { supabaseRequest } from "../lib/supabase.js";
import { anonymizeBoardPosts } from "./board.js";
import { deleteAllVisionImages } from "./vision-board.js";

async function deleteAllHistory(email, env) {
  var res = await supabaseRequest("DELETE", "/app_sessions?user_id=eq." + encodeURIComponent(email), null, env);
  if (!res.ok) throw new Error("Supabase " + res.status);
}

// DELETE /api/account/data — 本人の保存データをすべて削除する
// 解約後でも消せるよう、プランは見ない（ログインだけ必要）。
// プラン情報は消さない（契約は Stripe 側で続くため）。利用回数も、消すと1日の上限を戻せてしまうので期限切れに任せる。
export async function handleAccountDataDelete({ request, env, corsH, authEmail }) {
  var email = authEmail || "";
  if (!email) return jsonRes({ error: "login_required" }, 401, corsH);

  var steps = {
    history: function () { return deleteAllHistory(email, env); },
    dreams: function () { return env.SUBSCRIPTIONS.delete("dreams:" + email); },
    vision_board: function () { return env.SUBSCRIPTIONS.delete("vision_board_" + email); },
    vision_images: function () { return deleteAllVisionImages(email, env); },
    board_posts: function () { return anonymizeBoardPosts(email, env); },
  };
  // 1つ失敗しても残りは進める。どれも、もう一度実行して問題ない
  var failed = [];
  for (var name of Object.keys(steps)) {
    try {
      await steps[name]();
    } catch (e) {
      console.error("account data delete error (" + name + "):", e.message);
      failed.push(name);
    }
  }
  // 失敗があるときはログインを残し、そのまま再試行できるようにする
  if (failed.length) return jsonRes({ error: "partial_failure", failed: failed }, 500, corsH);

  // ログイン情報は最後に消す（先に消すと、失敗したときに再試行できない）
  try {
    await deletePinAuthData(email, env);
  } catch (e) {
    console.error("account data delete error (login):", e.message);
    return jsonRes({ error: "partial_failure", failed: ["login"] }, 500, corsH);
  }
  try { await env.SUBSCRIPTIONS.delete("session:" + getBearer(request)); } catch (e) { /* 期限で消える */ }
  return jsonRes({ success: true }, 200, corsH);
}
