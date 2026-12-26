-- D&C Prime Realty | Test data reset | 2026-12-23 | MySQL 8 / TiDB
-- Run in one fresh connection to the TEST cluster with stop-on-error enabled.
-- PREVIEW counts rows. Set RESET to clear operations and retain account credentials.
-- RESET_AND_RESTORE also enables the optional test administrator recovery below.
SET @dc_mode = 'RESET';

-- Optional recovery inputs. Leave these NULL for PREVIEW and RESET.
-- In RESET_AND_RESTORE, use the original test administrator's identity and hashes
-- from your private recovery query. Realty and HR use bcrypt; Finance uses scrypt.
SET @dc_email = NULL;
SET @dc_restore_first_name = NULL, @dc_restore_last_name = NULL;
SET @dc_realty_password_hash = NULL, @dc_hr_password_hash = NULL, @dc_finance_password_hash = NULL;

-- Back up all three TEST schemas and pause their apps and workers before resetting.
-- The database names are fully qualified. Changing USE cannot redirect this file.
-- Expected inventory: 11 Finance + 46 HR + 115 Realty base tables.
-- The older SOA restructuring table is optional and preserved when present.
-- RESET requires the pre-refund commission progress migration to be applied first.
-- Clears operational rows including original buyer accounts, commission milestones,
-- penalty approval requests, receipts, project grants, and seller project rates.
-- Keeps application users, credentials, seller networks, reporting links,
-- permissions, settings, salary rules, calendars, templates, and category mappings.
-- Recovery changes only the supplied test administrator credentials, forces a
-- password change, and gives Finance a seven-day temporary login in UTC.
-- This script uses DML only. Remote files and auto-increment counters are preserved.
-- If a statement fails, run ROLLBACK on that connection and start again.
-- Requires SELECT, UPDATE, DELETE, and INSERT privileges. Use SQL safe updates off.

SET @dc_run = 0, @dc_restore = 0, @dc_ready = 0, @dc_ok = 0;
SET @dc_finish = 'ROLLBACK';
SET @dc_before = NULL, @dc_remaining = NULL, @dc_retained = NULL;
SET @dc_found = 0, @dc_total = 0, @dc_external = NULL;
SET @dc_identity_ok = 0, @dc_admin_ok = 0, @dc_settings_ok = 0;

-- 1. Check the exact table inventory and reject inbound keys from other schemas.
SET @dc_total = (SELECT COUNT(*) FROM information_schema.tables
 WHERE TABLE_TYPE = 'BASE TABLE' AND TABLE_SCHEMA IN ('dc_prime_finance_db','dc_prime_hr_db','dc_prime_realty_system_db'));
