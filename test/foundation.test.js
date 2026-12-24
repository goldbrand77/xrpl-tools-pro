import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { loadEnv } from "../src/config/env.js";
import { parseValue, BY_KEY } from "../src/config/settings.js";
import { getSetting, saveGroup, describeGroup, resetSettingsCache } from "../src/services/settings.js";
import { encryptSecret, decryptSecret } from "../src/lib/crypto.js";
import { resolveRole, buildRoleAccess } from "../src/services/roles.js";

before(resetDatabase);
after(teardown);

describe("bootstrap env", () => {
  test("reports every problem in a readable list", () => {
    const saved = { ...process.env };
    try {
      Object.assign(process.env, { NODE_ENV: "production", PUBLIC_URL: "http://x.test", SESSION_SECRET: "short", SETTINGS_ENC_KEY: "nope", ADMIN_WALLETS: "rBad", MYSQL_USER: "" });
      const { problems } = loadEnv();
      assert.ok(problems.some((p) => p.includes("https in production")));
      assert.ok(problems.some((p) => p.includes("SESSION_SECRET")));
      assert.ok(problems.some((p) => p.includes("SETTINGS_ENC_KEY")));
      assert.ok(problems.some((p) => p.includes("invalid XRPL address")));
      assert.ok(problems.some((p) => p.includes("MYSQL_USER")));
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });
});

describe("settings", () => {
  test("parses and validates by type", () => {
    assert.equal(parseValue(BY_KEY.get("xrpl.node_primary"), "wss://xrpl.example.com"), "wss://xrpl.example.com");
    assert.throws(() => parseValue(BY_KEY.get("xrpl.node_primary"), "https://x"), /ws/);
    assert.throws(() => parseValue(BY_KEY.get("xrpl.node_primary"), ""), /required/);
    assert.equal(parseValue(BY_KEY.get("session.ttl_days"), "14"), 14);
    assert.throws(() => parseValue(BY_KEY.get("session.ttl_days"), "0"), /at least/);
    assert.equal(parseValue(BY_KEY.get("xaman.enabled"), ""), false);
    assert.throws(() => parseValue(BY_KEY.get("xrpl.network"), "foo"), /one of/);
  });

  test("defaults: public Ripple nodes for installs (our node is set per instance)", async () => {
    assert.equal(await getSetting("xrpl.node_primary"), "wss://s2.ripple.com");
  });

  test("precedence admin > env > default, and reset returns to env", async () => {
    process.env.APP_NAME = "From Env";
    resetSettingsCache();
    assert.equal(await getSetting("app.name"), "From Env");
    const res = await saveGroup("general", { "app.name": "From Admin", "app.description": "d" }, { actor: adminWallet.classicAddress });
    assert.equal(res.ok, true);
    assert.equal(await getSetting("app.name"), "From Admin");
    await saveGroup("general", { "reset__app.name": "1", "app.description": "d" }, { actor: adminWallet.classicAddress });
    assert.equal(await getSetting("app.name"), "From Env");
    delete process.env.APP_NAME;
    resetSettingsCache();
  });

  test("invalid input saves nothing", async () => {
    const res = await saveGroup("xrpl", { "xrpl.node_primary": "nope", "xrpl.network": "testnet" }, { actor: "x" });
    assert.equal(res.ok, false);
    assert.ok(res.errors["xrpl.node_primary"]);
    assert.equal(await getSetting("xrpl.network"), "mainnet");
  });

  test("secrets are encrypted at rest and never described", async () => {
    await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": "key-123", "xaman.api_secret": "super-secret-value-9876" }, { actor: "x" });
    const rows = await query("SELECT value_json, is_secret FROM app_setting WHERE setting_key = 'xaman.api_secret'");
    assert.equal(rows[0].is_secret, 1);
    assert.ok(!rows[0].value_json.includes("super-secret"));
    assert.equal(await getSetting("xaman.api_secret"), "super-secret-value-9876");
    const described = await describeGroup("xaman");
    const secret = described.find((f) => f.key === "xaman.api_secret");
    assert.deepEqual(secret.secret, { set: true, last4: "9876" });
    assert.equal(secret.value, undefined);
    // empty keeps, clear removes
    await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": "key-123", "xaman.api_secret": "" }, { actor: "x" });
    assert.equal(await getSetting("xaman.api_secret"), "super-secret-value-9876");
    await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": "key-123", "clear__xaman.api_secret": "1" }, { actor: "x" });
    assert.equal(await getSetting("xaman.api_secret"), "");
    const audit = await query("SELECT * FROM admin_audit_log WHERE setting_key = 'xaman.api_secret'");
    assert.ok(audit.length >= 2);
    assert.ok(audit.every((a) => !JSON.stringify(a).includes("super-secret")));
  });

  test("AES-GCM secret round trip and tamper detection", () => {
    const enc = encryptSecret("hello");
    assert.equal(decryptSecret(enc), "hello");
    const parts = enc.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    assert.throws(() => decryptSecret(parts.join(".")));
  });
});

describe("roles", () => {
  test("ADMIN_WALLETS wins, everyone else is user", () => {
    assert.equal(resolveRole(adminWallet.classicAddress, "user"), "admin");
    assert.equal(resolveRole(xrpl.Wallet.generate().classicAddress, null), "user");
    assert.equal(resolveRole("rX", "admin", false), "guest");
    assert.equal(buildRoleAccess("admin", true).isAdmin, true);
    assert.equal(buildRoleAccess("user", true).isAdmin, false);
  });
});

describe("http security", () => {
  test("health and readiness", async () => {
    const agent = await newAgent();
    const h = await agent.get("/healthz");
    assert.equal(h.status, 200);
    const r = await agent.get("/readyz");
    assert.ok([200, 503].includes(r.status));
    assert.equal(r.body.checks.mysql.ok, true);
    assert.equal(r.body.checks.redis.ok, true);
    // the node's address is never in the public answer
    assert.equal(r.body.checks.xrpl.url, undefined);
    assert.doesNotMatch(JSON.stringify(r.body.checks.xrpl), /wss?:\/\//);
  });

  test("CSRF: state-changing request without token is refused", async () => {
    const agent = await newAgent();
    const res = await agent.post("/api/v1/session/logout").set("Accept", "application/json").send({});
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "CSRF_INVALID");
    const ok = await agent.postJson("/api/v1/session/logout");
    assert.equal(ok.status, 200);
  });

  test("CSRF: foreign Origin is refused even with token", async () => {
    const agent = await newAgent();
    const res = await agent.post("/api/v1/session/logout").set("X-CSRF-Token", agent.csrf).set("Origin", "https://evil.example").send({});
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "ORIGIN_MISMATCH");
  });

  test("seed payloads are rejected on every API route", async () => {
    const agent = await newAgent();
    const w = xrpl.Wallet.generate();
    for (const body of [{ seed: w.seed }, { anything: w.seed }, { family_seed: "x" }]) {
      const res = await agent.postJson("/api/v1/onboarding/complete", body);
      assert.equal(res.status, 400);
      assert.equal(res.body.code, "SEED_PAYLOAD_REJECTED");
    }
  });

  test("security headers", async () => {
    const agent = await newAgent();
    const res = await agent.get("/");
    assert.match(res.headers["content-security-policy"], /script-src 'self'/);
    assert.equal(res.headers["x-powered-by"], undefined);
  });
});

