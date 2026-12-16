import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { SoftAuthenticator } from "./helpers/authenticator.js";
import { saveGroup } from "../src/services/settings.js";
import { setJson } from "../src/db/redis.js";
import { finishIntent, passkeySigner, signedTxMatchesIntent, startIntent } from "../src/webauthn/signing.js";
import { getSignIntent } from "../src/webauthn/store.js";

const ORIGIN = "http://localhost:5890";
const RP = "localhost";
const toHex = (s) => Buffer.from(s, "utf8").toString("hex").toUpperCase();

function proofBlob(wallet, memoType, nonce, overrides = {}) {
  return wallet.sign({
    TransactionType: "AccountSet",
    Account: wallet.classicAddress,
    Fee: "0",
    Sequence: 0,
    LastLedgerSequence: 1,
    Memos: [{ Memo: { MemoType: toHex(memoType), MemoData: toHex(nonce) } }],
    ...overrides
  }).tx_blob;
}

async function registerPasskey(agent, auth) {
  const opts = await agent.postJson("/api/v1/webauthn/register/options");
  assert.equal(opts.status, 200, JSON.stringify(opts.body));
  assert.equal(opts.body.options.authenticatorSelection.residentKey, "required");
  const response = auth.register(opts.body.options);
  const verify = await agent.postJson("/api/v1/webauthn/register/verify", { challenge_uid: opts.body.challenge_uid, response });
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  return verify.body.credential_id;
}

async function passkeyLogin(agent, auth) {
  const start = await agent.postJson("/api/v1/connect/webauthn/start");
  assert.equal(start.status, 200);
  const response = auth.assert(start.body.options);
  return agent.postJson("/api/v1/connect/webauthn/finish", { challenge_uid: start.body.challenge_uid, response });
}

