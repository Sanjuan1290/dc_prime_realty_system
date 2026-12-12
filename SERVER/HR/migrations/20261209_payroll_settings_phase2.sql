-- Select the target HR database before running this file in one SQL session.
-- TiDB validates foreign keys against the schema before the ALTER TABLE starts.
-- Add the review columns first and skip changes already applied by a prior run.
SET @payroll_phase2_missing_columns = (
  SELECT CONCAT_WS(', ',
    IF(COUNT(CASE WHEN COLUMN_NAME = 'reviewed_by' THEN 1 END) = 0,
      'ADD COLUMN reviewed_by int unsigned DEFAULT NULL', NULL),
    IF(COUNT(CASE WHEN COLUMN_NAME = 'reviewed_at' THEN 1 END) = 0,
      'ADD COLUMN reviewed_at datetime DEFAULT NULL', NULL),
    IF(COUNT(CASE WHEN COLUMN_NAME = 'review_note' THEN 1 END) = 0,
      'ADD COLUMN review_note varchar(1000) DEFAULT NULL', NULL)
  )
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'employee_payroll_rule_versions'
    AND COLUMN_NAME IN ('reviewed_by', 'reviewed_at', 'review_note')
);

SET @payroll_phase2_ddl = IF(@payroll_phase2_missing_columns = '', 'SELECT 1',
  CONCAT('ALTER TABLE employee_payroll_rule_versions ', @payroll_phase2_missing_columns));
PREPARE payroll_phase2_stmt FROM @payroll_phase2_ddl;
EXECUTE payroll_phase2_stmt;
DEALLOCATE PREPARE payroll_phase2_stmt;

SET @payroll_phase2_ddl = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE employee_payroll_rule_versions ADD CONSTRAINT payroll_rule_reviewer_fk FOREIGN KEY (reviewed_by) REFERENCES hr_users(id)',
    'SELECT 1'
  )
  FROM information_schema.KEY_COLUMN_USAGE
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'employee_payroll_rule_versions'
    AND CONSTRAINT_NAME = 'payroll_rule_reviewer_fk'
    AND COLUMN_NAME = 'reviewed_by'
    AND REFERENCED_TABLE_SCHEMA = DATABASE()
    AND REFERENCED_TABLE_NAME = 'hr_users'
    AND REFERENCED_COLUMN_NAME = 'id'
);
PREPARE payroll_phase2_stmt FROM @payroll_phase2_ddl;
EXECUTE payroll_phase2_stmt;
DEALLOCATE PREPARE payroll_phase2_stmt;

CREATE TABLE IF NOT EXISTS hr_payroll_benefits (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_by int unsigned NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS hr_payroll_policy_versions (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category varchar(40) NOT NULL,
  benefit_id int unsigned DEFAULT NULL,
  effective_from date NOT NULL,
  effective_until date DEFAULT NULL,
  official_reference varchar(500) NOT NULL,
  rule_values json NOT NULL,
  created_by int unsigned NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by int unsigned DEFAULT NULL,
  reviewed_at datetime DEFAULT NULL,
  review_note varchar(1000) DEFAULT NULL,
  approved_by int unsigned DEFAULT NULL,
  approved_at datetime DEFAULT NULL,
  KEY payroll_policy_category_dates (category, effective_from, id),
  KEY payroll_policy_benefit_dates (benefit_id, effective_from, id),
  FOREIGN KEY (benefit_id) REFERENCES hr_payroll_benefits(id),
  FOREIGN KEY (created_by) REFERENCES hr_users(id),
  FOREIGN KEY (reviewed_by) REFERENCES hr_users(id),
  FOREIGN KEY (approved_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS hr_payroll_policy_assignments (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id int unsigned NOT NULL,
  salary_version_id int unsigned NOT NULL,
  work_version_id int unsigned NOT NULL,
  effective_from date NOT NULL,
  effective_until date DEFAULT NULL,
  authorization_reference varchar(500) NOT NULL,
  assigned_by int unsigned NOT NULL,
  assigned_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY payroll_assignment_start (employee_id, effective_from),
  FOREIGN KEY (employee_id) REFERENCES employees(employee_id),
  FOREIGN KEY (salary_version_id) REFERENCES hr_payroll_policy_versions(id),
  FOREIGN KEY (work_version_id) REFERENCES hr_payroll_policy_versions(id),
  FOREIGN KEY (assigned_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

INSERT IGNORE INTO hr_permissions(permission_code,description) VALUES
  ('employee_salary.rules.create','Submit payroll rule versions'),
  ('employee_salary.rules.review','Verify payroll rule sources and values'),
  ('employee_salary.rules.approve','Approve reviewed payroll rule versions'),
  ('employee_salary.policies.assign','Assign approved salary and work policies to employees');

INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
SELECT role_code,'employee_salary.rules.create' FROM hr_roles WHERE role_code IN ('hr_admin','hr_payroll_manager');
INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
SELECT role_code,'employee_salary.rules.review' FROM hr_roles WHERE role_code='hr_admin';
INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
SELECT role_code,'employee_salary.rules.approve' FROM hr_roles WHERE role_code='hr_admin';
INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
SELECT role_code,'employee_salary.policies.assign' FROM hr_roles WHERE role_code='hr_admin';
