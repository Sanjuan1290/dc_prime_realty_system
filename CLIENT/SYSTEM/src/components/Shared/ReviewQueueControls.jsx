import { useId, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ReviewDialog } from './ReviewDetailsDialogs'
import StatusAlert from './StatusAlert'
import Pagination from '../../../../shared/Pagination'
import { ROLE_LABELS } from '../../config/permissions'
import { formatPhilippineDateTime } from '../../utils/formatDateTime'
import { useFetch, useFetchPatch } from '../../utils/useFetch'

const priorities = ['high', 'normal', 'low']
const priorityStyles = {
  high: 'border-red-200 bg-red-50 text-red-800',
  normal: 'border-blue-200 bg-blue-50 text-blue-800',
  low: 'border-slate-200 bg-slate-50 text-slate-700',
}
const fieldClass = 'rounded-lg border border-slate-300 px-3 py-2 text-sm'
const buttonClass = 'rounded-lg border px-3 py-2 text-sm font-semibold'

export const priorityLabel = value => priorities.includes(value) ? value.toUpperCase() : 'Unclassified'
export const severityLabel = value => ({ low: 'Low', moderate: 'Moderate', high: 'High' }[value] || 'Unrated')

export function PriorityBadge({ priority }) {
  return <span className={`inline-block rounded-full border px-2 py-1 text-xs font-bold ${priorityStyles[priority] || priorityStyles.low}`}>{priorityLabel(priority)}</span>
}

export function AuditSeveritySelect({ value, onChange }) {
  return <label className="grid gap-2 text-sm font-semibold">
    Audit Case severity
    <select aria-label="Audit Case severity" className={fieldClass} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">Select severity</option>
      {['low', 'moderate', 'high'].map(severity => <option key={severity} value={severity}>{severityLabel(severity)}</option>)}
    </select>
  </label>
}

