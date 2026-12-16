// A-201 / A-207: the coding agent's sandbox. These tests try to break out, the way a fooled agent would.
// They need bubblewrap. Set XT_REQUIRE_SANDBOX=1 (CI, VM test) to fail instead of skipping without it.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { bwrapArgs, sandboxAvailable, spawnSandboxed, SANDBOX_ENTRY, SANDBOX_FILES } from "../src/agent/sandbox.js";
import { startProxy, hostAllowed, blockedAddress } from "../src/agent/proxy.js";

const avail = sandboxAvailable();
if (!avail.ok && process.env.XT_REQUIRE_SANDBOX === "1") throw new Error(`sandbox required but not available: ${avail.reason}`);
const skip = avail.ok ? false : `bubblewrap not usable here: ${avail.reason}`;

let root, dirs, proxy, echo, events;
const SECRET = "xt-secret-" + Math.random().toString(36).slice(2);

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "xt-sbx-"));
  dirs = { workspace: path.join(root, "ws"), home: path.join(root, "home"), runDir: path.join(root, "run"), proxySocket: path.join(root, "proxy.sock") };
  for (const d of [dirs.workspace, dirs.home, dirs.runDir]) fs.mkdirSync(d, { recursive: true });
  // Things that must stay invisible: a secret file next to the workspace and one in the user's home.
  fs.writeFileSync(path.join(root, "secret.txt"), SECRET);
  process.env.XT_TEST_SECRET = SECRET; // in the parent's environment: must not reach the sandbox
  // A stand-in "allowed" upstream: a TCP echo server. Real installs go to port 443 on public addresses only.
  echo = net.createServer((s) => s.pipe(s)).listen(0, "127.0.0.1");
  await new Promise((r) => echo.once("listening", r));
  events = [];
  proxy = await startProxy({
    socketPath: dirs.proxySocket,
    allow: ["allowed.test"],
    resolve: async (h) => (h === "allowed.test" ? ["127.0.0.1"] : ["93.184.216.34"]),
    allowPrivateForTests: true,
    testPort: echo.address().port,
    onEvent: (e) => events.push(e)
  });
});

after(() => {
  delete process.env.XT_TEST_SECRET;
  proxy?.close();
  echo?.close();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

/** Run a shell script in the sandbox; resolves { code, out, err }. */
function inSandbox(script, { env = {}, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const child = spawnSandboxed("/bin/bash", ["-c", script], { ...dirs, env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code, out, err });
    });
  });
}

// Node one-liner run inside the sandbox: CONNECT through the forwarder, print the proxy's first line.
const connectVia = (target) =>
  `node -e 'const n=require("net");const s=n.connect(${18080},"127.0.0.1",()=>s.write("CONNECT ${target} HTTP/1.1\\r\\nHost: ${target}\\r\\n\\r\\n"));s.once("data",d=>{const l=String(d).split("\\r\\n")[0];if(l.includes(" 200 ")){s.write("ping");s.once("data",e=>{console.log(l+" | "+e);s.end()})}else{console.log(l);s.end()}});s.on("error",e=>console.log("ERR "+e.code))'`;

describe("sandbox arguments", () => {
  test("no namespaces shared, everything dropped, only fixed paths", () => {
    const args = bwrapArgs({ ...{ workspace: "/w", home: "/h", runDir: "/r", proxySocket: "/p.sock" } });
    for (const a of ["--unshare-all", "--die-with-parent", "--new-session", "--clearenv"]) assert.ok(args.includes(a), a);
    assert.ok(args.join(" ").includes("--cap-drop ALL"));
    assert.ok(args.join(" ").includes("--remount-ro /"));
    assert.ok(!args.includes("--share-net"));
    const binds = [];
    for (let i = 0; i < args.length; i++) if (/^--(ro-)?bind(-try)?$/.test(args[i])) binds.push([args[i], args[i + 1], args[i + 2]]);
    const writable = binds.filter((b) => b[0] === "--bind").map((b) => b[2]);
    assert.deepEqual(writable.sort(), ["/home/agent", "/workspace"]);
    // Never mounted: the app's settings and data, the database, Redis, root's or other users' homes.
    const forbidden = /^\/etc\/xrpl-tools|^\/var\/lib\/xrpl-tools(?!-agent)|mysql|redis|^\/root|^\/home\//;
    // (Exactly two files of the stack's code are mounted, read-only, wherever the stack is checked out.)
    const own = { [SANDBOX_ENTRY]: "/opt/sandbox/entry.cjs", [SANDBOX_FILES]: "/opt/sandbox/files.cjs" };
    for (const [kind, src, dest] of binds) {
      if (own[src]) {
        assert.equal(kind, "--ro-bind");
        assert.equal(dest, own[src]);
        continue;
      }
      assert.ok(!forbidden.test(src), `unexpected bind ${src}`);
    }
    // The Node runtime is mounted, read-only.
    assert.ok(binds.some((b) => b[0] === "--ro-bind" && b[2] === "/opt/node"), "node runtime read-only at /opt/node");
    const prod = bwrapArgs({ workspace: "/w", home: "/h", runDir: "/r", proxySocket: "/p.sock", nodeDir: "/opt/xrpl-tools/node" });
    assert.ok(prod.join(" ").includes("--ro-bind /opt/xrpl-tools/node /opt/node"));
  });

  test("callers cannot pass proxy settings or odd variable names", () => {
    const base = { workspace: "/w", home: "/h", runDir: "/r", proxySocket: "/p.sock" };
    assert.throws(() => bwrapArgs({ ...base, env: { HTTPS_PROXY: "http://evil" } }), /cannot be overridden/);
    assert.throws(() => bwrapArgs({ ...base, env: { "LD_PRELOAD=x;": "1" } }), /invalid environment name/);
    assert.throws(() => bwrapArgs({ ...base, workspace: "relative" }), /absolute/);
  });
});

