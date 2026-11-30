import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { ATTENDANCE_DEDUCTION_TYPES, calculatePayrollAttendanceDeductions, calculatePhilippinePayroll, decimal, normalizeStatutoryRule, payrollRuleTypes, toCents } from './payrollStatutoryCalculation.service.js';
import { calculateAttendanceDeduction } from './payrollCalculation.service.js';
import { getManilaDateTime } from '../controllers/System/Employees/attendanceLite.shared.js';
import { installmentDeductions } from './payrollInstallment.service.js';

export const statutoryError = (message, code = 'PAYROLL_STATUTORY_REVIEW', statusCode = 409) => Object.assign(new Error(message), { statusCode, code });
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const validDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1000-01-01') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};
const approvalFields = 'id,rule_type,effective_from,effective_until,official_reference,rules_json,approved_by,approved_at';
const mapVersion = ({ rules_json, ...row }) => ({ ...row, rules: parse(rules_json) });
export async function listPayrollRuleVersions(connection) {
  const [rows] = await connection.query(`SELECT ${approvalFields} FROM employee_payroll_rule_versions ORDER BY rule_type,effective_from DESC LIMIT 250`);
  return rows.map(mapVersion);
}

export async function addPayrollRuleVersion(connection, req) {
  const { type, effective_from: start, effective_until: end, official_reference: reference, rules, approve } = req.body || {};
  if (!payrollRuleTypes.includes(type) || !validDate(start) || (end && (!validDate(end) || end < start)) || typeof approve !== 'boolean') {
    throw statutoryError('Enter a valid rule category, effective date range and approval status.', 'INVALID_PAYROLL_RULE', 400);
  }
  if (typeof reference !== 'string' || reference.trim().length < 8 || reference.length > 500) {
    throw statutoryError('Enter the official issuance or the approved company policy reference.', 'INVALID_PAYROLL_RULE', 400);
  }
  if (type !== 'company') {
    let url;
    try { url = new URL(reference); } catch {}
    const domain = { sss: 'sss.gov.ph', philhealth: 'philhealth.gov.ph', pagibig: 'pagibigfund.gov.ph', bir: 'bir.gov.ph' }[type];
    if (url?.protocol !== 'https:' || (url.hostname !== domain && !url.hostname.endsWith(`.${domain}`))) {
      throw statutoryError('Use a direct HTTPS reference on the issuing agency’s official domain.', 'INVALID_PAYROLL_RULE_REFERENCE', 400);
    }
  }
  const normalized = normalizeStatutoryRule(type, rules);
  const actor = req.authUser.id;
  const [[previous]] = await connection.query(`SELECT id,effective_until FROM employee_payroll_rule_versions
    WHERE rule_type=? AND effective_from=? FOR UPDATE`, [type, start]);
  if (previous) throw statutoryError('A version already exists on this effective date. Approve that version or add a version with a later effective date.', 'PAYROLL_RULE_VERSION_EXISTS');
  const [result] = await connection.query(`INSERT INTO employee_payroll_rule_versions
    (rule_type,effective_from,effective_until,official_reference,rules_json,created_by,approved_by,approved_at)
    VALUES (?,?,?,?,?,?,?,IF(? IS NULL,NULL,CURRENT_TIMESTAMP))`,
  [type, start, end || null, reference.trim(), JSON.stringify(normalized), actor, approve ? actor : null, approve ? actor : null]);
  await recordRuleAudit(connection, req, result.insertId, 'created', { type, from: start, until: end || null, approved: approve });
  return { id: result.insertId };
}

async function recordRuleAudit(connection, req, id, action, metadata) {
  await writeAuditLog(connection, req, {
    action: `payroll.rule_${action}`, module: 'Payroll', entityType: 'payroll_rule', entityId: String(id),
    title: action === 'approved' ? 'Payroll calculation rule approved' : 'Payroll calculation rule created', metadata,
  });
}

