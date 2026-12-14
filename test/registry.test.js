// Sprint 2: module registry (IN-301..303). This process is a hub; the client side fetches from it over HTTP.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { generateRegistryKeyPair, signDocument, verifyDocument } from "../src/registry/sign.js";

const keys = generateRegistryKeyPair();
const otherKeys = generateRegistryKeyPair();
const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-repos-"));
for (const d of ["nft-creator", "airdrop", "account-controller", ".git", "Bad Name", "broken-json"]) fs.mkdirSync(path.join(repoDir, d));
fs.writeFileSync(path.join(repoDir, "README.md"), "not a module");
fs.writeFileSync(
  path.join(repoDir, "airdrop", "module.json"),
  JSON.stringify({ name: "Airdrop", description: "Send tokens to many accounts.", version: "1.2.0", pricing: { type: "paid", xrp: 5 }, status: "available", repo: "https://github.com/example/airdrop" })
);
fs.writeFileSync(path.join(repoDir, "broken-json", "module.json"), "{ not json");

process.env.TEST_ENV_OVERRIDES = JSON.stringify({ REGISTRY_HUB: "1", REGISTRY_SIGNING_KEY: keys.privateKey, REPOSITORIES_DIR: repoDir });
const h = await import("./helpers/setup.js");
const { scanRepositories } = await import("../src/registry/hub.js");
const client = await import("../src/registry/client.js");
const { saveGroup, resetSettingsCache } = await import("../src/services/settings.js");

let hubServer;
let hubUrl;
let evil; // second server that serves whatever the test wants
let evilBody = null;
let evilUrl;

async function useRegistry(url, publicKey) {
  const res = await saveGroup("modules", { "registry.url": url, "registry.public_key": publicKey }, { actor: "test", ip: "127.0.0.1" });
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  resetSettingsCache();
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
  evilUrl = `http://127.0.0.1:${evil.address().port}/registry`;
});

after(async () => {
  await new Promise((r) => hubServer.close(r));
  await new Promise((r) => evil.close(r));
  fs.rmSync(repoDir, { recursive: true, force: true });
  await h.teardown();
});

describe("signing", () => {
  test("Ed25519 round trip; tampering or another key fails", () => {
    const doc = JSON.stringify({ a: 1 });
    const sig = signDocument(doc, keys.privateKey);
    assert.equal(verifyDocument(doc, sig, keys.publicKey), true);
    assert.equal(verifyDocument(doc.replace("1", "2"), sig, keys.publicKey), false);
    assert.equal(verifyDocument(doc, sig, otherKeys.publicKey), false);
    assert.equal(verifyDocument(doc, "", keys.publicKey), false);
    assert.equal(verifyDocument(doc, sig, "not-a-key"), false);
  });
});

describe("hub", () => {
  test("module list = folder names; module.json overrides; junk is skipped", async () => {
    const mods = await scanRepositories(repoDir);
    assert.deepEqual(mods.map((m) => m.id), ["account-controller", "airdrop", "broken-json", "nft-creator"]);
    const byId = Object.fromEntries(mods.map((m) => [m.id, m]));
    assert.equal(byId["nft-creator"].name, "NFT Creator");
    assert.equal(byId["account-controller"].name, "Account Controller");
    assert.equal(byId["nft-creator"].status, "coming_soon");
    assert.deepEqual(byId["nft-creator"].pricing, { type: "free" });
    assert.deepEqual(byId.airdrop.pricing, { type: "paid", xrp: 5 });
    assert.equal(byId.airdrop.status, "available");
    assert.equal(byId.airdrop.version, "1.2.0");
    assert.equal(byId["broken-json"].name, "Broken Json", "broken module.json falls back to defaults");
    assert.deepEqual(await scanRepositories(path.join(repoDir, "missing")), []);
  });

  test("GET /api/v1/registry/modules is signed and verifies with the hub key", async () => {
    const agent = await h.newAgent();
    const res = await agent.get("/api/v1/registry/modules");
    assert.equal(res.status, 200);
    assert.equal(verifyDocument(res.body.document, res.body.signature, keys.publicKey), true);
    const doc = JSON.parse(res.body.document);
    assert.equal(doc.format, "xrpl-tools-registry/1");
    assert.equal(doc.modules.length, 4);
  });
});

