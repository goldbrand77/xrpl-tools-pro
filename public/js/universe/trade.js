// AMM universe: trading in the pool card (phase 3). Tabs Swap · Order · Liquidity at the top of an XRP pool's card.
// Liquidity: add XRP and the token (or one of them) for LP tokens, take them out again; the server builds the
// AMMDeposit / AMMWithdraw from the pool as the node shows it.
// Swap: buy or sell the pool's token for XRP. The quote is the node's dry run (simulate) through this app's server,
// refreshed while the panel is open; the server builds the transaction (fill-or-kill, plus the trust line in the same
// Batch when it is missing). Signing: Xaman (QR), WalletConnect or the passkey wallet in this browser.
import { api, apiOk, sleep, loadSeedVault, passkeyErrorMessage } from "../api.js";
import { signPrepared } from "../signer.js";

const REFRESH_MS = 10_000;
const TYPE_DELAY_MS = 350;
const BUY_PRESETS = ["10", "50", "100", "500"];
const SELL_SHARES = [25, 50, 100];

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
const num = (v) => Number(v);
const fmt = (v, d = 6) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "–" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d }));
const pct = (bps) => `${(bps / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })} %`;
const cut6 = (v) => { const [i, f = ""] = String(v).split("."); return f ? `${i}.${f.slice(0, 6)}`.replace(/\.?0+$/, "") : i; };

const wallet = () => document.getElementById("uni")?.dataset.wallet || "";
let active = null; // the panel on screen: { stop() }

/**
 * The trading panel for an XRP pool `p` (from the universe: p.id pool account, p.code token code).
 * risk: { level: 0|1|2|undefined, reasons: [text], confirm: bool } shown before signing.
 */
export function tradePanel(p, risk = {}, { tab = "swap", side = null, picker = null } = {}) {
  active?.stop();
  const root = h("section", { class: "trade", "aria-label": `Trade ${p.code}` });
  const tabs = h("div", { class: "trade-tabs", role: "tablist" });
  const body = h("div", { class: "trade-body" });
  const views = { swap: () => swapView(p, risk, { side, picker }), order: () => orderView(p, risk), liquidity: () => liquidityView(p, risk) };
  let view = null;
  const open = (name) => {
    view?.stop?.();
    for (const b of tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === name));
    view = views[name]();
    body.replaceChildren(view.el);
  };
  // A token/token pool: Swap only (orders and liquidity are for XRP pools so far).
  for (const [name, label] of p.iou ? [["swap", "Swap"]] : [["swap", "Swap"], ["order", "Order"], ["liquidity", "Liquidity"]]) {
    tabs.append(h("button", { type: "button", role: "tab", "data-tab": name, "aria-selected": "false", onclick: () => open(name) }, label));
  }
  root.append(tabs, body);
  open(views[tab] && !p.iou ? tab : "swap");
  active = { stop: () => view?.stop?.() };
  return root;
}

/** Stop refreshing (the card shows something else now). */
export function stopTrading() { active?.stop(); active = null; }

function connectView(p) {
  return h("div", { class: "trade-connect" },
    h("p", {}, p.iou ? `Connect a wallet to swap ${p.code} and ${p.code2} right here, in one step.` : `Connect a wallet to buy or sell ${p.code} right here, in one step.`),
    h("button", { type: "button", class: "trade-go", "data-action": "open-connect" }, "Connect a wallet"));
}

