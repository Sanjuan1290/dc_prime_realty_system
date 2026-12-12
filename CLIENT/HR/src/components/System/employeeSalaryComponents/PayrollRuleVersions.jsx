import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'
import { formatPayrollPercentage, hourlyRateFactor, hourlyRatePercent } from './payrollFormatters'
import PayrollRuleActions, { PayrollRuleReference } from './PayrollRuleActions'
import { hasPermission, PERMISSIONS } from '../../../config/permissions'
import { HR_FEATURE_FLAGS } from '../../../config/featureFlags'

const agencies = { company: 'Salary & Earnings Policy', sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG', bir: 'BIR Withholding' }
const referenceSources = {
  sss: 'https://www.sss.gov.ph/sss-circulars/',
  philhealth: 'https://www.philhealth.gov.ph/uhc/',
  pagibig: 'https://www.pagibigfund.gov.ph/about_publication_circulars_memberservices.html',
  bir: 'https://bir-cdn.bir.gov.ph/local/pdf/Annex%20E%20RR%2011-2018.pdf',
}
const earnings = ['basic_pay', 'overtime_pay', 'rest_day_pay', 'regular_holiday_pay', 'special_holiday_pay',
  'night_differential', 'rice_allowance', 'transportation_allowance', 'attendance_bonus', 'commission',
  'performance_bonus', 'other_incentive', 'other_allowance', 'manual_earning', 'thirteenth_month', 'other_benefit', 'de_minimis_benefit']
const benefits = ['thirteenth_month', 'other_benefit', 'de_minimis_benefit']
const frequencies = { daily: 'Daily', weekly: 'Weekly', semi_monthly: 'Semi-monthly', monthly: 'Monthly', annual: 'Annual' }
const labelClass = 'grid gap-1 text-xs font-bold text-slate-700'
const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal'
const button = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-800 disabled:opacity-50'
const path = '/employee-payroll/rule-versions'
const percentToBasisPoints = (value) => {
  const percentage = String(value ?? '').trim()
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(percentage) || Number(percentage) > 100) {
    throw new Error('Enter a percentage from 0 to 100 with up to two decimal places.')
  }
  return Math.round(Number(percentage) * 100)
}
const rows = (value, rateColumns = []) => String(value || '').trim().split(/\r?\n/).map(line =>
  line.split(',').map((cell, index) => rateColumns.includes(index) ? percentToBasisPoints(cell) : cell.trim()))

const restDayRateKeys = ['regular', 'regular_overtime', 'special', 'special_overtime']
const extraPayFactor = value => {
  const rate = String(value ?? '').trim()
  if (!rate) return null
  if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(rate) || Number(rate) <= 0 || Number(rate) > 1000) {
    throw new Error('Enter an approved rest-day rate greater than 0% and up to 1,000%, with up to two decimal places.')
  }
  return hourlyRateFactor(rate)
}
const displayCompanyRules = ({ restDayOvertimeRate, restDayHolidayRates, ...rules }) => ({
  ...rules,
  'Rest-Day Overtime Rate': formatPayrollPercentage(hourlyRatePercent(restDayOvertimeRate)),
  'Holiday Rates on a Rest Day': Object.fromEntries(restDayRateKeys.map(key =>
    [key, formatPayrollPercentage(hourlyRatePercent(restDayHolidayRates?.[key]))])),
})
const Example = ({ children }) => <span className="font-normal text-slate-600">Ex. {children}</span>

