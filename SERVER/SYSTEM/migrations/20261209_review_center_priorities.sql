-- Review Center Phase 3. Run on the SYSTEM schema, in one SQL connection.
-- Keep the original activity timestamp and any previously assigned priority.
-- Classify existing rows by action. Historical buyer-profile edits retain the
-- conservative action priority when the original field data may be incomplete.

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operational_reviews' AND COLUMN_NAME = 'priority'),
  'SELECT 1', 'ALTER TABLE operational_reviews ADD COLUMN priority ENUM(''low'',''normal'',''high'') NOT NULL DEFAULT ''normal''');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operational_reviews' AND COLUMN_NAME = 'automatic_priority'),
  'SELECT 1', 'ALTER TABLE operational_reviews ADD COLUMN automatic_priority ENUM(''low'',''normal'',''high'') NULL');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'protected_change_requests' AND COLUMN_NAME = 'priority'),
  'SELECT 1', 'ALTER TABLE protected_change_requests ADD COLUMN priority ENUM(''low'',''normal'',''high'') NOT NULL DEFAULT ''normal''');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'protected_change_requests' AND COLUMN_NAME = 'automatic_priority'),
  'SELECT 1', 'ALTER TABLE protected_change_requests ADD COLUMN automatic_priority ENUM(''low'',''normal'',''high'') NULL');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_cases' AND COLUMN_NAME = 'severity'),
  'SELECT 1', 'ALTER TABLE audit_cases ADD COLUMN severity ENUM(''low'',''moderate'',''high'') NULL');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

SET @review_high_actions = CONCAT(
  'payment.create_with_penalty_waiver,payment.full_settlement_charge_review,payment.edit,payment.void',
  ',payment.lmf_waiver,payment.penalty_extension.create,payment.penalty_extension.update,payment.penalty_correction.create',
  ',payment.penalty_waiver.create,payment.penalty_restore,commission.adjust_unit,commission.assigned_seller_change',
  ',commission.release,commission.hold,commission.unhold,cancellation.settle',
  ',cancellation.void_unpaid,buyer_profile.edit,reservation.controlled_correction,reservation.correct_unit',
  ',cancellation.start,cancellation.cancel,listing.edit,listing.bulk_edit',
  ',listing.bulk_protected_edit,listing.delete,listing.import_undo,project.settings.update',
  ',listing.protected_edit,cancellation.release_unit,network.rates.update,network.members.import.undo',
  ',network.members.bulk_edit,seller.manager_restore,seller.manager_replace'
);

UPDATE operational_reviews
SET priority = CASE WHEN FIND_IN_SET(action_key, @review_high_actions) > 0 THEN 'high'
                              WHEN action_key = 'network.edit' THEN 'low' ELSE 'normal' END,
    automatic_priority = CASE WHEN FIND_IN_SET(action_key, @review_high_actions) > 0 THEN 'high'
                              WHEN action_key = 'network.edit' THEN 'low' ELSE 'normal' END,
    updated_at = updated_at
WHERE automatic_priority IS NULL;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'operational_reviews' AND INDEX_NAME = 'idx_review_priority_queue'),
  'SELECT 1', 'ALTER TABLE operational_reviews ADD INDEX idx_review_priority_queue (status, priority, created_at)');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

UPDATE protected_change_requests
SET priority = CASE WHEN FIND_IN_SET(action_key, @review_high_actions) > 0 THEN 'high'
                              WHEN action_key = 'network.edit' THEN 'low' ELSE 'normal' END,
    automatic_priority = CASE WHEN FIND_IN_SET(action_key, @review_high_actions) > 0 THEN 'high'
                              WHEN action_key = 'network.edit' THEN 'low' ELSE 'normal' END,
    updated_at = updated_at
WHERE automatic_priority IS NULL;

SET @review_priority_ddl = IF(EXISTS (SELECT 1 FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'protected_change_requests' AND INDEX_NAME = 'idx_review_priority_queue'),
  'SELECT 1', 'ALTER TABLE protected_change_requests ADD INDEX idx_review_priority_queue (status, priority, created_at)');
PREPARE review_priority_stmt FROM @review_priority_ddl;
EXECUTE review_priority_stmt;
DEALLOCATE PREPARE review_priority_stmt;

CREATE TABLE IF NOT EXISTS protected_change_priority_events (
  protected_change_priority_event_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  protected_change_request_id BIGINT UNSIGNED NOT NULL,
  actor_user_id INT UNSIGNED NOT NULL,
  actor_role VARCHAR(80) NOT NULL,
  previous_priority ENUM('low','normal','high') NOT NULL,
  new_priority ENUM('low','normal','high') NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_apr_priority_history (protected_change_request_id, protected_change_priority_event_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
