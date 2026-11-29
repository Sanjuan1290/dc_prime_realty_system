CREATE TABLE IF NOT EXISTS employee_payroll_rule_versions (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  rule_type enum('company','sss','philhealth','pagibig','bir') NOT NULL,
  effective_from date NOT NULL,
  effective_until date DEFAULT NULL,
  official_reference varchar(500) NOT NULL,
  rules_json json NOT NULL,
  approved_by int unsigned DEFAULT NULL,
  approved_at datetime DEFAULT NULL,
  created_by int unsigned NOT NULL,
  created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY payroll_rule_effective (rule_type,effective_from),
  FOREIGN KEY (approved_by) REFERENCES hr_users(id),
  FOREIGN KEY (created_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_payroll_calculation_details (
  payroll_id int unsigned NOT NULL PRIMARY KEY,
  gross_earnings decimal(14,2) NOT NULL,
  employee_statutory decimal(14,2) DEFAULT NULL,
  other_deductions decimal(14,2) NOT NULL,
  employer_contributions decimal(14,2) DEFAULT NULL,
  net_pay decimal(14,2) DEFAULT NULL,
  employer_cost decimal(14,2) DEFAULT NULL,
  detail_json json NOT NULL,
  FOREIGN KEY (payroll_id) REFERENCES employee_payrolls(employee_payroll_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_payroll_adjustments (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  payroll_id int unsigned NOT NULL,
  category enum('commission','performance_bonus','other_incentive','other_allowance','manual_earning','thirteenth_month','other_benefit','de_minimis_benefit','authorized_deduction','manual_deduction') NOT NULL,
  amount decimal(14,2) NOT NULL,
  description varchar(200) NOT NULL,
  reference_number varchar(100) NOT NULL,
  reason varchar(1000) NOT NULL,
  authorization_reference varchar(200) NOT NULL,
  recorded_by int unsigned NOT NULL,
  recorded_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  voided_by int unsigned DEFAULT NULL,
  voided_at datetime DEFAULT NULL,
  void_reason varchar(1000) DEFAULT NULL,
  UNIQUE KEY payroll_adjustment_reference (payroll_id,reference_number),
  FOREIGN KEY (payroll_id) REFERENCES employee_payrolls(employee_payroll_id),
  FOREIGN KEY (recorded_by) REFERENCES hr_users(id),
  FOREIGN KEY (voided_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_payroll_payment_details (
  payroll_id int unsigned NOT NULL,
  released_at datetime NOT NULL,
  payment_method enum('cash','bank_transfer','check','other') NOT NULL,
  actual_amount decimal(14,2) NOT NULL,
  PRIMARY KEY (payroll_id,released_at),
  FOREIGN KEY (payroll_id) REFERENCES employee_payrolls(employee_payroll_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_payroll_tax_assessments (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  payroll_id int unsigned NOT NULL,
  assessment_json json NOT NULL,
  approval_reference varchar(200) NOT NULL,
  approved_by int unsigned NOT NULL,
  approved_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY payroll_tax_assessment_history (payroll_id,id),
  FOREIGN KEY (payroll_id) REFERENCES employee_payrolls(employee_payroll_id),
  FOREIGN KEY (approved_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_installment_authorizations (
  advance_id int unsigned NOT NULL PRIMARY KEY,
  deduction_type enum('salary_loan','cash_advance') NOT NULL,
  authorization_reference varchar(200) NOT NULL,
  approved_by int unsigned NOT NULL,
  approved_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (advance_id) REFERENCES employee_cash_advances(employee_cash_advance_id),
  FOREIGN KEY (approved_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_installment_payroll_entries (
  deduction_id int unsigned NOT NULL PRIMARY KEY,
  payroll_id int unsigned NOT NULL,
  released_at datetime NOT NULL,
  reverses_deduction_id int unsigned DEFAULT NULL,
  UNIQUE KEY installment_one_reversal (reverses_deduction_id),
  KEY installment_release_lookup (payroll_id,released_at),
  FOREIGN KEY (deduction_id) REFERENCES employee_cash_advance_deductions(employee_cash_advance_deduction_id),
  FOREIGN KEY (payroll_id) REFERENCES employee_payrolls(employee_payroll_id),
  FOREIGN KEY (reverses_deduction_id) REFERENCES employee_cash_advance_deductions(employee_cash_advance_deduction_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_employment_separations (
  employee_id int unsigned NOT NULL PRIMARY KEY,
  separated_on date DEFAULT NULL,
  reason varchar(500) NOT NULL,
  recorded_by int unsigned NOT NULL,
  recorded_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (employee_id) REFERENCES employees(employee_id),
  FOREIGN KEY (recorded_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS employee_recurring_earnings (
  id int unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id int unsigned NOT NULL,
  category enum('other_allowance','manual_earning','commission','performance_bonus','other_incentive') NOT NULL,
  amount decimal(14,2) NOT NULL,
  description varchar(200) NOT NULL,
  reference_number varchar(100) NOT NULL,
  authorization_reference varchar(200) NOT NULL,
  cutoff enum('first_half','second_half','every_cutoff') NOT NULL,
  effective_from date NOT NULL,
  effective_until date DEFAULT NULL,
  recorded_by int unsigned NOT NULL,
  recorded_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_by int unsigned DEFAULT NULL,
  ended_at datetime DEFAULT NULL,
  end_reason varchar(500) DEFAULT NULL,
  UNIQUE KEY recurring_earning_reference (employee_id,reference_number),
  KEY recurring_earning_period (employee_id,effective_from,effective_until),
  FOREIGN KEY (employee_id) REFERENCES employees(employee_id),
  FOREIGN KEY (recorded_by) REFERENCES hr_users(id),
  FOREIGN KEY (ended_by) REFERENCES hr_users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
