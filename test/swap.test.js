// Swap XRP <-> RLUSD: input, amounts, transaction shapes, quote from `simulate`, results, checks. No real node.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { memoText } from "../src/xrpl/memo.js";
import * as sw from "../src/xrpl/swap.js";

const me = xrpl.Wallet.generate().classicAddress;
const feeWallet = xrpl.Wallet.generate().classicAddress;
const token = sw.rlusdFor("mainnet");
const U = (s) => sw.toUnits(s);

/** Metadata in which `me` gives/gets XRP (drops, incl. network fee) and RLUSD (decimal string, signed). */
function meta({ xrpDelta, rlusdBefore = "0", rlusdAfter = "0", result = "tesSUCCESS" }) {
  const nodes = [{ ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: String(100_000_000n + BigInt(xrpDelta)) }, PreviousFields: { Balance: "100000000" } } }];
  if (rlusdBefore !== rlusdAfter) {
    const amt = (v) => ({ currency: token.currency, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
    nodes.push({ ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt(rlusdAfter), LowLimit: { currency: token.currency, issuer: me, value: "0" }, HighLimit: { currency: token.currency, issuer: token.issuer, value: "0" }, Flags: 0 }, PreviousFields: { Balance: amt(rlusdBefore) } } });
  }
  return { TransactionResult: result, AffectedNodes: nodes };
}

/** A fake node: answers `fee` and `simulate`. */
function fakeNode({ simulate, openFee = "12", fail = null }) {
  const calls = [];
  const request = async (p) => {
    calls.push(p);
    if (p.command === "fee") return { result: { drops: { open_ledger_fee: openFee } } };
    if (fail) throw Object.assign(new Error(fail), { data: { error: fail } });
    return { result: { ...simulate(p.tx_json), tx_json: p.tx_json } };
  };
  return { request, calls };
}

describe("numbers", () => {
  test("decimals to micro units and back, cut toward zero", () => {
    assert.equal(U("12.5"), 12_500_000n);
    assert.equal(U("0.0000019"), 1n);
    assert.equal(U("-0.0000019"), -1n);
    assert.equal(U("1.5e-7"), 0n);
    assert.equal(U("1e3"), 1_000_000_000n);
    assert.equal(U("abc"), null);
    assert.equal(sw.fromUnits(1_234_500n), "1.2345");
    assert.equal(sw.fromUnits(-1n), "-0.000001");
  });

  test("price limit is rounded down", () => {
    assert.equal(sw.minOutUnits(79_591_489n, 100), 78_795_574n);
    assert.equal(sw.minOutUnits(1n, 50), 0n);
  });

  test("platform fee: XRP in pays from the amount, RLUSD in from the expected XRP, at most 3 %", () => {
    assert.equal(sw.platformFeeDrops({ direction: "XRP_RLUSD", amountUnits: U("100"), feeBps: 25 }), U("0.25"));
    assert.equal(sw.swapInputUnits({ direction: "XRP_RLUSD", amountUnits: U("100"), feeBps: 25 }), U("99.75"));
    assert.equal(sw.platformFeeDrops({ direction: "RLUSD_XRP", amountUnits: U("100"), expectedOutUnits: U("125.481722"), feeBps: 25 }), U("0.313704"));
    assert.equal(sw.swapInputUnits({ direction: "RLUSD_XRP", amountUnits: U("100"), feeBps: 25 }), U("100"));
    assert.equal(sw.platformFeeDrops({ direction: "XRP_RLUSD", amountUnits: U("100"), feeBps: 9999 }), U("3"));
    assert.equal(sw.platformFeeDrops({ direction: "XRP_RLUSD", amountUnits: U("100"), feeBps: 0 }), 0n);
  });

  test("price impact against the market price", () => {
    assert.equal(sw.priceImpactBps({ direction: "XRP_RLUSD", inUnits: 100, outUnits: 79, marketPrice: 0.8 }), 125);
    assert.equal(sw.priceImpactBps({ direction: "RLUSD_XRP", inUnits: 80, outUnits: 100, marketPrice: 0.8 }), 0);
    assert.equal(sw.priceImpactBps({ direction: "XRP_RLUSD", inUnits: 100, outUnits: 81, marketPrice: 0.8 }), 0, "better than market counts as 0");
    assert.equal(sw.priceImpactBps({ direction: "XRP_RLUSD", inUnits: 100, outUnits: 80, marketPrice: null }), null);
  });
});

