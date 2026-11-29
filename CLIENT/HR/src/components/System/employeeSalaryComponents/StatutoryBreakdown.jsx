import { money } from './payrollFormatters'

const labels = {
  basic_pay: 'Basic Pay', overtime_pay: 'Overtime Pay', rest_day_pay: 'Rest Day Pay', regular_holiday_pay: 'Regular Holiday Pay',
  special_holiday_pay: 'Special Non-Working Holiday Pay', night_differential: 'Night Shift Differential', rice_allowance: 'Rice Allowance',
  transportation_allowance: 'Transportation Allowance', attendance_bonus: 'Attendance Bonus', commission: 'Commission', performance_bonus: 'Performance Bonus',
  other_incentive: 'Other Incentive', other_allowance: 'Other Allowance', manual_earning: 'Manual Earning',
  thirteenth_month: '13th Month Pay', other_benefit: 'Other Qualifying Benefit', de_minimis_benefit: 'De Minimis Benefit',
  late: 'Late Deduction', undertime: 'Undertime Deduction', absence: 'Absence Deduction', salary_loan: 'Salary Loan', cash_advance: 'Cash Advance',
  authorized_deduction: 'Authorized Deduction', manual_deduction: 'Manual Deduction',
}
const agencies = { sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG' }
const statuses = { not_applicable: 'Not Applicable', not_configured: 'Not Configured', requires_verification: 'Requires Verification' }
export const centsMoney = (amount, status) => amount == null || status === 'not_applicable'
  ? statuses[status] || 'Pending Calculation'
  : money(amount / 100)
const lineLabel = line => line.description ? `${labels[line.category]} · ${line.description}` : labels[line.category]

function BreakdownTable({ title, rows, print }) {
  return <table className={`w-full border-collapse text-left text-sm ${print ? 'border border-black text-[12px]' : 'border border-slate-200'}`}>
    <thead className={print ? 'bg-[#d9d9d9]' : 'bg-slate-50'}>
      <tr><th className="px-3 py-2 font-bold">{title}</th><th className="px-3 py-2 text-right font-bold">Amount</th></tr>
    </thead>
    <tbody className={print ? 'divide-y divide-slate-300' : 'divide-y divide-slate-100'}>
      {rows.map(([label, amount, status], index) => <tr key={index}>
        <td className="px-3 py-1.5">{label}</td><td className="px-3 py-1.5 text-right tabular-nums">{centsMoney(amount, status)}</td>
      </tr>)}
    </tbody>
  </table>
}

export default function StatutoryBreakdown({ detail, taxOnly = false, print = false }) {
  if (!detail) return <p className="text-sm text-slate-600">This payroll predates the statutory breakdown.</p>
  const entries = Object.entries(agencies)
  const employee = entries.map(([key, label]) => [`${label} Contribution (Employee Share)`, detail.agency[key].employee, detail.agency[key].status])
  const employer = entries.map(([key, label]) => [`Employer ${label} Share`, detail.agency[key].employer, detail.agency[key].status])
  employer.splice(1, 0, ['Employer Employees’ Compensation', detail.agency.sss.ec, detail.agency.sss.status])
  const tax = detail.tax
  const sections = [
    ...(!taxOnly ? [['Earnings', [...detail.earnings.map(line => [lineLabel(line), line.amount]),
      ['Total Basic Pay', detail.basic], ['Total Additional Earnings', detail.additionalEarnings],
      ['Total Allowances', detail.allowances], ['Total Gross Earnings', detail.gross]]]] : []),
    ['Employee Statutory Deductions', [...employee, ['BIR Withholding Tax', tax.amount, tax.status], ['Total Statutory Deductions', detail.statutory]]],
    ...(!taxOnly ? [['Other Employee Deductions', [...detail.deductions.map(line => [lineLabel(line), line.amount]), ['Total Other Deductions', detail.other]]]] : []),
    ['Employer Contributions — Not Deducted from Employee Pay', [...employer, ['Total Employer Contributions', detail.employer]]],
    ...(taxOnly ? [['Tax Calculation Basis', [
      ['Regular Taxable Compensation', tax.regular], ['Supplementary Taxable Compensation', tax.supplementary],
      ['Non-Taxable Compensation', tax.exempt], ['Mandatory Employee Contributions', tax.mandatoryContributions],
      ['Taxable Compensation After Contributions', tax.taxable, tax.status], ['Fixed Tax at Bracket', tax.fixed, tax.status],
      ['Marginal Bracket Threshold', tax.threshold, tax.status],
    ]]] : [['Payroll Totals', [
      ['Gross Earnings', detail.gross], ['Employee Statutory Deductions', detail.statutory], ['Other Employee Deductions', detail.other],
      ['Total Deductions', detail.totalDeductions], ['Net Pay', detail.net], ['Employer Payroll Cost', detail.employerCost],
    ]]]),
  ]
  return <div className={print ? 'space-y-3' : 'grid items-start gap-3 lg:grid-cols-2'}>
    {sections.map(([title, rows]) => <BreakdownTable key={title} title={title} rows={rows} print={print} />)}
    {taxOnly && <div className="space-y-3 rounded-xl border border-slate-200 p-3 text-sm">
      <h3 className="font-bold">Contribution and Tax References</h3>
      <dl className="grid grid-cols-2 gap-2">
        <dt>Contribution Month</dt><dd>{detail.agency.sss.month}</dd>
        <dt>SSS Monthly Salary Credit</dt><dd>{centsMoney(detail.agency.sss.msc, detail.agency.sss.status)}</dd>
        <dt>PhilHealth Salary Basis</dt><dd>{centsMoney(detail.agency.philhealth.basis, detail.agency.philhealth.status)}</dd>
        <dt>Pag-IBIG Fund Salary</dt><dd>{centsMoney(detail.agency.pagibig.basis, detail.agency.pagibig.status)}</dd>
        <dt>BIR Pay Date</dt><dd>{tax.date}</dd><dt>Frequency</dt><dd>{tax.frequency?.replaceAll('_', ' ')}</dd>
        {tax.method && <><dt>Withholding Method</dt><dd>{tax.method.replaceAll('_', ' ')}</dd></>}
        {tax.minimumWage && <><dt>Minimum Wage Treatment</dt><dd>Approved for this payroll</dd></>}
        {tax.assessment && <><dt>Tax Assessment Reference</dt><dd>{tax.assessment.approvalReference}</dd></>}
        {tax.benefits && <><dt>Benefit Amount Exempt Under Annual Cap</dt><dd>{centsMoney(tax.benefits.benefitExempt)}</dd></>}
        <dt>Marginal Rate</dt><dd>{tax.marginal == null ? '—' : `${tax.marginal / 100}%`}</dd>
      </dl>
      <ul>{Object.entries(detail.ruleVersions).map(([type, version]) => version && <li key={type} className="mt-2 break-all">
        {type.toUpperCase()} · Effective {version.effective_from} · {version.official_reference}
      </li>)}</ul>
    </div>}
  </div>
}
