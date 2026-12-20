// Modules from the hub: signed packages, install / update / step back / remove, the interface inside the app, and what
// happens when a module is broken.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";
import { files, manifest, pack } from "./helpers/module-fixture.js";
import { generateRegistryKeyPair, signDocument } from "../src/registry/sign.js";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "xt-inst-"));
const dir = path.join(base, "modules");
const updates = path.join(base, "updates");
Object.assign(process.env, { MODULES_DIR: dir, UPDATES_DIR: updates, UPDATER_STATUS_DIR: path.join(updates, "status") });
fs.mkdirSync(path.join(updates, "request"), { recursive: true });
fs.mkdirSync(path.join(updates, "status"), { recursive: true });

const key = generateRegistryKeyPair();
const other = generateRegistryKeyPair();
const { openPackage, buildPackage, validPath, normaliseManifest, MODULE_ID_RE } = await import("../src/modules/package.js");
const { TRUSTED_PACKAGE_KEYS, packageKeys } = await import("../src/registry/package_keys.js");
const { runModuleRequest } = await import("../src/modules/updater.js");
const { readState } = await import("../src/modules/store.js");
const { blameModule, installedModule, loadInstalledModules, loadedFile, markCleanStop, reportLoaded } = await import("../src/modules/installed.js");
const { moduleView, requestModule, moduleProgress } = await import("../src/modules/requests.js");
const { migrate, wipeModuleData } = await import("../src/db/migrate.js");
const { resetModuleCache } = await import("../src/modules/builtin.js");
const { getJson } = await import("../src/db/redis.js");

before(resetDatabase);
after(async () => {
  for (const k of ["MODULES_DIR", "UPDATES_DIR", "UPDATER_STATUS_DIR"]) delete process.env[k];
  fs.rmSync(base, { recursive: true, force: true });
  await teardown();
});

const paths = { modulesDir: dir, requestFile: path.join(updates, "request", "modules.json"), statusFile: path.join(updates, "status", "modules.json"), loadedFile: loadedFile() };
const shelf = new Map(); // what the "hub" has: version -> package
const hooks = {
  fetch: async (id, version) => shelf.get(version) ?? Promise.reject(new Error("the module hub answered with 404")),
  migrate: (id) => migrate({ module: id, log: () => {} }),
  wipe: wipeModuleData,
  restart: async () => { await loadInstalledModules({ stableMs: 1 }); reportLoaded(); }
};
const run = (request, over = {}) => {
  fs.writeFileSync(paths.requestFile, typeof request === "string" ? request : JSON.stringify(request));
  return runModuleRequest({ paths, keys: [key.publicKey], hooks: { ...hooks, ...over }, waitMs: 1500, pollMs: 20 });
};
const tables = async () => (await query("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name LIKE 'mod\\_%'")).map((r) => r.t);

