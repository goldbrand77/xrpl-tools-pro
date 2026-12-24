// Send and receive (Sprint 3 R-5xx): payment checks, ledger verification, history mapping and the API guards.
// Network-free: everything that would need an XRPL node is tested through the pure functions.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet } from "./helpers/setup.js";
import { logPaymentStart, logPaymentUpdate } from "../src/services/payments.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";
import { setJson } from "../src/db/redis.js";
import { parsePaymentRequest, paymentInScope, evaluatePayment, evaluateLedgerTx, historyEntry, swapEntry, receiveUri } from "../src/xrpl/payment.js";
import { creditMemo, memoText } from "../src/xrpl/memo.js";

const PAYMENT_MEMO = creditMemo("Sent");

const addr = () => xrpl.Wallet.generate().classicAddress;
const XRP = (n) => String(BigInt(Math.round(n * 1e6)));
const sender = (available, activated = true) => ({ activated, available_drops: XRP(available), reserve_drops: XRP(1), balance_drops: XRP(available + 1) });

before(resetDatabase);
after(teardown);

describe("payment request parsing", () => {
  test("valid request, optional tag, admin limit", () => {
    const me = addr();
    const to = addr();
    assert.deepEqual(parsePaymentRequest({ destination: to, amount_xrp: "1.5" }, me).tx, { TransactionType: "Payment", Account: me, Destination: to, Amount: "1500000", Memos: [PAYMENT_MEMO] });
    assert.equal(parsePaymentRequest({ destination: to, amount_xrp: "1", destination_tag: "42" }, me).tx.DestinationTag, 42);
    assert.equal(parsePaymentRequest({ destination: to, amount_xrp: "1", destination_tag: "" }, me).tx.DestinationTag, undefined);
    const limited = parsePaymentRequest({ destination: to, amount_xrp: "11" }, me, { maxDrops: 10_000_000n });
    assert.equal(limited.field, "amount_xrp");
    assert.match(limited.error, /limit of 10 XRP/);
  });

  test("rejects bad input with the field name", () => {
    const me = addr();
    const cases = [
      [{ destination: "rNope", amount_xrp: "1" }, "destination"],
      [{ destination: me, amount_xrp: "1" }, "destination"],
      [{ destination: addr(), amount_xrp: "0" }, "amount_xrp"],
      [{ destination: addr(), amount_xrp: "1e3" }, "amount_xrp"],
      [{ destination: addr(), amount_xrp: "1.0000001" }, "amount_xrp"],
      [{ destination: addr(), amount_xrp: "1", destination_tag: "-1" }, "destination_tag"],
      [{ destination: addr(), amount_xrp: "1", destination_tag: "1.5" }, "destination_tag"],
      [{ destination: addr(), amount_xrp: "1", destination_tag: "4294967296" }, "destination_tag"],
      [{ destination: addr(), amount_xrp: "1", destination_tag: "0x10" }, "destination_tag"]
    ];
    for (const [body, field] of cases) assert.equal(parsePaymentRequest(body, me).field, field, JSON.stringify(body));
  });

  test("every payment carries the credit memo", () => {
    const { tx } = parsePaymentRequest({ destination: addr(), amount_xrp: "1" }, addr());
    assert.equal(memoText(tx), "Sent with XRPL TOOLS by xrpl.army");
    assert.equal(tx.Memos[0].Memo.MemoType, Buffer.from("text/plain").toString("hex").toUpperCase());
    tx.Memos[0].Memo.MemoData = "00";
    assert.equal(memoText(parsePaymentRequest({ destination: addr(), amount_xrp: "1" }, addr()).tx), "Sent with XRPL TOOLS by xrpl.army", "the shared memo is not mutated");
    // The signed blob keeps it (what Xaman, WalletConnect and the passkey wallet sign).
    const w = xrpl.Wallet.generate();
    const signed = w.sign({ ...parsePaymentRequest({ destination: addr(), amount_xrp: "1" }, w.classicAddress).tx, Fee: "12", Sequence: 1, LastLedgerSequence: 10 });
    assert.equal(memoText(xrpl.decode(signed.tx_blob)), "Sent with XRPL TOOLS by xrpl.army");
    assert.equal(memoText({ Memos: [{ Memo: { MemoData: "FFFE" } }] }), null, "binary memos are not shown");
  });

  test("scope: plain XRP payments only", () => {
    const me = addr();
    const base = { TransactionType: "Payment", Account: me, Destination: addr(), Amount: "1000" };
    assert.equal(paymentInScope(base, me), true);
    assert.equal(paymentInScope({ ...base, Flags: 0x00020000 }, me), false);
    assert.equal(paymentInScope({ ...base, SendMax: "5" }, me), false);
    assert.equal(paymentInScope({ ...base, Amount: { currency: "USD", issuer: addr(), value: "1" } }, me), false);
    assert.equal(paymentInScope(base, addr()), false);
  });
});

