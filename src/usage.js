// Daily counts, one row per day, program and tool. No IP address, no request text except names of things we lack.
// Add ?us=1 to the server URL for our own tests, so they are counted apart from strangers.
const ADD = "INSERT INTO usage (day, server, ours, client, what, n) VALUES (?1, ?2, ?3, ?4, ?5, 1) ON CONFLICT DO UPDATE SET n = n + 1";
const short = (s, len) => String(s || "unknown").toLowerCase().trim().slice(0, len);

export function rows(req, server, msg, res, now = Date.now()) {
  const at = new Date(now).toISOString(), ours = new URL(req.url).searchParams.has("us") ? 1 : 0;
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

export function count(env, ctx, ...args) {
  if (!env.USAGE) return;
  const all = rows(...args);
  if (all.length) ctx.waitUntil(env.USAGE.batch(all.map((r) => env.USAGE.prepare(ADD).bind(...r))).catch((e) => console.error(String(e))));
}
