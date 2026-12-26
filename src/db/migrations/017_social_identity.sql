-- Social login (Sprint 15): an X or Google account that joined with a new passkey wallet. One account belongs to one
-- wallet. Kept: the provider's user id and the public name; a Google e-mail only as a hash. No tokens.
CREATE TABLE IF NOT EXISTS `social_identity` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `provider` varchar(8) NOT NULL,
  `provider_user_id` varchar(64) NOT NULL,
  `user_id` bigint unsigned NOT NULL,
  `wallet_address` varchar(64) NOT NULL,
  `display_name` varchar(100) DEFAULT NULL,
  `email_hash` char(64) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_social_provider_user` (`provider`, `provider_user_id`),
  KEY `idx_social_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
