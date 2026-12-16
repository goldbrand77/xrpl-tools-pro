-- Changes a module asked a user to sign (trust lines, offers, account settings). One row per request that went to a wallet.
-- No keys and no signed blobs from external wallets are stored; the ledger is the source of truth.
CREATE TABLE IF NOT EXISTS `sign_log` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `sign_uid` char(32) NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `module_id` varchar(64) NOT NULL,
  `provider` varchar(16) NOT NULL,
  `tx_type` varchar(32) NOT NULL,
  `title` varchar(200) NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'PENDING',
  `tx_hash` char(64) DEFAULT NULL,
  `ledger_index` bigint unsigned DEFAULT NULL,
  `error_code` varchar(64) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sign_uid` (`sign_uid`),
  KEY `idx_sign_wallet` (`wallet_address`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
