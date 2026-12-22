// AMM universe: "★ Feature pool" in a pool card. Anyone can buy a featured spot for a pool from xrpl.army: three
// packages (basic, professional, individual by days), paid in XRP or RLUSD to the hub's sales account with the order
// number as destination tag. With a connected wallet on mainnet the payment is signed here (routes/featured.js);
// otherwise the window shows the payment details for any wallet. The hub sees the payment on the ledger and starts
// the feature; this window follows the order until it is paid.
import { api, loadSeedVault, passkeyErrorMessage } from "../api.js";
import { signFlow, WAITING } from "./trade.js";

const HUB = "/api/amm";
const POLL_MS = 4000;
const fmt = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "–" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : "–");
const wallet = () => document.getElementById("uni")?.dataset.wallet || "";
const saved = (pool) => { try { const x = JSON.parse(localStorage.getItem(`fp:${pool}`) || "null"); return x && Date.now() - x.at < 24 * 3600_000 ? x : null; } catch { return null; } };
const save = (pool, x) => { try { if (x) localStorage.setItem(`fp:${pool}`, JSON.stringify({ ...x, at: Date.now() })); else localStorage.removeItem(`fp:${pool}`); } catch {} };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
async function getJson(url, opts) {
  const r = await fetch(url, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || `the hub answered ${r.status}`), { code: j.code });
  return j;
}
function copyBtn(text, label = "copy") {
  const b = h("button", { type: "button", class: "fp-copy", "aria-label": `Copy ${text}` }, label);
  b.onclick = () => navigator.clipboard?.writeText(String(text)).then(() => { b.textContent = "copied ✓"; setTimeout(() => { b.textContent = label; }, 1200); });
  return b;
}

/**
 * The "Feature pool" area of a pool card (p: the pool from the list). Empty while the offer loads, and when the pool
 * can't be featured (sales off, xrpl.army's own pool, high risk).
 */
export function featureCta(p) {
  const box = h("div", { class: "feature-cta" });
  if (p.ft === 1) return box;
  getJson(`${HUB}/featured/offer?pool=${encodeURIComponent(p.id)}`).then((offer) => {
    if (!box.isConnected && !box.parentNode) return;
    if (!offer.available && offer.code !== "FULL") return;
    const until = offer.featured_until;
    const level = offer.featured_level || 0;
    // Featured now: the next purchase raises the level (crown from level 2) and adds its days after the current end.
    box.append(
      h("button", { type: "button", class: `fp-open${until ? " crown" : ""}`, disabled: !offer.available, onclick: () => openFeature(p, offer) }, until ? `♛ Feature to level ${level + 1}` : "★ Feature pool"),
      h("small", {}, until ? `Featured at level ${level} until ${day(until)}. Another purchase raises it to level ${level + 1}: a gold crown, larger and brighter in every universe, and its days are added after ${day(until)}.` : offer.available ? `From ${fmt(offer.packages[0].xrp, 0)} XRP for ${offer.packages[0].days} days: a ring and its name in every XRPL TOOLS universe.` : offer.reason));
  }).catch(() => {});
  return box;
}

let open = null; // { close() }

