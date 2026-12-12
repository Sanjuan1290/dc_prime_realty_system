import { payrollSettingsCatalog } from '../config/payrollSettingsCatalog.js';
import { auditPayrollSetting, payrollRuleListTimestamps, ruleError, transitionPayrollRule, validRuleDate } from './payrollRuleWorkflow.service.js';
import { buildEmployeeNameSql } from '../controllers/System/Employees/employeeModule.shared.js';
import { toCents } from './payrollStatutoryCalculation.service.js';

const approvalColumns = `creator.display_name_snapshot AS creator_name,reviewer.display_name_snapshot AS reviewer_name,
  approver.display_name_snapshot AS approver_name`;
const approvalJoins = `JOIN hr_users creator ON creator.id=v.created_by
  LEFT JOIN hr_users reviewer ON reviewer.id=v.reviewed_by
  LEFT JOIN hr_users approver ON approver.id=v.approved_by`;
const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const positiveId = value => Number.isSafeInteger(value) && value > 0 && value <= 4294967295;
const checkedText = (value, label, limit, minimum = 1) => {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length < minimum || clean.length > limit) throw ruleError(`Enter ${label} between ${minimum} and ${limit} characters.`);
  return clean;
};
const dateRange = body => {
  const from = body.effective_from;
  const until = body.effective_until || null;
  if (!validRuleDate(from) || (until && (!validRuleDate(until) || until < from))) {
    throw ruleError('Enter a valid inclusive effective date range.');
  }
  return { from, until };
};

const readField = (field, value) => {
  const { label, type, optional, min, max, decimals, choices } = field;
  if (type === 'text' || type === 'textarea') return checkedText(value, label, type === 'text' ? 150 : 2000);
  if (type === 'boolean' && typeof value === 'boolean') return value;
  if (type === 'select' && typeof value === 'string' && Object.hasOwn(choices, value)) return value;
  if (type === 'number') {
    if (optional && (value === null || value === undefined || value === '')) return null;
    const raw = String(value ?? '').trim();
    const format = decimals ? new RegExp(`^\\d{1,12}(?:\\.\\d{1,${decimals}})?$`) : /^\d{1,12}$/;
    if (format.test(raw) && Number(raw) >= min && Number(raw) <= max) return Number(raw);
  }
  throw ruleError(`Enter a valid value for ${label}.`);
};
const readFields = (fields, input) => Object.fromEntries(fields.map(field => [field.key, readField(field, input?.[field.key])]));

function checkRanges(rows, label) {
  const sorted = [...rows].sort((a, b) => a.lower - b.lower);
  if (!sorted.length || sorted[0].lower !== 0 || sorted.at(-1).upper !== null || sorted.some((row, index) =>
    (row.upper !== null && row.upper < row.lower)
    || (index > 0 && (sorted[index - 1].upper === null || toCents(row.lower) - toCents(sorted[index - 1].upper) !== 1))
  )) throw ruleError(`${label} must cover every centavo starting at zero. Leave only the final upper limit blank.`);
}

function checkPolicyValues(category, values) {
  if (category === 'calendar' && values.firstPayday <= values.firstCutoffEnd) throw ruleError('The first payday must follow the first cutoff end.');
  if (category === 'work_policy' && values.arrangement === 'standard' && values.paidHours > 8) throw ruleError('Use an approved compressed workweek policy for an ordinary day longer than eight hours.');
  if (category === 'philhealth' && (values.minimum <= 0 || values.maximum < values.minimum || values.employeeRate <= 0 || values.employerRate <= 0 || values.employeeRate + values.employerRate > 100)) {
    throw ruleError('Verify the PhilHealth floor, ceiling and employee and employer shares.');
  }
  if (category === 'sss' || category === 'pagibig') checkRanges(values.brackets, payrollSettingsCatalog[category].label);
  if (category === 'sss' && values.brackets.some(row =>
    toCents(row.employeeTotal) !== toCents(row.employeeSS) + toCents(row.employeeMPF)
    || toCents(row.employerTotal) !== toCents(row.employerSS) + toCents(row.employerMPF) + toCents(row.ec)
    || row.msc <= 0
  )) throw ruleError('Verify each Monthly Salary Credit and reconcile the employee and employer component totals.');
  if (category === 'bir') {
    const schedules = new Set(values.brackets.map(row => row.frequency));
    if (!schedules.has('semi_monthly') || !schedules.has('annual')) throw ruleError('Provide semi-monthly and annual tax schedules.');
    for (const frequency of schedules) checkRanges(values.brackets.filter(row => row.frequency === frequency), frequency.replace('_', '-'));
    if (values.brackets.some(row => row.threshold > row.lower)) throw ruleError('The excess threshold cannot exceed the first amount in its bracket.');
  }
  if (category === 'benefit') {
    if (values.limitType !== 'none' && values.limit === null) throw ruleError('Enter the benefit limit.');
    if (values.limitType === 'days' && !Number.isInteger(values.limit)) throw ruleError('Enter the benefit limit as a whole number of days.');
    if (values.limitType === 'minimum_wage_percent' && values.limit > 100) throw ruleError('Enter a minimum-wage percentage from 0 to 100.');
    if (values.taxCategory === 'de_minimis' && values.limitType === 'none') throw ruleError('De minimis benefits need an applicable exemption limit.');
  }
}

export async function listPayrollPolicies(connection) {
  const [rows] = await connection.query(`SELECT v.*, ${approvalColumns}, ${payrollRuleListTimestamps}
    FROM hr_payroll_policy_versions v ${approvalJoins}
    ORDER BY v.effective_from DESC,v.id DESC`);
  return { catalog: payrollSettingsCatalog, versions: rows.map(row => ({ ...row, rule_values: json(row.rule_values) })) };
}

