-- The admin's login at an AI provider (Codex with a ChatGPT plan). `data` is encrypted like the secret settings.
CREATE TABLE IF NOT EXISTS `agent_login` (
  `provider` varchar(32) NOT NULL,
  `data` text NOT NULL,
  `updated_by` varchar(64) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`provider`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
