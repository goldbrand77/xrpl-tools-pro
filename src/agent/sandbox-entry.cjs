// Runs INSIDE the sandbox (A-201). Starts the forwarder 127.0.0.1:PORT -> /run/proxy.sock (the allow-list
// proxy outside), then runs the given command and exits with its code. CommonJS on purpose: no imports
// from the core code, which is not visible in the sandbox.
"use strict";
const net = require("node:net");
const { spawn } = require("node:child_process");

const port = Number(process.env.XT_PROXY_PORT || 18080);
const sock = process.env.XT_PROXY_SOCKET || "/run/proxy.sock";
const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  process.stderr.write("sandbox-entry: no command\n");
  process.exit(2);
}

const server = net.createServer((client) => {
  const upstream = net.createConnection(sock);
  client.pipe(upstream).pipe(client);
  const close = () => { client.destroy(); upstream.destroy(); };
  client.on("error", close);
  upstream.on("error", close);
});
server.on("error", (err) => {
  process.stderr.write(`sandbox-entry: forwarder failed: ${err.message}\n`);
  process.exit(3);
});
server.listen(port, "127.0.0.1", () => {
  const child = spawn(cmd, args, { stdio: "inherit", env: process.env });
  const stop = (sig) => () => child.kill(sig);
  process.on("SIGTERM", stop("SIGTERM"));
  process.on("SIGINT", stop("SIGINT"));
  child.on("error", (err) => {
    process.stderr.write(`sandbox-entry: ${err.message}\n`);
    process.exit(127);
  });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 : 1)));
});
