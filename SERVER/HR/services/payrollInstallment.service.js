import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { getManilaDateTime } from '../controllers/System/Employees/attendanceLite.shared.js';
import { decimal, toCents } from './payrollStatutoryCalculation.service.js';

const error = (message, code = 'PAYROLL_INSTALLMENT_REVIEW', statusCode = 409) => Object.assign(new Error(message), { code, statusCode });
const types = ['salary_loan', 'cash_advance'];
const planQuery = `FROM employee_cash_advances a LEFT JOIN employee_installment_authorizations c ON c.advance_id=a.employee_cash_advance_id`;
const planFields = `a.employee_cash_advance_id AS id,a.reference_number,a.amount,a.deduction_per_payroll,a.start_deduction_date,
  a.remaining_balance,a.cash_advance_status,c.deduction_type,c.authorization_reference,c.approved_by,c.approved_at`;

export async function listInstallments(connection, employeeId) {
  const [rows] = await connection.query(`SELECT ${planFields} ${planQuery} WHERE a.employee_id=? ORDER BY a.employee_cash_advance_id DESC`, [employeeId]);
  return rows.map(row => ({ ...row, deducted_amount: decimal(toCents(row.amount) - toCents(row.remaining_balance)) }));
}

export async function approveInstallment(connection, req, employeeId, existingId = null) {
  const payload = req.body || {};
  const type = payload.deduction_type;
  const authorization = typeof payload.authorization_reference === 'string' ? payload.authorization_reference.trim() : '';
  if (!types.includes(type) || authorization.length < 4 || authorization.length > 200) throw error('Select a deduction type and enter the employee authorization reference.', 'PAYROLL_INSTALLMENT_INVALID', 400);
  const [[employee]] = await connection.query('SELECT employee_id FROM employees WHERE employee_id=? FOR UPDATE', [employeeId]);
  if (!employee) throw error('Employee was not found.', 'EMPLOYEE_NOT_FOUND', 404);
  const actor = req.authUser.id;
  let id = existingId;
  if (id) {
    const [[existing]] = await connection.query(`SELECT ${planFields} ${planQuery}
      WHERE a.employee_id=? AND a.employee_cash_advance_id=? FOR UPDATE`, [employeeId, id]);
    if (!existing || existing.authorization_reference || !['approved', 'active'].includes(existing.cash_advance_status)) {
      throw error('Select an active installment plan that still needs authorization.');
    }
    if (toCents(existing.deduction_per_payroll) <= 0 || toCents(existing.remaining_balance) > toCents(existing.amount)) {
      throw error('Confirm the existing plan amount and installment before approval.');
    }
  } else {
    const amount = toCents(payload.amount, 'Original amount');
    const payment = toCents(payload.deduction_per_payroll, 'Deduction per payroll');
    const reference = typeof payload.reference_number === 'string' ? payload.reference_number.trim() : '';
    const starts = payload.start_deduction_date;
    const date = typeof starts === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(starts) ? new Date(`${starts}T00:00:00Z`) : null;
    if (!amount || !payment || payment > amount || Math.ceil(amount / payment) > 65535 || !reference || reference.length > 60
      || !date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== starts || starts < '1900-01-01') {
      throw error('Enter a valid installment, reference and deduction start date.', 'PAYROLL_INSTALLMENT_INVALID', 400);
    }
    const [result] = await connection.query(`INSERT INTO employee_cash_advances
      (employee_id,reference_number,request_date,amount,installment_count,deduction_per_payroll,start_deduction_date,
       remaining_balance,cash_advance_status,approved_by_user_id,approved_at,created_by_user_id,updated_by_user_id)
      VALUES (?,?,?,?,?,?,?,?,'active',?,CURRENT_TIMESTAMP,?,?)`, [
      employeeId, reference, getManilaDateTime().date, decimal(amount), Math.ceil(amount / payment), decimal(payment), starts,
      decimal(amount), actor, actor, actor,
    ]);
    id = result.insertId;
  }
  await connection.query(`INSERT INTO employee_installment_authorizations
    (advance_id,deduction_type,authorization_reference,approved_by) VALUES (?,?,?,?)`, [id, type, authorization, actor]);
  await writeAuditLog(connection, req, {
    action: 'payroll.installment_approved', title: 'Payroll installment approved', module: 'Payroll',
    entityType: 'employee_cash_advance', entityId: String(id), metadata: { employeeId, type, authorization },
  });
  return { id };
}

