// Route swaps (Sprint 13): any token for any other token, also without a pool that holds both. The server asks the
// node's path finding and simulates one bridged offer next to it, and the card gets whichever delivers more. A route
// through paths is a Payment to the user's own account (SendMax = the amount typed, DeliverMin = the least out,
// tfPartialPayment), with the paths from our own quote only. Everything runs against the fake node.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, query } from "./helpers/setup.js";
import { startFakeXrpl } from "./helpers/fake-xrpl.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";
import * as sw from "../src/xrpl/swap.js";
import { getJson, setJson } from "../src/db/redis.js";

const { Payload } = createRequire(import.meta.url)("xumm-sdk/dist/src/Payload.js");
const KEY = "00000000-0000-4000-8000-000000000000";
let created = [];
mock.method(Payload.prototype, "create", async (body) => {
  created.push(body);
  return { uuid: `00000000-0000-4000-8000-${String(created.length).padStart(12, "0")}`, refs: { qr_png: "qr" }, next: { always: "x" } };
});
mock.method(Payload.prototype, "get", async () => ({ meta: { resolved: false }, payload: { tx_type: "Batch" }, response: {} }));

const FUZ = "46555A5A59000000000000000000000000000000"; // "FUZZY"
const RLU = "524C555344000000000000000000000000000000"; // "RLUSD"
const NOP = "4E4F505249434500000000000000000000000000"; // "NOPRICE": no XRP pool
const issuerA = xrpl.Wallet.generate().classicAddress;
const issuerB = xrpl.Wallet.generate().classicAddress;
const feeWallet = xrpl.Wallet.generate().classicAddress;
const me = xrpl.Wallet.generate().classicAddress;
const tokA = { currency: FUZ, issuer: issuerA };
const tokB = { currency: RLU, issuer: issuerB };
const tokN = { currency: NOP, issuer: issuerA };
let lineB = "0"; // the user's RLUSD line, null = none
let offerRate = null; // bridged offer: RLUSD per FUZZY, null = not filled (tecKILLED)
let offerNoLimit = false; // the bridged offer fills only with a tiny minimum (killed at any real price limit)
let steps = false; // the two steps through XRP fill: FUZZY -> XRP at 0.01 XRP, XRP -> RLUSD at 2 RLUSD
let stepFunded = true; // the wallet holds the XRP the second step's dry run sells
let pathRate = 0.0198; // path finding: RLUSD per FUZZY, null = no route
let findReq = null;
let sims = [];
let node, agent;
const SWAP = { "swap.enabled": "1", "swap.max_xrp": "10000", "swap.max_per_hour": "1000", "swap.fee_percent": "1", "swap.fee_account": feeWallet, "swap.fee_destination_tag": "" };

const notFound = () => { throw Object.assign(new Error("not found"), { error: "actNotFound" }); };
const line = (tok, bal) => ({ account: tok.issuer, currency: tok.currency, balance: bal, limit: sw.TRUST_LIMIT, freeze_peer: false });
function state(tok, before, after) {
  const amt = (v) => ({ currency: tok.currency, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
  return { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt(after), LowLimit: { currency: tok.currency, issuer: me, value: "0" }, HighLimit: { currency: tok.currency, issuer: tok.issuer, value: "0" } }, PreviousFields: { Balance: amt(before) } } };
}
const filled = (tx, give, got, venue) => ({ engine_result: "tesSUCCESS", applied: false, tx_json: tx, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [
  { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: "59999988" }, PreviousFields: { Balance: "60000000" } } },
  venue === "AMM" ? { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: issuerB, AMMID: "AB", Balance: "1" }, PreviousFields: { Balance: "2" } } }
    : { ModifiedNode: { LedgerEntryType: "Offer", FinalFields: { TakerGets: "100", TakerPays: { ...tokB, value: "1" } }, PreviousFields: {} } },
  state(tokA, "5000", String(5000 - give)), state(tokB, "0", String(got))] } });
