// Daily counts, one row per day, program and tool. No IP address, no request text except names of things we lack.
// Is this one of us? Either ?us=1, or the address is ours. Ours is in the secret OUR_ADDRESS (numbers.mjs in our private repo keeps it up to date).
// The visitor's address is only compared, never kept. IPv6: the first half is the home network, the rest changes by itself.
const net = (ip) => { const [a, b] = ip.split("::").map((s) => s.split(":").filter(Boolean)); return (b ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a).slice(0, 4).join(":"); };
export const mine = (req, env) => +(new URL(req.url).searchParams.has("us") || (env?.OUR_ADDRESS || "").split(" ").filter(Boolean).map(net).includes(net(req.headers.get("cf-connecting-ip") || "none")));
const ADD = "INSERT INTO usage (day, server, ours, client, what, n) VALUES (?1, ?2, ?3, ?4, ?5, 1) ON CONFLICT DO UPDATE SET n = n + 1";
const short = (s, len) => String(s || "unknown").toLowerCase().trim().slice(0, len);

export function rows(req, server, msg, res, now = Date.now(), env) {
  const at = new Date(now).toISOString(), ours = mine(req, env);
  // Everyone who added the tool from Claude's directory calls as "Claude-User"; the second header says from which app: ClaudeCode, Cowork or ClaudeAI.
  const agent = [(req.headers.get("user-agent") || "").split(/[\/\s]/)[0], req.headers.get("x-anthropic-client")].filter(Boolean).join(":");
  const row = (client, what) => [at.slice(0, 10), server, ours, short(client, 40), what];
  if (msg.method === "initialize") return [row(msg.params?.clientInfo?.name || agent, "connect")];
  if (msg.method !== "tools/call" || !res?.result) return [];
  if (res.result.isError) return [row(agent, "error")];
  const missing = res.result.structuredContent?.missing || [];
  const slot = at.slice(11, 15) + "0"; // ten-minute slot, so calls for one job count as one visit
  return [row(agent, `call:${msg.params.name}`), row(agent, `slot:${slot}`), ...missing.slice(0, 20).map((m) => row(agent, `missing:${short(m.asked ?? m, 40)}`))];
}

export function count(env, ctx, req, server, msg, res) {
  if (!env.USAGE) return;
  const all = rows(req, server, msg, res, Date.now(), env);
  if (all.length) ctx.waitUntil(env.USAGE.batch(all.map((r) => env.USAGE.prepare(ADD).bind(...r))).catch((e) => console.error(String(e))));
}

// numbers.mjs looks for this header to see that our address is still right. Only we get it.
export function known(res, req, env) {
  if (!mine(req, env)) return res;
  const out = new Response(res.body, res); out.headers.set("x-ours", "1"); return out;
}

// How far a visitor got on the search page, sent by the page itself, so a program that only fetches the page never counts as a person. Words only from this list: nothing the visitor typed.
// ran: the script ran. hand: first touch, key or scroll. search: a search was started. people, nobody, error: how it ended. offer: the way to go on was on the screen. demo: they touched the demo. free, pay, listed: which way they took.
const STEP = /^(ran|hand|search|people|nobody|error|offer|demo|free|pay|listed)$/;
// "mozilla" is a real browser, "browser-claim" only says it is one. The short form of program() in video-sound-effects/src/usage.js.
const program = (req) => {
  const ua = (req.headers.get("user-agent") || "").toLowerCase(), to = req.headers.get("sec-fetch-dest");
  if (/(?<!cu)bot|crawl|spider|slurp|preview|headlesschrome|lighthouse/.test(ua)) return "bot:other";
  if (!ua.startsWith("mozilla/")) return short(ua.split(/[\/\s]/)[0], 40);
  return to === "document" || (to === "empty" && req.headers.get("sec-fetch-site") === "same-origin") ? "mozilla" : "browser-claim";
};
const save = (env, ctx, req, what) => { if (env.USAGE) ctx.waitUntil(env.USAGE.prepare(ADD).bind(new Date().toISOString().slice(0, 10), "find-buyers", mine(req, env), program(req), what).run().catch((e) => console.error(String(e)))); };
export const opened = (env, ctx, req) => save(env, ctx, req, "page:open:find");
export async function step(env, ctx, req) {
  const what = (await req.text()).slice(0, 20); if (STEP.test(what)) save(env, ctx, req, `page:step:find:${what}`);
  return new Response(null, { status: 204 });
}
