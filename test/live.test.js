// Live wallet updates: one XRPL connection follows the accounts of open pages, also after a lost connection.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import ws from "ws";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, getApp, query } from "./helpers/setup.js";

const me = xrpl.Wallet.generate().classicAddress;
const other = xrpl.Wallet.generate().classicAddress;
let node, server, port, watch;
const commands = [];
const sockets = new Set();
const until = async (fn) => {
  for (let i = 0; i < 100; i++) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};
const tx = (to, extra = {}) => ({
  type: "transaction", validated: true, hash: "A".repeat(64), engine_result: "tesSUCCESS", tx_json: { TransactionType: "Payment", Account: other, Destination: to },
  meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [{ ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: to } } }] }, ...extra
});
const broadcast = (m) => sockets.forEach((s) => s.send(JSON.stringify(m)));
const subscribed = (kind = "subscribe") => commands.filter((c) => c.command === kind).flatMap((c) => c.accounts || []);

before(async () => {
  await resetDatabase();
  node = new ws.Server({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => node.once("listening", r));
  node.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
    s.on("message", (d) => {
      const c = JSON.parse(d);
      commands.push(c);
      s.send(JSON.stringify({ id: c.id, status: "success", type: "response", result: c.command === "server_info" ? { info: { network_id: 1, build_version: "2.0.0" } } : {} }));
    });
  });
  await query("INSERT INTO app_setting (setting_key, value_json, is_secret, updated_by) VALUES ('xrpl.node_primary', ?, 0, 'test')", [JSON.stringify(`ws://127.0.0.1:${node.address().port}`)]);
  watch = await import("../src/xrpl/watch.js");
  server = getApp().listen(0);
  port = server.address().port;
});
after(async () => {
  server.closeAllConnections();
  server.close();
  await teardown();
  for (const s of sockets) s.terminate();
  node.close();
});

describe("live wallet updates", () => {
  test("which accounts a transaction touched", () => {
    const t = tx(me);
    t.meta.AffectedNodes.push({ ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { HighLimit: { issuer: "rHigh" }, LowLimit: { issuer: "rLow" } } } }, { DeletedNode: { LedgerEntryType: "Offer" } });
    assert.deepEqual([...watch.touchedAccounts(t)].sort(), [me, other, "rHigh", "rLow"].sort());
    assert.equal(watch.touchedAccounts({}).size, 0);
  });

  test("the page is told about its own confirmed transactions, also after a lost connection", async () => {
    const a = await newAgent();
    await a.get("/api/v1/wallet/events").expect(401);
    const { token } = await loginAs(a, me);
    let text = "";
    const req = http.get({ port, path: "/api/v1/wallet/events", headers: { cookie: `xt_session=${token}` } }, (res) => {
      assert.match(res.headers["content-type"], /event-stream/);
      res.on("data", (d) => (text += d));
      res.on("error", () => {});
    });
    req.on("error", () => {});
    assert.ok(await until(() => text.includes("event: ready") && subscribed().includes(me)), "subscribed");
    broadcast(tx(other));
    broadcast(tx(me, { validated: false }));
    broadcast(tx(me, { hash: "B".repeat(64) }));
    assert.ok(await until(() => text.includes("B".repeat(64))));
    assert.ok(!text.includes("A".repeat(64)), "nothing about other accounts or unconfirmed transactions");

    commands.length = 0;
    const seen = text.match(/event: changed/g).length;
    for (const s of sockets) s.terminate();
    assert.ok(await until(() => subscribed().includes(me)), "followed again on the new connection");
    assert.ok(await until(() => text.match(/event: changed/g).length > seen), "asks the page to load again");

    req.destroy();
    assert.ok(await until(() => subscribed("unsubscribe").includes(me)), "no longer followed when the page is closed");
  });
});
