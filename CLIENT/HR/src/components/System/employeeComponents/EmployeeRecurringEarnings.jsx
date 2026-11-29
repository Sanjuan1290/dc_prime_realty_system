import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { requestApi } from '../../../utils/apiClient'
import StatusAlert from '../../Shared/StatusAlert'

const categories = { other_allowance: 'Other Allowance', manual_earning: 'Other Fixed Earning', commission: 'Commission', performance_bonus: 'Performance Bonus', other_incentive: 'Other Incentive' }
const cutoffs = { every_cutoff: 'Every Cutoff', first_half: 'First Cutoff', second_half: 'Second Cutoff' }
const empty = { category: 'other_allowance', cutoff: 'every_cutoff', description: '', amount: '', reference_number: '', authorization_reference: '', effective_from: '', effective_until: '' }
const fields = [
  ['description', 'Description', 'text', 200], ['amount', 'Amount (PHP)', 'text', 15], ['reference_number', 'Reference Number', 'text', 100],
  ['authorization_reference', 'Supporting Approval Reference', 'text', 200], ['effective_from', 'Effective From', 'date'], ['effective_until', 'Effective Until', 'date'],
]
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2'
const button = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 font-bold text-blue-700 disabled:opacity-50'
const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })

export default function EmployeeRecurringEarnings({ employeeId, canEdit }) {
  const path = `/employees/${employeeId}/recurring-earnings`
  const query = useQuery({ queryKey: ['employee-recurring-earnings', employeeId], queryFn: () => requestApi(path) })
  const [form, setForm] = useState(empty)
  const [ending, setEnding] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async event => {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      if (ending) await requestApi(`${path}/${ending.id}`, { method: 'PATCH', body: JSON.stringify(ending) })
      else await requestApi(path, { method: 'POST', body: JSON.stringify(form) })
      setForm(empty)
      setEnding(null)
      await query.refetch()
    } catch (failure) { setError(failure.message) }
    finally { setSaving(false) }
  }
  return <details className="rounded-xl border border-slate-200 bg-white p-4">
    <summary className="cursor-pointer font-bold">Recurring Earnings &amp; Fixed Allowances</summary>
    {(error || query.isError) && <div className="mt-2"><StatusAlert type="error" message={error || query.error.message} /></div>}
    {query.isFetching && <p className="mt-2 text-slate-500">Loading recurring earnings…</p>}
    <ul className="mt-2 divide-y divide-slate-100">
      {(query.data?.data || []).map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
        <div><p className="font-semibold">{row.description} · {peso.format(Number(row.amount))}</p>
          <p className="text-xs text-slate-600">{categories[row.category]} · {cutoffs[row.cutoff]} · {row.effective_from} to {row.effective_until || 'Open'}</p></div>
        {canEdit && <button className={button} type="button" onClick={() => setEnding({ id: row.id, description: row.description, effective_until: '', reason: '' })}>End Earning</button>}
      </li>)}
    </ul>
    {query.isSuccess && !query.data?.data?.length && <p className="text-slate-600">No recurring earnings recorded.</p>}
    {canEdit && <form onSubmit={save} className="mt-4">
      <fieldset disabled={saving} className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-2 font-bold">{ending ? `End ${ending.description}` : 'Add Recurring Earning'}</legend>
        {ending ? <>
          <label>Effective Until<input required type="date" className={field} value={ending.effective_until} onChange={event => setEnding({ ...ending, effective_until: event.target.value })} /></label>
          <label>Reason<input required maxLength={500} className={field} value={ending.reason} onChange={event => setEnding({ ...ending, reason: event.target.value })} /></label>
        </> : <>
          <label>Earning Category<select className={field} value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>
            {Object.entries(categories).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <label>Pay Cutoff<select className={field} value={form.cutoff} onChange={event => setForm({ ...form, cutoff: event.target.value })}>
            {Object.entries(cutoffs).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          {fields.map(([key, label, kind, max]) => <label key={key}>{label}<input className={field} type={kind} maxLength={max}
            required={key !== 'effective_until'} inputMode={key === 'amount' ? 'decimal' : undefined} value={form[key]}
            onChange={event => setForm({ ...form, [key]: event.target.value })} /></label>)}
        </>}
        <div className="col-span-full flex gap-2">
          <button className={button} type="submit">{ending ? 'Record End Date' : 'Save Recurring Earning'}</button>
          {ending && <button className={button} type="button" onClick={() => setEnding(null)}>Cancel</button>}
        </div>
      </fieldset>
    </form>}
  </details>
}
