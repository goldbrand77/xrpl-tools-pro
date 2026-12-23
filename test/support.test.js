// Support form, admin inbox (bell icon), Terms of Service and Privacy Policy.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { validateSupport } from "../src/services/support.js";
import { renderLegal } from "../src/routes/public_pages.js";

before(resetDatabase);
after(teardown);

const form = (agent, fields) => agent.post("/support").type("form").send({ _csrf: agent.csrf, ...fields });
const good = { topic: "payment", name: "Ada", email: "ada@example.com", subject: "Payment missing", message: "My payment did not arrive yet." };

describe("support validation", () => {
  test("required fields, limits and email rules", () => {
    assert.deepEqual(Object.keys(validateSupport({}).errors).sort(), ["email", "message", "subject", "topic"]);
    assert.deepEqual(validateSupport(good).errors, {});
    assert.ok(validateSupport({ ...good, email: "ada@example.com?cc=x@y.z" }).errors.email, "no mailto parameters");
    assert.ok(validateSupport({ ...good, message: "x".repeat(5001) }).errors.message);
    // Logged-in users may leave the email empty.
    assert.deepEqual(validateSupport({ ...good, email: "" }, { walletAddress: "rX" }).errors, {});
    // Control characters are removed, line breaks are kept.
    assert.equal(validateSupport({ ...good, message: "a\u0000b\r\nsecond line" }).values.message, "ab\nsecond line");
  });
});

