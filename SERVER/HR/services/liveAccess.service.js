import {readFileSync} from 'node:fs';
// Add only HR-owned schema and grants. No business rows are rewritten at startup.
export async function ensureLiveAccess(db){
  for (const migration of ['20261118_payroll_undo.sql', '20261129_government_ids.sql', '20261129_payroll_calculation.sql', '20261130_employee_profile_photos.sql']) {
    for (const sql of readFileSync(new URL(`../migrations/${migration}`, import.meta.url), 'utf8').split(';').map(s => s.trim()).filter(Boolean)) {
      await db.query(sql);
    }
  }
  const [deductionColumns] = await db.query("SHOW COLUMNS FROM employee_payroll_settings LIKE 'attendance_deduction_rules_json'");
  if (!deductionColumns.length) {
    const migration = readFileSync(new URL('../migrations/20261130_payroll_attendance_deductions.sql', import.meta.url), 'utf8');
    try { await db.query(migration); }
    catch (error) { if (error.code !== 'ER_DUP_FIELDNAME') throw error; }
  }
  const permissions=[['audit.view','View HR and payroll audit history'],['employee_salary.receipt.print','Print finalized payroll receipts'],['employee_salary.receipt.export','Export finalized payroll receipts']];
  await db.query('INSERT IGNORE INTO hr_permissions(permission_code,description) VALUES (?,?),(?,?),(?,?)',permissions.flat());
  await db.query(`INSERT IGNORE INTO hr_role_permissions(role_code,permission_code)
    SELECT r.role_code,p.permission_code FROM hr_roles r CROSS JOIN hr_permissions p
    WHERE r.role_code IN ('hr_admin','hr_payroll_manager') AND p.permission_code IN (?,?,?)`,permissions.map(([code])=>code));
}
