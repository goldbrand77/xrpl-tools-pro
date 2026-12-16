// The steps of a module request that need the network, the database or the app's settings: separate processes, started
// through `run(args)` (as the app's own user on a server, as the developer on localhost).
// Only Node's own modules are used here: the root updater runs this file.
import { spawn } from "node:child_process";
import { MAX_PACKAGE_BYTES } from "./package.js";

/** Run a command. Resolves with its standard output, rejects with the last line it wrote to standard error. */
export function run(cmd, args, { cwd, env, timeoutMs = 120_000, maxBytes = 64 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: timeoutMs, killSignal: "SIGKILL" });
    const out = [];
    let size = 0;
    let err = "";
    let tooMuch = false;
    p.stdout.on("data", (d) => {
      size += d.length;
      if (size > maxBytes) { tooMuch = true; p.kill("SIGKILL"); } else out.push(d);
    });
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    p.once("error", reject);
    p.once("close", (code) => {
      if (tooMuch) return reject(new Error("the answer is too large"));
      if (code === 0) return resolve(Buffer.concat(out));
      return reject(new Error(err.trim().split("\n").filter(Boolean).at(-1)?.slice(0, 250) || `${args.at(-1) || cmd} ended with ${code}`));
    });
  });
}

/** hooks for runModuleRequest(). app(args, opts): run `node <args>` in the app's folder as the app's user. */
export function appHooks({ app, restart }) {
  return {
    fetch: (id, version) => app(["--dns-result-order=ipv4first", "scripts/module-fetch.js", id, version], { maxBytes: MAX_PACKAGE_BYTES }),
    migrate: (id) => app(["src/db/migrate.js", "--module", id]),
    wipe: (id) => app(["src/db/migrate.js", "--wipe-module", id]),
    restart
  };
}
