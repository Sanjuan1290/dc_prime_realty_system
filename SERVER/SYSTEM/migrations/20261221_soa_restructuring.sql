-- Historical migration only. SOA restructuring is withdrawn and this file must not be applied.
CREATE TABLE IF NOT EXISTS lot_project_soa_restructurings (
  lot_project_account_id BIGINT UNSIGNED NOT NULL,
  version INT UNSIGNED NOT NULL,
  protected_change_request_id BIGINT UNSIGNED NOT NULL,
  authorization_verification_id BIGINT UNSIGNED NOT NULL,
  operational_review_id BIGINT UNSIGNED NOT NULL,
  applied_by_user_id INT UNSIGNED NOT NULL,
  applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  before_snapshot_json JSON NOT NULL,
  after_snapshot_json JSON NOT NULL,
  PRIMARY KEY (lot_project_account_id, version),
  UNIQUE KEY uq_soa_restructure_apr (protected_change_request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Portable across MySQL and TiDB and safe to rerun.
SET @seed_soa = NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='lot_project_client_profiles' AND column_name='soa_restructuring_version');
SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='lot_project_payment_schedules' AND column_name='soa_replaced_by_version'),
  'SELECT 1', 'ALTER TABLE lot_project_payment_schedules ADD COLUMN soa_replaced_by_version INT UNSIGNED DEFAULT NULL');
PREPARE soa_ddl FROM @ddl;
EXECUTE soa_ddl;
DEALLOCATE PREPARE soa_ddl;
SET @ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
  AND table_name='lot_project_payment_schedules' AND column_name='soa_created_in_version'),
  'SELECT 1', 'ALTER TABLE lot_project_payment_schedules ADD COLUMN soa_created_in_version INT UNSIGNED DEFAULT NULL');
PREPARE soa_ddl FROM @ddl;
EXECUTE soa_ddl;
DEALLOCATE PREPARE soa_ddl;

START TRANSACTION;
INSERT IGNORE INTO role_permission_defaults (role, permission_key, allowed)
SELECT defaults.role, defaults.permission_key, 1 FROM (
  SELECT 'system_admin' AS role, 'lot_project.soa_restructuring.history' AS permission_key
  UNION ALL SELECT 'system_admin','lot_project.soa_restructuring.request'
  UNION ALL SELECT 'system_admin','lot_project.soa_restructuring.authorize'
  UNION ALL SELECT 'system_admin','lot_project.soa_restructuring.apply'
  UNION ALL SELECT 'accounting_head','lot_project.soa_restructuring.history'
  UNION ALL SELECT 'sales_head','lot_project.soa_restructuring.history'
  UNION ALL SELECT 'operations_head','lot_project.soa_restructuring.history'
  UNION ALL SELECT 'marketing_head','lot_project.soa_restructuring.history'
  UNION ALL SELECT 'accounting_head','lot_project.soa_restructuring.approve'
  UNION ALL SELECT 'auditor','lot_project.soa_restructuring.history'
  UNION ALL SELECT 'auditor','lot_project.soa_restructuring.audit'
) defaults WHERE @seed_soa;

-- Seed just the new keys for existing users. Keep any existing grants or denials.
INSERT IGNORE INTO user_permissions (user_id, permission_key, allowed)
SELECT u.id, d.permission_key, 1 FROM users u
JOIN role_permission_defaults d ON d.role=u.role AND d.allowed=1
WHERE d.permission_key IN ('lot_project.soa_restructuring.history',
  'lot_project.soa_restructuring.approve','lot_project.soa_restructuring.audit')
AND u.role IN ('accounting_head','sales_head','operations_head','marketing_head','auditor') AND @seed_soa;
COMMIT;

SET @ddl = IF(@seed_soa, 'ALTER TABLE lot_project_client_profiles ADD COLUMN soa_restructuring_version INT UNSIGNED NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE soa_ddl FROM @ddl;
EXECUTE soa_ddl;
DEALLOCATE PREPARE soa_ddl;