describe("pre-sign checks", () => {
  const tx = (xrp, tag) => ({ TransactionType: "Payment", Account: addr(), Destination: addr(), Amount: XRP(xrp), ...(tag !== undefined ? { DestinationTag: tag } : {}) });
  const reserveBase = 1_000_000n;

  test("funds and activation of the sender", () => {
    assert.equal(evaluatePayment({ tx: tx(5), sender: sender(10), destination: {}, reserveBase }).ok, true);
    const tooMuch = evaluatePayment({ tx: tx(11), sender: sender(10), destination: {}, reserveBase });
    assert.equal(tooMuch.errors[0].code, "INSUFFICIENT_FUNDS");
    assert.equal(evaluatePayment({ tx: tx(1), sender: sender(0, false), destination: {}, reserveBase }).errors[0].code, "SENDER_NOT_ACTIVATED");
  });

  test("new destination needs the base reserve and gets a warning", () => {
    assert.equal(evaluatePayment({ tx: tx(0.5), sender: sender(10), destination: null, reserveBase }).errors[0].code, "DESTINATION_NOT_ACTIVATED");
    const ok = evaluatePayment({ tx: tx(2), sender: sender(10), destination: null, reserveBase });
    assert.equal(ok.ok, true);
    assert.equal(ok.warnings[0].code, "DESTINATION_NEW");
  });

  test("destination flags: tag required, disallow XRP, deposit auth", () => {
    const needsTag = { Flags: 0x00020000 };
    assert.equal(evaluatePayment({ tx: tx(1), sender: sender(10), destination: needsTag, reserveBase }).errors[0].code, "DESTINATION_TAG_REQUIRED");
    assert.equal(evaluatePayment({ tx: tx(1, 7), sender: sender(10), destination: needsTag, reserveBase }).ok, true);
    const noXrp = evaluatePayment({ tx: tx(1), sender: sender(10), destination: { Flags: 0x00080000 }, reserveBase });
    assert.equal(noXrp.ok, true);
    assert.equal(noXrp.warnings[0].code, "DESTINATION_DISALLOWS_XRP");
    const auth = { Flags: 0x01000000 };
    assert.equal(evaluatePayment({ tx: tx(1), sender: sender(10), destination: auth, depositAuthorized: false, reserveBase }).errors[0].code, "DESTINATION_DEPOSIT_AUTH");
    assert.equal(evaluatePayment({ tx: tx(1), sender: sender(10), destination: auth, depositAuthorized: true, reserveBase }).ok, true);
  });
});

