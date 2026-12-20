// Place order and cancel order (Swap card) against a fake XRPL node and a replaced Xaman.
// Nothing leaves the test: the node is test/helpers/fake-xrpl.js, Xaman's payload calls are mocked.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown } from "./helpers/setup.js";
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
const me = xrpl.Wallet.generate().classicAddress;
const other = xrpl.Wallet.generate().classicAddress;
const rl = (value) => ({ ...token, value });
let node;
let agent;
let offers = [];

before(async () => {
  node = await startFakeXrpl({
    account_info: (req) => (req.account === token.issuer
      ? { account_data: { Account: token.issuer, Flags: 0, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: "60000000", OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_lines: () => ({ lines: [{ account: token.issuer, currency: token.currency, balance: "30", limit: "0", freeze_peer: false }] }),
    account_offers: () => ({ offers })
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await saveGroup("swap", { "swap.enabled": "1", "swap.max_xrp": "10000", "swap.max_per_hour": "1000", "swap.fee_percent": "0", "swap.fee_account": "", "swap.fee_destination_tag": "" }, { actor: "t" });
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => {
  await teardown();
  await node.close();
});

const ORDER = { direction: "XRP_RLUSD", amount: "10", price: "2.5", expiry: "none" };

describe("check and place", () => {
  test("the review lines come from the server's own reading of the form", async () => {
    const r = await agent.postJson("/api/v1/order/check", ORDER);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.title, "Place order: XRP to RLUSD");
    assert.deepEqual(r.body.lines.slice(0, 4), [["You give", "10 XRP"], ["You get at least", "25 RLUSD"], ["Price", "2.5 RLUSD per XRP"], ["Valid", "until canceled"]]);
  });

  test("bad input and missing funds are refused with the field", async () => {
    let r = await agent.postJson("/api/v1/order/check", { ...ORDER, price: "0" });
    assert.deepEqual([r.status, r.body.code, r.body.field], [400, "INVALID_ORDER", "price"]);
    r = await agent.postJson("/api/v1/order/check", { ...ORDER, expiry: "1y" });
    assert.equal(r.body.field, "expiry");
    r = await agent.postJson("/api/v1/order/check", { ...ORDER, amount: "58.9" });
    assert.equal(r.body.code, "INSUFFICIENT_XRP", "the open offer keeps 0.2 XRP locked");
    assert.equal((await agent.postJson("/api/v1/order/check", { ...ORDER, amount: "58.7" })).status, 200, "58.999 available, 0.2 of it locked");
    r = await agent.postJson("/api/v1/order/check", { direction: "RLUSD_XRP", amount: "31", price: "2.5" });
    assert.equal(r.body.code, "INSUFFICIENT_RLUSD");
  });

  test("Xaman: an OfferCreate with tfSell only, the price and the memo; no fill-or-kill", async () => {
    created = [];
    const r = await agent.postJson("/api/v1/order/start", { ...ORDER, expiry: "7d", TakerGets: "1", Flags: 0 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tx = created[0].txjson;
    assert.equal(tx.TransactionType, "OfferCreate");
    assert.equal(tx.TakerGets, "10000000");
    assert.deepEqual(tx.TakerPays, rl("25"));
    assert.equal(tx.Flags, sw.TF_SELL);
    assert.equal(tx.LastLedgerSequence, LEDGER + 300);
    const in7d = Math.floor(Date.now() / 1000) - 946_684_800 + 7 * 86_400;
    assert.ok(Math.abs(tx.Expiration - in7d) < 5, "valid 7 days");
    assert.match(Buffer.from(tx.Memos[0].Memo.MemoData, "hex").toString(), /^Placed order with XRPL TOOLS by xrpl\.army$/);
    assert.match(created[0].custom_meta.instruction, /give 10 XRP for at least 25 RLUSD/);
  });

  test("validated: placed and open, or filled right away", async () => {
    const r = await agent.postJson("/api/v1/order/start", ORDER);
    const id = r.body.order_id;
    const row = await getJson(`order:${id}`);
    await setJson(`order:${id}`, { ...row, status: "submitted", tx_hash: "C".repeat(64) }, 600);
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 2, tx_json: { ...row.expected, Fee: "12", Sequence: 5 },
      meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [{ CreatedNode: { LedgerEntryType: "Offer", NewFields: { Account: me, Sequence: 5, TakerGets: "10000000", TakerPays: rl("25") } } }] } }));
    const s = await agent.get(`/api/v1/order/status/${id}`);
    assert.equal(s.body.status, "success", JSON.stringify(s.body));
    assert.equal(s.body.open, true);
    assert.match(s.body.message, /^Placed\. Your order is open/);

    const r2 = await agent.postJson("/api/v1/order/start", ORDER);
    const row2 = await getJson(`order:${r2.body.order_id}`);
    await setJson(`order:${r2.body.order_id}`, { ...row2, status: "submitted", tx_hash: "D".repeat(64) }, 600);
    const amt = (v) => ({ currency: token.currency, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: v });
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 3, tx_json: { ...row2.expected, Fee: "12", Sequence: 6 },
      meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [
        { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: "89999988" }, PreviousFields: { Balance: "100000000" } } },
        { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: amt("56"), LowLimit: { currency: token.currency, issuer: me, value: "0" }, HighLimit: { currency: token.currency, issuer: token.issuer, value: "0" } }, PreviousFields: { Balance: amt("30") } } }
      ] } }));
    const s2 = await agent.get(`/api/v1/order/status/${r2.body.order_id}`);
    assert.equal(s2.body.open, false);
    assert.equal(s2.body.message, "Filled right away: 10 XRP for 26 RLUSD.");
  });

  test("a signed transaction that is not the order is a failure", async () => {
    const r = await agent.postJson("/api/v1/order/start", ORDER);
    const row = await getJson(`order:${r.body.order_id}`);
    await setJson(`order:${r.body.order_id}`, { ...row, status: "submitted", tx_hash: "E".repeat(64) }, 600);
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 2, tx_json: { ...row.expected, Flags: sw.TF_SELL | sw.TF_FILL_OR_KILL }, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } }));
    const s = await agent.get(`/api/v1/order/status/${r.body.order_id}`);
    assert.deepEqual([s.body.status, s.body.code], ["failed", "TX_MISMATCH"]);
  });

  test("status and withdraw only for the owner", async () => {
    const r = await agent.postJson("/api/v1/order/start", ORDER);
    const stranger = await newAgent();
    await loginAs(stranger, other, "XAMAN");
    assert.equal((await stranger.get(`/api/v1/order/status/${r.body.order_id}`)).status, 404);
    assert.equal((await stranger.postJson(`/api/v1/order/withdraw/${r.body.order_id}`, {})).status, 404);
    assert.equal((await agent.postJson(`/api/v1/order/withdraw/${r.body.order_id}`, {})).body.canceled, true);
    assert.equal((await agent.get(`/api/v1/order/status/${r.body.order_id}`)).body.status, "rejected");
  });
});