SET @dc_found = (SELECT COUNT(*) FROM information_schema.tables
 WHERE TABLE_TYPE = 'BASE TABLE' AND (
      (TABLE_SCHEMA = 'dc_prime_finance_db' AND TABLE_NAME IN (
        'finance_audit_logs',
        'finance_categories',
        'finance_import_batches',
        'finance_import_category_mappings',
        'finance_import_items',
        'finance_import_mutex',
        'finance_import_undo_authorizations',
        'finance_password_resets',
        'finance_sessions',
        'finance_transactions',
        'finance_users')) OR
      (TABLE_SCHEMA = 'dc_prime_hr_db' AND TABLE_NAME IN (
        'attendance_day_settings',
        'attendance_event_participants',
        'attendance_events',
        'employee_attendance_corrections',
        'employee_attendance_records',
        'employee_barcode_sequences',
        'employee_cash_advance_deductions',
        'employee_cash_advances',
        'employee_employment_history',
        'employee_employment_separations',
        'employee_government_id_documents',
        'employee_government_ids',
        'employee_installment_authorizations',
        'employee_installment_payroll_entries',
        'employee_payroll_adjustments',
        'employee_payroll_calculation_details',
        'employee_payroll_corrections',
        'employee_payroll_payment_details',
        'employee_payroll_periods',
        'employee_payroll_rule_versions',
        'employee_payroll_settings',
        'employee_payroll_signed_receipts',
        'employee_payroll_tax_assessments',
        'employee_payrolls',
        'employee_profile_photos',
        'employee_recurring_earnings',
        'employee_rest_day_assignments',
        'employee_work_schedules',
        'employees',
        'hr_audit_logs',
        'hr_external_realty_user_links',
        'hr_legacy_user_map',
        'hr_login_identities',
        'hr_outbox_events',
        'hr_password_resets',
        'hr_payroll_benefits',
        'hr_payroll_policy_assignments',
        'hr_payroll_policy_versions',
        'hr_payroll_undo_challenges',
        'hr_payroll_undo_history',
        'hr_permissions',
        'hr_role_permissions',
        'hr_roles',
        'hr_settings',
        'hr_user_roles',
        'hr_users')) OR
      (TABLE_SCHEMA = 'dc_prime_realty_system_db' AND TABLE_NAME IN (
        'accredited_seller_documents',
        'accredited_seller_lot_project_rates',
        'accredited_seller_managed_sellers',
        'accredited_sellers',
        'admin_project_access',
        'agent_lot_project_direct_rates',
        'attendance_day_settings',
        'attendance_event_participants',
        'attendance_events',
        'audit_archive_holds',
        'audit_archive_purge_codes',
        'audit_archive_purge_receipts',
        'audit_archive_settings',
        'audit_cases',
        'audit_log_archive_batches',
        'audit_log_archive_events',
        'audit_log_archive_policy',
        'audit_log_archive_verifications',
        'audit_logs_archive',
        'audit_logs',
        'company_finance_categories',
        'company_finance_settings',
        'company_finance_transactions',
        'destructive_action_verifications',
        'document_templates',
        'documents',
        'employee_attendance_corrections',
        'employee_attendance_records',
        'employee_barcode_sequences',
        'employee_cash_advance_deductions',
        'employee_cash_advances',
        'employee_employment_history',
        'employee_payroll_corrections',
        'employee_payroll_periods',
        'employee_payroll_settings',
        'employee_payroll_signed_receipts',
        'employee_payrolls',
        'employee_rest_day_assignments',
        'employee_work_schedules',
        'employees',
        'finance_external_salary_entries',
        'finance_external_salary_event_inbox',
        'finance_hr_sync_state',
        'internal_notifications',
        'lot_project_account_purge_events',
        'lot_project_accounts',
        'lot_project_active_combination_members',
        'lot_project_archived_commission_releases',
        'lot_project_assigned_seller_changes',
        'lot_project_buyer_form_links',
        'lot_project_buyer_form_submissions',
        'lot_project_cadastral_lot_numbers',
        'lot_project_cancelled_sale_archives',
        'lot_project_client_document_files',
        'lot_project_client_documents',
        'lot_project_client_profiles',
        'lot_project_combination_accounts',
        'lot_project_commission_receipt_files',
        'lot_project_commission_receipt_items',
        'lot_project_commission_receipts',
        'lot_project_commission_releases',
        'lot_project_commissions',
        'lot_project_contract_adjustments',
        'lot_project_default_documents',
        'lot_project_document_notification_logs',
        'lot_project_listing_bulk_batches',
        'lot_project_listing_bulk_rows',
        'lot_project_listing_cadastral_lots',
        'lot_project_listing_combinations',
        'lot_project_listing_documents',
        'lot_project_listing_import_batches',
        'lot_project_listing_import_rows',
        'lot_project_listings',
        'lot_project_network_profit_accounts',
        'lot_project_network_profit_releases',
        'lot_project_network_profit_signed_files',
        'lot_project_notification_logs',
        'lot_project_payment_acknowledgement_files',
        'lot_project_payment_allocations',
        'lot_project_payment_logs',
        'lot_project_payment_proofs',
        'lot_project_payment_schedules',
        'lot_project_payments',
        'lot_project_penalty_reliefs',
        'lot_project_reservation_corrections',
        'lot_project_reservation_demographics',
        'lot_project_reservation_history',
        'lot_project_settings',
        'lot_project_soa_statements',
        'lot_project_transferred_release_payees',
        'lot_project_unit_company_profit_adjustments',
        'lot_projects',
        'network_member_bulk_edit_batches',
        'network_member_bulk_edit_items',
        'network_member_import_batches',
        'network_member_import_items',
        'operational_review_events',
        'operational_reviews',
        'protected_change_priority_events',
        'protected_change_requests',
        'role_permission_defaults',
        'seller_group_lot_project_rates',
        'seller_groups',
        'seller_hierarchy_lot_project_overrides',
        'seller_manager_replacement_items',
        'seller_manager_replacement_reversals',
        'seller_manager_replacements',
        'system_scheduled_job_state',
        'system_settings',
        'template_document_list',
        'user_password_reset_codes',
        'user_permissions',
        'user_project_access',
        'user_role_history',
        'users'))));
SET @dc_external = (SELECT COUNT(*) FROM information_schema.key_column_usage
 WHERE REFERENCED_TABLE_SCHEMA IN ('dc_prime_finance_db','dc_prime_hr_db','dc_prime_realty_system_db')
   AND TABLE_SCHEMA NOT IN ('dc_prime_finance_db','dc_prime_hr_db','dc_prime_realty_system_db'));

-- The withdrawn SOA restructuring migration left this table in some databases.
-- Allow exactly this extra table when it has no foreign keys in either direction.
SET @dc_legacy_soa_table = EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE TABLE_SCHEMA = 'dc_prime_realty_system_db'
    AND TABLE_NAME = 'lot_project_soa_restructurings' AND TABLE_TYPE = 'BASE TABLE'
);
SET @dc_legacy_soa_fk_columns = (SELECT COUNT(*) FROM information_schema.key_column_usage
  WHERE REFERENCED_TABLE_NAME IS NOT NULL
    AND ((TABLE_SCHEMA = 'dc_prime_realty_system_db' AND TABLE_NAME = 'lot_project_soa_restructurings')
      OR (REFERENCED_TABLE_SCHEMA = 'dc_prime_realty_system_db' AND REFERENCED_TABLE_NAME = 'lot_project_soa_restructurings')));

SET @dc_commission_schema_ok = EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE TABLE_SCHEMA = 'dc_prime_realty_system_db'
    AND TABLE_NAME = 'lot_project_accounts'
    AND COLUMN_NAME = 'commission_payment_percent_at_cancellation'
);
SET @dc_email = NULLIF(LOWER(TRIM(@dc_email)), '');
SET @dc_restore_credentials_ok = COALESCE(
  @dc_email IS NOT NULL
  AND CHAR_LENGTH(TRIM(@dc_restore_first_name)) > 0
  AND CHAR_LENGTH(TRIM(@dc_restore_last_name)) > 0
  AND @dc_realty_password_hash LIKE '$2%' AND CHAR_LENGTH(@dc_realty_password_hash) = 60
  AND @dc_hr_password_hash LIKE '$2%' AND CHAR_LENGTH(@dc_hr_password_hash) = 60
  AND @dc_finance_password_hash LIKE 'scrypt$%$%' AND CHAR_LENGTH(@dc_finance_password_hash) = 168,
  0
);