describe("ledger verification", () => {
  const expected = { TransactionType: "Payment", Account: addr(), Destination: addr(), Amount: "2000000", DestinationTag: 42, LastLedgerSequence: 500 };
  const ledgerTx = (over = {}, meta = {}) => ({
    validated: true,
    ledger_index: 480,
    tx_json: { TransactionType: "Payment", Account: expected.Account, Destination: expected.Destination, Amount: "2000000", DestinationTag: 42, Fee: "12", ...over },
    meta: { TransactionResult: "tesSUCCESS", delivered_amount: "2000000", ...meta }
  });

  test("only the exact validated payment counts as success", () => {
    assert.equal(evaluateLedgerTx(null, expected).state, "pending");
    assert.equal(evaluateLedgerTx({ ...ledgerTx(), validated: false }, expected).state, "pending");
    assert.deepEqual(evaluateLedgerTx(ledgerTx(), expected), { state: "success", ledger_index: 480, delivered_drops: "2000000" });
    assert.equal(evaluateLedgerTx(ledgerTx({ Amount: "1999999" }), expected).state, "mismatch");
    assert.equal(evaluateLedgerTx(ledgerTx({ DestinationTag: 43 }), expected).state, "mismatch");
    assert.equal(evaluateLedgerTx(ledgerTx({ Destination: addr() }), expected).state, "mismatch");
    assert.equal(evaluateLedgerTx(ledgerTx({ Flags: 0x00020000 }), expected).state, "mismatch");
    assert.equal(evaluateLedgerTx(ledgerTx({}, { delivered_amount: "1" }), expected).state, "mismatch");
    assert.deepEqual(evaluateLedgerTx(ledgerTx({}, { TransactionResult: "tecNO_DST_INSUF_XRP" }), expected), { state: "failed", code: "tecNO_DST_INSUF_XRP", ledger_index: 480 });
  });

  test("API version 2 (DeliverMax instead of Amount) is read the same way", () => {
    const v2 = (over = {}) => { const t = ledgerTx(over); delete t.tx_json.Amount; return t; };
    assert.equal(evaluateLedgerTx(v2({ DeliverMax: "2000000" }), expected).state, "success");
    assert.equal(evaluateLedgerTx(v2({ DeliverMax: "1999999" }), expected).state, "mismatch");
    assert.equal(evaluateLedgerTx(v2(), expected).state, "mismatch", "no amount at all");
    assert.equal(evaluateLedgerTx(ledgerTx({ DeliverMax: "2000000" }), expected).state, "success", "API v1 gives both");
    assert.equal(evaluateLedgerTx(ledgerTx({ DeliverMax: "1" }), expected).state, "mismatch", "both but different");
  });

  test("api v1 shape (tx fields at top level) is understood", () => {
    const { tx_json, ...rest } = ledgerTx();
    assert.equal(evaluateLedgerTx({ ...rest, ...tx_json }, expected).state, "success");
  });
});

describe("history and receive", () => {
  test("own swaps (fill-or-kill offers) show what moved; orders and offers of others are left out", () => {
    const me = addr();
    const issuer = addr();
    const RL = "524C555344000000000000000000000000000000";
    const offer = { TransactionType: "OfferCreate", Account: me, Flags: 0x000c0000, Fee: "12", TakerGets: "10000000", TakerPays: { currency: RL, issuer, value: "7.8" }, Memos: [{ Memo: { MemoType: Buffer.from("text/plain").toString("hex"), MemoData: Buffer.from("Swapped with XRPL TOOLS by xrpl.army").toString("hex") } }] };
    const meta = { TransactionResult: "tesSUCCESS", AffectedNodes: [
      { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: "89999988" }, PreviousFields: { Balance: "100000000" } } },
      { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: { currency: RL, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: "7.912345" }, LowLimit: { currency: RL, issuer: me, value: "1000" }, HighLimit: { currency: RL, issuer, value: "0" } }, PreviousFields: { Balance: { currency: RL, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: "0" } } } }
    ] };
    const e = swapEntry({ hash: "EF", validated: true, close_time_iso: "2026-12-20T10:00:00Z", tx_json: offer, meta }, me);
    assert.equal(e.kind, "swap");
    assert.deepEqual([e.gave.value, e.gave.currency, e.got.value, e.got.currency, e.filled], ["10", "XRP", "7.912345", "RLUSD", true], "the network fee is not part of the swap");
    assert.equal(e.memo, "Swapped with XRPL TOOLS by xrpl.army");
    const killed = swapEntry({ tx_json: offer, meta: { TransactionResult: "tecKILLED", AffectedNodes: [] } }, me);
    assert.deepEqual([killed.filled, killed.gave.value, killed.got.value, killed.got.currency], [false, "10", "7.8", "RLUSD"], "not filled: what was asked");
    assert.equal(swapEntry({ tx_json: { ...offer, Flags: 0x00080000 }, meta }, me), null, "an order is not a swap");
    assert.equal(swapEntry({ tx_json: { ...offer, Account: issuer }, meta }, me), null, "someone else's offer");
    assert.equal(historyEntry({ tx_json: offer, meta }, me), null);
  });


  test("payments in and out are mapped, other transactions skipped", () => {
    const me = addr();
    const other = addr();
    const out = historyEntry({ hash: "AB", ledger_index: 9, validated: true, close_time_iso: "2026-12-14T10:00:00Z", tx_json: { TransactionType: "Payment", Account: me, Destination: other, DeliverMax: "1500000", Fee: "12", DestinationTag: 5 }, meta: { TransactionResult: "tesSUCCESS", delivered_amount: "1500000" } }, me);
    assert.equal(out.direction, "out");
    assert.equal(out.counterparty, other);
    assert.deepEqual(out.amount, { currency: "XRP", value: "1.5", drops: "1500000" });
    assert.equal(out.destination_tag, 5);
    assert.equal(out.memo, null);
    const withMemo = historyEntry({ tx_json: { TransactionType: "Payment", Account: other, Destination: me, Amount: "1", Memos: [PAYMENT_MEMO] }, meta: {} }, me);
    assert.equal(withMemo.memo, "Sent with XRPL TOOLS by xrpl.army");
    const inc = historyEntry({ hash: "CD", tx_json: { TransactionType: "Payment", Account: other, Destination: me, date: 0 }, meta: { TransactionResult: "tesSUCCESS", delivered_amount: { currency: "534F4C4F00000000000000000000000000000000", issuer: other, value: "3" } } }, me);
    assert.equal(inc.direction, "in");
    assert.equal(inc.amount.currency, "SOLO");
    assert.equal(inc.date, "2000-01-01T00:00:00.000Z");
    assert.equal(historyEntry({ tx_json: { TransactionType: "TrustSet", Account: me } }, me), null);
  });

  test("receive URI carries the tag", () => {
    assert.equal(receiveUri("rABC"), "rABC");
    assert.equal(receiveUri("rABC", 0), "rABC?dt=0");
  });
});