/** The window: choose a package, then pay. */
export function openFeature(p, offer) {
  open?.close();
  const st = { pack: "basic", days: offer.individual.min_days, cur: "XRP", order: null, key: null, polling: null, stopped: false };
  const body = h("div", { class: "fp-body" });
  const close = () => { st.stopped = true; clearTimeout(st.polling); bg.remove(); document.removeEventListener("keydown", onKey); open = null; };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const title = `Feature ${offer.pool.pair}`;
  const modal = h("div", { class: "fp-modal", role: "dialog", "aria-modal": "true", "aria-label": title },
    h("header", {}, h("h2", {}, "★ ", title), h("button", { type: "button", class: "fp-x", "aria-label": "Close", onclick: close }, "×")), body);
  const bg = h("div", { class: "fp-bg", onclick: (e) => { if (e.target === bg) close(); } }, modal);
  (document.getElementById("uni") || document.body).append(bg);
  document.addEventListener("keydown", onKey);
  open = { close };

  const resume = saved(p.id);
  if (resume) {
    getJson(`${HUB}/featured/orders/${resume.no}?key=${resume.key}`).then((x) => {
      if (st.stopped) return;
      if (["open", "underpaid"].includes(x.order.status)) { st.order = x.order; st.key = resume.key; st.wallet_pay = resume.wallet_pay; payStep(); } else { save(p.id, null); chooseStep(); }
    }).catch(() => { save(p.id, null); chooseStep(); });
  } else chooseStep();

  // ---------- 1: package and currency ----------
  function chooseStep() {
    const ind = offer.individual;
    const priceOf = (pack) => (pack === "individual" ? ind.xrp[st.days - ind.min_days] : offer.packages.find((x) => x.id === pack).xrp);
    const rlusdOf = (xrp) => Math.ceil(xrp * offer.rlusd_rate * 100 - 1e-9) / 100;
    const amountText = (xrp) => (st.cur === "RLUSD" ? `${fmt(rlusdOf(xrp))} RLUSD` : `${fmt(xrp, 0)} XRP`);
    const dayPrice = offer.packages[1].xrp / offer.packages[1].days;
    const offOf = (d) => Math.max(0, Math.round((1 - ind.xrp[d - ind.min_days] / (dayPrice * d)) * 1000) / 10);

    const range = h("input", { type: "range", min: ind.min_days, max: ind.max_days, step: 1, value: st.days, "aria-label": "Days" });
    const num = h("input", { type: "number", min: ind.min_days, max: ind.max_days, step: 1, value: st.days, "aria-label": "Days", class: "fp-days" });
    const cards = [...offer.packages.map((x) => ({ id: x.id, name: x.id === "basic" ? "Basic" : "Professional", days: `${x.days} days` })), { id: "individual", name: "Individual", days: `${ind.min_days}–${ind.max_days} days` }]
      .map((x) => {
        const price = h("b", {}, "");
        const extra = x.id === "individual" ? h("div", { class: "fp-ind" }, range, h("span", {}, num, " days"), h("small", { class: "fp-off" }, "")) : null;
        const el = h("label", { class: "fp-pack", "data-pack": x.id }, h("input", { type: "radio", name: "fp-pack", value: x.id, checked: st.pack === x.id }), h("span", { class: "fp-name" }, x.name), h("span", { class: "fp-len" }, x.days), price, extra);
        el.querySelector("input").onchange = () => { st.pack = x.id; render(); };
        return { ...x, el, price, extra };
      });
    const curBtns = offer.currencies.map((c) => h("button", { type: "button", "aria-pressed": String(st.cur === c), onclick: () => { st.cur = c; render(); } }, c));
    const summary = h("p", { class: "fp-sum" });
    const err = h("p", { class: "fp-err", role: "alert", hidden: true });
    const go = h("button", { type: "button", class: "fp-go" }, "Continue to payment");
    const setDays = (v) => { const d = Math.min(ind.max_days, Math.max(ind.min_days, Math.round(Number(v) || ind.min_days))); st.days = d; st.pack = "individual"; render(); };
    range.oninput = () => setDays(range.value);
    num.onchange = () => setDays(num.value);

    function render() {
      for (const c of cards) {
        c.el.classList.toggle("on", st.pack === c.id);
        c.el.querySelector("input").checked = st.pack === c.id;
        c.price.textContent = amountText(priceOf(c.id));
      }
      range.value = st.days; if (document.activeElement !== num) num.value = st.days;
      const off = offOf(st.days);
      cards[2].extra.querySelector(".fp-off").textContent = off > 0 ? `${fmt(off, 1)} % off professional's price per day` : "professional's price per day";
      for (const b of curBtns) b.setAttribute("aria-pressed", String(b.textContent === st.cur));
      const days = st.pack === "individual" ? st.days : offer.packages.find((x) => x.id === st.pack).days;
      summary.textContent = offer.featured_until
        ? `${offer.pool.pair} to level ${(offer.featured_level || 0) + 1}, ${days} more days after ${day(offer.featured_until)}: ${amountText(priceOf(st.pack))}`
        : `${offer.pool.pair} featured for ${days} days: ${amountText(priceOf(st.pack))}`;
    }
    go.onclick = async () => {
      go.disabled = true; err.hidden = true; go.textContent = "Making the order…";
      try {
        const res = await getJson(`${HUB}/featured/orders`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ pool: p.id, package: st.pack, currency: st.cur, ...(st.pack === "individual" ? { days: st.days } : {}) }) });
        st.order = res.order; st.key = res.key; st.wallet_pay = !!res.wallet_pay;
        save(p.id, { no: res.order.order_no, key: res.key, wallet_pay: st.wallet_pay });
        payStep();
      } catch (e) {
        err.textContent = e.message; err.hidden = false; go.disabled = false; go.textContent = "Continue to payment";
      }
    };
    body.replaceChildren(...[
      h("p", { class: "fp-intro" }, `A featured pool gets a ring and its name, visible from every distance, in the AMM universe of every XRPL TOOLS installation, and a "featured" chip in its card.`),
      offer.featured_until ? h("p", { class: "fp-note" }, `${offer.pool.pair} is featured at level ${offer.featured_level || 1} until ${day(offer.featured_until)}. This purchase raises it to level ${(offer.featured_level || 1) + 1} right away (gold crown, larger and brighter) and adds its days after that date. Each purchase counts as one level while it runs or waits to run.`) : null,
      h("div", { class: "fp-packs" }, cards.map((c) => c.el)),
      offer.currencies.length > 1 ? h("div", { class: "fp-cur", role: "group", "aria-label": "Pay with" }, h("span", {}, "Pay with"), curBtns) : null,
      summary, err, go,
      h("p", { class: "fp-note" }, "Promotion, not a recommendation: the card says the feature was paid, and the pool's size, score, health and risk shield stay exactly as they are. Pools with a high risk shield can't be featured. Paid on the XRP Ledger mainnet to xrpl.army.")].filter(Boolean));
    render();
  }

  // ---------- 2: pay ----------
  function payStep() {
    const o = st.order;
    const left = Math.max(0, Number(o.amount) - Number(o.paid || 0));
    const amount = String(Number(left.toFixed(6)));
    const status = h("p", { class: "fp-status wait", role: "status" }, "Waiting for your payment…");
    const parts = [
      h("p", { class: "fp-sum" }, `${o.pair} · ${o.days} days · order ${o.order_no}`),
      h("div", { class: "fp-amount" }, h("b", {}, `${fmt(amount, 6)} ${o.currency}`), copyBtn(amount)),
      h("p", { class: "fp-note" }, `Please pay within ${Math.max(1, Math.round((Date.parse(o.pay_before) - Date.now()) / 60000))} minutes. The hub checks the payment on the ledger and starts the feature at once.`)
    ];
    if (wallet() && st.wallet_pay) parts.push(walletPay(o, amount, status));
    else if (wallet()) parts.push(h("p", { class: "fp-note" }, "This app runs on a test network: pay from a mainnet wallet with the details below."));
    parts.push(h("details", { class: "fp-manual", open: !(wallet() && st.wallet_pay) },
      h("summary", {}, "Pay from any wallet"),
      h("dl", {},
        h("dt", {}, "To"), h("dd", {}, h("code", {}, o.destination), copyBtn(o.destination)),
        h("dt", {}, "Destination tag"), h("dd", {}, h("code", {}, String(o.destination_tag)), copyBtn(o.destination_tag)),
        h("dt", {}, "Amount"), h("dd", {}, h("code", {}, `${amount} ${o.currency}`), copyBtn(amount)),
        o.issuer ? [h("dt", {}, "RLUSD issuer"), h("dd", {}, h("code", {}, o.issuer))] : null,
        h("dt", {}, "Memo (optional)"), h("dd", {}, h("code", {}, o.memo))),
      h("p", { class: "fp-note fp-warn" }, `The destination tag ${o.destination_tag} is required: without it the payment can't be matched to this order.`)));
    parts.push(status, h("button", { type: "button", class: "linkish fp-again", onclick: () => { save(p.id, null); st.order = null; chooseStep(); } }, "Choose another package"));
    body.replaceChildren(...parts.filter(Boolean));
    follow(status);
  }

  function walletPay(o, amount, status) {
    const box = h("div", { class: "fp-wallet" });
    const btn = h("button", { type: "button", class: "fp-go" }, `Pay ${fmt(amount, 6)} ${o.currency} with your wallet`);
    const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "Wallet PIN", "aria-label": "Wallet PIN", hidden: true });
    const progress = h("div", { class: "fp-progress", hidden: true });
    const say = h("p", { class: "fp-note", role: "status" });
    let method = null;
    api("/wallet/summary").then(async (s) => {
      method = s?.send?.method || null;
      if (s?.send && !s.send.enabled) { btn.disabled = true; say.textContent = s.send.reason || "Payments are turned off on this app."; }
      if (method === "WEBAUTHN") {
        try {
          const v = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet() });
          if (!v?.found || !v.vault_ready) { btn.disabled = true; say.textContent = "The key of this passkey wallet is in the browser where you created it: pay there, or with the details below."; }
          pin.hidden = v?.vault_strategy !== "PIN_VAULT";
        } catch { btn.disabled = true; }
      }
    }).catch(() => {});
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const res = await signFlow("/featured/pay", { order_no: String(o.order_no), key: st.key }, { setStatus: (t, cls) => { say.textContent = t; say.className = `fp-note ${cls || (WAITING.test(t || "") ? "wait" : "")}`; }, progress, pin, method, stopped: () => st.stopped });
        say.textContent = res.message || "";
        if (res.status === "success") document.dispatchEvent(new CustomEvent("wallet:changed"));
        if (res.status === "success") { say.className = "fp-note good"; status.textContent = "Paid on the ledger. Waiting for the hub to confirm…"; } else btn.disabled = false;
      } catch (e) {
        say.textContent = passkeyErrorMessage(e, e.message || "Could not pay."); say.className = "fp-note bad"; btn.disabled = false;
      }
    };
    box.append(btn, pin, progress, say);
    return box;
  }

  function follow(status) {
    const tick = async () => {
      if (st.stopped || !st.order) return;
      try {
        const x = await getJson(`${HUB}/featured/orders/${st.order.order_no}?key=${st.key}`);
        const o = x.order;
        if (o.status === "paid") {
          save(p.id, null);
          status.className = "fp-status good";
          status.textContent = `Thank you! ${o.pair} is featured until ${day(o.featured_until)}. It shows in every universe with the next pool list (a minute or two).`;
          return;
        }
        if (o.status === "underpaid") status.className = "fp-status";
        if (o.status === "underpaid") status.textContent = `${o.paid} of ${o.amount} ${o.currency} arrived. Send the rest with the same destination tag.`;
        if (o.status === "expired") { save(p.id, null); status.className = "fp-status"; status.textContent = "This order has expired. Choose a package again."; return; }
      } catch {}
      st.polling = setTimeout(tick, POLL_MS);
    };
    tick();
  }
}