-- Refuse ambiguous or conflicting identities during optional admin recovery.
SET @dc_identity_ok = (
  (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`users` WHERE LOWER(email)=@dc_email) <= 1
  AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`users` WHERE LOWER(email)=@dc_email
                  AND (account_category <> 'system' OR role <> 'super_admin'))
  AND (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_users` WHERE LOWER(email_snapshot)=@dc_email) <= 1
  AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_login_identities` li JOIN `dc_prime_hr_db`.`hr_users` hu ON hu.id=li.hr_user_id
                  WHERE (LOWER(li.login_email)=@dc_email AND COALESCE(LOWER(hu.email_snapshot),'')<>@dc_email)
                     OR (LOWER(hu.email_snapshot)=@dc_email AND LOWER(li.login_email)<>@dc_email))
  AND EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_roles` WHERE role_code='hr_admin')
  AND (SELECT COUNT(*) FROM `dc_prime_finance_db`.`finance_users` WHERE LOWER(email)=@dc_email) <= 1
  AND NOT EXISTS (SELECT 1 FROM `dc_prime_finance_db`.`finance_users` WHERE LOWER(email)=@dc_email AND role<>'admin')
);
SET @dc_ready = (@dc_found=172 AND @dc_total=172+@dc_legacy_soa_table AND @dc_external=0
  AND @dc_legacy_soa_fk_columns=0
  AND @@SESSION.foreign_key_checks=1
  AND @dc_mode IN ('PREVIEW','RESET','RESET_AND_RESTORE')
  AND (@dc_mode = 'PREVIEW' OR @dc_commission_schema_ok=1)
  AND (@dc_mode <> 'RESET_AND_RESTORE' OR (@dc_identity_ok=1 AND @dc_restore_credentials_ok=1)));
SELECT @dc_mode AS requested_mode, @dc_ready AS ready, @dc_found AS matched_tables,
       @dc_total AS actual_tables, @dc_external AS inbound_external_keys,
       @dc_legacy_soa_table AS legacy_soa_table_preserved,
       @dc_legacy_soa_fk_columns AS legacy_soa_foreign_key_columns,
       @@SESSION.foreign_key_checks AS fk_checks_must_be_1,
       @dc_commission_schema_ok AS pre_refund_migration_present,
       CASE WHEN @dc_mode='RESET_AND_RESTORE' THEN (@dc_identity_ok=1 AND @dc_restore_credentials_ok=1) ELSE NULL END
         AS admin_recovery_eligible,
       UTC_TIMESTAMP() AS checked_utc;

-- 2. Count the target rows separately for each application.
START TRANSACTION;

SET @dc_finance = (SELECT SUM(row_count) FROM (
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_audit_logs`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_batches`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_items`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_undo_authorizations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_undo_authorizations`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_password_resets' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_password_resets`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_sessions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_sessions`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_transactions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_transactions`
) AS totals);

SET @dc_hr = (SELECT SUM(row_count) FROM (
  SELECT 'dc_prime_hr_db' AS db_name, 'attendance_event_participants' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`attendance_event_participants`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'attendance_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`attendance_events`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_attendance_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_attendance_corrections`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_attendance_records' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_attendance_records`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_barcode_sequences' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_barcode_sequences`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_cash_advance_deductions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_cash_advance_deductions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_cash_advances' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_cash_advances`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_employment_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_employment_history`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_employment_separations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_employment_separations`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_government_id_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_government_id_documents`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_government_ids' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_government_ids`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_installment_authorizations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_installment_authorizations`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_installment_payroll_entries' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_installment_payroll_entries`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_adjustments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_calculation_details' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_calculation_details`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_corrections`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_payment_details' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_payment_details`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_periods' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_periods`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_signed_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_signed_receipts`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_tax_assessments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_tax_assessments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payrolls' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payrolls`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_profile_photos' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_profile_photos`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_recurring_earnings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_recurring_earnings`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_rest_day_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_rest_day_assignments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_work_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_work_schedules`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employees`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_audit_logs`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_external_realty_user_links' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_external_realty_user_links`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_outbox_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_outbox_events`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_password_resets' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_password_resets`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_policy_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_policy_assignments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_undo_challenges' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_undo_challenges`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_undo_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_undo_history`
) AS totals);