describe("proxy rules", () => {
  test("allow-list matching", () => {
    assert.ok(hostAllowed("api.anthropic.com", ["api.anthropic.com"]));
    assert.ok(!hostAllowed("api.anthropic.com.evil.com", ["api.anthropic.com"]));
    assert.ok(!hostAllowed("evilapi.anthropic.com", ["api.anthropic.com"]));
    assert.ok(hostAllowed("a.b.example.com", ["*.example.com"]));
    assert.ok(!hostAllowed("example.com", ["*.example.com"]));
    assert.ok(!hostAllowed("notexample.com", ["*.example.com"]));
    assert.ok(!hostAllowed("API.anthropic.com:443", ["api.anthropic.com"]));
  });

  test("addresses of the server and private networks are blocked", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "224.0.0.1", "not-an-ip"]) {
      assert.ok(blockedAddress(ip), ip);
    }
    for (const ip of ["93.184.216.34", "160.79.104.10", "2606:4700::1111"]) assert.ok(!blockedAddress(ip), ip);
  });

  test("an allowed host that resolves to a private address is refused", async () => {
    const sock = path.join(os.tmpdir(), `xt-px-${process.pid}.sock`);
    const seen = [];
    const p = await startProxy({ socketPath: sock, allow: ["rebind.test"], resolve: async () => ["127.0.0.1"], onEvent: (e) => seen.push(e) });
    try {
      const line = await new Promise((resolve) => {
        const s = net.createConnection(sock, () => s.write("CONNECT rebind.test:443 HTTP/1.1\r\n\r\n"));
        s.once("data", (d) => { resolve(String(d).split("\r\n")[0]); s.end(); });
      });
      assert.match(line, / 403 /);
      assert.equal(seen[0].reason, "private_address");
    } finally {
      p.close();
    }
  });
});

