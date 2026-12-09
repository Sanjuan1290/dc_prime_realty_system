import { decimal, toCents } from './payrollStatutoryCalculation.service.js';

const json = value => typeof value === 'string' ? JSON.parse(value) : value;
const centavos = value => toCents(value ?? 0);
const kindColumns = {
  monthly: ['gross', 'statutory', 'other', 'net', 'employer', 'employer_cost'],
  employee: ['basic', 'gross', 'statutory', 'other', 'net', 'release_date'],
  earnings: ['basic', 'regular_overtime', 'rest_day_pay', 'regular_holiday_pay', 'special_holiday_pay', 'night_differential', 'rice', 'transportation', 'attendance_bonus', 'additions', 'gross'],
  contributions: ['contribution_month', 'sss_basis', 'sss_msc', 'sss_employee', 'sss_employer', 'sss_ec', 'philhealth_basis', 'philhealth_employee',
    'philhealth_employer', 'pagibig_basis', 'pagibig_employee', 'pagibig_employer'],
  withholding: ['tax_date', 'tax_method', 'taxable_compensation', 'non_taxable_compensation', 'withholding_tax'],
  deductions: ['late', 'undertime', 'absence', 'cash_advance', 'salary_loan', 'manual_deductions', 'other'],
  employer_cost: ['gross', 'sss_employer', 'sss_ec', 'philhealth_employer', 'pagibig_employer', 'employer', 'employer_cost'],
  release: ['net', 'release_date', 'release_amount', 'payment_method', 'payment_reference', 'reversal_date'],
  reconciliation: ['gross', 'sss_employee', 'philhealth_employee', 'pagibig_employee', 'withholding_tax', 'statutory', 'other',
    'net', 'sss_employer', 'sss_ec', 'philhealth_employer', 'pagibig_employer', 'employer', 'employer_cost', 'release_date', 'release_amount', 'reversal_date'],
};
const error = message => Object.assign(new Error(message), { statusCode: 400, code: 'PAYROLL_REPORT_FILTER_INVALID' });
const common = ['payroll_reference', 'employee_code', 'employee_name', 'department', 'period_start', 'period_end', 'status'];

export function summarizePayrollRegister(rows) {
  const summary = { employeeCount: 0, basic: 0, allowances: 0, gross: 0, statutory: 0, other: 0, deductions: 0, net: 0,
    employer: 0, employerCost: 0, released: 0, pendingRelease: 0, pendingCalculation: 0,
    draftCount: 0, pendingReleaseCount: 0, releasedCount: 0 };
  const unavailable = new Set();
  const addAmount = (key, value) => {
    if (value == null) unavailable.add(key);
    else summary[key] += value;
  };
  for (const row of rows) {
    if (row.payroll_status === 'cancelled') continue;
    const detail = row.statutory_calculation;
    const isDraft = row.payroll_status === 'draft';
    const net = detail ? detail.net : isDraft || row.net_fund_release == null ? null : centavos(row.net_fund_release);
    const gross = detail?.gross ?? centavos(row.gross_pay);
    const other = detail?.other ?? (centavos(row.attendance_deduction) + centavos(row.manual_deductions_total));
    summary.employeeCount++;
    summary.basic += detail?.basic ?? centavos(row.half_month_basic);
    summary.allowances += detail?.allowances
      ?? (centavos(row.rice_allowance) + centavos(row.transportation_allowance) + centavos(row.attendance_bonus));
    summary.gross += gross;
    summary.other += other;
    addAmount('statutory', detail?.statutory);
    addAmount('deductions', detail?.totalDeductions);
    addAmount('net', net);
    addAmount('employer', detail?.employer);
    addAmount('employerCost', detail?.employerCost);
    if (isDraft) {
      summary.draftCount++;
      if (net == null || detail?.employerCost == null) summary.pendingCalculation++;
    }
    if (row.payroll_status === 'released') {
      summary.releasedCount++;
      addAmount('released', net);
    }
    if (['finalized', 'corrected'].includes(row.payroll_status)) {
      summary.pendingReleaseCount++;
      addAmount('pendingRelease', net);
    }
  }
  for (const key of unavailable) summary[key] = null;
  return summary;
}

