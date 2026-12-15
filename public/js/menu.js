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
  // Back to desktop width: close it.
  window.matchMedia("(min-width: 721px)").addEventListener("change", (e) => { if (e.matches) set(false); });
})();
