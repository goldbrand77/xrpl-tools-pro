// A small module for tests: one page, one stored value, one setting, one change to sign.
import { buildPackage } from "../../src/modules/package.js";

export const manifest = (extra = {}) => ({
  id: "test-notes", name: "Test Notes", version: "1.0.0", api: 1, description: "A module for tests.",
  permissions: ["sign:offer-cancel"], nav: { label: "Notes", login: true },
  settings: [{ key: "limit", label: "Notes per page", type: "int", min: 1, max: 50, default: 10 }, { key: "greeting", label: "Greeting", type: "text", default: "Hello" }, { key: "open", label: "Open", type: "bool", default: true }],
  ...extra
});

export const files = (m = manifest(), extra = {}) => Object.fromEntries(Object.entries({
  "module.json": JSON.stringify(m),
  "package.json": JSON.stringify({ name: m.id, type: "module" }),
  "index.js": `
export function register(ctx) {
  const r = ctx.router;
  r.get("/", ctx.requireLogin, async (req, res) => ctx.render(res, "notes", { conf: await ctx.settings(), v: "${m.version}" }));
  r.post("/add", ctx.requireLogin, async (req, res) => {
    await ctx.db.query("INSERT INTO " + ctx.db.table("note") + " (body) VALUES (?)", [String(req.body.body)]);
    res.json({ ok: true, count: (await ctx.db.query("SELECT COUNT(*) AS n FROM " + ctx.db.table("note")))[0].n });
  });
  r.post("/cancel-offer", ctx.requireLogin, async (req, res) => res.json({ ok: true, ...(await ctx.requestSignature(req.owner, req.body.tx, { freesObjects: 1 })) }));
  r.get("/broken", async () => { throw new Error("test problem"); });
}`,
  "views/notes.ejs": "<%- include('partials/head', { styles: [module.base + '/assets/notes.css'] }) %><%- include('partials/header') %><main class=\"wrap\"><h1><%= conf.greeting %> v<%= v %></h1></main><%- include('partials/footer') %>",
  "public/notes.css": ".note { color: inherit; }",
  "migrations/001_note.sql": "-- Notes\nCREATE TABLE IF NOT EXISTS `mod_test_notes__note` (`id` int NOT NULL AUTO_INCREMENT, `body` varchar(200) NOT NULL, PRIMARY KEY (`id`));\n",
  ...extra
}).filter(([, v]) => v !== null).map(([k, v]) => [k, Buffer.from(v)]));

export const pack = (privateKey, m = manifest(), extra = {}) => buildPackage({ manifest: m, files: files(m, extra), privateKey });
