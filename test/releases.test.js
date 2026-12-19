// Sprint 3 R-401..R-404: signed release channel on the hub, update check and requests on installations.
// This process is a hub; the installation side fetches from it over HTTP, like test/registry.test.js.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { generateRegistryKeyPair, signDocument, verifyDocument } from "../src/registry/sign.js";

const keys = generateRegistryKeyPair();
const otherKeys = generateRegistryKeyPair();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "xt-releases-"));
const repoDir = path.join(tmp, "repositories");
fs.mkdirSync(repoDir);
const releasesFile = path.join(tmp, "releases.json");
const updatesDir = path.join(tmp, "updates");
const statusDir = path.join(tmp, "updater");
fs.mkdirSync(statusDir);

process.env.TEST_ENV_OVERRIDES = JSON.stringify({
  REGISTRY_HUB: "1",
  REGISTRY_SIGNING_KEY: keys.privateKey,
  REPOSITORIES_DIR: repoDir,
  UPDATES_DIR: updatesDir,
  UPDATER_STATUS_DIR: statusDir
});
const h = await import("./helpers/setup.js");
const R = await import("../src/registry/releases.js");
const U = await import("../src/registry/updates.js");
const { saveGroup, resetSettingsCache } = await import("../src/services/settings.js");

const C = (n) => String(n).repeat(40).slice(0, 40); // fake 40-hex commit
const META = path.resolve("scripts/release-meta.js");
const meta = (...args) => spawnSync(process.execPath, [META, ...args], { encoding: "utf8" });
const current = U.currentRelease().version;

let hubServer, hubUrl, evil, evilUrl;
let evilBody = null;

async function useHub(url, publicKey) {
  const res = await saveGroup("modules", { "registry.url": url, "registry.public_key": publicKey }, { actor: "test", ip: "127.0.0.1" });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  resetSettingsCache();
}

function rel(version, extra = {}) {
  const now = new Date(Date.now() - 3600_000).toISOString();
  return { version, tag: `v${version}`, commit: C(1), channel: version.includes("-rc.") ? "beta" : "stable", published_at: now, rollout_at: now, ...extra };
}

before(async () => {
  await h.resetDatabase();
  hubServer = http.createServer(h.getApp());
  await new Promise((r) => hubServer.listen(0, "127.0.0.1", r));
  hubUrl = `http://127.0.0.1:${hubServer.address().port}/api/v1/registry/modules`;
  evil = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(evilBody));
  });
  await new Promise((r) => evil.listen(0, "127.0.0.1", r));
  evilUrl = `http://127.0.0.1:${evil.address().port}/api/v1/registry/modules`;
  process.env.RELEASES_FILE = releasesFile;
});

