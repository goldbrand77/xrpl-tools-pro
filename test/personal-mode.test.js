// Personal mode (install.sh --local): only this computer's own address gets an answer.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import supertest from "supertest";
import { localHostOnly } from "../src/app.js";

function app() {
  const a = express();
  a.use(localHostOnly({ publicOrigin: "http://localhost:5890" }));
  a.get("/healthz", (req, res) => res.json({ ok: true }));
  a.all("/{*rest}", (req, res) => res.send("page"));
  return supertest(a);
}

describe("personal mode", () => {
  test("localhost:PORT is served", async () => {
    const res = await app().get("/account").set("Host", "localhost:5890");
    assert.equal(res.status, 200);
    assert.equal(res.text, "page");
  });

  test("127.0.0.1 and [::1] are sent to localhost (passkeys need the name); health checks answer there", async () => {
    let res = await app().get("/account?x=1").set("Host", "127.0.0.1:5890");
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, "http://localhost:5890/account?x=1");
    res = await app().get("/").set("Host", "[::1]:5890");
    assert.equal(res.headers.location, "http://localhost:5890/");
    assert.equal((await app().get("/healthz").set("Host", "127.0.0.1:5890")).status, 200);
    assert.equal((await app().post("/api/v1/send/start").set("Host", "127.0.0.1:5890")).status, 421);
  });

  test("other names are refused (DNS rebinding), also with the right port", async () => {
    for (const host of ["evil.example:5890", "localhost", "localhost:80", "localhost.evil.example:5890", ""]) {
      const res = await app().get("/api/v1/wallet/summary").set("Host", host);
      assert.equal(res.status, 421, host);
      assert.match(res.text, /this computer only/);
    }
  });
});

describe("guided installer", () => {
  const run = async (env) => {
    const { spawnSync } = await import("node:child_process");
    return spawnSync("bash", ["guided-install.sh"], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, input: "", encoding: "utf8", timeout: 20000 });
  };

  test("the script is valid bash and keeps its release placeholders in the repository", async () => {
    const { spawnSync } = await import("node:child_process");
    assert.equal(spawnSync("bash", ["-n", "guided-install.sh"]).status, 0);
    const fs = await import("node:fs");
    const src = fs.readFileSync("guided-install.sh", "utf8");
    assert.match(src, /^XT_VERSION="@VERSION@"$/m);
    assert.match(src, /^XT_INSTALL_SHA256="@INSTALL_SHA256@"$/m);
  });

  test("an unbuilt copy refuses to run before it downloads anything", async () => {
    const r = await run({ XT_MODE: "server" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not built by a release/);
  });

  test("on this computer only is refused where it isn't supported (skipped on a supported machine)", async () => {
    const os = await import("node:os");
    const fs = await import("node:fs");
    const rel = fs.existsSync("/etc/os-release") ? fs.readFileSync("/etc/os-release", "utf8") : "";
    const supported = /^ID=ubuntu$/m.test(rel) && /^VERSION_ID="(22\.04|24\.04)"$/m.test(rel) && os.arch() === "x64";
    if (supported) return; // never start a real install on the test machine; the VM test covers this mode
    const r = await run({ XT_MODE: "local", XT_INSTALL_SH: "install.sh", XT_PORT: "5890", XT_CHECKIN: "no" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Ubuntu 22\.04 \/ 24\.04/);
  });
});
