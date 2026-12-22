// Swap inside a token/token pool (AMM universe): give one of the pool's two tokens, get the other one, in ONE
// OfferCreate (fill-or-kill). The pool, both tokens and their XRP prices come from the node, never from the page.
// The platform fee is paid in XRP from the XRP value of what is given; a missing trust line goes into the same Batch.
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

const FUZ = "46555A5A59000000000000000000000000000000"; // "FUZZY"
const DTD = "4465657054696465000000000000000000000000"; // "DeepTide"
const issuerA = xrpl.Wallet.generate().classicAddress;
const issuerB = xrpl.Wallet.generate().classicAddress;
const pairPool = xrpl.Wallet.generate().classicAddress;
const thinPool = xrpl.Wallet.generate().classicAddress;
const xrpPool = xrpl.Wallet.generate().classicAddress;
const feeWallet = xrpl.Wallet.generate().classicAddress;
const me = xrpl.Wallet.generate().classicAddress;
const tokA = { currency: FUZ, issuer: issuerA };
const tokB = { currency: DTD, issuer: issuerB };
let lineA = "1000"; // the user's FUZZY balance, null = no line
let lineB = null; // DeepTide
let flagsB = 0;
let lastSim = null;
let node, agent;

const notFound = () => { throw Object.assign(new Error("not found"), { error: "actNotFound" }); };
const line = (tok, bal) => ({ account: tok.issuer, currency: tok.currency, balance: bal, limit: sw.TRUST_LIMIT, freeze_peer: false });
function state(tok, before, after) {
  const amt = (v) => ({ currency: tok.currency, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
  return { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt(after), LowLimit: { currency: tok.currency, issuer: me, value: "0" }, HighLimit: { currency: tok.currency, issuer: tok.issuer, value: "0" } }, PreviousFields: { Balance: amt(before) } } };
}

