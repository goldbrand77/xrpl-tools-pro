-- Swaps from a pool card in the AMM universe (Phase 3): any token in its XRP pool. Empty for XRP <-> RLUSD.
ALTER TABLE `swap_log`
  ADD COLUMN `token_currency` varchar(40) DEFAULT NULL AFTER `direction`,
  ADD COLUMN `token_issuer` varchar(64) DEFAULT NULL AFTER `token_currency`,
  ADD COLUMN `pool_account` varchar(64) DEFAULT NULL AFTER `token_issuer`;
