// Stripe Checkout over plain HTTPS, so the Worker needs no SDK.

function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function createCheckoutSession(env, { lines, email, groupId, successUrl, cancelUrl, expiresAt }) {
  const body = form({
    mode: "payment",
    customer_email: email,
    client_reference_id: groupId,
    success_url: successUrl,
    cancel_url: cancelUrl,
    expires_at: expiresAt,
    metadata: { group_id: groupId },
    payment_intent_data: { metadata: { group_id: groupId } },
    line_items: lines.map((l) => ({ quantity: 1, price_data: { currency: "usd", unit_amount: l.cents, product_data: { name: l.name } } })),
  });
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Stripe: ${data.error?.message || res.status}`);
  return data;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/** Verify a Stripe webhook signature (Stripe-Signature: t=...,v1=...). */
export async function verifyStripeSignature(payload, header, secret, nowSeconds = Math.floor(Date.now() / 1000), toleranceSeconds = 300) {
  if (!header || !secret) return false;
  const parts = {};
  const sigs = [];
  for (const kv of header.split(",")) {
    const [k, v] = kv.split("=");
    if (k === "t") parts.t = v;
    if (k === "v1") sigs.push(v);
  }
  if (!parts.t || !sigs.length) return false;
  if (Math.abs(nowSeconds - Number(parts.t)) > toleranceSeconds) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${parts.t}.${payload}`)));
  return sigs.some((s) => safeEqual(s, mac));
}
