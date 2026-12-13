-- D&C Prime Realty, HR and Finance reset planner.
-- Run this file on the intended test server to generate the complete SQL batch.
-- This planner reads metadata only. It never truncates a table.
-- Review the output. Copy the reset_sql value into the same connection only
-- when plan_status is READY. Stop application writes before running the batch.
-- Existing account rows, credential hashes and permission defaults stay in place.
-- Targets are discovered from the installed schema. This includes buyer addresses,
-- reservation demographics, seller attribution and combined listings when present.

SET @dc_reset_previous_concat_limit = @@SESSION.group_concat_max_len;
SET SESSION group_concat_max_len = 1048576;

WITH
reset_schemas AS (
  SELECT 'dc_prime_realty_system_db' AS schema_name
  UNION ALL SELECT 'dc_prime_hr_db'
  UNION ALL SELECT 'dc_prime_finance_db'
),
retained AS (
  SELECT 'dc_prime_realty_system_db' AS schema_name, 'users' AS table_name, 1 AS required_table
  UNION ALL SELECT 'dc_prime_realty_system_db', 'user_permissions', 1
  UNION ALL SELECT 'dc_prime_realty_system_db', 'role_permission_defaults', 1
  UNION ALL SELECT 'dc_prime_realty_system_db', 'accredited_sellers', 0
  UNION ALL SELECT 'dc_prime_realty_system_db', 'seller_groups', 0
  UNION ALL SELECT 'dc_prime_realty_system_db', 'accredited_seller_managed_sellers', 0
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_users', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_login_identities', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_roles', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_permissions', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_role_permissions', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_user_roles', 1
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_legacy_user_map', 0
  UNION ALL SELECT 'dc_prime_finance_db', 'finance_users', 1
),
targets AS (
  SELECT t.TABLE_SCHEMA AS schema_name, t.TABLE_NAME AS table_name
  FROM information_schema.TABLES t
  JOIN reset_schemas s ON s.schema_name = t.TABLE_SCHEMA
  LEFT JOIN retained r ON r.schema_name = t.TABLE_SCHEMA AND r.table_name = t.TABLE_NAME
  WHERE t.TABLE_TYPE = 'BASE TABLE' AND r.table_name IS NULL
),
reporting_targets AS (
  SELECT table_name
  FROM targets
  WHERE schema_name = 'dc_prime_realty_system_db'
    AND table_name IN (
      'lot_project_accounts',
      'lot_project_client_profiles',
      'lot_project_reservation_history',
      'lot_project_reservation_demographics',
      'lot_project_assigned_seller_changes',
      'lot_project_listing_combinations',
      'lot_project_active_combination_members',
      'lot_project_combination_accounts',
      'lot_project_payments',
      'lot_project_commissions'
    )
),
reporting_verification AS (
  SELECT COUNT(*) AS reporting_tables_to_clear,
    GROUP_CONCAT(CONCAT('SELECT ''', table_name, ''' AS reporting_table, COUNT(*) AS rows_after_reset FROM ',
      '`dc_prime_realty_system_db`.`', table_name, '`') ORDER BY table_name SEPARATOR '\nUNION ALL\n') AS commands
  FROM reporting_targets
),
reporting_features AS (
  SELECT COALESCE(MAX(TABLE_NAME = 'lot_project_client_profiles' AND COLUMN_NAME = 'structured_addresses'), 0)
      AS structured_addresses_installed,
    COALESCE(MAX(TABLE_NAME = 'lot_project_reservation_demographics' AND COLUMN_NAME = 'seller_attribution'), 0)
      AS seller_attribution_installed
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = 'dc_prime_realty_system_db'
    AND TABLE_NAME IN ('lot_project_client_profiles', 'lot_project_reservation_demographics')
),
blockers AS (
  SELECT CONCAT('Missing access table: ', r.schema_name, '.', r.table_name) AS problem
  FROM retained r
  LEFT JOIN information_schema.TABLES t
    ON t.TABLE_SCHEMA = r.schema_name AND t.TABLE_NAME = r.table_name AND t.TABLE_TYPE = 'BASE TABLE'
  WHERE r.required_table = 1 AND t.TABLE_NAME IS NULL

  UNION ALL

  SELECT DISTINCT CONCAT('Foreign key from a table outside the reset: ',
    k.TABLE_SCHEMA, '.', k.TABLE_NAME, ' -> ', k.REFERENCED_TABLE_SCHEMA, '.', k.REFERENCED_TABLE_NAME)
  FROM information_schema.KEY_COLUMN_USAGE k
  JOIN targets parent ON parent.schema_name = k.REFERENCED_TABLE_SCHEMA AND parent.table_name = k.REFERENCED_TABLE_NAME
  LEFT JOIN targets child ON child.schema_name = k.TABLE_SCHEMA AND child.table_name = k.TABLE_NAME
  WHERE child.table_name IS NULL
),
-- These singletons are recreated with schema defaults. No balances, payroll
-- approvals, project grants, tax rates or transaction records are seeded.
singletons AS (
  SELECT 'dc_prime_realty_system_db' AS schema_name, 'system_settings' AS table_name, 'system_setting_id' AS key_name
  UNION ALL SELECT 'dc_prime_realty_system_db', 'company_finance_settings', 'id'
  UNION ALL SELECT 'dc_prime_realty_system_db', 'finance_hr_sync_state', 'id'
  UNION ALL SELECT 'dc_prime_hr_db', 'hr_settings', 'id'
  UNION ALL SELECT 'dc_prime_hr_db', 'employee_payroll_settings', 'employee_payroll_settings_id'
  UNION ALL SELECT 'dc_prime_finance_db', 'finance_import_mutex', 'id'
),
reset_batch AS (
  SELECT COUNT(*) AS tables_to_truncate,
    GROUP_CONCAT(CONCAT('TRUNCATE TABLE `', REPLACE(schema_name, '`', '``'), '`.`',
      REPLACE(table_name, '`', '``'), '`;') ORDER BY schema_name, table_name SEPARATOR '\n') AS commands
  FROM targets
),
seed_batch AS (
  SELECT GROUP_CONCAT(CONCAT('INSERT INTO `', s.schema_name, '`.`', s.table_name,
    '` (`', s.key_name, '`) VALUES (1);') ORDER BY s.schema_name, s.table_name SEPARATOR '\n') AS commands
  FROM singletons s
  JOIN targets t ON t.schema_name = s.schema_name AND t.table_name = s.table_name
  JOIN information_schema.COLUMNS c
    ON c.TABLE_SCHEMA = s.schema_name AND c.TABLE_NAME = s.table_name AND c.COLUMN_NAME = s.key_name
),
blocker_summary AS (
  SELECT COUNT(*) AS total, GROUP_CONCAT(problem ORDER BY problem SEPARATOR '\n') AS details FROM blockers
)
SELECT
  CASE WHEN blocker_summary.total = 0 AND reset_batch.tables_to_truncate > 0 THEN 'READY' ELSE 'BLOCKED' END AS plan_status,
  reset_batch.tables_to_truncate,
  reporting_verification.reporting_tables_to_clear,
  reporting_features.structured_addresses_installed,
  reporting_features.seller_attribution_installed,
  blocker_summary.details AS blockers,
  CASE WHEN blocker_summary.total = 0 AND reset_batch.tables_to_truncate > 0 THEN CONCAT_WS('\n',
    '-- DESTRUCTIVE: this batch clears business data in the three named schemas.',
    '-- Use the connection that generated this plan. Stop on the first error.',
    'SET @dc_reset_saved_fk_checks = @@SESSION.foreign_key_checks;',
    'SET SESSION foreign_key_checks = 0;',
    reset_batch.commands,
    'SET SESSION foreign_key_checks = @dc_reset_saved_fk_checks;',
    seed_batch.commands,
    'SELECT (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`users`) AS system_accounts,',
    '       (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_users`) AS hr_accounts,',
    '       (SELECT COUNT(*) FROM `dc_prime_finance_db`.`finance_users`) AS finance_accounts,',
    '       (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`role_permission_defaults`) AS system_default_grants,',
    '       (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_role_permissions`) AS hr_default_grants;',
    CONCAT(reporting_verification.commands, ';')
  ) ELSE NULL END AS reset_sql
FROM reset_batch CROSS JOIN seed_batch CROSS JOIN blocker_summary
CROSS JOIN reporting_verification CROSS JOIN reporting_features;

SET SESSION group_concat_max_len = @dc_reset_previous_concat_limit;
