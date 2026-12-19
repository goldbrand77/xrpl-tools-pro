// Swap routes against a fake XRPL node and a replaced Xaman: settings, quote, one-time quotes, start, status, cancel.
// Nothing leaves the test: the node is test/helpers/fake-xrpl.js, Xaman's payload calls are mocked.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, query } from "./helpers/setup.js";
import { startFakeXrpl, LEDGER } from "./helpers/fake-xrpl.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";
import { getJson, setJson } from "../src/db/redis.js";
import * as sw from "../src/xrpl/swap.js";
import { insertCredential } from "../src/webauthn/store.js";

const { Payload } = createRequire(import.meta.url)("xumm-sdk/dist/src/Payload.js");
const KEY = "00000000-0000-4000-8000-000000000000";
let created = [];
mock.method(Payload.prototype, "create", async (body) => {
  created.push(body);
  return { uuid: `00000000-0000-4000-8000-${String(created.length).padStart(12, "0")}`, refs: { qr_png: "qr" }, next: { always: "x" } };
});
mock.method(Payload.prototype, "get", async () => ({ meta: { resolved: false }, payload: { tx_type: "OfferCreate" }, response: {} }));
mock.method(Payload.prototype, "cancel", async () => ({ result: { cancelled: true } }));

const token = sw.rlusdFor("mainnet");
const meWallet = xrpl.Wallet.generate();
const me = meWallet.classicAddress;
const other = xrpl.Wallet.generate().classicAddress;
const U = (s) => sw.toUnits(s);
let node;
let agent;
let rlusd = "30"; // the user's RLUSD balance, null = no trust line
let balance = "60000000"; // drops

/** Metadata for `me`: XRP change in drops (with network fee), RLUSD before/after. */
function meta(xrpDelta, before, after, result = "tesSUCCESS") {
  const amt = (v) => ({ currency: token.currency, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
  return { TransactionResult: result, AffectedNodes: [
    { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: String(100_000_000n + BigInt(xrpDelta)) }, PreviousFields: { Balance: "100000000" } } },
    ...(before === after ? [] : [{ ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt(after), LowLimit: { currency: token.currency, issuer: me, value: "0" }, HighLimit: { currency: token.currency, issuer: token.issuer, value: "0" } }, PreviousFields: { Balance: amt(before) } } }])
  ] };
}

const quote = (body) => agent.postJson("/api/v1/swap/quote", body);
const SWAP_DEFAULTS = { "swap.enabled": "1", "swap.max_xrp": "10000", "swap.max_per_hour": "1000", "swap.fee_percent": "0", "swap.fee_account": "", "swap.fee_destination_tag": "" };
/** The settings form sends the whole group: a switch that is left out counts as off. */
const setSwap = (values = {}) => saveGroup("swap", { ...SWAP_DEFAULTS, ...values }, { actor: "t" });

