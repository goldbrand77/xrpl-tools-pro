// Registry hub: list modules or create/update one (folder + module.json). Used by `xrpl-tools module`.
//   node scripts/module-meta.js list DIR
//   node scripts/module-meta.js set DIR ID [--name N] [--description D] [--status available|coming_soon|deprecated]
//                                          [--version V] [--repo https://…] [--price-xrp N | --free]
import fs from "node:fs";
import path from "node:path";
import { MODULE_ID_RE, normaliseModule } from "../src/registry/format.js";

const [cmd, dir, id, ...rest] = process.argv.slice(2);
const fail = (msg) => { console.error(msg); process.exit(1); };
if (!dir) fail("usage: module-meta.js list|set DIR [ID options]");

function readMeta(folder) {
  try { return JSON.parse(fs.readFileSync(path.join(folder, "module.json"), "utf8")); } catch { return {}; }
}

if (cmd === "list") {
  const ids = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && MODULE_ID_RE.test(e.name)).map((e) => e.name).sort() : [];
  if (!ids.length) console.log("(no modules)");
  for (const m of ids.map((i) => normaliseModule(i, readMeta(path.join(dir, i))))) {
    const price = m.pricing.type === "paid" ? `${m.pricing.xrp} XRP` : "free";
    console.log(`${m.id.padEnd(24)} ${m.status.padEnd(12)} ${price.padEnd(10)} ${m.name}${m.description ? ` — ${m.description}` : ""}`);
  }
} else if (cmd === "set") {
  if (!MODULE_ID_RE.test(String(id || ""))) fail("module id: lower case letters, digits and dashes (e.g. nft-creator)");
  const folder = path.join(dir, id);
  const meta = readMeta(folder);
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i], val = rest[i + 1];
    const need = () => { if (val === undefined) fail(`${flag} needs a value`); i++; return val; };
    switch (flag) {
      case "--name": meta.name = need(); break;
      case "--description": meta.description = need(); break;
      case "--version": meta.version = need(); break;
      case "--repo": meta.repo = need(); if (!/^https:\/\//.test(meta.repo)) fail("--repo must be an https URL"); break;
      case "--status": meta.status = need(); if (!["available", "coming_soon", "deprecated"].includes(meta.status)) fail("--status: available, coming_soon or deprecated"); break;
      case "--price-xrp": { const n = Number(need()); if (!Number.isFinite(n) || n < 0) fail("--price-xrp must be a number ≥ 0"); meta.pricing = { type: "paid", xrp: n }; break; }
      case "--free": meta.pricing = { type: "free" }; break;
      default: fail(`unknown option ${flag}`);
    }
  }
  const { id: _id, ...clean } = normaliseModule(id, meta);
  fs.mkdirSync(folder, { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(folder, "module.json"), JSON.stringify(clean, null, 2) + "\n", { mode: 0o644 });
  console.log(`${id}: ${clean.name} (${clean.status}, ${clean.pricing.type === "paid" ? `${clean.pricing.xrp} XRP` : "free"})`);
} else {
  fail("usage: module-meta.js list|set DIR [ID options]");
}
