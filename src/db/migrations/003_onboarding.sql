-- Passkey wallet onboarding: account activation state + audit log.
-- Passkey wallet onboarding: sessions and their audit log.

CREATE TABLE IF NOT EXISTS `onboarding_account_state` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint NOT NULL,
  `wallet_address` varchar(128) NOT NULL,
  `ledger_state` enum('UNFUNDED','FUNDED','UNKNOWN') NOT NULL DEFAULT 'UNKNOWN',
  `last_checked_at` datetime DEFAULT NULL,
  `first_funded_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_onboarding_account_state_user` (`user_id`),
  UNIQUE KEY `uniq_onboarding_account_state_wallet` (`wallet_address`),
  KEY `idx_onboarding_account_state_status_check` (`ledger_state`,`last_checked_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `onboarding_audit_log` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `user_id` bigint DEFAULT NULL,
  `provider` enum('X','GOOGLE','PASSKEY') DEFAULT NULL,
  `event` varchar(64) NOT NULL,
  `status` enum('SUCCESS','FAILED','BLOCKED') NOT NULL DEFAULT 'SUCCESS',
  `details_json` json DEFAULT NULL,
  `error_message` varchar(255) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_onboarding_audit_user_created` (`user_id`,`created_at`),
  KEY `idx_onboarding_audit_provider_event_created` (`provider`,`event`,`created_at`),
  KEY `idx_onboarding_audit_status_created` (`status`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
