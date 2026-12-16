// Script of the ready-made blocks (Admin -> Pages). Without it, everything can still be read: the slider scrolls, the
// countdown shows its date.
(() => {
  const make = (tag, text, label) => {
    const e = document.createElement(tag);
    if (text) e.textContent = text;
    if (label) e.setAttribute("aria-label", label);
    if (tag === "button") e.type = "button";
    return e;
  };

  const ask = (value) => window.parent !== window && window.parent.postMessage({ xt: "view", value }, "*");

  for (const track of document.querySelectorAll(".xb-track")) {
    const count = track.children.length;
    if (count < 2) continue;
    const back = make("button", "‹", "Previous slide");
    const next = make("button", "›", "Next slide");
    back.className = "xb-step xb-back";
    next.className = "xb-step xb-next";
    const dots = make("div");
    dots.className = "xb-dots";
    const now = () => Math.round(track.scrollLeft / track.clientWidth);
    const calm = matchMedia("(prefers-reduced-motion: reduce)");
    const go = (n) => track.scrollTo({ left: Math.max(0, Math.min(count - 1, n)) * track.clientWidth, behavior: calm.matches ? "auto" : "smooth" });
    for (let i = 0; i < count; i++) {
      const dot = make("button", "", `Slide ${i + 1} of ${count}`);
      dot.addEventListener("click", () => go(i));
      dots.append(dot);
    }
    const show = () => {
      const i = now();
      back.disabled = i === 0;
      next.disabled = i === count - 1;
      [...dots.children].forEach((d, n) => (n === i ? d.setAttribute("aria-current", "true") : d.removeAttribute("aria-current")));
      // Slides out of sight can't be reached with the keyboard.
      [...track.children].forEach((s, n) => { s.inert = n !== i; });
    };
    back.addEventListener("click", () => go(now() - 1));
    next.addEventListener("click", () => go(now() + 1));
    track.addEventListener("keydown", (e) => {
      if (e.target !== track || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      e.preventDefault();
      go(now() + (e.key === "ArrowRight" ? 1 : -1));
    });
    track.addEventListener("scroll", show, { passive: true });
    track.after(back, next, dots);
    show();
  }

  // Videos and gallery images open in the viewer of the site, over the whole screen.
  for (const a of document.querySelectorAll(".xb-play[data-video]")) {
    a.setAttribute("aria-label", `Play video: ${a.parentElement.querySelector("h3")?.textContent || "YouTube"}`);
    a.addEventListener("click", (e) => {
      if (window.parent === window) return; // opened without the site: the link leads to YouTube
      e.preventDefault();
      ask({ video: a.dataset.video, text: a.parentElement.querySelector("h3")?.textContent || "" });
    });
  }
  for (const grid of document.querySelectorAll(".xb-grid")) {
    const images = [...grid.querySelectorAll("img")];
    const list = images.map((i) => ({ src: new URL(i.src).pathname, text: i.closest("figure").querySelector("figcaption")?.textContent || i.alt }));
    images.forEach((img, at) => {
      const b = make("button", "", `Full screen: ${list[at].text || `image ${at + 1}`}`);
      img.replaceWith(b);
      b.append(img);
      b.addEventListener("click", () => ask({ images: list, at }));
    });
  }

  for (const box of document.querySelectorAll(".xb-time[data-until]")) {
    const until = Date.parse(box.dataset.until);
    const block = box.closest(".xb");
    const time = block.querySelector("time");
    if (time) time.textContent = new Date(until).toLocaleString("en", { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
    const cells = ["Days", "Hours", "Minutes", "Seconds"].map((name) => {
      const cell = make("div");
      const n = make("strong", "0");
      cell.append(n, make("span", name));
      box.append(cell);
      return n;
    });
    let timer = 0;
    const tick = () => {
      const left = Math.floor((until - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(timer);
        box.hidden = true;
        const after = block.querySelector(".xb-after");
        if (after) after.hidden = false;
        return;
      }
      [Math.floor(left / 86400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60].forEach((v, i) => { cells[i].textContent = i ? String(v).padStart(2, "0") : v; });
    };
    timer = setInterval(tick, 1000);
    tick();
  }

  // XRP price: this page has no network of its own, so the site around it brings the price.
  const rates = [...document.querySelectorAll(".xb-xrp")];
  if (rates.length && window.parent !== window) {
    let price = null;
    let got = 0;
    const want = () => document.hidden || window.parent.postMessage({ xt: "price" }, "*");
    const fill = () => rates.forEach((block) => {
      const set = (name, text) => { const n = block.querySelector(`[data-p="${name}"]`); if (n) n.textContent = text; return n; };
      const num = (n, digits) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
      set("rlusd", price ? num(price.rlusd, price.rlusd < 10 ? 4 : 2) : "–");
      set("supply", price?.supply ? (price.supply >= 1e6 ? `${num(price.supply / 1e6, 1)}M` : num(price.supply, 0)) : "–");
      const c = price?.change_24h;
      const change = set("change", typeof c === "number" ? `${c > 0 ? "+" : ""}${c.toFixed(2)} % in 24 h` : "");
      if (change) { change.hidden = typeof c !== "number"; change.className = c < 0 ? "xb-down" : "xb-up"; }
      const minutes = price ? Math.round((price.age_s + (Date.now() - got) / 1000) / 60) : 0;
      set("age", !price ? "The price is not available at the moment." : minutes < 2 ? "Updated just now." : `Updated ${minutes} minutes ago.`);
    });
    window.addEventListener("message", (e) => {
      if (e.source !== window.parent || e.data?.xt !== "price") return;
      const v = e.data.value;
      price = v && Number.isFinite(v.rlusd) && Number.isFinite(v.age_s) ? v : null;
      got = Date.now();
      fill();
    });
    document.addEventListener("visibilitychange", want);
    setInterval(want, 60_000);
    want();
  }
})();