SET @dc_realty = (SELECT SUM(row_count) FROM (
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_seller_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_seller_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_seller_lot_project_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_seller_lot_project_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'admin_project_access' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`admin_project_access`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'agent_lot_project_direct_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`agent_lot_project_direct_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'attendance_event_participants' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`attendance_event_participants`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'attendance_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`attendance_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_holds' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_holds`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_purge_codes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_purge_codes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_purge_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_purge_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_cases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_cases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_verifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_verifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_logs_archive' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_logs_archive`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'company_finance_transactions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`company_finance_transactions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'destructive_action_verifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`destructive_action_verifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_attendance_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_attendance_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_attendance_records' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_attendance_records`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_barcode_sequences' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_barcode_sequences`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_cash_advance_deductions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_cash_advance_deductions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_cash_advances' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_cash_advances`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_employment_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_employment_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_periods' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_periods`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_signed_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_signed_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payrolls' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payrolls`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_rest_day_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_rest_day_assignments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_work_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_work_schedules`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employees`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'finance_external_salary_entries' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`finance_external_salary_entries`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'finance_external_salary_event_inbox' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`finance_external_salary_event_inbox`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'internal_notifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`internal_notifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_account_purge_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_account_purge_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_active_combination_members' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_active_combination_members`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_archived_commission_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_archived_commission_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_assigned_seller_changes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_assigned_seller_changes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_buyer_form_links' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_links`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_buyer_form_submissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_submissions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_cadastral_lot_numbers' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_cadastral_lot_numbers`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_cancelled_sale_archives' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_cancelled_sale_archives`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_document_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_document_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_profiles' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_profiles`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_combination_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_combination_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipt_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipt_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commissions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_contract_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_contract_adjustments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_default_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_default_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_document_notification_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_document_notification_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_bulk_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_bulk_rows' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_rows`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_cadastral_lots' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_cadastral_lots`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_combinations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_combinations`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_import_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_import_rows' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_import_rows`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_signed_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_signed_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_notification_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_notification_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_acknowledgement_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_acknowledgement_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_allocations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_allocations`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_proofs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_proofs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_schedules`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_penalty_reliefs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_penalty_reliefs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_demographics' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_demographics`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_soa_statements' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_soa_statements`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_projects' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_projects`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_bulk_edit_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_bulk_edit_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_import_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_import_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_import_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'operational_review_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`operational_review_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'operational_reviews' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`operational_reviews`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'protected_change_priority_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`protected_change_priority_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'protected_change_requests' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`protected_change_requests`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_group_lot_project_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_group_lot_project_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_hierarchy_lot_project_overrides' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_hierarchy_lot_project_overrides`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacement_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacement_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacement_reversals' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacement_reversals`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacements' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacements`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_password_reset_codes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_password_reset_codes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_project_access' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_project_access`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_role_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_role_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_transferred_release_payees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_transferred_release_payees`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_unit_company_profit_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_unit_company_profit_adjustments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'system_scheduled_job_state' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`system_scheduled_job_state`
) AS totals);

SET @dc_before = @dc_finance + @dc_hr + @dc_realty;
SET @dc_retained = (SELECT SUM(row_count) FROM (
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_categories' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_categories`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_category_mappings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_category_mappings`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_mutex' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_mutex`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_users' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_users`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'attendance_day_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`attendance_day_settings`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_rule_versions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_rule_versions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_settings`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_legacy_user_map' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_legacy_user_map`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_login_identities' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_login_identities`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_benefits' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_benefits`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_policy_versions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_policy_versions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_permissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_permissions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_role_permissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_role_permissions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_roles' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_roles`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_settings`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_user_roles' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_user_roles`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_users' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_users`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_seller_managed_sellers' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_seller_managed_sellers`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_sellers' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_sellers`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'attendance_day_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`attendance_day_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_policy' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_policy`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'company_finance_categories' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`company_finance_categories`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'company_finance_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`company_finance_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'document_templates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`document_templates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'finance_hr_sync_state' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`finance_hr_sync_state`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'role_permission_defaults' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`role_permission_defaults`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_groups' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_groups`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'system_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`system_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'template_document_list' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`template_document_list`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_permissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_permissions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'users' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`users`
) AS totals);

SELECT @dc_finance AS finance_rows_to_clear, @dc_hr AS hr_rows_to_clear,
       @dc_realty AS realty_rows_to_clear, @dc_before AS total_to_clear,
       @dc_retained AS rows_in_preserved_tables;
SET @dc_run = (@dc_ready=1 AND @dc_mode IN ('RESET','RESET_AND_RESTORE')
  AND @dc_before IS NOT NULL AND @dc_retained IS NOT NULL);
SET @dc_restore = (@dc_run=1 AND @dc_mode='RESET_AND_RESTORE' AND @dc_identity_ok=1);

-- dc_prime_finance_db | 7 operational tables | detach nullable links before deleting children.

UPDATE `dc_prime_finance_db`.`finance_transactions` SET `corrected_from_transaction_id`=NULL
 WHERE @dc_run=1 AND (`corrected_from_transaction_id` IS NOT NULL);

DELETE FROM `dc_prime_finance_db`.`finance_audit_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_import_undo_authorizations` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_import_items` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_password_resets` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_sessions` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_import_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_finance_db`.`finance_transactions` WHERE @dc_run=1;

-- dc_prime_hr_db | 33 operational tables | detach nullable links before deleting children.

UPDATE `dc_prime_hr_db`.`employee_government_id_documents` SET `replaces_id`=NULL
 WHERE @dc_run=1 AND (`replaces_id` IS NOT NULL);

UPDATE `dc_prime_hr_db`.`employee_employment_history` SET `previous_history_id`=NULL
 WHERE @dc_run=1 AND (`previous_history_id` IS NOT NULL);

UPDATE `dc_prime_hr_db`.`attendance_day_settings` SET source_event_id=NULL WHERE @dc_run=1 AND source_event_id IS NOT NULL;

