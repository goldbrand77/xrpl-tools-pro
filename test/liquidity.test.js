// Liquidity in an XRP pool (AMM universe, phase 3c) against a fake XRPL node and a replaced Xaman.
// The pool comes from the node's amm_info; the server builds AMMDeposit / AMMWithdraw and checks the ledger's answer.
import { test, before, after, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import xrpl from "xrpl";
import { resetDatabase, newAgent, loginAs, teardown } from "./helpers/setup.js";
import { getJson, setJson } from "../src/db/redis.js";
import { startFakeXrpl, LEDGER } from "./helpers/fake-xrpl.js";
import { saveGroup, resetSettingsCache } from "../src/services/settings.js";
import * as lq from "../src/xrpl/liquidity.js";

const { Payload } = createRequire(import.meta.url)("xumm-sdk/dist/src/Payload.js");
const KEY = "00000000-0000-4000-8000-000000000000";
const TXID = "AB".repeat(32);
let created = [];
mock.method(Payload.prototype, "create", async (body) => {
  created.push(body);
  return { uuid: `00000000-0000-4000-8000-${String(created.length).padStart(12, "0")}`, refs: { qr_png: "qr" }, next: { always: "x" } };
});
mock.method(Payload.prototype, "get", async () => ({ meta: { resolved: false }, payload: { tx_type: "AMMDeposit" }, response: {} }));

const ARMY = "41524D5900000000000000000000000000000000";
const LPT = "03ABCDEF0123456789ABCDEF0123456789ABCDEF";
const issuer = xrpl.Wallet.generate().classicAddress;
const pool = xrpl.Wallet.generate().classicAddress;
const me = xrpl.Wallet.generate().classicAddress;
let line = null; // the user's ARMY balance, null = no trust line
let lp = null; // the user's LP tokens, null = none
let ledgerTx = null; // what the node answers for `tx`
let node, agent;

const POOL = { xrp: 50_000, token: 2_500_000, lp_supply: 300_000, lp: { currency: LPT, issuer: pool }, fee: 0.005, fee_units: 500, frozen: false, votes: [], slot: null };

before(async () => {
  node = await startFakeXrpl({
    amm_info: (req) => {
      if (req.amm_account !== pool) throw Object.assign(new Error("not found"), { error: "actNotFound" });
      return { amm: { account: pool, amount: "50000000000", amount2: { currency: ARMY, issuer, value: "2500000" }, lp_token: { currency: LPT, issuer: pool, value: "300000" }, trading_fee: 500,
        vote_slots: [{ account: issuer, trading_fee: 500, vote_weight: 50000 }], auction_slot: { account: issuer, price: { currency: LPT, issuer: pool, value: "100" }, expiration: "2020-01-01T00:00:00+0000", discounted_fee: 50, time_interval: 20 } } };
    },
    account_info: (req) => (req.account === issuer
      ? { account_data: { Account: issuer, Flags: 0, Balance: "1000000000" } }
      : { account_data: { Account: req.account, Balance: "100000000000", OwnerCount: 0, Flags: 0, Sequence: 5 } }),
    account_lines: (req) => {
      if (req.peer === pool) return { lines: lp === null ? [] : [{ account: pool, currency: LPT, balance: lp, limit: "0" }] };
      return { lines: line === null ? [] : [{ account: issuer, currency: ARMY, balance: line, limit: "1000000000000000", freeze_peer: false }] };
    },
    tx: () => {
      if (!ledgerTx) throw Object.assign(new Error("not found"), { error: "txnNotFound" });
      return ledgerTx;
    }
  });
  Object.assign(process.env, { XRPL_NODE_PRIMARY: node.url, XRPL_NODE_FALLBACK: node.url, PRICE_SHOW: "false" });
  await resetDatabase();
  resetSettingsCache();
  await saveGroup("xaman", { "xaman.enabled": "1", "xaman.api_key": KEY, "xaman.api_secret": KEY }, { actor: "t" });
  await saveGroup("swap", { "swap.enabled": "1", "swap.max_xrp": "100000", "swap.max_per_hour": "1000", "swap.fee_percent": "0", "swap.fee_account": "", "swap.fee_destination_tag": "" }, { actor: "t" });
  agent = await newAgent();
  await loginAs(agent, me, "XAMAN");
});
after(async () => { await teardown(); await node.close(); });

const check = (body) => agent.postJson("/api/v1/liquidity/check", { pool, ...body });
async function start(body) {
  created = [];
  const r = await agent.postJson("/api/v1/liquidity/start", { pool, ...body });
  return { r, tx: created[0]?.txjson, instruction: created[0]?.custom_meta?.instruction };
}

describe("liquidity", () => {
  test("the tab gets the pool and the user's share from the node", async () => {
    line = "1000";
    lp = "3000";
    const r = await agent.get(`/api/v1/liquidity/info?pool=${pool}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.reserves, { xrp: 50_000, token: 2_500_000 });
    assert.equal(r.body.trading_fee_pct, 0.5);
    assert.equal(r.body.position.lp, "3000");
    assert.equal(r.body.position.share, 0.01);
    assert.equal(r.body.position.xrp, 500);
    assert.equal(r.body.position.token, 25_000);
  });

  test("add both: AMMDeposit two assets, XRP exact, the token capped with the slippage", async () => {
    line = "1000";
    lp = null;
    const c = (await check({ action: "deposit", mode: "both", amount: "10" })).body;
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.equal(c.preview.token, 500);
    assert.ok(c.lines.some(([k, v]) => k === "LP token line" && /0\.2 XRP/.test(v)));
    const { r, tx, instruction } = await start({ action: "deposit", mode: "both", amount: "10" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([tx.TransactionType, tx.Flags, tx.Amount, tx.Amount2], ["AMMDeposit", lq.DEPOSIT.TWO_ASSET, "10000000", { currency: ARMY, issuer, value: "505" }]);
    assert.deepEqual([tx.Asset, tx.Asset2], [{ currency: "XRP" }, { currency: ARMY, issuer }]);
    assert.equal(Buffer.from(tx.Memos[0].Memo.MemoData, "hex").toString(), "Added liquidity with XRPL TOOLS by xrpl.army");
    assert.match(instruction, /Add liquidity: 10 XRP and up to 505 ARMY/);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
  });

  test("add one side: exactly the LP tokens for at most the amount", async () => {
    line = "1000";
    const { r, tx } = await start({ action: "deposit", mode: "xrp", amount: "100", limit_bps: 100 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(tx.Flags, lq.DEPOSIT.ONE_ASSET_LP_TOKEN);
    assert.equal(tx.Amount, "100000000");
    const want = lq.lpForOneAsset(POOL, "xrp", 100) * 0.99;
    assert.equal(tx.LPTokenOut.currency, LPT);
    assert.equal(tx.LPTokenOut.issuer, pool);
    assert.ok(Math.abs(Number(tx.LPTokenOut.value) - want) < 1e-6, `${tx.LPTokenOut.value} vs ${want}`);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    const t = await start({ action: "deposit", mode: "token", amount: "200" });
    assert.deepEqual(t.tx.Amount, { currency: ARMY, issuer, value: "200" });
  });

  test("refusals before signing: no token, too little token, too little XRP, bad input", async () => {
    line = null;
    assert.equal((await check({ action: "deposit", mode: "token", amount: "5" })).body.code, "TRUST_LINE");
    line = "100";
    assert.equal((await check({ action: "deposit", mode: "both", amount: "10" })).body.code, "INSUFFICIENT_TOKEN");
    assert.equal((await check({ action: "deposit", mode: "xrp", amount: "99999" })).body.code, "INSUFFICIENT_XRP");
    assert.equal((await check({ action: "deposit", mode: "xrp", amount: "-1" })).body.code, "INVALID_LIQUIDITY");
    assert.equal((await check({ action: "steal", mode: "xrp", amount: "1" })).body.code, "INVALID_LIQUIDITY");
    assert.equal((await agent.postJson("/api/v1/liquidity/check", { pool: xrpl.Wallet.generate().classicAddress, action: "deposit", mode: "xrp", amount: "1" })).body.code, "POOL_NOT_FOUND");
  });

  test("a large one-sided deposit needs a tick", async () => {
    line = "1000";
    const c = (await check({ action: "deposit", mode: "xrp", amount: "20000" })).body;
    assert.ok(c.preview.impact_bps > lq.IMPACT_CONFIRM_BPS, JSON.stringify(c.preview));
    assert.match(c.impact_warning, /both sides avoids it/);
    assert.equal((await start({ action: "deposit", mode: "xrp", amount: "20000" })).r.body.code, "IMPACT_CONFIRM");
    assert.equal((await start({ action: "deposit", mode: "xrp", amount: "20000", impact_confirmed: true })).r.status, 200);
  });

  test("take out: all of both sides, part as XRP with a minimum, nothing without LP tokens", async () => {
    lp = null;
    assert.equal((await check({ action: "withdraw", mode: "both", percent: "50" })).body.code, "NO_LP");
    lp = "3000";
    line = "1000";
    const all = await start({ action: "withdraw", mode: "both", percent: "100" });
    assert.equal(all.r.status, 200, JSON.stringify(all.r.body));
    assert.deepEqual([all.tx.TransactionType, all.tx.Flags, all.tx.LPTokenIn], ["AMMWithdraw", lq.WITHDRAW.ALL, undefined]);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(all.tx)));
    const half = await start({ action: "withdraw", mode: "xrp", percent: "50", limit_bps: 100 });
    assert.equal(half.tx.Flags, lq.WITHDRAW.ONE_ASSET_LP_TOKEN);
    assert.deepEqual(half.tx.LPTokenIn, { currency: LPT, issuer: pool, value: "1500" });
    const least = Math.floor(lq.outForOneAsset(POOL, "xrp", 1500) * 0.99 * 1e6);
    assert.equal(half.tx.Amount, String(least));
    assert.match(half.instruction, /return 1500 LP tokens \(50 %\)/);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(half.tx)));
    const part = await start({ action: "withdraw", mode: "both", percent: "25" });
    assert.deepEqual([part.tx.Flags, part.tx.LPTokenIn.value, part.tx.Amount], [lq.WITHDRAW.LP_TOKEN, "750", undefined]);
  });

  test("taking out the token without a trust line notes the new line", async () => {
    lp = "3000";
    line = null;
    const c = (await check({ action: "withdraw", mode: "token", percent: "10" })).body;
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.ok(c.lines.some(([k, v]) => k === "Trust line" && /New ARMY trust line/.test(v)));
  });

  test("success only from the validated ledger, with what really changed", async () => {
    line = "1000";
    lp = null;
    const { r, tx } = await start({ action: "deposit", mode: "both", amount: "10" });
    const id = r.body.liquidity_id;
    const row = await getJson(`liquidity:${id}`);
    await setJson(`liquidity:${id}`, { ...row, status: "submitted", tx_hash: TXID }, 600);
    ledgerTx = {
      validated: true, ledger_index: LEDGER + 2, hash: TXID,
      tx_json: { ...tx, Fee: "12", Sequence: 5 },
      meta: { TransactionResult: "tesSUCCESS", AffectedNodes: [
        { ModifiedNode: { LedgerEntryType: "AccountRoot", FinalFields: { Account: me, Balance: String(100_000_000_000 - 10_000_000 - 12) }, PreviousFields: { Balance: "100000000000" } } },
        { ModifiedNode: { LedgerEntryType: "RippleState", FinalFields: { Balance: { currency: ARMY, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: "500" }, LowLimit: { currency: ARMY, issuer: me, value: "0" }, HighLimit: { currency: ARMY, issuer, value: "0" } }, PreviousFields: { Balance: { currency: ARMY, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: "1000" } } } },
        { CreatedNode: { LedgerEntryType: "RippleState", NewFields: { Balance: { currency: LPT, issuer: "rrrrrrrrrrrrrrrrrrrrBZbvji", value: "60" }, LowLimit: { currency: LPT, issuer: me, value: "0" }, HighLimit: { currency: LPT, issuer: pool, value: "0" } } } }
      ] }
    };
    const s = await agent.get(`/api/v1/liquidity/status/${id}`);
    ledgerTx = null;
    assert.equal(s.body.status, "success", JSON.stringify(s.body));
    assert.equal(s.body.message, "Liquidity added: 10 XRP and 500 ARMY. You got 60 LP tokens.");
  });
});

describe("fee vote and auction slot", () => {
  test("the tab shows the votes and the slot priced now", async () => {
    lp = "3000";
    line = "1000";
    const r = (await agent.get(`/api/v1/liquidity/info?pool=${pool}`)).body;
    assert.deepEqual([r.votes.count, r.votes.mine, r.votes.counts], [1, null, true]);
    assert.equal(r.votes.weight_pct, 1);
    assert.equal(r.slot.free, true, "expired in 2020");
    assert.equal(r.slot.price_lp, 60, "LP supply × fee / 25");
    assert.equal(r.slot.price_xrp, 20, "60 LP × 2 × 50,000 / 300,000");
    assert.equal(Math.round(r.slot.pays_off_from_xrp), 4444, "20 XRP / (0.5 % − 0.05 %)");
  });

  test("vote: AMMVote with the fee in thousandths of a percent, only for liquidity providers", async () => {
    lp = "3000";
    const c = (await check({ action: "vote", fee: "0.3" })).body;
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.ok(c.lines.some(([k, v]) => k === "Pool fee after" && /^about 0\.496 %$/.test(v)), JSON.stringify(c.lines));
    const { r, tx } = await start({ action: "vote", fee: "0.3" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([tx.TransactionType, tx.TradingFee, tx.Asset2], ["AMMVote", 300, { currency: ARMY, issuer }]);
    assert.equal(Buffer.from(tx.Memos[0].Memo.MemoData, "hex").toString(), "Voted on the pool fee with XRPL TOOLS by xrpl.army");
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    assert.equal((await check({ action: "vote", fee: "1.5" })).body.code, "INVALID_LIQUIDITY");
    lp = null;
    assert.equal((await check({ action: "vote", fee: "0.3" })).body.code, "NO_LP");
  });

  test("bid: AMMBid with at most the price plus the margin, paid in LP tokens", async () => {
    lp = "3000";
    const { r, tx } = await start({ action: "bid", limit_bps: 500 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([tx.TransactionType, tx.BidMax], ["AMMBid", { currency: LPT, issuer: pool, value: "63" }]);
    assert.equal(tx.BidMin, undefined);
    assert.doesNotThrow(() => xrpl.validate(structuredClone(tx)));
    lp = "50";
    assert.equal((await check({ action: "bid" })).body.code, "INSUFFICIENT_LP");
  });

  test("the ledger's rules: 8 vote slots, the smallest holder makes room; the slot price decays over 24 hours", () => {
    const votes = Array.from({ length: 8 }, (_, i) => ({ account: `r${i}`, fee_units: 1000, weight: 1000 + i * 100 }));
    const full = { ...POOL, votes };
    assert.equal(lq.voteEffect(full, me, 300, 0).counts, false, "1 ‰ weight < the smallest slot");
    const big = lq.voteEffect(full, me, 30_000, 0);
    assert.equal(big.counts, true);
    assert.equal(big.weight, 10_000);
    assert.ok(big.fee_units_after < 1000);
    const now = Date.UTC(2026, 0, 1);
    const held = { ...POOL, slot: { account: issuer, price: 100, expires: now + 12 * 3600_000, discounted_fee_units: 50 } };
    assert.equal(lq.auctionSlot(held, now).price, 100 * 1.05 * (1 - 0.5 ** 60) + 60, "half way: almost the full refundable price");
    assert.equal(lq.auctionSlot(held, now + 12 * 3600_000).free, true, "expired: free at the minimum price");
    const fresh = { ...POOL, slot: { ...held.slot, expires: now + 24 * 3600_000 - 60_000 } };
    assert.equal(lq.auctionSlot(fresh, now).price, 100 * 1.05 + 60, "first interval");
  });

  test("before signing: a vote or bid is exactly the approved one", () => {
    const token = { currency: ARMY, issuer };
    const v = lq.buildLiquidity({ account: me, req: lq.parseLiquidityRequest({ action: "vote", fee: "0.25" }), pool: POOL, token, lpBalance: 100 }).tx;
    assert.equal(lq.liquidityInScope({ ...v, Fee: "12" }, v), true);
    assert.equal(lq.liquidityInScope({ ...v, TradingFee: 1000 }, v), false);
    const b = lq.buildLiquidity({ account: me, req: lq.parseLiquidityRequest({ action: "bid" }), pool: POOL, token, lpBalance: 1000 }).tx;
    assert.equal(lq.liquidityInScope(b, b), true);
    assert.equal(lq.liquidityInScope({ ...b, BidMax: { ...b.BidMax, value: "999" } }, b), false);
    assert.equal(lq.liquidityInScope({ ...b, AuthAccounts: [{ AuthAccount: { Account: issuer } }] }, b), false);
  });
});

describe("liquidity maths and scope", () => {
  test("numbers for the ledger: 15 significant digits, cut, never an exponent", () => {
    assert.equal(lq.sigDown(1234.5678), "1234.5678");
    assert.equal(lq.sigDown(1 / 3), "0.333333333333333");
    assert.equal(lq.sigDown(1.5e-9), "0.0000000015");
    assert.equal(lq.sigDown(12345678901234567890), "12345678901234500000");
    assert.equal(lq.sigDown(0), null);
  });

  test("the ledger's formulas: no fee gives the plain square-root rule; out after in gives less back", () => {
    const free = { ...POOL, fee: 0 };
    const t = lq.lpForOneAsset(free, "xrp", 1000);
    assert.ok(Math.abs(t - 300_000 * (Math.sqrt(1 + 1000 / 50_000) - 1)) < 1e-6);
    assert.ok(Math.abs(lq.outForOneAsset(free, "xrp", 3000) - 50_000 * (1 - 0.99 ** 2)) < 1e-6);
    const got = lq.lpForOneAsset(POOL, "xrp", 1000);
    const after = { ...POOL, xrp: POOL.xrp + 1000, lp_supply: POOL.lp_supply + got };
    assert.ok(lq.outForOneAsset(after, "xrp", got) < 1000);
    assert.equal(lq.outForOneAsset(POOL, "token", POOL.lp_supply), POOL.token);
  });

  test("before signing: exactly the approved transaction", () => {
    const req = lq.parseLiquidityRequest({ action: "deposit", mode: "both", amount: "10" });
    const { tx } = lq.buildLiquidity({ account: me, req, pool: POOL, token: { currency: ARMY, issuer }, tokenBalance: 1000 });
    const ready = { ...tx, Fee: "12", Sequence: 5, LastLedgerSequence: 1020 };
    const expected = { ...tx, Sequence: 5, LastLedgerSequence: 1020 };
    assert.equal(lq.liquidityInScope(ready, expected), true);
    assert.equal(lq.liquidityInScope({ ...ready, Amount: "20000000" }, expected), false);
    assert.equal(lq.liquidityInScope({ ...ready, Amount2: { ...ready.Amount2, value: "9999" } }, expected), false);
    assert.equal(lq.liquidityInScope({ ...ready, Flags: lq.DEPOSIT.ONE_ASSET_LP_TOKEN }, expected), false);
    assert.equal(lq.liquidityInScope({ ...ready, Destination: issuer }, expected), false);
    assert.equal(lq.liquidityInScope({ ...ready, Fee: "5000000" }, expected), false);
    assert.equal(lq.liquidityInScope({ ...ready, TransactionType: "AMMWithdraw" }, expected), false);
  });

  test("an empty pool is refused", () => {
    const req = lq.parseLiquidityRequest({ action: "deposit", mode: "xrp", amount: "10" });
    assert.equal(lq.buildLiquidity({ account: me, req, pool: { ...POOL, lp_supply: 0 }, token: { currency: ARMY, issuer } }).code, "POOL_EMPTY");
  });
});
