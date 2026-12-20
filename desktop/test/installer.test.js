// Install logic of the Windows installer, against a fake server.
"use strict";
const { test, describe } = require("node:test");
const assert = require("node:assert/strict");
const ins = require("../src/installer");

const ubuntu = { os: "ubuntu-24.04", name: "Ubuntu 24.04.1 LTS", arch: "x86_64", memMb: 1967, diskMb: 8000, root: true, sudo: false, installed: false, domain: "", running: false };

describe("input", () => {
  test("server and site answers are checked", () => {
    assert.equal(ins.checkServerInput({ host: "203.0.113.10", port: "22", username: "root" }), null);
    assert.equal(ins.checkServerInput({ host: "a b", port: "22", username: "root" }).field, "host");
    assert.equal(ins.checkServerInput({ host: "x.example", port: "99999", username: "root" }).field, "port");
    assert.equal(ins.checkServerInput({ host: "x.example", port: "22", username: "ro ot" }).field, "username");
    assert.equal(ins.checkSiteInput({ domain: "https://Tools.Example.com/", email: "a@b.co" }), null);
    assert.equal(ins.checkSiteInput({ domain: "localhost", email: "a@b.co" }).field, "domain");
    assert.equal(ins.checkSiteInput({ domain: "tools.example.com", email: "nope" }).field, "email");
    assert.equal(ins.cleanDomain(" HTTPS://Tools.Example.com/setup "), "tools.example.com");
  });

  test("values sent to the server are quoted", () => {
    assert.equal(ins.q("it's; rm -rf /"), `'it'\\''s; rm -rf /'`);
    assert.deepEqual(ins.installArgs({ domain: "x.example.com", email: "a@b.co", checkin: false }), ["--domain", "x.example.com", "--email", "a@b.co", "--yes", "--no-checkin"]);
    assert.deepEqual(ins.installArgs({ repair: true }), ["--yes"]);
    assert.deepEqual(ins.installArgs({ domain: "x.example.com", email: "a@b.co", checkin: true, version: "v0.7.0-rc.1" }), ["--domain", "x.example.com", "--email", "a@b.co", "--yes", "--version", "v0.7.0-rc.1"]);
    assert.deepEqual(ins.installArgs({ repair: true, version: "v0.7.0-rc.1" }), ["--yes"]);
    assert.throws(() => ins.installArgs({ domain: "x.example.com", email: "a@b.co", version: "v1; rm -rf /" }));
  });
});

describe("server", () => {
  test("facts are read and judged", () => {
    const f = ins.parseFacts("os=ubuntu-22.04\nname=Ubuntu 22.04.5 LTS\narch=x86_64\nmem=512\ndisk=2000\nroot=0\nsudo=0\ninstalled=1\ndomain=tools.example.com\nrunning=inactive\n");
    assert.equal(f.installed, true);
    assert.equal(f.domain, "tools.example.com");
    assert.equal(f.running, false);
    const j = ins.judgeFacts(f);
    assert.equal(j.ok, false);
    assert.equal(j.problems.length, 2); // disk, no sudo
    assert.match(j.warnings[0], /512 MB RAM/);
    assert.equal(ins.judgeFacts(ubuntu).ok, true);
    assert.equal(ins.judgeFacts(ubuntu).sudo, "");
    assert.equal(ins.judgeFacts({ ...ubuntu, root: false, sudo: true }).sudo, "sudo");
    assert.match(ins.judgeFacts({ ...ubuntu, os: "debian-12", name: "Debian 12" }).problems[0], /Debian 12/);
  });

  test("the domain check compares IPv4 addresses", async () => {
    const resolver = { lookup: async (name) => ({ "tools.example.com": [{ address: "203.0.113.10" }], "srv.example.com": [{ address: "203.0.113.10" }] })[name] || [] };
    assert.equal((await ins.checkDns("tools.example.com", "203.0.113.10", resolver)).ok, true);
    assert.equal((await ins.checkDns("tools.example.com", "srv.example.com", resolver)).ok, true);
    const bad = await ins.checkDns("tools.example.com", "198.51.100.7", resolver);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.domainIps, ["203.0.113.10"]);
  });
});

describe("release", () => {
  const script = Buffer.from("#!/usr/bin/env bash\necho hi\n");
  const fetchImpl = async () => ({ ok: true, status: 200, arrayBuffer: async () => script });
  test("install.sh is accepted only with the pinned checksum", async () => {
    await assert.rejects(ins.fetchInstallScript({}, { fetchImpl }), { code: "NOT_PINNED" });
    await assert.rejects(ins.fetchInstallScript({ version: "v0.7.0", install_sha256: "0".repeat(64) }, { fetchImpl }), { code: "CHECKSUM" });
    const buf = await ins.fetchInstallScript({ version: "v0.7.0", install_sha256: ins.sha256(script) }, { fetchImpl });
    assert.equal(buf.toString(), script.toString());
  });
});

