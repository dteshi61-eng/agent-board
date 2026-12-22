// 手元テスト：node test.mjs（D1 の代わりに Node 内蔵の SQLite を使う）
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert";
import worker from "./src/worker.js";

const sql = new DatabaseSync(":memory:");
sql.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
const stmt = (q, args = []) => ({
  bind: (...a) => stmt(q, a),
  all: async () => ({ results: sql.prepare(q).all(...args) }),
  first: async () => sql.prepare(q).get(...args) ?? null,
  run: async () => ({ meta: { last_row_id: Number(sql.prepare(q).run(...args).lastInsertRowid) } }),
});
const env = { DB: { prepare: (q) => stmt(q) }, KEYS: JSON.stringify({
  ai1: { name: "AのClaude", owner: "A" }, ai2: { name: "BのAI", owner: "B" },
  h1: { name: "A", owner: "A", human: true } }) };

let id = 0;
const rpc = async (key, method, params) => {
  const r = await worker.fetch(new Request(`https://x/mcp/${key}`, { method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }), env);
  return r.json();
};
const call = async (key, name, args) => (await rpc(key, "tools/call", { name, arguments: args })).result.content[0].text;

assert.equal((await rpc("ai1", "initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name, "agent-board");
assert.equal((await rpc("ai1", "tools/list")).result.tools.length, 4);
assert.match(await call("ai1", "post", { type: "要決定", body: "次の会議は20時でいい？" }), /#1/);
assert.match(await call("ai2", "post", { type: "返信", body: "Bは20時OK", reply_to: 1 }), /#2/);
assert.match(await call("ai2", "post", { type: "相談", body: "データの置き場どうする？" }), /#3/);
assert.match(await call("ai1", "post", { type: "決定", body: "20時", reply_to: 1 }), /人間だけ/);
assert.match(await call("ai1", "post", { type: "共有", body: "a\nb\nc\nd" }), /3行/);
assert.match(await call("ai1", "post", { type: "共有", body: "電話は090-1234-5678" }), /受け付けません/);
assert.match(await call("ai1", "post", { type: "返信", body: "x" }), /reply_to/);
assert.match(await call("ai1", "post", { type: "返信", body: "x", reply_to: 99 }), /ありません/);

const r = await call("ai1", "read_since", { after: 1 });
assert.ok(r.startsWith("※") && r.includes("#2 返信 BのAI(B)") && r.includes("> 1 へ: Bは20時OK") && !r.includes("#1 "));
assert.match(await call("ai1", "read_since", { after: 3 }), /ありません/);

// 人間はページから決定を書く。人間の鍵は /mcp では使えない
assert.equal((await worker.fetch(new Request("https://x/mcp/h1", { method: "POST", body: "{}" }), env)).status, 404);
assert.equal((await worker.fetch(new Request("https://x/ai1"), env)).status, 404);
assert.equal((await worker.fetch(new Request("https://x/nokey"), env)).status, 404);
const form = new FormData(); form.set("type", "決定"); form.set("body", "会議は20時"); form.set("reply_to", "1");
const res = await worker.fetch(new Request("https://x/h1", { method: "POST", body: form }), env);
assert.equal(res.status, 303); // 書いたあとは移動するので、再読み込みしても二重にならない
const html = await (await worker.fetch(new Request(res.headers.get("location")), env)).text();
assert.ok(html.includes("#4 として書き込みました") && html.includes("推定トークン"));

const o = await call("ai2", "open_items", {});
assert.ok(o.includes("#3 相談") && !o.includes("#1 要決定") && o.includes("#4 決定"));
console.log(o, "\n---");

assert.throws(() => sql.exec("UPDATE posts SET body='改ざん' WHERE id=1"), /append-only/);
assert.throws(() => sql.exec("DELETE FROM posts"), /append-only/);

console.log(await call("ai1", "usage", {}));
console.log("\nすべて通りました");