before(async () => {
  node = await startFakeXrpl({
    account_info: (req) => (req.account === token.issuer
      ? { account_data: { Account: token.issuer, Flags: 0, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: balance, OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_lines: () => ({ lines: rlusd === null ? [] : [{ account: token.issuer, currency: token.currency, balance: rlusd, limit: "0", freeze_peer: false }] }),
    simulate: (req) => {
      const xrpIn = typeof req.tx_json.TakerGets === "string";
      return { engine_result: "tesSUCCESS", applied: false, tx_json: req.tx_json,
        meta: xrpIn ? meta(-(BigInt(req.tx_json.TakerGets) + 10n), "0", "79.5914891") : meta(125_481_722n - 10n, "30", "20") };
    }
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await setSwap();
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => {
  await teardown();
  await node.close();
});

describe("info and settings", () => {
  test("the card gets balances, choices and the fee", async () => {
    const r = await agent.get("/api/v1/swap/info");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.enabled, true);
    assert.equal(r.body.method, "XAMAN");
    assert.deepEqual(r.body.slippage_bps, { min: 0, max: 1000, step: 10, default: 50 });
    assert.equal(r.body.platform_fee_bps, 0);
    assert.equal(r.body.rlusd_balance, "30");
    assert.equal(r.body.xrp_available, "58.999");
  });

  test("switched off, or a fee without a fee wallet: no swap, and the reason", async () => {
    await setSwap({ "swap.enabled": "" });
    let r = await agent.get("/api/v1/swap/info");
    assert.equal(r.body.enabled, false);
    assert.equal(r.body.code, "SWAP_DISABLED");
    assert.equal((await quote({ direction: "XRP_RLUSD", amount: "1" })).body.code, "SWAP_DISABLED");
    await setSwap({ "swap.enabled": "1", "swap.fee_percent": "0.3" });
    r = await agent.get("/api/v1/swap/info");
    assert.equal(r.body.code, "SWAP_FEE_CONFIG");
    assert.equal(r.body.admin_reason, undefined, "the reason for admins is not shown to users");
    await setSwap({ "swap.fee_percent": "0" });
  });

  test("the fee wallet must be an address", async () => {
    const r = await setSwap({ "swap.fee_account": "not an address" });
    assert.equal(r.ok, false);
  });
});

describe("quote", () => {
  test("XRP to RLUSD: exact amounts from the node, kept 30 seconds", async () => {
    const r = await quote({ direction: "XRP_RLUSD", amount: "10", limit_bps: 100 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.quote_id, /^[0-9a-f]{32}$/);
    assert.deepEqual(r.body.quote.get, { expected: "79.591489", minimum: "78.795574", currency: "RLUSD" });
    assert.equal(r.body.can_swap, true);
    const sim = node.asked.filter((x) => x.command === "simulate").at(-1).tx_json;
    assert.equal(sim.Account, me);
    assert.equal(sim.TakerGets, "10000000");
  });

  test("checks first: too much XRP, too much RLUSD, no trust line, bad input", async () => {
    assert.equal((await quote({ direction: "XRP_RLUSD", amount: "59" })).body.code, "INSUFFICIENT_XRP");
    assert.equal((await quote({ direction: "RLUSD_XRP", amount: "31" })).body.code, "INSUFFICIENT_RLUSD");
    rlusd = null;
    assert.equal((await quote({ direction: "XRP_RLUSD", amount: "58.9" })).body.code, "INSUFFICIENT_XRP", "a new trust line needs 0.2 XRP more");
    rlusd = "30";
    const bad = await quote({ direction: "XRP_RLUSD", amount: "1", limit_bps: 1001 });
    assert.deepEqual([bad.status, bad.body.field], [400, "limit_bps"]);
  });

  test("RLUSD to XRP above the limit per swap counts at the quote's price", async () => {
    await setSwap({ "swap.max_xrp": "100" });
    const r = await quote({ direction: "RLUSD_XRP", amount: "30" });
    assert.equal(r.body.code, "INVALID_SWAP");
    await setSwap({ "swap.max_xrp": "10000" });
  });

  test("a node without simulate: no swap", async () => {
    const keep = node.answers.simulate;
    node.set("simulate", () => { throw Object.assign(new Error("no"), { error: "unknownCmd" }); });
    const r = await quote({ direction: "XRP_RLUSD", amount: "1" });
    assert.deepEqual([r.status, r.body.code], [503, "SIMULATE_UNSUPPORTED"]);
    node.set("simulate", keep);
  });
});

describe("start, status, cancel", () => {
  test("Xaman: the server builds the swap from the stored quote, once", async () => {
    const q = (await quote({ direction: "XRP_RLUSD", amount: "10" })).body;
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id, direction: "RLUSD_XRP", amount: "999" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tx = created[0].txjson;
    assert.equal(tx.TakerGets, "10000000", "values from the page are ignored");
    assert.deepEqual(tx.TakerPays, { ...token, value: "79.193531" });
    assert.equal(tx.Flags, sw.TF_SELL | sw.TF_FILL_OR_KILL);
    assert.equal(tx.LastLedgerSequence, LEDGER + 300);
    assert.equal(created[0].options.submit, true);
    const again = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(again.body.code, "QUOTE_EXPIRED", "a quote is used once");
    const [row] = await query("SELECT direction, amount_in, min_out, status, provider FROM swap_log");
    assert.deepEqual({ ...row }, { direction: "XRP_RLUSD", amount_in: "10", min_out: "79.193531", status: "PENDING", provider: "XAMAN" });
  });

  test("another wallet can't use the quote, an old quote is refused", async () => {
    const q = (await quote({ direction: "XRP_RLUSD", amount: "1" })).body;
    const stranger = await newAgent();
    await loginAs(stranger, other, "XAMAN");
    assert.equal((await stranger.postJson("/api/v1/swap/start", { quote_id: q.quote_id })).body.code, "QUOTE_EXPIRED");
    const q2 = (await quote({ direction: "XRP_RLUSD", amount: "1" })).body;
    const stored = await getJson(`swap:quote:${q2.quote_id}`);
    await setJson(`swap:quote:${q2.quote_id}`, { ...stored, at: Date.now() - 31_000 }, 30);
    assert.equal((await agent.postJson("/api/v1/swap/start", { quote_id: q2.quote_id })).body.code, "QUOTE_EXPIRED");
  });

  async function started() {
    const q = (await quote({ direction: "XRP_RLUSD", amount: "10" })).body;
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    return { id: r.body.swap_id, row: await getJson(`swap:${r.body.swap_id}`) };
  }

  test("validated: the card shows what really moved", async () => {
    const { id, row } = await started();
    const hash = "A".repeat(64);
    await setJson(`swap:${id}`, { ...row, status: "submitted", tx_hash: hash }, 600);
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 2, tx_json: { ...row.expected, Fee: "12", Sequence: 7 }, meta: meta(-10_000_012n, "30", "109.9") }));
    const r = await agent.get(`/api/v1/swap/status/${id}`);
    assert.equal(r.body.status, "success", JSON.stringify(r.body));
    assert.deepEqual(r.body.gave, { amount: "10", currency: "XRP" });
    assert.deepEqual(r.body.got, { amount: "79.9", currency: "RLUSD" });
    const [log] = await query("SELECT status, delivered_in, delivered_out, tx_hash FROM swap_log WHERE swap_uid = ?", [id]);
    assert.deepEqual({ ...log }, { status: "VALIDATED", delivered_in: "10", delivered_out: "79.9", tx_hash: hash });
  });

  test("tecKILLED: the price moved, nothing was swapped", async () => {
    const { id, row } = await started();
    await setJson(`swap:${id}`, { ...row, status: "submitted", tx_hash: "B".repeat(64) }, 600);
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 2, tx_json: { ...row.expected, Fee: "12" }, meta: { TransactionResult: "tecKILLED", AffectedNodes: [] } }));
    const r = await agent.get(`/api/v1/swap/status/${id}`);
    assert.equal(r.body.status, "failed");
    assert.equal(r.body.killed, true);
    assert.match(r.body.message, /price moved\. Nothing was swapped/);
    const [log] = await query("SELECT status FROM swap_log WHERE swap_uid = ?", [id]);
    assert.equal(log.status, "KILLED");
  });

  test("status only for the owner, cancel while waiting", async () => {
    const { id } = await started();
    const stranger = await newAgent();
    await loginAs(stranger, other, "XAMAN");
    assert.equal((await stranger.get(`/api/v1/swap/status/${id}`)).status, 404);
    const c = await agent.postJson(`/api/v1/swap/cancel/${id}`, {});
    assert.equal(c.body.canceled, true);
    assert.equal((await agent.get(`/api/v1/swap/status/${id}`)).body.status, "rejected");
  });

  test("a passkey session must use the passkey routes", async () => {
    const pk = await newAgent();
    await loginAs(pk, other, "WEBAUTHN");
    const r = await pk.postJson("/api/v1/swap/start", { quote_id: "0".repeat(32) });
    assert.notEqual(r.status, 200);
  });
});

