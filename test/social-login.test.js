// Social login (Sprint 15): join with X or Google, then the usual passkey wallet ceremony. Fake X and Google on
// localhost; no test reaches them. An X or Google account belongs to one wallet and never opens it on its own.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import xrpl from "xrpl";
import { resetDatabase, newAgent, teardown, query, loginAs, adminWallet } from "./helpers/setup.js";
import { SoftAuthenticator } from "./helpers/authenticator.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";

const ORIGIN = "http://localhost:5890";
const RP = "localhost";
const toHex = (s) => Buffer.from(s, "utf8").toString("hex").toUpperCase();
const proofBlob = (wallet, memoType, nonce) => wallet.sign({ TransactionType: "AccountSet", Account: wallet.classicAddress, Fee: "0", Sequence: 0, LastLedgerSequence: 1, Memos: [{ Memo: { MemoType: toHex(memoType), MemoData: toHex(nonce) } }] }).tx_blob;

// --- fake X and Google: the code "CODE-<user>" signs in as that user when the PKCE verifier matches ------------------
const challenges = new Map(); // state → code_challenge seen at the sign-in page
const seen = [];
let pendingChallenge = null;
const fake = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString();
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const f = Object.fromEntries(new URLSearchParams(body));
    if (req.url === "/x/2/oauth2/token" || req.url === "/google/token") {
      seen.push({ url: req.url, form: f, auth: req.headers.authorization || "" });
      const ok = crypto.createHash("sha256").update(f.code_verifier || "").digest("base64url") === pendingChallenge && /^CODE-/.test(f.code);
      return ok ? send(200, { access_token: `TOKEN-${f.code.slice(5)}`, token_type: "bearer", expires_in: 3600 }) : send(400, { error: "invalid_grant" });
    }
    const who = String(req.headers.authorization || "").replace("Bearer TOKEN-", "");
    if (req.url === "/x/2/users/me") return send(200, { data: { id: who === "x2" ? "2002" : "1001", username: who === "x2" ? "second" : "army_fan", name: "Fan" } });
    if (req.url === "/google/userinfo") return send(200, { sub: "g-" + who, email: "Person@Example.com", email_verified: true, name: "Pat Example" });
    return send(404, {});
  });
});
await new Promise((r) => fake.listen(0, "127.0.0.1", r));
const F = `http://127.0.0.1:${fake.address().port}`;
Object.assign(process.env, {
  SOCIAL_X_AUTH_URL: `${F}/x/authorize`, SOCIAL_X_API_URL: `${F}/x`,
  SOCIAL_GOOGLE_AUTH_URL: `${F}/google/authorize`, SOCIAL_GOOGLE_TOKEN_URL: `${F}/google/token`, SOCIAL_GOOGLE_USERINFO_URL: `${F}/google/userinfo`
});

const SOCIAL = { "social.x_enabled": "1", "social.x_client_id": "x-client-id-123", "social.x_client_secret": "x-secret-456", "social.google_enabled": "1", "social.google_client_id": "g-client.apps.example", "social.google_client_secret": "g-secret-789" };

before(async () => {
  await resetDatabase();
  await saveGroup("social", SOCIAL, { actor: "t" });
  resetSettingsCache();
});
after(async () => { await teardown(); await new Promise((r) => fake.close(r)); });

/** Start at the app, "sign in" at the fake provider, come back to the callback. Returns the callback's answer. */
async function signIn(agent, provider, user) {
  const start = await agent.postJson("/api/v1/onboarding/social/start", { provider });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const u = new URL(start.body.url);
  pendingChallenge = u.searchParams.get("code_challenge");
  challenges.set(u.searchParams.get("state"), pendingChallenge);
  return { start: u, back: await agent.get(`/api/v1/onboarding/social/${provider}/callback?state=${encodeURIComponent(u.searchParams.get("state"))}&code=CODE-${user}`) };
}

/** After the sign-in: the Create wallet ceremony with the nonce from the config (no new passkey start). */
async function createWallet(agent, auth, wallet = xrpl.Wallet.generate()) {
  const cfg = (await agent.get("/api/v1/onboarding/config")).body;
  assert.ok(cfg.session.active && cfg.session.proof_nonce, JSON.stringify(cfg));
  const bind = await agent.postJson("/api/v1/onboarding/wallet", { proof_blob: proofBlob(wallet, cfg.proof_memo_type, cfg.session.proof_nonce) });
  assert.equal(bind.status, 200, JSON.stringify(bind.body));
  const opts = await agent.postJson("/api/v1/webauthn/register/options");
  const verify = await agent.postJson("/api/v1/webauthn/register/verify", { challenge_uid: opts.body.challenge_uid, response: auth.register(opts.body.options) });
  assert.equal(verify.status, 200, JSON.stringify(verify.body));
  return { wallet, done: await agent.postJson("/api/v1/onboarding/complete", { vault_strategy: "PRF_VAULT" }) };
}

