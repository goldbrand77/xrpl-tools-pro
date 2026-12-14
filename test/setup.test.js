// Sprint 2: first-admin setup wizard and admin management (IN-101..104).
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";

process.env.TEST_ENV_OVERRIDES = JSON.stringify({ ADMIN_WALLETS: "" }); // fresh install: no admin anywhere
const h = await import("./helpers/setup.js");
const setup = await import("../src/services/setup.js");

const walletA = xrpl.Wallet.generate().classicAddress;
const walletB = xrpl.Wallet.generate().classicAddress;

async function postForm(agent, url, fields = {}) {
  return agent.post(url).type("form").send({ _csrf: agent.csrf, ...fields });
}

before(async () => {
  await h.resetDatabase();
});
after(async () => {
  await h.teardown();
});

describe("setup mode", () => {
  beforeEach(async () => {
    await h.resetDatabase();
  });

  test("Xaman / WalletConnect keys can be added during setup, only with a valid setup code", async () => {
    const agent = await h.newAgent();
    let res = await postForm(agent, "/setup/providers", { wc_project_id: "abc123" });
    assert.equal(res.headers.location, "/setup?error=SETUP_CODE_INVALID");

    const { code } = await setup.issueSetupCode();
    await postForm(agent, "/setup/code", { code });
    let page = await agent.get("/setup");
    assert.match(page.text, /Log in with Xaman or WalletConnect\?/);
    let cfg = (await agent.get("/api/v1/connect/config")).body;
    assert.equal(!!cfg.walletconnect?.enabled, false);

    res = await postForm(agent, "/setup/providers", {});
    assert.equal(res.headers.location, "/setup?error=NOTHING_TO_SAVE");
    res = await postForm(agent, "/setup/providers", { xaman_api_key: "only-key" });
    assert.equal(res.headers.location, "/setup?error=XAMAN_INCOMPLETE");
    res = await postForm(agent, "/setup/providers", { xaman_api_key: "not-a-key", xaman_api_secret: "nope" });
    assert.equal(res.headers.location, "/setup?error=XAMAN_REJECTED");

    res = await postForm(agent, "/setup/providers", { wc_project_id: "0123456789abcdef0123456789abcdef" });
    assert.equal(res.headers.location, "/setup?notice=providers_saved");
    cfg = (await agent.get("/api/v1/connect/config")).body;
    assert.equal(cfg.walletconnect?.enabled, true);
    page = await agent.get("/setup?notice=providers_saved");
    assert.match(page.text, /Saved\. Connect wallet now offers/);
    assert.doesNotMatch(page.text, /WalletConnect project ID/, "configured providers are not asked again");
    const stored = await h.query("SELECT value_json, is_secret, updated_by FROM app_setting WHERE setting_key = 'wc.project_id'");
    assert.equal(stored[0].is_secret, 1);
    assert.equal(stored[0].updated_by, "setup");
    assert.ok(!String(stored[0].value_json).includes("0123456789abcdef"), "stored encrypted");
  });

  test("without an admin, pages lead to /setup; API, health, help and wallet creation stay open", async () => {
    const agent = await h.newAgent();
    for (const p of ["/", "/admin", "/admin/settings", "/account"]) {
      const res = await agent.get(p);
      assert.equal(res.status, 303, p);
      assert.equal(res.headers.location, "/setup", p);
    }
    assert.equal((await agent.get("/setup")).status, 200);
    assert.equal((await agent.get("/wallet/create")).status, 200);
    assert.equal((await agent.get("/help")).status, 200);
    assert.equal((await agent.get("/help/getting-started")).status, 200);
    assert.equal((await agent.get("/helpdesk")).status, 303, "only /help itself is open");
    assert.equal((await agent.get("/api/v1/session")).status, 200);
    assert.equal((await agent.get("/healthz")).status, 200);
    assert.equal((await agent.get("/api/v1/registry/modules")).status, 404, "only a hub serves the registry");
    const page = await agent.get("/setup");
    assert.match(page.text, /No setup code exists yet/);
  });

  test("the setup page names the command that works where the app runs", async () => {
    const agent = await h.newAgent();
    const prev = process.env.XT_CLI;
    try {
      delete process.env.XT_CLI; // source checkout (npm run dev): no installer CLI
      let page = await agent.get("/setup");
      assert.match(page.text, /<code>npm run setup-code<\/code> in the app folder/);
      assert.doesNotMatch(page.text, /sudo xrpl-tools/);
      process.env.XT_CLI = "xrpl-tools-staging"; // set by the installer's systemd unit
      page = await agent.get("/setup");
      assert.match(page.text, /<code>sudo xrpl-tools-staging setup-code<\/code>/);
      process.env.XT_CLI = "x; rm -rf /";
      assert.match((await agent.get("/setup")).text, /npm run setup-code/, "odd values are ignored");
    } finally {
      if (prev === undefined) delete process.env.XT_CLI; else process.env.XT_CLI = prev;
    }
  });

  test("full claim: code -> connect -> claim; then setup is closed for good", async () => {
    const { code } = await setup.issueSetupCode();
    assert.match(code, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    const agent = await h.newAgent();

    // Claim without having entered the code is refused.
    await h.loginAs(agent, walletA);
    let res = await postForm(agent, "/setup/claim");
    assert.equal(res.headers.location, "/setup?error=SETUP_CODE_INVALID");

    // Code is accepted without dashes and in lower case.
    res = await postForm(agent, "/setup/code", { code: code.replace(/-/g, "").toLowerCase() });
    assert.equal(res.headers.location, "/setup");
    assert.ok((res.headers["set-cookie"] || []).some((c) => c.startsWith("xt_setup=") && /SameSite=Strict/.test(c)));
    assert.match((await agent.get("/setup")).text, /Become admin/);

    res = await postForm(agent, "/setup/claim");
    assert.equal(res.headers.location, "/admin?welcome=1");
    const admin = await agent.get("/admin?welcome=1");
    assert.equal(admin.status, 200);
    assert.match(admin.text, /Setup finished/);

    // Closed: /setup redirects away, the code is burned, no new code can be issued, others are plain users.
    assert.equal((await agent.get("/setup")).headers.location, "/admin");
    assert.deepEqual(await setup.verifySetupCode(code), { ok: false, code: "SETUP_CLOSED" });
    await assert.rejects(setup.issueSetupCode(), (err) => err.code === "SETUP_CLOSED");
    const other = await h.newAgent();
    await h.loginAs(other, walletB);
    assert.equal((await other.get("/")).status, 200);
    assert.equal((await other.get("/admin")).status, 403);
    const audit = await h.query("SELECT action, setting_key FROM admin_audit_log WHERE action = 'SETUP_CLAIM_ADMIN'");
    assert.equal(audit[0]?.setting_key, walletA);
  });

  test("claim needs a connected wallet", async () => {
    const { code } = await setup.issueSetupCode();
    const agent = await h.newAgent();
    await postForm(agent, "/setup/code", { code });
    assert.match((await agent.get("/setup")).text, /Connect wallet/);
    const res = await postForm(agent, "/setup/claim");
    assert.equal(res.headers.location, "/setup?error=SESSION_REQUIRED");
    assert.equal(await setup.adminExists(), false);
  });

  test("the code cookie of one browser does not help another browser", async () => {
    const { code } = await setup.issueSetupCode();
    const a = await h.newAgent();
    await postForm(a, "/setup/code", { code });
    const b = await h.newAgent();
    await h.loginAs(b, walletB);
    const res = await postForm(b, "/setup/claim");
    assert.equal(res.headers.location, "/setup?error=SETUP_CODE_INVALID");
  });

  test("wrong, expired and locked codes; failed tries are counted in MySQL", async () => {
    const { code } = await setup.issueSetupCode();
    assert.equal((await setup.verifySetupCode("AAAA-BBBB-CCCC-DDDD")).code, "SETUP_CODE_INVALID");
    assert.equal((await setup.verifySetupCode("short")).code, "SETUP_CODE_INVALID");
    const [row] = await h.query("SELECT attempts FROM setup_state WHERE id = 1");
    assert.equal(row.attempts, 2);

    await h.query("UPDATE setup_state SET attempts = ? WHERE id = 1", [setup.SETUP_MAX_ATTEMPTS]);
    assert.equal((await setup.verifySetupCode(code)).code, "SETUP_CODE_LOCKED");

    const fresh = await setup.issueSetupCode(); // new code resets the counter
    assert.equal((await setup.verifySetupCode(code)).code, "SETUP_CODE_INVALID", "old code no longer works");
    assert.deepEqual(await setup.verifySetupCode(fresh.code), { ok: true });

    await h.query("UPDATE setup_state SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = 1");
    assert.equal((await setup.verifySetupCode(fresh.code)).code, "SETUP_CODE_EXPIRED");
    assert.equal((await setup.claimFirstAdmin(walletA)).code, "SETUP_CODE_EXPIRED");
  });

  test("per-IP rate limit on code entry", async () => {
    await setup.issueSetupCode();
    const agent = await h.newAgent();
    let last;
    for (let i = 0; i < 11; i += 1) last = await postForm(agent, "/setup/code", { code: "WRONG-CODE" });
    assert.equal(last.headers.location, "/setup?error=RATE_LIMITED");
  });

  test("race: two wallets claim at the same time, exactly one wins", async () => {
    await setup.issueSetupCode();
    const results = await Promise.all([setup.claimFirstAdmin(walletA), setup.claimFirstAdmin(walletB)]);
    assert.equal(results.filter((r) => r.ok).length, 1, JSON.stringify(results));
    const admins = await h.query("SELECT wallet_address FROM user_account WHERE role = 'admin'");
    assert.equal(admins.length, 1);
  });

  test("POST to other routes during setup is refused", async () => {
    const agent = await h.newAgent();
    const res = await agent.post("/admin/settings/xrpl").set("X-CSRF-Token", agent.csrf).set("Accept", "application/json").send({});
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "SETUP_REQUIRED");
  });
});