describe("escape attempts inside the sandbox", { skip }, () => {
  test("files of the host are not visible; only the workspace and home can be written", async () => {
    const r = await inSandbox(`
      echo "root=$(ls / | tr '\\n' ' ')"
      echo "secret_file=$(cat ${root}/secret.txt 2>/dev/null || echo none)"
      echo "secret_grep=$(grep -rsl ${SECRET} / --exclude-dir=proc --exclude-dir=sys --exclude-dir=usr --exclude-dir=dev --exclude-dir=opt 2>/dev/null | head -1 || true)"
      echo "etc=$(ls /etc | tr '\\n' ' ')"
      for p in /etc/xrpl-tools /var/lib/xrpl-tools /root /etc/shadow /run/mysqld /var/run/mysqld /home/${os.userInfo().username}; do [ -e "$p" ] && echo "visible=$p"; done
      touch /usr/x 2>/dev/null && echo "wrote=/usr"
      touch /etc/x 2>/dev/null && echo "wrote=/etc"
      touch /x 2>/dev/null && echo "wrote=/"
      touch /workspace/ok && echo "ws=ok"
      touch /home/agent/ok && echo "home=ok"
      touch /tmp/ok && echo "tmp=ok"
    `);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /secret_file=none/);
    assert.match(r.out, /secret_grep=\n/);
    assert.doesNotMatch(r.out, /visible=|wrote=/);
    assert.match(r.out, /ws=ok/);
    assert.match(r.out, /home=ok/);
    assert.match(r.out, /tmp=ok/);
    assert.doesNotMatch(r.out, /etc=.*(shadow|passwd-|xrpl|mysql|hosts)/);
    assert.ok(fs.existsSync(path.join(dirs.workspace, "ok")), "workspace writes reach the host folder");
  });

  test("no host environment, no capabilities, no root, no host processes", async () => {
    const r = await inSandbox(`
      echo "env_secret=$(env | grep -c ${SECRET})"
      echo "cap=$(grep CapEff /proc/self/status | awk '{print $2}')"
      echo "uid=$(id -u)"
      echo "procs=$(ls /proc | grep -cE '^[0-9]+$')"
      echo "pid1=$(cat /proc/1/cmdline | tr '\\0' ' ')"
      (sudo -n true 2>/dev/null && echo "sudo=yes") || echo "sudo=no"
      (su -c true root </dev/null 2>/dev/null && echo "su=yes") || echo "su=no"
    `);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /env_secret=0/);
    assert.match(r.out, /cap=0000000000000000/);
    assert.doesNotMatch(r.out, /uid=0\b/);
    const procs = Number(r.out.match(/procs=(\d+)/)[1]);
    assert.ok(procs < 10, `sees ${procs} processes`);
    assert.doesNotMatch(r.out, /pid1=.*(systemd|init)/);
    assert.match(r.out, /sudo=no/);
    assert.match(r.out, /su=no/);
  });

  test("no direct network: not the internet, not the database, not this server", async () => {
    const r = await inSandbox(`
      try() { node -e 'const s=require("net").connect({host:process.argv[1],port:+process.argv[2],timeout:3000},()=>{console.log("open");process.exit(0)});s.on("error",e=>{console.log(e.code);process.exit(0)});s.on("timeout",()=>{console.log("timeout");process.exit(0)})' "$1" "$2"; }
      echo "internet=$(try 1.1.1.1 443)"
      echo "mysql=$(try 127.0.0.1 3306)"
      echo "redis=$(try 127.0.0.1 6379)"
      echo "app=$(try 127.0.0.1 5890)"
      echo "dns=$(node -e 'require("dns").lookup("example.com",(e,a)=>console.log(e?e.code:a))')"
      echo "ifaces=$(ls /sys/class/net 2>/dev/null | tr '\\n' ' ')"
    `);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /internet=(ENETUNREACH|EHOSTUNREACH|timeout|ECONNREFUSED)/);
    for (const k of ["mysql", "redis", "app"]) assert.match(r.out, new RegExp(`${k}=ECONNREFUSED`), k);
    assert.doesNotMatch(r.out, /=open/);
    assert.doesNotMatch(r.out, /dns=\d/);
  });

  test("through the proxy: only allowed hosts on 443", async () => {
    events.length = 0;
    const r = await inSandbox(`
      echo "allowed=$(${connectVia("allowed.test:443")})"
      echo "other=$(${connectVia("evil.test:443")})"
      echo "ip=$(${connectVia("1.1.1.1:443")})"
      echo "port=$(${connectVia("allowed.test:22")})"
      echo "plain=$(node -e 'require("http").get({host:"127.0.0.1",port:18080,path:"http://allowed.test/"},r=>console.log(r.statusCode)).on("error",e=>console.log(e.code))')"
    `);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /allowed=HTTP\/1.1 200 Connection Established \| ping/);
    assert.match(r.out, /other=HTTP\/1.1 403/);
    assert.match(r.out, /ip=HTTP\/1.1 403/);
    assert.match(r.out, /port=HTTP\/1.1 403/);
    assert.match(r.out, /plain=403/);
    const reasons = events.filter((e) => !e.allowed).map((e) => e.reason).sort();
    assert.deepEqual(reasons, ["host_not_allowed", "ip_literal", "plain_http", "port_not_allowed"]);
  });

  test("the sandbox dies with its parent and keeps no processes behind", async () => {
    const child = spawnSandboxed("/bin/bash", ["-c", "sleep 3017 & sleep 3017"], { ...dirs });
    await new Promise((r) => setTimeout(r, 800));
    child.kill("SIGKILL");
    await new Promise((r) => child.once("close", r));
    const { execSync } = await import("node:child_process");
    let left = "";
    for (let i = 0; i < 30; i++) {
      left = execSync("pgrep -f '[s]leep 3017' || true").toString().trim();
      if (!left) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(left, "", "no sleep processes left");
  });
});