describe("package", () => {
  test("round trip; a changed byte, a wrong key and an unsigned file are refused", () => {
    const raw = pack(key.privateKey);
    const p = openPackage(raw, [other.publicKey, key.publicKey]);
    assert.equal(p.manifest.id, "test-notes");
    assert.equal(p.keyId, key.keyId);
    assert.equal(p.files.get("public/notes.css").toString(), ".note { color: inherit; }");
    assert.throws(() => openPackage(raw.replace("A module for tests", "B module for tests"), [key.publicKey]), /signature/);
    assert.throws(() => openPackage(raw, [other.publicKey]), /signature/);
    assert.throws(() => openPackage(raw, []), /trusts no package key/);
    assert.throws(() => openPackage('{"document":"{}"}', [key.publicKey]), /not signed/);
  });

  test("without own settings only the two built-in keys count, and a key in the settings replaces them", () => {
    assert.equal(new Set(TRUSTED_PACKAGE_KEYS).size, 2);
    for (const k of TRUSTED_PACKAGE_KEYS) assert.match(k, /^[A-Za-z0-9+/]{43}=$/);
    assert.deepEqual(packageKeys(""), [...TRUSTED_PACKAGE_KEYS]);
    assert.deepEqual(packageKeys(key.publicKey), [key.publicKey]);
    assert.throws(() => openPackage(pack(key.privateKey, manifest()), packageKeys("")), /signature/);
  });

  test("file names can't leave the module's folder", () => {
    for (const ok of ["index.js", "views/a.ejs", "public/img/logo.svg", "LICENSE", "migrations/001_a.sql"]) assert.ok(validPath(ok), ok);
    for (const bad of ["../a.js", "/etc/x.js", "a/../b.js", "a//b.js", ".env.js", "a/.b.js", "a\\b.js", "x.sh", "js", "a/js", "a\u0000.js", "", null, "a/b/c/d/e/f/g.js"]) assert.ok(!validPath(bad), String(bad));
    // Also when the signature is right: the server checks the content again.
    const m = manifest();
    const document = JSON.stringify({ format: "xrpl-tools-package/1", manifest: m, files: { ...Object.fromEntries(Object.entries(files(m)).map(([k, v]) => [k, v.toString("base64")])), "../evil.js": "" } });
    assert.throws(() => openPackage(JSON.stringify({ document, signature: signDocument(document, key.privateKey) }), [key.publicKey]), /file name not allowed/);
  });

  test("a module id can't reach into another module's tables", () => {
    for (const id of ["shop", "account-controller", "a1-b2-c3", "x".repeat(40)]) assert.match(id, MODULE_ID_RE);
    for (const id of ["shop--x", "shop-", "-shop", "1shop", "Shop", "s", "x".repeat(41), "shop_x"]) assert.doesNotMatch(id, MODULE_ID_RE);
  });

  test("module.json, package.json and database files are checked", () => {
    const build = (m, extra) => () => buildPackage({ manifest: m, files: files(m, extra), privateKey: key.privateKey });
    assert.throws(build(manifest({ api: 2 })), /needs module interface 2/);
    assert.throws(build(manifest({ version: "1.0" })), /version/);
    assert.throws(build(manifest({ permissions: ["sign:payment"] })), /permissions/);
    assert.throws(build(manifest(), { "package.json": "{}" }), /"type": "module"/);
    assert.throws(build(manifest(), { "index.js": null }), /index\.js is missing/);
    for (const sql of ["DROP TABLE payment_log;", "CREATE TABLE IF NOT EXISTS other (id int);", "UPDATE admin_wallet SET x = 1;", "INSERT INTO mod_test_notes__note (body) VALUES ('a'); DELETE FROM connect_sessions;"]) {
      assert.throws(build(manifest(), { "migrations/002_x.sql": sql }), /are allowed/, sql);
    }
    const tab = manifest({ nav: { place: "account", label: "Notes" } });
    assert.throws(build(tab), /public\/tab\.js is missing/);
    assert.deepEqual(openPackage(build(tab, { "public/tab.js": "export function open() {}" })(), [key.publicKey]).manifest.nav, { place: "account", label: "Notes", login: true });
    assert.equal(normaliseManifest(manifest()).nav.place, "menu");
    assert.throws(() => normaliseManifest(manifest({ nav: { place: "footer", label: "Notes" } })), /nav\.place/);
    assert.throws(() => normaliseManifest({ ...manifest(), settings: [{ key: "a", label: "A", type: "int", min: 1, max: 5, default: 9 }] }), /default between/);
  });
});

