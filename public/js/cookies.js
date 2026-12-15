// Cookie panel: comes up by itself for visitors from countries with a consent rule who have not answered yet, and for everyone with "Cookies" in the footer.
// Where the visitor is comes from the time zone of the device. It stays in the browser; no address is looked up.
(() => {
  const panel = document.getElementById("cookie-notice");
  if (!panel) return;
  const boxes = [...panel.querySelectorAll("input[name]")];
  const details = panel.querySelector(".cookie-details");
  const adjust = panel.querySelector('[data-cookies="adjust"]');

  // Where the law asks for consent before optional cookies. The list for people is in help/13-legal-pages.md.
  const ZONES = [
    /^(Europe|Arctic|Etc|Brazil|Mexico)\//, // EU, EEA, UK, Switzerland, Turkey; "Etc" and zones without a place say nothing: ask
    /^Atlantic\/(Azores|Canary|Faeroe|Faroe|Madeira|Reykjavik|Jan_Mayen)$/, /^Asia\/(Nicosia|Famagusta)$/, /^Africa\/Ceuta$/, // EU and EEA elsewhere
    /^America\/(Cayenne|Guadeloupe|Martinique|Marigot|St_Barthelemy)$/, /^Indian\/(Mayotte|Reunion)$/,
    /^Asia\/(Istanbul|Seoul|Shanghai|Urumqi|Chongqing|Harbin|Kashgar|Kolkata|Calcutta|Bangkok)$/, // Turkey, South Korea, China, India, Thailand
    /^Asia\/(Ho_Chi_Minh|Saigon|Jakarta|Pontianak|Makassar|Ujung_Pandang|Jayapura|Riyadh|Dubai)$/, // Vietnam, Indonesia, Saudi Arabia, UAE
    /^Africa\/(Johannesburg|Nairobi|Lagos)$/, // South Africa, Kenya, Nigeria
    /^America\/(Toronto|Montreal|Blanc-Sablon)$/, // Quebec; it shares its zone with Ontario
    /^America\/(Argentina\/.+|Buenos_Aires|Catamarca|Cordoba|Jujuy|Mendoza|Rosario)$/, // Argentina
    /^America\/(Araguaina|Bahia|Belem|Boa_Vista|Campo_Grande|Cuiaba|Eirunepe|Fortaleza|Maceio|Manaus|Noronha|Porto_Acre|Porto_Velho|Recife|Rio_Branco|Santarem|Sao_Paulo)$/, // Brazil
    /^America\/(Bahia_Banderas|Cancun|Chihuahua|Ciudad_Juarez|Ensenada|Hermosillo|Matamoros|Mazatlan|Merida|Mexico_City|Monterrey|Ojinaga|Santa_Isabel|Tijuana)$/ // Mexico
  ];
  const mustAsk = () => {
    let zone = "";
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* unknown */ }
    return !zone.includes("/") || ZONES.some((z) => z.test(zone));
  };

  // Keep the end of the page reachable while the panel is open.
  const room = () => {
    const h = panel.hidden ? "" : `${panel.offsetHeight + 24}px`;
    document.body.style.paddingBottom = h;
    document.documentElement.style.scrollPaddingBottom = h;
  };
  const show = (on) => { panel.hidden = !on; room(); };
  const more = (on) => { details.hidden = !on; adjust.setAttribute("aria-expanded", String(on)); };
  // The menu "Cookies" in the footer: says what is allowed, and withdrawing takes one click, like accepting.
  const menu = document.getElementById("cookie-menu");
  const state = document.getElementById("cookie-state");
  const tell = (answered, before = "") => {
    const on = boxes.filter((b) => b.checked).map((b) => b.name);
    state.textContent = before + (!answered ? "You have not chosen yet. Only necessary cookies are used." : `Allowed: ${["necessary", ...on].join(", ")}.`);
  };
  const save = () => {
    const value = [panel.dataset.version, ...boxes.filter((b) => b.checked).map((b) => b.name)].join(".");
    document.cookie = `xt_cookies=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    more(false);
    show(false);
    tell(true);
  };

  panel.addEventListener("click", (e) => {
    const what = e.target.closest("[data-cookies]")?.dataset.cookies;
    if (what === "all") { for (const b of boxes) b.checked = true; save(); }
    if (what === "necessary") { for (const b of boxes) b.checked = false; save(); }
    if (what === "save") save();
    if (what === "adjust") more(details.hidden);
  });
  if (menu) {
    tell(panel.dataset.ask !== "1");
    menu.querySelector("[data-open-cookies]").addEventListener("click", () => { menu.open = false; show(true); panel.focus(); });
    menu.querySelector("[data-withdraw-cookies]").addEventListener("click", () => {
      for (const b of boxes) b.checked = false;
      save();
      tell(true, "Consent withdrawn. ");
    });
    const drop = menu.querySelector(".foot-drop");
    // Keep it inside the screen. Placed before it opens: a phone zooms out as soon as something sticks out.
    menu.querySelector("summary").addEventListener("click", () => {
      drop.style.left = `${Math.min(0, document.documentElement.clientWidth - 12 - 240 - menu.getBoundingClientRect().left)}px`;
    });
    document.addEventListener("click", (e) => { if (!menu.contains(e.target)) menu.open = false; });
    menu.addEventListener("keydown", (e) => { if (e.key === "Escape" && menu.open) { menu.open = false; menu.querySelector("summary").focus(); } });
  }
  new ResizeObserver(room).observe(panel);
  show(panel.dataset.ask === "1" && mustAsk());
})();
