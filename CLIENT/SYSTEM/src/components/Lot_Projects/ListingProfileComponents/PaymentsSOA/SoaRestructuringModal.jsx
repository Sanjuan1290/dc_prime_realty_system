import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import StatusAlert from '../../../Shared/StatusAlert'
import SoaRestructuringComparison, {
  SoaRestructuringEvidence, SoaRestructuringSchedule,
} from '../../../Shared/SoaRestructuringComparison'
import { formatPhilippineDateTime } from '../../../../utils/formatDateTime'
import { getDoubleCheckNotice, useFetch as fetchData, useFetchPost as post } from '../../../../utils/useFetch'

const secondary = 'rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50'
const primary = 'rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50'
const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal'
const technical = { confirmationHandled: 'technical' }
const statusLabel = { pending: 'Awaiting Accounting Head', approved: 'Ready for email authorization', used: 'Applied',
  rejected: 'Rejected', returned: 'Returned', expired: 'Expired', cancelled: 'Cancelled' }

export default function SoaRestructuringModal({
  endpoint, accountId, listing, rows, canRequest, canAuthorize, canApply, canHistory, initialTab, onBack, onClose, onApplied,
}) {
  const [tab, setTab] = useState(initialTab)
  const [form, setForm] = useState({
    monthlyTotal: String(listing.soaMonthlyTerms ?? 36),
    requestedDownpaymentRemaining: String(rows.filter((row) => row.scheduleType === 'downpayment' &&
      row.remainingDue > 0 && row.status !== 'Cancelled').length),
    nextDueDate: '', reason: '', buyerConsent: '', overdueArrangement: '',
  })
  const [preview, setPreview] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const [verification, setVerification] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [alert, setAlert] = useState(null)
  const [historyCursor, setHistoryCursor] = useState([null])
  const [expandedVersion, setExpandedVersion] = useState(null)

  const requests = useQuery({
    queryKey: ['soa-restructuring-requests', endpoint], queryFn: () => fetchData(endpoint),
    enabled: canRequest && tab === 'requests',
  })
  const cursor = historyCursor.at(-1)
  const history = useQuery({
    queryKey: ['soa-restructuring-history', endpoint, accountId, cursor],
    queryFn: () => fetchData(`${endpoint}/history?${new URLSearchParams({
      ...(accountId ? { accountId } : {}), ...(cursor ? { beforeVersion: cursor } : {}),
    })}`),
    enabled: canHistory && tab === 'history',
  })
  const requestRows = requests.data?.data || []
  const selected = requestRows.find((item) => item.requestId === selectedId)
  const [currentQuery, currentTitle] = tab === 'history' ? [history, 'SOA Restructuring History'] : [requests, 'SOA Restructuring Requests']
  const change = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    setPreview(null)
    setAlert(null)
  }
  const openTab = (value) => {
    setTab(value)
    setAlert(null)
    setVerification(null)
    setCode('')
  }
  const run = async (operation) => {
    setBusy(true)
    setAlert(null)
    try { await operation() } catch (error) {
      setAlert(getDoubleCheckNotice(error, 'SOA Restructuring could not be completed.'))
      if (error.code === 'SOA_PREVIEW_STALE') {
        setPreview(null)
        setVerification(null)
        setCode('')
      }
    } finally { setBusy(false) }
  }
  const check = (data, title, confirmLabel) => ({
    doubleCheck: { type: 'soa-terms', title, confirmLabel,
      summary: `${data.review.account.reference} · ${data.review.account.unit}`, data: { restructuring: data } },
  })
  const previewSchedule = (event) => {
    event.preventDefault()
    void run(async () => setPreview((await post(`${endpoint}/preview`, form, technical)).data))
  }
  const submitRequest = () => run(async () => {
    const response = await post(endpoint, { proposal: preview.proposal, token: preview.token },
      check(preview, 'Review SOA Restructuring Request', 'Confirm & Submit Request'))
    openTab('requests')
    setSelectedId(response.data.requestId)
    setPreview(null)
    setAlert({ type: 'success', message: response.message })
    await requests.refetch()
  })
  const sendCode = () => run(async () => {
    const response = await post(`${endpoint}/code`, { requestId: selected.requestId }, technical)
    setVerification(response.data)
    setCode('')
  })
  const apply = () => run(async () => {
    const response = await post(`${endpoint}/apply`, {
      requestId: selected.requestId, verificationId: verification.verificationId, code,
    }, check(selected.approvedPreview, 'Review Approved SOA Restructuring', 'Confirm & Apply Restructuring'))
    await onApplied(response)
  })

  return <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-3 sm:p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="soa-restructuring-title" className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border bg-white shadow-2xl">
      <header className="flex items-start justify-between gap-3 border-b px-5 py-4">
        <div>
          <h2 id="soa-restructuring-title" className="text-lg font-black">{tab === 'new' ? 'Request SOA Restructuring' : currentTitle}</h2>
          <p className="text-sm text-slate-600">{listing.accountReference || listing.unitCode}</p>
        </div>
        <div className="flex gap-2">{onBack && <button type="button" className={secondary} disabled={busy} onClick={onBack}>Edit Terms</button>}
          <button type="button" className={secondary} disabled={busy} onClick={onClose}>Close</button></div>
      </header>
      <nav aria-label="SOA Restructuring" className="flex flex-wrap gap-2 border-b px-5 py-3">
        {[
          ['new', 'New Request', canRequest], ['requests', 'Requests', canRequest], ['history', 'History', canHistory],
        ].filter(([, , visible]) => visible).map(([key, label]) => <button key={key} type="button" aria-pressed={tab === key}
          className={tab === key ? primary : secondary} disabled={busy} onClick={() => openTab(key)}>{label}</button>)}
      </nav>
      <div className="min-h-0 space-y-4 overflow-y-auto p-5">
        {alert && <StatusAlert type={alert.type} message={alert.message} onClose={() => setAlert(null)} />}
        {tab === 'new' && canRequest && <>
          <form className="space-y-4" onSubmit={previewSchedule}>
            <p className="text-sm text-slate-600">Accounting staff and Heads need an independent Accounting Head APR. An administrator must verify by email before applying the revised terms.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                ['Total monthly terms', 'monthlyTotal', 'number'],
                ['Remaining downpayment terms', 'requestedDownpaymentRemaining', 'number'],
                ['First revised due date', 'nextDueDate', 'date'],
              ].map(([label, key, type]) => <label key={key} className="grid gap-1 text-sm font-semibold">
                {label}<input className={input} type={type} {...(type === 'number' ? { min: 0, max: 600 } : {})}
                  value={form[key]} onChange={(event) => change(key, event.target.value)} required disabled={busy} />
              </label>)}
            </div>
            {[
              ['Reason for restructuring', 'reason', true], ['Signed buyer consent reference or document location', 'buyerConsent', true],
              ['Separate arrangement for overdue installments, if applicable', 'overdueArrangement', false],
            ].map(([label, key, required]) => <label key={key} className="grid gap-1 text-sm font-semibold">
              {label}<textarea className={input} rows={2} minLength={required ? 5 : undefined} maxLength={1000}
                value={form[key]} onChange={(event) => change(key, event.target.value)} required={required} disabled={busy} />
            </label>)}
            <button type="submit" className={secondary} disabled={busy}>Preview Revised Schedule</button>
          </form>
          {preview && <>
            <SoaRestructuringComparison before={preview.review.before} after={preview.review.after} />
            <SoaRestructuringSchedule review={preview.review} />
            <p className="text-sm font-semibold text-slate-700">{preview.requiresHead ? 'Requires Accounting Head APR and administrator email verification.' : 'Requires administrator email verification.'}</p>
            <button type="button" className={primary} disabled={busy} onClick={submitRequest}>Review & Submit Request</button>
          </>}
        </>}
        {tab !== 'new' && currentQuery.isLoading && <StatusAlert type="loading" message="Loading SOA records…" />}
        {tab !== 'new' && currentQuery.isError && <StatusAlert type="error" message={currentQuery.error.message} />}
        {tab === 'requests' && <>
          {!currentQuery.isPending && !currentQuery.isError && !requestRows.length && <p className="text-sm text-slate-600">No restructuring requests for this account.</p>}
          <ul className="space-y-2">{requestRows.map((item) => <li key={item.requestId}>
            <button type="button" aria-pressed={selectedId === item.requestId} className="flex w-full justify-between gap-3 rounded-xl border px-3 py-2 text-left text-sm aria-pressed:border-blue-700 aria-pressed:bg-blue-50"
              disabled={busy} onClick={() => { setSelectedId(item.requestId); setVerification(null); setCode(''); setAlert(null) }}>
              <span className="font-semibold">{item.requestNumber}</span><span>{statusLabel[item.status] || item.status}</span>
            </button>
          </li>)}</ul>
          {selected && <>
            {selected.headNote && <p className="text-sm text-slate-700">{selected.headNote}</p>}
            {selected.expiresAt && ['pending', 'approved'].includes(selected.status) && <p className="text-sm text-slate-600">Expires {formatPhilippineDateTime(selected.expiresAt)}</p>}
            <SoaRestructuringComparison before={selected.approvedPreview.review.before} after={selected.approvedPreview.review.after} />
            <SoaRestructuringEvidence proposal={selected.approvedPreview.proposal} />
            <SoaRestructuringSchedule review={selected.approvedPreview.review} />
            {selected.status === 'approved' && canAuthorize && <button type="button" className={secondary} disabled={busy} onClick={sendCode}>
              {verification ? 'Send New Verification Code' : 'Send Administrator Verification Code'}
            </button>}
            {verification && canApply && <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1 text-sm font-semibold">
                Code sent to {verification.maskedEmail}. Expires in {verification.expiresInMinutes} minutes.
                <input className={input} aria-label="Administrator verification code" inputMode="numeric" autoComplete="one-time-code"
                  value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} disabled={busy} />
              </label>
              <button type="button" className={primary} disabled={busy || code.length !== 6} onClick={apply}>Review & Apply</button>
            </div>}
          </>}
        </>}
        {tab === 'history' && <>
          {!history.isPending && !history.isError && !history.data?.data.length && <p className="text-sm text-slate-600">No SOA revisions on this page.</p>}
          {history.data?.data.map((item) => <section key={item.version} className="space-y-3 rounded-xl border p-3">
            <button type="button" aria-expanded={expandedVersion === item.version} onClick={() => setExpandedVersion(expandedVersion === item.version ? null : item.version)}
              className="flex w-full flex-wrap justify-between gap-2 text-left text-sm">
              <span className="font-semibold">Version {item.version} · {item.requestNumber}</span>
              <span>{formatPhilippineDateTime(item.appliedAt)}</span>
            </button>
            {expandedVersion === item.version && <>
              <SoaRestructuringComparison before={item.before} after={item.summary} />
              <SoaRestructuringEvidence proposal={item.proposal} />
              <SoaRestructuringSchedule review={item} />
            </>}
          </section>)}
          <div className="flex gap-2">
            {cursor && <button type="button" className={secondary} onClick={() => setHistoryCursor(historyCursor.slice(0, -1))}>Newer</button>}
            {history.data?.data.length === 20 && <button type="button" className={secondary}
              onClick={() => setHistoryCursor([...historyCursor, history.data.data.at(-1).version])}>Older</button>}
          </div>
        </>}
      </div>
    </section>
  </div>
}
