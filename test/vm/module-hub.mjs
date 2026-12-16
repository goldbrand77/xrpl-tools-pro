// A stand-in for the module hub inside the test VM (module-scenario.sh). It signs the list with its own key and serves
// whatever lies in DIR/offer.json: { version, as }. "as": good | changed | foreign | broken | migration.
// A check-in with a valid signature is kept in DIR/checkin.json.
//   node module-hub.mjs DIR PORT       run from the installed app, so it uses the app's own signing code
//   node module-hub.mjs DIR keys       write the keys, print REGISTRY_PUBLIC_KEY= and PACKAGE_PUBLIC_KEYS=
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
const APP = process.env.APP_ROOT;
const { generateRegistryKeyPair, keyIdFor, signDocument, verifyDocument, publicKeyFromPrivate } = await import(`${APP}/src/registry/sign.js`);
const { sha256 } = await import(`${APP}/src/modules/package.js`);
const { manifest, pack } = await import("../helpers/module-fixture.js");
const [dir, what] = process.argv.slice(2);
const keyFile = path.join(dir, "keys.json");

if (what === "keys") {
  const [hub, owner, foreign] = [1, 2, 3].map(generateRegistryKeyPair);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, JSON.stringify({ hub: hub.privateKey, owner: owner.privateKey, foreign: foreign.privateKey }), { mode: 0o600 });
  console.log(`REGISTRY_PUBLIC_KEY=${hub.publicKey}\nPACKAGE_PUBLIC_KEYS=${owner.publicKey}`);
  process.exit(0);
}

const keys = JSON.parse(fs.readFileSync(keyFile, "utf8"));
function offer() {
  const { version, as } = JSON.parse(fs.readFileSync(path.join(dir, "offer.json"), "utf8"));
  const m = manifest({ version });
  const extra = as === "broken" ? { "index.js": 'export function register() { throw new Error("broken on purpose"); }\n' }
    : as === "migration" ? { "migrations/002_bad.sql": "ALTER TABLE `mod_test_notes__gone` ADD COLUMN `x` int;\n" } : {};
  const raw = pack(as === "foreign" ? keys.foreign : keys.owner, m, extra);
  // "changed": the list names the checksum of the real package, the hub hands out another one.
  return { m, raw, served: as === "changed" ? raw.replace('\\"files\\"', '\\"files\\" ') : raw };
}
http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/api/v1/installations/checkin") {
    let body = "";
    req.on("data", (d) => { body += d; });
    return req.on("end", () => {
      const { document, signature, public_key } = JSON.parse(body);
      const ok = verifyDocument(document, signature, public_key);
      if (ok) fs.writeFileSync(path.join(dir, "checkin.json"), document);
      res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" }).end(JSON.stringify({ ok }));
    });
  }
  const { m, raw, served } = offer();
  if (req.url === "/api/v1/registry/modules") {
    const document = JSON.stringify({
      format: "xrpl-tools-registry/1", hub: "http://127.0.0.1", issued_at: new Date().toISOString(),
      modules: [{ id: m.id, name: m.name, description: m.description, version: m.version, status: "available", package: { version: m.version, sha256: sha256(raw), size: raw.length, api: m.api, permissions: m.permissions, notes: "" } }]
    });
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ document, signature: signDocument(document, keys.hub), key_id: keyIdFor(publicKeyFromPrivate(keys.hub)) }));
  }
  if (req.url === `/api/v1/registry/packages/${m.id}/${m.version}`) return res.end(served);
  res.statusCode = 404;
  return res.end();
}).listen(Number(what), "127.0.0.1");
