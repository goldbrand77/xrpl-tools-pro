// Tabs: the address keeps the open tab (/account#receive), arrow keys move between tabs.
(function () {
  const tabs = [...document.querySelectorAll('[role="tab"][data-tab]')];
  if (!tabs.length) return;
  function open(name, focus) {
    const current = tabs.find((t) => t.dataset.tab === name) || tabs[0];
    for (const t of tabs) {
      const on = t === current;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
    }
    if (focus) current.focus();
    return current.dataset.tab;
  }
  const go = (name, focus) => history.replaceState(null, "", `#${open(name, focus)}`);
  for (const t of tabs) t.addEventListener("click", () => go(t.dataset.tab));
  document.querySelector('[role="tablist"]').addEventListener("keydown", (e) => {
    const i = tabs.indexOf(document.activeElement);
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (i < 0 || to === undefined) return;
    e.preventDefault();
    go(tabs[(to + tabs.length) % tabs.length].dataset.tab, true);
  });
  window.addEventListener("hashchange", () => open(location.hash.slice(1)));
  open(location.hash.slice(1));
})();
