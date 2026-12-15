-- Built-in modules that an admin switches on (Sprint 4: the coding agent is the first one).
-- No row, or enabled = 0: the module is off and nothing of it is reachable.
CREATE TABLE IF NOT EXISTS `module_state` (
  `module_id` varchar(64) NOT NULL,
  `enabled` tinyint(1) NOT NULL DEFAULT 0,
  `changed_by` varchar(64) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`module_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