after(async () => {
  delete process.env.RELEASES_FILE;
  await new Promise((r) => hubServer.close(r));
  await new Promise((r) => evil.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
  await h.teardown();
});

describe("release format", () => {
  test("versions compare; a release candidate comes before its release", () => {
    assert.equal(R.compareVersions("0.3.0", "0.2.9"), 1);
    assert.equal(R.compareVersions("0.3.0-rc.2", "0.3.0-rc.10"), -1);
    assert.equal(R.compareVersions("0.3.0-rc.9", "0.3.0"), -1);
    assert.equal(R.compareVersions("v1.0.0", "1.0.0"), 0);
    assert.throws(() => R.compareVersions("1.0", "1.0.0"));
  });

  test("entries must name their tag, a full commit and the right channel", () => {
    assert.equal(R.normaliseRelease(rel("1.0.0")).channel, "stable");
    assert.throws(() => R.normaliseRelease(rel("1.0.0", { tag: "v1.0.1" })), /tag/);
    assert.throws(() => R.normaliseRelease(rel("1.0.0", { commit: "abc123" })), /40-character/);
    assert.throws(() => R.normaliseRelease(rel("1.0.0-rc.1", { channel: "stable" })), /beta/);
    assert.throws(() => R.normaliseRelease(rel("1.0.0", { min_from: "one" })), /min_from/);
  });
});

describe("hub", () => {
  test("release-meta publishes, refuses a moved tag, lists and withdraws", () => {
    let out = meta("publish", releasesFile, "v9.1.0", "--commit", C("a"), "--notes", "First.");
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /offered to installs from/, "staged rollout: 24 h by default");
    out = meta("publish", releasesFile, "v9.1.0", "--commit", C("b"));
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /never moves/);
    out = meta("publish", releasesFile, "v9.1.0", "--commit", C("a"), "--security", "--now");
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /security fix.*offered to installs now/);
    out = meta("publish", releasesFile, "v9.2.0-rc.1", "--commit", C("c"));
    assert.equal(out.status, 0, out.stderr);
    const list = JSON.parse(fs.readFileSync(releasesFile, "utf8"));
    assert.deepEqual(list.map((r) => [r.tag, r.channel, r.security]), [["v9.2.0-rc.1", "beta", false], ["v9.1.0", "stable", true]]);
    assert.equal(list[1].notes, "First.", "republishing keeps the fields that were not given");
    assert.match(meta("list", releasesFile).stdout, /v9\.1\.0\s+stable\s+security/);
    assert.equal(meta("withdraw", releasesFile, "v9.2.0-rc.1").status, 0);
    assert.equal(meta("withdraw", releasesFile, "v9.2.0-rc.1").status, 1);
    assert.equal(meta("publish", releasesFile, "9.3.0", "--commit", C("d")).status, 1, "tag needs the v");
  });

  test("GET /api/v1/registry/releases is signed with the hub key", async () => {
    const agent = await h.newAgent();
    const res = await agent.get("/api/v1/registry/releases").expect(200);
    assert.equal(verifyDocument(res.body.document, res.body.signature, keys.publicKey), true);
    const doc = R.validateReleasesDocument(JSON.parse(res.body.document));
    assert.equal(doc.releases[0].tag, "v9.1.0");
  });
});

