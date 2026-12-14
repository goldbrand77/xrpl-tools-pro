-- Sprint 2: first-admin setup wizard + module registry cache.

-- One row (id = 1). The setup code is stored only as SHA-256; it is single use and expires.
CREATE TABLE IF NOT EXISTS `setup_state` (
  `id` tinyint NOT NULL,
  `code_hash` char(64) DEFAULT NULL,
  `expires_at` timestamp NULL DEFAULT NULL,
  `attempts` int NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `claimed_by` varchar(64) DEFAULT NULL,
  `claimed_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Last verified registry document from the hub (id = 1), shown when the hub is unreachable.
CREATE TABLE IF NOT EXISTS `registry_cache` (
  `id` tinyint NOT NULL,
  `url` varchar(512) NOT NULL,
  `document` mediumtext,
  `signature` varchar(255) DEFAULT NULL,
  `key_id` varchar(64) DEFAULT NULL,
  `issued_at` timestamp(3) NULL DEFAULT NULL,
  `fetched_at` timestamp NULL DEFAULT NULL,
  `last_attempt_at` timestamp NULL DEFAULT NULL,
  `last_error` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
