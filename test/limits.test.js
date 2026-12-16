// Limits that protect the server: requests per network and the size of answers from other servers.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { limitKey } from "../src/middleware/security.js";
import { readText } from "../src/lib/read_text.js";
import { teardown } from "./helpers/setup.js";

test.after(teardown);

test("limits count an IPv6 network, not each of its addresses", () => {
  assert.equal(limitKey("2001:db8:1:2:3:4:5:6"), "2001:db8:1:2::/64");
  assert.equal(limitKey("2001:db8:1:2::9"), "2001:db8:1:2::/64");
  assert.equal(limitKey("2001:0DB8:1:2::"), "2001:db8:1:2::/64");
  assert.equal(limitKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(limitKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(limitKey("::1"), "0:0:0:0::/64");
  assert.equal(limitKey("::ffff:198.51.100.7"), "198.51.100.7");
  assert.equal(limitKey("198.51.100.7"), "198.51.100.7");
  assert.equal(limitKey("u42"), "u42");
});

test("an endless answer is cut off while it arrives", async () => {
  let sent = 0;
  let closed;
  const ended = new Promise((resolve) => { closed = resolve; });
  const server = http.createServer((req, res) => {
    if (req.url === "/ok") return res.end("grüezi");
    const block = Buffer.alloc(16 * 1024, 97);
    const more = () => { while (!res.destroyed) { sent += block.length; if (!res.write(block)) return res.once("drain", more); } };
    res.on("close", closed);
    return more();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(await readText(await fetch(`${base}/ok`), 100), "grüezi");
    await assert.rejects(readText(await fetch(`${base}/endless`), 100_000, "too much"), /too much/);
    await ended; // the connection is closed, not read to the end
    assert.ok(sent < 20_000_000, `${sent} bytes sent`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
