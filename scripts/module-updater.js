// Root side of module installs on a server, started by `xrpl-tools updater-run` when the app left a request.
// Everything it needs comes from the (root-owned) command line; the only thing read from the app is the request: an
// action word, a module id and a version (src/modules/updater.js).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageKeys } from "../src/registry/package_keys.js";
import { runModuleRequest } from "../src/modules/updater.js";
import { appHooks, run } from "../src/modules/updater_hooks.js";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i > 0 ? process.argv[i + 1] : "";
  if (!v || v.startsWith("--")) {
    console.error(`module-updater: --${name} is missing`);
    process.exit(2);
  }
  return v;
};
process.umask(0o022);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const user = arg("user");
const gid = Number(arg("gid"));
const service = arg("service");
const env = { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" };

const status = await runModuleRequest({
  paths: {
    modulesDir: arg("modules-dir"),
    requestFile: arg("request"),
    statusFile: arg("status"),
    loadedFile: arg("loaded"),
    onStatus: (file) => fs.chownSync(file, 0, gid) // the app may read it
  },
  keys: packageKeys(),
  hooks: appHooks({
    app: (args, opts) => run("runuser", ["-u", user, "--", "env", `ENV_FILE=${arg("env-file")}`, "NODE_ENV=production", process.execPath, ...args], { cwd: ROOT, env, ...opts }),
    // A few restarts within seconds (install, step back, again) are on purpose: systemd must not count them as crashes
    // and leave the site down.
    restart: async () => {
      await run("systemctl", ["reset-failed", service], { cwd: "/", env }).catch(() => {});
      await run("systemctl", ["restart", service], { cwd: "/", env });
    }
  })
});
if (status) console.log(`module ${status.id || "?"}: ${status.action || "?"} ${status.state}. ${status.message}`);