describe("input", () => {
  test("accepts the allowed directions, amounts and limits", () => {
    assert.deepEqual(sw.parseSwapRequest({ direction: "XRP_RLUSD", amount: "10.5" }), { direction: "XRP_RLUSD", amount_units: U("10.5"), limit_bps: 50 }, "default slippage 0.5 %");
    assert.equal(sw.parseSwapRequest({ direction: "RLUSD_XRP", amount: "1", limit_bps: 50 }).limit_bps, 50);
  });

  test("refuses everything else", () => {
    const bad = (body, opts) => sw.parseSwapRequest(body, opts).field;
    assert.equal(bad({ direction: "XRP_USD", amount: "1" }), "direction");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "0" }), "amount");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "-1" }), "amount");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "1.1234567" }), "amount");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "1e3" }), "amount");
    assert.equal(sw.parseSwapRequest({ direction: "XRP_RLUSD", amount: "1", limit_bps: 0 }).limit_bps, 0, "0 % is allowed");
    assert.equal(sw.parseSwapRequest({ direction: "XRP_RLUSD", amount: "1", limit_bps: 1000 }).limit_bps, 1000, "up to 10 %");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "1", limit_bps: 1001 }), "limit_bps", "above 10 %");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "1", limit_bps: -10 }), "limit_bps", "negative");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "1", limit_bps: 12.5 }), "limit_bps", "whole hundredths of a percent");
    assert.equal(bad({ direction: "XRP_RLUSD", amount: "11" }, { maxXrpDrops: U("10") }), "amount", "above the limit per swap");
  });
});

