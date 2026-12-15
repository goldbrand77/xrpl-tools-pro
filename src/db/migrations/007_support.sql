-- Support messages sent from the /support form. Admins read them in Admin -> Messages.
-- The sender's IP is stored only as a keyed hash (rate limits and abuse checks), never in clear text.
CREATE TABLE IF NOT EXISTS `support_message` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `ticket` varchar(16) NOT NULL,
  `topic` varchar(24) NOT NULL,
  `name` varchar(80) NOT NULL DEFAULT '',
  `email` varchar(254) NOT NULL DEFAULT '',
  `wallet_address` varchar(64) DEFAULT NULL,
  `subject` varchar(120) NOT NULL,
  `message` text NOT NULL,
  `status` varchar(12) NOT NULL DEFAULT 'NEW',
  `ip_hash` char(16) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_support_ticket` (`ticket`),
  KEY `idx_support_status` (`status`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
