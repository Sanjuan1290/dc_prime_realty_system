import { copySharedReceiptDetails } from './receiptCopyFeedback'
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useFetch, useFetchPost } from '../../../utils/useFetch'
import ReleaseReceiptFields, { emptyReleaseReceipt, todayInManila, validateReleaseReceipt } from './ReleaseReceiptFields'

const money = (value) => new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'}).format(Number(value||0))
const METHODS = [ ['bank_transfer','Bank Transfer'],['cash','Cash'],['check','Check'],['other','Other'] ]

export const getReleaseAllRecipients = (profit, sellers, stageName) => [
  ...(profit ? [{ key:'company', type:'company', name:profit.payee, role:'Company Profit',
    stage:(profit.stages||[]).find(s=>s.stage===stageName), profitId:profit.id }] : []),
  ...sellers.map(s=>({key:`seller:${s.commissionId||s.id}`,type:'seller',name:s.seller,
    role:s.role, commissionId:s.commissionId||s.id,
    stage:(s.releaseMilestones||[]).find(m=>m.stage===stageName)})),
]
export const getBatchReleaseRecipients = (profit, sellers, stageName) =>
  getReleaseAllRecipients(profit, sellers, stageName).filter(row =>
    row.type !== 'company' || !row.stage || row.stage.status === 'Released' || Number(row.stage.amount) > 0)

export const isForfeitedMilestone = (row) => ['Forfeited on Cancellation', 'Cancelled'].includes(row.stage?.status)

export const releaseAllBlockedReason = (rows, releaseDay) => {
  if (!releaseDay) return 'Wait until the next scheduled commission release date.'
  if (rows.some(r=>!r.stage)) return 'At least one recipient has no matching milestone.'
  const bad=rows.find(r=>r.stage?.status !== 'Released' && !isForfeitedMilestone(r) &&
    !(r.type==='company' ? r.stage?.canRelease : ['Eligible', 'Earned on Cancellation'].includes(r.stage?.status)))
  if (bad) return `${bad.name}: milestone is not eligible or is on hold.`
  return ''
}
const inputClass = 'mt-1 block w-full rounded-lg border border-slate-300 p-2 text-sm'

