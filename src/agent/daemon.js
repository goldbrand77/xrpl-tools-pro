// The coding agent's service (Sprint 4). Runs as its own system user (xrpltools-agent), never as the app
// user or root: it cannot read the app's settings, the database or Redis. It
// - runs the gateway to the AI provider and the egress proxy that the sandbox reaches through unix sockets;
// - takes requests from the app on a unix socket, one JSON object per line, and answers in order;
// - starts the agent only inside the sandbox (runner.js, sandbox.js).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startProxy, DEFAULT_ALLOW } from "./proxy.js";
import { startGateway } from "./gateway.js";
import { sandboxAvailable } from "./sandbox.js";
import { Runner } from "./runner.js";
import { Workspace } from "./workspace.js";

export const PROTOCOL = "xrpl-tools-agent/1";
const MAX_LINE = 12 * 1024 * 1024; // an uploaded file of 8 MB as base64

export function agentPaths(env = process.env) {
  const dir = path.resolve(env.AGENT_DIR || ".dev/agent");
  const run = path.resolve(env.AGENT_RUNTIME_DIR || path.join(dir, "run"));
  return {
    dir,
    workspace: path.join(dir, "workspace"),
    previous: path.join(dir, "workspace.previous"),
    runs: path.join(dir, "runs"),
    tools: path.resolve(env.AGENT_TOOLS_DIR || ".dev/agent-tools/current"),
    control: path.join(run, "agent.sock"),
    proxy: path.join(run, "proxy.sock"),
    gateway: path.join(run, "gateway.sock")
  };
}

/** Handle one request object. Returns the answer object. */
export async function handle(req, ctx) {
  switch (req?.op) {
    case "ping":
      return { ok: true, protocol: PROTOCOL, sandbox: ctx.sandbox, allow: ctx.allow, ...ctx.runner.status() };
    case "run":
      return { ok: true, ...ctx.runner.start(req) };
    case "stop":
      return { ok: ctx.runner.stop(String(req.id || "")) };
    case "renew":
      return { ok: ctx.runner.renew(String(req.id || ""), req.api_key) };
    case "runs":
      return { ok: true, runs: ctx.runner.recent() };
    case "draft":
      return { ok: true, running: ctx.runner.current?.id || null, ...ctx.workspace.list() };
    case "read":
      return { ok: true, data: ctx.workspace.read(req.path) };
    case "put":
    case "remove":
    case "clear":
    case "undo":
      if (ctx.runner.current) throw new Error("the agent is working on the draft");
      ctx.workspace[req.op](req.path, req.data);
      return { ok: true };
    case "wipe": // the draft and everything about earlier tasks
      if (ctx.runner.current) throw new Error("the agent is working on the draft");
      ctx.workspace.clear();
      ctx.runner.forget();
      return { ok: true };
    default:
      return { ok: false, error: "unknown operation" };
  }
}

/** "follow": send the events of a run, first the stored ones, then live, until it is done. */
function follow(req, ctx, sock) {
  const { runner } = ctx;
  const id = String(req.id || "");
  const stored = runner.events(id, Number(req.after) || 0);
  if (!stored) return sock.write(JSON.stringify({ ok: false, error: "unknown run" }) + "\n");
  sock.write(JSON.stringify({ ok: true, id }) + "\n");
  for (const e of stored) sock.write(JSON.stringify(e) + "\n");
  if (runner.current?.id !== id) return sock.end();
  const onEvent = (e) => {
    sock.write(JSON.stringify(e) + "\n");
    if (e.type === "done") sock.end();
  };
  runner.bus.on(id, onEvent);
  sock.on("close", () => runner.bus.off(id, onEvent));
}

export async function startDaemon(env = process.env) {
  const p = agentPaths(env);
  for (const d of [p.dir, p.workspace, p.runs, path.dirname(p.control)]) fs.mkdirSync(d, { recursive: true, mode: 0o750 });
  const log = env.AGENT_QUIET ? () => {} : (o) => process.stdout.write(JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");
  const ctx = { sandbox: sandboxAvailable(), allow: [...DEFAULT_ALLOW] };
  const proxy = await startProxy({ socketPath: p.proxy, allow: ctx.allow, onEvent: log });
  // AGENT_API_UPSTREAM, AGENT_OPENAI_UPSTREAM: development and tests only (a simulated provider).
  const gateway = await startGateway({ socketPath: p.gateway, upstream: env.AGENT_API_UPSTREAM, openaiUpstream: env.AGENT_OPENAI_UPSTREAM, onEvent: log });
  ctx.workspace = new Workspace({ dir: p.workspace, previous: p.previous });
  ctx.runner = new Runner({ paths: p, workspace: ctx.workspace, toolsDir: p.tools, gateway, sandbox: ctx.sandbox, log });

  fs.rmSync(p.control, { force: true });
  const server = net.createServer((sock) => {
    let buf = "";
    let queue = Promise.resolve();
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    const answer = async (line) => {
      let req = null;
      try {
        req = JSON.parse(line);
      } catch {}
      if (req?.op === "follow") return follow(req, ctx, sock);
      let res;
      try {
        res = req ? await handle(req, ctx) : { ok: false, error: "invalid request" };
      } catch (err) {
        res = { ok: false, error: err.message };
      }
      return sock.write(JSON.stringify(res) + "\n");
    };
    sock.on("data", (chunk) => {
      buf += chunk;
      if (buf.length > MAX_LINE) return sock.destroy();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        queue = queue.then(() => answer(line)).catch(() => sock.destroy());
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p.control, resolve);
  });
  // Owner and group (the app user is a member of the agent's group) may connect.
  fs.chmodSync(p.control, 0o660);
  log({ type: "started", sandbox: ctx.sandbox.ok, reason: ctx.sandbox.reason || null, tools: ctx.runner.toolsReady() });
  const stop = () => {
    if (ctx.runner.current) ctx.runner.kill(ctx.runner.current, "interrupted");
    server.close();
    proxy.close();
    gateway.stop();
  };
  return { stop, paths: p, runner: ctx.runner };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startDaemon()
    .then((d) => {
      for (const sig of ["SIGTERM", "SIGINT"]) {
        process.on(sig, () => {
          d.stop();
          setTimeout(() => process.exit(0), 300); // let the active run write its last event
        });
      }
    })
    .catch((err) => {
      process.stderr.write(`agent service failed: ${err.message}\n`);
      process.exit(1);
    });
}
