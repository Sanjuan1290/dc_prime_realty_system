import { useState } from 'react'
import StatusAlert from '../../../Shared/StatusAlert'

const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0))
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm'
const primary = 'rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50'

export default function UnitCompanyProfitAdjustment({ accountId, records, onAction, autoFocus }) {
  const [selectedProfitId, setSelectedProfitId] = useState('')
  const [rate, setRate] = useState(null)
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState(null)
  const [approval, setApproval] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const savedRecords = records ?? []
  const record = savedRecords.find(row => String(row.id) === selectedProfitId) ?? savedRecords[0]
  const rateValue = rate ?? String(record?.companyProfitRate ?? '')

  const submit = async (event) => {
    event.preventDefault()
    const action = approval ? 'apply' : preview ? 'request' : 'preview'
    setBusy(true)
    setError('')
    setSuccess('')
    try {
      const result = await onAction(action, {
        accountId, profitId: Number(record?.id ?? 0), value: rateValue, reason: reason.trim(),
        fingerprint: preview?.fingerprint, approvalRequestId: approval?.approvalRequestId,
      })
      if (action === 'preview') setPreview(result.data)
      if (action === 'request') setApproval(result.data)
      if (action === 'apply') {
        setPreview(null)
        setApproval(null)
        setReason('')
        setSuccess(result.message || 'Company Profit rate updated.')
      }
    } catch (exception) {
      setError(exception.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Network Company Profit" className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
      <h3 className="text-sm font-black text-slate-950">Network Company Profit</h3>
      {Array.isArray(records) ? (
        savedRecords.length ? (
          <ul className="mt-2 divide-y divide-slate-200">
            {savedRecords.map(row => (
              <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2 text-sm">
                <span className="font-semibold text-slate-600">{row.network}</span>
                <span className="font-black tabular-nums text-slate-950">{row.companyProfitRate.toFixed(4)}%</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-1 text-sm text-slate-600">No Company Profit payout is recorded for this buyer account.</p>
      ) : <p className="mt-1 text-sm text-slate-600">Company Profit information is unavailable.</p>}
      {accountId && onAction && (
        <form onSubmit={submit} aria-label="Company Profit adjustment" className="mt-3 space-y-3">
          {error && <StatusAlert type="error" message={error} />}
          {success && <StatusAlert type="success" message={success} />}
          <p className="text-xs text-slate-600">Payouts are recorded in Commissions.</p>
          <div className="flex flex-wrap items-end gap-3">
            {savedRecords.length > 1 && <label className="w-full max-w-xs space-y-1 text-sm font-semibold">
              Network
              <select className={field} disabled={Boolean(preview) || busy} value={record?.id} onChange={event => {
                setSelectedProfitId(event.target.value)
                setRate(null)
                setSuccess('')
              }}>
                {savedRecords.map(row => <option key={row.id} value={row.id}>{row.network}</option>)}
              </select>
            </label>}
            <label className="w-48 space-y-1 text-sm font-semibold">Company Profit Rate (%)
              <input className={field} type="number" min="0" max="100" step="0.0001" value={rateValue}
                onChange={event => { setRate(event.target.value); setSuccess('') }}
                disabled={Boolean(preview) || busy} autoFocus={autoFocus} required />
            </label>
            {!preview && <button type="submit" disabled={busy || rateValue === ''} className={primary}>
              {busy ? 'Working…' : 'Preview Adjustment'}
            </button>}
          </div>
          {preview && <section className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="Company Profit preview">
            <h3 className="font-black">{preview.network}</h3>
            <p>{preview.oldRate.toFixed(4)}% ({money(preview.oldAmount)}) → {preview.rate.toFixed(4)}% ({money(preview.amount)})</p>
            <p className="text-slate-600">Effective on the day this approved change is applied.</p>
            <ul className="divide-y divide-slate-100">
              {preview.stages.map(stage => <li key={stage.stage} className="flex justify-between gap-2 py-1.5">
                <span>{stage.stage} · {stage.status}</span><strong>{money(stage.amount)}</strong>
              </li>)}
            </ul>
          </section>}
          {preview && <label className="block space-y-1 text-sm font-semibold">Adjustment Reason
            <textarea className={field} rows={3} value={reason} onChange={event => setReason(event.target.value)}
              disabled={Boolean(approval) || busy} minLength={10} maxLength={500} required />
          </label>}
          {approval && <StatusAlert type="info" message={`${approval.requestNumber} · ${approval.status}. The Accounting Head reviews this request in Review Center.`} />}
          {preview && <div className="flex flex-wrap justify-end gap-2">
            {!approval && <button type="button" disabled={busy} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold"
              onClick={() => { setPreview(null); setError('') }}>Edit proposal</button>}
            <button type="submit" disabled={busy || reason.trim().length < 10} className={primary}>
              {busy ? 'Working…' : approval ? 'Apply Approved Adjustment' : 'Request Accounting Head Approval'}
            </button>
          </div>}
        </form>
      )}
    </section>
  )
}