describe("install, update, step back, remove", () => {
  test("no request: nothing happens; a bad request changes nothing", async () => {
    assert.equal(await runModuleRequest({ paths, keys: [key.publicKey], hooks }), null);
    for (const bad of ["no json", { action: "install", id: "../x", version: "1.0.0" }, { action: "run", id: "test-notes" }, { action: "install", id: "test-notes", version: "latest" }]) {
      const s = await run(bad);
      assert.equal(s.state, "failed");
      assert.match(s.message, /not valid/);
    }
    // A link in the place of the request is removed, never followed.
    const target = path.join(base, "secret.json");
    fs.writeFileSync(target, JSON.stringify({ action: "uninstall", id: "test-notes" }));
    fs.symlinkSync(target, paths.requestFile);
    assert.match((await runModuleRequest({ paths, keys: [key.publicKey], hooks })).message, /not valid/);
    assert.ok(fs.existsSync(target) && !fs.existsSync(paths.requestFile));
    assert.equal(readState(dir).size, 0);
  });

  test("a package with a wrong signature, id or version is not installed", async () => {
    shelf.set("1.0.0", Buffer.from(pack(other.privateKey)));
    assert.match((await run({ action: "install", id: "test-notes", version: "1.0.0" })).message, /signature/);
    shelf.set("1.0.0", Buffer.from(pack(key.privateKey, manifest({ version: "0.9.0" }))));
    assert.match((await run({ action: "install", id: "test-notes", version: "1.0.0" })).message, /another module or version/);
    shelf.clear();
    assert.match((await run({ action: "install", id: "test-notes", version: "1.0.0" })).message, /404/);
    assert.equal(readState(dir).size, 0);
    assert.ok(!fs.existsSync(path.join(dir, "test-notes")));
  });

  test("a restart that fails is a failed install, nothing stays behind", async () => {
    shelf.set("1.0.0", Buffer.from(pack(key.privateKey)));
    let n = 0;
    const s = await run({ action: "install", id: "test-notes", version: "1.0.0" }, { restart: async () => { n += 1; if (n === 1) throw new Error("start-limit-hit"); await hooks.restart(); } });
    assert.equal(s.state, "failed");
    assert.match(s.message, /could not be restarted \(start-limit-hit\).*removed again/);
    assert.equal(n, 2, "the app is started again without the module");
    assert.equal(readState(dir).size, 0);
  });

  test("install: files, tables, page, menu, settings", async () => {
    shelf.set("1.0.0", Buffer.from(pack(key.privateKey)));
    const s = await run({ action: "install", id: "test-notes", version: "1.0.0" });
    assert.equal(s.state, "success", s.message);
    assert.equal(installedModule("test-notes").state, "loaded");
    assert.deepEqual(await tables(), ["mod_test_notes__note"]);

    const guest = await newAgent();
    await guest.get("/m/test-notes/").set("Accept", "text/html").expect(303).expect("Location", /connect=1/);
    assert.doesNotMatch((await guest.get("/")).text, /href="\/m\/test-notes\/"/);
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/m/test-notes").expect(302).expect("Location", "/m/test-notes/");
    const page = await user.get("/m/test-notes/").expect(200);
    assert.match(page.text, /Hello v1\.0\.0/);
    assert.match(page.text, /href="\/m\/test-notes\/" class="active">Notes</);
    assert.match(page.text, /Created with/, "the app's footer");
    await user.get("/m/test-notes/assets/notes.css").expect(200).expect("Content-Type", /css/);
    await user.get("/m/test-notes/assets/../index.js").expect(404);
    await user.get("/m/test-notes/assets/%2e%2e/module.json").expect(404);
    await user.get("/m/not-there/").expect(404);
    assert.equal((await user.postJson("/m/test-notes/add", { body: "one" })).body.count, 1);
    assert.equal((await user.postJson("/m/test-notes/add", { seed: "sEdTM1uX8pu2do5XvTnutH6HsouMaM2" })).body.code, "SEED_PAYLOAD_REJECTED");
    await user.post("/m/test-notes/add").send({ body: "x" }).expect(403); // no security token

    const broken = await user.get("/m/test-notes/broken").set("Accept", "text/html").expect(500);
    assert.match(broken.text, /The rest of the site works/);
    await user.get("/").expect(200);
  });

  test("admin page: settings, switch off and on", async () => {
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const post = (action, fields = {}) => admin.post(`/admin/modules/test-notes/${action}`).type("form").send({ _csrf: admin.csrf, ...fields });
    assert.match((await admin.get("/admin/modules/test-notes").expect(200)).text, /Notes per page/);
    const bad = await post("settings", { limit: "99", greeting: "Hi" }).expect(400);
    assert.match(bad.text, /from 1 to 50/);
    await post("settings", { limit: "5", greeting: "Hi" }).expect(303);
    assert.match((await admin.get("/m/test-notes/")).text, /Hi v1\.0\.0/);
    await post("off").expect(303);
    await admin.get("/m/test-notes/").expect(404);
    assert.doesNotMatch((await admin.get("/")).text, /href="\/m\/test-notes\/"/);
    await post("on").expect(303);
    await admin.get("/m/test-notes/").expect(200);
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/admin/modules/test-notes").set("Accept", "text/html").expect(403);
    await user.post("/admin/modules/test-notes/off").type("form").send({ _csrf: user.csrf }).expect(403);
  });

  test("a module can be a tab in My Account instead of a menu entry", async () => {
    const m = manifest({ id: "test-tab", version: "5.0.0", settings: [], nav: { place: "account", label: "<b>Tab</b>" } });
    const index = 'export function register(ctx) { ctx.router.get("/", ctx.requireLogin, (req, res) => { if (req.query.fail) throw new Error("test problem"); ctx.render(res, "tab"); }); }';
    shelf.set("5.0.0", Buffer.from(pack(key.privateKey, m, { "migrations/001_note.sql": null, "index.js": index, "views/tab.ejs": "<p>only content</p>", "public/tab.js": "export function open() {}" })));
    const installed = await run({ action: "install", id: "test-tab", version: "5.0.0" });
    assert.equal(installed.state, "success", installed.message);
    const asTab = (r) => r.set("Accept", "application/json, text/html").set("X-Account-Tab", "1");
    const user = await newAgent();
    await user.get("/m/test-tab/").expect(302).expect("Location", "/account#m-test-tab");
    assert.equal((await asTab(user.get("/m/test-tab/"))).status, 401, "not without login");
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    const page = (await user.get("/account").expect(200)).text;
    assert.deepEqual([...page.matchAll(/id="tab-([\w-]+)"/g)].map((x) => x[1]), ["swap", "send", "receive", "history", "m-test-tab", "security"]);
    assert.ok(page.includes("&lt;b&gt;Tab&lt;/b&gt;</button>"), "the label is text, not HTML");
    assert.ok(page.includes('data-base="/m/test-tab" data-js="/m/test-tab/assets/tab.js?v=5.0.0" data-css=""'));
    assert.equal(page.split('class="tab-icon"').length, 2, "only the module's tab has the module icon");
    assert.match(page, /account_modules\.js/);
    assert.doesNotMatch(page, /href="\/m\/test-tab/, "no entry in the main menu");
    assert.match(page, /href="\/m\/test-notes\/"/, "the other module keeps its entry");
    const home = (await user.get("/").expect(200)).text;
    assert.match(home, /href="\/account#m-test-tab" aria-label="Open /, "a card on the home page opens the tab");
    assert.match(home, /href="\/m\/test-notes\/" aria-label="Open /);
    assert.doesNotMatch(home, /Ways to connect/);
    const visitor = (await (await newAgent()).get("/").expect(200)).text;
    assert.match(visitor, /href="\/\?connect=1&amp;next=%2Faccount%23m-test-tab" aria-label="Connect to open /);
    assert.match(visitor, /Ways to connect/);
    const part = await asTab(user.get("/m/test-tab/")).expect(200).expect("Cache-Control", "no-store");
    assert.equal(part.text, "<p>only content</p>");
    assert.equal((await asTab(user.get("/m/test-tab/?fail=1")).expect(500)).body.code, "MODULE_ERROR");
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    assert.match((await admin.get("/admin/modules/test-tab").expect(200)).text, /My Account, tab “/);
    await admin.post("/admin/modules/test-tab/off").type("form").send({ _csrf: admin.csrf }).expect(303);
    assert.doesNotMatch((await user.get("/account").expect(200)).text, /m-test-tab|account_modules/);
    assert.doesNotMatch((await user.get("/").expect(200)).text, /m-test-tab/, "switched off: no card");
    assert.equal((await run({ action: "uninstall", id: "test-tab", wipe: true })).state, "success");
  });

  test("signing: only the allowed change of the own account, in the app's own words", async () => {
    const me = xrpl.Wallet.generate().classicAddress;
    const user = await newAgent();
    await loginAs(user, me, "XAMAN");
    const ask = (tx) => user.postJson("/m/test-notes/cancel-offer", { tx });
    const ok = await ask({ TransactionType: "OfferCancel", OfferSequence: 77 });
    assert.match(ok.body.sign_id, /^[0-9a-f]{32}$/, JSON.stringify(ok.body));
    const row = await getJson(`sign:${ok.body.sign_id}`);
    const { Memos, ...change } = row.expected;
    assert.equal(Memos.length, 1);
    assert.deepEqual(change, { TransactionType: "OfferCancel", Account: me, OfferSequence: 77 });
    const info = await user.get(`/api/v1/sign/${ok.body.sign_id}`).expect(200);
    assert.equal(info.body.title, "Cancel offer 77");
    assert.equal(info.body.memo, "Canceled offer with XRPL TOOLS by xrpl.army");
    assert.ok(Number(info.body.frees_xrp) > 0);
    assert.equal(info.body.method, null, "Xaman is not configured here");
    assert.equal((await user.postJson(`/api/v1/sign/${ok.body.sign_id}/start`)).status, 409);
    const stranger = await newAgent();
    await loginAs(stranger, xrpl.Wallet.generate().classicAddress, "XAMAN");
    assert.equal((await stranger.get(`/api/v1/sign/${ok.body.sign_id}`)).status, 404);
    assert.equal((await stranger.postJson(`/api/v1/sign/${ok.body.sign_id}/cancel`)).status, 404);
    assert.equal((await user.postJson(`/api/v1/sign/${ok.body.sign_id}/cancel`)).body.canceled, true);
    assert.equal((await user.get(`/api/v1/sign/${ok.body.sign_id}/status`)).body.status, "rejected");
    // Not allowed, or allowed but not in this module's permissions: an error, and nothing to sign.
    for (const [tx, code] of [
      [{ TransactionType: "Payment", Destination: me, Amount: "1" }, "TX_NOT_ALLOWED"],
      [{ TransactionType: "OfferCancel", OfferSequence: 1, Account: adminWallet.classicAddress }, "TX_NOT_ALLOWED"],
      [{ TransactionType: "AccountSet", SetFlag: 1 }, "PERMISSION_MISSING"]
    ]) assert.equal((await ask(tx)).body.code, code);
  });

  test("update keeps data and settings; an older version is refused; stepping back works", async () => {
    shelf.set("1.1.0", Buffer.from(pack(key.privateKey, manifest({ version: "1.1.0" }))));
    assert.match((await run({ action: "install", id: "test-notes", version: "1.1.0" })).message, /Updated from 1\.0\.0 to 1\.1\.0/);
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    assert.match((await admin.get("/m/test-notes/")).text, /Hi v1\.1\.0/);
    assert.equal((await query("SELECT COUNT(*) AS n FROM mod_test_notes__note"))[0].n, 1);
    assert.match((await run({ action: "install", id: "test-notes", version: "1.0.0" })).message, /1\.1\.0 is installed already/);
    assert.match((await run({ action: "back", id: "test-notes" })).message, /1\.0\.0 runs again/);
    assert.equal(installedModule("test-notes").version, "1.0.0");
    assert.ok(!fs.existsSync(path.join(dir, "test-notes", "1.1.0")));
  });

  test("a version that does not start is taken back by itself", async () => {
    for (const [version, extra, why] of [
      ["1.2.0", { "index.js": "throw new Error('no start');" }, /no start/],
      ["1.2.1", { "index.js": "export const x = 1;" }, /no register/],
      ["1.2.2", { "migrations/002_bad.sql": "ALTER TABLE mod_test_notes__missing ADD COLUMN a int;" }, /database files failed/]
    ]) {
      shelf.set(version, Buffer.from(pack(key.privateKey, manifest({ version }), extra)));
      const s = await run({ action: "install", id: "test-notes", version });
      assert.equal(s.state, "failed");
      assert.match(s.message, why);
      assert.match(s.message, /Version 1\.0\.0 runs again/);
      assert.equal(installedModule("test-notes").version, "1.0.0");
    }
    // The app does not come back at all.
    shelf.set("1.3.0", Buffer.from(pack(key.privateKey, manifest({ version: "1.3.0" }))));
    let first = true;
    const s = await run({ action: "install", id: "test-notes", version: "1.3.0" }, { restart: async () => { if (first) { first = false; return; } await hooks.restart(); } });
    assert.match(s.message, /did not come back in time.*1\.0\.0 runs again/);
  });

  test("a module that takes the app down is left out after three starts", async () => {
    const boot = path.join(updates, "modules-boot.json");
    fs.writeFileSync(boot, JSON.stringify({ modules: { "test-notes": { version: "1.0.0", starts: 3 } } }));
    await loadInstalledModules({ stableMs: 1e6 });
    assert.equal(installedModule("test-notes").state, "failed");
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    await admin.get("/").expect(200);
    await admin.get("/m/test-notes/").expect(404);
    assert.match((await admin.get("/admin/modules/test-notes")).text, /not running: the app stopped 3 times/);
    fs.rmSync(boot);
    await hooks.restart();
    assert.equal(installedModule("test-notes").state, "loaded");
  });

  test("Try again starts a left-out module; planned restarts are not crashes", async () => {
    const boot = path.join(updates, "modules-boot.json");
    // Three planned restarts in a row (deploy, dev reload): the count stays at 0.
    for (let i = 0; i < 3; i++) { await loadInstalledModules({ stableMs: 1e6 }); markCleanStop(); }
    await loadInstalledModules({ stableMs: 1e6 });
    assert.equal(installedModule("test-notes").state, "loaded");
    assert.equal(JSON.parse(fs.readFileSync(boot, "utf8")).modules["test-notes"].starts, 1);
    // Left out (three real crashes): the admin starts it again.
    fs.writeFileSync(boot, JSON.stringify({ modules: { "test-notes": { version: "1.0.0", starts: 3 } } }));
    await loadInstalledModules({ stableMs: 1e6 });
    assert.equal(installedModule("test-notes").state, "failed");
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    assert.match((await admin.get("/admin/modules/test-notes")).text, /\/admin\/modules\/test-notes\/retry/);
    await admin.post("/admin/modules/test-notes/retry").type("form").send({ _csrf: admin.csrf }).expect(303);
    assert.equal(JSON.parse(fs.readFileSync(boot, "utf8")).modules["test-notes"].starts, 0);
    const out = await runModuleRequest({ paths, keys: [key.publicKey], hooks, waitMs: 1500, pollMs: 20 });
    assert.deepEqual([out.state, out.message], ["success", "Version 1.0.0 runs again."]);
    assert.equal(installedModule("test-notes").state, "loaded");
  });

  test("an uncaught error stops only the module it comes from", async () => {
    assert.equal(blameModule(new Error("somewhere else")), null);
    const err = new Error("timer");
    err.stack = `Error: timer\n at file://${dir}/test-notes/1.0.0/index.js:3:1`;
    assert.equal(blameModule(err), "test-notes");
    const admin = await newAgent();
    await admin.get("/m/test-notes/").expect(404);
    await hooks.restart();
  });

  test("remove keeps the data; remove with data deletes only the module's own tables", async () => {
    assert.match((await run({ action: "uninstall", id: "test-notes" })).message, /data is kept/);
    assert.equal(installedModule("test-notes"), null);
    assert.ok(!fs.existsSync(path.join(dir, "test-notes")));
    assert.deepEqual(await tables(), ["mod_test_notes__note"]);
    assert.equal((await run({ action: "install", id: "test-notes", version: "1.0.0" })).state, "success");
    assert.equal((await query("SELECT COUNT(*) AS n FROM mod_test_notes__note"))[0].n, 1);
    await query("CREATE TABLE mod_test_notes_more__x (id int)"); // another module with a similar name
    assert.match((await run({ action: "uninstall", id: "test-notes", wipe: true })).message, /data are deleted/);
    assert.deepEqual(await tables(), ["mod_test_notes_more__x"]);
    assert.equal((await query("SELECT COUNT(*) AS n FROM module_setting"))[0].n, 0);
    assert.equal((await query("SELECT COUNT(*) AS n FROM schema_migrations WHERE id LIKE 'module:%'"))[0].n, 0);
    await query("DROP TABLE mod_test_notes_more__x");
  });
});

describe("what the admin sees", () => {
  const listed = (over = {}) => ({ id: "test-notes", name: "Test Notes", description: "d", status: "available", pricing: { type: "free" }, package: { version: "1.0.0", api: 1, permissions: [], notes: "" }, ...over });
  test("offer, newer interface, paid, coming soon", () => {
    resetModuleCache();
    assert.equal(moduleView("test-notes", listed(), new Map()).action, "install");
    assert.match(moduleView("test-notes", listed({ package: { version: "1.0.0", api: 2, permissions: [] } }), new Map()).why, /Update the app first/);
    assert.match(moduleView("test-notes", listed({ pricing: { type: "paid", xrp: 5 } }), new Map()).why, /Paid/);
    assert.equal(moduleView("test-notes", listed({ status: "coming_soon" }), new Map()).action, null);
    assert.equal(moduleView("not-known", null, new Map()), null);
  });
  test("one request at a time", () => {
    assert.equal(requestModule({ action: "install", id: "test-notes", version: "1.0.0" }, "r1"), true);
    assert.equal(requestModule({ action: "install", id: "test-notes", version: "1.0.0" }, "r1"), false);
    assert.equal(moduleProgress().pending.id, "test-notes");
    fs.rmSync(paths.requestFile);
  });
});