DELETE FROM `dc_prime_hr_db`.`attendance_event_participants` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_attendance_corrections` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_barcode_sequences` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_installment_payroll_entries` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_installment_authorizations` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_employment_history` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_employment_separations` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_government_id_documents` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_adjustments` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_calculation_details` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_corrections` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_payment_details` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_signed_receipts` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_tax_assessments` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_profile_photos` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_recurring_earnings` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_rest_day_assignments` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_work_schedules` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_payroll_policy_assignments` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_external_realty_user_links` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_audit_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_outbox_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_password_resets` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_payroll_undo_challenges` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`hr_payroll_undo_history` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`attendance_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_attendance_records` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_cash_advance_deductions` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_government_ids` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_cash_advances` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payrolls` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employee_payroll_periods` WHERE @dc_run=1;
DELETE FROM `dc_prime_hr_db`.`employees` WHERE @dc_run=1;

-- dc_prime_realty_system_db | 98 operational tables | detach nullable links before deleting children.

UPDATE `dc_prime_realty_system_db`.`employee_employment_history` SET `previous_history_id`=NULL
 WHERE @dc_run=1 AND (`previous_history_id` IS NOT NULL);

UPDATE `dc_prime_realty_system_db`.`lot_project_listings` SET `current_account_id`=NULL, `pending_buyer_form_submission_id`=NULL
 WHERE @dc_run=1 AND (`current_account_id` IS NOT NULL OR `pending_buyer_form_submission_id` IS NOT NULL);

UPDATE `dc_prime_realty_system_db`.`lot_project_penalty_reliefs` SET `restores_penalty_relief_id`=NULL
 WHERE @dc_run=1 AND (`restores_penalty_relief_id` IS NOT NULL);

UPDATE `dc_prime_realty_system_db`.`attendance_day_settings` SET source_event_id=NULL WHERE @dc_run=1 AND source_event_id IS NOT NULL;

DELETE FROM `dc_prime_realty_system_db`.`accredited_seller_documents` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`accredited_seller_lot_project_rates` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`admin_project_access` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`agent_lot_project_direct_rates` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`attendance_event_participants` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_archive_holds` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_archive_purge_codes` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_archive_purge_receipts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_rows` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`internal_notifications` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_log_archive_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_logs_archive` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_log_archive_verifications` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`company_finance_transactions` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_account_purge_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_attendance_corrections` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_barcode_sequences` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_cash_advance_deductions` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_employment_history` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_payroll_corrections` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_payroll_signed_receipts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_rest_day_assignments` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_work_schedules` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`finance_external_salary_entries` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_archived_commission_releases` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_assigned_seller_changes` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_unit_company_profit_adjustments` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_submissions` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_reservation_corrections` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_contract_adjustments` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payment_acknowledgement_files` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_soa_statements` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_files` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_notification_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payment_proofs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_client_document_files` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_penalty_reliefs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_active_combination_members` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_cadastral_lots` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_document_notification_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_combination_accounts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_items` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_transferred_release_payees` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_default_documents` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_documents` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_import_rows` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_network_profit_signed_files` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payment_allocations` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payment_logs` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_reservation_demographics` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_settings` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`protected_change_requests` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`seller_group_lot_project_rates` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`user_project_access` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`seller_hierarchy_lot_project_overrides` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_items` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`network_member_import_items` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`operational_review_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`protected_change_priority_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`seller_manager_replacement_items` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`seller_manager_replacement_reversals` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`user_password_reset_codes` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`user_role_history` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`system_scheduled_job_state` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`attendance_events` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_cases` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`audit_log_archive_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`destructive_action_verifications` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_attendance_records` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_cash_advances` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_payrolls` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`finance_external_salary_event_inbox` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_cancelled_sale_archives` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_links` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_client_documents` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_cadastral_lot_numbers` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_combinations` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_commission_receipts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_commission_releases` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listing_import_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_network_profit_releases` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payments` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`network_member_import_batches` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`seller_manager_replacements` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employee_payroll_periods` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`employees` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_reservation_history` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_commissions` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_network_profit_accounts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_payment_schedules` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`operational_reviews` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_accounts` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_client_profiles` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_project_listings` WHERE @dc_run=1;
DELETE FROM `dc_prime_realty_system_db`.`lot_projects` WHERE @dc_run=1;

-- 3. Keep configured settings. Recreate only missing defaults.
UPDATE `dc_prime_realty_system_db`.`finance_hr_sync_state`
 SET reconciled_through_date=NULL, reconciled_at=NULL, cash_advances_to_review=NULL, notes=NULL
 WHERE @dc_run=1 AND id=1;

INSERT INTO `dc_prime_finance_db`.`finance_import_mutex` (`id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_finance_db`.`finance_import_mutex` WHERE `id`=1);

INSERT INTO `dc_prime_hr_db`.`employee_payroll_settings` (`employee_payroll_settings_id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`employee_payroll_settings` WHERE `employee_payroll_settings_id`=1);

INSERT INTO `dc_prime_realty_system_db`.`employee_payroll_settings` (`employee_payroll_settings_id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`employee_payroll_settings` WHERE `employee_payroll_settings_id`=1);

INSERT INTO `dc_prime_hr_db`.`hr_settings` (`id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_settings` WHERE `id`=1);

INSERT INTO `dc_prime_realty_system_db`.`company_finance_settings` (`id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`company_finance_settings` WHERE `id`=1);

INSERT INTO `dc_prime_realty_system_db`.`finance_hr_sync_state`
 (`id`, `reconciled_through_date`, `reconciled_at`, `cash_advances_to_review`, `notes`)
 SELECT 1, NULL, NULL, NULL, NULL FROM DUAL
 WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`finance_hr_sync_state` WHERE `id`=1);

