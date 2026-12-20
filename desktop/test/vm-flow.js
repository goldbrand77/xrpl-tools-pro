// The Windows installer's SSH and install flow against a real server (a test VM), without the window:
// the same calls main.js makes. Used by test/vm/windows-flow-test.sh in the app repository.
//   XT_HOST XT_PORT XT_USER XT_PASSWORD XT_DOMAIN XT_EMAIL XT_INSTALL_SH XT_INSTALL_ARGS [XT_EXPECT=install|repair]
"use strict";
const fs = require("node:fs");
const { Session, HostKeyError } = require("../src/ssh");
const ins = require("../src/installer");

const env = process.env;
let failed = 0;
const check = (ok, label) => { console.log(`  ${ok ? "✔" : "✘"} ${label}`); if (!ok) failed += 1; };

(async () => {
  const login = { host: env.XT_HOST, port: Number(env.XT_PORT), username: env.XT_USER, password: env.XT_PASSWORD };

  // Unknown host key: refused until the user confirms the fingerprint.
  let fp = null;
  try { await new Session(login).connect(); check(false, "unknown host key is refused"); }
  catch (err) { fp = err.fingerprint; check(err instanceof HostKeyError && err.code === "HOST_KEY_UNKNOWN" && /^SHA256:/.test(fp), `unknown host key is refused, fingerprint ${fp}`); }
  // A changed key (a different remembered one) is refused even when confirmed.
  try { await new Session({ ...login, knownFingerprint: "SHA256:AAAA", trustFingerprint: fp }).connect(); check(false, "changed host key is refused"); }
  catch (err) { check(err.code === "HOST_KEY_CHANGED", "changed host key is refused"); }
  // Wrong password.
  try { await new Session({ ...login, password: "wrong", trustFingerprint: fp }).connect(); check(false, "wrong password is refused"); }
  catch (err) { check(/refused the login/.test(err.message), "wrong password is refused with a clear message"); }

  let ssh = await new Session({ ...login, trustFingerprint: fp }).connect();
  check(ssh.connected, "connected after confirming the fingerprint");
  const facts = await ins.readServer(ssh);
  const judged = ins.judgeFacts(facts);
  check(judged.ok && judged.sudo === "sudo", `server ok: ${facts.name}, ${facts.memMb} MB RAM, sudo user`);
  const repair = facts.installed;
  check(repair === (env.XT_EXPECT === "repair"), repair ? `existing install found (${facts.domain})` : "fresh server");

  const script = fs.readFileSync(env.XT_INSTALL_SH);
  const args = ins.installArgs({ domain: env.XT_DOMAIN, email: env.XT_EMAIL, checkin: false, repair, extra: (env.XT_INSTALL_ARGS || "").split(" ").filter(Boolean) });
  await ins.startInstall(ssh, { script, sudo: judged.sudo, args });
  // Lose the connection on purpose after a few seconds: the install must go on, follow() reconnects.
  setTimeout(() => ssh.end(), 6000);
  let steps = 0;
  let lost = 0;
  const last = await ins.follow(ssh, {
    sudo: judged.sudo,
    onLog: () => {},
    onEvent: (e) => { if (e.event === "step") { steps += 1; console.log(`    step ${e.n}: ${e.title}`); } if (e.event === "connection") lost += 1; },
    reconnect: async () => { ssh = await new Session({ ...login, knownFingerprint: fp }).connect(); return ssh; }
  });
  check(lost >= 1, "a lost connection was survived");
  check(steps >= 5, `${steps} steps followed`);
  check(last?.event === "done", `install done: ${last?.url}`);
  if (!repair) check(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(last?.setup_code || ""), "setup code received");
  if (last?.setup_code) console.log(`SETUP_CODE=${last.setup_code}`);
  if (last?.admin_exists) console.log("ADMIN_EXISTS=1");
  ssh.end();
  console.log(failed ? `vm flow: ${failed} failed` : "vm flow: all good");
  process.exit(failed ? 1 : 0);
})().catch((err) => { console.error("vm flow crashed:", err); process.exit(1); });