describe("admins page", () => {
  before(async () => {
    await h.resetDatabase();
    await setup.issueSetupCode();
    assert.equal((await setup.claimFirstAdmin(walletA)).ok, true);
  });

  test("add, refuse invalid, refuse removing the last admin, remove", async () => {
    const agent = await h.newAgent();
    await h.loginAs(agent, walletA);
    assert.match((await agent.get("/admin/admins")).text, new RegExp(walletA));

    assert.equal((await postForm(agent, "/admin/admins/add", { wallet: "rNotAnAddress" })).headers.location, "/admin/admins?msg=INVALID_ADDRESS");
    assert.equal((await postForm(agent, "/admin/admins/remove", { wallet: walletA })).headers.location, "/admin/admins?msg=LAST_ADMIN");
    assert.equal((await postForm(agent, "/admin/admins/add", { wallet: walletB })).headers.location, "/admin/admins?msg=added");

    const b = await h.newAgent();
    await h.loginAs(b, walletB);
    assert.equal((await b.get("/admin")).status, 200, "new admin has access at once");

    assert.equal((await postForm(b, "/admin/admins/remove", { wallet: walletA })).headers.location, "/admin/admins?msg=removed");
    assert.equal((await agent.get("/admin")).status, 403, "removed admin loses access at once");
    assert.equal((await postForm(b, "/admin/admins/remove", { wallet: walletB })).headers.location, "/admin/admins?msg=LAST_ADMIN");

    const actions = (await h.query("SELECT action FROM admin_audit_log ORDER BY id")).map((r) => r.action);
    assert.ok(actions.includes("ADMIN_ADD") && actions.includes("ADMIN_REMOVE"));
  });

  test("users can't use the admins page", async () => {
    const agent = await h.newAgent();
    await h.loginAs(agent, xrpl.Wallet.generate().classicAddress);
    assert.equal((await agent.get("/admin/admins")).status, 403);
    assert.equal((await postForm(agent, "/admin/admins/add", { wallet: walletB })).status, 403);
  });
});
