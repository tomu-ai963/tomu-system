async function verifyStripeSignature(body, signature, secret) {
  var parts = signature.split(",");
  var tPart = parts.find(function(p) { return p.indexOf("t=") === 0; });
  var vPart = parts.find(function(p) { return p.indexOf("v1=") === 0; });
  if (!tPart || !vPart) return false;
  var timestamp = tPart.split("=")[1];
  var sig = vPart.split("=")[1];

  var payload = timestamp + "." + body;
  var key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  var signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  var hex = Array.from(new Uint8Array(signed)).map(function(b) {
    return b.toString(16).padStart(2, "0");
  }).join("");
  return hex === sig;
}

export async function handleStripeWebhook({ request, env }) {
  var rawBody = await request.text();
  var sig = request.headers.get("stripe-signature") || "";
  var valid = await verifyStripeSignature(rawBody, sig, env.STRIPE_WEBHOOK_SECRET);
  if (!valid) return new Response("Invalid signature", { status: 400 });

  try {
    var evt = JSON.parse(rawBody);
    var sub = evt.data.object;
    var whEmail = (sub.metadata && sub.metadata.email) ? sub.metadata.email : (sub.customer_email || "");
    var priceId = (sub.items && sub.items.data && sub.items.data[0]) ? sub.items.data[0].price.id : "";

    var whPlan = "none";
    if (priceId === "price_1TGWRtCr8aAPWdNlgoCuJsYi") whPlan = "light";
    else if (priceId === "price_1TGWU0Cr8aAPWdNlZIKivWfc") whPlan = "standard";
    else if (priceId === "price_1TGWVHCr8aAPWdNlxx2Yg39Q") whPlan = "full";

    if (whEmail) {
      if (evt.type === "customer.subscription.created" || evt.type === "customer.subscription.updated") {
        await env.SUBSCRIPTIONS.put(whEmail, whPlan);
      } else if (evt.type === "customer.subscription.deleted") {
        await env.SUBSCRIPTIONS.delete(whEmail);
      }
    }
  } catch (e) {
    console.error("Webhook parse error:", e.message);
  }
  return new Response("OK", { status: 200 });
}
