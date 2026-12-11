// Cloudflare Access: verify the signed login token on every admin request.
// The Worker never trusts the email header alone; it checks the JWT signature, audience,
// issuer and expiry against the team's public keys, then the email against ADMIN_EMAILS.

const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
const decode = (s) => JSON.parse(new TextDecoder().decode(b64url(s)));

let certCache = { at: 0, team: "", keys: [] };

async function teamKeys(team, fetchImpl = fetch) {
  if (certCache.team === team && Date.now() - certCache.at < 3600_000) return certCache.keys;
  const r = await fetchImpl(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("Access certs unavailable");
  const { keys } = await r.json();
  certCache = { at: Date.now(), team, keys };
  return keys;
}

export function resetAccessCache() { certCache = { at: 0, team: "", keys: [] }; }

/** Returns the signed-in admin's email, or null. */
export async function adminEmail(req, env, now = Date.now()) {
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD || !env.ADMIN_EMAILS) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try { header = decode(parts[0]); payload = decode(parts[1]); } catch { return null; }
  if (header.alg !== "RS256") return null;
  const jwk = (await teamKeys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const aud = [].concat(payload.aud || []);
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  if (!payload.exp || payload.exp * 1000 < now) return null;
  const email = String(payload.email || "").toLowerCase();
  const allowed = env.ADMIN_EMAILS.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(email) ? email : null;
}