describe("transactions", () => {
  test("XRP -> RLUSD: sell exact XRP, fill or kill, credit memo", () => {
    const tx = sw.swapTx({ account: me, direction: "XRP_RLUSD", inUnits: U("100"), minOut: U("78.795574"), token });
    assert.equal(tx.TransactionType, "OfferCreate");
    assert.equal(tx.TakerGets, "100000000");
    assert.deepEqual(tx.TakerPays, { ...token, value: "78.795574" });
    assert.equal(tx.Flags, sw.TF_SELL | sw.TF_FILL_OR_KILL);
    assert.equal(memoText(tx), "Swapped with XRPL TOOLS by xrpl.army");
  });

  test("RLUSD -> XRP and the fee payment", () => {
    const tx = sw.swapTx({ account: me, direction: "RLUSD_XRP", inUnits: U("100"), minOut: U("124.226904"), token });
    assert.deepEqual(tx.TakerGets, { ...token, value: "100" });
    assert.equal(tx.TakerPays, "124226904");
    const fee = sw.feeTx({ account: me, feeAccount: feeWallet, feeTag: 7, feeDrops: U("0.25") });
    assert.deepEqual({ ...fee, Memos: undefined }, { TransactionType: "Payment", Account: me, Destination: feeWallet, Amount: "250000", DestinationTag: 7, Memos: undefined });
    assert.equal(memoText(fee), "Paid swap fee with XRPL TOOLS by xrpl.army");
  });

  test("swapInScope: wallet-filled fields are fine, any other change is refused", () => {
    const approved = sw.swapTx({ account: me, direction: "XRP_RLUSD", inUnits: U("100"), minOut: U("78"), token });
    const filled = { ...approved, Fee: "12", Sequence: 5, LastLedgerSequence: 99, SigningPubKey: "ED00", Flags: approved.Flags | 0x80000000 };
    assert.ok(sw.swapInScope(filled, approved));
    assert.ok(sw.swapInScope({ ...filled, TakerPays: { ...token, value: "78.000000" } }, approved), "same value, other spelling");
    assert.ok(!sw.swapInScope({ ...filled, TakerPays: { ...token, value: "77" } }, approved), "lower minimum");
    assert.ok(!sw.swapInScope({ ...filled, TakerGets: "100000001" }, approved), "more XRP");
    assert.ok(!sw.swapInScope({ ...filled, TakerPays: { ...token, issuer: feeWallet, value: "78" } }, approved), "other issuer");
    assert.ok(!sw.swapInScope({ ...filled, Flags: sw.TF_SELL }, approved), "not fill or kill");
    assert.ok(!sw.swapInScope({ ...filled, Expiration: 1 }, approved), "extra field");
    assert.ok(!sw.swapInScope({ ...filled, OfferSequence: 1 }, approved), "replaces an offer");
    assert.ok(!sw.swapInScope({ ...filled, Fee: "100001" }, approved), "network fee above 0.1 XRP");
    assert.ok(!sw.swapInScope({ ...filled, Account: feeWallet }, approved), "other account");
    assert.ok(!sw.swapInScope({ ...filled, Sequence: 6 }, { ...approved, Sequence: 5 }), "sequence fixed by the server");
  });

  test("feeInScope: exact fee payment only", () => {
    const approved = { ...sw.feeTx({ account: me, feeAccount: feeWallet, feeDrops: 250_000n }), Sequence: 6 };
    const signed = { ...approved, Fee: "12", LastLedgerSequence: 99, SigningPubKey: "ED00", TxnSignature: "AB" };
    assert.ok(sw.feeInScope(signed, approved));
    assert.ok(!sw.feeInScope({ ...signed, Amount: "250001" }, approved), "more fee");
    assert.ok(!sw.feeInScope({ ...signed, Destination: me }, approved), "other destination");
    assert.ok(!sw.feeInScope({ ...signed, DestinationTag: 1 }, approved), "tag added");
    assert.ok(!sw.feeInScope({ ...signed, SendMax: "1" }, approved), "extra field");
    assert.ok(!sw.feeInScope({ ...signed, Flags: 0x00020000 }, approved), "partial payment");
    assert.ok(!sw.feeInScope({ ...signed, Sequence: 7 }, approved), "other sequence");
  });

  test("batch: swap + fee as one all-or-nothing transaction; nothing in it may change", () => {
    const swap = sw.swapTx({ account: me, direction: "XRP_RLUSD", inUnits: U("99.75"), minOut: U("78"), token });
    const fee = sw.feeTx({ account: me, feeAccount: feeWallet, feeDrops: 250_000n });
    const b = sw.batchTx({ swap, fee });
    const prepared = { ...b, Sequence: 5, Fee: "40", LastLedgerSequence: 99, RawTransactions: b.RawTransactions.map((r, i) => ({ RawTransaction: { ...r.RawTransaction, Sequence: 6 + i } })) };
    const inner = (i, patch) => ({ ...prepared, RawTransactions: prepared.RawTransactions.map((r, k) => (k === i ? { RawTransaction: { ...r.RawTransaction, ...patch } } : r)) });
    assert.equal(prepared.Flags, sw.TF_ALL_OR_NOTHING);
    assert.ok(sw.batchInScope({ ...prepared, SigningPubKey: "ED00", TxnSignature: "AB" }, prepared));
    assert.ok(!sw.batchInScope({ ...prepared, Flags: 0x00080000 }, prepared), "independent mode: the fee could be paid without the swap");
    assert.ok(!sw.batchInScope(inner(1, { Amount: "250001" }), prepared), "more fee");
    assert.ok(!sw.batchInScope(inner(1, { Destination: me }), prepared), "fee to someone else");
    assert.ok(!sw.batchInScope(inner(0, { TakerPays: { ...token, value: "1" } }), prepared), "lower minimum");
    assert.ok(!sw.batchInScope(inner(0, { Fee: "10" }), prepared), "inner transactions carry no fee");
    assert.ok(!sw.batchInScope(inner(0, { Sequence: 9 }), prepared), "inner sequence fixed");
    assert.ok(!sw.batchInScope({ ...prepared, RawTransactions: [...prepared.RawTransactions, prepared.RawTransactions[1]] }, prepared), "a third transaction");
    assert.ok(!sw.batchInScope({ ...prepared, RawTransactions: [prepared.RawTransactions[1], prepared.RawTransactions[0]] }, prepared), "fee first");
    assert.ok(!sw.batchInScope({ ...prepared, Memos: [] }, prepared), "extra field outside");
    assert.ok(sw.sameBatch(inner(0, { Sequence: 9 }), prepared), "on the ledger only the content counts");
    const v2fee = (amount) => { const t = inner(1, { DeliverMax: amount }); delete t.RawTransactions[1].RawTransaction.Amount; return t; };
    assert.ok(sw.sameBatch(v2fee(prepared.RawTransactions[1].RawTransaction.Amount), prepared), "API v2: fee as DeliverMax");
    assert.ok(!sw.sameBatch(v2fee("250001"), prepared), "API v2: more fee");
    assert.equal(sw.ledgerAmount({ Amount: "5", DeliverMax: "6" }), null, "both but different");
    const ids = sw.innerHashes(prepared);
    assert.match(ids.swap, /^[0-9A-F]{64}$/);
    assert.notEqual(ids.swap, ids.fee);
  });
});