function swapView(p, risk, { side: startSide = null, picker = null } = {}) {
  if (!wallet()) return { el: connectView(p) };
  const st = { side: "buy", info: null, quote: null, quoteAt: 0, asking: 0, timer: null, typing: null, pending: null, stopped: false, vault: null, limit: 50 };
  // Token/token pool: "buy" gives the second token for the first (p.code2 -> p.code), "sell" the other way round.
  const pair = !!p.iou;
  // A route card (Sprint 13): two tokens without a pool that holds both; the XRP Ledger finds the route.
  const route = !!p.route;
  const el = h("div", { class: "trade-swap" });
  const off = h("p", { class: "trade-off", hidden: true });
  const sideBuy = h("button", { type: "button", class: "tside buy", "aria-pressed": "true" }, pair ? `${p.code2} → ${p.code}` : `Buy ${p.code}`);
  const sideSell = h("button", { type: "button", class: "tside sell", "aria-pressed": "false" }, pair ? `${p.code} → ${p.code2}` : `Sell ${p.code}`);
  const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": "Amount" });
  const unit = h("span", { class: "unit" }, pair ? p.code2 : "XRP");
  const have = h("small", { class: "have" }, "…");
  const quick = h("div", { class: "quick" });
  const calm = h("p", { class: "note", hidden: true });
  const out = h("div", { class: "trade-out" }, h("small", {}, "You get about"), h("b", {}, "–"));
  const facts = h("dl", { class: "trade-facts" });
  const slip = h("input", { type: "range", min: "0", max: "1000", step: "10", value: "50", "aria-label": "Slippage" });
  const slipOut = h("span", {}, "0.5 %");
  const slipBox = h("label", { class: "slip", title: "How far the price may move before the swap is canceled (nothing is swapped then)" }, "Slippage ", slipOut, slip);
  const notes = h("div", { class: "trade-notes" });
  const riskBox = riskWarning(p, risk);
  const impactOk = h("input", { type: "checkbox" });
  const impactBox = h("label", { class: "confirm", hidden: true }, impactOk, h("span", {}, "I understand the price moves a lot with this amount."));
  const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "PIN of your passkey wallet", "aria-label": "PIN", hidden: true });
  const go = h("button", { type: "button", class: "trade-go", disabled: true }, pair ? "Swap" : `Buy ${p.code}`);
  const status = h("p", { class: "trade-status", role: "status" });
  const progress = h("div", { class: "trade-progress", hidden: true });
  // Token picker (RS-108): "you pay" / "you get" replace the two side buttons; other tokens open another card.
  const keyA = `${p.issuer}:${p.cur}`, keyB = pair ? `${p.issuer2}:${p.cur2}` : "XRP";
  const payKey = () => (st.side === "buy" ? keyB : keyA);
  const getKey = () => (st.side === "buy" ? keyA : keyB);
  const pickRow = picker ? tokenPickRow(picker, { payKey, getKey, keyA, keyB, flip: () => setSide(st.side === "buy" ? "sell" : "buy"), side: (s) => setSide(s) }) : null;
  el.append(off, pickRow ? pickRow.el : "", h("div", { class: "tsides", hidden: !!pickRow }, sideBuy, sideSell),
    h("div", { class: "amount" }, amount, unit), h("div", { class: "row" }, have, quick), calm,
    out, facts, slipBox, notes, riskBox, impactBox, pin, go, status, progress);

  // Token/token: the pool's two tokens as the node reports them, matched to p.code / p.code2.
  const pairTokens = () => {
    const t = st.info?.tokens || [];
    const first = t.findIndex((x) => x.issuer === p.issuer && x.currency === p.cur);
    return first === 1 ? [t[1], t[0]] : t; // [p.code's token, p.code2's token]
  };
  const giveTok = () => pairTokens()[st.side === "buy" ? 1 : 0];
  const getTok = () => pairTokens()[st.side === "buy" ? 0 : 1];
  const give = () => (pair ? giveTok()?.name || (st.side === "buy" ? p.code2 : p.code) : st.side === "buy" ? "XRP" : p.code);
  const getName = () => (pair ? getTok()?.name || (st.side === "buy" ? p.code : p.code2) : st.side === "buy" ? p.code : "XRP");
  const direction = () => (pair ? "TOKEN_TOKEN" : st.side === "buy" ? "XRP_TOKEN" : "TOKEN_XRP");
  const setStatus = statusLine(status);
  const clearQuote = () => { st.quote = null; out.lastChild.textContent = "–"; facts.replaceChildren(); notes.replaceChildren(); impactBox.hidden = true; updateGo(); };

  function updateGo() {
    // A token/token swap always buys a token, so the risk tick counts both ways.
    const needRisk = (st.side === "buy" || pair) && risk.confirm && !riskBox.querySelector("input")?.checked;
    const needImpact = !impactBox.hidden && !impactOk.checked;
    go.disabled = !st.quote || !st.quote.can || !!st.pending || needRisk || needImpact || !!off.textContent;
    go.textContent = pair ? `Swap ${give()} → ${getName()}` : st.side === "buy" ? `Buy ${p.code}` : `Sell ${p.code}`;
    go.className = `trade-go ${st.side}`;
  }

  function showHave() {
    const i = st.info;
    if (!i) return;
    if (pair) {
      const g = giveTok();
      if (!g) return;
      have.textContent = `You hold: ${fmt(g.balance)} ${g.name}`;
      quick.replaceChildren(...SELL_SHARES.map((s) => h("button", { type: "button", onclick: () => setAmount(cut6(s === 100 ? g.balance : (num(g.balance) * s) / 100)) }, `${s} %`)));
      calm.textContent = `Calm size: up to about ${fmt(g.calm)} ${g.name} moves this pool's price less than 1 %.`;
      calm.hidden = route || !(num(g.calm) > 0);
      return;
    }
    have.textContent = st.side === "buy" ? `Available: ${fmt(i.xrp_available)} XRP` : `You hold: ${fmt(i.token_balance)} ${p.code}`;
    quick.replaceChildren(...(st.side === "buy"
      ? [...BUY_PRESETS.filter((v) => num(v) <= num(i.xrp_available)).map((v) => h("button", { type: "button", onclick: () => setAmount(v) }, v)), h("button", { type: "button", onclick: () => setAmount(cut6(Math.max(0, num(i.xrp_available) - 0.01))) }, "Max")]
      : SELL_SHARES.map((s) => h("button", { type: "button", onclick: () => setAmount(cut6(s === 100 ? i.token_balance : (num(i.token_balance) * s) / 100)) }, `${s} %`))));
  }

  function setAmount(v) { amount.value = v; schedule(0); }
  function setSide(side) {
    st.side = side;
    sideBuy.setAttribute("aria-pressed", String(side === "buy"));
    sideSell.setAttribute("aria-pressed", String(side === "sell"));
    unit.textContent = give();
    amount.value = "";
    clearQuote();
    setStatus("");
    showHave();
    pickRow?.paint();
  }
  sideBuy.addEventListener("click", () => setSide("buy"));
  sideSell.addEventListener("click", () => setSide("sell"));
  slip.addEventListener("input", () => { st.limit = Number(slip.value); slipOut.textContent = pct(st.limit); schedule(); });
  if (startSide === "buy" || startSide === "sell") setSide(startSide);
  else if (route) setSide("sell"); // a route card opens as "pay the first token, get the second"
  else pickRow?.paint();
  amount.addEventListener("input", () => schedule());
  amount.addEventListener("keydown", (e) => { if (e.key === "Enter" && !go.disabled) go.click(); });
  impactOk.addEventListener("change", () => { updateGo(); schedule(0); });
  riskBox.querySelector("input")?.addEventListener("change", updateGo);

  function schedule(delay = TYPE_DELAY_MS) {
    clearTimeout(st.typing);
    st.typing = setTimeout(getQuote, delay);
  }

  async function loadInfo() {
    const res = await api(route
      ? `/swap/info?route=1&give=${encodeURIComponent(`${p.cur}:${p.issuer}`)}&get=${encodeURIComponent(`${p.cur2}:${p.issuer2}`)}`
      : `/swap/info?pool=${encodeURIComponent(p.id)}${pair ? "&pair=1" : ""}`);
    if (st.stopped) return;
    if (!res.ok) { setOff(res.error || "Trading is not available right now."); return; }
    st.info = res;
    let reason = res.enabled ? "" : res.reason || "Trading is not available right now.";
    if (!reason && res.method === "WEBAUTHN") {
      try { st.vault = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet() }); } catch { st.vault = null; }
      if (!st.vault?.found || !st.vault.vault_ready) reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to trade.";
      pin.hidden = st.vault?.vault_strategy !== "PIN_VAULT";
    }
    if (!reason && res.activated === false) reason = "Activate the wallet first: receive at least the base reserve.";
    if (!reason && res.token_frozen) reason = `${p.code} is frozen for your account by its issuer.`;
    if (!reason && pair && !res.usable) reason = res.unusable_reason || (route ? "This swap is not offered." : "Swaps are not offered in this pool.");
    if (!reason && pair) { const f = (res.tokens || []).find((t) => t.frozen); if (f) reason = `${f.name} is frozen for your account by its issuer.`; }
    if (!reason) reason = xamanRefuses(p, risk, res);
    setOff(reason);
    unit.textContent = give();
    showHave();
    updateGo();
  }

  function setOff(reason) {
    off.textContent = reason || "";
    off.hidden = !reason;
    for (const x of [amount, slip, sideBuy, sideSell]) x.disabled = !!reason;
    pickRow?.lockFlip(!!reason);
    if (reason) clearQuote();
    updateGo();
  }

  async function getQuote() {
    clearTimeout(st.timer);
    const v = amount.value.trim().replace(",", ".");
    if (!v || !(num(v) > 0) || off.textContent || st.pending) { if (!v) clearQuote(); return; }
    const n = ++st.asking;
    const g = pair ? giveTok() : null;
    if (pair && !g) return;
    const t = route ? getTok() : null;
    const res = await api("/swap/quote", { method: "POST", body: { ...(route ? { route: true, get: { currency: t.currency, issuer: t.issuer } } : { pool: p.id }), direction: direction(), amount: v, limit_bps: st.limit, impact_confirmed: impactOk.checked, ...(g ? { give: { currency: g.currency, issuer: g.issuer } } : {}) } });
    if (st.stopped || n !== st.asking) return;
    if (!res.ok) {
      clearQuote();
      setStatus(res.error || "No price right now.", "bad");
    } else {
      showQuote(res);
      setStatus("");
    }
    if (document.getElementById("card")?.contains(el)) st.timer = setTimeout(getQuote, REFRESH_MS);
  }

  function showQuote(res) {
    const q = res.quote;
    st.quote = { id: res.quote_id, can: res.can_swap, at: Date.now() };
    out.lastChild.textContent = `${fmt(q.get.expected)} ${q.get.currency}`;
    const per = pair ? q.price_get_per_give : q.price_token_per_xrp;
    const [a, b] = pair ? [q.give.currency, q.get.currency] : ["XRP", p.code];
    const rows = [
      ["At least", `${fmt(q.get.minimum)} ${q.get.currency}`],
      ["Price", per ? `1 ${a} = ${fmt(per, per < 0.01 ? 10 : 6)} ${b}` : "–"],
      ["", per ? `1 ${b} = ${fmt(1 / per, 8)} ${a}` : ""],
      ["Price impact", q.impact_bps === null ? "–" : pct(q.impact_bps)],
      q.route ? ["Route", routeText(q.route)] : ["Pool fee", st.info?.trading_fee_bps !== undefined ? `${fmt(st.info.trading_fee_bps / 100, 3)} %, in the price` : "in the price"]
    ];
    if (q.platform_fee) rows.push(["Platform fee", pair ? `${q.platform_fee.xrp} XRP, paid in XRP` : `${q.platform_fee.xrp} XRP`]);
    if (pair && q.give_xrp) rows.push(["Value", `about ${fmt(q.give_xrp)} XRP`]);
    facts.replaceChildren(...rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
    const impact = facts.querySelectorAll("dd")[3];
    if (q.impact_bps > 500) impact.className = "bad"; else if (q.impact_bps > 100) impact.className = "warn";
    notes.replaceChildren(...[
      res.trust_line ? h("p", { class: "note" }, `You have no ${pair ? q.get.currency : p.code} trust line yet: it is set in the same transaction (0.2 XRP stay locked as reserve while it exists).`) : null,
      route ? h("p", { class: "note" }, q.route?.via === "PATHS"
        ? `Route found by the XRP Ledger's path finding. The ledger picks the final route when it applies the swap: you pay at most ${fmt(q.give.amount)} ${q.give.currency} and get at least ${fmt(q.get.minimum)} ${q.get.currency}, or nothing happens.`
        : q.route?.via === "STEPS"
          ? `Two swaps in one transaction: ${q.give.currency} → ${fmt(q.route.xrp)} XRP, then those XRP → ${q.get.currency}. Each step has its own price limit, and the ledger applies both or neither.${Number(q.route.xrp_kept_up_to) > 0 ? ` If the first step brings more XRP than that, the rest (up to about ${fmt(q.route.xrp_kept_up_to)} XRP) stays in your wallet.` : ""} The quote above is the ledger's own dry run of each step.`
          : "The XRP Ledger fills this as one offer, bridged through XRP where that gives the better price. The quote above is the ledger's own dry run.")
        : pair ? h("p", { class: "note" }, "The XRP Ledger fills this at the best price it finds: this pool, the order book, or both tokens' XRP pools in a row. The quote above is the ledger's own dry run.") : null,
      ...(res.warnings || []).map((w) => h("p", { class: "note warn" }, w.message)),
      ...(res.errors || []).filter((e) => e.code !== "IMPACT_CONFIRM").map((e) => h("p", { class: "note bad" }, e.message,
        e.code === "LIMIT_TOO_TIGHT" && e.need_bps ? h("button", { type: "button", class: "linkish", onclick: () => { slip.value = String(Math.min(Number(slip.max), e.need_bps)); slip.dispatchEvent(new Event("input")); } }, ` Set ${pct(e.need_bps)}`) : null)),
      h("p", { class: "note" }, q.route?.via === "PATHS" ? `At least the amount above or nothing. Memo: ${res.memo}.` : q.route?.via === "STEPS" ? `Both steps all at once at their limits or nothing (fill or kill). Memo: ${res.memo}.` : `All at once at this limit or nothing (fill or kill). Memo: ${res.memo}.`)].filter(Boolean));
    impactBox.hidden = !(q.impact_bps > 500);
    if (impactBox.hidden) impactOk.checked = false;
    st.quote.can = res.can_swap || ((res.errors || []).every((e) => e.code === "IMPACT_CONFIRM") && impactOk.checked);
    updateGo();
  }

  go.addEventListener("click", async () => {
    if (!st.quote) return;
    const quoteId = st.quote.id;
    st.quote = null; // a quote is used once
    clearTimeout(st.timer);
    st.pending = { id: null };
    updateGo();
    try {
      if (st.info?.method === "WEBAUTHN") await withPasskey(quoteId);
      else await withWallet(quoteId);
    } finally {
      if (!st.pending?.id) { st.pending = null; updateGo(); }
    }
  });

  async function withWallet(quoteId) {
    setStatus("Creating the request…");
    let start;
    try {
      start = await apiOk("/swap/start", { method: "POST", body: { quote_id: quoteId, impact_confirmed: impactOk.checked } });
    } catch (err) {
      setStatus(err.message || "Could not start.", "bad");
      schedule(0);
      return;
    }
    st.pending = { id: start.swap_id };
    if (start.provider === "XAMAN") {
      progress.replaceChildren(...[h("img", { src: start.qr, alt: "QR code for Xaman", width: "180", height: "180" }),
        start.open_url ? h("a", { href: start.open_url, target: "_blank", rel: "noopener noreferrer" }, "Open in Xaman") : null,
        cancelLink(`/swap/cancel/${start.swap_id}`, () => stopWaiting(start.swap_id))].filter(Boolean));
      progress.hidden = false;
      setStatus("Scan the QR code with Xaman or open the request on your phone.");
    } else {
      setStatus("Confirm in your wallet app…");
    }
    await poll(start.swap_id);
  }

  async function withPasskey(quoteId) {
    let swapId = "";
    const post = (path, b) => apiOk(`/swap/passkey/${path}`, { method: "POST", body: b });
    try {
      await signPrepared({
        account: wallet(),
        source: "universe_swap",
        getPin: async () => {
          if (!pin.value) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
          return pin.value;
        },
        onStatus: (t) => setStatus(t),
        start: async (credentialId) => { const s = await post("start", { quote_id: quoteId, impact_confirmed: impactOk.checked, credential_id: credentialId }); swapId = s.swap_id; return s; },
        finish: (b) => post("finish", b)
      });
    } catch (err) {
      pin.value = "";
      if (!swapId) { setStatus(passkeyErrorMessage(err, "Could not sign."), "bad"); schedule(0); return; }
      if (err.data?.code !== "tecKILLED") setStatus(passkeyErrorMessage(err, "The swap failed."), "bad");
    }
    pin.value = "";
    if (!swapId) return;
    st.pending = { id: swapId };
    await poll(swapId);
  }

  /** Stop following a request Xaman can't cancel any more: the card is free again, the ledger has the last word. */
  function stopWaiting(id) {
    if (st.pending?.id !== id) return;
    st.pending = null;
    progress.hidden = true;
    setStatus(STOPPED, "warn");
    updateGo();
  }

  async function poll(id) {
    const started = Date.now();
    let first = true;
    while (st.pending?.id === id && !st.stopped && Date.now() - started < 25 * 60 * 1000) {
      if (!first) await sleep(2000);
      first = false;
      const res = await api(`/swap/status/${id}`);
      if (st.pending?.id !== id) return; // stopped waiting meanwhile
      if (!res.ok) { if (res.status === 404) return done({ status: "failed", message: "The request is no longer known. Check your account before trying again." }); continue; }
      if (res.status === "submitted") progress.hidden = true;
      if (res.final) return done(res);
      setStatus(res.message);
    }
  }

  function done(res) {
    st.pending = null;
    progress.hidden = true;
    const ok = res.status === "success";
    const got = ok && res.gave && res.got ? ` You gave ${res.gave.amount} ${res.gave.currency} and got ${res.got.amount} ${res.got.currency}.` : "";
    setStatus(`${res.message || (ok ? "Done." : "Nothing happened.")}${got}`, ok ? "ok" : res.killed ? "warn" : "bad");
    if (res.explorer_url) status.append(" ", h("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer" }, "View on the explorer"));
    amount.value = "";
    clearQuote();
    loadInfo();
    document.dispatchEvent(new CustomEvent("wallet:changed"));
  }

  loadInfo();
  return { el, stop: () => { st.stopped = true; clearTimeout(st.timer); clearTimeout(st.typing); } };
}

