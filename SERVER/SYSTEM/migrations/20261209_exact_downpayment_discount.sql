-- Run on the SYSTEM schema in one connection.
-- NULL preserves percentage-based discounts for existing reservations.
SET @dp_discount_ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lot_project_client_profiles' AND COLUMN_NAME='soa_dp_discount_amount'
), 'SELECT 1', 'ALTER TABLE lot_project_client_profiles ADD COLUMN soa_dp_discount_amount DECIMAL(14,2) NULL AFTER soa_dp_discount_percentage');
PREPARE dp_discount_stmt FROM @dp_discount_ddl;
EXECUTE dp_discount_stmt;
DEALLOCATE PREPARE dp_discount_stmt;
