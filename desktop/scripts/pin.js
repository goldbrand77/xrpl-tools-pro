// Pin the installer to one release: node scripts/pin.js vX.Y.Z <sha256 of that release's install.sh>
// Writes src/release.json, which the installer checks the downloaded install.sh against.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const [version, sha] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+(-rc\.\d+)?$/.test(version || "") || !/^[0-9a-f]{64}$/.test(sha || "")) {
  console.error("usage: node scripts/pin.js vX.Y.Z[-rc.N] <sha256>");
  process.exit(1);
}
fs.writeFileSync(path.join(__dirname, "..", "src", "release.json"), `${JSON.stringify({ version, install_sha256: sha }, null, 2)}\n`);
console.log(`installer pinned to ${version}`);