/**
 * "You pay [token] ⇅ You get [token]": two buttons that open a searchable token list. picker.choices() gives the
 * tokens ({ key, code, name, issuer, icon, xrp, bal }), picker.open(pay, get) opens the card for another pair.
 * The card's own pair in the other direction only flips the side.
 */
function tokenPickRow(picker, { payKey, getKey, keyA, keyB, flip, side }) {
  const btn = (label) => h("button", { type: "button", class: "tpick", "aria-haspopup": "listbox", "aria-expanded": "false" }, h("small", {}, label), h("span", { class: "tok" }));
  const pay = btn("You pay"), get = btn("You get");
  const swapDir = h("button", { type: "button", class: "tflip", title: "Swap the direction", "aria-label": "Swap the direction" }, "⇅");
  const search = h("input", { type: "search", placeholder: "Token, name or issuer", autocomplete: "off", spellcheck: "false", "aria-label": "Find a token" });
  const list = h("ul", { class: "tpick-list", role: "listbox" });
  const box = h("div", { class: "tpick-box", hidden: true }, search, list);
  const el = h("div", { class: "tpick-wrap" }, h("div", { class: "tpick-row" }, pay, swapDir, get), box);
  let which = null, all = [];
  const icon = (c) => (c?.icon ? h("img", { src: c.icon, alt: "", width: "20", height: "20", loading: "lazy", onerror: (e) => { e.target.style.visibility = "hidden"; } }) : h("span", { class: "ph" }));
  const shortAddr = (a) => (a ? `${a.slice(0, 5)}…${a.slice(-4)}` : "");
  function paint() {
    if (!all.length) all = picker.choices();
    const m = new Map(all.map((c) => [c.key, c]));
    for (const [b, key] of [[pay, payKey()], [get, getKey()]]) {
      const c = m.get(key) || { code: key === "XRP" ? "XRP" : "…" };
      b.querySelector(".tok").replaceChildren(icon(c), h("b", {}, c.code), h("i", { "aria-hidden": "true" }, "▾"));
      b.title = c.issuer ? `${c.code} by ${c.issuer}` : c.code;
    }
  }
  function close() { which = null; box.hidden = true; for (const b of [pay, get]) b.setAttribute("aria-expanded", "false"); }
  function show() {
    const q = search.value.trim().toLowerCase();
    const hit = (c) => !q || c.code.toLowerCase().includes(q) || c.name.toLowerCase().includes(q) || (!!c.issuer && c.issuer.toLowerCase().startsWith(q));
    const other = which === "pay" ? getKey() : payKey();
    const rows = all.filter(hit).slice(0, 80);
    list.replaceChildren(...(rows.length ? rows.map((c) => h("li", { role: "option", class: c.key === other ? "other" : "", onmousedown: (e) => { e.preventDefault(); choose(c.key); } },
      icon(c),
      h("span", { class: "nm" }, h("b", {}, c.code), h("small", {}, [c.name && c.name.toLowerCase() !== c.code.toLowerCase() ? c.name : null, c.issuer ? shortAddr(c.issuer) : null].filter(Boolean).join(" · "))),
      h("span", { class: "k" }, c.bal !== null && c.bal !== undefined ? `you hold ${fmt(c.bal, 4)}` : c.xrp ? `${fmt(c.xrp, 0)} XRP pool` : ""))) : [h("li", { class: "empty" }, "No token found. Only tokens with an XRP pool can be swapped here.")]));
  }
  function open(w) {
    if (which === w) return close();
    which = w;
    all = picker.choices();
    for (const b of [pay, get]) b.setAttribute("aria-expanded", String((b === pay) === (w === "pay")));
    search.value = "";
    box.hidden = false;
    show();
    search.focus();
  }
  function choose(key) {
    let next = which === "pay" ? [key, getKey()] : [payKey(), key];
    if (next[0] === next[1]) next = which === "pay" ? [key, payKey()] : [getKey(), key]; // the other side's token: swap them
    close();
    const same = new Set([keyA, keyB]);
    if (same.has(next[0]) && same.has(next[1])) side(next[0] === keyB ? "buy" : "sell");
    else picker.open(next[0], next[1]);
  }
  pay.addEventListener("click", () => open("pay"));
  get.addEventListener("click", () => open("get"));
  swapDir.addEventListener("click", () => { close(); flip(); });
  search.addEventListener("input", show);
  search.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Enter") { e.preventDefault(); list.querySelector("li[role=option]")?.dispatchEvent(new MouseEvent("mousedown")); }
  });
  search.addEventListener("blur", () => setTimeout(() => { if (!el.contains(document.activeElement)) close(); }, 150));
  return { el, paint, lockFlip: (on) => { swapDir.disabled = on; } };
}

