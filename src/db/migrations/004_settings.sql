-- Admin panel settings + admin audit log.
-- Resolution order at runtime: app_setting (DB) -> env -> default (see src/config/settings.js).
-- Secret values are AES-256-GCM encrypted with SETTINGS_ENC_KEY; audit log never stores values.

CREATE TABLE IF NOT EXISTS `app_setting` (
  `setting_key` varchar(96) NOT NULL,
  `value_json` text NOT NULL,
  `is_secret` tinyint(1) NOT NULL DEFAULT 0,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `admin_audit_log` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `account` varchar(64) NOT NULL,
  `action` varchar(48) NOT NULL,
  `setting_key` varchar(96) DEFAULT NULL,
  `ip_hash` char(16) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_admin_audit_created` (`created_at`),
  KEY `idx_admin_audit_account` (`account`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
