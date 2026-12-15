// A-201: run a command inside a bubblewrap sandbox.
//
// What the sandboxed process can see and do:
// - /usr read-only (system programs and libraries), the agent tools folder read-only;
// - its draft workspace (read-write) at /workspace and its own home (read-write) at /home/agent;
// - nothing else of the host: no /etc/xrpl-tools, no /var/lib/xrpl-tools, no database or Redis sockets,
//   no other users' files, no host processes (own PID namespace), no capabilities;
// - no network of its own (own network namespace). The only ways out are two unix sockets, reached through a
//   small forwarder on 127.0.0.1 inside the sandbox: the gateway to the AI provider (gateway.js, adds the API
//   key outside the sandbox) and the allow-list proxy (proxy.js, refuses everything by default).
// Resource limits (CPU, memory, tasks) come from the agent's systemd service; the run time limit from the runner.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SANDBOX_ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), "sandbox-entry.cjs");
export const SANDBOX_FILES = path.join(path.dirname(SANDBOX_ENTRY), "sandbox-files.cjs");
export const PROXY_PORT = 18080; // inside the sandbox only: its own network namespace
export const GATEWAY_PORT = 18081;
export const BWRAP = process.env.XT_BWRAP || "/usr/bin/bwrap";
// The Node runtime the agent tools run on: the stack's own (/opt/xrpl-tools/node), read-only at /opt/node.
export const NODE_DIR = process.env.NODE_DIR || path.dirname(path.dirname(process.execPath));

// Host paths inside /etc that programs need to work (TLS roots, time zone). Nothing with secrets.
const ETC_READONLY = ["/etc/ssl", "/etc/ca-certificates", "/etc/alternatives", "/etc/localtime", "/etc/mime.types"];
// Environment variables the caller may pass into the sandbox. Everything else is dropped (--clearenv).
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/** passwd/group files for the sandbox user, so tools like git know a name. Written into the run folder. */
function writeIdentity(runDir) {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  fs.writeFileSync(path.join(runDir, "passwd"), `agent:x:${uid}:${gid}:XRPL Tools agent:/home/agent:/bin/sh\n`);
  fs.writeFileSync(path.join(runDir, "group"), `agent:x:${gid}:\n`);
}

/**
 * bwrap argument list (pure; tested). Paths are host paths.
 * @param {{ workspace: string, home: string, runDir: string, proxySocket: string, gatewaySocket?: string, toolsDir?: string, nodeDir?: string, env?: Record<string,string> }} o
 */
export function bwrapArgs(o) {
  for (const k of ["workspace", "home", "runDir", "proxySocket"]) {
    if (!o[k] || !path.isAbsolute(o[k])) throw new Error(`sandbox: ${k} must be an absolute path`);
  }
  const args = [
    "--unshare-all", // user, ipc, pid, net, uts, cgroup namespaces
    "--die-with-parent",
    "--new-session", // no terminal injection into the parent (TIOCSTI)
    "--cap-drop", "ALL",
    "--clearenv",
    "--hostname", "sandbox",
    "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/sbin", "/sbin",
    "--symlink", "usr/lib", "/lib",
    "--symlink", "usr/lib64", "/lib64",
    "--proc", "/proc",
    "--dev", "/dev",
    "--tmpfs", "/tmp",
    "--dir", "/etc"
  ];
  for (const p of ETC_READONLY) args.push("--ro-bind-try", p, p);
  args.push(
    "--ro-bind", path.join(o.runDir, "passwd"), "/etc/passwd",
    "--ro-bind", path.join(o.runDir, "group"), "/etc/group",
    "--bind", o.workspace, "/workspace",
    "--bind", o.home, "/home/agent",
    "--ro-bind", SANDBOX_ENTRY, "/opt/sandbox/entry.cjs",
    "--ro-bind", SANDBOX_FILES, "/opt/sandbox/files.cjs",
    "--ro-bind", o.nodeDir || NODE_DIR, "/opt/node",
    "--ro-bind", o.proxySocket, "/run/proxy.sock"
  );
  if (o.gatewaySocket) args.push("--ro-bind", o.gatewaySocket, "/run/gateway.sock");
  if (o.toolsDir) args.push("--ro-bind", o.toolsDir, "/opt/agent");
  const proxy = `http://127.0.0.1:${PROXY_PORT}`;
  const env = {
    HOME: "/home/agent",
    USER: "agent",
    PATH: "/opt/agent/bin:/opt/node/bin:/usr/bin:/bin",
    LANG: "C.UTF-8",
    TMPDIR: "/tmp",
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    https_proxy: proxy,
    http_proxy: proxy,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
    XT_PROXY_SOCKET: "/run/proxy.sock",
    XT_PROXY_PORT: String(PROXY_PORT),
    ...(o.gatewaySocket ? { XT_GATEWAY_SOCKET: "/run/gateway.sock", XT_GATEWAY_PORT: String(GATEWAY_PORT) } : {})
  };
  for (const [k, v] of Object.entries(o.env || {})) {
    if (!ENV_NAME.test(k)) throw new Error(`sandbox: invalid environment name ${k}`);
    if (k.startsWith("XT_") || /PROXY$/i.test(k)) throw new Error(`sandbox: ${k} cannot be overridden`);
    env[k] = String(v);
  }
  for (const [k, v] of Object.entries(env)) args.push("--setenv", k, v);
  // The sandbox root (and /etc in it) read-only: only /workspace, /home/agent and /tmp can be written.
  args.push("--remount-ro", "/", "--chdir", "/workspace");
  return args;
}

/** True when bwrap exists and may create the namespaces it needs on this host. */
export function sandboxAvailable() {
  try {
    const r = spawnSync(BWRAP, ["--unshare-all", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "/usr/bin/true"], { timeout: 10000 });
    return r.status === 0 ? { ok: true } : { ok: false, reason: String(r.stderr || r.error?.message || `exit ${r.status}`).trim() };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * Start a command in the sandbox. Returns the child process (stdio: pipes).
 * The command runs through the in-sandbox entry, which starts the proxy forwarder first.
 */
export function spawnSandboxed(command, commandArgs, o) {
  fs.mkdirSync(o.runDir, { recursive: true, mode: 0o700 });
  writeIdentity(o.runDir);
  const args = [...bwrapArgs(o), "--", "/opt/node/bin/node", "/opt/sandbox/entry.cjs", command, ...commandArgs];
  return spawn(BWRAP, args, { stdio: ["pipe", "pipe", "pipe"], env: {} });
}
