-- Route swaps (Sprint 13): token -> token without a pool that holds both. The bought token and how the swap went:
-- POOL (a token/token pool), OFFER (one offer, bridged through XRP by the ledger) or PATHS (a Payment along the paths
-- the ledger's path finding found). Empty for swaps with XRP.
ALTER TABLE `swap_log`
  ADD COLUMN `get_currency` varchar(40) DEFAULT NULL AFTER `pool_account`,
  ADD COLUMN `get_issuer` varchar(64) DEFAULT NULL AFTER `get_currency`,
  ADD COLUMN `via` varchar(8) DEFAULT NULL AFTER `get_issuer`;
