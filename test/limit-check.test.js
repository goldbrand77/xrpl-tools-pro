// The check run of the offer that is really sent (2026-12-26: a fill-or-kill route offer was killed although the
// quote's own dry run, with a tiny minimum, went through) and WalletConnect wallets that report a ledger result.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import "./helpers/setup.js";
import * as sw from "../src/xrpl/swap.js";
import { advanceRequest } from "../src/services/wallet_requests.js";

// A fake node: the offer fills while its minimum is at most `best`, else the ledger kills it.
const node = (best, calls = []) => async ({ command, tx_json }) => {
  assert.equal(command, "simulate");
  calls.push(tx_json.m);
  return { result: { engine_result: tx_json.m <= best ? "tesSUCCESS" : "tecKILLED" } };
};
const build = (m) => ({ m });

describe("limit check", () => {
  test("an offer that fills at the chosen slippage: one extra dry run with the real minimum", async () => {
    const calls = [];
    const r = await sw.limitCheck({ request: node(9_960n, calls), fee: "12", build, expected: 10_000n, limitBps: 50 });
    assert.deepEqual(r, { fills: true, need_bps: null });
    assert.deepEqual(calls, [9_950n]);
  });

  test("killed at 0.5 %: the smallest slippage that fills, in 0.1 % steps", async () => {
    // fills from a minimum of 9,830 down, that is from 1.7 % slippage
    const r = await sw.limitCheck({ request: node(9_830n), fee: "12", build, expected: 10_000n, limitBps: 50 });
    assert.deepEqual(r, { fills: false, need_bps: 170 });
    assert.match(sw.limitError(r).message, /at least 1\.7 %/);
    assert.equal(sw.limitError(r).code, "LIMIT_TOO_TIGHT");
  });

  test("killed even at 10 %: swap less", async () => {
    const r = await sw.limitCheck({ request: node(8_000n), fee: "12", build, expected: 10_000n, limitBps: 50 });
    assert.deepEqual(r, { fills: false, need_bps: null });
    assert.match(sw.limitError(r).message, /even at 10 % slippage/);
    assert.match(sw.limitError(r, ["ARMY", "FUZZY"]).message, /two steps instead: ARMY → XRP, then XRP → FUZZY/);
  });

  test("a node that can't tell: unknown, the quote is not blocked", async () => {
    const r = await sw.limitCheck({ request: async () => { throw new Error("down"); }, fee: "12", build, expected: 10_000n, limitBps: 50 });
    assert.deepEqual(r, { fills: null, need_bps: null });
  });
});

describe("WalletConnect wallet reports a result", () => {
  const kindOf = (found) => {
    const seen = {};
    return { seen, kind: {
      save: async () => {}, mismatch: "x",
      finish: async (row, status, extra) => { Object.assign(seen, { status, ...extra }); return { ...row, status }; },
      verify: async () => ({ state: "pending" }),
      find: async () => found
    } };
  };
  const row = (err) => ({ status: "pending", provider: "WALLETCONNECT", wc_error: err, created_at: Date.now(), start_ledger: 1, expected: { LastLedgerSequence: 10 ** 9 } });

  test("tecKILLED is looked up on the ledger, not called \"did not sign\"", async () => {
    const { seen, kind } = kindOf({ state: "failed", hash: "A".repeat(64), code: "tecKILLED", ledger_index: 5 });
    await advanceRequest(row("tecKILLED"), kind);
    assert.equal(seen.status, "failed");
    assert.equal(seen.code, "tecKILLED");
    assert.equal(seen.tx_hash, "A".repeat(64));
  });

  test("tef/tem: refused by the ledger; anything else: not signed", async () => {
    let k = kindOf({ state: "none" });
    await advanceRequest(row("Transaction failed: temBAD_AMOUNT"), k.kind);
    assert.equal(k.seen.code, "temBAD_AMOUNT");
    assert.match(k.seen.message, /refused the transaction/);
    k = kindOf({ state: "none" });
    await advanceRequest(row("User rejected the request"), k.kind);
    assert.equal(k.seen.status, "rejected");
    assert.match(k.seen.message, /did not sign/);
  });
});
