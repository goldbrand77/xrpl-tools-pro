-- Daily check-in with the module hub: this installation's own key and the last message.
CREATE TABLE `hub_checkin` (
  `id` tinyint NOT NULL,
  `private_key` text NOT NULL,
  `public_key` char(44) NOT NULL,
  `not_before` datetime DEFAULT NULL,
  `last_try_at` datetime DEFAULT NULL,
  `last_ok_at` datetime DEFAULT NULL,
  `last_document` text DEFAULT NULL,
  `last_error` varchar(250) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
