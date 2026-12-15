// The coding agent's service (Sprint 4). Runs as its own system user (xrpltools-agent), never as the app
// user or root: it cannot read the app's settings, the database or Redis. It
// - runs the egress allow-list proxy that the sandbox reaches through a bound unix socket;
// - takes requests from the app on a unix socket (one JSON object per line) and answers per line.
// Agent runs come in A-202; this service starts them only inside the sandbox (src/agent/sandbox.js).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { startProxy, DEFAULT_ALLOW } from "./proxy.js";
import { sandboxAvailable } from "./sandbox.js";

export const PROTOCOL = "xrpl-tools-agent/1";
const MAX_LINE = 256 * 1024;

export function agentPaths(env = process.env) {
  const dir = path.resolve(env.AGENT_DIR || ".dev/agent");
  const run = path.resolve(env.AGENT_RUNTIME_DIR || path.join(dir, "run"));
  return {
    dir,
    workspace: path.join(dir, "workspace"),
    home: path.join(dir, "home"),
    runs: path.join(dir, "runs"),
    control: path.join(run, "agent.sock"),
    proxy: path.join(run, "proxy.sock")
  };
}

/** Handle one request object. Returns the answer object. */
export async function handle(req, ctx) {
  switch (req?.op) {
    case "ping":
      return { ok: true, protocol: PROTOCOL, sandbox: ctx.sandbox, allow: ctx.allow };
    default:
      return { ok: false, error: "unknown operation" };
  }
}

export async function startDaemon(env = process.env) {
  const p = agentPaths(env);
  for (const d of [p.dir, p.workspace, p.home, p.runs, path.dirname(p.control)]) fs.mkdirSync(d, { recursive: true, mode: 0o750 });
  const ctx = { sandbox: sandboxAvailable(), allow: [...DEFAULT_ALLOW] };
  const log = (o) => process.stdout.write(JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");
  const proxy = await startProxy({ socketPath: p.proxy, allow: ctx.allow, onEvent: (e) => log(e) });

  try {
    fs.unlinkSync(p.control);
  } catch {}
  const server = net.createServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", async (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) return sock.destroy();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let answer;
        try {
          answer = await handle(JSON.parse(line), ctx);
        } catch {
          answer = { ok: false, error: "invalid request" };
        }
        sock.write(JSON.stringify(answer) + "\n");
      }
    });
    sock.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(p.control, resolve));
  // Owner and group (the app user is a member of the agent's group) may connect.
  fs.chmodSync(p.control, 0o660);
  log({ type: "started", sandbox: ctx.sandbox.ok, reason: ctx.sandbox.reason || null });
  const stop = () => {
    server.close();
    proxy.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  return { server, proxy, paths: p };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startDaemon().catch((err) => {
    process.stderr.write(`agent service failed: ${err.message}\n`);
    process.exit(1);
  });
}
