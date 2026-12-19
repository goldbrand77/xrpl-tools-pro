// Writes docs/SETTINGS.md from src/config/settings.js, so the reference never drifts from the code.
//   node scripts/settings-doc.js           write the file
//   node scripts/settings-doc.js --check   exit 1 when the file is out of date (used by the tests)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GROUPS, definitionsForGroup } from "../src/config/settings.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = path.join(ROOT, "docs", "SETTINGS.md");

function type(d) {
  if (d.type === "enum") return `one of ${d.options.join(", ")}`;
  if (d.type === "int") return `int ${d.min ?? ""}–${d.max ?? ""}`;
  if (d.type === "decimal") return `number ${d.min ?? ""}–${d.max ?? ""}, step ${d.step ?? "any"}`;
  if (d.type === "secret") return "secret 🔒";
  return d.type;
}
const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
const def = (d) => (d.default === "" ? "(empty)" : String(d.default));

export function render() {
  const out = [
    "# Settings reference",
    "",
    "Generated from `src/config/settings.js` by `node scripts/settings-doc.js`. Every setting is edited in the admin panel at `/admin/settings`.",
    "",
    "**How a value is chosen:** the admin panel value (stored in MySQL `app_setting`) wins. If the panel has no value, the env variable is used. If neither is set, the built-in default applies. **Reset** removes the panel value. Changes take effect within 15 seconds, without a restart. The XRPL client, Xaman SDK and WalletConnect client rebuild themselves after a change.",
    "",
    "**Secrets** (🔒) are stored AES-256-GCM-encrypted with `SETTINGS_ENC_KEY`, shown only as \"set · ends 1234\", and never returned by any API. Leaving the field empty keeps the stored value; **clear** removes it. The audit log records who changed which key and when, never the value.",
    "",
    "Bootstrap values (`PORT`, `BIND_HOST`, `PUBLIC_URL`, `MYSQL_*` incl. `MYSQL_SOCKET`, `REDIS_URL`, `SESSION_SECRET`, `SETTINGS_ENC_KEY`, `ADMIN_WALLETS`, `REGISTRY_HUB`, `REGISTRY_SIGNING_KEY`, `REPOSITORIES_DIR`, `UPDATES_DIR`, `UPDATER_STATUS_DIR`) are env-only; see [development](DEVELOPMENT.md) and [install](INSTALL.md)."
  ];
  for (const g of GROUPS) {
    out.push("", `## ${g.title}`, "", g.description, "", "| Key | Type | Default | Env fallback | Notes |", "| --- | --- | --- | --- | --- |");
    for (const d of definitionsForGroup(g.id)) {
      const notes = [d.label, d.help].filter(Boolean).join(". ").replace(/\.\./g, ".");
      out.push(`| \`${d.key}\` | ${cell(type(d))} | \`${cell(def(d))}\` | \`${d.env}\` | ${cell(notes)} |`);
    }
  }
  return out.join("\n") + "\n";
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const text = render();
  if (process.argv.includes("--check")) {
    const current = fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : "";
    if (current !== text) {
      console.error("docs/SETTINGS.md is out of date: run node scripts/settings-doc.js");
      process.exit(1);
    }
  } else {
    fs.writeFileSync(FILE, text);
    console.log(`wrote ${path.relative(ROOT, FILE)}`);
  }
}