INSERT INTO `dc_prime_realty_system_db`.`system_settings` (`system_setting_id`)
 SELECT 1 FROM DUAL WHERE @dc_run=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`system_settings` WHERE `system_setting_id`=1);

-- 4. Optional account recovery. Uses only the session inputs above.
UPDATE `dc_prime_realty_system_db`.`users`
 SET person_key=COALESCE(person_key,UUID()), first_name=@dc_restore_first_name, last_name=@dc_restore_last_name,
     password_hash=@dc_realty_password_hash, role_sequence=1, admin_type=NULL,
     admin_all_projects=1, all_projects_access=1, status='active', deactivated_at=NULL,
     deactivated_by_user_id=NULL, deactivation_reason=NULL, must_change_password=1,
     auth_version=auth_version+1, can_login=1, is_system_account=0, last_login=NULL
 WHERE @dc_restore=1 AND LOWER(email)=@dc_email AND account_category='system' AND role='super_admin';
INSERT INTO `dc_prime_realty_system_db`.`users`
 (account_category,person_key,first_name,last_name,email,password_hash,role,role_sequence,
  admin_all_projects,all_projects_access,status,must_change_password,auth_version,can_login,is_system_account)
 SELECT 'system',UUID(),@dc_restore_first_name,@dc_restore_last_name,@dc_email,
        @dc_realty_password_hash,'super_admin',1,1,1,'active',1,1,1,0
 FROM DUAL WHERE @dc_restore=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`users` WHERE LOWER(email)=@dc_email);
UPDATE `dc_prime_realty_system_db`.`users`
 SET account_code=CONCAT('SA-',LPAD(CAST(id AS CHAR),GREATEST(5,CHAR_LENGTH(CAST(id AS CHAR))),'0'))
 WHERE @dc_restore=1 AND LOWER(email)=@dc_email AND role='super_admin' AND account_category='system'
   AND (account_code IS NULL OR account_code='');

UPDATE `dc_prime_hr_db`.`hr_users` SET display_name_snapshot=CONCAT_WS(' ', @dc_restore_first_name, @dc_restore_last_name),
 email_snapshot=@dc_email, account_status='active'
 WHERE @dc_restore=1 AND LOWER(email_snapshot)=@dc_email;
INSERT INTO `dc_prime_hr_db`.`hr_users` (display_name_snapshot,email_snapshot,account_status)
 SELECT CONCAT_WS(' ', @dc_restore_first_name, @dc_restore_last_name),@dc_email,'active' FROM DUAL WHERE @dc_restore=1
 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_users` WHERE LOWER(email_snapshot)=@dc_email);
SET @dc_hr_id = (SELECT MIN(id) FROM `dc_prime_hr_db`.`hr_users` WHERE LOWER(email_snapshot)=@dc_email);
UPDATE `dc_prime_hr_db`.`hr_login_identities`
 SET login_email=@dc_email, password_hash=@dc_hr_password_hash, login_state='active',
     must_change_password=1, auth_version=auth_version+1, last_login_at=NULL
 WHERE @dc_restore=1 AND hr_user_id=@dc_hr_id;
INSERT INTO `dc_prime_hr_db`.`hr_login_identities`
 (hr_user_id,login_email,password_hash,login_state,must_change_password,auth_version)
 SELECT @dc_hr_id,@dc_email,@dc_hr_password_hash,'active',1,1 FROM DUAL
 WHERE @dc_restore=1 AND @dc_hr_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_login_identities` WHERE hr_user_id=@dc_hr_id);