// path finding answers with the extra fields a real node adds to each step (type, type_hex): they never reach a transaction
const killed = (tx) => ({ engine_result: "tecKILLED", applied: false, tx_json: tx, meta: { TransactionResult: "tecKILLED", AffectedNodes: [] } });
const xrpNode = (before, after) => ({ ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: String(after) }, PreviousFields: { Balance: String(before) } } });
const venue = { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: issuerB, AMMID: "AB", Balance: "1" }, PreviousFields: { Balance: "2" } } };
/** One step of a swap through XRP: an offer that sells a token for XRP, or XRP for a token. */
function stepSim(tx) {
  if (!steps) return killed(tx);
  const fee = Number(tx.Fee || 0);
  const ok = (nodes) => ({ engine_result: "tesSUCCESS", applied: false, tx_json: tx, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [venue, ...nodes] } });
  if (typeof tx.TakerPays === "string") {
    const give = Number(tx.TakerGets.value);
    return ok([xrpNode(60_000_000, 60_000_000 + give * 10_000 - fee), state(tokA, "5000", String(5000 - give))]);
  }
  if (!stepFunded) return { engine_result: "tecUNFUNDED_OFFER", applied: false, tx_json: tx, meta: { TransactionResult: "tecUNFUNDED_OFFER", AffectedNodes: [] } };
  const drops = Number(tx.TakerGets);
  return ok([xrpNode(60_000_000, 60_000_000 - drops - fee), state(tokB, "0", String(+(drops / 500_000).toFixed(6)))]);
}
const PATHS = [[{ currency: "XRP", type: 16, type_hex: "0000000000000010" }, { currency: RLU, issuer: issuerB, type: 48, type_hex: "0000000000000030" }]];

