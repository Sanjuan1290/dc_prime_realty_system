export const PERMISSIONS = Object.freeze({
  "PAYROLL_UNDO": "employee_salary.undo",
  "AUDIT_VIEW": "audit.view",
  "EMPLOYEES_VIEW": "employees.view",
  "EMPLOYEES_MANAGE": "employees.manage",
  "GOVERNMENT_IDS_VIEW": "employees.government_ids.view",
  "GOVERNMENT_IDS_MANAGE": "employees.government_ids.manage",
  "GOVERNMENT_IDS_REVEAL": "employees.government_ids.reveal",
  "GOVERNMENT_IDS_REVIEW": "employees.government_ids.review",
  "EMPLOYEE_COMPENSATION_MANAGE": "employees.compensation.manage",
  "EMPLOYMENT_CHANGE_CREATE": "employees.employment_change.create",
  "EMPLOYMENT_HISTORY_VIEW": "employees.employment_history.view",
  "EMPLOYEE_SALARY_VIEW": "employee_salary.view",
  "PAYROLL_GENERATE": "employee_salary.generate",
  "PAYROLL_RECALCULATE_DRAFT": "employee_salary.recalculate_draft",
  "PAYROLL_FINALIZE": "employee_salary.finalize",
  "PAYROLL_CORRECT_FINALIZED": "employee_salary.correct_finalized",
  "PAYROLL_RELEASE": "employee_salary.release",
  "PAYROLL_HISTORY_VIEW": "employee_salary.history.view",
  "PAYROLL_SETTINGS_MANAGE": "employee_salary.settings.manage",
  "PAYROLL_RULE_CREATE": "employee_salary.rules.create",
  "PAYROLL_RULE_REVIEW": "employee_salary.rules.review",
  "PAYROLL_RULE_APPROVE": "employee_salary.rules.approve",
  "PAYROLL_POLICY_ASSIGN": "employee_salary.policies.assign",
  "PAYROLL_SUMMARY_EXPORT": "employee_salary.summary.export",
  "ATTENDANCE_VIEW": "attendance.view",
  "ATTENDANCE_MANAGE": "attendance.manage",
  "PAYROLL_RECEIPT_PRINT": "employee_salary.receipt.print",
  "PAYROLL_RECEIPT_EXPORT": "employee_salary.receipt.export"
})

export const hasPermission = (user, permission) => Boolean(
  user && permission && Array.isArray(user.permissions) && user.permissions.includes(permission)
)

export const canOpenPayrollSettings = (user) => [
  PERMISSIONS.PAYROLL_SETTINGS_MANAGE, PERMISSIONS.PAYROLL_RULE_CREATE,
  PERMISSIONS.PAYROLL_RULE_REVIEW, PERMISSIONS.PAYROLL_RULE_APPROVE, PERMISSIONS.PAYROLL_POLICY_ASSIGN,
].some(permission => hasPermission(user, permission))