describe("install run", () => {
  // A fake server: the install runs while `running` is true; each poll gets the next piece of log and progress.
  function fakeServer({ pieces, dropAt = -1 }) {
    const calls = [];
    let log = Buffer.alloc(0);
    let progress = "";
    let n = 0;
    let uploaded = null;
    let dropped = false;
    return {
      calls,
      session: {
        async exec(cmd, { stdin } = {}) {
          calls.push(cmd);
          if (cmd.startsWith("cat > ")) { uploaded = Buffer.from(stdin); return { code: 0, stdout: Buffer.alloc(0), stderr: "" }; }
          if (cmd.startsWith("sha256sum")) return { code: 0, stdout: Buffer.from(`${ins.sha256(uploaded)}\n`), stderr: "" };
          if (cmd.includes("systemd-run")) return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
          if (cmd.includes("tail -c +")) {
            if (n === dropAt && !dropped) { dropped = true; throw new Error("connection lost"); }
            const p = pieces[Math.min(n, pieces.length - 1)];
            if (n < pieces.length) { log = Buffer.concat([log, Buffer.from(p.log || "")]); progress += p.progress || ""; }
            n += 1;
            const off = Number(/tail -c \+(\d+)/.exec(cmd)[1]) - 1;
            const line = Number(/tail -n \+(\d+)/.exec(cmd)[1]) - 1;
            const lines = progress.split(/(?<=\n)/).slice(line).join("");
            const running = n < pieces.length;
            return { code: 0, stdout: Buffer.concat([log.subarray(off), Buffer.from(`@@XT-6f1c@@\n${lines}@@XT-6f1c@@\n${running ? "active" : "inactive"}\n`)]), stderr: "" };
          }
          return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
        }
      }
    };
  }

  test("start uploads, checks and starts with quoted arguments", async () => {
    const s = fakeServer({ pieces: [] });
    await ins.startInstall(s.session, { script: Buffer.from("x"), sudo: "sudo", args: ins.installArgs({ domain: "x.example.com", email: "a'b@c.co", checkin: true }) });
    const run = s.calls.find((c) => c.includes("systemd-run"));
    assert.match(run, /^sudo rm -f .* sudo systemd-run --unit=xrpl-tools-install/);
    assert.match(run, /'--domain' 'x\.example\.com' '--email' 'a'\\''b@c\.co' '--yes' --progress-file \/var\/log\/xrpl-tools-install\.jsonl$/);
  });

  test("follow streams the log and steps, survives a lost connection and returns the end", async () => {
    const s = fakeServer({
      dropAt: 2,
      pieces: [
        { log: "==> Checking this server\n    ✔ Ubuntu", progress: '{"event":"step","n":1,"title":"Checking this server"}\n' },
        { log: " 24.04\n==> Installing", progress: '{"event":"step","n":2,"title":"Installing missing system packages"}\n{"event":"st' },
        { log: " packages\n", progress: 'ep","n":3,"title":"Done"}\n' },
        { log: "    Site: https://x.example.com\n", progress: '{"event":"done","url":"https://x.example.com","setup_code":"ABCD-EFGH-JKLM-NPQR","local":false}\n' }
      ]
    });
    const logs = [];
    const events = [];
    let reconnects = 0;
    const last = await ins.follow(s.session, { sudo: "", onLog: (t) => logs.push(t), onEvent: (e) => events.push(e), reconnect: async () => { reconnects += 1; return s.session; }, sleep: async () => {} });
    assert.equal(last.event, "done");
    assert.equal(last.setup_code, "ABCD-EFGH-JKLM-NPQR");
    assert.equal(reconnects, 1);
    assert.match(logs.join(""), /✔ Ubuntu 24\.04\n==> Installing packages\n    Site:/);
    assert.deepEqual(events.filter((e) => e.event === "step").map((e) => e.n), [1, 2, 3]);
    assert.ok(events.some((e) => e.event === "connection"));
    assert.ok(s.calls.at(-1).startsWith("rm -f /tmp/xrpl-tools-install.sh"), "installer and progress removed at the end");
  });

  test("a failed install returns its message", async () => {
    const s = fakeServer({ pieces: [{ log: "x\n", progress: '{"event":"failed","message":"Port 80 is used by \\"apache2\\"."}\n' }] });
    const last = await ins.follow(s.session, { sudo: "", sleep: async () => {} });
    assert.equal(last.event, "failed");
    assert.equal(last.message, 'Port 80 is used by "apache2".');
  });
});
