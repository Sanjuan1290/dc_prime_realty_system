import { useState } from 'react'
import StatusAlert from '../../../Shared/StatusAlert'

const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0))
const field = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm'
const primary = 'rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50'

export default function UnitCompanyProfitModal({ unit, accountId, records = [], onClose, onAction }) {
  const [profitId, setProfitId] = useState(String(records[0]?.id || ''))
  const [basis, setBasis] = useState('rate')
  const [value, setValue] = useState(String(records[0]?.companyProfitRate ?? ''))
  const [reason, setReason] = useState('')
  const [preview, setPreview] = useState(null)
  const [approval, setApproval] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event) => {
    event.preventDefault()
    const action = approval ? 'apply' : preview ? 'request' : 'preview'
    setBusy(true)
    setError('')
    try {
      const result = await onAction(action, {
        accountId, profitId: Number(profitId), basis, value, reason: reason.trim(),
        fingerprint: preview?.fingerprint, approvalRequestId: approval?.approvalRequestId,
      })
      if (action === 'preview') setPreview(result.data)
      if (action === 'request') setApproval(result.data)
      if (action === 'apply') onClose()
    } catch (exception) {
      setError(exception.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Adjust Unit Company Profit"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-4">
      <form onSubmit={submit} className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="border-b border-slate-200 p-5">
          <h2 className="text-lg font-black text-slate-950">Adjust Unit Company Profit</h2>
          <p className="text-sm text-slate-600">{unit}</p>
        </header>
        <div className="space-y-4 overflow-y-auto p-5">
          {error && <StatusAlert type="error" message={error} />}
          <p className="text-sm text-slate-700">Company Profit has its own payout record in Commissions. You can adjust this unit’s rate or amount here. Actual payouts are recorded separately through Commissions.</p>
          {records.length > 1 && <label className="block space-y-1 text-sm font-semibold">
            Network
            <select className={field} disabled={Boolean(preview) || busy} value={profitId} onChange={event => {
              const record = records.find(row => String(row.id) === event.target.value)
              setProfitId(event.target.value)
              setValue(String(basis === 'rate' ? record.companyProfitRate : record.totalProfit))
            }}>
              {records.map(row => <option key={row.id} value={row.id}>{row.network}</option>)}
            </select>
          </label>}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm font-semibold">Set Company Profit by
              <select className={field} value={basis} disabled={Boolean(preview) || busy} onChange={event => {
                const nextBasis = event.target.value
                const record = records.find(row => String(row.id) === profitId)
                setBasis(nextBasis)
                setValue(String((nextBasis === 'rate' ? record?.companyProfitRate : record?.totalProfit) ?? ''))
              }}>
                <option value="rate">Rate (%)</option>
                <option value="amount">Amount (₱)</option>
              </select>
            </label>
            <label className="space-y-1 text-sm font-semibold">{basis === 'rate' ? 'New Rate (%)' : 'New Amount (₱)'}
              <input className={field} type="number" min="0" step={basis === 'rate' ? '0.0001' : '0.01'}
                max={basis === 'rate' ? 100 : undefined} value={value} onChange={event => setValue(event.target.value)}
                disabled={Boolean(preview) || busy} required />
            </label>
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
        </div>
        <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold">Close</button>
          {preview && !approval && <button type="button" disabled={busy} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold"
            onClick={() => { setPreview(null); setError('') }}>Edit proposal</button>}
          <button type="submit" disabled={busy || (preview && reason.trim().length < 10)} className={primary}>
            {busy ? 'Working…' : approval ? 'Apply Approved Adjustment' : preview ? 'Request Accounting Head Approval' : 'Preview Adjustment'}
          </button>
        </footer>
      </form>
    </div>
  )
}