export function ReviewQueueFilters({ filters, onChange, onReset, hasExternalFilters, counts, actionOptions = [], statuses }) {
  const [showDateFilters, setShowDateFilters] = useState(false)
  const dateFilterId = useId()
  const hasDateFilter = Boolean(filters.dateFrom || filters.dateTo)
  const field = (key, label, type = 'text') => <label key={key} className="grid gap-1 text-xs font-semibold text-slate-700">
    {label}<input className={fieldClass} type={type} maxLength={200} value={filters[key] || ''} onChange={event => onChange(key, event.target.value)}/>
  </label>
  return <div className="space-y-3 border-b px-4 py-3">
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by priority">
        <button type="button" aria-pressed={!filters.priority} className={buttonClass + (!filters.priority ? ' border-blue-700 bg-blue-50' : '')} onClick={() => onChange('priority', '')}>All priorities</button>
        {priorities.map(priority => <button type="button" key={priority} aria-pressed={filters.priority === priority} className={buttonClass + (filters.priority === priority ? ' border-blue-700 bg-blue-50' : '')} onClick={() => onChange('priority', priority)}>
          <PriorityBadge priority={priority}/> <span>{counts?.[priority] ?? '—'}</span>
        </button>)}
      </div>
      <button type="button" aria-expanded={showDateFilters} aria-controls={dateFilterId}
        className={buttonClass + (hasDateFilter ? ' border-blue-700 bg-blue-50' : '')}
        onClick={() => setShowDateFilters(open => !open)}>
        Filter by date
      </button>
      <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
        Sort by
        <select className={fieldClass} value={filters.sort || ''} onChange={event => onChange('sort', event.target.value)}>
          <option value="">Priority (High to Low)</option>
          <option value="newest">Submitted At (Newest First)</option>
          <option value="oldest">Submitted At (Oldest First)</option>
        </select>
      </label>
      <button type="button" onClick={onReset} disabled={!hasExternalFilters && !Object.values(filters).some(Boolean)}
        className={buttonClass + ' disabled:opacity-50'}>
        Clear filters
      </button>
      {hasDateFilter && !showDateFilters && <span className="text-xs font-semibold text-blue-800">Date filter active</span>}
    </div>
    <div id={dateFilterId} hidden={!showDateFilters}>
      <div className="grid gap-3 sm:grid-cols-2 lg:max-w-lg">
        {field('dateFrom', 'Submitted from (PHT)', 'date')}
        {field('dateTo', 'Submitted through (PHT)', 'date')}
      </div>
    </div>
    <details>
      <summary className="w-fit cursor-pointer text-sm font-semibold text-slate-700">More filters</summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {statuses && <label className="grid gap-1 text-xs font-semibold text-slate-700">
          Review status
          <select aria-label="Review status" className={fieldClass} value={filters.status || ''} onChange={event => onChange('status', event.target.value)}>
            <option value="">All review statuses</option>
            {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>}
        <label className="grid gap-1 text-xs font-semibold text-slate-700">
          Action
          <select aria-label="Action" className={fieldClass} value={filters.actionKey || ''} onChange={event => onChange('actionKey', event.target.value)}>
            <option value="">All actions</option>
            {actionOptions.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-slate-700">
          Department
          <select aria-label="Department" className={fieldClass} value={filters.department || ''} onChange={event => onChange('department', event.target.value)}>
            <option value="">All departments</option>
            {['accounting', 'marketing', 'operations', 'sales'].map(department => <option key={department} value={department}>{department[0].toUpperCase() + department.slice(1)}</option>)}
          </select>
        </label>
        {field('project', 'Project name or ID')}
        {field('submittedBy', 'Submitter name or ID')}
        {field('reviewer', 'Reviewer name or ID')}
      </div>
    </details>
  </div>
}

export function ReviewPriorityDialog({ record, approval = false, actor, onClose, onChanged }) {
  const [priority, setPriority] = useState('')
  const [reason, setReason] = useState('')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(10)
  const id = approval ? record.protected_change_request_id : record.operational_review_id
  const url = approval ? `/workflow/protected-changes/${id}` : `/workflow/reviews/${id}`
  const allowed = approval ? record.priorityActions : record.viewer?.priorityActions
  const canChange = Boolean(allowed?.length)
  const history = useQuery({
    queryKey: ['apr-priority-history', actor.id, actor.role, id, page, limit],
    queryFn: () => useFetch(`${url}/priority-history?page=${page}&limit=${limit}`),
    enabled: approval,
  })
  const change = useMutation({
    mutationFn: () => useFetchPatch(`${url}/priority`, { priority, expectedPriority: record.priority, reason: reason.trim() }, { confirmationHandled: 'compact' }),
    onSuccess: async () => { if (approval) await history.refetch(); await onChanged?.(); onClose() },
  })
  return <ReviewDialog title={canChange ? 'Change priority' : 'Priority history'} onClose={() => { if (!change.isPending) onClose() }}>
    <p className="mb-3 flex flex-wrap items-center gap-2 text-sm font-semibold">
      {approval ? record.request_number : record.review_number} <PriorityBadge priority={record.priority}/>
      <span className="font-normal text-slate-600">Automatic priority {priorityLabel(record.automatic_priority)}</span>
    </p>
    {canChange && <form className="space-y-3" onSubmit={event => { event.preventDefault(); change.mutate() }}>
      <label className="grid gap-1 text-sm font-semibold">New priority
        <select aria-label="New priority" required className={fieldClass} value={priority} onChange={event => setPriority(event.target.value)}>
          <option value="">Select priority</option>
          {allowed.map(value => <option key={value} value={value}>{priorityLabel(value)}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">Reason
        <textarea required className={fieldClass} maxLength={1000} rows={3} value={reason} onChange={event => setReason(event.target.value)}/>
      </label>
      {change.isError && <StatusAlert type="error" message={change.error.message}/>}
      <button type="submit" disabled={!priority || !reason.trim() || change.isPending} className={buttonClass + ' bg-blue-700 text-white disabled:opacity-50'}>Save priority</button>
      {Number(change.error?.status) === 409 && <button type="button" className={buttonClass + ' ml-2'} onClick={async () => { await onChanged?.(); onClose() }}>Reload priority</button>}
    </form>}
    {approval && <section className="mt-4 space-y-3">
      {canChange && <h3 className="font-bold">Priority history</h3>}
      {history.isError ? <StatusAlert type="error" message={history.error.message}/> : history.isLoading ? <p>Loading priority history…</p> : history.data?.data?.length ? <ol className="space-y-3">
        {history.data.data.map(event => <li key={event.protected_change_priority_event_id} className="border-l-2 border-blue-200 pl-3">
          <p className="text-sm font-semibold">{priorityLabel(event.previous_priority)} → {priorityLabel(event.new_priority)}</p>
          <p className="text-xs text-slate-500">{event.actor_name || ROLE_LABELS[event.actor_role]} · {formatPhilippineDateTime(event.created_at)}</p>
          <p className="whitespace-pre-wrap break-words text-sm">{event.reason}</p>
        </li>)}
      </ol> : <p className="text-sm text-slate-500">No manual priority changes.</p>}
      <Pagination label="Priority history pagination" page={page} pageSize={limit} total={history.data?.pagination?.total || 0} onPageChange={setPage} onPageSizeChange={value=>{setLimit(value);setPage(1)}} disabled={history.isFetching}/>
    </section>}
  </ReviewDialog>
}