INSERT INTO `dc_prime_hr_db`.`hr_user_roles` (hr_user_id,role_code)
 SELECT @dc_hr_id,'hr_admin' FROM DUAL WHERE @dc_restore=1 AND @dc_hr_id IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_user_roles` WHERE hr_user_id=@dc_hr_id AND role_code='hr_admin');

UPDATE `dc_prime_finance_db`.`finance_users`
 SET email=@dc_email, display_name=CONCAT_WS(' ', @dc_restore_first_name, @dc_restore_last_name), password_hash=@dc_finance_password_hash,
     is_active=1, must_change_password=1, temporary_password_expires_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY),
     invitation_sent_at=NULL
 WHERE @dc_restore=1 AND LOWER(email)=@dc_email AND role='admin';
INSERT INTO `dc_prime_finance_db`.`finance_users`
 (email,display_name,password_hash,role,is_active,must_change_password,temporary_password_expires_at,invitation_sent_at)
 SELECT @dc_email,CONCAT_WS(' ', @dc_restore_first_name, @dc_restore_last_name),@dc_finance_password_hash,'admin',1,1,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 7 DAY),NULL
 FROM DUAL WHERE @dc_restore=1 AND NOT EXISTS (SELECT 1 FROM `dc_prime_finance_db`.`finance_users` WHERE LOWER(email)=@dc_email);

-- 5. Check every target, all singleton rows, and the three admin identities.
SET @dc_remaining = (SELECT SUM(row_count) FROM (
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_audit_logs`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_batches`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_items`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_import_undo_authorizations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_import_undo_authorizations`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_password_resets' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_password_resets`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_sessions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_sessions`
  UNION ALL
  SELECT 'dc_prime_finance_db' AS db_name, 'finance_transactions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_finance_db`.`finance_transactions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'attendance_event_participants' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`attendance_event_participants`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'attendance_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`attendance_events`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_attendance_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_attendance_corrections`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_attendance_records' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_attendance_records`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_barcode_sequences' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_barcode_sequences`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_cash_advance_deductions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_cash_advance_deductions`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_cash_advances' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_cash_advances`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_employment_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_employment_history`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_employment_separations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_employment_separations`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_government_id_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_government_id_documents`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_government_ids' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_government_ids`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_installment_authorizations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_installment_authorizations`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_installment_payroll_entries' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_installment_payroll_entries`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_adjustments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_calculation_details' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_calculation_details`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_corrections`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_payment_details' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_payment_details`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_periods' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_periods`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_signed_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_signed_receipts`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payroll_tax_assessments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payroll_tax_assessments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_payrolls' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_payrolls`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_profile_photos' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_profile_photos`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_recurring_earnings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_recurring_earnings`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_rest_day_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_rest_day_assignments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employee_work_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employee_work_schedules`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'employees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`employees`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_audit_logs`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_external_realty_user_links' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_external_realty_user_links`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_outbox_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_outbox_events`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_password_resets' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_password_resets`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_policy_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_policy_assignments`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_undo_challenges' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_undo_challenges`
  UNION ALL
  SELECT 'dc_prime_hr_db' AS db_name, 'hr_payroll_undo_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_hr_db`.`hr_payroll_undo_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_seller_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_seller_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'accredited_seller_lot_project_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`accredited_seller_lot_project_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'admin_project_access' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`admin_project_access`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'agent_lot_project_direct_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`agent_lot_project_direct_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'attendance_event_participants' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`attendance_event_participants`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'attendance_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`attendance_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_holds' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_holds`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_purge_codes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_purge_codes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_archive_purge_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_archive_purge_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_cases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_cases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_log_archive_verifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_log_archive_verifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'audit_logs_archive' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`audit_logs_archive`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'company_finance_transactions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`company_finance_transactions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'destructive_action_verifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`destructive_action_verifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_attendance_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_attendance_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_attendance_records' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_attendance_records`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_barcode_sequences' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_barcode_sequences`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_cash_advance_deductions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_cash_advance_deductions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_cash_advances' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_cash_advances`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_employment_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_employment_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_periods' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_periods`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payroll_signed_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payroll_signed_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_payrolls' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_payrolls`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_rest_day_assignments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_rest_day_assignments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employee_work_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employee_work_schedules`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'employees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`employees`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'finance_external_salary_entries' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`finance_external_salary_entries`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'finance_external_salary_event_inbox' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`finance_external_salary_event_inbox`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'internal_notifications' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`internal_notifications`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_account_purge_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_account_purge_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_active_combination_members' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_active_combination_members`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_archived_commission_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_archived_commission_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_assigned_seller_changes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_assigned_seller_changes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_buyer_form_links' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_links`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_buyer_form_submissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_buyer_form_submissions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_cadastral_lot_numbers' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_cadastral_lot_numbers`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_cancelled_sale_archives' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_cancelled_sale_archives`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_document_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_document_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_client_profiles' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_client_profiles`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_combination_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_combination_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipt_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipt_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipt_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_receipts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_receipts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commission_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commission_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_commissions' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_commissions`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_contract_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_contract_adjustments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_default_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_default_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_document_notification_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_document_notification_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_bulk_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_bulk_rows' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_bulk_rows`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_cadastral_lots' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_cadastral_lots`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_combinations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_combinations`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_documents' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_documents`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_import_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listing_import_rows' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listing_import_rows`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_listings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_listings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_accounts' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_accounts`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_releases' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_releases`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_network_profit_signed_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_network_profit_signed_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_notification_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_notification_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_acknowledgement_files' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_acknowledgement_files`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_allocations' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_allocations`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_logs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_logs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_proofs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_proofs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payment_schedules' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payment_schedules`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_payments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_payments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_penalty_reliefs' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_penalty_reliefs`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_corrections' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_corrections`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_demographics' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_demographics`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_reservation_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_reservation_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_settings' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_settings`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_soa_statements' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_soa_statements`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_projects' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_projects`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_bulk_edit_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_bulk_edit_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_bulk_edit_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_import_batches' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_import_batches`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'network_member_import_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`network_member_import_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'operational_review_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`operational_review_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'operational_reviews' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`operational_reviews`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'protected_change_priority_events' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`protected_change_priority_events`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'protected_change_requests' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`protected_change_requests`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_group_lot_project_rates' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_group_lot_project_rates`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_hierarchy_lot_project_overrides' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_hierarchy_lot_project_overrides`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacement_items' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacement_items`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacement_reversals' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacement_reversals`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'seller_manager_replacements' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`seller_manager_replacements`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_password_reset_codes' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_password_reset_codes`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_project_access' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_project_access`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'user_role_history' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`user_role_history`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_transferred_release_payees' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_transferred_release_payees`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'lot_project_unit_company_profit_adjustments' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`lot_project_unit_company_profit_adjustments`
  UNION ALL
  SELECT 'dc_prime_realty_system_db' AS db_name, 'system_scheduled_job_state' AS table_name, COUNT(*) AS row_count FROM `dc_prime_realty_system_db`.`system_scheduled_job_state`
) AS totals);

