-- Extra principal receipts store their split and the SOA version they created.
ALTER TABLE lot_project_payments
  MODIFY COLUMN lot_project_payment_type
    ENUM('reservation','downpayment','monthly_amortization','legal_misc','advance_payment','balloon','full_payment','other','extra_principal') NOT NULL;

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
  AND table_name = 'lot_project_payments' AND column_name = 'lot_project_payment_principal_json'),
  'SELECT 1', 'ALTER TABLE lot_project_payments ADD COLUMN lot_project_payment_principal_json JSON DEFAULT NULL');
PREPARE extra_principal_stmt FROM @ddl;
EXECUTE extra_principal_stmt;
DEALLOCATE PREPARE extra_principal_stmt;

SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
  AND table_name = 'lot_project_payment_schedules' AND column_name = 'principal_prepayment_retired'),
  'SELECT 1', 'ALTER TABLE lot_project_payment_schedules ADD COLUMN principal_prepayment_retired TINYINT UNSIGNED NOT NULL DEFAULT 0');
PREPARE extra_principal_stmt FROM @ddl;
EXECUTE extra_principal_stmt;
DEALLOCATE PREPARE extra_principal_stmt;
