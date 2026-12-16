// Submitting a signed transaction: a node that does not answer must never turn into "failed".
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { submitAndWait } from "../src/xrpl/client.js";

const w = xrpl.Wallet.generate();
const { tx_blob: blob, hash } = w.sign({ TransactionType: "AccountSet", Account: w.classicAddress, Fee: "12", Sequence: 1, LastLedgerSequence: 100 });
const notFound = () => { throw Object.assign(new Error("not found"), { data: { error: "txnNotFound" } }); };
const timeout = () => { throw new Error("Timeout for request"); };
const onLedger = (code = "tesSUCCESS") => ({ result: { validated: true, ledger_index: 99, meta: { TransactionResult: code } } });
const engine = (code) => ({ result: { engine_result: code } });

/** A node that gives these answers in turn; the last one stays. */
function node(script) {
  const asked = { submit: 0, tx: 0, ledger: 0 };
  const rpc = async ({ command, transaction }) => {
    if (command === "tx") assert.equal(transaction, hash);
    const list = script[command];
    const answer = list[Math.min(asked[command]++, list.length - 1)];
    return typeof answer === "function" ? answer() : answer;
  };
  return { asked, run: (opts = {}) => submitAndWait(blob, { lastLedgerSequence: 100, pollMs: 1, timeoutMs: 2000, rpc, ...opts }) };
}
const ledger = (...n) => n.map((i) => ({ result: { ledger_index: i } }));

describe("submit and wait", () => {
  test("validated", async () => {
    const r = await node({ submit: [engine("tesSUCCESS")], ledger: ledger(98), tx: [notFound, onLedger()] }).run();
    assert.deepEqual([r.ok, r.validated, r.hash, r.ledger_index], [true, true, hash, 99]);
  });

  test("validated with a failure result", async () => {
    const r = await node({ submit: [engine("tecNO_DST")], ledger: ledger(98), tx: [onLedger("tecNO_DST")] }).run();
    assert.deepEqual([r.ok, r.validated, r.tx_result], [false, true, "tecNO_DST"]);
  });

  test("refused at once", async () => {
    const n = node({ submit: [engine("temMALFORMED")], ledger: ledger(98), tx: [notFound] });
    const r = await n.run();
    assert.deepEqual([r.ok, r.validated, r.engine_result, r.unknown], [false, false, "temMALFORMED", undefined]);
    assert.equal(n.asked.tx, 0);
  });

  test("the node times out while we look: the answer still comes from the ledger", async () => {
    const r = await node({ submit: [engine("tesSUCCESS")], ledger: [timeout, ...ledger(98)], tx: [timeout, timeout, onLedger()] }).run();
    assert.equal(r.ok, true);
  });

  test("the submit itself gets no answer, but arrived", async () => {
    // Sent again, the node says the number is used already: that is our own transaction.
    const r = await node({ submit: [timeout, engine("tefPAST_SEQ")], ledger: ledger(98), tx: [notFound, notFound, onLedger()] }).run();
    assert.equal(r.ok, true);
  });

  test("expired only after the last possible ledger", async () => {
    const n = node({ submit: [engine("tesSUCCESS")], ledger: ledger(99, 100, 101), tx: [notFound] });
    const r = await n.run();
    assert.deepEqual([r.ok, r.tx_result, r.unknown], [false, "EXPIRED", undefined]);
    assert.ok(n.asked.ledger >= 4);
  });

  test("no answer at all is unknown, not failed", async () => {
    const r = await node({ submit: [timeout], ledger: [timeout], tx: [timeout] }).run({ timeoutMs: 50 });
    assert.deepEqual([r.ok, r.unknown, r.hash], [false, true, hash]);
  });
});
