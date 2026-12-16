// Tabs: arrow keys move between them, the opened panel gets a "tab:open" event. The tabs of a page keep the open one in
// the address (/account#receive). Tabs inside content that is loaded later: window.tabGroup(element with role="tablist").
(function () {
  function tabGroup(list, { hash = false } = {}) {
    const tabs = [...list.querySelectorAll('[role="tab"][data-tab]')];
    if (!tabs.length) return;
    function open(name, focus) {
      const current = tabs.find((t) => t.dataset.tab === name) || tabs[0];
      for (const t of tabs) {
        const on = t === current;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        document.getElementById(t.getAttribute("aria-controls")).hidden = !on;
      }
      if (list.scrollWidth > list.clientWidth) list.scrollLeft = current.offsetLeft - list.offsetLeft - 24; // on a phone the row scrolls: show the open tab completely
      if (focus) current.focus();
      document.getElementById(current.getAttribute("aria-controls")).dispatchEvent(new Event("tab:open"));
      return current.dataset.tab;
    }
    const go = (name, focus) => { const now = open(name, focus); if (hash) history.replaceState(null, "", `#${now}`); };
    for (const t of tabs) t.addEventListener("click", () => go(t.dataset.tab));
    list.addEventListener("keydown", (e) => {
      const i = tabs.indexOf(document.activeElement);
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (i < 0 || to === undefined) return;
      e.preventDefault();
      go(tabs[(to + tabs.length) % tabs.length].dataset.tab, true);
    });
    if (hash) window.addEventListener("hashchange", () => open(location.hash.slice(1)));
    open(hash ? location.hash.slice(1) : "");
  }
  window.tabGroup = tabGroup;
  for (const list of document.querySelectorAll('[role="tablist"]')) tabGroup(list, { hash: true });
})();