describe("platform fee: one Batch, all or nothing", () => {
  const batchTx = () => created[0].txjson;
  /** The fake ledger: the signed Batch, and its inner transactions only when `applied`. */
  function ledgerHas(signedBatch, { applied = true, swapMeta = meta(-9_970_000n, "30", "109.4") } = {}) {
    const outer = xrpl.hashes.hashSignedTx(signedBatch);
    const tx = xrpl.decode(signedBatch);
    const ids = sw.innerHashes(tx);
    node.set("tx", (req) => {
      if (req.transaction === outer) return { validated: true, ledger_index: LEDGER + 2, tx_json: tx, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } };
      if (applied && req.transaction === ids.swap) return { validated: true, ledger_index: LEDGER + 2, tx_json: sw.batchParts(tx).swap, meta: swapMeta };
      if (applied && req.transaction === ids.fee) return { validated: true, ledger_index: LEDGER + 2, tx_json: sw.batchParts(tx).fee, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } };
      throw Object.assign(new Error("no"), { error: "txnNotFound" });
    });
    return { outer, ids };
  }

  before(() => setSwap({ "swap.fee_percent": "0.3", "swap.fee_account": other }));
  after(() => setSwap({ "swap.fee_percent": "0", "swap.fee_account": "" }));

  async function startWithFee() {
    const q = (await quote({ direction: "XRP_RLUSD", amount: "10" })).body;
    assert.deepEqual(q.quote.platform_fee, { bps: 30, xrp: "0.03" });
    created = [];
    const r = await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.swap_id;
    return { id, row: await getJson(`swap:${id}`), body: r.body };
  }
  const submittedAs = async (id, row, signedBatch) => setJson(`swap:${id}`, { ...row, status: "submitted", tx_hash: xrpl.hashes.hashSignedTx(signedBatch) }, 600);

  test("Xaman gets ONE transaction: a Batch with the swap and the fee, all or nothing, and submits it", async () => {
    const { body } = await startWithFee();
    const tx = batchTx();
    assert.equal(created.length, 1, "one request, one signature");
    assert.equal(created[0].options.submit, true);
    assert.equal(tx.TransactionType, "Batch");
    assert.equal(tx.Flags, sw.TF_ALL_OR_NOTHING);
    assert.equal(tx.Sequence, 5);
    const { swap, fee } = sw.batchParts(tx);
    assert.deepEqual([swap.TransactionType, swap.TakerGets, swap.Sequence, swap.Fee, swap.SigningPubKey], ["OfferCreate", "9970000", 6, "0", ""], "the fee is taken from the amount");
    assert.equal(swap.Flags, sw.TF_SELL | sw.TF_FILL_OR_KILL | sw.TF_INNER_BATCH);
    assert.deepEqual([fee.TransactionType, fee.Destination, fee.Amount, fee.Sequence], ["Payment", other, "30000", 7]);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    assert.match(created[0].custom_meta.instruction, /platform fee 0\.03 XRP \(only if the swap goes through\)/);
    assert.match(body.swap.platform_fee, /same transaction/);
  });

  test("validated: swap and fee are on the ledger, the fee counts as paid", async () => {
    const { id, row } = await startWithFee();
    const signed = meWallet.sign(batchTx()).tx_blob;
    const { ids } = ledgerHas(signed);
    await submittedAs(id, row, signed);
    const st = (await agent.get(`/api/v1/swap/status/${id}`)).body;
    assert.equal(st.status, "success", JSON.stringify(st));
    assert.deepEqual(st.got, { amount: "79.4", currency: "RLUSD" });
    assert.deepEqual(st.fee, { xrp: "0.03", status: "PAID", tx_hash: ids.fee });
    const [log] = await query("SELECT status, fee_status, fee_tx_hash FROM swap_log WHERE swap_uid = ?", [id]);
    assert.deepEqual([log.status, log.fee_status, log.fee_tx_hash], ["VALIDATED", "PAID", ids.fee]);
  });

  test("not filled: the ledger applied nothing, no swap and no fee", async () => {
    const { id, row } = await startWithFee();
    const signed = meWallet.sign(batchTx()).tx_blob;
    ledgerHas(signed, { applied: false });
    await submittedAs(id, row, signed);
    const st = (await agent.get(`/api/v1/swap/status/${id}`)).body;
    assert.deepEqual([st.status, st.killed, st.code, st.fee.status], ["failed", true, "BATCH_NOT_APPLIED", "NOT_CHARGED"]);
    assert.match(st.message, /no platform fee was paid/);
    const [log] = await query("SELECT status, fee_status FROM swap_log WHERE swap_uid = ?", [id]);
    assert.deepEqual([log.status, log.fee_status], ["KILLED", "NOT_CHARGED"]);
  });

  test("a wallet that changed the Batch (higher fee) is not counted as the approved swap", async () => {
    const { id, row } = await startWithFee();
    const changed = structuredClone(batchTx());
    changed.RawTransactions[1].RawTransaction.Amount = "2500000";
    const signed = meWallet.sign(changed).tx_blob;
    ledgerHas(signed);
    await submittedAs(id, row, signed);
    const st = (await agent.get(`/api/v1/swap/status/${id}`)).body;
    assert.deepEqual([st.status, st.code], ["failed", "TX_MISMATCH"]);
  });

  test("a fee change after the quote needs a new price; the fee wallet pays no fee", async () => {
    const q = (await quote({ direction: "XRP_RLUSD", amount: "10" })).body;
    await setSwap({ "swap.fee_percent": "0.5", "swap.fee_account": other });
    assert.equal((await agent.postJson("/api/v1/swap/start", { quote_id: q.quote_id })).body.code, "QUOTE_EXPIRED");
    await setSwap({ "swap.fee_percent": "0.3", "swap.fee_account": other });
    const feeWallet = await newAgent();
    await loginAs(feeWallet, other, "XAMAN");
    const keep = node.answers.simulate;
    node.set("simulate", (req) => JSON.parse(JSON.stringify(keep(req)).replaceAll(me, other)));
    const own = (await feeWallet.postJson("/api/v1/swap/quote", { direction: "XRP_RLUSD", amount: "10" })).body;
    node.set("simulate", keep);
    assert.equal(own.quote?.platform_fee, null, JSON.stringify(own));
    assert.equal((await feeWallet.get("/api/v1/swap/info")).body.platform_fee_bps, 0);
  });

  test("passkey: one Batch to sign", async () => {
    const desktop = await newAgent();
    const { userId } = await loginAs(desktop, me, "WEBAUTHN");
    await insertCredential({ userId, walletAddress: me, credentialId: "cred-fee-1", publicKeyB64u: "AAAA", counter: 0, transports: ["hybrid"] }).catch(() => {});
    const q = (await desktop.postJson("/api/v1/swap/quote", { direction: "XRP_RLUSD", amount: "10" })).body;
    const s = await desktop.postJson("/api/v1/swap/passkey/start", { quote_id: q.quote_id, credential_id: "cred-fee-1" });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.tx_json.TransactionType, "Batch");
    const { fee } = sw.batchParts(s.body.tx_json);
    assert.deepEqual([fee.Destination, fee.Amount], [other, "30000"]);
    assert.equal(s.body.fee_tx_json, undefined, "nothing to sign twice");
  });
});