describe("send API guards", () => {
  test("My Account needs a login; /wallet leads there", async () => {
    const a = await newAgent();
    const res = await a.get("/account");
    assert.equal(res.status, 303);
    assert.match(res.headers.location, /next=\/account/);
    await loginAs(a, addr());
    await a.get("/wallet").expect(302).expect("Location", "/account");
    const page = await a.get("/account");
    assert.equal(page.status, 200);
    assert.match(page.text, /Send XRP/);
    assert.match(page.text, /href="\/account" class="active"/);
    const unauth = await (await newAgent()).get("/api/v1/wallet/summary");
    assert.equal(unauth.status, 401);
  });

  test("receive QR with and without tag", async () => {
    const a = await newAgent();
    const me = addr();
    await loginAs(a, me);
    const plain = await a.get("/api/v1/wallet/receive");
    assert.equal(plain.body.uri, me);
    assert.match(plain.body.qr, /^data:image\/png;base64,/);
    const tagged = await a.get("/api/v1/wallet/receive?tag=77");
    assert.equal(tagged.body.uri, `${me}?dt=77`);
    assert.equal((await a.get("/api/v1/wallet/receive?tag=abc")).status, 400);
    assert.equal((await a.get("/api/v1/wallet/receive?tag=4294967296")).status, 400);
  });

  test("invalid input is refused before the ledger is asked", async () => {
    const a = await newAgent();
    await loginAs(a, addr());
    const res = await a.postJson("/api/v1/send/check", { destination: "rNope", amount_xrp: "1" });
    assert.equal(res.status, 400);
    assert.equal(res.body.field, "destination");
    assert.equal((await a.get("/api/v1/wallet/history?marker=garbage")).status, 400);
  });

  test("start: passkey sessions use the browser signer, missing providers are refused", async () => {
    const a = await newAgent();
    await loginAs(a, addr(), "XAMAN");
    const noXaman = await a.postJson("/api/v1/send/start", { destination: addr(), amount_xrp: "1" });
    assert.equal(noXaman.status, 409);
    assert.equal(noXaman.body.code, "SEND_UNAVAILABLE");
    const b = await newAgent();
    await loginAs(b, addr(), "WALLETCONNECT", {});
    await saveGroup("walletconnect", { "wc.enabled": "1", "wc.project_id": "test-project", "wc.chain_id": "auto" }, { actor: "t" });
    const noTopic = await b.postJson("/api/v1/send/start", { destination: addr(), amount_xrp: "1" });
    assert.equal(noTopic.body.code, "WC_SESSION_GONE");
    await saveGroup("walletconnect", { "wc.chain_id": "auto" }, { actor: "t" });
  });

  test("sending can be turned off and is paused in maintenance", async () => {
    await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": "key-123", "xaman.api_secret": "secret-value-123456" }, { actor: "t" });
    const a = await newAgent();
    await loginAs(a, addr(), "XAMAN");
    await saveGroup("payments", { "payments.max_xrp": "100000", "payments.max_per_hour": "30" }, { actor: "t" });
    resetSettingsCache();
    const off = await a.postJson("/api/v1/send/start", { destination: addr(), amount_xrp: "1" });
    assert.equal(off.status, 403);
    assert.equal(off.body.code, "SEND_DISABLED");
    await saveGroup("payments", { "payments.send_enabled": "1", "payments.max_xrp": "5", "payments.max_per_hour": "30" }, { actor: "t" });
    const big = await a.postJson("/api/v1/send/start", { destination: addr(), amount_xrp: "6" });
    assert.equal(big.status, 400);
    assert.equal(big.body.field, "amount_xrp");
    await saveGroup("general", { "app.name": "XRPL TOOLS", "app.description": "x", "app.maintenance_mode": "1" }, { actor: "t" });
    const maint = await a.postJson("/api/v1/send/start", { destination: addr(), amount_xrp: "1" });
    assert.equal(maint.status, 503);
    assert.equal(maint.body.code, "MAINTENANCE");
    await saveGroup("general", { "app.name": "XRPL TOOLS", "app.description": "x" }, { actor: "t" });
    await saveGroup("payments", { "payments.send_enabled": "1", "payments.max_xrp": "100000", "payments.max_per_hour": "30" }, { actor: "t" });
    await saveGroup("xaman", { "clear__xaman.api_secret": "1", "xaman.api_key": "" }, { actor: "t" });
  });

  test("status belongs to the wallet that started it", async () => {
    const owner = addr();
    const a = await newAgent();
    const { userId } = await loginAs(a, owner, "XAMAN");
    const uid = "0123456789abcdef0123456789abcdef";
    await setJson(`send:${uid}`, { uid, user_id: userId, wallet: owner, provider: "XAMAN", status: "success", tx_hash: "A".repeat(64), ledger_index: 10, expected: {} }, 60);
    const mine = await a.get(`/api/v1/send/status/${uid}`);
    assert.equal(mine.body.status, "success");
    assert.equal(mine.body.final, true);
    assert.match(mine.body.explorer_url, /\/transactions\/A{64}$/);
    const b = await newAgent();
    await loginAs(b, addr(), "XAMAN");
    assert.equal((await b.get(`/api/v1/send/status/${uid}`)).status, 404);
    assert.equal((await b.postJson(`/api/v1/send/cancel/${uid}`)).status, 404);
    assert.equal((await a.postJson(`/api/v1/send/cancel/${uid}`)).body.code, "SEND_NOT_PENDING");
  });

  test("payment log: final status is kept, admins see it in the audit log", async () => {
    const from = addr();
    const to = addr();
    const tx = { Destination: to, Amount: "2500000", DestinationTag: 9 };
    await logPaymentStart({ sendUid: "abc123", userId: 1, wallet: from, provider: "XAMAN", tx });
    await logPaymentUpdate("abc123", { status: "VALIDATED", txHash: "B".repeat(64), ledgerIndex: 77 });
    await logPaymentUpdate("abc123", { status: "FAILED", errorCode: "late" });
    const a = await newAgent();
    await loginAs(a, adminWallet.classicAddress);
    const page = await a.get("/admin/audit");
    assert.equal(page.status, 200);
    assert.match(page.text, /VALIDATED/);
    assert.ok(page.text.includes(to));
    assert.ok(!/late/.test(page.text), "a final status is never overwritten");
  });
});
