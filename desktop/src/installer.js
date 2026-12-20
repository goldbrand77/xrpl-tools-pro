// Install logic of the Windows installer, the same steps as guided-install.sh (Mac, Ubuntu):
// read the server, check it, check the domain, copy the pinned install.sh (SHA-256 checked twice),
// start it on the server under systemd-run (a lost connection doesn't stop it), follow the log and progress.
// Works on a Session-like object: { exec(cmd, { stdin }) → { code, stdout: Buffer, stderr } }.
"use strict";
const crypto = require("node:crypto");
const dns = require("node:dns").promises;
const net = require("node:net");
const { StringDecoder } = require("node:string_decoder");

const RAW = "https://raw.githubusercontent.com/goldbrand77/xrpl-tools-pro";
const LOG = "/var/log/xrpl-tools-install.log";
const PROGRESS = "/var/log/xrpl-tools-install.jsonl";
const UNIT = "xrpl-tools-install";
const REMOTE_SH = "/tmp/xrpl-tools-install.sh";
const MARK = "@@XT-6f1c@@";

const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const HOST_RE = /^[a-z0-9.:-]{1,253}$/;
const USER_RE = /^[a-z_][a-z0-9_.-]{0,31}$/;

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
/** Quote one word for the remote shell. */
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function cleanDomain(raw) {
  let d = String(raw || "").trim().toLowerCase();
  d = d.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return d;
}

/** Check the answers of the first screens. Returns { field, error } or null. */
function checkServerInput({ host, port, username }) {
  if (!HOST_RE.test(String(host || "").trim().toLowerCase())) return { field: "host", error: "Enter the IP address or host name of your server." };
  const p = Number(port || 22);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return { field: "port", error: "The SSH port is a number, usually 22." };
  if (!USER_RE.test(String(username || ""))) return { field: "username", error: "Enter the user, usually root." };
  return null;
}

function checkSiteInput({ domain, email }, { allowLocalhost = false } = {}) {
  const d = cleanDomain(domain);
  if (!(DOMAIN_RE.test(d) || (allowLocalhost && d === "localhost"))) return { field: "domain", error: "Enter a domain such as tools.example.com." };
  if (!EMAIL_RE.test(String(email || "").trim())) return { field: "email", error: "Enter an e-mail address for the HTTPS certificate." };
  return null;
}

// --- the release ------------------------------------------------------------------------------------

/** Download install.sh of the pinned release and check it. release: { version, install_sha256 } */
async function fetchInstallScript(release, { fetchImpl = fetch } = {}) {
  if (!/^v\d+\.\d+\.\d+/.test(release?.version || "") || !/^[0-9a-f]{64}$/.test(release?.install_sha256 || "")) {
    throw Object.assign(new Error("This installer was not built by a release. Download it again from the Get this App page."), { code: "NOT_PINNED" });
  }
  let res;
  try {
    res = await fetchImpl(`${RAW}/${release.version}/install.sh`, { redirect: "follow" });
  } catch {
    throw Object.assign(new Error("Could not download XRPL TOOLS. Check the internet connection."), { code: "DOWNLOAD" });
  }
  if (!res.ok) throw Object.assign(new Error(`Could not download XRPL TOOLS ${release.version} (${res.status}).`), { code: "DOWNLOAD" });
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha256(buf) !== release.install_sha256) throw Object.assign(new Error("The downloaded install.sh does not match this release. Nothing was changed."), { code: "CHECKSUM" });
  return buf;
}

// --- the server -------------------------------------------------------------------------------------

const FACTS = `. /etc/os-release 2>/dev/null
echo "os=\${ID:-}-\${VERSION_ID:-}"
echo "name=\${PRETTY_NAME:-unknown}"
echo "arch=$(uname -m)"
echo "mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)"
echo "disk=$(df -Pm / | awk 'NR==2 {print $4}')"
echo "root=$([ "$(id -u)" = 0 ] && echo 1 || echo 0)"
echo "sudo=$(sudo -n true 2>/dev/null && echo 1 || echo 0)"
echo "installed=$( { [ -f /etc/xrpl-tools/install.conf ] || sudo -n test -f /etc/xrpl-tools/install.conf; } 2>/dev/null && echo 1 || echo 0)"
echo "domain=$( { cat /etc/xrpl-tools/install.conf 2>/dev/null || sudo -n cat /etc/xrpl-tools/install.conf 2>/dev/null; } | sed -n 's/^DOMAIN=//p' | head -1)"
echo "running=$(systemctl is-active ${UNIT} 2>/dev/null || true)"
`;