describe("admin panel access", () => {
  test("guest is sent to connect, user gets 403, admin gets the panel", async () => {
    const guest = await newAgent();
    const g = await guest.get("/admin/settings");
    assert.equal(g.status, 303);
    assert.match(g.headers.location, /connect=1/);

    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    assert.equal((await user.get("/admin")).status, 403);
    const post = await user.post("/admin/settings/general").type("form").send({ _csrf: user.csrf, "app.name": "pwned" });
    assert.equal(post.status, 403);

    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const page = await admin.get("/admin/settings");
    assert.equal(page.status, 200);
    assert.match(page.text, /XRPL node/);
    assert.ok(!(await admin.get("/admin/settings/xaman").expect(200)).text.includes("super-secret"));
    await admin.get("/admin/settings/nothing").expect(404);
  });

  test("admin saves settings through the form and sees validation errors", async () => {
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const bad = await admin.post("/admin/settings/connect").type("form").send({ _csrf: admin.csrf, "connect.enabled": "1", "session.ttl_days": "999" });
    assert.equal(bad.status, 422);
    assert.match(bad.text, /at most 90/);
    const good = await admin.post("/admin/settings/general").type("form").send({ _csrf: admin.csrf, "app.name": "My Tools", "app.description": "x", "app.icon_url": "" });
    assert.equal(good.status, 303);
    assert.equal(await getSetting("app.name"), "My Tools");
    const audit = await query("SELECT account, action, setting_key FROM admin_audit_log WHERE setting_key = 'app.name' ORDER BY id DESC LIMIT 1");
    assert.equal(audit[0].account, adminWallet.classicAddress);
  });

  test("module hub: a warning, and 'Set back to default' restores the official hub and the daily check-in", async () => {
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const page = await admin.get("/admin/settings/modules").expect(200);
    assert.match(page.text, /loses its connection to the official module hub/);
    assert.match(page.text, /name="_defaults" value="advanced"/);
    const keepEnv = process.env.REGISTRY_URL;
    process.env.REGISTRY_URL = "http://example.invalid/api/v1/registry/modules"; // as if the server set another hub
    await saveGroup("modules", { "registry.url": "https://other.example/api/v1/registry/modules", "registry.public_key": "", "hub.checkin": "" }, { actor: "t" });
    const r = await admin.post("/admin/settings/modules").type("form").send({ _csrf: admin.csrf, _defaults: "advanced", "registry.url": "https://ignored.example" });
    assert.equal(r.status, 303);
    assert.equal(await getSetting("registry.url"), BY_KEY.get("registry.url").default, "the official hub again, even over the server's value");
    assert.equal(await getSetting("hub.checkin"), true, "the daily check-in is on again, as built in");
    if (keepEnv === undefined) delete process.env.REGISTRY_URL; else process.env.REGISTRY_URL = keepEnv;
    await saveGroup("modules", { "reset__registry.url": "1", "reset__registry.public_key": "1", "hub.checkin": "1" }, { actor: "t" });
  });

  test("maintenance mode blocks non-admin logins only", async () => {
    await saveGroup("general", { "app.name": "My Tools", "app.description": "x", "app.maintenance_mode": "1" }, { actor: "t" });
    const { establishSession } = await import("../src/routes/connect.js");
    const fakeReq = { headers: {} };
    const fakeRes = { getHeader: () => undefined, setHeader: () => {} };
    const blocked = await establishSession(fakeReq, fakeRes, xrpl.Wallet.generate().classicAddress, "XAMAN", {});
    assert.equal(blocked.code, "MAINTENANCE");
    const allowed = await establishSession(fakeReq, fakeRes, adminWallet.classicAddress, "XAMAN", {});
    assert.equal(allowed, null);
    await saveGroup("general", { "app.name": "My Tools", "app.description": "x" }, { actor: "t" });
  });
});

