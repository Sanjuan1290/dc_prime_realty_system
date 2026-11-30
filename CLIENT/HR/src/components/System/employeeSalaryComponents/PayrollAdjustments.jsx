import { useState } from 'react'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'
import { centsMoney } from './StatutoryBreakdown'

const categories = {
  commission: 'Commission', performance_bonus: 'Performance Bonus', other_incentive: 'Other Incentive',
  other_allowance: 'Other Allowance', manual_earning: 'Manual Earning',
  thirteenth_month: '13th Month Pay', other_benefit: 'Other Qualifying Benefit', de_minimis_benefit: 'De Minimis Benefit',
  authorized_deduction: 'Authorized Deduction', manual_deduction: 'Manual Deduction',
}
const empty = { category: 'commission', amount: '', description: '', reference_number: '', reason: '', authorization_reference: '' }
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2'
const button = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 font-bold text-blue-700 disabled:opacity-50'
const amountInput = /^\d{0,12}(?:\.\d{0,2})?$/
const isAmountValid = amount => /^\d{1,12}(?:\.\d{1,2})?$/.test(amount) && Number(amount) > 0

export default function PayrollAdjustments({ payrollId, detail, onChanged }) {
  const [form, setForm] = useState(empty)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const adjustments = [...detail.earnings, ...detail.deductions].filter(line => line.id && Object.hasOwn(categories, line.category))
  const path = `/employee-payroll/drafts/${payrollId}/adjustments`
  const submit = async (id, reason) => {
    if (!id && !isAmountValid(form.amount)) return
    setSaving(true)
    setError('')
    try {
      if (id) await requestApi(`${path}/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) })
      else {
        await requestApi(path, { method: 'POST', body: JSON.stringify(form) })
        setForm(empty)
      }
      onChanged()
    } catch (error) { setError(error.message) }
    finally { setSaving(false) }
  }
  return <details className="rounded-xl border border-slate-200 p-4 text-sm">
    <summary className="cursor-pointer font-bold text-slate-900">Payroll Adjustments</summary>
    {error && <div className="mt-3"><StatusAlert type="error" message={error} /></div>}
    {!!adjustments.length && <ul className="mt-3 divide-y divide-slate-200">
      {adjustments.map(line => <li key={line.id} className="flex items-center justify-between gap-3 py-2">
        <span>{line.description} · {centsMoney(line.amount)} · {line.reference_number}</span>
        <button type="button" className={button} disabled={saving} onClick={() => {
          const reason = window.prompt('Enter the reason for voiding this adjustment.')?.trim()
          if (reason) submit(line.id, reason)
        }}>Void</button>
      </li>)}
    </ul>}
    <fieldset disabled={saving} className="mt-3 grid gap-3 sm:grid-cols-2">
      <label>Category<select value={form.category} onChange={event => setForm({ ...form, category: event.target.value })} className={field}>
        {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Amount (PHP)<input className={field} inputMode="decimal" maxLength={15} value={form.amount} onChange={event => {
        const amount = event.target.value
        if (amountInput.test(amount)) setForm(current => ({ ...current, amount }))
      }} /></label>
      {[
        ['description', 'Description', 200],
        ['reference_number', 'Reference Number', 100], ['authorization_reference', 'Authorization or Supporting Record', 200],
        ['reason', 'Reason', 1000],
      ].map(([key, label, max]) => <label key={key}>{label}<input className={field} maxLength={max} value={form[key]} onChange={event => setForm({ ...form, [key]: event.target.value })} /></label>)}
      <button type="button" className={button} disabled={!isAmountValid(form.amount) || Object.values(form).some(value => !value.trim())} onClick={() => submit()}>Save Adjustment &amp; Recalculate</button>
    </fieldset>
  </details>
}