function parseFacts(text) {
  const f = {};
  for (const line of String(text).split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) f[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return {
    os: f.os || "",
    name: f.name || "unknown",
    arch: f.arch || "",
    memMb: Number(f.mem) || 0,
    diskMb: Number(f.disk) || 0,
    root: f.root === "1",
    sudo: f.sudo === "1",
    installed: f.installed === "1",
    domain: f.domain || "",
    running: f.running === "active" || f.running === "activating"
  };
}

/** Is this server fit? { ok, problems[], warnings[], sudo } */
function judgeFacts(f) {
  const problems = [];
  const warnings = [];
  if (!["ubuntu-22.04", "ubuntu-24.04"].includes(f.os)) problems.push(`The server runs ${f.name}. XRPL TOOLS needs Ubuntu 24.04 or 22.04.`);
  if (f.arch && f.arch !== "x86_64") problems.push(`The server is ${f.arch}. XRPL TOOLS needs x86_64 (Intel or AMD).`);
  if (f.diskMb < 3000) problems.push(`The server has only ${f.diskMb} MB free disk. At least 3 GB are needed.`);
  if (f.memMb && f.memMb < 900) warnings.push(`The server has only ${f.memMb} MB RAM; 2 GB are recommended.`);
  if (!f.root && !f.sudo) problems.push("This user can't use sudo without a password. Log in as root instead.");
  return { ok: problems.length === 0, problems, warnings, sudo: f.root ? "" : "sudo" };
}

async function readServer(session) {
  const r = await session.exec("bash -s", { stdin: FACTS });
  if (r.code !== 0) throw Object.assign(new Error("Could not read the server's details."), { code: "FACTS" });
  return parseFacts(r.stdout.toString("utf8"));
}

// --- the domain -------------------------------------------------------------------------------------

async function ipv4Of(name, resolver = dns) {
  if (net.isIPv4(name)) return [name];
  if (name === "localhost") return ["127.0.0.1"];
  try { return (await resolver.lookup(name, { family: 4, all: true })).map((a) => a.address); } catch { return []; }
}

/** Does the domain point to the server? { ok, serverIp, domainIps } */
async function checkDns(domain, host, resolver = dns) {
  const [serverIps, domainIps] = await Promise.all([ipv4Of(host, resolver), ipv4Of(domain, resolver)]);
  const serverIp = serverIps[0] || "";
  return { ok: !!serverIp && domainIps.includes(serverIp), serverIp, domainIps };
}

// --- install ----------------------------------------------------------------------------------------

function installArgs({ domain, email, checkin, repair, version, extra = [] }) {
  const args = repair ? ["--yes"] : ["--domain", cleanDomain(domain), "--email", String(email).trim(), "--yes"];
  if (!repair && checkin === false) args.push("--no-checkin");
  // A fresh install gets exactly the pinned release (install.sh alone would take its built-in default, which for a
  // release candidate is the final tag). A repair passes no version, so it never downgrades a newer install.
  if (!repair && version) {
    if (!/^v\d+\.\d+\.\d+(-rc\.\d+)?$/.test(version)) throw new Error("Bad release version.");
    args.push("--version", version);
  }
  return args.concat(extra);
}

/** Copy install.sh, check it on the server, start it under systemd-run. */
async function startInstall(session, { script, sudo, args }) {
  const S = sudo ? "sudo " : "";
  let r = await session.exec(`cat > ${REMOTE_SH}`, { stdin: script });
  if (r.code !== 0) throw Object.assign(new Error("Could not copy the installer to the server."), { code: "UPLOAD" });
  r = await session.exec(`sha256sum ${REMOTE_SH} | cut -d' ' -f1`);
  if (r.stdout.toString().trim() !== sha256(script)) throw Object.assign(new Error("The installer arrived damaged on the server. Try again."), { code: "UPLOAD" });
  const cmd = `${S}rm -f ${LOG} ${PROGRESS}; ${S}systemd-run --unit=${UNIT} --collect --quiet -p StandardOutput=file:${LOG} -p StandardError=file:${LOG} bash ${REMOTE_SH} ${args.map(q).join(" ")} --progress-file ${PROGRESS}`;
  r = await session.exec(cmd);
  if (r.code !== 0) throw Object.assign(new Error(`Could not start the install on the server. ${r.stderr.trim()}`.trim()), { code: "START" });
}

function parseProgress(text) {
  const events = [];
  for (const line of String(text).split("\n")) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line)); } catch {}
  }
  return events;
}