describe("production install", () => {
  test("every package served from node_modules is a production dependency", async () => {
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../src/app.js", import.meta.url), "utf8");
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const served = [...src.matchAll(/node_modules\/((?:@[^/"]+\/)?[^/"]+)/g)].map((m) => m[1]);
    assert.ok(served.length >= 2);
    for (const name of served) assert.ok(name in pkg.dependencies, `${name} must be in dependencies (installer uses --omit=dev)`);
  });

  test("vendor bundles are served as javascript", async () => {
    const agent = await newAgent();
    for (const p of ["/vendor/xrpl-latest-min.js", "/vendor/simplewebauthn-browser.umd.min.js"]) {
      const res = await agent.get(p);
      assert.equal(res.status, 200, p);
      assert.match(res.headers["content-type"], /javascript/, p);
    }
  });
});

describe("footer credit", () => {
  test("every page carries the xrpl.army credit (core layout)", async () => {
    const guest = await newAgent();
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const pages = [
      [guest, "/"], [guest, "/wallet/create"], [guest, "/does-not-exist"],
      [admin, "/account"], [admin, "/admin"], [admin, "/admin/settings"], [admin, "/admin/admins"], [admin, "/admin/modules"], [admin, "/admin/audit"]
    ];
    for (const [agent, p] of pages) {
      const res = await agent.get(p);
      assert.match(res.text, /Created with <span class="heart"[^>]*>❤️<\/span> for the XRP Community · powered by <a href="https:\/\/xrpl\.army" target="_blank" rel="noopener noreferrer">xrpl\.army<\/a>/, p);
      assert.match(res.text, /· v\d+\.\d+\.\d+/, `${p}: version`);
    }
  });
});

describe("migrations", () => {
  test("an earlier, comment-only version of a migration is accepted and its checksum updated; other changes are refused", async () => {
    const { migrate, EQUIVALENT_CHECKSUMS } = await import("../src/db/migrate.js");
    const legacy = EQUIVALENT_CHECKSUMS["001_core"][0];
    await query("UPDATE schema_migrations SET checksum = ? WHERE id = '001_core'", [legacy]);
    assert.deepEqual(await migrate({ log: () => {} }), []);
    const [row] = await query("SELECT checksum FROM schema_migrations WHERE id = '001_core'");
    assert.notEqual(row.checksum, legacy, "checksum moved to the current file");
    await query("UPDATE schema_migrations SET checksum = ? WHERE id = '001_core'", ["0".repeat(64)]);
    await assert.rejects(migrate({ log: () => {} }), /001_core was changed after it was applied/);
    await query("UPDATE schema_migrations SET checksum = ? WHERE id = '001_core'", [row.checksum]);
  });
});
