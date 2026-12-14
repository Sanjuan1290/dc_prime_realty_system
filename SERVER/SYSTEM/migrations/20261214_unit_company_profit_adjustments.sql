CREATE TABLE IF NOT EXISTS lot_project_unit_company_profit_adjustments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lot_project_account_id BIGINT UNSIGNED NOT NULL,
  profit_account_id BIGINT UNSIGNED NOT NULL,
  approval_request_id BIGINT UNSIGNED NOT NULL,
  submitted_by_user_id INT UNSIGNED NOT NULL,
  approved_by_user_id INT UNSIGNED NOT NULL,
  effective_date DATE NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason VARCHAR(500) NOT NULL,
  old_rate DECIMAL(7,4) NOT NULL,
  new_rate DECIMAL(7,4) NOT NULL,
  old_amount DECIMAL(14,2) NOT NULL,
  new_amount DECIMAL(14,2) NOT NULL,
  before_stages JSON NOT NULL,
  after_stages JSON NOT NULL,
  UNIQUE KEY uq_unit_profit_adjustment_approval (approval_request_id),
  KEY idx_unit_profit_adjustment_effective (profit_account_id, effective_date, id),
  CONSTRAINT fk_unit_profit_adjustment_account FOREIGN KEY (lot_project_account_id)
    REFERENCES lot_project_accounts (lot_project_account_id) ON DELETE RESTRICT,
  CONSTRAINT fk_unit_profit_adjustment_profit FOREIGN KEY (profit_account_id)
    REFERENCES lot_project_network_profit_accounts (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS lot_project_transferred_release_payees (
  release_id INT UNSIGNED NOT NULL PRIMARY KEY,
  original_payee_id INT UNSIGNED NOT NULL,
  CONSTRAINT fk_transfer_payee_release FOREIGN KEY (release_id)
    REFERENCES lot_project_commission_releases (lot_project_commission_release_id) ON DELETE RESTRICT,
  CONSTRAINT fk_transfer_payee_seller FOREIGN KEY (original_payee_id)
    REFERENCES accredited_sellers (accredited_seller_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