export async function installmentDeductions(connection, { employeeId, payrollId, periodEnd, lock = false }) {
  const [rows] = await connection.query(`SELECT ${planFields} ${planQuery}
    WHERE a.employee_id=? AND a.start_deduction_date<=? AND a.remaining_balance>0
      AND a.cash_advance_status IN ('approved','active') ORDER BY a.employee_cash_advance_id${lock ? ' FOR UPDATE' : ''}`, [employeeId, periodEnd]);
  const issues = [];
  const deductions = [];
  for (const row of rows) {
    const balanceBefore = toCents(row.remaining_balance);
    const amount = Math.min(balanceBefore, toCents(row.deduction_per_payroll));
    if (!amount || !row.authorization_reference || balanceBefore > toCents(row.amount)) {
      issues.push({ dependency: 'installment', message: `Installment ${row.reference_number} requires verified authorization and balance. Confirm with accountant/DOLE/BIR.` });
      continue;
    }
    const [[pending]] = await connection.query(`SELECT p.employee_payroll_id FROM employee_payrolls p
      WHERE p.employee_id=? AND p.payroll_status='finalized' AND p.employee_payroll_id<>?
        AND JSON_CONTAINS(p.finalized_snapshot_json,JSON_OBJECT('planId',CAST(? AS UNSIGNED)),'$.statutory_calculation.deductions')
      LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [employeeId, payrollId || 0, row.id]);
    if (pending) issues.push({ dependency: 'installment', message: `A finalized payroll already includes installment ${row.reference_number}. Record that release before approving another deduction.` });
    deductions.push({
      planId: row.id, category: row.deduction_type, amount, balanceBefore, balanceAfter: balanceBefore - amount,
      reference_number: row.reference_number, authorization_reference: row.authorization_reference,
    });
  }
  return { deductions, issues };
}

async function applyEntry(connection, { planId, payroll, amount, date, balance, actor, originalId = null }) {
  const [result] = await connection.query(`INSERT INTO employee_cash_advance_deductions
    (employee_cash_advance_id,deduction_date,amount,remaining_balance_after,notes,created_by_user_id)
    VALUES (?,?,?,?,?,?)`, [planId, date, decimal(amount), decimal(balance), originalId ? 'Payroll reversal' : 'Payroll installment', actor]);
  await connection.query(`INSERT INTO employee_installment_payroll_entries (deduction_id,payroll_id,released_at,reverses_deduction_id)
    VALUES (?,?,?,?)`, [result.insertId, payroll.employee_payroll_id, payroll.released_at, originalId]);
  await connection.query(`UPDATE employee_cash_advances SET remaining_balance=?,cash_advance_status=?,updated_by_user_id=?
    WHERE employee_cash_advance_id=?`, [decimal(balance), balance ? 'active' : 'paid', actor, planId]);
}

export async function postInstallments(connection, payroll, actor) {
  const lines = (payroll.statutory_calculation?.deductions || []).filter(line => line.planId);
  for (const line of lines) {
    const [[plan]] = await connection.query(`SELECT remaining_balance,cash_advance_status FROM employee_cash_advances
      WHERE employee_cash_advance_id=? AND employee_id=? FOR UPDATE`, [line.planId, payroll.employee_id]);
    if (!plan || !['approved', 'active'].includes(plan.cash_advance_status) || toCents(plan.remaining_balance) !== line.balanceBefore) {
      throw error(`Installment ${line.reference_number} changed after finalization. Review the approved payroll before release.`);
    }
    await applyEntry(connection, { planId: line.planId, payroll, amount: line.amount, date: payroll.released_date, balance: line.balanceAfter, actor });
  }
}

export async function reverseInstallments(connection, payroll, date, actor) {
  if (!payroll.statutory_calculation?.deductions.some(line => line.planId)) return;
  const [entries] = await connection.query(`SELECT d.employee_cash_advance_deduction_id AS id,d.employee_cash_advance_id AS plan_id,d.amount,
    a.amount AS original_amount,a.remaining_balance FROM employee_installment_payroll_entries e
    JOIN employee_cash_advance_deductions d ON d.employee_cash_advance_deduction_id=e.deduction_id
    JOIN employee_cash_advances a ON a.employee_cash_advance_id=d.employee_cash_advance_id
    WHERE e.payroll_id=? AND e.released_at=? AND e.reverses_deduction_id IS NULL
    ORDER BY d.employee_cash_advance_id FOR UPDATE`, [payroll.employee_payroll_id, payroll.released_at]);
  if (entries.length !== payroll.statutory_calculation.deductions.filter(line => line.planId).length) throw error('The released installment records require reconciliation before undo.');
  for (const entry of entries) {
    const amount = toCents(entry.amount);
    const balance = toCents(entry.remaining_balance) + amount;
    if (balance > toCents(entry.original_amount)) throw error('The installment reversal would exceed the original balance.');
    await applyEntry(connection, { planId: entry.plan_id, payroll, amount: -amount, date, balance, actor, originalId: entry.id });
  }
}
