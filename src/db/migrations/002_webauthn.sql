-- WebAuthn: credentials, challenges, sign intents, audit log.
-- Passkeys: credentials, challenges, sign intents and their audit log.

CREATE TABLE IF NOT EXISTS `webauthn_credential` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `credential_id` varchar(512) NOT NULL,
  `credential_public_key` longtext NOT NULL,
  `aaguid` varchar(64) DEFAULT NULL,
  `sign_count` bigint unsigned NOT NULL DEFAULT 0,
  `transports` varchar(255) DEFAULT NULL,
  `uv_required` tinyint(1) NOT NULL DEFAULT 1,
  `discoverable` tinyint(1) NOT NULL DEFAULT 1,
  `status` enum('ACTIVE','REVOKED') NOT NULL DEFAULT 'ACTIVE',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `last_used_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_webauthn_credential_id` (`credential_id`),
  KEY `idx_webauthn_credential_user` (`user_id`,`status`),
  KEY `idx_webauthn_credential_wallet` (`wallet_address`,`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;


CREATE TABLE IF NOT EXISTS `webauthn_challenge` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `challenge_uid` varchar(64) NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) DEFAULT NULL,
  `purpose` enum('REGISTER','ASSERTION','TX_SIGN') NOT NULL,
  `challenge_hash` char(64) NOT NULL,
  `expires_at` datetime NOT NULL,
  `consumed_at` datetime DEFAULT NULL,
  `status` enum('PENDING','CONSUMED','EXPIRED') NOT NULL DEFAULT 'PENDING',
  `context_json` json DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_webauthn_challenge_uid` (`challenge_uid`),
  KEY `idx_webauthn_challenge_user` (`user_id`,`purpose`,`status`),
  KEY `idx_webauthn_challenge_expiry` (`status`,`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;


CREATE TABLE IF NOT EXISTS `webauthn_sign_intent` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `intent_uid` varchar(64) NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `provider` enum('WEBAUTHN','XAMAN','WALLETCONNECT') NOT NULL DEFAULT 'WEBAUTHN',
  `tx_type` varchar(64) NOT NULL,
  `tx_json` json NOT NULL,
  `challenge_uid` varchar(64) DEFAULT NULL,
  `status` enum('PENDING_AUTH','AUTH_VERIFIED','SIGNED','SUBMITTED','VALIDATED','FAILED','EXPIRED') NOT NULL DEFAULT 'PENDING_AUTH',
  `signed_tx_blob` longtext DEFAULT NULL,
  `tx_hash` varchar(128) DEFAULT NULL,
  `error_code` varchar(64) DEFAULT NULL,
  `error_message` varchar(255) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `validated_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_webauthn_sign_intent_uid` (`intent_uid`),
  KEY `idx_webauthn_sign_intent_user_status` (`user_id`,`status`,`created_at`),
  KEY `idx_webauthn_sign_intent_wallet_status` (`wallet_address`,`status`,`created_at`),
  KEY `idx_webauthn_sign_intent_tx_hash` (`tx_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;


CREATE TABLE IF NOT EXISTS `webauthn_audit_log` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned DEFAULT NULL,
  `wallet_address` varchar(64) DEFAULT NULL,
  `event` varchar(64) NOT NULL,
  `status` varchar(24) NOT NULL,
  `challenge_uid` varchar(64) DEFAULT NULL,
  `intent_uid` varchar(64) DEFAULT NULL,
  `details_json` json DEFAULT NULL,
  `error_message` varchar(255) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_webauthn_audit_user_created` (`user_id`,`created_at`),
  KEY `idx_webauthn_audit_event_created` (`event`,`created_at`),
  KEY `idx_webauthn_audit_wallet_created` (`wallet_address`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
