// The admin menu: one list for sidebar, phone menu and search.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import xrpl from "xrpl";
import { adminIndex, adminNav, adminPlace } from "../src/admin/nav.js";
import { DEFINITIONS, GROUPS } from "../src/config/settings.js";
import { BUILTIN_MODULES } from "../src/modules/builtin.js";
import { resetDatabase, newAgent, loginAs, teardown, adminWallet } from "./helpers/setup.js";

let admin;
before(async () => { await resetDatabase(); admin = await newAgent(); await loginAs(admin, adminWallet.classicAddress); });
after(teardown);

test("modules bring their entries only while active; every settings group is in the menu", () => {
  const off = adminNav({ path: "/admin" });
  assert.deepEqual(off.map((s) => s.id), ["start", "website", "system", "settings"]);
  assert.deepEqual(off[1].items.map((i) => [i.label, i.href]), [["Design", "/admin/website"]], "design needs no module");
  assert.equal(off.at(-1).items.length, GROUPS.filter((g) => !g.module).length);
  const on = adminNav({ path: "/admin/builder", enabled: () => true });
  assert.deepEqual(on.find((s) => s.title === "Website").items.map((i) => i.href), ["/admin/builder", "/admin/pages", "/admin/website"]);
  assert.equal(on.at(-1).items.length, GROUPS.length);
  for (const m of BUILTIN_MODULES) assert.ok(m.nav?.section && m.nav.items.length, `${m.id} has menu entries`);
});

test("exactly one section is active, and the place has a name", () => {
  for (const [path, place] of [["/admin", "Overview"], ["/admin/", "Overview"], ["/admin/messages/7", "Messages"], ["/admin/modules/coding-agent", "Modules"], ["/admin/settings", "Settings"], ["/admin/settings/general", "General"], ["/admin/settings/xaman", "Xaman"], ["/admin/website", "Design and menu"]]) {
    const nav = adminNav({ path, enabled: () => true });
    assert.equal(nav.filter((s) => s.active).length, 1, path);
    assert.equal(adminPlace(nav), place);
  }
  assert.equal(adminNav({ path: "/account" }).filter((s) => s.active).length, 0);
});

test("the search knows every setting by name, and nothing of inactive modules", () => {
  assert.equal(adminIndex(() => true).filter((e) => e.href.includes("#f-")).length, DEFINITIONS.length);
  assert.ok(!JSON.stringify(adminIndex(() => false)).includes("agent."));
});

test("admins only; every setting the search leads to exists on the page", async () => {
  const list = (await admin.get("/admin/nav.json").expect(200)).body;
  const pages = new Map();
  for (const e of list.filter((x) => x.href.startsWith("/admin/settings/"))) {
    const [path, id] = e.href.split("#");
    if (!pages.has(path)) pages.set(path, (await admin.get(path).expect(200)).text);
    if (id) assert.ok(pages.get(path).includes(`id="${id}"`), e.href);
    else assert.match(pages.get(path), new RegExp(`<h1>${e.label}</h1>`), e.href);
  }
  assert.ok(pages.size > 8);
  const user = await newAgent();
  await loginAs(user, xrpl.Wallet.generate().classicAddress);
  await user.get("/admin/nav.json").expect(403);
  assert.doesNotMatch((await user.get("/account")).text, /class="an"|mm-admin|admin-nav\.js/);
});
