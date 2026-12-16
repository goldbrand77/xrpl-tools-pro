// What a module may ask a user to sign: exact shapes only, and the ledger must show exactly that.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { memoText } from "../src/xrpl/memo.js";
import { currencyName, evaluateAction, moduleTransaction, sameTransaction } from "../src/xrpl/actions.js";

const me = xrpl.Wallet.generate().classicAddress;
const issuer = xrpl.Wallet.generate().classicAddress;
const RLUSD = "524C555344000000000000000000000000000000";
const hex = (s) => Buffer.from(s).toString("hex").toUpperCase();
const line = (over = {}) => ({ TransactionType: "TrustSet", LimitAmount: { currency: "USD", issuer, value: "0" }, Flags: 0x00020000, ...over });

// The checked fields without the memo, which the last test of this group looks at.
const plain = ({ Memos, ...tx }) => tx;

describe("allowed changes", () => {
  test("trust line: remove only", () => {
    const ok = moduleTransaction(line(), me);
    assert.deepEqual(plain(ok.tx), { TransactionType: "TrustSet", Account: me, LimitAmount: { currency: "USD", issuer, value: "0" }, QualityIn: 0, QualityOut: 0, Flags: 0x00020000 });
    assert.equal(ok.permission, "sign:trustline-remove");
    assert.match(moduleTransaction(line({ LimitAmount: { currency: RLUSD, issuer, value: "0" } }), me).title, /RLUSD/);
    xrpl.validate({ ...ok.tx, Fee: "10", Sequence: 1 });
    for (const bad of [
      { LimitAmount: { currency: "USD", issuer, value: "1" } }, { LimitAmount: { currency: "XRP", issuer, value: "0" } }, { LimitAmount: { currency: "USD", issuer: me, value: "0" } },
      { LimitAmount: { currency: "USD", issuer: "rNope", value: "0" } }, { LimitAmount: "0" }, { Flags: 0x00100000 /* freeze */ }, { Flags: 0x00010000 /* authorize */ },
      { Flags: 0x00060000 }, { QualityIn: 5 }, { Memos: [] }, { Account: issuer }
    ]) assert.ok(moduleTransaction(line(bad), me).error, JSON.stringify(bad));
  });

  test("offer: cancel one of the own offers", () => {
    assert.deepEqual(plain(moduleTransaction({ TransactionType: "OfferCancel", OfferSequence: 5 }, me).tx), { TransactionType: "OfferCancel", Account: me, OfferSequence: 5 });
    for (const n of [0, -1, 1.5, "5", 4294967296, undefined]) assert.ok(moduleTransaction({ TransactionType: "OfferCancel", OfferSequence: n }, me).error);
  });

  test("account settings: the simple ones, one at a time", () => {
    const set = (x) => moduleTransaction({ TransactionType: "AccountSet", ...x }, me);
    assert.deepEqual(plain(set({ Domain: hex("example.com") }).tx), { TransactionType: "AccountSet", Account: me, Domain: hex("example.com") });
    assert.match(set({ Domain: "" }).title, /Remove the domain/);
    for (const flag of [1, 3, 12, 13, 14, 15]) {
      assert.equal(set({ SetFlag: flag }).tx.SetFlag, flag);
      assert.equal(set({ ClearFlag: flag }).tx.ClearFlag, flag);
    }
    // 4 master key, 6 no freeze, 7 global freeze, 8 default ripple, 9 deposit auth, 16 clawback
    for (const flag of [0, 2, 4, 5, 6, 7, 8, 9, 10, 16, "1", null]) assert.ok(set({ SetFlag: flag }).error, String(flag));
    for (const bad of [{}, { SetFlag: 1, ClearFlag: 3 }, { SetFlag: 1, Domain: "" }, { SetFlag: 1, TransferRate: 1 }, { Domain: hex("<script>") }, { Domain: hex("Example.com") }, { Domain: "ABC" }, { EmailHash: "00" }]) assert.ok(set(bad).error, JSON.stringify(bad));
  });

  test("every change carries the app's memo, with nothing about the user in it", () => {
    const memo = (x) => memoText(moduleTransaction(x, me).tx);
    assert.equal(memo(line()), "Removed trustline with XRPL TOOLS by xrpl.army");
    assert.equal(memo({ TransactionType: "OfferCancel", OfferSequence: 5 }), "Canceled offer with XRPL TOOLS by xrpl.army");
    assert.equal(memo({ TransactionType: "AccountSet", Domain: hex("example.com") }), "Set domain with XRPL TOOLS by xrpl.army");
    assert.equal(memo({ TransactionType: "AccountSet", Domain: "" }), "Removed domain with XRPL TOOLS by xrpl.army");
    assert.equal(memo({ TransactionType: "AccountSet", SetFlag: 1 }), "Changed account setting with XRPL TOOLS by xrpl.army");
    assert.ok(moduleTransaction(line({ Memos: [{ Memo: { MemoData: "AA" } }] }), me).error, "a module can't write memos");
    assert.equal(moduleTransaction(line(), me).done, undefined);
  });

  test("everything else is closed", () => {
    for (const t of ["Payment", "SetRegularKey", "SignerListSet", "AccountDelete", "OfferCreate", "CheckCreate", "EscrowCreate", "NFTokenBurn", "Clawback", undefined]) assert.ok(moduleTransaction({ TransactionType: t }, me).error, String(t));
    assert.ok(moduleTransaction(null, me).error);
  });
});

describe("the ledger shows what was approved", () => {
  const expected = { ...moduleTransaction(line(), me).tx, LastLedgerSequence: 100 };
  const onLedger = (tx, code = "tesSUCCESS", validated = true) => ({ validated, ledger_index: 90, meta: { TransactionResult: code }, tx_json: tx });
  const signed = { ...expected, LastLedgerSequence: 120, Fee: "10", Sequence: 4, SigningPubKey: "AA", TxnSignature: "BB", date: 1, ledger_index: 90, hash: "C" };

  test("fields a wallet fills in don't matter, everything else does", () => {
    assert.equal(evaluateAction(onLedger(signed), expected).state, "success");
    assert.equal(evaluateAction(onLedger({ ...signed, Flags: (0x80020000 >>> 0) }), expected).state, "success");
    const { QualityIn, QualityOut, ...short } = signed;
    assert.equal(evaluateAction(onLedger(short), expected).state, "success");
    assert.equal(evaluateAction(onLedger(signed, "tecNO_PERMISSION"), expected).code, "tecNO_PERMISSION");
    assert.equal(evaluateAction(onLedger(signed, "tesSUCCESS", false), expected).state, "pending");
    for (const other of [{ ...signed, LimitAmount: { ...signed.LimitAmount, value: "5" } }, { ...signed, Account: issuer }, { ...signed, Flags: 0 }, { ...signed, Delegate: issuer }, { ...signed, QualityIn: 1 }]) {
      assert.equal(evaluateAction(onLedger(other), expected).state, "mismatch");
    }
    assert.ok(!sameTransaction({ TransactionType: "AccountSet", Account: me, SetFlag: 4 }, { TransactionType: "AccountSet", Account: me, SetFlag: 1 }));
  });

  test("currency names", () => {
    assert.equal(currencyName("USD"), "USD");
    assert.equal(currencyName(RLUSD), "RLUSD");
    assert.equal(currencyName("03".padEnd(40, "A")), "LP token");
    assert.equal(currencyName("0158415500000000C1F76FF6ECB0BAC600000000"), "01584155…");
  });
});