/** Messages that wait for the wallet or the ledger: shown with a spinner and a soft glow. */
export const WAITING = /…$|Scan the QR code/;
/** A status line setter: text, kind (ok, warn, bad) and the waiting look for messages that wait. */
function statusLine(el) {
  return (t, kind = "") => { el.textContent = t || ""; el.className = `trade-status ${kind}${!kind && WAITING.test(t || "") ? " wait" : ""}`; };
}

/** Facts from the risk shield, right above the button; high risk and lookalikes need a tick. */
/** "FUZZY → XRP → RLUSD · AMM + order book" */
function routeText(r) {
  const venues = (r.venues || []).join(" + ");
  return `${(r.hops || []).join(" → ")}${r.via === "STEPS" ? " · two steps" : ""}${venues ? ` · ${venues}` : ""}`;
}

function riskWarning(p, risk) {
  if (!risk.reasons?.length && !risk.confirm) return h("div", { hidden: true });
  const box = h("div", { class: `trade-risk ${risk.level === 2 ? "bad" : "warn"}` },
    h("b", {}, risk.level === 2 ? "High risk" : "Check before you buy"),
    h("ul", {}, ...(risk.reasons || []).map((r) => h("li", {}, r))));
  if (risk.confirm) box.append(h("label", { class: "confirm" }, h("input", { type: "checkbox" }), h("span", {}, `I checked ${p.code} and its issuer myself.`)));
  if (risk.reported) box.append(h("p", { class: "note" }, "Scam reports: ", h("a", { href: "https://xrpl.to", target: "_blank", rel: "noopener noreferrer" }, "Data by xrpl.to")));
  return box;
}

/** Xaman shows a red screen without a way on for tokens on its scam list: say so before the wallet does. */
function xamanRefuses(p, risk, res) {
  if (!risk.reported || res.method !== "XAMAN") return "";
  return `${p.iou ? "A token of this pool" : p.code} is reported as a scam. Xaman refuses to sign for tokens on its scam list, so it can't be traded with a Xaman wallet here.`;
}

const STOPPED = "Stopped waiting here. If you still sign the open request in Xaman, it goes through and shows in your history.";