describe("open orders and cancel", () => {
  before(() => {
    offers = [
      { seq: 9, flags: 0x00080000, taker_gets: "10000000", taker_pays: rl("25"), expiration: 900_000_000 },
      { seq: 11, flags: 0, taker_gets: rl("5"), taker_pays: "2000000" },
      { seq: 12, flags: 0, taker_gets: "1000000", taker_pays: { currency: "USD", issuer: other, value: "1" } }
    ];
  });

  test("only XRP / RLUSD orders, newest first, with price and expiry", async () => {
    const r = await agent.get("/api/v1/order/open");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.orders.map((o) => [o.sequence, o.direction, o.price]), [[11, "RLUSD_XRP", 2.5], [9, "XRP_RLUSD", 2.5]]);
    assert.deepEqual(r.body.orders[1].give, { amount: "10", currency: "XRP" });
    assert.equal(r.body.orders[1].expires_at, new Date((900_000_000 + 946_684_800) * 1000).toISOString());
  });

  test("cancel: only an own open order, built as OfferCancel by the server", async () => {
    assert.equal((await agent.postJson("/api/v1/order/check", { cancel: 12 })).body.code, "ORDER_NOT_OPEN", "not an XRP / RLUSD order");
    assert.equal((await agent.postJson("/api/v1/order/check", { cancel: "x" })).body.code, "INVALID_ORDER");
    const c = await agent.postJson("/api/v1/order/check", { cancel: 9 });
    assert.equal(c.body.title, "Cancel order");
    created = [];
    const r = await agent.postJson("/api/v1/order/start", { cancel: 9 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const tx = created[0].txjson;
    assert.deepEqual([tx.TransactionType, tx.OfferSequence, tx.Account], ["OfferCancel", 9, me]);
    const row = await getJson(`order:${r.body.order_id}`);
    await setJson(`order:${r.body.order_id}`, { ...row, status: "submitted", tx_hash: "F".repeat(64) }, 600);
    node.set("tx", () => ({ validated: true, ledger_index: LEDGER + 2, tx_json: { ...row.expected, Fee: "12" }, meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } }));
    const s = await agent.get(`/api/v1/order/status/${r.body.order_id}`);
    assert.equal(s.body.status, "success");
    assert.match(s.body.message, /^Order canceled/);
  });
});

describe("cards on top of My Account", () => {
  test("the summary carries RLUSD, open offers and trust lines", async () => {
    const r = await agent.get("/api/v1/wallet/summary");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.holdings, { rlusd: { balance: "30", trustline: true, frozen: false }, trust_lines: 1, offers: 3 });
  });
});