before(async () => {
  node = await startFakeXrpl({
    amm_info: (req) => {
      // XRP pools: FUZZY 0.01 XRP each, RLUSD 0.5 XRP each, NOPRICE none
      if (req.asset?.currency === "XRP" && req.asset2?.currency === FUZ) return { amm: { amount: "100000000000", amount2: { ...tokA, value: "10000000" } } };
      if (req.asset?.currency === "XRP" && req.asset2?.currency === RLU) return { amm: { amount: "100000000000", amount2: { ...tokB, value: "200000" } } };
      return notFound();
    },
    account_info: (req) => (req.account === issuerA || req.account === issuerB
      ? { account_data: { Account: req.account, Flags: 0, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: "60000000", OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_lines: (req) => ({ lines: req.peer === issuerA ? [line(tokA, "5000"), line(tokN, "5000")] : (lineB === null ? [] : [line(tokB, lineB)]) }),
    ripple_path_find: (req) => {
      findReq = req;
      if (pathRate === null) return { alternatives: [], destination_account: req.destination_account };
      const give = Number(req.send_max.value);
      const alt = (rate) => ({ destination_amount: { ...tokB, value: String(+(give * rate).toFixed(6)) }, paths_computed: PATHS, source_amount: req.send_max });
      return { alternatives: [alt(pathRate * 0.9), alt(pathRate)], destination_account: req.destination_account };
    },
    simulate: (req) => {
      const tx = req.tx_json;
      sims.push(tx);
      if (tx.TransactionType === "OfferCreate") {
        if (typeof tx.TakerGets === "string" || typeof tx.TakerPays === "string") return stepSim(tx);
        if (offerRate === null || (offerNoLimit && Number(tx.TakerPays.value) > 0.001)) return killed(tx);
        const give = Number(tx.TakerGets.value);
        return filled(tx, give, +(give * offerRate).toFixed(6), "Offer");
      }
      const give = Number(tx.SendMax.value);
      return filled(tx, give, +(give * pathRate).toFixed(6), "AMM");
    }
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await saveGroup("swap", SWAP, { actor: "t" });
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => { await teardown(); await node.close(); });

const quote = (body) => agent.postJson("/api/v1/swap/quote", { route: true, direction: "TOKEN_TOKEN", give: tokA, get: tokB, amount: "1000", ...body });

describe("route swaps", () => {
  test("no pool and no bridged offer: the ledger's route, ONE Batch with the Payment to itself and the platform fee", async () => {
    lineB = "0"; offerRate = null; pathRate = 0.0198; sims = [];
    const q = (await quote({})).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.deepEqual(q.quote.give, { amount: "1000", currency: "FUZZY", issuer: issuerA });
    assert.deepEqual(q.quote.get, { expected: "19.8", minimum: "19.701", currency: "RLUSD", issuer: issuerB });
    assert.deepEqual(q.quote.route, { via: "PATHS", hops: ["FUZZY", "XRP", "RLUSD"], venues: ["AMM"] });
    assert.equal(q.quote.give_xrp, "10");
    assert.deepEqual(q.quote.platform_fee, { bps: 100, xrp: "0.1" });
    assert.equal(q.quote.impact_bps, 100, "1 % below the XRP prices: 0.02 RLUSD per FUZZY");
    assert.equal(q.trust_line, false);
    // path finding: exact amount in, as much as possible out, to the user (who holds the line)
    assert.deepEqual([findReq.source_account, findReq.destination_account, findReq.send_max, findReq.destination_amount.value], [me, me, { ...tokA, value: "1000" }, "-1"]);
    assert.equal(sims.length, 2, "the bridged offer and the route are both simulated");
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.swap.get_at_least, "19.701 RLUSD");
    const tx = created[0].txjson;
    const { trust, swap, fee } = sw.batchParts(tx);
    assert.equal(trust, null);
    assert.deepEqual([swap.TransactionType, swap.Destination, swap.Amount, swap.SendMax, swap.DeliverMin],
      ["Payment", me, { ...tokB, value: "19.8" }, { ...tokA, value: "1000" }, { ...tokB, value: "19.701" }]);
    assert.equal(sw.plainFlags(swap.Flags) & ~sw.TF_INNER_BATCH, sw.TF_PARTIAL_PAYMENT);
    assert.deepEqual(swap.Paths, [[{ currency: "XRP" }, { currency: RLU, issuer: issuerB }]], "only account, currency and issuer per step");
    assert.deepEqual([fee.Destination, fee.Amount], [feeWallet, "100000"]);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    const [log] = await query("SELECT direction, token_currency, pool_account, get_currency, get_issuer, via FROM swap_log WHERE swap_uid = ?", [r.body.swap_id]);
    assert.deepEqual({ ...log }, { direction: "TOKEN_TOKEN", token_currency: FUZ, pool_account: null, get_currency: RLU, get_issuer: issuerB, via: "PATHS" });
  });

  test("no trust line for the bought token: the route is found to its issuer and the line goes into the same Batch", async () => {
    lineB = null; offerRate = null; sims = [];
    const q = (await quote({})).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.equal(findReq.destination_account, issuerB);
    assert.equal(sims.filter((t) => t.TransactionType === "Payment").length, 0, "a route to the issuer is not simulated");
    assert.deepEqual([q.quote.get.expected, q.trust_line], ["19.8", true]);
    created = [];
    await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    const { trust, swap } = sw.batchParts(created[0].txjson);
    assert.deepEqual(trust.LimitAmount, { ...tokB, value: sw.TRUST_LIMIT });
    assert.equal(swap.TransactionType, "Payment");
  });

  test("the bridged offer delivers more: the card uses the offer (fill-or-kill, as every swap)", async () => {
    lineB = "0"; offerRate = 0.0199;
    const q = (await quote({})).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.equal(q.quote.get.expected, "19.9");
    assert.deepEqual(q.quote.route, { via: "OFFER", hops: ["FUZZY", "XRP", "RLUSD"], venues: ["order book"] });
    created = [];
    await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    const { swap } = sw.batchParts(created[0].txjson);
    assert.deepEqual([swap.TransactionType, swap.TakerGets, swap.TakerPays], ["OfferCreate", { ...tokA, value: "1000" }, { ...tokB, value: "19.8005" }]);
    offerRate = null;
  });

  test("RS-117: one offer can't fill with a limit and no path: two steps through XRP in ONE Batch, each with its limit", async () => {
    lineB = "0"; offerRate = 0.0734; offerNoLimit = true; pathRate = null; steps = true; stepFunded = true;
    const q = (await quote({})).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.equal(q.can_swap, true, JSON.stringify(q.errors));
    assert.deepEqual(q.quote.route, { via: "STEPS", hops: ["FUZZY", "XRP", "RLUSD"], venues: ["AMM"], xrp: "9.95", xrp_kept_up_to: "0.05" });
    assert.deepEqual(q.quote.get, { expected: "19.9", minimum: "19.8005", currency: "RLUSD", issuer: issuerB });
    assert.deepEqual(q.quote.platform_fee, { bps: 100, xrp: "0.1" });
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.swap.steps, "FUZZY → XRP → RLUSD, two swaps in the same transaction");
    assert.match(created[0].custom_meta.instruction, /in two steps through XRP/);
    const tx = created[0].txjson;
    const { trust, swap, swap2, fee } = sw.batchParts(tx);
    assert.equal(trust, null);
    assert.deepEqual([swap.TransactionType, swap.TakerGets, swap.TakerPays], ["OfferCreate", { ...tokA, value: "1000" }, "9950000"], "first step: all FUZZY for at least 9.95 XRP");
    assert.deepEqual([swap2.TransactionType, swap2.TakerGets, swap2.TakerPays], ["OfferCreate", "9950000", { ...tokB, value: "19.8005" }], "second step: exactly those XRP for at least the minimum");
    for (const t of [swap, swap2]) assert.equal(t.Flags, sw.TF_SELL | sw.TF_FILL_OR_KILL | sw.TF_INNER_BATCH);
    assert.deepEqual([fee.Destination, fee.Amount], [feeWallet, "100000"]);
    assert.equal(tx.Flags, sw.TF_ALL_OR_NOTHING);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    const [log] = await query("SELECT via, min_out FROM swap_log WHERE swap_uid = ?", [r.body.swap_id]);
    assert.deepEqual({ ...log }, { via: "STEPS", min_out: "19.8005" });

    // the ledger applied both steps: the user gave 1000 FUZZY, got 19.85 RLUSD, 0.04 XRP of the first step stayed
    const id = r.body.swap_id;
    const row = await getJson(`swap:${id}`);
    const hash = "C".repeat(64);
    await setJson(`swap:${id}`, { ...row, status: "submitted", tx_hash: hash }, 600);
    const ids = sw.innerHashes(row.expected);
    const parts = sw.batchParts(row.expected);
    node.set("tx", (req) => {
      const at = { validated: true, ledger_index: 9 };
      if (req.transaction === hash) return { ...at, tx_json: row.expected, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } };
      if (req.transaction === ids.swap) return { ...at, tx_json: parts.swap, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [xrpNode(60_000_000, 69_990_000), state(tokA, "5000", "4000")] } };
      if (req.transaction === ids.swap2) return { ...at, tx_json: parts.swap2, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [xrpNode(69_990_000, 60_040_000), state(tokB, "0", "19.85")] } };
      if (req.transaction === ids.fee) return { ...at, tx_json: parts.fee, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } };
      throw Object.assign(new Error("no"), { error: "txnNotFound" });
    });
    const st = (await agent.get(`/api/v1/swap/status/${id}`)).body;
    assert.equal(st.status, "success", JSON.stringify(st));
    assert.deepEqual([st.gave, st.got], [{ amount: "1000", currency: "FUZZY" }, { amount: "19.85", currency: "RLUSD" }]);
    assert.match(st.message, /0\.04 XRP from the first step stayed in your wallet/);
    assert.equal(st.fee.status, "PAID");

    // a Batch where the second step sells more XRP than the first one surely brings is never accepted
    const bad = sw.batchTx({ swap: parts.swap, swap2: { ...parts.swap2, TakerGets: "9950001" } });
    assert.equal(sw.batchParts(bad), null);
    assert.equal(sw.batchParts(sw.batchTx({ swap: parts.swap, swap2: parts.swap2 })).swap2.TakerGets, "9950000", "two steps need no fee or trust line to be a Batch");
    offerRate = null; offerNoLimit = false; steps = false;
  });

  test("RS-117: the wallet lacks the XRP for the second step's dry run: the card asks for two separate swaps", async () => {
    lineB = "0"; offerRate = 0.0734; offerNoLimit = true; pathRate = null; steps = true; stepFunded = false;
    const q = (await quote({})).body;
    assert.equal(q.ok, true, JSON.stringify(q));
    assert.equal(q.quote.route.via, "OFFER");
    assert.equal(q.can_swap, false);
    assert.equal(q.errors[0].code, "LIMIT_TOO_TIGHT");
    assert.match(q.errors[0].message, /Swap in two steps instead: FUZZY → XRP, then XRP → RLUSD/);
    assert.equal((await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id })).body.code, "LIMIT_TOO_TIGHT");
    offerRate = null; offerNoLimit = false; steps = false; stepFunded = true;
  });

  test("checks: no route, bad tokens, the same token, no XRP price, the limit per swap", async () => {
    lineB = "0"; offerRate = null; pathRate = null;
    const none = await quote({});
    assert.deepEqual([none.status, none.body.code], [409, "NO_ROUTE"]);
    assert.match(none.body.error, /no route from FUZZY to RLUSD/);
    pathRate = 0.0198;
    assert.deepEqual([(await quote({ give: { currency: "XRP", issuer: issuerA } })).body.code, (await quote({ get: { currency: FUZ, issuer: "nope" } })).body.code], ["INVALID_TOKEN", "INVALID_TOKEN"]);
    assert.equal((await quote({ get: tokA })).body.code, "SAME_TOKEN");
    assert.equal((await quote({ amount: "5001" })).body.code, "INSUFFICIENT_TOKEN");
    // neither token has an XRP pool: the value (fee and limit) can't be worked out
    const sameB = await quote({ give: tokN, get: { currency: NOP, issuer: issuerB } });
    assert.equal(sameB.body.code, "NO_XRP_PRICE", JSON.stringify(sameB.body));
    await saveGroup("swap", { ...SWAP, "swap.max_xrp": "5" }, { actor: "t" });
    resetSettingsCache();
    assert.equal((await quote({})).body.code, "INVALID_SWAP", "10 XRP in value is above 5 XRP per swap");
    await saveGroup("swap", SWAP, { actor: "t" });
    resetSettingsCache();
  });

  test("shape: exactly the approved Payment to itself, paths only from the quote; the ledger's answer is read in both tokens", () => {
    const pair = { give: tokA, get: tokB };
    const route = { paths: sw.cleanPaths(PATHS), out_units: sw.toUnits("19.8") };
    const expected = sw.swapTx({ account: me, direction: "TOKEN_TOKEN", inUnits: sw.toUnits("1000"), minOut: sw.toUnits("19.7"), pair, route });
    const ok = { ...expected, Fee: "12", Sequence: 5, LastLedgerSequence: 1020 };
    const exp = { ...expected, Sequence: 5, LastLedgerSequence: 1020 };
    assert.equal(sw.swapInScope(ok, exp), true);
    const evil = xrpl.Wallet.generate().classicAddress;
    for (const bad of [
      { ...ok, Destination: evil },
      { ...ok, DestinationTag: 1 },
      { ...ok, SendMax: { ...tokA, value: "1001" } },
      { ...ok, DeliverMin: { ...tokB, value: "1" } },
      { ...ok, Paths: [[{ account: evil }], ...ok.Paths] },
      { ...ok, Paths: [[{ currency: "XRP", type: 16 }, { currency: RLU, issuer: issuerB }]] },
      { ...ok, Flags: 0 },
      { ...ok, InvoiceID: "00" }
    ]) assert.equal(sw.swapInScope(bad, exp), false, JSON.stringify(bad));
    // read back: API v2 gives DeliverMax instead of Amount, and each path step with its type
    const { Amount, ...rest } = ok;
    const ledger = { ...rest, DeliverMax: Amount, Paths: PATHS };
    const meta = { TransactionResult: "tesSUCCESS", AffectedNodes: [state(tokA, "5000", "4000"), state(tokB, "0", "19.75")] };
    const v = sw.evaluateSwap({ validated: true, tx_json: ledger, meta, ledger_index: 9 }, expected, { direction: "TOKEN_TOKEN", pair });
    assert.deepEqual([v.state, sw.fromUnits(v.in_units), sw.fromUnits(v.out_units)], ["success", "1000", "19.75"]);
    for (const code of ["tecPATH_PARTIAL", "tecPATH_DRY"]) {
      assert.equal(sw.evaluateSwap({ validated: true, tx_json: ledger, meta: { TransactionResult: code } }, expected, { direction: "TOKEN_TOKEN", pair }).state, "killed");
    }
    // inside a Batch the swap Payment goes to the account itself, the fee payment to another account
    const fee = sw.feeTx({ account: me, feeAccount: feeWallet, feeDrops: 100n });
    assert.ok(sw.batchParts(sw.batchTx({ swap: expected, fee })));
    assert.equal(sw.batchParts(sw.batchTx({ swap: { ...expected, Destination: evil }, fee })), null);
    assert.equal(sw.batchParts(sw.batchTx({ swap: expected, fee: { ...fee, Destination: me } })), null);
  });
});