export default function ReleaseAllCommissionsModal({
  profit, sellers, stageName, projectSlug, accountId, networkId, network, unit, releaseDay,
  historical, onClose, onSuccess,
}) {
  const queryClient = useQueryClient()
  const recipients = useMemo(() => getBatchReleaseRecipients(profit, sellers, stageName), [profit, sellers, stageName])
  const [forms, setForms] = useState(() => Object.fromEntries(recipients
    .filter(row => row.stage?.status !== 'Released' && !isForfeitedMilestone(row))
    .map(row => [row.key, {
      paymentMethod: 'bank_transfer',
      receiptDetails: historical ? { ...emptyReleaseReceipt(), receiptDate: '' } : emptyReleaseReceipt(),
    }])))
  const [selected, setSelected] = useState('')
  const [actualDate, setActualDate] = useState('')
  const [historicalNote, setHistoricalNote] = useState('')
  const [checkedDate, setCheckedDate] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [copyFeedback, setCopyFeedback] = useState(null)

  const today = todayInManila()
  const releaseDate = historical ? actualDate : today
  const dateIsValid = /^\d{4}-\d{2}-\d{2}$/.test(actualDate) && actualDate <= today
  const endpoint = profit ? `network-company-profit/${profit.id}` : `commission-accounts/${accountId}/networks/${networkId}`
  const url = `/projects/lot-projects/${projectSlug}/${endpoint}/release-all`
  const preview = useQuery({
    queryKey: ['historical-commission-batch', url, stageName, checkedDate],
    queryFn: () => useFetch(`${url}?${new URLSearchParams({ stage: stageName, actualReleaseDate: checkedDate })}`, { cache: 'no-store' }),
    enabled: Boolean(historical && dateIsValid && checkedDate === actualDate),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const checked = historical && checkedDate === actualDate && !preview.isFetching && !preview.isError
    && preview.data?.data?.actualDate === actualDate ? preview.data.data : null
  const alreadyReleased = row => row.stage?.status === 'Released' || checked?.releasedKeys.includes(row.key)
  const pending = recipients.filter(row => !alreadyReleased(row) && !isForfeitedMilestone(row))
  const chosen = pending.find(row => row.key === selected) || pending[0]
  const currentForm = chosen && forms[chosen.key]
  const blocked = historical
    ? checked && Object.keys(checked.blockers).length > 0
    : Boolean(releaseAllBlockedReason(recipients, releaseDay))

  const receiptProblem = key => validateReleaseReceipt(forms[key]?.receiptDetails, releaseDate, forms[key]?.paymentMethod)
  const readyCount = pending.filter(row => !receiptProblem(row.key)).length

  const update = (key, change) => {
    setForms(current => ({ ...current, [key]: { ...current[key], ...change } }))
    setCopyFeedback(null)
    setConfirmed(false)
  }
  const changeDate = nextDate => {
    setForms(current => Object.fromEntries(Object.entries(current).map(([key, form]) => {
      const receiptDate = form.receiptDetails.receiptDate
      return [key, !receiptDate || receiptDate === actualDate
        ? { ...form, receiptDetails: { ...form.receiptDetails, receiptDate: nextDate } }
        : form]
    })))
    setActualDate(nextDate)
    setCheckedDate('')
    setCopyFeedback(null)
    setConfirmed(false)
    setError('')
  }
  const copyToPending = () => {
    const result = copySharedReceiptDetails(forms, chosen?.key, pending.map(recipient => recipient.key))
    if (result.reason === 'missing_source') {
      setCopyFeedback({ type: 'warning', message: 'Enter a receipt date and witness name for this recipient before copying.' })
      return
    }
    if (result.copied) {
      setForms(result.forms)
      setConfirmed(false)
    }
    setCopyFeedback({
      type: 'success',
      message: result.copied
        ? `Copied the payment method and receipt details to ${result.copied} other pending recipient${result.copied === 1 ? '' : 's'}.`
        : 'All pending recipients already have the shared payment and receipt details.',
    })
  }

  const mutation = useMutation({
    mutationFn: () => useFetchPost(url, {
      stage: stageName, confirmReleaseAll: true,
      ...(historical ? { releaseMode: 'historical', actualReleaseDate: actualDate, historicalNote } : {}),
      recipients: recipients.map(row => ({
        type: row.type, commissionId: row.commissionId,
        paymentMethod: forms[row.key]?.paymentMethod,
        paymentReference: forms[row.key]?.receiptDetails?.referenceNumber?.trim(),
        receiptDetails: forms[row.key]?.receiptDetails,
      })),
    }, {confirmationHandled:'compact'}),
    onSuccess: async result => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['network-company-profit', projectSlug] }),
        queryClient.invalidateQueries({ queryKey: ['lot-commissions', projectSlug] }),
        queryClient.invalidateQueries({ queryKey: ['lot-payment-logs', projectSlug] }),
      ])
      onSuccess?.(result)
      onClose()
    },
    onError: err => {
      setError(err?.message || 'No commissions were released.')
      setConfirmed(false)
    },
  })

  const submit = event => {
    event.preventDefault()
    setError('')
    if (blocked || (historical && !checked) || !pending.length) return
    if (!confirmed) return setError('Confirm that all payout details were reviewed.')
    for (const row of pending) {
      const problem = receiptProblem(row.key)
      if (problem) {
        setSelected(row.key)
        return setError(`${row.name}: ${problem}`)
      }
    }
    mutation.mutate()
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="batch-release-title"
      className="fixed inset-0 z-[96] flex items-center justify-center bg-slate-950/65 p-3 sm:p-6">
      <form onSubmit={submit} noValidate className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        <header className="shrink-0 border-b px-5 py-3">
          <h3 id="batch-release-title" className="text-lg font-black">{historical ? 'Record Historical Release All' : 'Release All'} &mdash; {stageName}</h3>
          <p className="text-xs text-slate-500">{unit} &middot; {network} &middot; {recipients.length} recipients</p>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          {!historical && blocked && <p role="alert" className="rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-900">{releaseAllBlockedReason(recipients, releaseDay)}</p>}
          {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm font-bold text-red-800">{error}</p>}
          {historical && (
            <section className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs font-bold">Actual Release Date
                  <input className={inputClass} type="date" max={today} value={actualDate}
                    disabled={mutation.isPending} onChange={event => changeDate(event.target.value)} />
                </label>
                <button type="button" disabled={!dateIsValid || preview.isFetching || mutation.isPending}
                  onClick={() => {
                    setConfirmed(false)
                    setError('')
                    if (checkedDate === actualDate) void preview.refetch()
                    else setCheckedDate(actualDate)
                  }}
                  className="rounded-lg border border-blue-300 bg-white px-3 py-2 text-sm font-bold text-blue-800 disabled:opacity-40">
                  {preview.isFetching ? 'Checking...' : 'Check Eligibility'}
                </button>
              </div>
              <p className="text-xs text-slate-600">Use the date all pending recipients were paid. Buyer payments through that date count toward this milestone.</p>
              {checkedDate === actualDate && preview.isError && (
                <p role="alert" className="text-xs font-bold text-red-800">{preview.error?.message || 'Could not check this milestone.'}</p>
              )}
              <details>
                <summary className="cursor-pointer text-xs font-bold text-slate-700">Add historical note (optional)</summary>
                <textarea aria-label="Historical note" className={inputClass} maxLength={500} rows={2}
                  disabled={mutation.isPending} value={historicalNote}
                  onChange={event => { setHistoricalNote(event.target.value); setConfirmed(false) }} />
              </details>
            </section>
          )}
          <div className="overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[32rem] text-sm">
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2 text-left">Recipient</th>
                  <th className="p-2 text-right">Gross</th>
                  <th className="p-2 text-right">Deductions</th>
                  <th className="p-2 text-right">Net</th>
                  <th className="p-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody>
                {recipients.map(row => (
                  <tr key={row.key} className="border-t">
                    <td className="p-2 font-semibold">{row.name}<p className="text-xs text-slate-500">{row.role}</p></td>
                    <td className="p-2 text-right">{money(row.stage?.grossAmount ?? row.stage?.amount)}</td>
                    <td className="p-2 text-right">{money(row.stage?.deductionAmount)}</td>
                    <td className="p-2 text-right font-bold">{money(row.stage?.netAmount ?? row.stage?.amount)}</td>
                    <td className="max-w-52 p-2 text-xs">
                      {alreadyReleased(row) ? 'Completed' : isForfeitedMilestone(row) ? 'Forfeited on Cancellation' : historical
                        ? checked ? checked.blockers[row.key] || 'Eligible on selected date' : 'Check release date'
                        : row.stage?.displayStatus || row.stage?.status || 'Missing'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(!historical || (checked && !blocked)) && pending.length > 0 && (
            <>
              <div role="status" aria-live="polite" className="flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
                <span>Each recipient needs their own receipt.</span>
                <span className={readyCount === pending.length ? 'text-emerald-700' : 'text-amber-700'}>{readyCount} of {pending.length} receipt forms ready</span>
              </div>
              <nav className="flex flex-wrap gap-2" aria-label="Recipient receipts">
                {pending.map(row => {
                  const ready = !receiptProblem(row.key)
                  return (
                    <button type="button" key={row.key} aria-pressed={chosen?.key === row.key} disabled={mutation.isPending}
                      onClick={() => { setSelected(row.key); setError(''); setCopyFeedback(null) }}
                      className={`rounded-lg border px-3 py-2 text-xs font-bold ${chosen?.key === row.key ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-slate-200 hover:bg-slate-50'}`}>
                      {row.role} <span className={ready ? 'text-emerald-700' : 'text-amber-700'}>&middot; {ready ? 'Ready' : 'Needs details'}</span>
                    </button>
                  )
                })}
              </nav>
              {currentForm && (
                <div>
                  <p className="font-bold">{chosen.name} &middot; {chosen.role}</p>
                  <label className="mt-3 block text-xs font-bold">Payment Method
                    <select className={inputClass} value={currentForm.paymentMethod} disabled={mutation.isPending}
                      onChange={event => update(chosen.key, {
                        paymentMethod: event.target.value,
                        receiptDetails: { ...currentForm.receiptDetails, bankName: '', accountNumber: '', referenceNumber: '' },
                      })}>
                      {METHODS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                    </select>
                  </label>
                  <ReleaseReceiptFields value={currentForm.receiptDetails} releaseDate={releaseDate}
                    paymentMethod={currentForm.paymentMethod} disabled={mutation.isPending}
                    onChange={receiptDetails => update(chosen.key, { receiptDetails })} />
                </div>
              )}
              {pending.length > 1 && (
                <div className="space-y-2">
                  <button type="button" disabled={mutation.isPending} onClick={copyToPending}
                    className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-800 disabled:opacity-50">
                    Copy shared receipt details to other pending recipients
                  </button>
                  <p className="text-xs text-slate-600">Copies the payment method, receipt date, witness, and any applicable bank or wallet details. Each payment has its own reference.</p>
                  {copyFeedback && <p role="status" className={`rounded-lg px-3 py-2 text-xs font-semibold ${copyFeedback.type === 'success' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-800'}`}>{copyFeedback.message}</p>}
                </div>
              )}
              <label className="flex items-start gap-2 text-xs font-semibold">
                <input type="checkbox" checked={confirmed} disabled={mutation.isPending}
                  onChange={event => setConfirmed(event.target.checked)} className="mt-1" />
                {historical ? `I verified that each pending recipient was paid on ${actualDate} and reviewed their amount, payment method, and receipt.`
                  : "I reviewed each recipient's amount, payment method, and receipt."}
              </label>
            </>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t p-3">
          <button type="button" onClick={onClose} disabled={mutation.isPending} className="rounded-lg border px-4 py-2 text-sm font-bold">Cancel</button>
          <button type="submit" disabled={mutation.isPending || blocked || (historical && !checked) || !pending.length}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-black text-white disabled:opacity-40">
            {mutation.isPending ? 'Recording...' : `${historical ? 'Record' : 'Release'} ${pending.length} Pending Recipient(s)`}
          </button>
        </footer>
      </form>
    </div>
  )
}
