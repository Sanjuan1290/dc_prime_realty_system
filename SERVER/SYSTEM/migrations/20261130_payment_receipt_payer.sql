-- Keep existing payments unchanged. Their receipts use the principal buyer as a fallback.
SET @payment_received_from_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lot_project_payments'
    AND COLUMN_NAME = 'lot_project_payment_received_from');
SET @payment_received_from_ddl = IF(@payment_received_from_exists = 0,
  'ALTER TABLE lot_project_payments ADD COLUMN lot_project_payment_received_from VARCHAR(255) NULL', 'SELECT 1');
PREPARE payment_received_from_stmt FROM @payment_received_from_ddl;
EXECUTE payment_received_from_stmt;
DEALLOCATE PREPARE payment_received_from_stmt;