/**
 * The Cancel link under a Xaman QR code. Xaman refuses to cancel a request that is already open on the phone (after
 * the 60 seconds it may still be signed): then the card says so and offers to stop waiting here. stop() frees the card.
 */
function cancelLink(url, stop) {
  const btn = h("button", { type: "button", class: "linkish" }, "Cancel");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const res = await api(url, { method: "POST", body: {} });
    if (res.ok && res.canceled) { btn.textContent = "Canceling…"; return; } // the next status check closes it
    if (!res.ok && res.status !== 409) { btn.disabled = false; btn.textContent = "Cancel (try again)"; return; }
    const note = h("p", { class: "note warn" }, res.ok
      ? "Xaman can't cancel a request that is already open on your phone. Decline it in Xaman: until then it can still be signed."
      : "It was already signed: the ledger's answer comes here.");
    const off = h("button", { type: "button", class: "linkish" }, "Stop waiting here");
    off.addEventListener("click", stop);
    btn.replaceWith(...(res.ok ? [note, off] : [note]));
  });
  return btn;
}

// ---------- signing, shared by Order (Swap keeps its own steps) ----------

/**
 * Start a request and follow it to the ledger's answer. base: "/order". body: what the server builds the
 * transaction from. ui: { setStatus, progress, pin, method, stopped() }. Returns the final status answer.
 */
export async function signFlow(base, body, ui) {
  const idOf = (x) => x.order_id || x.liquidity_id || x.swap_id || x.feature_pay_id;
  let id = "", gaveUp = false;
  if (ui.method === "WEBAUTHN") {
    const post = (path, b) => apiOk(`${base}/passkey/${path}`, { method: "POST", body: b });
    try {
      await signPrepared({
        account: wallet(),
        source: "universe_order",
        getPin: async () => {
          if (!ui.pin.value) throw Object.assign(new Error("PIN required"), { code: "VAULT_PIN_REQUIRED" });
          return ui.pin.value;
        },
        onStatus: (t) => ui.setStatus(t),
        start: async (credentialId) => { const x = await post("start", { ...body, credential_id: credentialId }); id = idOf(x); return x; },
        finish: (b) => post("finish", b)
      });
    } catch (err) {
      ui.pin.value = "";
      if (!id) throw Object.assign(new Error(passkeyErrorMessage(err, "Could not sign.")), { data: err.data });
      ui.setStatus(passkeyErrorMessage(err, "It failed."), "bad");
    }
    ui.pin.value = "";
  } else {
    ui.setStatus("Creating the request…");
    const x = await apiOk(`${base}/start`, { method: "POST", body });
    id = idOf(x);
    if (x.provider === "XAMAN") {
      ui.progress.replaceChildren(...[h("img", { src: x.qr, alt: "QR code for Xaman", width: "180", height: "180" }),
        x.open_url ? h("a", { href: x.open_url, target: "_blank", rel: "noopener noreferrer" }, "Open in Xaman") : null,
        cancelLink(`${base}/withdraw/${id}`, () => { gaveUp = true; })].filter(Boolean));
      ui.progress.hidden = false;
      ui.setStatus("Scan the QR code with Xaman or open the request on your phone.");
    } else {
      ui.setStatus("Confirm in your wallet app…");
    }
  }
  const started = Date.now();
  let first = true;
  while (!ui.stopped() && !gaveUp && Date.now() - started < 25 * 60 * 1000) {
    if (!first) await sleep(2000);
    first = false;
    const res = await api(`${base}/status/${id}`);
    if (!res.ok) { if (res.status === 404) return { status: "failed", message: "The request is no longer known. Check your account before trying again." }; continue; }
    if (res.status === "submitted") ui.progress.hidden = true;
    if (res.final) { ui.progress.hidden = true; return res; }
    if (!gaveUp) ui.setStatus(res.message);
  }
  ui.progress.hidden = true;
  if (gaveUp) return { status: "stopped", message: STOPPED };
  return { status: "expired", message: "No answer from the wallet. Check your account before trying again." };
}

// ---------- Order: a limit order at your price ----------

const EXPIRY = [["none", "until canceled"], ["1d", "1 day"], ["7d", "7 days"], ["30d", "30 days"]];