SET @dc_settings_ok = (
  EXISTS (SELECT 1 FROM `dc_prime_finance_db`.`finance_import_mutex` WHERE `id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`employee_payroll_settings` WHERE `employee_payroll_settings_id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`employee_payroll_settings` WHERE `employee_payroll_settings_id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`hr_settings` WHERE `id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`company_finance_settings` WHERE `id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`finance_hr_sync_state` WHERE `id`=1)
  AND EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`system_settings` WHERE `system_setting_id`=1)
);

SET @dc_sys_admin = (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`users` WHERE (@dc_email IS NULL OR LOWER(email)=@dc_email)
 AND role='super_admin' AND account_category='system' AND status='active' AND can_login=1 AND is_system_account=0
 AND password_hash<>'' AND (@dc_restore=0 OR (must_change_password=1 AND account_code IS NOT NULL
 AND account_code<>'' AND admin_all_projects=1 AND all_projects_access=1)));
SET @dc_hr_admin = (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_users` hu JOIN `dc_prime_hr_db`.`hr_login_identities` li ON li.hr_user_id=hu.id
 JOIN `dc_prime_hr_db`.`hr_user_roles` ur ON ur.hr_user_id=hu.id AND ur.role_code='hr_admin'
 WHERE (@dc_email IS NULL OR (LOWER(hu.email_snapshot)=@dc_email AND LOWER(li.login_email)=@dc_email))
 AND hu.account_status='active' AND li.login_state='active' AND li.password_hash<>''
 AND (@dc_restore=0 OR li.must_change_password=1));
SET @dc_fin_admin = (SELECT COUNT(*) FROM `dc_prime_finance_db`.`finance_users` WHERE (@dc_email IS NULL OR LOWER(email)=@dc_email) AND role='admin'
 AND is_active=1 AND password_hash<>'' AND (must_change_password=0 OR temporary_password_expires_at>UTC_TIMESTAMP())
 AND (@dc_restore=0 OR must_change_password=1));
SET @dc_admin_ok = (@dc_sys_admin=1 AND @dc_hr_admin=1 AND @dc_fin_admin=1);
SELECT @dc_sys_admin AS active_realty_admin, @dc_hr_admin AS active_hr_admin,
       @dc_fin_admin AS finance_admin_with_valid_login_window,
       @dc_settings_ok AS seven_settings_present, @dc_remaining AS target_rows_in_transaction;
-- RESET preserves an expired Finance invitation. Recovery mode renews it.
-- A nonzero admin count checks the account configuration only, not the password.
SELECT
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`users`) AS realty_users,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`accredited_sellers`) AS sellers,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`seller_groups`) AS networks,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`accredited_seller_managed_sellers`) AS reporting_links,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`role_permission_defaults`) AS permission_defaults,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`user_permissions`) AS user_permissions,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`documents`) AS documents,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`document_templates`) AS templates,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`template_document_list`) AS template_links,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`attendance_day_settings`) AS realty_calendar,
 (SELECT COUNT(*) FROM `dc_prime_hr_db`.`attendance_day_settings`) AS hr_calendar,
 (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_permissions`) AS hr_permissions,
 (SELECT COUNT(*) FROM `dc_prime_hr_db`.`hr_role_permissions` WHERE role_code='hr_admin') AS hr_admin_permissions,
 (SELECT COUNT(*) FROM `dc_prime_realty_system_db`.`company_finance_categories`) AS company_categories,
 (SELECT COUNT(*) FROM `dc_prime_finance_db`.`finance_categories`) AS finance_categories,
 (SELECT COUNT(*) FROM `dc_prime_finance_db`.`finance_import_category_mappings`) AS import_mappings;
SET @dc_ok = (@dc_run=1 AND @dc_remaining=0 AND @dc_settings_ok=1
 AND (@dc_restore=0 OR @dc_admin_ok=1)
 AND NOT EXISTS (SELECT 1 FROM `dc_prime_hr_db`.`attendance_day_settings` WHERE source_event_id IS NOT NULL)
 AND NOT EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`attendance_day_settings` WHERE source_event_id IS NOT NULL)
 AND EXISTS (SELECT 1 FROM `dc_prime_realty_system_db`.`finance_hr_sync_state` WHERE id=1 AND reconciled_through_date IS NULL
 AND reconciled_at IS NULL AND cash_advances_to_review IS NULL AND notes IS NULL));
SET @dc_finish = CASE WHEN @dc_ok=1 THEN 'COMMIT' ELSE 'ROLLBACK' END;
PREPARE dc_finish_stmt FROM @dc_finish;
EXECUTE dc_finish_stmt;
DEALLOCATE PREPARE dc_finish_stmt;

SELECT CASE WHEN COALESCE(@dc_ready,0)<>1 THEN 'BLOCKED - check preflight'
            WHEN @dc_mode='PREVIEW' THEN 'PREVIEW - no changes' 
            WHEN @dc_ok=1 THEN 'RESET COMPLETE'
            ELSE 'ROLLED BACK - check verification' END AS reset_result,
       @dc_before AS targeted_rows, CASE WHEN @dc_ok=1 THEN @dc_remaining ELSE @dc_before END AS rows_after,
       CASE WHEN @dc_ok=1 AND @dc_restore=1 THEN 1 ELSE 0 END AS admin_passwords_restored;
SET @dc_run=0, @dc_restore=0, @dc_mode='PREVIEW', @dc_email=NULL, @dc_finish='ROLLBACK';
SET @dc_restore_first_name=NULL, @dc_restore_last_name=NULL,
    @dc_realty_password_hash=NULL, @dc_hr_password_hash=NULL, @dc_finance_password_hash=NULL;

