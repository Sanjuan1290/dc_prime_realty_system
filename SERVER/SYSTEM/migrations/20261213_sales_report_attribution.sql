SET @sales_attribution_sql = IF(
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
    AND table_name = 'lot_project_reservation_demographics' AND column_name = 'seller_attribution'),
  'SELECT 1',
  'ALTER TABLE lot_project_reservation_demographics ADD COLUMN seller_attribution JSON NULL'
);
PREPARE sales_attribution_stmt FROM @sales_attribution_sql;
EXECUTE sales_attribution_stmt;
DEALLOCATE PREPARE sales_attribution_stmt;

