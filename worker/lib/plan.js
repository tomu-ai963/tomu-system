var ADMIN_EMAILS = ["inverted.triangle.leef@gmail.com"];

export function isAdmin(email) {
  return !!email && ADMIN_EMAILS.indexOf(email.toLowerCase()) !== -1;
}

var DAILY_LIMITS = { light: 50, standard: 200, full: 500 };

var PLAN_RANK = { light: 1, standard: 2, full: 3 };

export function planMeetsRequirement(userPlan, required) {
  return (PLAN_RANK[userPlan] || 0) >= (PLAN_RANK[required] || 1);
}

export async function checkPlanAndCount(email, requiredPlan, env) {
  if (!email) return { ok: false, status: 401, error: "login_required" };

  var plan = await env.SUBSCRIPTIONS.get(email);
  if (!plan) return { ok: false, status: 403, error: "subscription_required" };

  if (!planMeetsRequirement(plan, requiredPlan)) {
    return { ok: false, status: 403, error: "plan_upgrade_required", required: requiredPlan, current: plan };
  }

  var today = new Date().toISOString().slice(0, 10);
  var countKey = "count:" + email + ":" + today;
  var currentCount = parseInt(await env.SUBSCRIPTIONS.get(countKey) || "0");
  var limit = DAILY_LIMITS[plan] || 50;

  if (currentCount >= limit) {
    return { ok: false, status: 429, error: "daily_limit_exceeded", limit: limit };
  }

  await env.SUBSCRIPTIONS.put(countKey, String(currentCount + 1), { expirationTtl: 86400 });
  return { ok: true, plan: plan };
}