/** Full onboarding: start, prove wallet, register passkey, complete. */
async function onboard(agent, auth, wallet = xrpl.Wallet.generate()) {
  const start = await agent.postJson("/api/v1/onboarding/passkey/start");
  assert.equal(start.status, 200);
  const bind = await agent.postJson("/api/v1/onboarding/wallet", { proof_blob: proofBlob(wallet, start.body.proof_memo_type, start.body.proof_nonce) });
  assert.equal(bind.status, 200, JSON.stringify(bind.body));
  const credentialId = await registerPasskey(agent, auth);
  const done = await agent.postJson("/api/v1/onboarding/complete", { vault_strategy: "PRF_VAULT" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return { wallet, credentialId };
}

before(resetDatabase);
after(teardown);

describe("session API", () => {
  test("guest session and logout", async () => {
    const agent = await newAgent();
    const s = await agent.get("/api/v1/session");
    assert.equal(s.body.connected, false);
    const w = xrpl.Wallet.generate().classicAddress;
    await loginAs(agent, w);
    const s2 = await agent.get("/api/v1/session");
    assert.equal(s2.body.connected, true);
    assert.equal(s2.body.account, w);
    assert.equal(s2.body.role, "user");
    await agent.postJson("/api/v1/session/logout");
    assert.equal((await agent.get("/api/v1/session")).body.connected, false);
  });

  test("admin wallet resolves to admin", async () => {
    const agent = await newAgent();
    await loginAs(agent, adminWallet.classicAddress);
    const s = await agent.get("/api/v1/session");
    assert.equal(s.body.role, "admin");
    assert.equal(s.body.access.isAdmin, true);
  });

  test("expired session is not accepted", async () => {
    const agent = await newAgent();
    const { token } = await loginAs(agent, xrpl.Wallet.generate().classicAddress);
    const { sha256Hex } = await import("../src/lib/crypto.js");
    await query("UPDATE connect_sessions SET expires_at = NOW() - INTERVAL 1 MINUTE WHERE session_id = ?", [sha256Hex(token)]);
    assert.equal((await agent.get("/api/v1/session")).body.connected, false);
  });

  test("session tokens are stored hashed", async () => {
    const agent = await newAgent();
    const { token } = await loginAs(agent, xrpl.Wallet.generate().classicAddress);
    const rows = await query("SELECT session_id FROM connect_sessions WHERE session_id = ?", [token]);
    assert.equal(rows.length, 0);
  });
});

describe("Xaman / WalletConnect gates", () => {
  test("not configured -> 503 with a clear code", async () => {
    const agent = await newAgent();
    const x = await agent.postJson("/api/v1/connect/xaman");
    assert.equal(x.status, 503);
    assert.equal(x.body.code, "XAMAN_NOT_CONFIGURED");
    const w = await agent.postJson("/api/v1/connect/wc");
    assert.equal(w.status, 503);
    assert.equal(w.body.code, "WC_NOT_CONFIGURED");
    const cfg = await agent.get("/api/v1/connect/config");
    assert.equal(cfg.body.xaman.enabled, false);
    assert.equal(cfg.body.walletconnect.enabled, false);
  });

  test("disabled provider -> 403", async () => {
    await saveGroup("xaman", { "xaman.api_key": "k", "xaman.api_secret": "s-123456789" }, { actor: "t" }); // enabled unchecked => false
    const agent = await newAgent();
    const x = await agent.postJson("/api/v1/connect/xaman");
    assert.equal(x.status, 403);
    assert.equal(x.body.code, "XAMAN_DISABLED");
  });

  test("a pending request cannot be redeemed by another browser", async () => {
    const owner = await newAgent();
    const thief = await newAgent();
    // Simulate a WalletConnect approval bound to `owner`'s browser.
    const { sha256Hex } = await import("../src/lib/crypto.js");
    const bindToken = "owner-binding-token-0123456789";
    owner.jar.setCookie(`xt_connect=${bindToken}; Path=/`, "127.0.0.1", "/");
    const payloadId = "a".repeat(32);
    const victim = xrpl.Wallet.generate().classicAddress;
    await setJson(`connect:wc:${payloadId}`, { bind: sha256Hex(bindToken), status: "connected", wallet: victim, topic: "t", chain_id: "xrpl:0" }, 60);
    const stolen = await thief.get(`/api/v1/connect/wc/${payloadId}`);
    assert.equal(stolen.status, 404);
    assert.equal(stolen.body.code, "CONNECT_REQUEST_UNKNOWN");
    const mine = await owner.get(`/api/v1/connect/wc/${payloadId}`);
    assert.equal(mine.body.connected, true);
    const s = await owner.get("/api/v1/session");
    assert.equal(s.body.account, victim);
    assert.equal(s.body.provider, "WALLETCONNECT");
  });
});

describe("passkey login (connected user adds a passkey)", () => {
  test("register, log in in a fresh browser, revoke", async () => {
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const wallet = xrpl.Wallet.generate().classicAddress;
    const a = await newAgent();
    await loginAs(a, wallet, "XAMAN");
    const credId = await registerPasskey(a, auth);

    const b = await newAgent();
    const login = await passkeyLogin(b, auth);
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const s = await b.get("/api/v1/session");
    assert.equal(s.body.account, wallet);
    assert.equal(s.body.provider, "WEBAUTHN");
    assert.equal(s.body.passkey_active, true);

    const list = await b.get("/api/v1/webauthn/credentials");
    assert.equal(list.body.credentials.length, 1);
    const rev = await b.postJson("/api/v1/webauthn/credentials/revoke", { credential_id: credId });
    assert.equal(rev.status, 200);
    const c = await newAgent();
    const again = await passkeyLogin(c, auth);
    assert.equal(again.status, 409);
    assert.equal(again.body.code, "CREDENTIAL_NOT_FOUND");
  });

  test("challenge is single use", async () => {
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const a = await newAgent();
    await loginAs(a, xrpl.Wallet.generate().classicAddress);
    await registerPasskey(a, auth);
    const b = await newAgent();
    const start = await b.postJson("/api/v1/connect/webauthn/start");
    const response = auth.assert(start.body.options);
    assert.equal((await b.postJson("/api/v1/connect/webauthn/finish", { challenge_uid: start.body.challenge_uid, response })).status, 200);
    const replay = await b.postJson("/api/v1/connect/webauthn/finish", { challenge_uid: start.body.challenge_uid, response });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.code, "CHALLENGE_NOT_PENDING");
  });

  test("wrong origin and missing user verification are rejected", async () => {
    const good = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const a = await newAgent();
    await loginAs(a, xrpl.Wallet.generate().classicAddress);
    await registerPasskey(a, good);
    const phish = Object.assign(Object.create(SoftAuthenticator.prototype), good, { origin: "https://evil.example" });
    const b = await newAgent();
    const start = await b.postJson("/api/v1/connect/webauthn/start");
    const res = await b.postJson("/api/v1/connect/webauthn/finish", { challenge_uid: start.body.challenge_uid, response: phish.assert(start.body.options) });
    assert.equal(res.status, 401);

    const noUv = Object.assign(Object.create(SoftAuthenticator.prototype), good, { userVerified: false });
    const start2 = await b.postJson("/api/v1/connect/webauthn/start");
    const res2 = await b.postJson("/api/v1/connect/webauthn/finish", { challenge_uid: start2.body.challenge_uid, response: noUv.assert(start2.body.options) });
    assert.equal(res2.status, 401);
  });

  test("onboarding_only blocks connected users from adding passkeys", async () => {
    await saveGroup("webauthn", { "webauthn.enabled": "1", "webauthn.onboarding_only": "1", "webauthn.require_uv": "1", "webauthn.challenge_ttl_sec": "300", "webauthn.assertion_timeout_ms": "120000", "webauthn.max_assertions_per_min": "12", "webauthn.max_sign_attempts_per_min": "12", "webauthn.max_registrations_per_day": "5", "webauthn.rp_id": "", "webauthn.rp_name": "", "webauthn.expected_origin": "" }, { actor: "t" });
    const a = await newAgent();
    await loginAs(a, xrpl.Wallet.generate().classicAddress);
    const res = await a.postJson("/api/v1/webauthn/register/options");
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "WEBAUTHN_SCOPE_RESTRICTED");
    await saveGroup("webauthn", { "reset__webauthn.onboarding_only": "1", "webauthn.enabled": "1", "webauthn.require_uv": "1", "webauthn.challenge_ttl_sec": "300", "webauthn.assertion_timeout_ms": "120000", "webauthn.max_assertions_per_min": "12", "webauthn.max_sign_attempts_per_min": "12", "webauthn.max_registrations_per_day": "5", "webauthn.rp_id": "", "webauthn.rp_name": "", "webauthn.expected_origin": "" }, { actor: "t" });
  });
});