describe("market view: order book, pool and chart", () => {
  test("the book is grouped by price, best first, unfunded parts left out; the pool is shown", async () => {
    const usd = (v) => ({ ...token, value: String(v) });
    node.set("book_offers", (req) => ({ offers: req.taker_gets.currency === "XRP"
      ? [{ TakerGets: "100000000", TakerPays: usd(79.2) }, { TakerGets: "50000000", TakerPays: usd(39.6) }, { TakerGets: "10000000", TakerPays: usd(8), taker_gets_funded: "5000000" }]
      : [{ TakerGets: usd(79), TakerPays: "100000000" }] }));
    node.set("amm_info", () => ({ amm: { amount: "4000000000000", amount2: usd(3200000), trading_fee: 320 } }));
    const r = await agent.get("/api/v1/swap/market");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.asks, [[0.792, 150, 118.8], [0.8, 5, 4]]);
    assert.deepEqual(r.body.bids, [[0.79, 100, 79]]);
    assert.deepEqual([r.body.group, r.body.group_auto, r.body.groups], ["0.001", "0.001", ["0.0001", "0.001", "0.01", "0.1"]], "Auto: 0.79 groups by 0.001");
    // Coarser steps: asks round up, bids round down, so a level never looks better than its offers.
    const g = await agent.get("/api/v1/swap/market?group=0.01");
    assert.deepEqual(g.body.asks, [[0.8, 155, 122.8]]);
    assert.deepEqual(g.body.bids, [[0.79, 100, 79]]);
    assert.equal(g.body.group, "0.01");
    assert.equal((await agent.get("/api/v1/swap/market?group=7")).body.group, "0.001", "an unknown step means Auto");
    assert.deepEqual(r.body.pool, { xrp: 4000000, rlusd: 3200000, price: 0.8, fee_pct: 0.32 });
  });

  test("chart: known intervals only; without the hub a clear reason, no made-up history", async () => {
    assert.equal((await agent.get("/api/v1/swap/chart?interval=2m")).status, 400);
    const r = await agent.get("/api/v1/swap/chart?interval=1h");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.candles, []);
    assert.ok(r.body.reason, JSON.stringify(r.body));
  });
});

describe("network without RLUSD", () => {
  test("a missing issuer gives a clear answer, not 'node down'", async () => {
    const keep = node.answers.account_info;
    node.set("account_info", (req) => { if (req.account === token.issuer) throw Object.assign(new Error("no"), { error: "actNotFound" }); return keep(req); });
    const r = await agent.get("/api/v1/swap/info");
    assert.deepEqual([r.status, r.body.code], [503, "SWAP_TOKEN_MISSING"]);
    node.set("account_info", keep);
  });
});