describe("support form", () => {
  test("a visitor sends a message and gets a ticket", async () => {
    const agent = await newAgent();
    const page = await agent.get("/support").expect(200);
    assert.match(page.text, /Never send your seed/);
    const res = await form(agent, { ...good, subject: "<script>alert(1)</script>" }).expect(303);
    const ticket = new URL(res.headers.location, "http://x").searchParams.get("sent");
    assert.match(ticket, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    const done = await agent.get(res.headers.location).expect(200);
    assert.match(done.text, new RegExp(ticket));
    const [row] = await query("SELECT * FROM support_message WHERE ticket = ?", [ticket]);
    assert.equal(row.status, "NEW");
    assert.equal(row.wallet_address, null);
    assert.match(row.ip_hash, /^[0-9a-f]{16}$/);
  });

  test("invalid input is shown again with errors; honeypot and CSRF", async () => {
    const agent = await newAgent();
    const bad = await form(agent, { ...good, topic: "nope" }).expect(400);
    assert.match(bad.text, /Choose a topic/);
    assert.match(bad.text, /value="Payment missing"/);
    const before = (await query("SELECT COUNT(*) AS n FROM support_message"))[0].n;
    await form(agent, { ...good, website: "http://spam" }).expect(303).expect("Location", "/support?sent=ok");
    await agent.post("/support").type("form").send(good).expect(403);
    assert.equal((await query("SELECT COUNT(*) AS n FROM support_message"))[0].n, before);
  });

  test("logged-in users send their wallet address", async () => {
    const agent = await newAgent();
    const wallet = xrpl.Wallet.generate().classicAddress;
    await loginAs(agent, wallet);
    const res = await form(agent, { ...good, email: "" }).expect(303);
    const ticket = new URL(res.headers.location, "http://x").searchParams.get("sent");
    const [row] = await query("SELECT wallet_address FROM support_message WHERE ticket = ?", [ticket]);
    assert.equal(row.wallet_address, wallet);
  });

  test("rate limit per visitor", async () => {
    await query("INSERT INTO app_setting (setting_key, value_json) VALUES ('support.max_per_hour', '2') ON DUPLICATE KEY UPDATE value_json = '2'");
    const { resetSettingsCache } = await import("../src/services/settings.js");
    resetSettingsCache();
    const agent = await newAgent();
    // Earlier tests in this file already used up this visitor's allowance.
    const res = await form(agent, good);
    assert.equal(res.status, 429);
    assert.match(res.text, /several messages in a short time/);
  });
});

describe("admin inbox", () => {
  test("bell count, list, read, close, delete; only for admins", async () => {
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/admin/messages").expect(403);
    const home = await user.get("/").expect(200);
    assert.doesNotMatch(home.text, /class="icon-link bell/);

    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const newCount = (await query("SELECT COUNT(*) AS n FROM support_message WHERE status = 'NEW'"))[0].n;
    assert.ok(newCount >= 2);
    const page = await admin.get("/").expect(200);
    assert.match(page.text, new RegExp(`class="bell-count">${newCount}<`));

    const list = await admin.get("/admin/messages").expect(200);
    assert.match(list.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(list.text, /<script>alert/);

    const [m] = await query("SELECT id, ticket FROM support_message ORDER BY id LIMIT 1");
    const view = await admin.get(`/admin/messages/${m.id}`).expect(200);
    assert.match(view.text, /Reply by email/);
    assert.equal((await query("SELECT status FROM support_message WHERE id = ?", [m.id]))[0].status, "READ");

    // Mark as unread stays unread: it goes back to the list, not to the message (which would mark it read).
    await admin.post(`/admin/messages/${m.id}/status`).type("form").send({ _csrf: admin.csrf, status: "NEW" }).expect(303).expect("Location", "/admin/messages?msg=unread");
    await admin.get("/admin/messages?msg=unread").expect(200);
    assert.equal((await query("SELECT status FROM support_message WHERE id = ?", [m.id]))[0].status, "NEW");
    await admin.post(`/admin/messages/${m.id}/status`).type("form").send({ _csrf: admin.csrf, status: "CLOSED" }).expect(303);
    assert.equal((await query("SELECT status FROM support_message WHERE id = ?", [m.id]))[0].status, "CLOSED");
    await admin.post(`/admin/messages/${m.id}/delete`).type("form").send({ _csrf: admin.csrf }).expect(303);
    assert.equal((await query("SELECT COUNT(*) AS n FROM support_message WHERE id = ?", [m.id]))[0].n, 0);
    const audit = await query("SELECT action FROM admin_audit_log WHERE setting_key = ?", [m.ticket]);
    assert.deepEqual(audit.map((a) => a.action).sort(), ["SUPPORT_CLOSED", "SUPPORT_DELETE", "SUPPORT_NEW"]);
  });
});

describe("legal pages", () => {
  test("terms and privacy render with operator details, escaped", async () => {
    const agent = await newAgent();
    for (const p of ["/terms", "/privacy"]) {
      const res = await agent.get(p).expect(200);
      assert.doesNotMatch(res.text, /\{\{\w+\}\}/, `${p} has no unfilled placeholders`);
      assert.match(res.text, /href="\/support">our support form/);
    }
    const doc = renderLegal("privacy", { "app.name": "X", "legal.operator": "<b>Op</b> GmbH", "legal.contact_email": "privacy@example.com", "legal.address": "Main St 1" }, "https://tools.example.com");
    assert.match(doc.html, /&lt;b&gt;Op&lt;\/b&gt; GmbH/);
    assert.match(doc.html, /href="mailto:privacy@example.com"/);
    assert.match(doc.html, /Main St 1/);
    const noAddress = renderLegal("terms", { "app.name": "X" }, "https://tools.example.com");
    assert.doesNotMatch(noAddress.html, /<p><\/p>/);
    assert.match(noAddress.html, /tools\.example\.com/);
  });

  test("footer links on every page", async () => {
    const agent = await newAgent();
    const res = await agent.get("/").expect(200);
    for (const href of ["/help", "/support", "/terms", "/privacy"]) assert.match(res.text, new RegExp(`href="${href}"`));
    assert.match(res.text, /href="https:\/\/github.com\/goldbrand77\/xrpl-tools-pro" target="_blank" rel="noopener noreferrer"/);
    // Mobile menu: toggle button, panel with the links, Connect when logged out.
    assert.match(res.text, /class="icon-link menu-toggle mob"[^>]*aria-controls="mobile-menu"/);
    assert.match(res.text, /id="mobile-menu" class="mobile-menu" hidden/);
    assert.match(res.text, /data-action="open-connect">Connect a wallet</);
    assert.match(res.text, /<script src="\/js\/menu.js\?v=[0-9a-f]{10}"><\/script>/);
  });
});

describe("asset caching", () => {
  test("css and js links carry a version stamp; stamped files are cached for a year, others revalidated", async () => {
    const { assetVersion } = await import("../src/app.js");
    const v = assetVersion();
    assert.match(v, /^[0-9a-f]{10}$/);
    // every folder level counts: a change in a sub-folder (js/universe) or a vendored library changes the stamp
    const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "xt-av-"));
    fs.mkdirSync(path.join(root, "public/js/universe"), { recursive: true });
    fs.writeFileSync(path.join(root, "public/js/universe/app.js"), "a");
    const before = assetVersion(root);
    fs.writeFileSync(path.join(root, "public/js/universe/app.js"), "b");
    assert.notEqual(assetVersion(root), before);
    fs.rmSync(root, { recursive: true, force: true });
    const agent = await newAgent();
    const res = await agent.get("/").expect(200);
    assert.match(res.text, new RegExp(`href="/css/app.css\\?v=${v}"`));
    assert.match(res.text, new RegExp(`src="/js/menu.js\\?v=${v}"`));
    const css = await agent.get(`/css/app.css?v=${v}`).expect(200);
    assert.equal(css.headers["cache-control"], "public, max-age=31536000, immutable");
    for (const p of ["/css/app.css", "/css/app.css?v=0000000000", "/js/universe/trade.js"]) {
      const r = await agent.get(p).expect(200);
      assert.equal(r.headers["cache-control"], "no-cache", p);
      assert.ok(r.headers.etag, p);
    }
    const big = await agent.get(`/css/app.css?v=${v}`).set("Accept-Encoding", "gzip").expect(200);
    assert.equal(big.headers["content-encoding"], "gzip", "styles are compressed");
  });
});
