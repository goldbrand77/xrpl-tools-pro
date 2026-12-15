// Admin menu: search over pages and single settings.
(() => {
  let index = null;
  const load = () => (index ??= fetch("/admin/nav.json", { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : [])).catch(() => []));
  for (const nav of document.querySelectorAll(".an")) {
    const input = nav.querySelector(".an-find");
    const found = nav.querySelector(".an-found");
    const all = nav.querySelector(".an-all");
    input.addEventListener("focus", load, { once: true });
    const search = async () => {
      const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
      const list = words.length ? await load() : [];
      if (words.join(" ") !== input.value.toLowerCase().split(/\s+/).filter(Boolean).join(" ")) return; // typed on meanwhile
      found.hidden = !words.length;
      all.hidden = words.length > 0;
      const hits = list.filter((e) => words.every((w) => `${e.label} ${e.in}`.toLowerCase().includes(w))).slice(0, 12);
      found.replaceChildren(...hits.map((e) => {
        const a = document.createElement("a");
        a.href = e.href;
        a.textContent = e.label;
        if (e.in) {
          const where = document.createElement("span");
          where.className = "muted small";
          where.textContent = e.in;
          a.append(where);
        }
        return a;
      }));
      if (words.length && !hits.length) found.textContent = "Nothing found.";
    };
    input.addEventListener("input", search);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") found.querySelector("a")?.click();
      if (e.key === "Escape" && input.value) { e.stopPropagation(); input.value = ""; search(); }
    });
    found.addEventListener("click", (e) => { if (e.target.closest("a")) { input.value = ""; search(); } });
  }
  // Settings: mark the field the search led to (#f-app.name). Older links had the group as #general.
  const mark = () => {
    if (!location.pathname.startsWith("/admin/settings") || location.hash.length < 2) return;
    const name = decodeURIComponent(location.hash.slice(1));
    const old = /^[a-z]+$/.test(name) && location.pathname === "/admin/settings" && document.querySelector(`.an-all a[href="/admin/settings/${name}"]`);
    if (old) return location.replace(old.href);
    document.querySelector(".field.found")?.classList.remove("found");
    const target = document.getElementById(name);
    target?.closest(".field")?.classList.add("found");
    const more = target?.closest("details.more");
    if (more && !more.open) { more.open = true; target.scrollIntoView(); }
  };
  // A long menu scrolls by itself: bring the entry in use into view, without moving the page.
  const here = document.querySelector("#admin-nav a.active");
  for (let box = here?.parentElement; box && box !== document.body; box = box.parentElement) {
    if (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
    const a = here.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.bottom > b.bottom - 8) box.scrollTop += a.top - b.top - box.clientHeight / 2;
    break;
  }
  window.addEventListener("hashchange", mark);
  mark();
})();
