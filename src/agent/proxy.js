// A-201: egress proxy for the sandbox. Listens on a unix socket (bound into the sandbox) and allows
// only HTTPS tunnels (CONNECT host:443) to hosts on the allow-list. Everything else is refused:
// plain HTTP, other ports, IP literals, hosts not on the list, and any host that resolves to a
// loopback, private, link-local or metadata address (so DNS tricks cannot reach the server itself,
// the database or the cloud metadata service). The tunnel goes to the address that was checked.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";

// Nothing by default: the AI provider is reached through gateway.js, and the agent needs no other host.
// The proxy still runs, so every attempt to reach something else is refused and logged.
export const DEFAULT_ALLOW = Object.freeze([]);

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Exact host names, or "*.example.com" for subdomains of example.com (not example.com itself). */
export function hostAllowed(host, allow) {
  const h = String(host || "").toLowerCase();
  if (!HOST_RE.test(h)) return false;
  return allow.some((rule) => {
    const r = String(rule).toLowerCase();
    return r.startsWith("*.") ? h.endsWith(r.slice(1)) && h.length > r.length - 1 : h === r;
  });
}

/** Addresses a tunnel must never reach. */
export function blockedAddress(ip) {
  const v = net.isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blockedAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s) || s.startsWith("64:ff9b:") || s.startsWith("2001:db8:");
  }
  return true;
}

/**
 * Start the proxy on a unix socket.
 * @param {{ socketPath: string, allow?: string[], onEvent?: (e: object) => void,
 *           resolve?: (host: string) => Promise<string[]>, allowPrivateForTests?: boolean }} o
 */
export function startProxy(o) {
  const allow = o.allow || DEFAULT_ALLOW;
  const onEvent = o.onEvent || (() => {});
  const resolve = o.resolve || (async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address));
  const server = http.createServer((req, res) => {
    onEvent({ type: "egress", allowed: false, host: String(req.headers.host || ""), reason: "plain_http" });
    res.writeHead(403, { "Content-Type": "text/plain" }).end("blocked by sandbox: only HTTPS to allowed hosts\n");
  });
  server.on("connect", async (req, client) => {
    const deny = (reason, host = "") => {
      onEvent({ type: "egress", allowed: false, host, reason });
      client.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n\r\nblocked by sandbox: ${reason}\n`);
    };
    client.on("error", () => {});
    const m = String(req.url || "").match(/^([^:\s]+):(\d{1,5})$/);
    if (!m) return deny("bad_target");
    const [, host, portText] = m;
    if (Number(portText) !== 443) return deny("port_not_allowed", host);
    if (net.isIP(host)) return deny("ip_literal", host);
    if (!hostAllowed(host, allow)) return deny("host_not_allowed", host);
    let addresses;
    try {
      addresses = await resolve(host);
    } catch {
      return deny("dns_failed", host);
    }
    if (!addresses.length) return deny("dns_failed", host);
    if (!o.allowPrivateForTests && addresses.some(blockedAddress)) return deny("private_address", host);
    const upstream = net.createConnection({ host: addresses[0], port: o.testPort || 443 });
    upstream.once("connect", () => {
      onEvent({ type: "egress", allowed: true, host });
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(client).pipe(upstream);
    });
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });
  try {
    fs.unlinkSync(o.socketPath);
  } catch {}
  return new Promise((resolveStart, reject) => {
    server.once("error", reject);
    server.listen(o.socketPath, () => {
      fs.chmodSync(o.socketPath, 0o600);
      resolveStart(server);
    });
  });
}
