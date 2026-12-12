import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { hasPermission, PERMISSIONS } from '../../../config/permissions'
import { requestApi } from '../../../utils/apiClient'
import { HR_FEATURE_FLAGS } from '../../../config/featureFlags'
import { formatPhilippineDateTime } from '../../../utils/formatDateTime'
import StatusAlert from '../../Shared/StatusAlert'

export const policyInput = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900'
export const secondaryAction = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50'
export const primaryAction = 'rounded-lg bg-blue-600 px-3 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50'

export function PayrollRuleReference({ value }) {
  return /^https:\/\/[^\s]+$/i.test(value)
    ? <a className="break-all font-semibold text-blue-700 underline underline-offset-2" href={value} target="_blank" rel="noreferrer">{value}</a>
    : <span className="break-words">{value}</span>
}

const displayedTime = (row, stage) => formatPhilippineDateTime(
  row[`${stage}_epoch`] == null ? row[`${stage}_at`] : Number(row[`${stage}_epoch`]) * 1000,
  { timeZoneLabel: true },
)

export default function PayrollRuleActions({ row, user, endpoint, queryKey }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [verified, setVerified] = useState(false)
  const [note, setNote] = useState('')
  const isAuthor = Number(row.created_by) === Number(user?.id)
  const review = HR_FEATURE_FLAGS.writesEnabled && !isAuthor && hasPermission(user, PERMISSIONS.PAYROLL_RULE_REVIEW)
  const approve = HR_FEATURE_FLAGS.writesEnabled && !isAuthor && hasPermission(user, PERMISSIONS.PAYROLL_RULE_APPROVE)
  const action = useMutation({
    mutationFn: mode => requestApi(`${endpoint}/${row.id}/${mode}`, {
      method: 'POST', body: JSON.stringify(mode === 'review' ? { verified, note: note.trim() } : {}),
    }),
    onSuccess: async () => {
      setOpen(false)
      await queryClient.invalidateQueries({ queryKey })
      if (endpoint.endsWith('/rule-versions')) {
        await queryClient.invalidateQueries({ queryKey: ['employee-salary', 'final-review'] })
      }
    },
  })
  return <div className="space-y-2 text-xs">
    <p className={`font-bold ${row.approved_by ? 'text-emerald-800' : 'text-amber-800'}`}>
      {row.approved_by ? 'Approved' : row.reviewed_by ? 'Verified · Awaiting Approval' : 'Draft — Needs Verification'}
    </p>
    <dl className="space-y-1 text-slate-600">
      <div><dt className="inline font-semibold">Submitted by </dt><dd className="inline">{row.creator_name || 'HR user ' + row.created_by}{row.created_at && ` · ${displayedTime(row, 'created')}`}</dd></div>
      {row.reviewed_by && <div><dt className="inline font-semibold">Verified by </dt><dd className="inline">{row.reviewer_name || 'HR user ' + row.reviewed_by} · {displayedTime(row, 'reviewed')}<span className="block">{row.review_note}</span></dd></div>}
      {row.approved_by && <div><dt className="inline font-semibold">Approved by </dt><dd className="inline">{row.approver_name || 'HR user ' + row.approved_by} · {displayedTime(row, 'approved')}</dd></div>}
    </dl>
    {!row.reviewed_by && !row.approved_by && review && <button type="button" className={secondaryAction} onClick={() => setOpen(value => !value)}>Verify Source and Values</button>}
    {open && !row.reviewed_by && !row.approved_by && review && <div className="max-w-lg space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <label className="flex items-start gap-2"><input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} /> I verified the applicable reference, effective dates, values and eligibility rules.</label>
      <label className="grid gap-1 font-semibold">Verification Note<textarea className={policyInput} maxLength={1000} rows={3} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button type="button" className={primaryAction} disabled={!verified || note.trim().length < 8 || action.isPending} onClick={() => action.mutate('review')}>Submit Verification</button>
    </div>}
    {row.reviewed_by && !row.approved_by && approve && <button type="button" className={primaryAction} disabled={action.isPending} onClick={() => action.mutate('approve')}>Approve Version</button>}
    {isAuthor && !row.approved_by && <p className="text-slate-500">Another authorized user must verify and approve this version.</p>}
    {action.isError && <StatusAlert type="error" message={action.error.message} />}
  </div>
}