export default function PayrollRuleVersions({ initiallyOpen = false, user }) {
  const queryClient = useQueryClient()
  const query = useQuery({ queryKey: ['payroll-rule-versions'], queryFn: () => requestApi(path) })
  const [type, setType] = useState('company')
  const [from, setFrom] = useState('')
  const [until, setUntil] = useState('')
  const [reference, setReference] = useState('')
  const [values, setValues] = useState({})
  const [rules, setRules] = useState({})
  const [required, setRequired] = useState([])
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState(null)
  const canCreate = HR_FEATURE_FLAGS.writesEnabled && hasPermission(user, PERMISSIONS.PAYROLL_RULE_CREATE)
  const previousCompany = (query.data?.data || []).find(row => row.rule_type === 'company' && row.approved_by
    && row.effective_from <= from && (!row.effective_until || row.effective_until >= from))
  const change = (name, value) => setValues(previous => ({ ...previous, [name]: value }))
  const fieldInput = (name, label, example, inputMode = 'decimal') => <label className={labelClass}>{label}<input aria-label={label} inputMode={inputMode} className={field} value={values[name] || ''} onChange={event => change(name, event.target.value)} /><Example>{example}</Example></label>
  const brackets = (name, label, columns, example) => <label className={labelClass}>{label}<span className="font-normal text-slate-600">{columns}</span><textarea aria-label={label} rows={4} className={`${field} font-mono`} value={values[name] || ''} onChange={event => change(name, event.target.value)} /><Example>{example}</Example></label>
  const config = () => {
    if (type === 'company') return {
      annual_workdays: Number(values.annual_workdays), ordinary_minutes: Number(values.ordinary_minutes),
      contribution_collection: 'second_half_actual', tax_frequency: 'semi_monthly',
      separation_proration: values.separation_proration || 'requires_review',
      earnings: Object.fromEntries(earnings.map(key => [key, {
        tax: rules[key] ?? previousCompany?.rules.earnings?.[key]?.tax ?? (key === 'basic_pay' ? 'regular' : ''),
        sss: previousCompany?.rules.earnings?.[key]?.sss ?? key === 'basic_pay',
        pagibig: previousCompany?.rules.earnings?.[key]?.pagibig ?? key === 'basic_pay',
      }])),
      required_ids: required,
      rest_day_holiday_rates: Object.fromEntries(restDayRateKeys.map(key => [key, extraPayFactor(values[`rest_${key}`])])),
      rest_day_overtime_rate: extraPayFactor(values.rest_day_overtime_rate),
    }
    if (type === 'sss') return { brackets: rows(values.brackets) }
    if (type === 'pagibig') return { maximum: values.maximum, brackets: rows(values.brackets, [1, 2]) }
    if (type === 'philhealth') return {
      minimum: values.minimum, maximum: values.maximum,
      employee_rate_bps: percentToBasisPoints(values.employee), employer_rate_bps: percentToBasisPoints(values.employer),
    }
    return { ...Object.fromEntries(Object.keys(frequencies).map(key => [key, rows(values[key], [2])])), other_benefits_ceiling: values.benefits_ceiling }
  }
  const save = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const body = { type, effective_from: from, effective_until: until || null, official_reference: reference, rules: config() }
      await requestApi(path, { method: 'POST', body: JSON.stringify(body) })
      await queryClient.invalidateQueries({ queryKey: ['payroll-rule-versions'] })
      setNotice({ type: 'success', message: 'Rule saved for independent verification.' })
      setValues({}); setFrom(''); setUntil(''); setReference(''); setRules({})
    } catch (error) { setNotice({ type: 'error', message: error.message }) }
    finally { setSaving(false) }
  }

  return <details open={initiallyOpen || undefined} className="rounded-2xl border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer text-base font-bold text-slate-900">Effective-Dated Payroll, Contribution and Tax Rules</summary>
    <div className="mt-4 space-y-4">
      {notice && <StatusAlert type={notice.type} message={notice.message} />}
      {query.isError && <StatusAlert type="error" message={query.error.message} />}
      {query.isLoading && <StatusAlert type="loading" message="Loading payroll rule versions…" />}
      <p className="text-sm text-slate-700">Approve rules for the dates the draft uses. Salary policy must cover the full cutoff. Contribution rules use the cutoff end date, and BIR withholding uses the payroll pay date. Recalculate affected drafts after approval. The examples below show input formats.</p>
      {query.isSuccess && !query.data?.data?.length && <p className="text-sm font-semibold text-amber-800">No rule versions have been saved.</p>}
      <ul className="divide-y divide-slate-100">
        {(query.data?.data || []).map(row => <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs" key={row.id}>
          <div className="min-w-0"><p className="font-bold">{agencies[row.rule_type]} · Effective {row.effective_from}{row.effective_until ? ` to ${row.effective_until}` : ''}</p><p className="text-slate-600"><PayrollRuleReference value={row.official_reference} /></p>
            <details className="mt-1"><summary className="cursor-pointer text-blue-800">Review Saved Rules</summary>
              {row.rule_type !== 'company' && <p>Table amounts are stored in centavos. Percentage rates are in basis points.</p>}
              <pre className="mt-1 max-h-52 overflow-auto text-xs">{JSON.stringify(row.rule_type === 'company' && row.rules ? displayCompanyRules(row.rules) : row.rules, null, 2)}</pre>
            </details>
          </div>
          <PayrollRuleActions row={row} user={user} endpoint={path} queryKey={['payroll-rule-versions']} />
        </li>)}
      </ul>
      {canCreate && <fieldset disabled={saving} className="space-y-3 border-t border-slate-200 pt-3">
        <legend className="text-sm font-bold text-slate-900">Add Rule Version</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={labelClass}>Rule Category<select className={field} value={type} onChange={event => { setType(event.target.value); setReference(''); setValues({}) }}>
            {Object.entries(agencies).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select><Example>SSS for monthly contribution brackets</Example></label>
          <label className={labelClass}>Effective From<input className={field} type="date" value={from} onChange={event => setFrom(event.target.value)} /><Example>January 1, 2026</Example></label>
          <label className={labelClass}>Effective Until<input className={field} type="date" value={until} min={from} onChange={event => setUntil(event.target.value)} /><Example>December 31, 2026. Leave blank for an ongoing rule.</Example></label>
        </div>
        <label className={labelClass}>Official Reference or Company Approval Record<input className={field} maxLength={500} value={reference} onChange={event => setReference(event.target.value)} /><Example>Issuance number and title, or company approval reference</Example></label>
        {referenceSources[type] && <p className="text-xs text-slate-600">Enter the precise applicable issuance. <a className="font-bold text-blue-700 underline" href={referenceSources[type]} target="_blank" rel="noreferrer">Open official reference</a></p>}
        {type === 'company' && <>
          <div className="grid gap-3 sm:grid-cols-2">
            {fieldInput('annual_workdays', 'Annual Workday Divisor', '260 workdays', 'numeric')}
            {fieldInput('ordinary_minutes', 'Ordinary Working Minutes per Day', '480 minutes for 8 hours', 'numeric')}
          </div>
          <p className="text-xs text-slate-600">Semi-monthly payroll collects monthly contributions on actual earnings in the second cutoff. Confirm this policy and the work schedule with the accountant or DOLE before approval.</p>
          <label className={labelClass}>Mid-Cutoff Separation<select className={field} value={values.separation_proration || 'requires_review'} onChange={event => change('separation_proration', event.target.value)}>
            <option value="requires_review">Requires Review</option><option value="scheduled_workdays">Prorate by Scheduled Workdays</option>
          </select><Example>Prorate by scheduled workdays through the last day of employment</Example></label>
          {fieldInput('rest_day_overtime_rate', 'Rest-Day Overtime Beyond Ordinary Hours (%)', '120% of hourly basic pay')}
          <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-xs font-bold text-slate-700">Holiday Work on an Assigned Rest Day (% of hourly basic pay)</legend>
            {fieldInput('rest_regular', 'Regular Holiday (%)', '200%')}
            {fieldInput('rest_regular_overtime', 'Regular Holiday Overtime (%)', '200%')}
            {fieldInput('rest_special', 'Special Non-Working Holiday (%)', '120%')}
            {fieldInput('rest_special_overtime', 'Special Non-Working Holiday Overtime (%)', '120%')}
          </fieldset>
          <p className="text-xs text-slate-600">{previousCompany
            ? `This version carries forward the contribution classifications from current rule #${previousCompany.id}.`
            : 'The first current-engine rule uses the existing basic-pay-only contribution defaults. Confirm that basis before approving it. The new agency rule editor is in Policy Settings.'}</p>
          <div className="overflow-auto"><table className="w-full min-w-[400px] text-left text-xs">
            <thead><tr>{['Earning', 'BIR Compensation Category'].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {earnings.map(key => {
                const tax = rules[key] ?? previousCompany?.rules.earnings?.[key]?.tax ?? (key === 'basic_pay' ? 'regular' : '')
                return <tr key={key}>
                  <td className="p-2 capitalize">{key.replaceAll('_', ' ')}</td>
                  <td className="p-2"><select className={field} aria-label={`BIR compensation category for ${key.replaceAll('_', ' ')}`} value={tax} onChange={event => setRules(previous => ({ ...previous, [key]: event.target.value }))}>
                    <option value="">Select treatment</option>{benefits.includes(key)
                      ? <option value="benefit_review">Requires Benefit Assessment</option>
                      : <><option value="regular">Regular</option><option value="supplementary">Supplementary</option><option value="exempt">Verified Exempt</option></>}
                  </select></td>
                </tr>
              })}
            </tbody>
          </table></div>
          <fieldset className="flex flex-wrap gap-3 text-xs"><legend className="mb-1 font-bold">Required Government ID Numbers</legend>
            {['sss', 'philhealth', 'pagibig', 'tin'].map(key => <label key={key}><input type="checkbox" checked={required.includes(key)} onChange={event =>
              setRequired(event.target.checked ? [...required, key] : required.filter(value => value !== key))} /> {key.toUpperCase()}</label>)}
          </fieldset>
        </>}
        {type === 'sss' && brackets('brackets', 'Monthly Compensation Brackets', 'One row per bracket. Enter lower bound, salary credit, employee total, employer total excluding EC, EC. Start the first row at 0.', '0, 1000, 50, 100, 10 (format only)')}
        {type === 'philhealth' && <div className="grid gap-3 sm:grid-cols-2">
          {fieldInput('minimum', 'Monthly Basic Salary Floor (PHP)', '10000.00')}
          {fieldInput('maximum', 'Monthly Basic Salary Ceiling (PHP)', '100000.00')}
          {fieldInput('employee', 'Employee Rate (%)', '2.50 means 2.50%')}
          {fieldInput('employer', 'Employer Rate (%)', '2.50 means 2.50%')}
        </div>}
        {type === 'pagibig' && <>
          {fieldInput('maximum', 'Maximum Fund Salary (PHP)', '10000.00')}
          {brackets('brackets', 'Fund Salary Brackets', 'One row per bracket. Enter lower bound (PHP), employee rate (%), employer rate (%). Start the first row at 0.', '0, 1.00, 2.00 (format only)')}
        </>}
        {type === 'bir' && Object.entries(frequencies).map(([key, label]) => <div key={key}>
          {brackets(key, `${label} Tax Table`, 'One row per bracket. Enter lower bound (PHP), fixed tax (PHP), marginal rate (%). Start the first row at 0.', '0, 0.00, 0.00 (format only)')}
        </div>)}
        {type === 'bir' && fieldInput('benefits_ceiling', 'Annual 13th Month and Other Benefits Ceiling (PHP)', '10000.00 (format only)')}
        <button type="button" className={button} disabled={!from || !reference.trim()} onClick={save}>Save for Verification</button>
      </fieldset>}
    </div>
  </details>
}
