-- Settings of installed modules (defined in their module.json, changed under Admin -> Modules).
CREATE TABLE IF NOT EXISTS `module_setting` (
  `module_id` varchar(64) NOT NULL,
  `setting_key` varchar(40) NOT NULL,
  `setting_value` varchar(500) NOT NULL,
  `changed_by` varchar(64) DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`module_id`, `setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