describe("installation side", () => {
  test("no key configured: only the built-in hub key is trusted, so another hub is refused", async () => {
    const { TRUSTED_REGISTRY_KEYS } = await import("../src/registry/trusted_keys.js");
    assert.ok(TRUSTED_REGISTRY_KEYS.length >= 1);
    assert.ok(!TRUSTED_REGISTRY_KEYS.includes(keys.publicKey));
    await useRegistry(hubUrl, "");
    const reg = await client.getModules({ force: true });
    assert.equal(reg.modules.length, 0);
    assert.match(reg.lastError, /signature is not valid for any trusted key/);
  });

  test("fetch, verify, cache, show on the Modules page", async () => {
    await useRegistry(hubUrl, keys.publicKey);
    const reg = await client.getModules({ force: true });
    assert.equal(reg.lastError, null);
    assert.equal(reg.modules.length, 4);
    assert.ok(reg.keyId);

    const agent = await h.newAgent();
    await h.loginAs(agent, (await import("./helpers/setup.js")).adminWallet.classicAddress);
    const page = await agent.get("/admin/modules");
    assert.equal(page.status, 200);
    assert.match(page.text, /NFT Creator/);
    assert.match(page.text, /5 XRP/);
    assert.match(page.text, /coming soon/);
    // This test server is also a hub: its public key is shown for operators to publish.
    assert.match(page.text, /This server is a registry hub/);
    assert.ok(page.text.includes(keys.publicKey));
  });

  test("a new folder shows up after refresh", async () => {
    fs.mkdirSync(path.join(repoDir, "iou-dex"));
    const { signedRegistry } = await import("../src/registry/hub.js");
    await signedRegistry({ fresh: true }); // skip the hub's 60 s cache
    const reg = await client.getModules({ force: true });
    assert.ok(reg.modules.some((m) => m.id === "iou-dex" && m.name === "IOU DEX"), JSON.stringify(reg.modules.map((m) => m.name)));
  });

  test("tampered list, wrong key, older list and garbage are refused; the last good list stays", async () => {
    const good = await (await fetch(hubUrl)).json();
    await useRegistry(evilUrl, keys.publicKey);

    // 1. Tampered: a module added after signing.
    const doc = JSON.parse(good.document);
    doc.modules.push({ id: "evil-module", status: "available" });
    evilBody = { ...good, document: JSON.stringify(doc) };
    let reg = await client.getModules({ force: true });
    assert.match(reg.lastError, /signature is not valid/);

    // 2. Signed with a key we don't trust.
    const doc2 = JSON.stringify({ ...JSON.parse(good.document), issued_at: new Date().toISOString() });
    evilBody = { document: doc2, signature: signDocument(doc2, otherKeys.privateKey) };
    reg = await client.getModules({ force: true });
    assert.match(reg.lastError, /signature is not valid/);

    // 3. Valid signature but unknown format.
    const doc3 = JSON.stringify({ format: "other/1", issued_at: new Date().toISOString(), modules: [] });
    evilBody = { document: doc3, signature: signDocument(doc3, keys.privateKey) };
    reg = await client.getModules({ force: true });
    assert.match(reg.lastError, /unknown format/);

    // 4. Not a registry response at all.
    evilBody = { hello: "world" };
    reg = await client.getModules({ force: true });
    assert.match(reg.lastError, /not a signed registry/);

    // Last verified list from the real hub is still shown (from another URL, flagged).
    assert.ok(reg.modules.some((m) => m.id === "nft-creator"));
    assert.ok(!reg.modules.some((m) => m.id === "evil-module"));
    assert.equal(reg.sameUrl, false);

    // 5. Rollback: an older (validly signed) document from the same URL is refused.
    const newer = JSON.stringify({ ...JSON.parse(good.document), issued_at: new Date().toISOString() });
    evilBody = { document: newer, signature: signDocument(newer, keys.privateKey) };
    reg = await client.getModules({ force: true });
    assert.equal(reg.lastError, null);
    const older = JSON.stringify({ ...JSON.parse(good.document), issued_at: "2026-01-01T00:00:00.000Z" });
    evilBody = { document: older, signature: signDocument(older, keys.privateKey) };
    reg = await client.getModules({ force: true });
    assert.match(reg.lastError, /older registry/);
  });

  test("hub down: last good list with a notice", async () => {
    await useRegistry(hubUrl, keys.publicKey);
    await client.getModules({ force: true });
    await useRegistry("http://127.0.0.1:9/nothing", keys.publicKey);
    const reg = await client.getModules({ force: true });
    assert.ok(reg.lastError);
    assert.ok(reg.modules.length > 0);
  });

  test("settings validate the registry key", async () => {
    const res = await saveGroup("modules", { "registry.url": hubUrl, "registry.public_key": "abc" }, { actor: "test", ip: "127.0.0.1" });
    assert.equal(res.ok, false);
    assert.ok(res.errors["registry.public_key"]);
  });
});