describe("social login", () => {
  test("the connect window offers X and Google only when switched on with both keys and the passkey wallet", async () => {
    const a = await newAgent();
    assert.deepEqual((await a.get("/api/v1/connect/config")).body.social, { x: true, google: true });
    await saveGroup("social", { ...SOCIAL, "social.google_client_secret": "", "clear__social.google_client_secret": "1" }, { actor: "t" });
    resetSettingsCache();
    assert.deepEqual((await a.get("/api/v1/connect/config")).body.social, { x: true, google: false });
    assert.equal((await a.postJson("/api/v1/onboarding/social/start", { provider: "google" })).body.code, "SOCIAL_DISABLED");
    assert.equal((await a.postJson("/api/v1/onboarding/social/start", { provider: "facebook" })).body.code, "SOCIAL_PROVIDER");
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    assert.match((await admin.get("/admin/settings")).text, /href="\/admin\/settings\/social"[\s\S]*?Social login/);
    const page = (await admin.get("/admin/settings/social")).text;
    for (const k of ["social.x_enabled", "social.x_client_id", "social.x_client_secret", "social.google_client_id"]) assert.ok(page.includes(`name="${k}"`), k);
    assert.match(page, /not the Consumer Key/);
    const overview = (await admin.get("/admin")).text;
    assert.match(overview, /Join with X<\/td>\s*<td><span class="badge ok">on/);
    assert.match(overview, /Join with Google<\/td>\s*<td><span class="badge ">off/);
    await saveGroup("social", SOCIAL, { actor: "t" });
    resetSettingsCache();
  });

  test("join with X: PKCE sign-in, Create wallet with the identity, the account is linked and logged in with the passkey", async () => {
    const a = await newAgent();
    const { start, back } = await signIn(a, "x", "x1");
    assert.deepEqual([start.searchParams.get("client_id"), start.searchParams.get("scope"), start.searchParams.get("code_challenge_method"), start.searchParams.get("redirect_uri")],
      ["x-client-id-123", "users.read tweet.read", "S256", "http://localhost:5890/api/v1/onboarding/social/x/callback"]);
    assert.equal(back.status, 303);
    assert.equal(back.headers.location, "/wallet/create?via=x");
    assert.equal(seen.at(-1).auth, `Basic ${Buffer.from("x-client-id-123:x-secret-456").toString("base64")}`, "X: the confidential client sends its secret with Basic");
    const cfg = (await a.get("/api/v1/onboarding/config")).body;
    assert.deepEqual(cfg.session.social, { provider: "x", name: "@army_fan" });
    const { wallet, done } = await createWallet(a, new SoftAuthenticator({ origin: ORIGIN, rpId: RP }));
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.provider, "ONBOARDING_X");
    const s = (await a.get("/api/v1/session")).body;
    assert.deepEqual([s.connected, s.account, s.provider], [true, wallet.classicAddress, "WEBAUTHN"]);
    const [row] = await query("SELECT provider, provider_user_id, wallet_address, display_name, email_hash FROM social_identity WHERE provider = 'x'");
    assert.deepEqual({ ...row }, { provider: "x", provider_user_id: "1001", wallet_address: wallet.classicAddress, display_name: "@army_fan", email_hash: null });
  });

  test("the same X account again: no login, no second wallet, the connect window names its wallet", async () => {
    const b = await newAgent();
    const { back } = await signIn(b, "x", "x1");
    const [row] = await query("SELECT wallet_address FROM social_identity WHERE provider_user_id = '1001'");
    assert.equal(back.headers.location, `/?connect=1&social=linked&provider=x&wallet=${row.wallet_address}&name=%40army_fan`);
    assert.equal((await b.get("/api/v1/session")).body.connected, false, "X alone never opens the wallet");
    assert.equal((await b.get("/api/v1/onboarding/config")).body.session.active, false, "no onboarding for a linked account");
  });

  test("join with Google: the secret goes in the form, the e-mail is kept only as a hash", async () => {
    const a = await newAgent();
    const { start, back } = await signIn(a, "google", "g1");
    assert.equal(start.searchParams.get("scope"), "openid email profile");
    assert.equal(back.headers.location, "/wallet/create?via=google");
    assert.equal(seen.at(-1).form.client_secret, "g-secret-789");
    const { done } = await createWallet(a, new SoftAuthenticator({ origin: ORIGIN, rpId: RP }));
    assert.equal(done.body.provider, "ONBOARDING_GOOGLE");
    const [row] = await query("SELECT display_name, email_hash FROM social_identity WHERE provider = 'google'");
    assert.equal(row.display_name, "Pat Example");
    assert.equal(row.email_hash, crypto.createHash("sha256").update("person@example.com").digest("hex"));
    const all = JSON.stringify(await query("SELECT * FROM social_identity"));
    assert.ok(!/example\.com|TOKEN-/.test(all), "no e-mail address and no token is stored");
  });

  test("refused: a state from another browser, a used state, a canceled sign-in, an account linked meanwhile", async () => {
    const a = await newAgent(), b = await newAgent();
    const start = await a.postJson("/api/v1/onboarding/social/start", { provider: "x" });
    const state = new URL(start.body.url).searchParams.get("state");
    pendingChallenge = new URL(start.body.url).searchParams.get("code_challenge");
    const other = await b.get(`/api/v1/onboarding/social/x/callback?state=${state}&code=CODE-x2`);
    assert.match(decodeURIComponent(other.headers.location), /started in another browser/);
    assert.match(decodeURIComponent((await a.get(`/api/v1/onboarding/social/x/callback?state=${state}&code=CODE-x2`)).headers.location), /expired/, "the state was used up by the first try");
    assert.match(decodeURIComponent((await a.get("/api/v1/onboarding/social/x/callback?error=access_denied")).headers.location), /You canceled the sign-in with X/);
    // two browsers join with the same new X account; the second to finish is refused
    const c = await newAgent(), d = await newAgent();
    await signIn(c, "x", "x2");
    await signIn(d, "x", "x2");
    const first = await createWallet(c, new SoftAuthenticator({ origin: ORIGIN, rpId: RP }));
    assert.equal(first.done.status, 200);
    const second = await createWallet(d, new SoftAuthenticator({ origin: ORIGIN, rpId: RP }));
    assert.deepEqual([second.done.status, second.done.body.code], [409, "SOCIAL_IDENTITY_LINKED"]);
    assert.equal((await d.get("/api/v1/session")).body.connected, false);
  });
});
