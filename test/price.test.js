import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { adminWallet, loginAs, newAgent, resetDatabase, teardown } from "./helpers/setup.js";
import { generateRegistryKeyPair, signDocument } from "../src/registry/sign.js";
import { CANDLES_FORMAT, getPrice, PRICE_FORMAT, readHubCandles, readHubPrice, resetPrice } from "../src/services/price.js";
import { resetSettingsCache, saveGroup } from "../src/services/settings.js";
import { cleanBlock, renderBlock } from "../src/site/blocks.js";

const key = generateRegistryKeyPair();
let hub, admin, answer, asked = [], ledgerCalls = 0, ledgerPrice = 0.7;
const price = (extra = {}) => ({ format: PRICE_FORMAT, hub: "x", issued_at: new Date().toISOString(), rlusd: 0.741, at: new Date().toISOString(), change_24h: -1.5, supply: 728989124, supply_at: new Date().toISOString(), ...extra });
const sign = (doc, k = key) => { const document = JSON.stringify(doc); return { document, signature: signDocument(document, k.privateKey), key_id: k.keyId }; };
const ledger = { readPrice: async () => { ledgerCalls += 1; if (!ledgerPrice) throw new Error("down"); return ledgerPrice; }, readSupply: async () => { throw new Error("not supported"); } };
const set = (values) => { for (const [k, v] of Object.entries(values)) process.env[k] = v; resetSettingsCache(); };

before(async () => {
  hub = http.createServer((req, res) => { asked.push(req.url); if (!answer) { res.statusCode = 404; return res.end("{}"); } return res.end(JSON.stringify(answer)); });
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { REGISTRY_URL: `http://127.0.0.1:${hub.address().port}/api/v1/registry/modules`, REGISTRY_PUBLIC_KEY: key.publicKey });
  await resetDatabase();
  admin = await newAgent();
  await loginAs(admin, adminWallet.classicAddress);
});
beforeEach(() => { resetPrice(ledger); asked = []; ledgerCalls = 0; ledgerPrice = 0.7; answer = sign(price()); });
after(async () => { hub.close(); await teardown(); });

test("the price comes from the hub, once a minute, for everybody", async () => {
  const visitor = await newAgent();
  const all = await Promise.all([visitor.get("/api/v1/price"), visitor.get("/api/v1/price"), admin.get("/api/v1/price")]);
  for (const r of all) assert.deepEqual([r.status, r.body.rlusd, r.body.change_24h, r.body.supply, r.body.source], [200, 0.741, -1.5, 728989124, "hub"]);
  assert.deepEqual(asked, ["/api/v1/price"]);
  assert.equal(ledgerCalls, 0);
});

test("hub down, unknown to it, wrong signature or old price: the ledger answers, and the hub gets a pause", async () => {
  for (const bad of [null, sign(price(), generateRegistryKeyPair()), sign(price({ at: new Date(Date.now() - 6 * 60_000).toISOString() })), sign(price({ format: "other/1" })), sign(price({ rlusd: -1 }))]) {
    resetPrice(ledger);
    asked = [];
    answer = bad;
    const p = await getPrice();
    assert.deepEqual([p.rlusd, p.source, p.change_24h, p.supply, asked.length], [0.7, "ledger", null, null, 1]);
  }
});

test("a changed document is refused", () => {
  const good = sign(price());
  assert.equal(readHubPrice(good, [key.publicKey]).rlusd, 0.741);
  assert.throws(() => readHubPrice({ ...good, document: good.document.replace("0.741", "9.741") }, [key.publicKey]), /signature/);
  assert.throws(() => readHubPrice(good, []), /signature/);
});

test("check-in off: the hub is not asked", async () => {
  await saveGroup("modules", { "hub.checkin": "" }, { actor: "test", ip: "" });
  assert.equal((await getPrice()).source, "ledger");
  assert.deepEqual(asked, []);
  await saveGroup("modules", { "hub.checkin": "1" }, { actor: "test", ip: "" });
});

test("no source: the page says so and still works", async () => {
  answer = null;
  ledgerPrice = 0;
  const r = await admin.get("/api/v1/price");
  assert.deepEqual([r.status, r.body.code], [503, "NO_PRICE"]);
  for (const u of ["/", "/account", "/admin"]) assert.match((await admin.get(u).expect(200)).text, /data-price/);
});

test("switched off: no price anywhere, nobody is asked", async () => {
  set({ PRICE_SHOW: "0" });
  assert.equal((await admin.get("/api/v1/price")).status, 404);
  for (const u of ["/", "/account", "/admin"]) assert.doesNotMatch((await admin.get(u).expect(200)).text, /data-price/);
  set({ PRICE_SHOW: "1" });
  assert.deepEqual(asked, []);
});

test("on a test network: the mainnet price from the hub, marked, never from the test ledger", async () => {
  set({ XRPL_NETWORK: "testnet" });
  assert.equal((await getPrice()).source, "hub");
  assert.match((await admin.get("/")).text, /XRP price \(mainnet\)/);
  resetPrice(ledger);
  answer = null;
  assert.equal(await getPrice(), null);
  assert.equal(ledgerCalls, 0);
  set({ XRPL_NETWORK: "mainnet" });
  assert.doesNotMatch((await admin.get("/")).text, /\(mainnet\)/);
});

test("the page block: price and supply, or the price only", () => {
  const html = (show) => renderBlock("xrp", cleanBlock("xrp", { title: "XRP <b>", show }));
  assert.match(html("both"), /XRP &lt;b&gt;[\s\S]*data-p="rlusd"[\s\S]*data-p="supply"/);
  assert.doesNotMatch(html("price"), /data-p="supply"/);
});

test("price history: only signed candles of the asked interval, broken rows dropped", () => {
  const doc = (over = {}) => ({ format: CANDLES_FORMAT, interval: "15m", issued_at: new Date().toISOString(), candles: [[1800, 0.7, 0.75, 0.69, 0.72], [2700, 0.72, 0.7, 0.71, 0.71], [3600, 0.72, 0.73, 0.71, -1]], ...over });
  const good = sign(doc());
  assert.deepEqual(readHubCandles(good, [key.publicKey], "15m"), [[1800, 0.7, 0.75, 0.69, 0.72]], "high below low and negative prices are dropped");
  assert.throws(() => readHubCandles({ ...good, document: good.document.replace("0.75", "9.75") }, [key.publicKey], "15m"), /signature/);
  assert.throws(() => readHubCandles(good, [key.publicKey], "1h"), /format/, "another interval than asked");
  assert.throws(() => readHubCandles(sign(doc({ issued_at: "2020-01-01T00:00:00Z" })), [key.publicKey], "15m"), /too old/);
});
