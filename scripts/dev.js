// Development server with reload: `npm run dev`.
// Restarts src/server.js when a file under src/ or .env changes. It polls (once a second) instead of
// relying on file watchers: `node --watch` fails silently when the system is out of inotify watches
// (ENOSPC, common next to an IDE), and then the app quietly keeps running old code.
// Views need no restart: EJS reads templates on every request outside production.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WATCH = [path.join(ROOT, "src"), path.join(ROOT, ".env")];
const POLL_MS = 1000;
const STOP_TIMEOUT_MS = 8000;

function snapshot() {
  const parts = [];
  const walk = (p) => {
    let st;
    try { st = fs.statSync(p); } catch { return; }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p).sort()) walk(path.join(p, name));
    } else {
      parts.push(`${p}:${st.size}:${st.mtimeMs}`);
    }
  };
  WATCH.forEach(walk);
  return parts.join("|");
}

let child = null;
let stopping = false;

function start() {
  child = spawn(process.execPath, ["--dns-result-order=ipv4first", "src/server.js"], { cwd: ROOT, stdio: "inherit" });
  child.on("exit", (code, signal) => {
    if (!stopping && !restarting) console.log(`[dev] server exited (${signal || code}); waiting for a change to restart`);
    child = null;
  });
}

let restarting = false;
async function restart() {
  restarting = true;
  console.log("[dev] change detected, restarting…");
  if (child) {
    const c = child;
    const exited = new Promise((resolve) => c.once("exit", resolve));
    c.kill("SIGTERM");
    const timer = setTimeout(() => c.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  }
  start();
  restarting = false;
}

let last = snapshot();
setInterval(() => {
  if (restarting || stopping) return;
  const now = snapshot();
  if (now !== last) {
    last = now;
    restart();
  }
}, POLL_MS);

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopping = true;
    if (!child) process.exit(0);
    child.once("exit", () => process.exit(0));
    child.kill(sig);
  });
}

start();
