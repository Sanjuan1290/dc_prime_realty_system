CREATE TABLE IF NOT EXISTS lot_project_listing_combinations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  project_id INT UNSIGNED NOT NULL,
  primary_listing_id INT UNSIGNED NOT NULL,
  members JSON NOT NULL,
  created_by INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME DEFAULT NULL,
  ended_by INT UNSIGNED DEFAULT NULL,
  KEY combination_project (project_id, ended_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS lot_project_combination_accounts (
  account_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  combination_id BIGINT UNSIGNED NOT NULL,
  documents JSON NOT NULL,
  reservation_snapshot JSON NOT NULL,
  KEY combination_accounts (combination_id),
  CONSTRAINT combination_account_group_fk FOREIGN KEY (combination_id)
    REFERENCES lot_project_listing_combinations (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS lot_project_active_combination_members (
  listing_id INT UNSIGNED NOT NULL PRIMARY KEY,
  combination_id BIGINT UNSIGNED NOT NULL,
  KEY active_combination (combination_id, listing_id),
  CONSTRAINT active_combination_group_fk FOREIGN KEY (combination_id)
    REFERENCES lot_project_listing_combinations (id),
  CONSTRAINT active_combination_listing_fk FOREIGN KEY (listing_id)
    REFERENCES lot_project_listings (lot_project_listing_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