describe("filled orders", () => {
  test("offers taken by others count, swaps and cancels do not", async () => {
    const offerNode = (kind, final, prev) => ({ [kind]: { LedgerEntryType: "Offer", FinalFields: { Account: me, Sequence: 9, ...final }, ...(prev ? { PreviousFields: prev } : {}) } });
    node.set("account_tx", () => ({ transactions: [
      { validated: true, hash: "1".repeat(64), tx_json: { Account: other, TransactionType: "OfferCreate", Flags: 0, date: 800_000_000 },
        meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [offerNode("ModifiedNode", { TakerGets: "6000000", TakerPays: rl("15") }, { TakerGets: "10000000", TakerPays: rl("25") })] } },
      { validated: true, hash: "2".repeat(64), tx_json: { Account: me, TransactionType: "OfferCreate", Flags: sw.TF_SELL | sw.TF_FILL_OR_KILL, TakerGets: "1000000", TakerPays: rl("2"), Fee: "12" },
        meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [] } },
      { validated: true, hash: "3".repeat(64), tx_json: { Account: me, TransactionType: "OfferCancel", OfferSequence: 9 },
        meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [offerNode("DeletedNode", { TakerGets: "6000000", TakerPays: rl("15") })] } }
    ] }));
    const r = await agent.get("/api/v1/order/filled");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.fills.length, 1);
    const [f] = r.body.fills;
    assert.deepEqual([f.when, f.direction, f.gave, f.got, f.price, f.sequence], ["taken", "XRP_RLUSD", { amount: "4", currency: "XRP" }, { amount: "10", currency: "RLUSD" }, 2.5, 9]);
    assert.equal(f.date, new Date((800_000_000 + 946_684_800) * 1000).toISOString());
  });
});

describe("passkey wallet", () => {
  let desktop;

  before(async () => {
    desktop = await newAgent();
    const { userId } = await loginAs(desktop, me, "WEBAUTHN");
    await insertCredential({ userId, walletAddress: me, credentialId: "cred-order-1", publicKeyB64u: "AAAA", counter: 0, transports: ["hybrid"] });
  });

  test("a passkey session uses the passkey routes; the intent is exactly the order", async () => {
    assert.equal((await desktop.postJson("/api/v1/order/start", ORDER)).body.code, "USE_PASSKEY_SIGNER");
    const s = await desktop.postJson("/api/v1/order/passkey/start", ORDER);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.finish_path, "/order/passkey/finish");
    assert.deepEqual([s.body.tx_json.TransactionType, s.body.tx_json.TakerGets, s.body.tx_json.Flags, s.body.tx_json.Sequence], ["OfferCreate", "10000000", sw.TF_SELL, 5]);
  });

  test("an order's passkey signature can't be finished as a swap", async () => {
    const s = await desktop.postJson("/api/v1/order/passkey/start", ORDER);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const r = await desktop.postJson("/api/v1/swap/passkey/finish", { intent_uid: s.body.intent_uid, challenge_uid: s.body.challenge_uid, response: { id: "cred-order-1" }, signed_tx_blob: "AB".repeat(20) });
    assert.deepEqual([r.status, r.body.code], [404, "INTENT_NOT_FOUND"]);
  });
});

describe("a price far from the market", () => {
  before(() => {
    // Best bid 2.4 and best ask 2.6 RLUSD per XRP.
    node.set("book_offers", (req) => ({ offers: req.taker_gets.currency === "XRP"
      ? [{ TakerGets: "10000000", TakerPays: rl("26") }]
      : [{ TakerGets: rl("24"), TakerPays: "10000000" }] }));
  });

  test("selling far below the best bid, or buying far above the best ask, must be confirmed", async () => {
    let r = await agent.postJson("/api/v1/order/check", { ...ORDER, price: "2.3" });
    assert.equal(r.body.price_warning, null, "4.2 % below the bid: no question");
    r = await agent.postJson("/api/v1/order/check", { ...ORDER, price: "0.24" });
    assert.match(r.body.price_warning, /90\.0 % below the market \(2\.4 RLUSD per XRP\)/);
    created = [];
    r = await agent.postJson("/api/v1/order/start", { ...ORDER, price: "0.24" });
    assert.deepEqual([r.status, r.body.code, created.length], [409, "PRICE_CONFIRM", 0], "nothing goes to the wallet without the tick");
    r = await agent.postJson("/api/v1/order/start", { ...ORDER, price: "0.24", price_confirmed: "yes" });
    assert.equal(r.body.code, "PRICE_CONFIRM", "only true counts");
    r = await agent.postJson("/api/v1/order/start", { ...ORDER, price: "0.24", price_confirmed: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await agent.postJson("/api/v1/order/check", { direction: "RLUSD_XRP", amount: "10", price: "3", expiry: "none" });
    assert.match(r.body.price_warning, /15\.4 % above the market \(2\.6 RLUSD per XRP\)/);
  });
});