function orderView(p, risk) {
  if (!wallet()) return { el: connectView(p) };
  const st = { side: "buy", info: null, stopped: false, busy: false, typing: null, checked: null, vault: null };
  const el = h("div", { class: "trade-order" });
  const off = h("p", { class: "trade-off", hidden: true });
  const sideBuy = h("button", { type: "button", class: "tside buy", "aria-pressed": "true" }, `Buy ${p.code}`);
  const sideSell = h("button", { type: "button", class: "tside sell", "aria-pressed": "false" }, `Sell ${p.code}`);
  const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": `Amount of ${p.code}` });
  const have = h("small", { class: "have" }, "…");
  const quick = h("div", { class: "quick" });
  const price = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": `Price in XRP per ${p.code}` });
  const nudges = h("div", { class: "quick" });
  const expiry = h("select", { "aria-label": "Valid for" }, ...EXPIRY.map(([v, t]) => h("option", { value: v }, t)));
  const total = h("div", { class: "trade-out" }, h("small", {}, "You give"), h("b", {}, "–"));
  const lines = h("dl", { class: "trade-facts" });
  const farOk = h("input", { type: "checkbox" });
  const farBox = h("label", { class: "confirm", hidden: true }, farOk, h("span", {}, ""));
  const riskBox = riskWarning(p, risk);
  const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "PIN of your passkey wallet", "aria-label": "PIN", hidden: true });
  const go = h("button", { type: "button", class: "trade-go buy", disabled: true }, `Place buy order`);
  const status = h("p", { class: "trade-status", role: "status" });
  const progress = h("div", { class: "trade-progress", hidden: true });
  const openBox = h("div", { class: "trade-open" });
  el.append(off, h("div", { class: "tsides" }, sideBuy, sideSell),
    h("div", { class: "amount" }, amount, h("span", { class: "unit" }, p.code)), h("div", { class: "row" }, have, quick),
    h("div", { class: "amount" }, price, h("span", { class: "unit" }, `XRP per ${p.code}`)), h("div", { class: "row" }, h("small", { class: "have" }, "Price"), nudges),
    h("label", { class: "slip" }, "Valid for ", expiry),
    total, lines, farBox, riskBox, pin, go, status, progress, openBox);

  const setStatus = statusLine(status);
  const poolPrice = () => (st.info?.price_token_per_xrp ? 1 / st.info.price_token_per_xrp : null); // XRP per token
  const sig = (v) => String(Number(Number(v).toPrecision(6)));
  const body = () => ({ pool: p.id, side: st.side, amount: amount.value.trim().replace(",", "."), price: price.value.trim().replace(",", "."), expiry: expiry.value, price_confirmed: farOk.checked });

  function updateGo() {
    const needRisk = st.side === "buy" && risk.confirm && !riskBox.querySelector("input")?.checked;
    go.disabled = !st.checked || st.busy || needRisk || (!farBox.hidden && !farOk.checked) || !!off.textContent;
    go.textContent = st.side === "buy" ? "Place buy order" : "Place sell order";
    go.className = `trade-go ${st.side}`;
  }
  function showHave() {
    const i = st.info;
    if (!i) return;
    have.textContent = st.side === "buy" ? `Available: ${fmt(i.xrp_available)} XRP` : `You hold: ${fmt(i.token_balance)} ${p.code}`;
    quick.replaceChildren(...(st.side === "sell" ? SELL_SHARES.map((s) => h("button", { type: "button", onclick: () => { amount.value = cut6(s === 100 ? i.token_balance : (num(i.token_balance) * s) / 100); schedule(0); } }, `${s} %`)) : []));
    const ref = poolPrice();
    nudges.replaceChildren(...(ref ? [["Pool", 1], ...(st.side === "buy" ? [["−1 %", 0.99], ["−5 %", 0.95]] : [["+1 %", 1.01], ["+5 %", 1.05]])].map(([t, f]) => h("button", { type: "button", onclick: () => { price.value = sig(ref * f); schedule(0); } }, t)) : []));
  }
  function setSide(side) {
    st.side = side;
    sideBuy.setAttribute("aria-pressed", String(side === "buy"));
    sideSell.setAttribute("aria-pressed", String(side === "sell"));
    farOk.checked = false;
    showHave();
    schedule(0);
  }
  sideBuy.addEventListener("click", () => setSide("buy"));
  sideSell.addEventListener("click", () => setSide("sell"));
  for (const x of [amount, price]) x.addEventListener("input", () => schedule());
  expiry.addEventListener("change", () => schedule(0));
  farOk.addEventListener("change", updateGo);
  riskBox.querySelector("input")?.addEventListener("change", updateGo);

  function schedule(delay = TYPE_DELAY_MS) { clearTimeout(st.typing); st.typing = setTimeout(check, delay); }

  async function check() {
    const b = body();
    const give = num(b.amount) * num(b.price);
    total.lastChild.textContent = give > 0 ? (st.side === "buy" ? `${fmt(give)} XRP` : `${fmt(b.amount)} ${p.code}`) : "–";
    total.firstChild.textContent = "You give";
    st.checked = null; lines.replaceChildren(); farBox.hidden = true;
    if (!(num(b.amount) > 0) || !(num(b.price) > 0) || off.textContent) { updateGo(); return; }
    const res = await api("/order/check", { method: "POST", body: b });
    if (st.stopped || JSON.stringify(b) !== JSON.stringify(body())) return;
    if (!res.ok) { setStatus(res.error || "This order is not possible.", "bad"); updateGo(); return; }
    setStatus("");
    st.checked = true;
    lines.replaceChildren(...res.lines.filter(([k]) => k !== "You give").flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
    if (res.price_warning) { farBox.lastChild.textContent = res.price_warning; farBox.hidden = false; }
    updateGo();
  }

  async function loadInfo() {
    const res = await api(`/swap/info?pool=${encodeURIComponent(p.id)}`);
    if (st.stopped) return;
    if (!res.ok) { setOff(res.error || "Orders are not available right now."); return; }
    st.info = res;
    let reason = res.enabled ? "" : res.reason || "Orders are not available right now.";
    if (!reason && res.method === "WEBAUTHN") {
      try { st.vault = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet() }); } catch { st.vault = null; }
      if (!st.vault?.found || !st.vault.vault_ready) reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to trade.";
      pin.hidden = st.vault?.vault_strategy !== "PIN_VAULT";
    }
    if (!reason && res.activated === false) reason = "Activate the wallet first: receive at least the base reserve.";
    if (!reason && res.token_frozen) reason = `${p.code} is frozen for your account by its issuer.`;
    if (!reason) reason = xamanRefuses(p, risk, res);
    setOff(reason);
    if (!price.value && poolPrice()) price.value = sig(poolPrice());
    showHave();
    loadOpen();
  }
  function setOff(reason) {
    off.textContent = reason || "";
    off.hidden = !reason;
    for (const x of [amount, price, expiry, sideBuy, sideSell]) x.disabled = !!reason;
    updateGo();
  }

  async function loadOpen() {
    const res = await api(`/order/open?pool=${encodeURIComponent(p.id)}`);
    if (st.stopped || !res.ok) return;
    openBox.replaceChildren(...(res.orders.length ? [
      h("h4", {}, `Your open ${p.code} orders`),
      h("ul", { class: "list" }, ...res.orders.map((o) => h("li", { class: "static open-order" },
        h("span", { class: `chip ${o.side === "buy" ? "ok" : "bad"}` }, o.side),
        h("span", {}, `${fmt(o.side === "buy" ? o.get.amount : o.give.amount)} ${p.code} at ${fmt(o.price_xrp_per_token, 10)} XRP`, o.expires_at ? h("small", {}, ` until ${new Date(o.expires_at).toLocaleDateString()}`) : null),
        h("button", { type: "button", class: "linkish", onclick: () => run({ pool: p.id, cancel: o.sequence }, `Cancel order #${o.sequence}`) }, "Cancel"))))] : []));
  }

  async function run(b, what) {
    if (st.busy) return;
    st.busy = true;
    updateGo();
    let res;
    try {
      res = await signFlow("/order", b, { setStatus, progress, pin, method: st.info?.method, stopped: () => st.stopped });
    } catch (err) {
      setStatus(err.message || `${what}: could not start.`, "bad");
      st.busy = false;
      updateGo();
      return;
    }
    st.busy = false;
    const ok = res.status === "success";
    setStatus(res.message || (ok ? "Done." : "Nothing changed."), ok ? "ok" : "bad");
    if (res.explorer_url) status.append(" ", h("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer" }, "View on the explorer"));
    if (ok && b.cancel === undefined) { amount.value = ""; farOk.checked = false; st.checked = null; }
    loadInfo();
    document.dispatchEvent(new CustomEvent("wallet:changed"));
    updateGo();
  }
  go.addEventListener("click", () => run(body(), "Order"));

  loadInfo();
  return { el, stop: () => { st.stopped = true; clearTimeout(st.typing); } };
}

// ---------- Liquidity: add to the pool, take out again ----------

const MODES = (code) => [["both", `XRP + ${code}`], ["xrp", "XRP only"], ["token", `${code} only`]];
const OUT_SHARES = [25, 50, 75, 100];