describe("quote", () => {
  const xrpToRlusd = () => ({ engine_result: "tesSUCCESS", meta: meta({ xrpDelta: -100_000_012n, rlusdAfter: "79.5914891234" }) });

  test("exact amounts from simulate, network fee taken out, limit and impact", async () => {
    const node = fakeNode({ simulate: xrpToRlusd });
    const q = await sw.quoteSwap({ request: node.request, account: me, direction: "XRP_RLUSD", amountUnits: U("100"), limitBps: 100, token, marketPrice: 0.8 });
    assert.equal(q.expected_out_units, U("79.591489"));
    assert.equal(q.min_out_units, U("78.795574"));
    assert.equal(q.impact_bps, 51);
    const sim = node.calls.find((c) => c.command === "simulate").tx_json;
    assert.equal(sim.TakerPays.value, "0.000001", "probe with a tiny minimum");
    assert.equal(sim.Fee, "12");
    assert.deepEqual(sw.publicQuote(q), { direction: "XRP_RLUSD", give: { amount: "100", currency: "XRP" }, get: { expected: "79.591489", minimum: "78.795574", currency: "RLUSD" }, price_rlusd_per_xrp: 0.795915, limit_bps: 100, impact_bps: 51, platform_fee: null });
  });

  test("XRP -> RLUSD with a fee: the swap sells amount minus fee", async () => {
    const node = fakeNode({ simulate: xrpToRlusd });
    const q = await sw.quoteSwap({ request: node.request, account: me, direction: "XRP_RLUSD", amountUnits: U("100"), limitBps: 100, token, fee: { bps: 25 } });
    assert.equal(node.calls.find((c) => c.command === "simulate").tx_json.TakerGets, "99750000");
    assert.equal(q.fee_drops, U("0.25"));
    assert.deepEqual(sw.publicQuote(q).platform_fee, { bps: 25, xrp: "0.25" });
  });

  test("RLUSD -> XRP with a fee: the fee comes out of the XRP the user gets", async () => {
    const node = fakeNode({ simulate: () => ({ engine_result: "tesSUCCESS", meta: meta({ xrpDelta: 125_481_722n - 12n, rlusdBefore: "500", rlusdAfter: "400" }) }) });
    const q = await sw.quoteSwap({ request: node.request, account: me, direction: "RLUSD_XRP", amountUnits: U("100"), limitBps: 100, token, fee: { bps: 25 } });
    assert.equal(q.expected_out_units, U("125.481722"));
    assert.equal(q.fee_drops, U("0.313704"));
    assert.equal(sw.publicQuote(q).get.expected, "125.168018");
  });

  test("ledger answers become plain messages", async () => {
    const answer = async (engine_result) => (await sw.quoteSwap({ request: fakeNode({ simulate: () => ({ engine_result, meta: { TransactionResult: engine_result, AffectedNodes: [] } }) }).request, account: me, direction: "XRP_RLUSD", amountUnits: U("1"), limitBps: 100, token })).code;
    assert.equal(await answer("tecKILLED"), "NO_LIQUIDITY");
    assert.equal(await answer("tecUNFUNDED_OFFER"), "INSUFFICIENT_FUNDS");
    assert.equal(await answer("tecINSUF_RESERVE_OFFER"), "RESERVE");
    assert.equal(await answer("tecFROZEN"), "FROZEN");
    assert.equal(await answer("tefPAST_SEQ"), "tefPAST_SEQ");
  });

  test("a node without simulate gives no swap, a busy network neither", async () => {
    const q = await sw.quoteSwap({ request: fakeNode({ fail: "unknownCmd" }).request, account: me, direction: "XRP_RLUSD", amountUnits: U("1"), limitBps: 100, token });
    assert.equal(q.code, "SIMULATE_UNSUPPORTED");
    const busy = await sw.quoteSwap({ request: fakeNode({ simulate: xrpToRlusd, openFee: "200000" }).request, account: me, direction: "XRP_RLUSD", amountUnits: U("1"), limitBps: 100, token });
    assert.equal(busy.code, "NETWORK_BUSY");
    await assert.rejects(sw.quoteSwap({ request: fakeNode({ fail: "tooBusy" }).request, account: me, direction: "XRP_RLUSD", amountUnits: U("1"), limitBps: 100, token }), "other node errors are thrown");
  });

  test("an amount the fee eats completely is too small", async () => {
    const q = await sw.quoteSwap({ request: fakeNode({ simulate: xrpToRlusd }).request, account: me, direction: "XRP_RLUSD", amountUnits: 1n, limitBps: 100, token, fee: { bps: 300 } });
    assert.equal(q.code, undefined, "1 drop minus 0 fee is still 1 drop");
  });
});

