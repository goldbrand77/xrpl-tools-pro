// SSH for the installer (ssh2). Password or key, only in memory. The server's host key is shown to the user
// once as an OpenSSH-style fingerprint (SHA256:…) and remembered; a changed key is refused.
"use strict";
const crypto = require("node:crypto");
const { Client } = require("ssh2");

const fingerprint = (key) => `SHA256:${crypto.createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

class HostKeyError extends Error {
  constructor(code, fp, known) {
    super(code === "HOST_KEY_CHANGED"
      ? "The server's key changed since the last time. This can mean someone is between you and the server. If you reinstalled the server, remove it from the saved servers first."
      : "Confirm the server's fingerprint first.");
    this.code = code;
    this.fingerprint = fp;
    this.known = known || null;
  }
}

/** One SSH connection. opts: host, port, username, password | privateKey (+ passphrase), knownFingerprint, trustFingerprint */
class Session {
  constructor(opts) {
    this.opts = opts;
    this.client = null;
    this.fingerprint = null;
  }

  connect() {
    const o = this.opts;
    return new Promise((resolve, reject) => {
      const c = new Client();
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) { c.end(); return reject(err); }
        this.client = c;
        resolve(this);
      };
      let keyProblem = null;
      c.on("ready", () => done());
      c.on("error", (err) => done(keyProblem || friendly(err)));
      c.on("close", () => { if (this.client === c) this.client = null; });
      c.connect({
        host: o.host,
        port: o.port || 22,
        username: o.username,
        password: o.password || undefined,
        privateKey: o.privateKey || undefined,
        passphrase: o.passphrase || undefined,
        readyTimeout: 20000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
        tryKeyboard: !!o.password,
        hostVerifier: (key) => {
          const fp = fingerprint(key);
          this.fingerprint = fp;
          if (o.knownFingerprint && o.knownFingerprint !== fp) { keyProblem = new HostKeyError("HOST_KEY_CHANGED", fp, o.knownFingerprint); return false; }
          if (o.knownFingerprint === fp || o.trustFingerprint === fp) return true;
          keyProblem = new HostKeyError("HOST_KEY_UNKNOWN", fp);
          return false;
        }
      });
      // keyboard-interactive: answer the password prompt (many servers ask this way).
      c.on("keyboard-interactive", (name, instr, lang, prompts, finish) => finish(prompts.map(() => o.password || "")));
    });
  }

  get connected() { return !!this.client; }

  /** Run a command. Returns { code, stdout: Buffer, stderr: string }. stdin: Buffer or string to send. */
  exec(command, { stdin, timeoutMs = 120000 } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.client) return reject(Object.assign(new Error("not connected"), { code: "NOT_CONNECTED" }));
      this.client.exec(command, (err, stream) => {
        if (err) return reject(err);
        const out = [];
        const errOut = [];
        const timer = setTimeout(() => { stream.close(); reject(Object.assign(new Error("the server did not answer in time"), { code: "TIMEOUT" })); }, timeoutMs);
        stream.on("data", (d) => out.push(d));
        stream.stderr.on("data", (d) => errOut.push(d));
        stream.on("close", (code) => {
          clearTimeout(timer);
          resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: Buffer.concat(errOut).toString("utf8") });
        });
        if (stdin !== undefined) stream.end(stdin);
        else stream.end();
      });
    });
  }

  end() {
    try { this.client?.end(); } catch {}
    this.client = null;
  }
}

function friendly(err) {
  const m = String(err?.message || err);
  let text = `Could not connect: ${m}`;
  if (/authentication methods failed|All configured authentication/i.test(m)) text = "The server refused the login. Check the user and the password or key.";
  else if (/ENOTFOUND|EAI_AGAIN/.test(m)) text = "This server address can't be found. Check the IP address or host name.";
  else if (/ECONNREFUSED/.test(m)) text = "The server refused the connection. Check the SSH port (usually 22).";
  else if (/ETIMEDOUT|Timed out/i.test(m)) text = "The server did not answer. Check the address, and that the server is running.";
  else if (/Cannot parse privateKey|Encrypted private OpenSSH key/i.test(m)) text = "The key file can't be read. Is it a private key, and is the passphrase right?";
  return Object.assign(new Error(text), { code: "SSH_FAILED", cause: err });
}

module.exports = { Session, HostKeyError, fingerprint };
