// Feature a pool: orders go to a fake hub (never a real one), the payment is built from the hub's order only.
import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { newAgent, resetDatabase, teardown } from "./helpers/setup.js";
import { hubPath, resetAmmCache } from "../src/routes/amm.js";
import { featurePaymentTx, featurePaymentInScope, evaluateFeaturePayment } from "../src/routes/featured.js";
import { resetSettingsCache } from "../src/services/settings.js";
import { RLUSD } from "../src/xrpl/market.js";

const POOL = "rJJX14WQevaYXYpwTeLPm6aCokH5UxDT1g";
const SALES = "rnitAGRhXAtmADHsw35GbqQ66bGwDVLBV4";
const BUYER = "rECCRdjKp5p9DUse3JsBdvjyWgPzZ5owMu";
const KEY = "a".repeat(32);
const order = (x = {}) => ({ order_no: 123456789, status: "open", pool: POOL, pair: "XRP/bull", package: "basic", days: 7, currency: "XRP", amount: "15", paid: "0", issuer: null, destination: SALES, destination_tag: 123456789, memo: "123456789", ...x });
const memoText = (tx) => tx.Memos.map((m) => Buffer.from(m.Memo.MemoData, "hex").toString("utf8"));
let hub, asked = [];

before(async () => {
  hub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      asked.push({ method: req.method, url: req.url, body: body ? JSON.parse(body) : null });
      res.setHeader("Content-Type", "application/json");
      if (req.url.startsWith("/api/v1/amm/featured/offer")) return res.end(JSON.stringify({ ok: true, available: true, pool: { id: POOL, pair: "XRP/bull" } }));
      if (req.method === "POST" && req.url === "/api/v1/amm/featured/orders") { res.statusCode = 201; return res.end(JSON.stringify({ ok: true, order: order(), key: KEY })); }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => hub.listen(0, "127.0.0.1", r));
  process.env.AMM_HUB_URL = `http://127.0.0.1:${hub.address().port}`;
  resetSettingsCache();
  await resetDatabase();
});
beforeEach(() => { asked = []; resetAmmCache(); });
after(async () => { delete process.env.AMM_HUB_URL; hub.close(); await teardown(); });

test("the hub's featured routes pass only with checked parameters", () => {
  assert.equal(hubPath("/featured/offer", { pool: POOL }).path, `/featured/offer?pool=${POOL}`);
  assert.equal(hubPath("/featured/offer", { pool: "x&y=1" }), null);
  assert.equal(hubPath("/featured/orders/123456789", { key: KEY }).path, `/featured/orders/123456789?key=${KEY}`);
  assert.equal(hubPath("/featured/orders/123456789", { key: "nope" }), null);
  assert.equal(hubPath("/featured/orders/12", { key: KEY }), null);
});

test("an order goes to the hub as checked fields only; bad ones never leave the app", async () => {
  const visitor = await newAgent();
  const ok = await visitor.post("/api/amm/featured/orders").send({ pool: POOL, package: "individual", days: 45, currency: "RLUSD", extra: "dropped" });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.key, KEY);
  assert.equal(ok.body.wallet_pay, ok.body.network === "mainnet", "wallet payments on mainnet only (the hub reads mainnet)");
  assert.deepEqual(asked.at(-1).body, { pool: POOL, package: "individual", currency: "RLUSD", days: 45 });
  const n = asked.length;
  for (const bad of [{ pool: "x", package: "basic", currency: "XRP" }, { pool: POOL, package: "gold", currency: "XRP" }, { pool: POOL, package: "basic", currency: "BTC" }, { pool: POOL, package: "individual", days: "4.5", currency: "XRP" }]) {
    assert.equal((await visitor.post("/api/amm/featured/orders").send(bad)).status, 400);
  }
  assert.equal(asked.length, n, "nothing sent to the hub");
  const foreign = await visitor.post("/api/amm/featured/orders").set("Origin", "https://evil.example").send({ pool: POOL, package: "basic", currency: "XRP" });
  assert.equal(foreign.status, 403);
  const offer = await visitor.get(`/api/amm/featured/offer?pool=${POOL}`);
  assert.equal(offer.body.available, true);
});

test("paying needs a session", async () => {
  const visitor = await newAgent();
  const r = await visitor.post("/api/v1/featured/pay/start").send({ order_no: "123456789", key: KEY });
  assert.ok([401, 403].includes(r.status));
});

test("the payment is built from the hub's order: tag, memos, XRP drops or RLUSD of the real issuer, the rest when underpaid", () => {
  const x = featurePaymentTx(BUYER, order());
  assert.deepEqual([x.tx.Destination, x.tx.Amount, x.tx.DestinationTag, x.due], [SALES, "15000000", 123456789, "15"]);
  assert.deepEqual(memoText(x.tx), ["Featured a pool with XRPL TOOLS by xrpl.army", "123456789"]);
  const r = featurePaymentTx(BUYER, order({ currency: "RLUSD", amount: "37.5", issuer: RLUSD.issuer, paid: "10.25" }));
  assert.deepEqual(r.tx.Amount, { currency: RLUSD.currency, issuer: RLUSD.issuer, value: "27.25" });
  assert.equal(featurePaymentTx(BUYER, order({ currency: "RLUSD", issuer: BUYER })).code, "BAD_ORDER", "no other issuer");
  assert.equal(featurePaymentTx(BUYER, order({ status: "paid" })).code, "ALREADY_PAID");
  assert.equal(featurePaymentTx(BUYER, order({ status: "expired" })).code, "ORDER_EXPIRED");
  assert.equal(featurePaymentTx(SALES, order()).code, "SELF");
  assert.equal(featurePaymentTx(BUYER, order({ destination: "nope" })).code, "BAD_ORDER");
});

test("before signing and on the ledger, it must be exactly that payment", () => {
  const { tx } = featurePaymentTx(BUYER, order());
  const prepared = { ...tx, Sequence: 5, Fee: "12", LastLedgerSequence: 99 };
  assert.ok(featurePaymentInScope(prepared, tx));
  assert.equal(featurePaymentInScope({ ...prepared, Destination: BUYER }, tx), false);
  assert.equal(featurePaymentInScope({ ...prepared, Amount: "1" }, tx), false);
  assert.equal(featurePaymentInScope({ ...prepared, Flags: 0x00020000 }, tx), false, "no partial payment");
  assert.equal(featurePaymentInScope({ ...prepared, SendMax: "20000000" }, tx), false);
  assert.equal(featurePaymentInScope({ ...prepared, Memos: [] }, tx), false);
  const ledger = (over = {}, result = "tesSUCCESS") => ({ validated: true, ledger_index: 7, tx_json: { ...prepared, ...over }, meta: { TransactionResult: result } });
  assert.equal(evaluateFeaturePayment(ledger(), tx).state, "success");
  assert.equal(evaluateFeaturePayment({ ...ledger(), validated: false }, tx).state, "pending");
  assert.deepEqual(evaluateFeaturePayment(ledger({}, "tecUNFUNDED_PAYMENT"), tx), { state: "failed", code: "tecUNFUNDED_PAYMENT", ledger_index: 7 });
  assert.equal(evaluateFeaturePayment(ledger({ DestinationTag: 1 }), tx).state, "mismatch");
  const { Amount, ...v2 } = prepared; // API v2 names it DeliverMax
  assert.equal(evaluateFeaturePayment({ validated: true, tx_json: { ...v2, DeliverMax: Amount }, meta: { TransactionResult: "tesSUCCESS" } }, tx).state, "success");
});
