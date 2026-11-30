-- An unclassified listing keeps a NULL value until a classification is assigned.
SET @listing_classification_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'lot_project_listings'
    AND COLUMN_NAME = 'lot_project_listing_classification');
SET @listing_classification_ddl = IF(@listing_classification_exists = 0,
  'ALTER TABLE lot_project_listings ADD COLUMN lot_project_listing_classification VARCHAR(100) NULL', 'SELECT 1');
PREPARE listing_classification_stmt FROM @listing_classification_ddl;
EXECUTE listing_classification_stmt;
DEALLOCATE PREPARE listing_classification_stmt;
