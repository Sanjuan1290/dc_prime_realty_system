import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'

const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const amount = value => money.format(Number(value))
const fields = [
  ['reference_number', 'Reference Number', 'text'], ['amount', 'Original Amount (PHP)', 'text'],
  ['deduction_per_payroll', 'Deduction per Payroll (PHP)', 'text'], ['start_deduction_date', 'Deduction Start Date', 'date'],
  ['authorization_reference', 'Employee Authorization Reference', 'text'],
]
const empty = { deduction_type: 'cash_advance', reference_number: '', amount: '', deduction_per_payroll: '', start_deduction_date: '', authorization_reference: '' }
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2'
const button = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 font-bold text-blue-700'

export default function EmployeeInstallmentPlans({ employeeId, canEdit }) {
  const path = `/employees/${employeeId}/installment-plans`
  const query = useQuery({ queryKey: ['employee-installment-plans', employeeId], queryFn: () => requestApi(path) })
  const [form, setForm] = useState(empty)
  const [plan, setPlan] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const set = (key, value) => setForm(current => ({ ...current, [key]: value }))
  const save = async event => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await requestApi(plan ? `${path}/${plan.id}/approve` : path, { method: 'POST', body: JSON.stringify(form) })
      setForm(empty)
      setPlan(null)
      await query.refetch()
    } catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }
  return <details className="rounded-xl border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer font-bold">Salary Loans &amp; Cash Advances</summary>
    {query.isFetching && <p className="mt-2 text-slate-600">Loading balances…</p>}
    {(error || query.isError) && <div className="mt-2"><StatusAlert type="error" message={error || query.error.message} /></div>}
    <div className="mt-3 overflow-x-auto">
      <table className="w-full min-w-[580px] text-left text-xs">
        <thead className="bg-slate-50"><tr>{['Reference', 'Original', 'Deducted', 'Balance', 'Per Payroll', 'Start', 'Status'].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {(query.data?.data || []).map(row => <tr key={row.id}>
            {[row.reference_number, amount(row.amount), amount(row.deducted_amount), amount(row.remaining_balance), amount(row.deduction_per_payroll), row.start_deduction_date].map((value, index) => <td key={index} className="p-2">{value}</td>)}
            <td className="p-2">{row.cash_advance_status}{row.deduction_type ? ` · ${row.deduction_type.replaceAll('_', ' ')}` : ''}
              {canEdit && !row.authorization_reference && ['approved', 'active'].includes(row.cash_advance_status) && <button type="button" onClick={() => { setPlan(row); setForm(empty) }} className="block font-semibold text-blue-800 underline">Record Authorization</button>}
            </td>
          </tr>)}
        </tbody>
      </table>
      {query.isSuccess && !query.data?.data?.length && <p className="mt-2 text-slate-600">No installments recorded.</p>}
    </div>
    {canEdit && <form onSubmit={save} className="mt-4">
      <fieldset disabled={saving} className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 font-bold">{plan ? `Authorize ${plan.reference_number}` : 'Add Authorized Installment'}</legend>
        <label>Deduction Type<select className={field} value={form.deduction_type} onChange={event => set('deduction_type', event.target.value)}>
          <option value="cash_advance">Cash Advance</option><option value="salary_loan">Salary Loan</option>
        </select></label>
        {fields.filter(([key]) => !plan || key === 'authorization_reference').map(([key, label, type]) => <label key={key}>{label}
          <input required className={field} type={type} value={form[key]} onChange={event => set(key, event.target.value)} />
        </label>)}
        <div className="col-span-full flex gap-2"><button type="submit" className={button}>Record Authorization</button>
          {plan && <button type="button" className={button} onClick={() => { setPlan(null); setForm(empty) }}>Cancel</button>}</div>
      </fieldset>
    </form>}
  </details>
}
