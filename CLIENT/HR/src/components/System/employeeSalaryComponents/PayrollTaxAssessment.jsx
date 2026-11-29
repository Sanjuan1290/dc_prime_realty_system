import { useState } from 'react'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'

const amountFields = [
  ['current_employer_taxable', 'Earlier taxable compensation from D&C Prime Realty'],
  ['current_employer_withheld', 'Earlier withholding by D&C Prime Realty'],
  ['previous_employer_taxable', 'Previous employer taxable compensation'],
  ['previous_employer_withheld', 'Previous employer withholding'],
  ['prior_capped_benefits', 'Earlier qualifying benefits counted toward the annual cap'],
  ['de_minimis_eligible', 'Current de minimis benefits within the applicable limits'],
]
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2'
const asAmount = cents => cents == null ? '' : (cents / 100).toFixed(2)

export default function PayrollTaxAssessment({ payrollId, tax, periodEnd, scheduledPaymentDate, onChanged }) {
  const assessment = tax?.assessment
  const [form, setForm] = useState({
    method: assessment?.method || 'periodic', approval_reference: assessment?.approvalReference || '',
    planned_payment_date: assessment?.plannedPaymentDate || '',
    minimum_wage: Boolean(assessment?.minimumWage), payroll_periods: assessment?.payrollPeriods || '',
    current_employer_taxable: asAmount(assessment?.currentEmployerTaxable),
    current_employer_withheld: asAmount(assessment?.currentEmployerWithheld),
    previous_employer_taxable: asAmount(assessment?.previousEmployerTaxable),
    previous_employer_withheld: asAmount(assessment?.previousEmployerWithheld),
    prior_capped_benefits: asAmount(assessment?.priorCappedBenefits),
    de_minimis_eligible: asAmount(assessment?.deMinimisEligible),
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }))
  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      await requestApi(`/employee-payroll/drafts/${payrollId}/tax-assessments`, {
        method: 'POST',
        body: JSON.stringify({ ...form, tax_year: Number((form.planned_payment_date || scheduledPaymentDate || tax.date).slice(0, 4)), payroll_periods: Number(form.payroll_periods) }),
      })
      onChanged()
    } catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }
  return <details className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
    <summary className="cursor-pointer font-bold">Verified Tax Assessment</summary>
    <p className="mt-2 text-slate-600">Use approved payroll and previous-employer records. Enter 0.00 where the verified amount is zero. The earlier amounts exclude the current run.</p>
    {error && <div className="mt-3"><StatusAlert type="error" message={error} /></div>}
    <fieldset disabled={saving} className="mt-3 grid gap-3 sm:grid-cols-2">
      <label>Withholding Method<select className={field} value={form.method} onChange={event => set('method', event.target.value)}>
        <option value="periodic">Periodic</option><option value="cumulative_average">Cumulative Average</option><option value="annualized">Annualized</option>
      </select></label>
      <label>Accountant Approval or Supporting Record<input className={field} maxLength={200} value={form.approval_reference} onChange={event => set('approval_reference', event.target.value)} /></label>
      <label>Expected Payment Date<input className={field} type="date" min={periodEnd} value={form.planned_payment_date} onChange={event => set('planned_payment_date', event.target.value)} /></label>
      {form.method === 'cumulative_average' && <label>Payroll Periods Through This Run<input className={field} type="number" min="1" max="366" value={form.payroll_periods} onChange={event => set('payroll_periods', event.target.value)} /></label>}
      {amountFields.map(([key, label]) => <label key={key}>{label} (PHP)<input className={field} inputMode="decimal" value={form[key]} onChange={event => set(key, event.target.value)} /></label>)}
      <label className="col-span-full"><input type="checkbox" checked={form.minimum_wage} onChange={event => set('minimum_wage', event.target.checked)} /> Verified minimum wage earner for this period</label>
      <button type="button" onClick={save} disabled={!form.approval_reference || amountFields.some(([key]) => !form[key])}
        className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 font-bold text-blue-700 disabled:opacity-50">Approve Assessment &amp; Recalculate</button>
    </fieldset>
  </details>
}
