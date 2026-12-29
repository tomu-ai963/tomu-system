import { jsonRes } from "../lib/http.js";
import { isAdmin } from "../lib/plan.js";

// 掲示板の投稿者名。閲覧はログイン不要なので、メールは伏せ字にしてから返す
function maskEmail(email) {
  if (!email) return "";
  var at = email.indexOf("@");
  return (at > 1 ? email.slice(0, 2) : email.slice(0, 1)) + "***" + email.slice(at);
}

function maskAuthor(post) {
  return Object.assign({}, post, { authorEmail: post.authorDeleted ? "退会したユーザー" : maskEmail(post.authorEmail) });
}

// 本人の投稿から投稿者を消す。返信の流れが切れないよう、本文は残す
export async function anonymizeBoardPosts(email, env) {
  var clear = function (post) {
    if (post.authorEmail !== email) return false;
    post.authorEmail = "";
    post.authorDeleted = true;
    return true;
  };
  // 一覧（最新200件）から外れた古いスレッドも残っているので、キーから探す
  var cursor;
  do {
    var page = await env.SUBSCRIPTIONS.list({ prefix: "board:thread:", cursor: cursor });
    for (var k of page.keys) {
      var raw = await env.SUBSCRIPTIONS.get(k.name);
      if (!raw || raw.indexOf(email) === -1) continue;
      var thread = JSON.parse(raw);
      var changed = clear(thread);
      (thread.replies || []).forEach(function (r) { if (clear(r)) changed = true; });
      if (changed) await env.SUBSCRIPTIONS.put(k.name, JSON.stringify(thread));
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  var idx = JSON.parse(await env.SUBSCRIPTIONS.get("board:index") || "[]");
  if (idx.filter(clear).length) await env.SUBSCRIPTIONS.put("board:index", JSON.stringify(idx));
}

function canDeleteThread(email, thread) {
  return !!email && (isAdmin(email) || thread.authorEmail === email);
}

// GET /api/board — スレッド一覧取得（認証不要）
export async function handleBoardList({ env, url, corsH }) {
  var bCat = url.searchParams.get("category") || "all";
  try {
    var bIdxStr = await env.SUBSCRIPTIONS.get("board:index");
    var bList = bIdxStr ? JSON.parse(bIdxStr) : [];
    if (bCat !== "all") bList = bList.filter(function(t) { return t.category === bCat; });
    return jsonRes({ threads: bList.map(maskAuthor) }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to load board", detail: err.message }, 500, corsH);
  }
}

// GET /api/board/:id — スレッド詳細取得（認証不要）
export async function handleBoardDetail({ env, url, corsH, authEmail }) {
  var bgId = url.pathname.split("/")[3];
  try {
    var bgStr = await env.SUBSCRIPTIONS.get("board:thread:" + bgId);
    if (!bgStr) return jsonRes({ error: "not_found" }, 404, corsH);
    var bgRaw = JSON.parse(bgStr);
    var bgThread = maskAuthor(bgRaw);
    bgThread.replies = (bgRaw.replies || []).map(maskAuthor);
    bgThread.canDelete = canDeleteThread(authEmail, bgRaw);
    return jsonRes({ thread: bgThread }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to load thread", detail: err.message }, 500, corsH);
  }
}

// DELETE /api/board/:id — スレッド削除（管理者=全件、ユーザー=自分のみ）
export async function handleBoardDelete({ env, url, corsH, authEmail }) {
  var bdEmail = authEmail || "";
  var bdId = url.pathname.split("/")[3];
  if (!bdEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var bdPlan = await env.SUBSCRIPTIONS.get(bdEmail);
  if (!bdPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);
  try {
    var bdThreadStr = await env.SUBSCRIPTIONS.get("board:thread:" + bdId);
    if (!bdThreadStr) return jsonRes({ error: "not_found" }, 404, corsH);
    var bdThread = JSON.parse(bdThreadStr);
    if (!canDeleteThread(bdEmail, bdThread)) {
      return jsonRes({ error: "forbidden" }, 403, corsH);
    }
    await env.SUBSCRIPTIONS.delete("board:thread:" + bdId);
    var bdIdxStr = await env.SUBSCRIPTIONS.get("board:index");
    var bdIdx = bdIdxStr ? JSON.parse(bdIdxStr) : [];
    bdIdx = bdIdx.filter(function(t) { return t.id !== bdId; });
    await env.SUBSCRIPTIONS.put("board:index", JSON.stringify(bdIdx));
    return jsonRes({ success: true }, 200, corsH);
  } catch (err) {
    return jsonRes({ error: "Failed to delete", detail: err.message }, 500, corsH);
  }
}

// POST /api/board — スレッド作成（認証必須、お知らせ=管理者のみ）
export async function handleBoardCreate({ env, corsH, authEmail, body }) {
  var nbEmail = authEmail || "";
  if (!nbEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var nbPlan = await env.SUBSCRIPTIONS.get(nbEmail);
  if (!nbPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);

  var nbTitle = (body.title || "").trim();
  var nbBody = (body.body || "").trim();
  var nbCat = body.category || "その他";
  var VALID_CATS = ["お知らせ", "バグ報告", "機能要望", "その他"];

  if (!nbTitle || !nbBody) return jsonRes({ error: "title and body are required" }, 400, corsH);
  if (VALID_CATS.indexOf(nbCat) === -1) return jsonRes({ error: "invalid category" }, 400, corsH);
  if (nbCat === "お知らせ" && !isAdmin(nbEmail)) {
    return jsonRes({ error: "admin_required", message: "お知らせカテゴリは管理者のみ投稿できます" }, 403, corsH);
  }

  var nbId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  var nbNow = new Date().toISOString();
  var nbThread = { id: nbId, title: nbTitle, body: nbBody, category: nbCat, authorEmail: nbEmail, createdAt: nbNow, replies: [] };

  await env.SUBSCRIPTIONS.put("board:thread:" + nbId, JSON.stringify(nbThread));

  var nbIdxStr = await env.SUBSCRIPTIONS.get("board:index");
  var nbIdx = nbIdxStr ? JSON.parse(nbIdxStr) : [];
  nbIdx.unshift({ id: nbId, title: nbTitle, category: nbCat, authorEmail: nbEmail, createdAt: nbNow, replyCount: 0 });
  if (nbIdx.length > 200) nbIdx = nbIdx.slice(0, 200);
  await env.SUBSCRIPTIONS.put("board:index", JSON.stringify(nbIdx));

  return jsonRes({ success: true, thread: nbThread }, 200, corsH);
}

// POST /api/board/:id/reply — 返信投稿（認証必須）
export async function handleBoardReply({ env, url, corsH, authEmail, body }) {
  var rpEmail = authEmail || "";
  if (!rpEmail) return jsonRes({ error: "login_required" }, 401, corsH);
  var rpPlan = await env.SUBSCRIPTIONS.get(rpEmail);
  if (!rpPlan) return jsonRes({ error: "subscription_required" }, 403, corsH);

  var rpBody = (body.body || "").trim();
  if (!rpBody) return jsonRes({ error: "body is required" }, 400, corsH);

  var rpThreadId = url.pathname.split("/")[3];
  var rpThreadStr = await env.SUBSCRIPTIONS.get("board:thread:" + rpThreadId);
  if (!rpThreadStr) return jsonRes({ error: "not_found" }, 404, corsH);

  var rpThread = JSON.parse(rpThreadStr);
  var rpReplyId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  var rpNow = new Date().toISOString();
  var rpReply = { id: rpReplyId, body: rpBody, authorEmail: rpEmail, createdAt: rpNow };
  rpThread.replies.push(rpReply);

  await env.SUBSCRIPTIONS.put("board:thread:" + rpThreadId, JSON.stringify(rpThread));

  var rpIdxStr = await env.SUBSCRIPTIONS.get("board:index");
  var rpIdx = rpIdxStr ? JSON.parse(rpIdxStr) : [];
  rpIdx = rpIdx.map(function(t) {
    if (t.id === rpThreadId) t.replyCount = rpThread.replies.length;
    return t;
  });
  await env.SUBSCRIPTIONS.put("board:index", JSON.stringify(rpIdx));

  return jsonRes({ success: true, reply: rpReply }, 200, corsH);
}
