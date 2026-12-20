-- Address book: the user's own saved recipients for Send. Private to the user; nothing here is shared.
CREATE TABLE IF NOT EXISTS `address_book` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint unsigned NOT NULL,
  `name` varchar(80) NOT NULL,
  `address` varchar(64) NOT NULL,
  `destination_tag` int unsigned DEFAULT NULL,
  `group_name` varchar(40) DEFAULT NULL,
  `note` varchar(500) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_address_book_user` (`user_id`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
