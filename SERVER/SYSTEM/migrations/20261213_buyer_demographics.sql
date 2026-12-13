SET @sql = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
    AND table_name = 'lot_project_client_profiles' AND column_name = 'structured_addresses'),
  'SELECT 1',
  'ALTER TABLE lot_project_client_profiles ADD COLUMN structured_addresses JSON NULL'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS lot_project_reservation_demographics (
  reservation_history_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  contract_date DATE NOT NULL,
  buyer_age SMALLINT UNSIGNED DEFAULT NULL,
  present_location JSON DEFAULT NULL,
  KEY reservation_demographics_contract_date (contract_date),
  CONSTRAINT reservation_demographics_history_fk FOREIGN KEY (reservation_history_id)
    REFERENCES lot_project_reservation_history(lot_project_reservation_history_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
