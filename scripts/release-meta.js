// Registry hub: the release channel in releases.json. Used by `xrpl-tools release`.
//   node scripts/release-meta.js list FILE
//   node scripts/release-meta.js publish FILE vX.Y.Z --commit HASH [--channel stable|beta] [--security]
//                                     [--notes TEXT] [--min-from vX.Y.Z] [--extension-api N] [--now | --rollout-hours N]
//   node scripts/release-meta.js withdraw FILE vX.Y.Z
// A new release reaches community installs after 24 h (staged rollout) unless --now or --rollout-hours says otherwise.
import fs from "node:fs";
import path from "node:path";
import { normaliseRelease, compareVersions, ROLLOUT_DELAY_MS, VERSION_RE } from "../src/registry/releases.js";

const [cmd, file, tag, ...rest] = process.argv.slice(2);
const fail = (msg) => { console.error(msg); process.exit(1); };
const USAGE = "usage: release-meta.js list FILE | publish FILE vX.Y.Z --commit HASH [options] | withdraw FILE vX.Y.Z";
if (!file) fail(USAGE);

function read() {
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(list)) fail(`${file} must hold a list`);
  return list.map(normaliseRelease);
}

function write(list) {
  list.sort((a, b) => compareVersions(b.version, a.version));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n", { mode: 0o644 });
  fs.renameSync(tmp, file);
}

const versionOf = (t) => {
  const v = String(t || "").replace(/^v/, "");
  if (!VERSION_RE.test(v) || !String(t).startsWith("v")) fail("release tag: vX.Y.Z or vX.Y.Z-rc.N");
  return v;
};

if (cmd === "list") {
  const list = read();
  if (!list.length) console.log("(no releases)");
  const now = Date.now();
  for (const r of list) {
    const live = Date.parse(r.rollout_at) <= now ? "live" : `from ${r.rollout_at.slice(0, 16).replace("T", " ")} UTC`;
    console.log(`${r.tag.padEnd(16)} ${r.channel.padEnd(7)} ${(r.security ? "security" : "").padEnd(9)} ${r.commit.slice(0, 12)}  ${live}${r.notes ? ` — ${r.notes.split("\n")[0].slice(0, 80)}` : ""}`);
  }
} else if (cmd === "publish") {
  const version = versionOf(tag);
  const list = read();
  const old = list.find((r) => r.version === version);
  // Republishing the same release changes only the fields given here.
  const entry = old ? { ...old } : { version, tag, channel: version.includes("-rc.") ? "beta" : "stable", security: false, notes: "", extension_api: 1 };
  delete entry.commit;
  let rolloutMs = ROLLOUT_DELAY_MS;
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i], val = rest[i + 1];
    const need = () => { if (val === undefined) fail(`${flag} needs a value`); i++; return val; };
    switch (flag) {
      case "--commit": entry.commit = need().toLowerCase(); break;
      case "--channel": entry.channel = need(); if (!["stable", "beta"].includes(entry.channel)) fail("--channel: stable or beta"); break;
      case "--security": entry.security = true; break;
      case "--notes": entry.notes = need(); break;
      case "--min-from": entry.min_from = need(); break;
      case "--extension-api": entry.extension_api = Number(need()); break;
      case "--now": rolloutMs = 0; break;
      case "--rollout-hours": { const h = Number(need()); if (!Number.isFinite(h) || h < 0 || h > 720) fail("--rollout-hours: 0 to 720"); rolloutMs = h * 3600 * 1000; break; }
      default: fail(`unknown option ${flag}`);
    }
  }
  if (!entry.commit) fail("--commit HASH is required (the full git commit the tag points at)");
  const now = Date.now();
  entry.published_at = new Date(now).toISOString();
  entry.rollout_at = new Date(now + rolloutMs).toISOString();
  let rel;
  try {
    rel = normaliseRelease(entry);
  } catch (err) {
    fail(err.message);
  }
  if (old && old.commit !== rel.commit) fail(`${tag} is already published with commit ${old.commit}. A published tag never moves: release a new version.`);
  if (old) {
    // Same commit: update notes, channel or flags, keep the original dates unless the rollout was asked for again.
    rel.published_at = old.published_at;
    if (!rest.includes("--now") && !rest.includes("--rollout-hours")) rel.rollout_at = old.rollout_at;
  }
  write([...list.filter((r) => r.version !== version), rel]);
  const when = rel.rollout_at <= new Date().toISOString() ? "now" : `from ${rel.rollout_at.slice(0, 16).replace("T", " ")} UTC`;
  console.log(`${tag} (${rel.channel}${rel.security ? ", security fix" : ""}) commit ${rel.commit.slice(0, 12)}: offered to installs ${when}`);
} else if (cmd === "withdraw") {
  const version = versionOf(tag);
  const list = read();
  if (!list.some((r) => r.version === version)) fail(`${tag} is not published`);
  write(list.filter((r) => r.version !== version));
  console.log(`${tag} withdrawn: installs that did not update yet will no longer be offered it`);
} else {
  fail(USAGE);
}