describe("result on the ledger", () => {
  const approved = sw.swapTx({ account: me, direction: "XRP_RLUSD", inUnits: U("100"), minOut: U("78"), token });
  const tx = { ...approved, Fee: "12", Sequence: 5 };

  test("success shows what really moved", () => {
    const r = sw.evaluateSwap({ validated: true, ledger_index: 7, tx_json: tx, meta: meta({ xrpDelta: -100_000_012n, rlusdAfter: "79.9" }) }, approved, { direction: "XRP_RLUSD", token });
    assert.deepEqual(r, { state: "success", ledger_index: 7, in_units: U("100"), out_units: U("79.9") });
  });

  test("killed, failed, mismatch, pending", () => {
    const opts = { direction: "XRP_RLUSD", token };
    assert.equal(sw.evaluateSwap({ validated: true, tx_json: tx, meta: { TransactionResult: "tecKILLED", AffectedNodes: [] } }, approved, opts).state, "killed");
    assert.equal(sw.evaluateSwap({ validated: true, tx_json: tx, meta: { TransactionResult: "tecFROZEN", AffectedNodes: [] } }, approved, opts).state, "failed");
    assert.equal(sw.evaluateSwap({ validated: true, tx_json: { ...tx, TakerGets: "1" }, meta: meta({ xrpDelta: -13n }) }, approved, opts).state, "mismatch");
    assert.equal(sw.evaluateSwap({ validated: false, tx_json: tx }, approved, opts).state, "pending");
  });
});

