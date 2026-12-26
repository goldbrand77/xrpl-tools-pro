// The cookies of this stack, in one place: the Privacy Policy and the cookie panel list them, and visitors are asked again
// when the list changes. Today all of them are necessary. A cookie of another group may only be set while
// allowed(answer, group) is true, everything has to work without it, and it must be deleted when the visitor withdraws.
import crypto from "node:crypto";

export const NOTICE_COOKIE = "xt_cookies";
const days = (n) => (n === 1 ? "1 day" : `${n} days`);

export const COOKIE_GROUPS = Object.freeze([
  { id: "necessary", title: "Necessary", text: "For your login and for security. The site does not work without them." },
  { id: "performance", title: "Performance", text: "Would count visits to improve the site." },
  { id: "functional", title: "Functional", text: "Would remember extras, such as display options." },
  { id: "advertising", title: "Advertising", text: "Would be used to show ads that match your interests." }
]);

export const COOKIES = Object.freeze([
  { name: "xt_session", group: "necessary", purpose: "Keeps you logged in", lasts: (s) => days(Number(s["session.ttl_days"]) || 7) + ", or until you log out" },
  { name: "xt_csrf", group: "necessary", purpose: "Protects forms against requests from other sites", lasts: () => days(7) },
  { name: "xt_connect", group: "necessary", purpose: "Links a login request to your browser", lasts: () => "1 hour" },
  { name: "xt_onboarding", group: "necessary", purpose: "Remembers the steps while you create a wallet", lasts: () => "1 hour" },
  { name: "xt_social", group: "necessary", purpose: "Links a sign-in with X or Google to your browser", lasts: () => "10 minutes" },
  { name: "xt_setup", group: "necessary", purpose: "Installation of the site, only for the operator", lasts: () => "30 minutes" },
  { name: NOTICE_COOKIE, group: "necessary", purpose: "Remembers your choice about cookies", lasts: () => "12 months" }
]);

export const COOKIES_VERSION = crypto.createHash("sha256").update(COOKIES.map((c) => `${c.name}:${c.group}:${c.purpose}`).join("|")).digest("hex").slice(0, 8);

/** The answer in the cookie: "<version>.<group>.<group>". Null: not answered, or answered for an older list. */
export function readAnswer(value) {
  const [version, ...groups] = String(value || "").split(".");
  return version === COOKIES_VERSION ? groups.filter((g) => COOKIE_GROUPS.some((x) => x.id === g)) : null;
}

export const allowed = (value, group) => group === "necessary" || Boolean(readAnswer(value)?.includes(group));

/** What the panel shows, or null while it is switched off. */
export function cookiePanel(s, value) {
  if (!s["legal.cookie_notice"]) return null;
  return {
    version: COOKIES_VERSION,
    ask: readAnswer(value) === null,
    others: COOKIES.some((c) => c.group !== "necessary"),
    groups: COOKIE_GROUPS.map((g) => ({ ...g, fixed: g.id === "necessary", on: allowed(value, g.id), cookies: COOKIES.filter((c) => c.group === g.id).map((c) => ({ ...c, lasts: c.lasts(s) })) }))
  };
}

export const cookieTable = (s) => ["| Name | What it does | How long |", "| --- | --- | --- |", ...COOKIES.map((c) => `| \`${c.name}\` | ${c.purpose} | ${c.lasts(s)} |`)].join("\n");
