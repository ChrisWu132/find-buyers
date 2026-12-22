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