describe("checks before signing", () => {
  const summary = { activated: true, available_drops: U("50").toString() };
  const line = { balance_units: U("30"), frozen: false };
  const codes = (args) => sw.evaluateSwapCheck({ reserveInc: 200_000n, summary, line, ...args }).errors.map((e) => e.code);

  test("XRP: enough after the reserve, a new trust line costs 0.2 XRP more", () => {
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: U("50") }), []);
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: U("50"), line: null }), ["INSUFFICIENT_XRP"]);
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: U("49.8"), line: null }), []);
  });

  test("RLUSD: balance and a little XRP for the network fee", () => {
    assert.deepEqual(codes({ direction: "RLUSD_XRP", amountUnits: U("30") }), []);
    assert.deepEqual(codes({ direction: "RLUSD_XRP", amountUnits: U("31") }), ["INSUFFICIENT_RLUSD"]);
    assert.deepEqual(codes({ direction: "RLUSD_XRP", amountUnits: U("1"), line: null }), ["INSUFFICIENT_RLUSD"]);
    assert.deepEqual(codes({ direction: "RLUSD_XRP", amountUnits: U("1"), summary: { activated: true, available_drops: "0" } }), ["NO_XRP_FOR_FEE"]);
  });

  test("not activated, frozen, price impact", () => {
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: 1n, summary: { activated: false } }), ["NOT_ACTIVATED"]);
    assert.deepEqual(codes({ direction: "RLUSD_XRP", amountUnits: 1n, line: { ...line, frozen: true } }), ["FROZEN"]);
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: 1n, issuerFlags: 0x00400000 }), ["FROZEN"]);
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: 1n, impactBps: 566 }), ["IMPACT_CONFIRM"]);
    assert.deepEqual(codes({ direction: "XRP_RLUSD", amountUnits: 1n, impactBps: 566, impactConfirmed: true }), []);
    const w = sw.evaluateSwapCheck({ reserveInc: 200_000n, summary, line, direction: "XRP_RLUSD", amountUnits: 1n, impactBps: 150 }).warnings;
    assert.deepEqual(w.map((x) => x.code), ["IMPACT"]);
  });

  test("trust line from account_lines", () => {
    const lines = [{ account: token.issuer, currency: token.currency, balance: "12.3456789", limit: "0", freeze_peer: false }, { account: feeWallet, currency: "USD", balance: "5" }];
    assert.deepEqual(sw.tokenLine(lines, token), { balance_units: U("12.345678"), frozen: false, limit: "0" });
    assert.equal(sw.tokenLine([{ ...lines[0], deep_freeze_peer: true }], token).frozen, true);
    assert.equal(sw.tokenLine([lines[1]], token), null);
  });
});

describe("settings", () => {
  test("fee settings", () => {
    assert.deepEqual(sw.feeConfig({ feeBps: 0 }), { bps: 0, account: null, tag: null });
    assert.deepEqual(sw.feeConfig({ feeBps: 25, feeAccount: feeWallet, feeTag: "" }), { bps: 25, account: feeWallet, tag: null });
    assert.ok(sw.feeConfig({ feeBps: 25, feeAccount: "nope" }).error);
    assert.ok(sw.feeConfig({ feeBps: 301, feeAccount: feeWallet }).error);
    assert.ok(sw.feeConfig({ feeBps: 25, feeAccount: feeWallet, feeTag: "x" }).error);
  });

  test("RLUSD per network, none on devnet", () => {
    assert.equal(sw.rlusdFor("mainnet").issuer, "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De");
    assert.equal(sw.rlusdFor("testnet").issuer, "rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV");
    assert.equal(sw.rlusdFor("devnet"), null);
  });
});

describe("ledger check is about the essentials", () => {
  test("a wallet-added SourceTag or another sequence doesn't hide a real swap, other amounts do", () => {
    const approved = { ...sw.swapTx({ account: me, direction: "XRP_RLUSD", inUnits: U("100"), minOut: U("78"), token }), LastLedgerSequence: 50 };
    const opts = { direction: "XRP_RLUSD", token };
    const m = meta({ xrpDelta: -100_000_012n, rlusdAfter: "79.9" });
    assert.equal(sw.evaluateSwap({ validated: true, tx_json: { ...approved, Fee: "12", SourceTag: 9, LastLedgerSequence: 60 }, meta: m }, approved, opts).state, "success");
    assert.equal(sw.evaluateSwap({ validated: true, tx_json: { ...approved, Fee: "12", OfferSequence: 3 }, meta: m }, approved, opts).state, "mismatch");
    assert.ok(!sw.swapInScope({ ...approved, SourceTag: 9 }, approved), "but nothing extra is signed");
  });
});