function mapReportRow(row, reversed = null) {
  const detail = json(row.finalized_snapshot_json)?.statutory_calculation;
  const sum = (entries, categories) => entries.filter(line => categories.includes(line.category)).reduce((total, line) => total + line.amount, 0);
  return {
    payroll_reference: `PAY-${row.employee_payroll_id}`, employee_code: row.employee_code,
    employee_name: row.employee_name_snapshot, department: row.department_snapshot, period_start: row.period_start,
    period_end: row.period_end, status: reversed ? 'reversed' : row.payroll_status,
    gross: detail ? decimal(detail.gross) : row.gross_pay, statutory: detail ? decimal(detail.statutory) : null,
    other: detail ? decimal(detail.other) : decimal(centavos(row.attendance_deduction) + centavos(row.manual_deductions_total)),
    net: detail ? decimal(detail.net) : row.net_fund_release, employer: detail ? decimal(detail.employer) : null,
    employer_cost: detail ? decimal(detail.employerCost) : null,
    basic: row.half_month_basic, regular_overtime: row.overtime_pay, rest_day_pay: row.rest_day_overtime_pay,
    regular_holiday_pay: row.regular_holiday_pay, special_holiday_pay: row.special_holiday_pay, night_differential: row.night_differential_pay,
    rice: row.rice_allowance, transportation: row.transportation_allowance, attendance_bonus: row.attendance_bonus, additions: row.manual_additions_total,
    contribution_month: detail?.agency.sss.month,
    sss_basis: decimal(detail?.agency.sss.basis ?? null), sss_msc: decimal(detail?.agency.sss.msc ?? null),
    sss_employee: decimal(detail?.agency.sss.employee ?? null), sss_employer: decimal(detail?.agency.sss.employer ?? null), sss_ec: decimal(detail?.agency.sss.ec ?? null),
    philhealth_basis: decimal(detail?.agency.philhealth.basis ?? null),
    philhealth_employee: decimal(detail?.agency.philhealth.employee ?? null), philhealth_employer: decimal(detail?.agency.philhealth.employer ?? null),
    pagibig_basis: decimal(detail?.agency.pagibig.basis ?? null),
    pagibig_employee: decimal(detail?.agency.pagibig.employee ?? null), pagibig_employer: decimal(detail?.agency.pagibig.employer ?? null),
    tax_date: detail?.tax.date, tax_method: detail?.tax.method, taxable_compensation: decimal(detail?.tax.taxable ?? null),
    non_taxable_compensation: decimal(detail?.tax.exempt ?? null), withholding_tax: decimal(detail?.tax.amount ?? null),
    late: detail ? decimal(sum(detail.deductions, ['late'])) : null,
    undertime: detail ? decimal(sum(detail.deductions, ['undertime'])) : null,
    absence: detail ? decimal(sum(detail.deductions, ['absence'])) : null,
    cash_advance: detail ? decimal(sum(detail.deductions, ['cash_advance'])) : null,
    salary_loan: detail ? decimal(sum(detail.deductions, ['salary_loan'])) : null,
    manual_deductions: detail ? decimal(sum(detail.deductions, ['manual_deduction', 'authorized_deduction'])) : row.manual_deductions_total,
    release_date: row.released_date, release_amount: row.released_date ? (row.actual_released_amount ?? row.net_fund_release) : null,
    payment_method: row.payment_method, payment_reference: row.release_reference, reversal_date: reversed,
  };
}

export async function payrollReport(connection, { type, from, to, employeeId }) {
  if (!Object.hasOwn(kindColumns, type)) throw error('Select an available payroll report.');
  const release = ['release', 'reconciliation'].includes(type);
  const params = [from, to];
  const employeeFilter = employeeId ? 'AND p.employee_id=?' : '';
  if (employeeId) params.push(employeeId);
  const [rows] = await connection.query(`SELECT p.*,e.employee_code,pp.period_start,pp.period_end,
    pay.actual_amount AS actual_released_amount,pay.payment_method
    FROM employee_payrolls p JOIN employees e ON e.employee_id=p.employee_id
    JOIN employee_payroll_periods pp ON pp.employee_payroll_period_id=p.employee_payroll_period_id
    LEFT JOIN employee_payroll_payment_details pay ON pay.payroll_id=p.employee_payroll_id AND pay.released_at=p.released_at
    WHERE p.payroll_status IN (${release ? "'released'" : "'finalized','corrected','released'"})
    AND ${release ? 'p.released_date' : 'pp.period_end'} BETWEEN ? AND ? ${employeeFilter}
    ORDER BY pp.period_start,p.employee_id LIMIT 1001`, params);
  const mapped = rows.map(row => mapReportRow(row));
  if (release) {
    const [reversals] = await connection.query(`SELECT h.snapshot_json,h.cash_date FROM hr_payroll_undo_history h
      JOIN employee_payrolls p ON p.employee_payroll_id=h.payroll_id
      WHERE h.previous_status='released' AND h.cash_date BETWEEN ? AND ? ${employeeFilter}
      ORDER BY h.cash_date,h.id LIMIT 1001`, params);
    for (const row of reversals) mapped.push(mapReportRow(json(row.snapshot_json), row.cash_date));
  }
  if (mapped.length > 1000) throw error('This report exceeds 1,000 entries. Choose a shorter date range.');
  if (type === 'monthly') {
    const totals = new Map();
    for (const row of mapped) {
      const month = row.period_end.slice(0, 7);
      const summary = totals.get(month) || { month, payroll_count: 0, gross: 0, statutory: 0, other: 0, net: 0, employer: 0, employer_cost: 0 };
      summary.payroll_count++;
      for (const column of kindColumns.monthly) {
        if (row[column] === null || summary[column] === null) summary[column] = null;
        else {
          const value = String(row[column]);
          summary[column] += value.startsWith('-') ? -toCents(value.slice(1)) : toCents(value);
        }
      }
      totals.set(month, summary);
    }
    return { columns: ['month', 'payroll_count', ...kindColumns.monthly], rows: Array.from(totals.values(), row => ({
      ...row, ...Object.fromEntries(kindColumns.monthly.map(column => [column, decimal(row[column])])),
    })) };
  }
  return { columns: [...common, ...kindColumns[type]], rows: mapped };
}

export function payrollReportCsv({ columns, rows }) {
  const cell = value => {
    const text = String(value ?? '');
    const safe = /^\s*[=+@-]/.test(text) && !/^-\d+(?:\.\d{1,2})?$/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return ['\uFEFF' + columns.join(','), ...rows.map(row => columns.map(column => cell(row[column])).join(','))].join('\r\n') + '\r\n';
}
