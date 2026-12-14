-- Core: accounts, connect sessions, WalletConnect storage.
-- Accounts and login sessions.
-- session_id stores SHA-256(cookie token), never the raw token; sessions expire.

CREATE TABLE IF NOT EXISTS `user_account` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `wallet_address` varchar(64) NOT NULL,
  `role` varchar(16) NOT NULL DEFAULT 'user',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_user_account_wallet` (`wallet_address`),
  KEY `idx_user_account_last_seen` (`last_seen`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `connect_sessions` (
  `session_id` char(64) NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `provider` enum('XAMAN','WALLETCONNECT','WEBAUTHN') NOT NULL,
  `provider_meta` json DEFAULT NULL,
  `connected_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` datetime NOT NULL,
  PRIMARY KEY (`session_id`),
  KEY `idx_connect_sessions_wallet` (`wallet_address`),
  KEY `idx_connect_sessions_provider` (`provider`),
  KEY `idx_connect_sessions_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `connect_wc_storage` (
  `storage_key` varchar(512) NOT NULL,
  `storage_value` longtext NOT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`storage_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
