// DM-101, DM-102, DM-104: the site moved from an old address. No real domain: Host headers stand in for them.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";

process.env.TEST_ENV_OVERRIDES = JSON.stringify({ PREVIOUS_PUBLIC_URL: "https://old.example.com" });
const { newAgent, resetDatabase, teardown, loginAs, adminWallet } = await import("./helpers/setup.js");
const { resetSettingsCache } = await import("../src/services/settings.js");
const { getEnv } = await import("../src/config/env.js");
const { getWebAuthnConfig } = await import("../src/webauthn/config.js");

const OLD = "old.example.com";
const NEW = "http://localhost:5890";

before(async () => { resetSettingsCache(); await resetDatabase(); });
after(async () => { delete process.env.TEST_ENV_OVERRIDES; await teardown(); });

test("env: the old address is read; passkeys stay registered for its domain", async () => {
  assert.equal(getEnv().previousOrigin, "https://old.example.com");
  assert.equal(getEnv().previousHost, OLD);
  const cfg = await getWebAuthnConfig();
  assert.equal(cfg.rpId, OLD, "rp_id falls back to the old domain, not the new one");
  assert.equal(cfg.expectedOrigin, NEW, "the browser origin is the new address");
});

test("old address: every page moves with one 301 to the same path and query", async () => {
  const a = await newAgent();
  for (const p of ["/", "/token/ARMY-rArmy?tab=chart", "/help/getting-started", "/pools/new", "/admin/settings", "/sitemap.xml"]) {
    const r = await a.get(p).set("Host", OLD).redirects(0);
    assert.equal(r.status, 301, p);
    assert.equal(r.headers.location, NEW + p, p);
  }
  // nginx may pass the name with a port, or without the public port of the old address
  assert.equal((await a.get("/tokens").set("Host", OLD + ":8443").redirects(0)).status, 301, "old name with a port");
  assert.notEqual((await a.get("/tokens").set("Host", "new.example.com").redirects(0)).status, 301, "another name stays");
  const post = await a.post("/api/v1/anything").set("Host", OLD).send({});
  assert.equal(post.status, 421, "no writes on the old address");
});

test("old address keeps related origins, the move page and its files", async () => {
  const a = await newAgent();
  const wk = await a.get("/.well-known/webauthn").set("Host", OLD);
  assert.equal(wk.status, 200);
  assert.match(wk.headers["content-type"], /application\/json/);
  assert.deepEqual(JSON.parse(wk.text), { origins: [NEW] });

  const page = await a.get("/vault-move").set("Host", OLD);
  assert.equal(page.status, 200);
  assert.equal(page.headers["cross-origin-opener-policy"], "unsafe-none", "the popup must keep its opener");
  assert.match(page.headers["x-robots-tag"], /noindex/);
  assert.match(page.text, /id="vault-move-send" data-target="http:\/\/localhost:5890"/);
  assert.match(page.text, /\/js\/vault_move_send\.js/);
  assert.match(page.text, /Created with <span class="heart"/);
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/, "never inside another site's frame");
  for (const f of ["/js/seed_vault.js", "/js/vault_move_send.js", "/css/app.css"]) assert.equal((await a.get(f).set("Host", OLD)).status, 200, f);
});

test("new address: the receiving page, the hint in My Account, and nothing on the old-only path", async () => {
  const a = await newAgent();
  const page = await a.get("/vault-move");
  assert.equal(page.status, 200);
  assert.equal(page.headers["cross-origin-opener-policy"], "same-origin-allow-popups");
  assert.match(page.text, /id="vault-move" data-source="https:\/\/old\.example\.com"/);
  assert.match(page.text, /\/js\/vault_move\.js/);
  assert.equal((await a.get("/.well-known/webauthn")).status, 404, "related origins only on the old address");
  const r = await a.get("/token/ARMY-rArmy").redirects(0);
  assert.notEqual(r.status, 301, "the new address is not redirected");

  await loginAs(a, adminWallet.classicAddress);
  const acc = await a.get("/account");
  assert.match(acc.text, /data-vault-move="old\.example\.com"/);
});