export async function approvePayrollRuleVersion(connection, req, id) {
  const [[version]] = await connection.query(`SELECT id,rule_type,effective_from,approved_by FROM employee_payroll_rule_versions WHERE id=? FOR UPDATE`, [id]);
  if (!version) throw statutoryError('Payroll calculation rule was not found.', 'PAYROLL_RULE_NOT_FOUND', 404);
  if (version.approved_by) return { id };
  await connection.query('UPDATE employee_payroll_rule_versions SET approved_by=?,approved_at=CURRENT_TIMESTAMP WHERE id=?', [req.authUser.id, id]);
  await recordRuleAudit(connection, req, id, 'approved', { type: version.rule_type, from: version.effective_from, before: 'requires_verification', after: 'approved' });
  return { id };
}

async function effectiveVersion(connection, type, date, lock) {
  const [[row]] = await connection.query(`SELECT ${approvalFields} FROM employee_payroll_rule_versions
    WHERE rule_type=? AND effective_from<=? ORDER BY effective_from DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [type, date]);
  return row && (!row.effective_until || date <= row.effective_until) ? mapVersion(row) : null;
}

export async function payrollRuleContext(connection, { periodStart, periodEnd, taxDate, lock = false }) {
  const versions = {};
  const issues = [];
  for (const type of payrollRuleTypes) {
    const date = type === 'bir' ? taxDate : periodEnd;
    const version = await effectiveVersion(connection, type, date, lock);
    versions[type] = version;
    if (type === 'company' && version && (version.effective_from > periodStart || (version.effective_until && version.effective_until < periodEnd))) {
      issues.push({ dependency: 'company', message: 'The approved company rules do not cover the full payroll period. Confirm with accountant/DOLE/BIR.' });
    }
  }
  return { versions, issues };
}

export async function payrollTaxVersionOn(connection, date) {
  return effectiveVersion(connection, 'bir', date, true);
}

const earningColumns = [
  ['basic_pay', 'halfMonthBasic', 'half_month_basic'],
  ['overtime_pay', 'overtimePay', 'overtime_pay'],
  ['rest_day_pay', 'restDayOvertimePay', 'rest_day_overtime_pay'],
  ['regular_holiday_pay', 'regularHolidayPay', 'regular_holiday_pay'],
  ['special_holiday_pay', 'specialHolidayPay', 'special_holiday_pay'],
  ['night_differential', 'nightDifferentialPay', 'night_differential_pay'],
  ['rice_allowance', 'riceAllowance', 'rice_allowance'],
  ['transportation_allowance', 'transportationAllowance', 'transportation_allowance'],
  ['attendance_bonus', 'attendanceBonus', 'attendance_bonus'],
];
const cents = value => toCents(value ?? 0);
const excludedDeduction = category => category === 'authorized_deduction' || category === 'manual_deduction';

export async function latestPayrollTaxAssessment(connection, payrollId, { lock = false } = {}) {
  if (!payrollId) return null;
  const [[row]] = await connection.query(`SELECT id,assessment_json,approval_reference,approved_by,approved_at
    FROM employee_payroll_tax_assessments WHERE payroll_id=? ORDER BY id DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [payrollId]);
  return row ? { ...parse(row.assessment_json), id: row.id, approvalReference: row.approval_reference,
    approvedBy: row.approved_by, approvedAt: row.approved_at } : null;
}

