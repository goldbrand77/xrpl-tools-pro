// Swap any token in its XRP pool (AMM universe, phase 3) against a fake XRPL node and a replaced Xaman.
// The token comes from the node's amm_info, never from the page; a missing trust line goes into the same Batch.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, query } from "./helpers/setup.js";
import { startFakeXrpl } from "./helpers/fake-xrpl.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";
import * as sw from "../src/xrpl/swap.js";

const { Payload } = createRequire(import.meta.url)("xumm-sdk/dist/src/Payload.js");
const KEY = "00000000-0000-4000-8000-000000000000";
let created = [];
mock.method(Payload.prototype, "create", async (body) => {
  created.push(body);
  return { uuid: `00000000-0000-4000-8000-${String(created.length).padStart(12, "0")}`, refs: { qr_png: "qr" }, next: { always: "x" } };
});
mock.method(Payload.prototype, "get", async () => ({ meta: { resolved: false }, payload: { tx_type: "Batch" }, response: {} }));

const ARMY = "41524D5900000000000000000000000000000000"; // "ARMY" as a 40-hex code
const issuer = xrpl.Wallet.generate().classicAddress;
const pool = xrpl.Wallet.generate().classicAddress;
const iouPool = xrpl.Wallet.generate().classicAddress;
const me = xrpl.Wallet.generate().classicAddress;
let line = null; // the user's ARMY trust line balance, null = none
let issuerFlags = 0;
let offers = [];
let node, agent;

function meta(xrpDelta, before, after) {
  const amt = (v) => ({ currency: ARMY, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
  return { TransactionResult: "tesSUCCESS", AffectedNodes: [
    { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: String(100_000_000n + BigInt(xrpDelta)) }, PreviousFields: { Balance: "100000000" } } },
    { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt(after), LowLimit: { currency: ARMY, issuer: me, value: "0" }, HighLimit: { currency: ARMY, issuer, value: "0" } }, PreviousFields: { Balance: amt(before) } } }
  ] };
}

const quote = (body) => agent.postJson("/api/v1/swap/quote", { pool, ...body });