function liquidityView(p, risk) {
  if (!wallet()) return { el: connectView(p) };
  const st = { side: "deposit", mode: "both", info: null, stopped: false, busy: false, typing: null, checked: null, vault: null, limit: 100 };
  const el = h("div", { class: "trade-liq" });
  const off = h("p", { class: "trade-off", hidden: true });
  const pos = h("div", { class: "trade-pos" }, h("small", {}, "Your liquidity"), h("b", {}, "…"));
  const sideAdd = h("button", { type: "button", class: "tside buy", "aria-pressed": "true" }, "Add");
  const sideOut = h("button", { type: "button", class: "tside sell", "aria-pressed": "false" }, "Take out");
  const modes = h("div", { class: "trade-modes", role: "radiogroup", "aria-label": "What to add or take out" });
  const amount = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0", "aria-label": "Amount" });
  const unit = h("span", { class: "unit" }, "XRP");
  const amountBox = h("div", { class: "amount" }, amount, unit);
  const have = h("small", { class: "have" }, "…");
  const quick = h("div", { class: "quick" });
  const out = h("div", { class: "trade-out" }, h("small", {}, ""), h("b", {}, "–"));
  const facts = h("dl", { class: "trade-facts" });
  const slip = h("input", { type: "range", min: "0", max: "1000", step: "10", value: "100", "aria-label": "Slippage" });
  const slipOut = h("span", {}, "1 %");
  const slipBox = h("label", { class: "slip", title: "How far the pool may move before the ledger refuses (nothing changes then)" }, "Slippage ", slipOut, slip);
  const impactOk = h("input", { type: "checkbox" });
  const impactBox = h("label", { class: "confirm", hidden: true }, impactOk, h("span", {}, ""));
  const riskBox = riskWarning(p, risk);
  const pin = h("input", { type: "password", inputmode: "numeric", autocomplete: "off", placeholder: "PIN of your passkey wallet", "aria-label": "PIN", hidden: true });
  const go = h("button", { type: "button", class: "trade-go buy", disabled: true }, "Add liquidity");
  const status = h("p", { class: "trade-status", role: "status" });
  const progress = h("div", { class: "trade-progress", hidden: true });
  const extra = h("div", { class: "trade-extra" }); // fee vote and auction slot, for liquidity providers
  const note = h("p", { class: "note" }, `Liquidity providers earn a share of every trade's fee in this pool. When the price of ${p.code} moves, the mix of XRP and ${p.code} you can take out changes with it, and can be worth less than simply holding both (impermanent loss).`);
  el.append(off, pos, h("div", { class: "tsides" }, sideAdd, sideOut), modes, amountBox, h("div", { class: "row" }, have, quick),
    out, facts, slipBox, impactBox, riskBox, pin, go, status, progress, extra, note);

  const setStatus = statusLine(status);
  const typed = () => amount.value.trim().replace(",", ".").replace(/\s*%$/, "");
  const body = () => ({ pool: p.id, action: st.side, mode: st.mode, ...(st.side === "deposit" ? { amount: typed() } : { percent: typed() }), limit_bps: st.limit, impact_confirmed: impactOk.checked });
  const price = () => (st.info?.reserves?.xrp > 0 ? st.info.reserves.token / st.info.reserves.xrp : null); // token per XRP

  function updateGo() {
    const needRisk = st.side === "deposit" && risk.confirm && !riskBox.querySelector("input")?.checked;
    go.disabled = !st.checked || st.busy || needRisk || (!impactBox.hidden && !impactOk.checked) || !!off.textContent;
    go.textContent = st.side === "deposit" ? "Add liquidity" : "Take out liquidity";
    go.className = `trade-go ${st.side === "deposit" ? "buy" : "sell"}`;
  }
  function showPosition() {
    const ps = st.info?.position;
    pos.lastChild.textContent = ps ? `${fmt(ps.lp)} LP tokens · ${fmt(ps.share * 100, 4)} % of the pool` : "None in this pool yet";
    pos.querySelector(".sub")?.remove();
    if (ps) pos.append(h("small", { class: "sub" }, `Worth about ${fmt(ps.xrp)} XRP + ${fmt(ps.token)} ${p.code} now`));
  }
  function showModes() {
    modes.replaceChildren(...MODES(p.code).map(([m, t]) => h("button", { type: "button", role: "radio", "aria-checked": String(st.mode === m), onclick: () => { st.mode = m; amount.value = ""; impactOk.checked = false; showInputs(); schedule(0); } }, t)));
  }
  function showInputs() {
    const i = st.info;
    showModes();
    slipBox.hidden = st.side === "withdraw" && st.mode === "both";
    if (st.side === "withdraw") {
      unit.textContent = "%";
      amount.setAttribute("aria-label", "Share of your LP tokens to take out, in percent");
      have.textContent = i?.position ? `Your LP tokens: ${fmt(i.position.lp)}` : "You have no LP tokens here";
      quick.replaceChildren(...OUT_SHARES.map((s) => h("button", { type: "button", onclick: () => { amount.value = String(s); schedule(0); } }, `${s} %`)));
      return;
    }
    const tokenSide = st.mode === "token";
    unit.textContent = tokenSide ? p.code : "XRP";
    amount.setAttribute("aria-label", tokenSide ? `Amount of ${p.code}` : "Amount of XRP");
    if (!i) return;
    const xrpAvail = num(i.xrp_available);
    const tokBal = num(i.token_balance);
    have.textContent = tokenSide ? `You hold: ${fmt(tokBal)} ${p.code}` : st.mode === "both" ? `Available: ${fmt(xrpAvail)} XRP · ${fmt(tokBal)} ${p.code}` : `Available: ${fmt(xrpAvail)} XRP`;
    let max = tokenSide ? tokBal : Math.max(0, xrpAvail - 0.01);
    if (st.mode === "both" && price()) max = Math.min(max, (tokBal / price()) * 0.995); // keep the slippage room on the token side
    const presets = tokenSide ? [25, 50, 100].map((s) => [`${s} %`, (tokBal * s) / 100]) : [...["10", "50", "100"].map((v) => [v, num(v)]), ["Max", max]];
    quick.replaceChildren(...presets.filter(([, v]) => v > 0 && v <= max + 1e-9).map(([t, v]) => h("button", { type: "button", onclick: () => { amount.value = cut6(v); schedule(0); } }, t)));
  }
  function setSide(side) {
    st.side = side;
    sideAdd.setAttribute("aria-pressed", String(side === "deposit"));
    sideOut.setAttribute("aria-pressed", String(side === "withdraw"));
    amount.value = "";
    impactOk.checked = false;
    setStatus("");
    showInputs();
    schedule(0);
  }
  sideAdd.addEventListener("click", () => setSide("deposit"));
  sideOut.addEventListener("click", () => setSide("withdraw"));
  amount.addEventListener("input", () => schedule());
  slip.addEventListener("input", () => { st.limit = Number(slip.value); slipOut.textContent = pct(st.limit); schedule(); });
  impactOk.addEventListener("change", updateGo);
  riskBox.querySelector("input")?.addEventListener("change", updateGo);

  function schedule(delay = TYPE_DELAY_MS) { clearTimeout(st.typing); st.typing = setTimeout(check, delay); }

  function estimate() {
    // A first figure while the server checks: both sides in the pool's ratio.
    const v = num(typed());
    if (st.side !== "deposit" || st.mode !== "both" || !(v > 0) || !price()) return "–";
    return `${fmt(v)} XRP + ${fmt(v * price())} ${p.code}`;
  }

  async function check() {
    const b = body();
    st.checked = null; facts.replaceChildren(); impactBox.hidden = true;
    out.firstChild.textContent = st.side === "deposit" ? "You add" : "You get about";
    out.lastChild.textContent = estimate();
    const v = num(typed());
    if (!(v > 0) || off.textContent) { updateGo(); return; }
    const res = await api("/liquidity/check", { method: "POST", body: b });
    if (st.stopped || JSON.stringify(b) !== JSON.stringify(body())) return;
    if (!res.ok) { setStatus(res.error || "This is not possible right now.", "bad"); updateGo(); return; }
    setStatus("");
    st.checked = true;
    const pv = res.preview;
    out.lastChild.textContent = [pv.xrp > 0 ? `${fmt(pv.xrp)} XRP` : null, pv.token > 0 ? `${fmt(pv.token)} ${p.code}` : null].filter(Boolean).join(" + ") || "–";
    facts.replaceChildren(...res.lines.filter(([k]) => k !== "You add" && k !== "You get about").flatMap(([k, val]) => [h("dt", {}, k), h("dd", { class: k === "Swap inside the pool" && pv.impact_bps > 100 ? "warn" : null }, val)]));
    if (res.impact_warning) { impactBox.lastChild.textContent = `${res.impact_warning} I understand.`; impactBox.hidden = false; }
    updateGo();
  }

  async function loadInfo() {
    const res = await api(`/liquidity/info?pool=${encodeURIComponent(p.id)}`);
    if (st.stopped) return;
    if (!res.ok) { setOff(res.error || "Liquidity is not available right now."); pos.hidden = true; return; }
    st.info = res;
    pos.hidden = false;
    let reason = res.enabled ? "" : res.reason || "Liquidity is not available right now.";
    if (!reason && res.method === "WEBAUTHN") {
      try { st.vault = await (await loadSeedVault()).getVaultMeta({ walletAddress: wallet() }); } catch { st.vault = null; }
      if (!st.vault?.found || !st.vault.vault_ready) reason = "The key of this passkey wallet is stored in the browser where you created it. Open this site in that browser to trade.";
      pin.hidden = st.vault?.vault_strategy !== "PIN_VAULT";
    }
    if (!reason && res.activated === false) reason = "Activate the wallet first: receive at least the base reserve.";
    setOff(reason);
    showPosition();
    showInputs();
    showExtra(reason);
  }

  // ----- fee vote and auction slot (only for liquidity providers of this pool) -----
  function showExtra(reason) {
    const i = st.info;
    if (!i?.position || reason) { extra.replaceChildren(); return; }
    extra.replaceChildren(voteBox(i), slotBox(i));
  }
  /** A small form that is checked on the server and signed like the rest: { el }. */
  function actionBox(title, intro, controls, makeBody, label) {
    const facts2 = h("dl", { class: "trade-facts" });
    const status2 = h("p", { class: "trade-status", role: "status" });
    const progress2 = h("div", { class: "trade-progress", hidden: true });
    const btn = h("button", { type: "button", class: "trade-go", disabled: true }, label);
    const say = statusLine(status2);
    let checked = false, busy = false;
    const check2 = async () => {
      checked = false; btn.disabled = true; facts2.replaceChildren();
      const b = makeBody();
      if (!b) return;
      const res = await api("/liquidity/check", { method: "POST", body: b });
      if (st.stopped || JSON.stringify(b) !== JSON.stringify(makeBody())) return;
      if (!res.ok) { say(res.error || "Not possible right now.", "bad"); return; }
      say("");
      facts2.replaceChildren(...res.lines.filter(([k]) => k !== "Memo").flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]));
      checked = true; btn.disabled = busy;
    };
    btn.addEventListener("click", async () => {
      if (!checked || busy) return;
      busy = true; btn.disabled = true;
      let res;
      try {
        res = await signFlow("/liquidity", makeBody(), { setStatus: say, progress: progress2, pin, method: st.info?.method, stopped: () => st.stopped });
      } catch (err) { say(err.message || "Could not start.", "bad"); busy = false; btn.disabled = !checked; return; }
      busy = false;
      const ok = res.status === "success";
      say(res.message || (ok ? "Done." : "Nothing changed."), ok ? "ok" : "bad");
      if (res.explorer_url) status2.append(" ", h("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer" }, "View on the explorer"));
      if (ok) setTimeout(loadInfo, 1500);
    });
    const el = h("section", { class: "trade-box" }, h("h4", {}, title), h("p", { class: "box-intro" }, intro), ...controls, facts2, btn, status2, progress2);
    return { el, check: check2 };
  }
  function voteBox(i) {
    const v = i.votes;
    const fee = h("input", { type: "text", inputmode: "decimal", autocomplete: "off", value: String(v.mine ?? Number(i.trading_fee_pct.toFixed(3))), "aria-label": "Your fee vote in percent" });
    const presets = h("div", { class: "quick" });
    let typing = null;
    const box = actionBox("Fee vote",
      `Pool fee ${fmt(i.trading_fee_pct, 3)} % · ${v.count} of ${v.slots} votes · your weight ${fmt(v.weight_pct, 3)} %${v.mine !== null ? ` · your vote ${fmt(v.mine, 3)} %` : ""}.${v.counts ? "" : " All vote slots belong to bigger liquidity providers: your vote would not count yet."}`,
      [h("div", { class: "amount" }, fee, h("span", { class: "unit" }, "%")), h("div", { class: "row" }, h("small", { class: "have" }, "0 % to 1 %"), presets)],
      () => { const f = fee.value.trim().replace(",", "."); return f ? { pool: p.id, action: "vote", fee: f } : null; }, "Vote");
    presets.replaceChildren(...[["Now", Number(i.trading_fee_pct.toFixed(3))], ["0.3", 0.3], ["0.5", 0.5], ["1", 1]].map(([t, val]) => h("button", { type: "button", onclick: () => { fee.value = String(val); box.check(); } }, t === "Now" ? t : `${t} %`)));
    fee.addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(box.check, TYPE_DELAY_MS); });
    box.check();
    return box.el;
  }
  function slotBox(i) {
    const s = i.slot;
    const who = s.yours ? `You hold it until ${new Date(s.expires).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}.`
      : s.free ? "The slot is free." : `Held by ${s.holder.slice(0, 6)}… until ${new Date(s.expires).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}; outbidding refunds part of their price.`;
    const box = actionBox("Auction slot",
      `${who} The holder trades in this pool at ${fmt(s.discounted_fee_pct, 3)} % instead of ${fmt(i.trading_fee_pct, 3)} % for 24 hours. Price now about ${fmt(s.price_xrp, 4)} XRP in LP tokens; it pays off from about ${s.pays_off_from_xrp ? fmt(s.pays_off_from_xrp, 0) : "–"} XRP of your own trades here.`,
      [], () => (s.yours ? null : { pool: p.id, action: "bid", limit_bps: 500 }), s.yours ? "You hold the slot" : "Bid for the slot");
    box.check();
    return box.el;
  }
  function setOff(reason) {
    off.textContent = reason || "";
    off.hidden = !reason;
    for (const x of [amount, slip, sideAdd, sideOut]) x.disabled = !!reason;
    updateGo();
  }

  async function run() {
    if (st.busy) return;
    st.busy = true;
    updateGo();
    let res;
    try {
      res = await signFlow("/liquidity", body(), { setStatus, progress, pin, method: st.info?.method, stopped: () => st.stopped });
    } catch (err) {
      setStatus(err.message || "Could not start.", "bad");
      st.busy = false;
      updateGo();
      return;
    }
    st.busy = false;
    const ok = res.status === "success";
    setStatus(res.message || (ok ? "Done." : "Nothing changed."), ok ? "ok" : "bad");
    if (res.explorer_url) status.append(" ", h("a", { href: res.explorer_url, target: "_blank", rel: "noopener noreferrer" }, "View on the explorer"));
    if (ok) { amount.value = ""; impactOk.checked = false; st.checked = null; facts.replaceChildren(); out.lastChild.textContent = "–"; }
    loadInfo();
    document.dispatchEvent(new CustomEvent("wallet:changed"));
    updateGo();
  }
  go.addEventListener("click", run);

  loadInfo();
  return { el, stop: () => { st.stopped = true; clearTimeout(st.typing); } };
}
