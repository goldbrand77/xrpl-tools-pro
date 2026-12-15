// Built-in modules (Sprint 4): listed under Admin -> Modules with a price pill, off until an admin activates
// them; activation asks the root timer to start the module's service.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import supertest from "supertest";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet, query } from "./helpers/setup.js";

const updatesDir = fs.mkdtempSync(path.join(os.tmpdir(), "xt-mod-"));
before(async () => {
  process.env.UPDATES_DIR = updatesDir;
  process.env.UPDATER_STATUS_DIR = path.join(updatesDir, "status");
  await resetDatabase();
});
after(async () => {
  delete process.env.UPDATES_DIR;
  delete process.env.UPDATER_STATUS_DIR;
  fs.rmSync(updatesDir, { recursive: true, force: true });
  await teardown();
});

const { BUILTIN_MODULES, isModuleEnabled, serviceStatus, servicePaths, requireModule, resetModuleCache } = await import("../src/modules/builtin.js");

describe("built-in modules", () => {
  test("the coding agent is listed, free, off by default", async () => {
    assert.ok(BUILTIN_MODULES.some((m) => m.id === "coding-agent" && m.pricing.type === "free"));
    assert.equal(await isModuleEnabled("coding-agent"), false);
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const list = await admin.get("/admin/modules").expect(200);
    assert.match(list.text, /Included with/);
    assert.match(list.text, /<h3>Coding Agent<\/h3>/);
    assert.match(list.text, /class="pill free">free</);
    assert.match(list.text, /href="\/admin\/modules\/coding-agent">Activate</);
    const page = await admin.get("/admin/modules/coding-agent").expect(200);
    assert.match(page.text, /How it is kept safe/);
    assert.match(page.text, /No agent process runs on this server/);
    await admin.get("/admin/modules/not-a-module").expect(404);
  });

  test("activation needs the confirmation; it asks the root timer to start the service", async () => {
    const admin = await newAgent();
    await loginAs(admin, adminWallet.classicAddress);
    const form = (action, fields = {}) => admin.post(`/admin/modules/coding-agent/${action}`).type("form").send({ _csrf: admin.csrf, ...fields });

    await form("enable").expect(303).expect("Location", "/admin/modules/coding-agent?error=confirm");
    assert.equal(await isModuleEnabled("coding-agent"), false);

    await form("enable", { confirm: "yes" }).expect(303).expect("Location", "/admin/modules/coding-agent");
    resetModuleCache();
    assert.equal(await isModuleEnabled("coding-agent"), true);
    const req = JSON.parse(fs.readFileSync(servicePaths("agent").requestFile, "utf8"));
    assert.equal(req.action, "enable");
    assert.equal(serviceStatus("agent").pending, "enable");
    const page = await admin.get("/admin/modules/coding-agent").expect(200);
    assert.match(page.text, /Starting: the server starts the sandboxed agent service/);

    // Root timer result.
    fs.unlinkSync(servicePaths("agent").requestFile);
    fs.mkdirSync(path.dirname(servicePaths("agent").statusFile), { recursive: true });
    fs.writeFileSync(servicePaths("agent").statusFile, JSON.stringify({ state: "active", at: new Date().toISOString() }));
    const active = await admin.get("/admin/modules/coding-agent").expect(200);
    assert.match(active.text, /running in its sandbox/);

    await form("disable").expect(303);
    resetModuleCache();
    assert.equal(await isModuleEnabled("coding-agent"), false);
    assert.equal(JSON.parse(fs.readFileSync(servicePaths("agent").requestFile, "utf8")).action, "disable");
    const audit = await query("SELECT action FROM admin_audit_log WHERE setting_key = 'coding-agent' ORDER BY id");
    assert.deepEqual(audit.map((a) => a.action), ["MODULE_ENABLE", "MODULE_DISABLE"]);
    await admin.post("/admin/modules/coding-agent/explode").type("form").send({ _csrf: admin.csrf }).expect(404);
  });

  test("only admins; module routes answer 404 while the module is off", async () => {
    const user = await newAgent();
    await loginAs(user, xrpl.Wallet.generate().classicAddress);
    await user.get("/admin/modules/coding-agent").expect(403);
    await user.post("/admin/modules/coding-agent/enable").type("form").send({ _csrf: user.csrf, confirm: "yes" }).expect(403);

    const app = express();
    const r = express.Router();
    r.use(requireModule("coding-agent"));
    r.get("/builder", (req, res) => res.send("builder"));
    app.use(r);
    app.use((req, res) => res.status(404).send("nope"));
    resetModuleCache();
    await supertest(app).get("/builder").expect(404);
    await query("UPDATE module_state SET enabled = 1 WHERE module_id = 'coding-agent'");
    resetModuleCache();
    await supertest(app).get("/builder").expect(200, "builder");
  });

  test("service names and status files are strict", () => {
    assert.throws(() => servicePaths("../etc"), /invalid service/);
    fs.writeFileSync(servicePaths("agent").statusFile, JSON.stringify({ state: "root-shell", message: "<b>x</b>" }));
    assert.equal(serviceStatus("agent").state, "unknown");
  });
});