describe("passkey wallet onboarding", () => {
  test("full flow creates a WEBAUTHN session for the proven wallet", async () => {
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const a = await newAgent();
    const { wallet } = await onboard(a, auth);
    const s = await a.get("/api/v1/session");
    assert.equal(s.body.account, wallet.classicAddress);
    assert.equal(s.body.provider, "WEBAUTHN");
    assert.equal(s.body.role, "user");
    const state = await query("SELECT ledger_state FROM onboarding_account_state WHERE wallet_address = ?", [wallet.classicAddress]);
    assert.equal(state.length, 1);
    // window closed: cannot complete twice
    const again = await a.postJson("/api/v1/onboarding/complete");
    assert.equal(again.status, 409);
  });

  test("SECURITY: cannot bind someone else's wallet", async () => {
    const a = await newAgent();
    const start = await a.postJson("/api/v1/onboarding/passkey/start");
    const attacker = xrpl.Wallet.generate();
    // Proof signed by the attacker key but claiming the admin account.
    const forged = proofBlob(attacker, start.body.proof_memo_type, start.body.proof_nonce, { Account: adminWallet.classicAddress });
    const res = await a.postJson("/api/v1/onboarding/wallet", { proof_blob: forged });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, "PROOF_KEY_MISMATCH");
    // And without a proven wallet there is no registration or completion.
    assert.equal((await a.postJson("/api/v1/webauthn/register/options")).body.code, "ONBOARDING_WALLET_REQUIRED");
    assert.equal((await a.postJson("/api/v1/onboarding/complete", { wallet_address: adminWallet.classicAddress })).body.code, "ONBOARDING_WALLET_REQUIRED");
  });

  test("proof must match this session's nonce and be inert", async () => {
    const a = await newAgent();
    const start = await a.postJson("/api/v1/onboarding/passkey/start");
    const w = xrpl.Wallet.generate();
    const wrongNonce = await a.postJson("/api/v1/onboarding/wallet", { proof_blob: proofBlob(w, start.body.proof_memo_type, "deadbeef") });
    assert.equal(wrongNonce.body.code, "PROOF_NONCE_MISMATCH");
    const live = await a.postJson("/api/v1/onboarding/wallet", { proof_blob: proofBlob(w, start.body.proof_memo_type, start.body.proof_nonce, { Fee: "12", Sequence: 5, LastLedgerSequence: 99999999 }) });
    assert.equal(live.body.code, "PROOF_NOT_INERT");
  });

  test("complete requires a registered passkey", async () => {
    const a = await newAgent();
    const start = await a.postJson("/api/v1/onboarding/passkey/start");
    const w = xrpl.Wallet.generate();
    await a.postJson("/api/v1/onboarding/wallet", { proof_blob: proofBlob(w, start.body.proof_memo_type, start.body.proof_nonce) });
    const res = await a.postJson("/api/v1/onboarding/complete");
    assert.equal(res.body.code, "NO_ACTIVE_CREDENTIAL");
  });

  test("passkey login works for the onboarded wallet", async () => {
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const a = await newAgent();
    const { wallet } = await onboard(a, auth);
    const b = await newAgent();
    const login = await passkeyLogin(b, auth);
    assert.equal(login.body.account, wallet.classicAddress);
  });
});