export async function submitPayrollPolicy(connection, req) {
  const body = req.body || {};
  const category = body.category;
  if (!Object.hasOwn(payrollSettingsCatalog, category)) throw ruleError('Choose a payroll settings category.');
  const { from, until } = dateRange(body);
  const reference = checkedText(body.official_reference, 'an official or company approval reference', 500, 8);
  const { fields, tables = [] } = payrollSettingsCatalog[category];
  const values = readFields(fields, body.values);
  for (const table of tables) {
    const rows = body.values?.[table.key];
    if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw ruleError(`Enter a valid ${table.label} table.`);
    values[table.key] = rows.map(row => readFields(table.columns, row));
  }
  checkPolicyValues(category, values);
  const actor = req.authUser.id;
  let benefitId = body.benefit_id ?? null;
  if (category === 'benefit') {
    if (benefitId === null) {
      const [result] = await connection.execute('INSERT INTO hr_payroll_benefits(created_by) VALUES (?)', [actor]);
      benefitId = result.insertId;
    } else {
      if (!positiveId(benefitId)) throw ruleError('Select a valid benefit.');
      const [[benefit]] = await connection.execute('SELECT id FROM hr_payroll_benefits WHERE id=? FOR UPDATE', [benefitId]);
      if (!benefit) throw ruleError('The benefit could not be found.', 'PAYROLL_BENEFIT_NOT_FOUND', 404);
    }
  } else if (benefitId !== null) throw ruleError('Only benefit versions may have a benefit ID.');
  const [result] = await connection.execute(`INSERT INTO hr_payroll_policy_versions
    (category,benefit_id,effective_from,effective_until,official_reference,rule_values,created_by)
    VALUES (?,?,?,?,?,?,?)`, [category, benefitId, from, until, reference, JSON.stringify(values), actor]);
  await auditPayrollSetting(connection, req, 'payroll_policy_version', result.insertId, 'rule_created',
    { category, benefitId, effectiveFrom: from, effectiveUntil: until, reference });
  return { id: result.insertId, benefit_id: benefitId };
}

export const reviewPayrollPolicy = (connection, req, id) => transitionPayrollRule(connection, req, id, 'policy', 'review');
export const approvePayrollPolicy = (connection, req, id) => transitionPayrollRule(connection, req, id, 'policy', 'approve');

export async function listPayrollPolicyAssignments(connection) {
  const [employees] = await connection.query(`SELECT e.employee_id,e.employee_code,${buildEmployeeNameSql('e')} AS employee_name
    FROM employees e WHERE e.employee_status='active' ORDER BY employee_name,e.employee_id`);
  const [assignments] = await connection.query(`SELECT a.*,${buildEmployeeNameSql('e')} AS employee_name,
    JSON_UNQUOTE(JSON_EXTRACT(s.rule_values,'$.name')) AS salary_name,
    JSON_UNQUOTE(JSON_EXTRACT(w.rule_values,'$.name')) AS work_name
    FROM hr_payroll_policy_assignments a JOIN employees e ON e.employee_id=a.employee_id
    JOIN hr_payroll_policy_versions s ON s.id=a.salary_version_id
    JOIN hr_payroll_policy_versions w ON w.id=a.work_version_id
    ORDER BY a.effective_from DESC,a.id DESC`);
  return { employees, assignments };
}

export async function assignPayrollPolicies(connection, req) {
  const body = req.body || {};
  const { employee_id: employeeId, salary_version_id: salaryId, work_version_id: workId } = body;
  if (![employeeId, salaryId, workId].every(positiveId)) throw ruleError('Select an employee and approved salary and work policies.');
  const { from, until } = dateRange(body);
  const reference = checkedText(body.authorization_reference, 'the employee policy authorization', 500, 8);
  const [[employee]] = await connection.execute('SELECT employee_id FROM employees WHERE employee_id=? FOR UPDATE', [employeeId]);
  if (!employee) throw ruleError('Employee was not found.', 'PAYROLL_EMPLOYEE_NOT_FOUND', 404);
  const [policies] = await connection.execute(`SELECT id,category,effective_from,effective_until,approved_by
    FROM hr_payroll_policy_versions WHERE id IN (?,?) FOR UPDATE`, [salaryId, workId]);
  const covers = (id, category) => policies.some(row => row.id === id && row.category === category && row.approved_by
    && row.effective_from <= from && (!row.effective_until || (until && row.effective_until >= until)));
  if (!covers(salaryId, 'salary_policy') || !covers(workId, 'work_policy')) {
    throw ruleError('Both selected policies must be approved and cover the assignment dates.', 'PAYROLL_ASSIGNMENT_POLICY_UNAVAILABLE', 409);
  }
  const [[existing]] = await connection.execute(`SELECT id FROM hr_payroll_policy_assignments
    WHERE employee_id=? AND effective_from=?`, [employeeId, from]);
  if (existing) throw ruleError('This employee already has an assignment starting on that date.', 'PAYROLL_ASSIGNMENT_DATE_IN_USE', 409);
  // The latest assignment that covers a date takes precedence. A temporary
  // assignment leaves the preceding effective history available when it ends.
  const [result] = await connection.execute(`INSERT INTO hr_payroll_policy_assignments
    (employee_id,salary_version_id,work_version_id,effective_from,effective_until,authorization_reference,assigned_by)
    VALUES (?,?,?,?,?,?,?)`, [employeeId, salaryId, workId, from, until, reference, req.authUser.id]);
  await auditPayrollSetting(connection, req, 'payroll_policy_assignment', result.insertId, 'policy_assigned',
    { employeeId, salaryId, workId, effectiveFrom: from, effectiveUntil: until, reference });
  return { id: result.insertId };
}
