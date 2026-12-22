// Mobile menu: the button in the top bar opens the panel with all links and the wallet session.
(() => {
  const btn = document.querySelector(".menu-toggle");
  const menu = document.getElementById("mobile-menu");
  if (!btn || !menu) return;
  const set = (open) => {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-label", open ? "Close menu" : "Menu");
    document.body.classList.toggle("menu-open", open);
  };
  btn.addEventListener("click", () => set(menu.hidden));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { set(false); btn.focus(); } });
  document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) set(false); });
  menu.addEventListener("click", (e) => { if (e.target.closest("a, [data-action]")) set(false); });

  // The line "Admin › …" above an admin page on a phone opens the same menu.
  document.querySelector("[data-open-menu]")?.addEventListener("click", (e) => { e.stopPropagation(); set(menu.hidden); window.scrollTo({ top: 0 }); btn.focus(); });

  // Menu entries differ per site and user: use the menu button as soon as the row does not fit.
  const bar = btn.closest(".topbar");
  if (!bar) return; // the AMM universe: its menu button is always shown, nothing to fit
  const row = btn.parentElement;
  const wide = window.matchMedia("(min-width: 721px)");
  const fits = () => {
    const end = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
    return [...row.children].every((el) => el.getBoundingClientRect().right <= end + 1);
  };
  const fit = () => {
    const steps = ["full", "tight", "compact"];
    bar.classList.remove(...steps);
    if (wide.matches) for (const step of steps) if (!fits()) bar.classList.add(step);
    if (bar.classList.contains("compact")) bar.classList.remove("full");
    if (!menu.hidden && wide.matches && !bar.classList.contains("compact")) set(false);
  };
  fit();
  window.addEventListener("resize", fit);
  document.fonts?.ready.then(fit);
})();

// Copy buttons (data-copy="value"), for example the wallet address in the menu and in the wallet panel.
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  e.stopPropagation();
  try {
    await navigator.clipboard.writeText(b.getAttribute("data-copy"));
    b.classList.add("copied");
    b.setAttribute("title", "Copied");
    setTimeout(() => { b.classList.remove("copied"); b.setAttribute("title", "Copy address"); }, 1500);
  } catch {
    b.setAttribute("title", "Copy is blocked in this browser: select the address and copy it manually.");
  }
});