describe("update choice", () => {
  const now = Date.now();
  const list = [
    R.normaliseRelease(rel("1.3.0", { min_from: "1.2.0", commit: C(3) })),
    R.normaliseRelease(rel("1.2.0", { security: true, notes: "Fix.", commit: C(2) })),
    R.normaliseRelease(rel("1.1.0", { commit: C(1) })),
    R.normaliseRelease(rel("1.4.0-rc.1", { commit: C(4) })),
    R.normaliseRelease(rel("1.5.0", { commit: C(5), rollout_at: new Date(now + 3600_000).toISOString() }))
  ];

  test("newest stable release that is rolled out and reachable directly", () => {
    const u = U.pickUpdate(list, "1.2.0", { now });
    assert.equal(u.target.tag, "v1.3.0");
    assert.equal(u.security, false);
    assert.equal(U.pickUpdate(list, "1.3.0", { now }), null, "1.5.0 is not rolled out yet");
    assert.equal(U.pickUpdate(list, "1.3.0", { channel: "beta", now }).target.tag, "v1.4.0-rc.1");
  });

  test("a security fix on the way counts; min_from forces steps", () => {
    const u = U.pickUpdate(list, "1.1.0", { now });
    assert.equal(u.target.tag, "v1.2.0", "1.3.0 needs 1.2.0 first");
    assert.equal(u.security, true);
    assert.deepEqual(u.notes, [{ version: "1.2.0", notes: "Fix.", security: true }]);
    const steps = U.pickUpdate([list[0]], "1.0.0", { now });
    assert.equal(steps.target, null);
    assert.equal(steps.blocked, "STEPS");
  });

  test("automatic updates: policy, window, failed releases and interface changes", () => {
    const update = { target: { tag: "v2.0.0" }, security: true, extensionChange: false };
    const at = (h) => new Date(Date.UTC(2026, 11, 14, h, 30));
    const base = { auto: "security", windowStart: 3, update, request: null, run: null };
    assert.equal(U.autoUpdateTag({ ...base, now: at(4) }), "v2.0.0");
    assert.equal(U.autoUpdateTag({ ...base, now: at(6) }), null, "outside the 3-hour window");
    assert.equal(U.autoUpdateTag({ ...base, windowStart: 23, now: at(1) }), "v2.0.0", "window across midnight");
    assert.equal(U.autoUpdateTag({ ...base, auto: "off", now: at(4) }), null);
    assert.equal(U.autoUpdateTag({ ...base, update: { ...update, security: false }, now: at(4) }), null);
    assert.equal(U.autoUpdateTag({ ...base, auto: "all", update: { ...update, security: false }, now: at(4) }), "v2.0.0");
    assert.equal(U.autoUpdateTag({ ...base, update: { ...update, extensionChange: true }, now: at(4) }), null);
    assert.equal(U.autoUpdateTag({ ...base, run: { state: "failed", tag: "v2.0.0" }, now: at(4) }), null, "no retry loop");
    assert.equal(U.autoUpdateTag({ ...base, request: { tag: "v2.0.0" }, now: at(4) }), null);
  });

  test("installed release comes from the RELEASE file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-rel-"));
    try {
      fs.writeFileSync(path.join(dir, "RELEASE"), `git https://example/x.git v0.3.0-rc.1 ${C("e")}\n`);
      assert.deepEqual(U.currentRelease(dir), { version: "0.3.0-rc.1", tag: "v0.3.0-rc.1", commit: C("e") });
      fs.writeFileSync(path.join(dir, "RELEASE"), "source /tmp/x 2026-12-14T00:00:00Z\n");
      assert.equal(U.currentRelease(dir).tag, `v${U.currentRelease(path.join(dir, "none")).version}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(U.releasesUrl("https://hub.xrpl.army/api/v1/registry/modules"), "https://hub.xrpl.army/api/v1/registry/releases");
    assert.equal(U.releasesUrl("https://example.com/list.json"), "");
  });
});

describe("installation side", () => {
  const admin = async () => {
    const agent = await h.newAgent();
    await h.loginAs(agent, h.adminWallet.classicAddress);
    return agent;
  };
  const post = (agent, url, body = {}) => agent.post(url).type("form").send({ _csrf: agent.csrf, ...body });

  test("update offered on the Overview and the Updates page; the button only writes a request", async () => {
    const newer = `${Number(current.split(".")[0]) + 1}.0.0`;
    fs.writeFileSync(releasesFile, JSON.stringify([rel(newer, { security: true, notes: "Important fix.", commit: C("f") })]));
    await useHub(hubUrl, keys.publicKey);
    const agent = await admin();
    let page = await agent.get("/admin/updates").expect(200);
    assert.match(page.text, new RegExp(`Update available: <span class="mono">v${newer}</span>`));
    assert.match(page.text, /security fix/);
    assert.match(page.text, /Important fix\./);
    assert.match(page.text, /server updater is not running/);
    const overview = await agent.get("/admin").expect(200);
    assert.match(overview.text, new RegExp(`Update available: <span class="mono">v${newer}</span> \\(security fix\\)`));

    let res = await post(agent, "/admin/updates/install", { tag: "v99.0.0" });
    assert.equal(res.headers.location, "/admin/updates?msg=NOT_OFFERED");
    assert.equal(U.readUpdateRequest(), null);

    res = await post(agent, "/admin/updates/install", { tag: `v${newer}` });
    assert.equal(res.headers.location, "/admin/updates?msg=requested");
    const req = JSON.parse(fs.readFileSync(path.join(updatesDir, "request", "request.json"), "utf8"));
    assert.deepEqual([req.tag, req.reason, req.actor], [`v${newer}`, "admin", h.adminWallet.classicAddress]);
    page = await agent.get("/admin/updates").expect(200);
    assert.match(page.text, /waiting for the server/);
    assert.match(page.text, /data-busy="1"/);
    res = await post(agent, "/admin/updates/install", { tag: `v${newer}` });
    assert.equal(res.headers.location, "/admin/updates?msg=BUSY");

    await post(agent, "/admin/updates/cancel");
    assert.equal(U.readUpdateRequest(), null);
    const audit = await h.query("SELECT action, setting_key FROM admin_audit_log WHERE action LIKE 'UPDATE_%' ORDER BY id");
    assert.deepEqual(audit.map((a) => a.action), ["UPDATE_REQUEST", "UPDATE_CANCEL"]);
  });

  test("What's new shows the notes of the installed version, escaped, with lists", async () => {
    fs.writeFileSync(releasesFile, JSON.stringify([rel(current, { notes: "New cards.\n- Swap <b>XRP</b>\n- Place orders", commit: C("a") })]));
    await useHub(hubUrl, keys.publicKey);
    const agent = await admin();
    await post(agent, "/admin/updates/check");
    const page = await agent.get("/admin/updates").expect(200);
    assert.match(page.text, /What's new in/);
    assert.match(page.text, /<p>New cards\.<\/p><ul><li>Swap &lt;b&gt;XRP&lt;\/b&gt;<\/li><li>Place orders<\/li><\/ul>/);
    assert.deepEqual(U.installedRelease([], "1.0.0"), null);
  });

  test("the updater's result shows; non-admins can't reach the page", async () => {
    fs.writeFileSync(path.join(statusDir, "status.json"), JSON.stringify({ state: "failed", tag: "v1.0.0", from: "v0.3.0", message: "Update failed; v0.3.0 is running. <b>x</b>", at: "2026-12-14T03:10:00Z" }));
    fs.writeFileSync(path.join(statusDir, "alive"), "");
    const agent = await admin();
    const page = await agent.get("/admin/updates").expect(200);
    assert.match(page.text, /Last update/);
    assert.match(page.text, /v0\.3\.0 → v1\.0\.0/);
    assert.match(page.text, /&lt;b&gt;x&lt;\/b&gt;/, "status text is escaped");
    assert.doesNotMatch(page.text, /server updater is not running/);

    const user = await h.newAgent();
    await h.loginAs(user, (await import("xrpl")).default.Wallet.generate().classicAddress);
    const res = await post(user, "/admin/updates/install", { tag: "v1.0.0" });
    assert.notEqual(res.status, 303);
  });

  test("tampered list, wrong key and an older list are refused; the last good list stays", async () => {
    const goodDoc = JSON.stringify({ format: R.RELEASES_FORMAT, hub: "x", issued_at: new Date().toISOString(), releases: [rel("50.0.0", { commit: C(5) })] });
    evilBody = { document: goodDoc, signature: signDocument(goodDoc, keys.privateKey), key_id: "k" };
    await useHub(evilUrl, keys.publicKey);
    assert.equal((await U.refreshReleases()).ok, true);

    evilBody = { document: goodDoc.replace(C(5), C(6)), signature: evilBody.signature };
    assert.match((await U.refreshReleases()).error, /signature/);
    evilBody = { document: goodDoc, signature: signDocument(goodDoc, otherKeys.privateKey) };
    assert.match((await U.refreshReleases()).error, /signature/);
    const old = JSON.stringify({ format: R.RELEASES_FORMAT, hub: "x", issued_at: "2020-01-01T00:00:00Z", releases: [] });
    evilBody = { document: old, signature: signDocument(old, keys.privateKey) };
    assert.match((await U.refreshReleases()).error, /older/);

    const st = await U.updateStatus({ refresh: false });
    assert.equal(st.update.target.tag, "v50.0.0", "last verified list still used");
    assert.match(st.lastError, /older/);
  });

  test("release-check prints the signed commit, or exits 3 for an unknown tag", async () => {
    // The script reads settings and the cached list from the same test database.
    const env = { ...process.env, ENV_FILE: "/dev/null", NODE_ENV: "test", LOG_LEVEL: "silent" };
    const run = (tag) => spawnSync(process.execPath, ["scripts/release-check.js", tag], { encoding: "utf8", env });
    const ok = run("v50.0.0");
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim(), C(5));
    const missing = run("v51.0.0");
    assert.equal(missing.status, 3);
    assert.equal(run("latest").status, 1);
  });
});
