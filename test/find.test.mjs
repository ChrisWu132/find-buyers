import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker, { mcp } from "../src/worker.js";
import { judge, find, phrases } from "../src/find.js";

const ask = { words: ["note taking app"], rivals: ["Notion", "Evernote"] };
const say = (text, title = "") => judge({ title, text }, ask)?.kind;
const post = (n, text) => ({ url: `https://example.com/${n}`, by: `p${n}`, at: new Date().toISOString(), title: "", text });
const ai = { run: async (_, { messages }) => ({ response: JSON.stringify({ posts: [...messages[1].content.matchAll(/#(\d+)/g)].map((m) => ({ n: +m[1], kind: "asking", why: "wants one" })) }) }) };

test("keeps people who ask or complain, drops ads and other meanings", () => {
  assert.equal(say("I'm looking for a new simple note taking app, any ideas?"), "asking");
  assert.equal(say("Does anyone know a good app for note taking on Linux?"), "asking");
  assert.equal(say("Evernote raised the price again and I am leaving."), "complaining");
  assert.equal(say("I built a note taking app, check it out! Looking for users."), undefined);
  assert.equal(say("We should recommend against the notion that this is fine for us."), undefined);
  assert.equal(say("The weather is nice and I need a coat for tomorrow."), undefined);
});
test("one bad source does not lose the others, and unsafe links are dropped", async () => {
  const r = await find(ask, ai, { good: async () => [post(1, "I'm looking for a note taking app, what do you use?"), { ...post(2, "I'm looking for a note taking app, anyone?"), url: "javascript:alert(1)" }], bad: async () => { throw new Error("down"); } });
  assert.deepEqual(r.found.map((f) => f.url), ["https://example.com/1"]); assert.deepEqual(r.sources_not_answering, ["bad"]);
});
test("a slow or failing source takes no time from the others, is left alone, and is named", async () => {
  let open = 0, most = 0, bad = 0, n = 0; const slow = async () => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 5)); open--; return []; };
  const r = await find(ask, ai, { slow, down: async () => { bad++; throw new Error("rate limit"); }, partly: async () => { if (n++) return []; throw new Error("timeout"); } });
  assert.equal(most, 2); assert.equal(bad, 2); assert.deepEqual([r.sources_not_answering, r.sources_partly_answering], [["down"], ["partly"]]);
});
test("a source that keeps answering slowly is cut short and named", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() }); let n = 0;
  const r = await find(ask, ai, { slow: async () => { n++; t.mock.timers.tick(5000); return []; } });
  assert.ok(n < 6); assert.deepEqual(r.sources_partly_answering, ["slow"]);
});
test("one run stays under 50 requests", () => assert.ok(phrases({ words: ["a1", "b1"], rivals: ["c1", "d1"] }).length * 3 + 6 < 50));

function env() {
  const db = new DatabaseSync(":memory:"); db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const prep = (sql) => { let a = []; const nums = [...sql.matchAll(/\?(\d)/g)].map((m) => +m[1]), use = () => Object.fromEntries([...new Set(nums)].map((n) => [`?${n}`, a[n - 1]])); const s = db.prepare(sql); return { bind(...x) { a = x; return this; }, async first() { return s.get(use()) || null; }, async all() { return { results: s.all(use()) }; }, async run() { return s.run(use()); } }; };
  return { db, DB: { prepare: prep, batch: (all) => Promise.all(all.map((x) => x.run())) }, AI: ai, LIMIT: { limit: async () => ({ success: true }) }, ASSETS: { fetch: async () => new Response("page") } };
}
const session = "cs_live_" + "a".repeat(50), call = (e, path, body) => worker.fetch(new Request("https://anvolworks.com/find" + path, body && { method: "POST", body: JSON.stringify(body) }), e, { waitUntil() {} });

test("a payment opens one watch, and only its key opens it", async () => {
  const e = env(), a = (await call(e, `/start?session_id=${session}`)).headers.get("location"), b = (await call(e, `/start?session_id=${session}`)).headers.get("location");
  assert.equal(a, b); assert.equal((await call(e, "/start?session_id=cs_test_x")).status, 400);
  const key = a.split("#")[1]; assert.equal((await call(e, "/api/read", { key: "x".repeat(44) })).status, 400);
  const set = await (await call(e, "/api/set", { key, words: ["note taking app"], rivals: ["Notion"] })).json(); assert.deepEqual(set.words, ["note taking app"]); assert.equal(set.active, true);
});
test("the daily run fills a watch once a day, and skips stopped or ended ones", async () => {
  const e = env(), key = (await call(e, `/start?session_id=${session}`)).headers.get("location").split("#")[1]; await call(e, "/api/set", { key, words: ["note taking app"] });
  let calls = 0; const real = globalThis.fetch; globalThis.fetch = async (u) => { calls++; return Response.json(String(u).includes("algolia") ? { hits: [{ objectID: "7", author: "ann", created_at: new Date().toISOString(), comment_text: "I'm looking for a <b>note taking app</b>, what do you use?" }] } : { posts: [], comments: [], items: [] }); };
  try {
    await worker.scheduled({}, e); assert.equal((await (await call(e, "/api/read", { key })).json()).found.length, 1);
    const n = calls; await worker.scheduled({}, e); assert.equal(calls, n);
    e.db.exec("UPDATE watches SET due = 0, stopped = 1"); await worker.scheduled({}, e); assert.equal(calls, n);
    e.db.exec("UPDATE watches SET stopped = 0, ends = 5"); await worker.scheduled({}, e); assert.equal(calls, n); assert.equal(e.db.prepare("SELECT COUNT(*) n FROM finds").get().n, 0);
  } finally { globalThis.fetch = real; }
});
test("a watch says which source it could not search, and looks at its first 90 days again the next day", async () => {
  const e = env(), key = (await call(e, `/start?session_id=${session}`)).headers.get("location").split("#")[1]; await call(e, "/api/set", { key, words: ["note taking app"] });
  const real = globalThis.fetch, since = []; let up = false; globalThis.fetch = async (u) => { const s = new URL(u).searchParams.get("since"); if (s) since.push(Math.round((Date.now() - Date.parse(s)) / 864e5)); if (!up && String(u).includes("lemmy")) return new Response("{}", { status: 400 }); return Response.json({ hits: [], posts: [], comments: [] }); };
  const read = async () => (await call(e, "/api/read", { key })).json(), feed = async () => (await call(e, `/feed?key=${key}`)).text(), run = async () => { e.db.exec("UPDATE watches SET due = 0"); since.length = 0; await worker.scheduled({}, e); };
  try {
    await run(); assert.deepEqual((await read()).sources_not_answering, ["Lemmy"]); assert.match(await feed(), /Not searched on .*Lemmy/);
    up = true; await run(); assert.equal(since[0], 90); assert.deepEqual((await read()).sources_not_answering, []); assert.ok(!(await feed()).includes("Lemmy"));
    await run(); assert.equal(since[0], 4);
  } finally { globalThis.fetch = real; }
});
test("a web search asks the sources once when the model fails, and is not kept when a source is missing", async () => {
  const e = env(), real = globalThis.fetch; let calls = 0, up = false; globalThis.fetch = async (u) => { calls++; if (!up && String(u).includes("lemmy")) return new Response("{}", { status: 400 }); return Response.json({ hits: [{ objectID: "7", author: "ann", created_at: new Date().toISOString(), comment_text: "I'm looking for a note taking app, what do you use?" }], posts: [], comments: [] }); };
  const go = async () => { calls = 0; return (await call(e, "/api/search", { words: ["note taking app"] })).json(); };
  try {
    assert.deepEqual((await go()).sources_not_answering, ["Lemmy"]); const once = calls; up = true; assert.deepEqual((await go()).sources_not_answering, []); await go(); assert.equal(calls, 0);
    e.db.exec("DELETE FROM searches"); e.AI = { run: async () => { throw new Error("used up"); } }; const r = await go(); assert.equal(r.checked, false); assert.equal(r.found.length, 1); assert.ok(calls <= once);
  } finally { globalThis.fetch = real; }
});
test("feed escapes what strangers wrote", async () => {
  const e = env(), key = (await call(e, `/start?session_id=${session}`)).headers.get("location").split("#")[1]; e.db.exec("UPDATE watches SET words = '[\"x\"]'");
  e.db.prepare("INSERT INTO finds VALUES (?, 'https://e.com', 1, ?)").run(key, JSON.stringify({ why: "<script>", quote: "a & b", url: "https://e.com", date: "2026-12-22" }));
  const t = await (await call(e, `/feed?key=${key}`)).text(); assert.ok(!t.includes("<script>") && t.includes("&#38;"));
});
test("MCP lists tools and explains bad input", async () => {
  assert.equal((await mcp({ id: 1, method: "tools/list" }, {})).result.tools.length, 2);
  const r = await mcp({ id: 2, method: "tools/call", params: { name: "find_people_asking", arguments: { words: [] } } }, {}); assert.ok(r.result.isError && /words/.test(r.result.content[0].text));
});
test("a watch that fails waits its turn, keeps its first 90 days and does not block others", async () => {
  const e = env(), open = async (c) => (await call(e, `/start?session_id=cs_live_${c.repeat(50)}`)).headers.get("location").split("#")[1], a = await open("a"), b = await open("b");
  await call(e, "/api/set", { key: a, words: ["first"] }); await call(e, "/api/set", { key: b, words: ["second"] });
  const real = globalThis.fetch, asked = []; globalThis.fetch = async (u) => { asked.push(decodeURIComponent(String(u))); throw new Error("down"); };
  try { await worker.scheduled({}, e); await worker.scheduled({}, e); } finally { globalThis.fetch = real; }
  assert.ok(asked.some((u) => u.includes("first")) && asked.some((u) => u.includes("second")));
  assert.equal(e.db.prepare("SELECT COUNT(*) n FROM watches WHERE last_run = 0 AND due > 0").get().n, 2);
});
test("counts how far a visitor got, and nothing they typed", async () => {
  const rows = [], e = { ...env(), USAGE: { prepare: () => ({ bind: (...a) => ({ run: async () => { rows.push(a); } }) }) } }, browser = { "user-agent": "Mozilla/5.0", "sec-fetch-dest": "document" };
  const go = (path, init) => worker.fetch(new Request("https://anvolworks.com/find" + path, init), e, { waitUntil() {} });
  await go("/", { headers: browser }); await go("/privacy", { headers: browser });
  assert.equal((await go("/step", { method: "POST", body: "pay", headers: { ...browser, "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" } })).status, 204);
  await go("/step?us=1", { method: "POST", body: "offer", headers: browser }); await go("/step", { method: "POST", body: "my secret product", headers: browser }); await go("/", { headers: { "user-agent": "curl/8" } });
  assert.deepEqual(rows.map((r) => r.slice(2)), [[0, "mozilla", "page:open:find"], [0, "mozilla", "page:step:find:pay"], [1, "mozilla", "page:step:find:offer"], [0, "curl", "page:open:find"]]);
});
