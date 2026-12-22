// Liquidity (AMM universe, phase 3c): what the node knows about a pool and about the user's share of it.
// Read fresh for every check (a pool changes with every trade); the pool's token comes from the node, never the page.
import { request } from "../xrpl/client.js";
import * as swaps from "./swaps.js";
import * as lq from "../xrpl/liquidity.js";

/** The pool from amm_info: { account, issue (the token: currency, issuer, code), ...poolFromAmm }. Throws POOL_* errors like poolToken(). */
export async function poolState(account) {
  const { token } = await swaps.poolToken(account); // checks the address and that it is an XRP pool
  let amm;
  try {
    amm = (await request({ command: "amm_info", amm_account: account, ledger_index: "validated" })).result?.amm;
  } catch (err) {
    if (["actNotFound", "actMalformed", "ammNotFound", "invalidParams"].includes(err?.data?.error)) throw Object.assign(new Error("This pool does not exist on the network this site uses."), { code: "POOL_NOT_FOUND" });
    throw err;
  }
  const pool = lq.poolFromAmm(amm, token);
  if (!pool) throw Object.assign(new Error("This pool does not exist on the network this site uses."), { code: "POOL_NOT_FOUND" });
  return { account, issue: token, ...pool };
}

/** The user's LP tokens of this pool (the trust line to the pool account), or null. */
export async function lpLine(wallet, pool) {
  let lines;
  try {
    lines = (await request({ command: "account_lines", account: wallet, peer: pool.account, ledger_index: "validated" })).result?.lines || [];
  } catch (err) {
    if (err?.data?.error === "actNotFound") return null;
    throw err;
  }
  const l = lines.find((x) => x.currency === pool.lp.currency && x.account === pool.account);
  return l ? { balance: Number(l.balance), value: String(l.balance) } : null;
}

/** Everything a check needs: the pool, the account (XRP, token line, issuer) and the LP line. */
export async function readLiquidity(wallet, poolAccount) {
  const pool = await poolState(poolAccount);
  const [acct, lp] = await Promise.all([swaps.readSwapAccount(wallet, pool.issue), lpLine(wallet, pool)]);
  return { pool, acct, lp };
}

/** The user's share of the pool: LP tokens, share and what they are worth now. */
export function position(pool, lp) {
  if (!lp || !(lp.balance > 0) || !(pool.lp_supply > 0)) return null;
  const t = lp.balance / pool.lp_supply;
  return { lp: lp.value, share: t, xrp: pool.xrp * t, token: pool.token * t, value_xrp: 2 * pool.xrp * t };
}
