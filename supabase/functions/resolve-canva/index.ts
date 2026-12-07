// Expands a Canva short link (canva.link/abc123 or canva.com/d/abc123) to the full
// design URL, so VidFlip can turn it into Canva's embeddable player.
// Browsers can't read cross-site redirects, so this tiny function does it server-side.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const SHORT = /^https:\/\/(canva\.link\/[A-Za-z0-9_-]{4,40}|(www\.)?canva\.com\/d\/[A-Za-z0-9_-]{4,40})\/?$/;
const FULL = /^https:\/\/www\.canva\.com\/design\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\//;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const out = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  try {
    const { url } = await req.json();
    if (typeof url !== "string" || !SHORT.test(url.trim())) return out({ error: "not a Canva short link" }, 400);
    let u = url.trim();
    for (let hop = 0; hop < 5; hop++) {
      const r = await fetch(u, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 (compatible; VidFlip link check)" } });
      const loc = r.headers.get("location");
      await r.body?.cancel();
      if (!loc) break;
      u = new URL(loc, u).href;
      if (FULL.test(u)) return out({ url: u });
    }
    return out({ error: "could not expand link", last: u }, 422);
  } catch (_e) {
    return out({ error: "bad request" }, 400);
  }
});
