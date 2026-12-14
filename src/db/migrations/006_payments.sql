-- Sprint 3: Send and receive. One row per payment started from the Wallet page (all providers).
-- No keys and no signed blobs from external wallets are stored; the ledger is the source of truth.
CREATE TABLE IF NOT EXISTS `payment_log` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `send_uid` varchar(40) NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `provider` varchar(16) NOT NULL,
  `destination` varchar(64) NOT NULL,
  `amount_drops` bigint unsigned NOT NULL,
  `destination_tag` int unsigned DEFAULT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'PENDING',
  `tx_hash` char(64) DEFAULT NULL,
  `ledger_index` bigint unsigned DEFAULT NULL,
  `error_code` varchar(64) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_send_uid` (`send_uid`),
  KEY `idx_payment_wallet` (`wallet_address`, `created_at`),
  KEY `idx_payment_status` (`status`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
