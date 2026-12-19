// The admin menu, in one place: the sidebar, the phone menu and the search use it.
// It stays short when the stack grows: pages sit in sections, only the section in use is open on a phone, and a module
// brings its own entries (`nav` in src/modules/builtin.js), shown only while it is active.
import { DEFINITIONS, GROUPS } from "../config/settings.js";
import { BUILTIN_MODULES } from "../modules/builtin.js";

const under = (path, href) => path === href || path.startsWith(`${href}/`);

/** Sections with their entries. `enabled(id)` says if a built-in module is active. */
export function adminNav({ path = "", enabled = () => false } = {}) {
  const sections = [
    { id: "start", title: "", items: [{ label: "Overview", href: "/admin" }, { label: "Messages", href: "/admin/messages", messages: true }] }
  ];
  for (const m of BUILTIN_MODULES) {
    if (!m.nav || !enabled(m.id)) continue;
    let s = sections.find((x) => x.title === m.nav.section);
    if (!s) sections.push((s = { id: `m-${m.id}`, title: m.nav.section, items: [] }));
    s.items.push(...m.nav.items.map((i) => ({ ...i })));
  }
  // Design and logo need no module: always in "Website", after the module pages.
  let web = sections.find((x) => x.title === "Website");
  if (!web) sections.push((web = { id: "website", title: "Website", items: [] }));
  web.items.push({ label: enabled("website-builder") ? "Design and menu" : "Design", href: "/admin/website" });
  sections.push(
    { id: "system", title: "System", items: [{ label: "Modules", href: "/admin/modules" }, { label: "Updates", href: "/admin/updates" }, { label: "Check-in", href: "/admin/checkin" }, { label: "Admins", href: "/admin/admins" }, { label: "Audit log", href: "/admin/audit" }] },
    { id: "settings", title: "Settings", items: GROUPS.filter((g) => !g.module || enabled(g.module)).map((g) => ({ label: g.title, href: `/admin/settings/${g.id}` })) }
  );
  const here = path.replace(/\/+$/, "");
  for (const s of sections) {
    for (const i of s.items) i.active = i.href === "/admin" ? here === "/admin" : under(here, i.href);
    s.active = s.items.some((i) => i.active) || (s.id === "settings" && under(here, "/admin/settings"));
  }
  return sections;
}

/** Where the admin is, for the line above the page on a phone. */
export function adminPlace(sections) {
  const s = sections.find((x) => x.active);
  return s?.items.find((i) => i.active)?.label || s?.title || "Menu";
}

/** Everything the search can find: the pages and every single setting. */
export function adminIndex(enabled) {
  const groups = new Map(GROUPS.filter((g) => !g.module || enabled(g.module)).map((g) => [g.id, g.title]));
  return [
    ...adminNav({ enabled }).flatMap((s) => s.items.map((i) => ({ label: i.label, in: s.title, href: i.href }))),
    ...DEFINITIONS.filter((f) => groups.has(f.group)).map((f) => ({ label: f.label, in: groups.get(f.group), href: `/admin/settings/${f.group}#f-${f.key}` }))
  ];
}