export async function calculateStatutoryDetail(connection, {
  context, employeeId, payrollId, periodStart, periodEnd, taxDate, hireDate, separationDate, monthlyBasic,
  money, attendance, payrollSettings, assessment, lock = false,
}) {
  const { versions } = context;
  const issues = [...context.issues];
  const firstHalf = periodStart.endsWith('-01');
  const month = periodEnd.slice(0, 7);
  const company = versions.company?.approved_by ? versions.company.rules : null;
  if (separationDate && (separationDate < periodStart || (separationDate < periodEnd && company?.separationProration !== 'scheduled_workdays'))) {
    issues.push({ dependency: 'employment', message: 'The recorded separation requires approved final-pay proration. Confirm with accountant/DOLE/BIR.' });
  }
  const taxYear = taxDate.slice(0, 4);
  let prior = null;
  if (!firstHalf && (!hireDate || hireDate <= `${month}-15`)) {
    const [[first]] = await connection.query(`SELECT p.employee_payroll_id,p.payroll_status,p.finalized_snapshot_json
      FROM employee_payrolls p INNER JOIN employee_payroll_periods pp ON pp.employee_payroll_period_id=p.employee_payroll_period_id
      WHERE p.employee_id=? AND pp.period_start=? AND pp.period_end=? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [employeeId, `${month}-01`, `${month}-15`]);
    const calculation = parse(first?.finalized_snapshot_json)?.statutory_calculation;
    if (first && ['finalized', 'released'].includes(first.payroll_status) && calculation?.monthlyBasis) {
      prior = { id: first.employee_payroll_id, monthlyBasis: calculation.monthlyBasis };
    } else {
      issues.push({ dependency: 'prior_cutoff', message: 'The first cutoff needs an approved calculation to establish actual monthly contribution bases. Confirm with accountant/DOLE/BIR.' });
    }
  }
  if (company?.requiredIds.length) {
    const [ids] = await connection.query(`SELECT id_type FROM employee_government_ids WHERE employee_id=?
      AND number_encrypted IS NOT NULL AND review_status<>'rejected'${lock ? ' FOR UPDATE' : ''}`, [employeeId]);
    const provided = new Set(ids.map(row => row.id_type));
    const missing = company.requiredIds.filter(id => !provided.has(id));
    if (missing.length) issues.push({ dependency: 'identification', message: `Required identification numbers are missing or rejected: ${missing.map(id => id.toUpperCase()).join(', ')}.` });
  }
  if (!cents(monthlyBasic)) issues.push({ dependency: 'salary', message: 'Provide positive monthly basic pay for this employee.' });
  const ordinaryHolidayMinutes = type => Number(attendance[`${type}HolidayMinutes`] || 0) - [
    'HolidayOvertimeMinutes', 'HolidayRestMinutes', 'HolidayRestOvertimeMinutes',
  ].reduce((total, suffix) => total + Number(attendance[type + suffix] || 0), 0);
  for (const [minutes, key, label] of [
    [attendance.overtimeMinutes, 'regular_ot_multiplier', 'regular overtime'],
    [attendance.restDayOvertimeMinutes, 'rest_day_ot_multiplier', 'rest-day work'],
    [ordinaryHolidayMinutes('regular'), 'regular_holiday_multiplier', 'regular holidays'],
    [ordinaryHolidayMinutes('special'), 'special_holiday_multiplier', 'special holidays'],
    [attendance.regularHolidayOvertimeMinutes, 'regular_holiday_ot_multiplier', 'regular holiday overtime'],
    [attendance.specialHolidayOvertimeMinutes, 'special_holiday_ot_multiplier', 'special holiday overtime'],
    [attendance.nightDifferentialMinutes, 'night_differential_percentage', 'night differential'],
  ]) {
    if (Number(minutes) > 0 && !(Number(payrollSettings[key]) > 0)) issues.push({ dependency: 'premium', message: `Configure the ${label} rate. Confirm with accountant/DOLE/BIR.` });
  }
  for (const [minutes, key, label] of [
    [attendance.regularHolidayRestMinutes, 'regular', 'Regular holiday work on a rest day'],
    [attendance.regularHolidayRestOvertimeMinutes, 'regular_overtime', 'Regular holiday overtime on a rest day'],
    [attendance.specialHolidayRestMinutes, 'special', 'Special holiday work on a rest day'],
    [attendance.specialHolidayRestOvertimeMinutes, 'special_overtime', 'Special holiday overtime on a rest day'],
  ]) {
    if (minutes && !(Number(company?.restDayHolidayRates?.[key]) > 0)) issues.push({ dependency: 'premium', message: `${label} requires an approved combined rate. Confirm with accountant/DOLE/BIR.` });
  }
  if (attendance.restDayBeyondOrdinaryMinutes && !(Number(company?.restDayOvertimeRate) > 0)) {
    issues.push({ dependency: 'premium', message: 'Rest-day overtime beyond ordinary hours needs an approved rate. Confirm with accountant/DOLE/BIR.' });
  }
  if (attendance.doublePayMinutes) issues.push({ dependency: 'premium', message: 'Double-pay attendance requires a verified payment rule. Confirm with accountant/DOLE/BIR.' });
  const [adjustments] = payrollId ? await connection.query(`SELECT id,category,amount,description,reference_number,reason,
    authorization_reference,recorded_by,recorded_at FROM employee_payroll_adjustments WHERE payroll_id=? AND voided_at IS NULL
    ORDER BY id${lock ? ' FOR UPDATE' : ''}`, [payrollId]) : [[]];
  const [[previousAverage]] = company ? await connection.query(`SELECT p.employee_payroll_id FROM employee_payrolls p
    JOIN employee_payroll_periods pp ON pp.employee_payroll_period_id=p.employee_payroll_period_id
    WHERE p.employee_id=? AND pp.period_start < ? AND pp.period_start >= ?
      AND p.payroll_status IN ('finalized','released')
      AND JSON_UNQUOTE(JSON_EXTRACT(p.finalized_snapshot_json,'$.statutory_calculation.tax.method'))='cumulative_average'
      AND JSON_UNQUOTE(JSON_EXTRACT(p.finalized_snapshot_json,'$.statutory_calculation.tax.date')) BETWEEN ? AND ?
    ORDER BY pp.period_start DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
  [employeeId, periodStart, `${Number(taxYear) - 1}-12-01`, `${taxYear}-01-01`, `${taxYear}-12-31`]) : [[]];
  const lines = adjustments.map(({ amount, ...row }) => ({ ...row, amount: cents(amount) }));
  const [recurring] = await connection.query(`SELECT id,category,amount,description,reference_number,authorization_reference,
    effective_from,effective_until,recorded_by,recorded_at FROM employee_recurring_earnings
    WHERE employee_id=? AND effective_from<=? AND (effective_until IS NULL OR effective_until>=?)
      AND cutoff IN (?, 'every_cutoff') ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
  [employeeId, periodStart, periodEnd, firstHalf ? 'first_half' : 'second_half']);
  const recurringLines = recurring.map(({ id, amount, ...row }) => ({
    ...row, recurringId: id, recurrence: 'recurring', amount: cents(amount),
  }));
  const earnings = [
    ...earningColumns.map(([category, camel, snake]) => ({ category, recurrence: 'recurring', amount: cents(money[camel] ?? money[snake]) })),
    ...recurringLines,
    ...lines.filter(row => !excludedDeduction(row.category)).map(row => ({ ...row, recurrence: 'one_time' })),
  ];
  const attendanceAmounts = calculatePayrollAttendanceDeductions({
    attendance,
    basicPay: cents(money.halfMonthBasic ?? money.half_month_basic),
    missedPay: cents(calculateAttendanceDeduction({
      tardinessAbsenceMinutes: attendance.tardinessAbsenceMinutes,
      hourlyRate: money.hourlyRate ?? money.hourly_rate_snapshot,
    })),
    rules: payrollSettings.attendance_deduction_rules,
  });
  const installment = await installmentDeductions(connection, { employeeId, payrollId, periodEnd, lock });
  const deductions = [
    ...ATTENDANCE_DEDUCTION_TYPES.map((category, index) => ({ category, amount: attendanceAmounts[index], attendance: true })),
    ...lines.filter(row => excludedDeduction(row.category)),
    ...installment.deductions,
  ];
  return calculatePhilippinePayroll({ versions, earnings, deductions, month, taxDate, firstHalf,
    monthlyBasic: cents(monthlyBasic), prior, issues: [...issues, ...installment.issues], assessment, cumulativeAlreadyApplied: Boolean(previousAverage),
    requiresAnnualization: Boolean(company && ((periodStart.endsWith('-12-01') && taxDate.slice(5, 7) === '12')
      || (separationDate && separationDate >= periodStart && separationDate <= periodEnd))),
    collectAtFirstCutoff: Boolean(firstHalf && separationDate && separationDate >= periodStart && separationDate <= periodEnd),
  });
}

export async function saveStatutoryDetail(connection, payrollId, detail) {
  const values = [detail.gross, detail.statutory, detail.other, detail.employer, detail.net, detail.employerCost].map(decimal);
  await connection.query(`INSERT INTO employee_payroll_calculation_details
    (payroll_id,gross_earnings,employee_statutory,other_deductions,employer_contributions,net_pay,employer_cost,detail_json)
    VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE gross_earnings=VALUES(gross_earnings),
    employee_statutory=VALUES(employee_statutory),other_deductions=VALUES(other_deductions),
    employer_contributions=VALUES(employer_contributions),net_pay=VALUES(net_pay),employer_cost=VALUES(employer_cost),detail_json=VALUES(detail_json)`,
  [payrollId, ...values, JSON.stringify(detail)]);
}

export async function writePayrollAdjustment(connection, req, payrollId) {
  const [[payroll]] = await connection.query('SELECT payroll_status FROM employee_payrolls WHERE employee_payroll_id=? FOR UPDATE', [payrollId]);
  if (payroll?.payroll_status !== 'draft') throw statutoryError('Payroll adjustments require an active Draft.');
  const payload = req.body || {};
  const text = (value, max) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      throw statutoryError('Provide a description, reference, reason and documented authorization.', 'INVALID_PAYROLL_ADJUSTMENT', 400);
    }
    return value.trim();
  };
  const categories = ['commission', 'performance_bonus', 'other_incentive', 'other_allowance', 'manual_earning', 'thirteenth_month',
    'other_benefit', 'de_minimis_benefit', 'authorized_deduction', 'manual_deduction'];
  const amount = toCents(payload.amount);
  if (!categories.includes(payload.category) || amount <= 0) {
    throw statutoryError('Select a category and a positive amount.', 'INVALID_PAYROLL_ADJUSTMENT', 400);
  }
  const [result] = await connection.query(`INSERT INTO employee_payroll_adjustments
    (payroll_id,category,amount,description,reference_number,reason,authorization_reference,recorded_by)
    VALUES (?,?,?,?,?,?,?,?)`, [payrollId, payload.category, decimal(amount), text(payload.description, 200), text(payload.reference_number, 100),
    text(payload.reason, 1000), text(payload.authorization_reference, 200), req.authUser.id]);
  await writeAuditLog(connection, req, {
    action: 'payroll.adjustment_added', module: 'Payroll', title: 'Payroll adjustment added',
    entityType: 'payroll_adjustment', entityId: String(result.insertId), metadata: { payrollId, category: payload.category, amount: decimal(amount) },
  });
  return { id: result.insertId };
}

export async function voidPayrollAdjustment(connection, req, payrollId, id) {
  const [[payroll]] = await connection.query('SELECT payroll_status FROM employee_payrolls WHERE employee_payroll_id=? FOR UPDATE', [payrollId]);
  if (payroll?.payroll_status !== 'draft') throw statutoryError('Payroll adjustments require an active Draft.');
  const reason = req.body?.reason;
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) throw statutoryError('Enter a reason for voiding this adjustment.', 'INVALID_PAYROLL_ADJUSTMENT', 400);
  const [result] = await connection.query(`UPDATE employee_payroll_adjustments SET voided_by=?,voided_at=CURRENT_TIMESTAMP,void_reason=?
    WHERE id=? AND payroll_id=? AND voided_at IS NULL`, [req.authUser.id, reason.trim(), id, payrollId]);
  if (!result.affectedRows) throw statutoryError('Active payroll adjustment was not found.', 'PAYROLL_ADJUSTMENT_NOT_FOUND', 404);
  await writeAuditLog(connection, req, {
    action: 'payroll.adjustment_voided', module: 'Payroll', title: 'Payroll adjustment voided',
    entityType: 'payroll_adjustment', entityId: String(id), metadata: { payrollId, reason: reason.trim() },
  });
  return { id };
}

export async function approvePayrollTaxAssessment(connection, req, payrollId) {
  const [[payroll]] = await connection.query(`SELECT p.payroll_status,pp.period_end FROM employee_payrolls p
    JOIN employee_payroll_periods pp ON pp.employee_payroll_period_id=p.employee_payroll_period_id
    WHERE p.employee_payroll_id=? FOR UPDATE`, [payrollId]);
  if (payroll?.payroll_status !== 'draft') throw statutoryError('A tax assessment requires an active Draft.');
  const body = req.body || {};
  const reference = typeof body.approval_reference === 'string' ? body.approval_reference.trim() : '';
  const method = body.method;
  const paymentDate = body.planned_payment_date || null;
  const currentYear = Number(getManilaDateTime().date.slice(0, 4));
  if (!['periodic', 'cumulative_average', 'annualized'].includes(method) || !Number.isInteger(body.tax_year)
    || body.tax_year < 1900 || body.tax_year > currentYear + 1 || typeof body.minimum_wage !== 'boolean'
    || (paymentDate && (!validDate(paymentDate) || paymentDate < payroll.period_end || Number(paymentDate.slice(0, 4)) !== body.tax_year))
    || reference.length < 4 || reference.length > 200
    || (method === 'cumulative_average' && (!Number.isInteger(body.payroll_periods) || body.payroll_periods < 1 || body.payroll_periods > 366))) {
    throw statutoryError('Provide a verified withholding method, tax year, and approval reference.', 'PAYROLL_TAX_ASSESSMENT_INVALID', 400);
  }
  const assessment = {
    taxYear: body.tax_year, method, minimumWage: body.minimum_wage,
    plannedPaymentDate: paymentDate,
    payrollPeriods: method === 'cumulative_average' ? body.payroll_periods : null,
    currentEmployerTaxable: toCents(body.current_employer_taxable, 'Current employer’s earlier taxable pay'),
    currentEmployerWithheld: toCents(body.current_employer_withheld, 'Current employer’s prior withholding'),
    previousEmployerTaxable: toCents(body.previous_employer_taxable, 'Previous employer taxable compensation'),
    previousEmployerWithheld: toCents(body.previous_employer_withheld, 'Previous employer withholding'),
    priorCappedBenefits: toCents(body.prior_capped_benefits, 'Previously paid benefits counted toward the annual cap'),
    deMinimisEligible: toCents(body.de_minimis_eligible, 'Verified current-run de minimis exemption'),
  };
  const [result] = await connection.query(`INSERT INTO employee_payroll_tax_assessments
    (payroll_id,assessment_json,approval_reference,approved_by) VALUES (?,?,?,?)`,
  [payrollId, JSON.stringify(assessment), reference, req.authUser.id]);
  await writeAuditLog(connection, req, {
    action: 'payroll.tax_assessment_approved', module: 'Payroll', title: 'Payroll tax assessment approved',
    entityType: 'payroll_tax_assessment', entityId: String(result.insertId), metadata: { payrollId, taxYear: assessment.taxYear, method, minimumWage: assessment.minimumWage, paymentDate },
  });
  return { id: result.insertId };
}

export async function listRecurringEarnings(connection, employeeId) {
  const [rows] = await connection.query(`SELECT id,category,amount,description,reference_number,authorization_reference,
    cutoff,effective_from,effective_until,ended_at FROM employee_recurring_earnings
    WHERE employee_id=? ORDER BY effective_from DESC,id DESC`, [employeeId]);
  return rows;
}

const cutoffEnd = date => validDate(date) && (date.slice(8) === '15'
  || new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).getUTCDate() === 1);
const trimmed = (value, max) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
export async function addRecurringEarning(connection, req, employeeId) {
  const data = req.body || {};
  const categories = ['other_allowance', 'manual_earning', 'commission', 'performance_bonus', 'other_incentive'];
  const description = trimmed(data.description, 200);
  const reference = trimmed(data.reference_number, 100);
  const authorization = trimmed(data.authorization_reference, 200);
  const amount = toCents(data.amount);
  if (!categories.includes(data.category) || !['first_half', 'second_half', 'every_cutoff'].includes(data.cutoff)
    || !validDate(data.effective_from) || !['01', '16'].includes(data.effective_from.slice(8))
    || (data.effective_until && (!cutoffEnd(data.effective_until) || data.effective_until < data.effective_from))
    || !description || !reference || !authorization || amount <= 0) {
    throw statutoryError('Provide an authorized amount, reference and effective dates aligned to payroll cutoffs.', 'RECURRING_EARNING_INVALID', 400);
  }
  const [[employee]] = await connection.query('SELECT employee_id FROM employees WHERE employee_id=? FOR UPDATE', [employeeId]);
  if (!employee) throw statutoryError('Employee was not found.', 'EMPLOYEE_NOT_FOUND', 404);
  const [result] = await connection.query(`INSERT INTO employee_recurring_earnings
    (employee_id,category,amount,description,reference_number,authorization_reference,cutoff,effective_from,effective_until,recorded_by)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, [employeeId, data.category, decimal(amount), description, reference,
    authorization, data.cutoff, data.effective_from, data.effective_until || null, req.authUser.id]);
  await writeAuditLog(connection, req, {
    action: 'payroll.recurring_earning_added', title: 'Recurring payroll earning added', module: 'Payroll',
    entityType: 'employee_recurring_earning', entityId: String(result.insertId),
    metadata: { employeeId, category: data.category, amount: decimal(amount), from: data.effective_from, until: data.effective_until || null },
  });
  return { id: result.insertId };
}

export async function endRecurringEarning(connection, req, employeeId, id) {
  const end = req.body?.effective_until;
  const reason = trimmed(req.body?.reason, 500);
  if (!cutoffEnd(end) || !reason) throw statutoryError('Enter a cutoff end date and a reason.', 'RECURRING_EARNING_INVALID', 400);
  const [[row]] = await connection.query(`SELECT effective_from,effective_until FROM employee_recurring_earnings
    WHERE id=? AND employee_id=? FOR UPDATE`, [id, employeeId]);
  if (!row) throw statutoryError('Recurring earning was not found.', 'RECURRING_EARNING_NOT_FOUND', 404);
  if (end < row.effective_from || (row.effective_until && end >= row.effective_until)) throw statutoryError('Choose a cutoff end within the recorded earning period.');
  await connection.query(`UPDATE employee_recurring_earnings SET effective_until=?,ended_by=?,ended_at=CURRENT_TIMESTAMP,end_reason=? WHERE id=?`,
  [end, req.authUser.id, reason, id]);
  await writeAuditLog(connection, req, {
    action: 'payroll.recurring_earning_ended', title: 'Recurring payroll earning end recorded', module: 'Payroll',
    entityType: 'employee_recurring_earning', entityId: String(id), metadata: { employeeId, previousEnd: row.effective_until, newEnd: end, reason },
  });
  return { id };
}