describe("passkey payment signing", () => {
  test("signed blob must match the intent exactly", () => {
    const w = xrpl.Wallet.generate();
    const intent = { TransactionType: "Payment", Account: w.classicAddress, Destination: xrpl.Wallet.generate().classicAddress, Amount: "1000", Fee: "12", Sequence: 7, LastLedgerSequence: 100, Flags: 0 };
    const good = xrpl.decode(w.sign(intent).tx_blob);
    assert.equal(signedTxMatchesIntent(good, intent, w.classicAddress), true);
    const tampered = xrpl.decode(w.sign({ ...intent, Amount: "999999" }).tx_blob);
    assert.equal(signedTxMatchesIntent(tampered, intent, w.classicAddress), false);
    const extra = xrpl.decode(w.sign({ ...intent, DestinationTag: 5 }).tx_blob);
    assert.equal(signedTxMatchesIntent(extra, intent, w.classicAddress), false);
    // Memos: the stored intent comes back from MySQL JSON with reordered keys; still the same payment.
    const memo = { MemoType: "746578742F706C61696E", MemoData: "6869" };
    const withMemo = { ...intent, Memos: [{ Memo: memo }] };
    const signedMemo = xrpl.decode(w.sign(withMemo).tx_blob);
    const reordered = { ...withMemo, Memos: [{ Memo: { MemoData: memo.MemoData, MemoType: memo.MemoType } }] };
    assert.equal(signedTxMatchesIntent(signedMemo, reordered, w.classicAddress), true);
    const otherMemo = { ...withMemo, Memos: [{ Memo: { ...memo, MemoData: "6868" } }] };
    assert.equal(signedTxMatchesIntent(signedMemo, otherMemo, w.classicAddress), false);
    assert.equal(signedTxMatchesIntent(good, withMemo, w.classicAddress), false, "a dropped memo is a different transaction");
  });

  test("a second or repeated finish is refused and never turns a payment on its way into a failed one", async () => {
    const agent = await newAgent();
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    const { wallet, credentialId } = await onboard(agent, auth);
    const [cred] = await query("SELECT user_id FROM webauthn_credential WHERE credential_id = ?", [credentialId]);
    const owner = { connected: true, user_account_id: cred.user_id, wallet_address: wallet.classicAddress };
    const answer = () => ({ code: 200, status(c) { this.code = c; return this; }, set() { return this; }, setHeader() {}, json(b) { this.body = b; return this; } });
    const prepared = { TransactionType: "Payment", Account: wallet.classicAddress, Destination: xrpl.Wallet.generate().classicAddress, Amount: "1000", Fee: "12", Sequence: 7, LastLedgerSequence: 100 };
    const signer = await passkeySigner({ owner }, answer());
    const start = async () => {
      const s = await startIntent(signer, { prepared, scope: "test" });
      const body = { intent_uid: s.intent_uid, challenge_uid: s.challenge_uid, response: auth.assert(s.options), signed_tx_blob: wallet.sign(prepared).tx_blob };
      return { uid: s.intent_uid, body };
    };
    const status = async (uid) => (await getSignIntent(uid, cred.user_id, wallet.classicAddress)).status;
    const results = [];
    const finish = async (body, opts = {}) => {
      const res = answer();
      await finishIntent({ owner, body }, res, { accepts: () => true, onResult: async (uid, r) => { results.push(r.status); }, ...opts });
      return res;
    };
    let arrive;
    let sent = 0;
    const ledger = new Promise((resolve) => { arrive = resolve; });
    const submit = () => { sent += 1; return ledger; };

    // Two at the same moment, and one more after the browser was told "submitted".
    const one = await start();
    const both = await Promise.all([finish(one.body, { submit, answerAfterMs: 50 }), finish(one.body, { submit, answerAfterMs: 50 })]);
    assert.deepEqual(both.map((r) => r.code).sort(), [200, 409]);
    assert.equal((await finish(one.body, { submit })).body.code, "INTENT_NOT_ACTIVE");
    assert.equal(sent, 1);
    assert.deepEqual(results, ["SUBMITTED"]);
    assert.equal(await status(one.uid), "SUBMITTED");
    arrive({ ok: true, hash: "A".repeat(64), ledger_index: 99 });
    for (let i = 0; i < 50 && results.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(results, ["SUBMITTED", "VALIDATED"]);
    assert.equal(await status(one.uid), "VALIDATED");

    // The request that used the challenge still ends the intent when its content is wrong.
    const two = await start();
    const wrong = await finish({ ...two.body, signed_tx_blob: wallet.sign({ ...prepared, Amount: "999999" }).tx_blob }, { submit });
    assert.equal(wrong.body.code, "INTENT_MISMATCH");
    assert.equal(await status(two.uid), "FAILED");
    assert.equal(results.at(-1), "FAILED");
    assert.equal(sent, 1);
  });

  test("start validates input and requires a passkey", async () => {
    const a = await newAgent();
    await loginAs(a, xrpl.Wallet.generate().classicAddress, "XAMAN");
    const noKey = await a.postJson("/api/v1/webauthn/sign/payment/start", { destination: xrpl.Wallet.generate().classicAddress, amount_xrp: "1" });
    assert.equal(noKey.body.code, "NO_ACTIVE_CREDENTIAL");
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    await registerPasskey(a, auth);
    for (const body of [{ destination: "rBad", amount_xrp: "1" }, { destination: xrpl.Wallet.generate().classicAddress, amount_xrp: "-1" }, { destination: xrpl.Wallet.generate().classicAddress, amount_xrp: "1.1234567" }]) {
      const r = await a.postJson("/api/v1/webauthn/sign/payment/start", body);
      assert.equal(r.status, 400);
      assert.equal(r.body.code, "INVALID_PAYMENT");
    }
  });

  test("unfunded wallet gets ACCOUNT_NOT_FOUND from the live node", async (t) => {
    const a = await newAgent();
    const auth = new SoftAuthenticator({ origin: ORIGIN, rpId: RP });
    await onboard(a, auth);
    const r = await a.postJson("/api/v1/webauthn/sign/payment/start", { destination: xrpl.Wallet.generate().classicAddress, amount_xrp: "1" });
    if (r.body.code === "TX_PREPARE_FAILED") return t.skip("XRPL node unreachable from test host");
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "ACCOUNT_NOT_FOUND");
  });
});