before(async () => {
  node = await startFakeXrpl({
    amm_info: (req) => {
      if (req.amm_account === pairPool) return { amm: { account: pairPool, amount: { ...tokA, value: "1000000" }, amount2: { ...tokB, value: "500000" }, trading_fee: 500 } };
      if (req.amm_account === thinPool) return { amm: { account: thinPool, amount: { ...tokA, value: "50000" }, amount2: { ...tokB, value: "25000" }, trading_fee: 500 } };
      if (req.amm_account === xrpPool) return { amm: { account: xrpPool, amount: "1000000000", amount2: { ...tokA, value: "100000" }, trading_fee: 500 } };
      // FUZZY has an XRP pool (0.01 XRP each), DeepTide has none: its XRP value comes through the pair's own price.
      if (req.asset?.currency === "XRP" && req.asset2?.currency === FUZ) return { amm: { amount: "100000000000", amount2: { ...tokA, value: "10000000" } } };
      return notFound();
    },
    account_info: (req) => (req.account === issuerA || req.account === issuerB
      ? { account_data: { Account: req.account, Flags: req.account === issuerB ? flagsB : 0, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: "60000000", OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_lines: (req) => ({ lines: req.peer === issuerA ? (lineA === null ? [] : [line(tokA, lineA)]) : (lineB === null ? [] : [line(tokB, lineB)]) }),
    simulate: (req) => {
      lastSim = req.tx_json;
      const giveA = req.tx_json.TakerGets.currency === FUZ;
      const give = Number(req.tx_json.TakerGets.value);
      const got = giveA ? give * 0.495 : give * 1.98; // the pool's price minus its fee
      const [gTok, tTok] = giveA ? [tokA, tokB] : [tokB, tokA];
      return { engine_result: "tesSUCCESS", applied: false, tx_json: req.tx_json, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [
        { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: "59999990" }, PreviousFields: { Balance: "60000000" } } },
        state(gTok, "1000", String(1000 - give)), state(tTok, "0", String(got))] } };
    }
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await saveGroup("swap", { "swap.enabled": "1", "swap.max_xrp": "10000", "swap.max_per_hour": "1000", "swap.fee_percent": "1", "swap.fee_account": feeWallet, "swap.fee_destination_tag": "", "swap.pair_min_tvl_xrp": "2000" }, { actor: "t" });
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => { await teardown(); await node.close(); });

const quote = (body) => agent.postJson("/api/v1/swap/quote", { pool: pairPool, direction: "TOKEN_TOKEN", give: tokA, ...body });

describe("token/token pool swaps", () => {
  test("the card gets both tokens, balances, XRP prices, the pool's size and the calm size from the node", async () => {
    lineA = "1000"; lineB = null;
    const r = await agent.get(`/api/v1/swap/info?pool=${pairPool}&pair=1`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pair, true);
    assert.deepEqual(r.body.tokens.map((t) => [t.name, t.balance, t.trustline, t.xrp_per_token]), [["FUZZY", "1000", true, 0.01], ["DeepTide", "0", false, 0.02]]);
    assert.equal(r.body.tvl_xrp, 20000);
    assert.equal(r.body.usable, true);
    assert.equal(r.body.tokens[0].calm, "10101.010101");
    assert.equal(r.body.trading_fee_bps, 50);
  });

  test("give FUZZY, get DeepTide: ONE Batch with the new trust line, the swap and the platform fee in XRP", async () => {
    lineA = "1000"; lineB = null;
    const q = (await quote({ amount: "100" })).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.deepEqual(q.quote.give, { amount: "100", currency: "FUZZY", issuer: issuerA });
    assert.deepEqual(q.quote.get, { expected: "49.5", minimum: "49.2525", currency: "DeepTide", issuer: issuerB });
    assert.equal(q.quote.give_xrp, "1");
    assert.deepEqual(q.quote.platform_fee, { bps: 100, xrp: "0.01" });
    assert.equal(q.quote.impact_bps, 100, "1 % below the pool's 0.5 DeepTide per FUZZY");
    assert.equal(q.trust_line, true);
    assert.deepEqual([lastSim.TakerGets, lastSim.TakerPays.currency], [{ ...tokA, value: "100" }, DTD]);
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.swap.give, "100 FUZZY");
    assert.equal(r.body.swap.get_at_least, "49.2525 DeepTide");
    const tx = created[0].txjson;
    assert.equal(tx.TransactionType, "Batch");
    const { trust, swap, fee } = sw.batchParts(tx);
    assert.deepEqual(trust.LimitAmount, { ...tokB, value: sw.TRUST_LIMIT });
    assert.deepEqual([swap.TakerGets, swap.TakerPays, sw.plainFlags(swap.Flags) & ~sw.TF_INNER_BATCH], [{ ...tokA, value: "100" }, { ...tokB, value: "49.2525" }, sw.TF_SELL | sw.TF_FILL_OR_KILL]);
    assert.deepEqual([fee.Destination, fee.Amount], [feeWallet, "10000"]);
    assert.match(created[0].custom_meta.instruction, /Swap 100 FUZZY to DeepTide \(at least 49\.2525 DeepTide\), with a new DeepTide trust line, platform fee 0\.01 XRP/);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    const [log] = await query("SELECT direction, token_currency, pool_account, fee_xrp FROM swap_log WHERE swap_uid = ?", [r.body.swap_id]);
    assert.deepEqual({ ...log, fee_xrp: Number(log.fee_xrp) }, { direction: "TOKEN_TOKEN", token_currency: FUZ, pool_account: pairPool, fee_xrp: 0.01 });
  });

  test("the other way round with both trust lines: swap + fee, the bought token's line is not set again", async () => {
    lineA = "0"; lineB = "300";
    const q = (await quote({ give: tokB, amount: "10" })).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.deepEqual([q.quote.get.expected, q.quote.get.currency, q.trust_line], ["19.8", "FUZZY", false]);
    assert.equal(q.quote.give_xrp, "0.2", "DeepTide's XRP value through the pair: 0.02 XRP each");
    created = [];
    await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    const { trust, swap } = sw.batchParts(created[0].txjson);
    assert.equal(trust, null);
    assert.deepEqual(swap.TakerGets, { ...tokB, value: "10" });
  });

  test("checks: balance, foreign tokens, approved trust lines, pool size, XRP pools and limits", async () => {
    lineA = "1000"; lineB = null;
    assert.equal((await quote({ amount: "1001" })).body.code, "INSUFFICIENT_TOKEN");
    const other = await quote({ give: { currency: "USD", issuer: issuerA }, amount: "1" });
    assert.deepEqual([other.status, other.body.code], [400, "POOL_TOKEN"]);
    flagsB = 0x00040000;
    assert.equal((await quote({ amount: "10" })).body.code, "TRUST_LINE");
    flagsB = 0x00400000;
    assert.equal((await quote({ amount: "10" })).body.code, "FROZEN");
    flagsB = 0;
    const thin = (await quote({ pool: thinPool, amount: "10" })).body;
    assert.equal(thin.code, "POOL_THIN");
    assert.match(thin.error, /about 1000 XRP .* start at 2000 XRP/);
    assert.equal((await agent.get(`/api/v1/swap/info?pool=${thinPool}&pair=1`)).body.usable, false);
    assert.equal((await quote({ pool: xrpPool, amount: "10" })).body.code, "POOL_HAS_XRP");
    assert.equal((await agent.postJson("/api/v1/swap/quote", { pool: pairPool, direction: "XRP_TOKEN", amount: "10" })).body.code, "POOL_NOT_XRP");
    assert.equal((await quote({ direction: "XRP_RLUSD", amount: "10" })).body.code, "POOL_NOT_XRP", "a direction with XRP is not this pool's");
  });

  test("the result is read from the ledger in both tokens", () => {
    const pair = { give: tokA, get: tokB };
    const expected = sw.swapTx({ account: me, direction: "TOKEN_TOKEN", inUnits: sw.toUnits("100"), minOut: sw.toUnits("49"), pair });
    const meta = { TransactionResult: "tesSUCCESS", AffectedNodes: [
      { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: "59999988" }, PreviousFields: { Balance: "60000000" } } },
      state(tokA, "1000", "900"), state(tokB, "0", "49.6")] };
    const v = sw.evaluateSwap({ validated: true, tx_json: { ...expected, Fee: "12" }, meta, ledger_index: 7 }, expected, { direction: "TOKEN_TOKEN", pair });
    assert.deepEqual([v.state, sw.fromUnits(v.in_units), sw.fromUnits(v.out_units)], ["success", "100", "49.6"]);
  });
});