/** One look at the running install: new log bytes, new progress lines, still running? */
async function poll(session, { sudo, logOffset, progressLine }) {
  const S = sudo ? "sudo " : "";
  const cmd = `${S}tail -c +${logOffset + 1} ${LOG} 2>/dev/null; echo '${MARK}'; ${S}tail -n +${progressLine + 1} ${PROGRESS} 2>/dev/null; echo '${MARK}'; systemctl is-active ${UNIT} 2>/dev/null || true`;
  const r = await session.exec(cmd);
  const buf = r.stdout;
  const mark = Buffer.from(`${MARK}\n`);
  const a = buf.indexOf(mark);
  const b = a < 0 ? -1 : buf.indexOf(mark, a + mark.length);
  if (a < 0 || b < 0) throw Object.assign(new Error("unexpected answer from the server"), { code: "POLL" });
  const log = buf.subarray(0, a);
  let progressText = buf.subarray(a + mark.length, b).toString("utf8");
  if (progressText.endsWith("\n") === false && progressText.includes("\n")) progressText = progressText.slice(0, progressText.lastIndexOf("\n") + 1); // half-written line: next time
  else if (!progressText.endsWith("\n")) progressText = "";
  const state = buf.subarray(b + mark.length).toString("utf8").trim();
  const lines = progressText ? progressText.split("\n").filter((l) => l.trim()).length : 0;
  return {
    log, // Buffer: the caller decodes it (a character can be split between two looks)
    logOffset: logOffset + log.length,
    events: parseProgress(progressText),
    progressLine: progressLine + lines,
    running: state === "active" || state === "activating"
  };
}

/**
 * Follow the install until it ends. hooks: onLog(text), onEvent(event), reconnect() → Promise of a new session
 * (after a lost connection), sleep(ms). Returns the last event (done or failed) or null.
 */
async function follow(session, { sudo, onLog = () => {}, onEvent = () => {}, reconnect, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), intervalMs = 2000, maxFailures = 40 }) {
  let logOffset = 0;
  let progressLine = 0;
  let last = null;
  let failures = 0;
  const text = new StringDecoder("utf8");
  for (;;) {
    let p;
    try {
      p = await poll(session, { sudo, logOffset, progressLine });
      failures = 0;
    } catch (err) {
      failures += 1;
      if (failures > maxFailures) throw Object.assign(new Error("The connection to the server is lost. The install may still be running: open the installer again to follow it."), { code: "LOST" });
      onEvent({ event: "connection", state: "lost" });
      await sleep(5000);
      try { if (reconnect) session = (await reconnect()) || session; } catch {} // the new connection is used from now on
      continue;
    }
    if (p.log.length) onLog(text.write(p.log));
    for (const e of p.events) {
      if (e.event === "done" || e.event === "failed") last = e;
      onEvent(e);
    }
    logOffset = p.logOffset;
    progressLine = p.progressLine;
    if (!p.running) {
      // The unit is gone: read what is left once more.
      const rest = await poll(session, { sudo, logOffset, progressLine }).catch(() => null);
      if (rest?.log?.length) onLog(text.write(rest.log));
      for (const e of rest?.events || []) { if (e.event === "done" || e.event === "failed") last = e; onEvent(e); }
      break;
    }
    await sleep(intervalMs);
  }
  await session.exec(`${sudo ? "sudo " : ""}rm -f ${REMOTE_SH} ${PROGRESS}`).catch(() => {});
  return last;
}

module.exports = {
  RAW, LOG, PROGRESS, UNIT, REMOTE_SH,
  sha256, q, cleanDomain, checkServerInput, checkSiteInput,
  fetchInstallScript, parseFacts, judgeFacts, readServer, checkDns, installArgs, startInstall, parseProgress, poll, follow
};