before(async () => {
  node = await startFakeXrpl({
    amm_info: (req) => {
      if (req.amm_account === pool) return { amm: { account: pool, amount: "50000000000", amount2: { currency: ARMY, issuer, value: "2500000" }, trading_fee: 650 } };
      if (req.amm_account === iouPool) return { amm: { account: iouPool, amount: { currency: ARMY, issuer, value: "1" }, amount2: { currency: "USD", issuer, value: "1" }, trading_fee: 100 } };
      throw Object.assign(new Error("not found"), { error: "actNotFound" });
    },
    account_info: (req) => (req.account === issuer
      ? { account_data: { Account: issuer, Flags: issuerFlags, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: "60000000", OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_offers: () => ({ offers }),
    account_lines: () => ({ lines: line === null ? [] : [{ account: issuer, currency: ARMY, balance: line, limit: sw.TRUST_LIMIT, freeze_peer: false }] }),
    simulate: (req) => {
      const xrpIn = typeof req.tx_json.TakerGets === "string";
      return { engine_result: "tesSUCCESS", applied: false, tx_json: req.tx_json,
        meta: xrpIn ? meta(-(BigInt(req.tx_json.TakerGets) + 10n), "0", "496.5") : meta(1_980_000n - 10n, "100", "0") };
    }
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await saveGroup("swap", { "swap.enabled": "1", "swap.max_xrp": "10000", "swap.max_per_hour": "1000", "swap.fee_percent": "0", "swap.fee_account": "", "swap.fee_destination_tag": "" }, { actor: "t" });
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => { await teardown(); await node.close(); });

describe("pool swaps", () => {
  test("the card gets the pool's token, price and the user's balance from the node", async () => {
    line = "100";
    const r = await agent.get(`/api/v1/swap/info?pool=${pool}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.token, { currency: ARMY, issuer, name: "ARMY" });
    assert.equal(r.body.price_token_per_xrp, 50);
    assert.equal(r.body.trading_fee_bps, 65);
    assert.deepEqual([r.body.token_balance, r.body.token_trustline], ["100", true]);
  });

  test("unknown pools, two-token pools and RLUSD directions are refused", async () => {
    assert.equal((await agent.postJson("/api/v1/swap/quote", { pool: xrpl.Wallet.generate().classicAddress, direction: "XRP_TOKEN", amount: "10" })).body.code, "POOL_NOT_FOUND");
    assert.equal((await agent.postJson("/api/v1/swap/quote", { pool: iouPool, direction: "XRP_TOKEN", amount: "10" })).body.code, "POOL_NOT_XRP");
    assert.equal((await agent.postJson("/api/v1/swap/quote", { pool: "not-an-address", direction: "XRP_TOKEN", amount: "10" })).body.code, "POOL_NOT_FOUND");
    assert.equal((await quote({ direction: "XRP_RLUSD", amount: "10" })).body.code, "INVALID_SWAP");
  });

  test("buy without a trust line: ONE Batch with the trust line and the swap, all or nothing", async () => {
    line = null;
    const q = (await quote({ direction: "XRP_TOKEN", amount: "10" })).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.equal(q.trust_line, true);
    assert.deepEqual(q.quote.get, { expected: "496.5", minimum: "494.0175", currency: "ARMY" });
    assert.equal(q.quote.token.name, "ARMY");
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.swap.trust_line, "ARMY, set in the same transaction");
    const tx = created[0].txjson;
    assert.equal(tx.TransactionType, "Batch");
    assert.equal(tx.Flags, sw.TF_ALL_OR_NOTHING);
    const { trust, swap, fee } = sw.batchParts(tx);
    assert.equal(fee, null);
    assert.deepEqual([trust.TransactionType, trust.LimitAmount, trust.Flags], ["TrustSet", { currency: ARMY, issuer, value: sw.TRUST_LIMIT }, sw.TF_SET_NO_RIPPLE | sw.TF_INNER_BATCH]);
    assert.deepEqual([swap.TakerGets, swap.TakerPays], ["10000000", { currency: ARMY, issuer, value: "494.0175" }]);
    assert.match(created[0].custom_meta.instruction, /with a new ARMY trust line/);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    const [log] = await query("SELECT direction, token_currency, token_issuer, pool_account FROM swap_log WHERE swap_uid = ?", [r.body.swap_id]);
    assert.deepEqual({ ...log }, { direction: "XRP_TOKEN", token_currency: ARMY, token_issuer: issuer, pool_account: pool });
  });

  test("buy with a trust line and sell: one plain OfferCreate, fill-or-kill", async () => {
    line = "100";
    const q = (await quote({ direction: "XRP_TOKEN", amount: "10" })).body;
    assert.equal(q.trust_line, false);
    created = [];
    await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(created[0].txjson.TransactionType, "OfferCreate");
    const s = (await quote({ direction: "TOKEN_XRP", amount: "100" })).body;
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.deepEqual(s.quote.give, { amount: "100", currency: "ARMY" });
    created = [];
    await agent.postJson("/api/v1/swap/start", { quote_id: s.quote_id });
    const tx = created[0].txjson;
    assert.deepEqual([tx.TransactionType, tx.TakerGets, tx.Flags], ["OfferCreate", { currency: ARMY, issuer, value: "100" }, sw.TF_SELL | sw.TF_FILL_OR_KILL]);
    assert.equal((await quote({ direction: "TOKEN_XRP", amount: "101" })).body.code, "INSUFFICIENT_RLUSD");
  });

  test("an issuer that approves each trust line: no buy without the line", async () => {
    line = null;
    issuerFlags = 0x00040000;
    const r = (await quote({ direction: "XRP_TOKEN", amount: "10" })).body;
    issuerFlags = 0;
    assert.equal(r.code, "TRUST_LINE");
    assert.match(r.error, /ARMY/);
  });
});

test("token amounts keep at most 15 significant digits", () => {
  assert.equal(sw.tokenValue(sw.toUnits("123.456789")), "123.456789");
  assert.equal(sw.tokenValue(sw.toUnits("1234567890123.456789")), "1234567890123.45");
  assert.equal(sw.tokenValue(sw.toUnits("0.000001")), "0.000001");
  assert.equal(sw.tokenName({ currency: ARMY }), "ARMY");
  assert.equal(sw.tokenName({ currency: "USD" }), "USD");
});

describe("pool orders", () => {
  const check = (body) => agent.postJson("/api/v1/order/check", { pool, ...body });
  const start = (body) => agent.postJson("/api/v1/order/start", { pool, ...body });

  test("buy at a price in XRP per token: give exactly the XRP, get at least the tokens", async () => {
    line = "100";
    const c = (await check({ side: "buy", amount: "1000", price: "0.019" })).body;
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.equal(c.title, "Buy order: ARMY");
    assert.deepEqual(Object.fromEntries(c.lines), { "You give": "19 XRP", "You get at least": "1000 ARMY", Price: "0.019 XRP per ARMY", Valid: "until canceled", Memo: "Placed order with XRPL TOOLS by xrpl.army" });
    created = [];
    const r = await start({ side: "buy", amount: "1000", price: "0.019", expiry: "7d" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tx = created[0].txjson;
    assert.deepEqual([tx.TransactionType, tx.TakerGets, tx.TakerPays, tx.Flags], ["OfferCreate", "19000000", { currency: ARMY, issuer, value: "1000" }, sw.TF_SELL]);
    assert.ok(tx.Expiration > 0);
    assert.match(created[0].custom_meta.instruction, /buy 1000 ARMY at 0\.019 XRP each/);
  });

  test("a price far from the pool's needs a confirmation; sell checks the token balance", async () => {
    line = "100";
    // the pool: 50 ARMY per XRP = 0.02 XRP per ARMY
    const far = (await start({ side: "sell", amount: "10", price: "0.01" })).body;
    assert.equal(far.code, "PRICE_CONFIRM");
    assert.match(far.error, /50\.0 % below the market \(0\.02 XRP per ARMY\)/);
    created = [];
    assert.equal((await start({ side: "sell", amount: "10", price: "0.01", price_confirmed: true })).status, 200);
    assert.deepEqual([created[0].txjson.TakerGets, created[0].txjson.TakerPays], [{ currency: ARMY, issuer, value: "10" }, "100000"]);
    assert.equal((await check({ side: "sell", amount: "101", price: "0.02" })).body.code, "INSUFFICIENT_RLUSD");
  });

  test("no trust line: said in the review, the ledger sets it when the order fills", async () => {
    line = null;
    const c = (await check({ side: "buy", amount: "10", price: "0.02" })).body;
    assert.equal(c.trust_line, true);
    assert.match(Object.fromEntries(c.lines)["Trust line"], /when the order fills/);
  });

  test("open orders of the pool's token, and cancel one", async () => {
    offers = [
      { seq: 41, taker_gets: "19000000", taker_pays: { currency: ARMY, issuer, value: "1000" } },
      { seq: 42, taker_gets: { currency: ARMY, issuer, value: "50" }, taker_pays: "1500000" },
      { seq: 43, taker_gets: "1000000", taker_pays: { currency: "USD", issuer, value: "1" } }
    ];
    const o = (await agent.get(`/api/v1/order/open?pool=${pool}`)).body;
    assert.deepEqual(o.orders.map((x) => [x.sequence, x.side, x.price_xrp_per_token]), [[42, "sell", 0.03], [41, "buy", 0.019]]);
    created = [];
    const r = await start({ cancel: 41 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([created[0].txjson.TransactionType, created[0].txjson.OfferSequence], ["OfferCancel", 41]);
    assert.equal((await start({ cancel: 43 })).body.code, "ORDER_NOT_OPEN", "another pair's offer is not this card's");
    offers = [];
  });

  test("bad input is refused before anything is built", async () => {
    assert.equal((await check({ side: "hold", amount: "1", price: "1" })).body.field, "side");
    assert.equal((await check({ side: "buy", amount: "1", price: "abc" })).body.field, "price");
    assert.equal((await check({ side: "buy", amount: "0.000001", price: "0.0000001" })).body.field, "amount");
  });
});
