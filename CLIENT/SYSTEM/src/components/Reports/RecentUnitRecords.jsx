import { useState } from 'react'
import { FiSearch } from 'react-icons/fi'
import { Link } from 'react-router-dom'
import { buyerAccountListingPath, buyerAccountStatuses } from '../../utils/buyerAccountLinks'

const money = (value) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 }).format(Number(value || 0))

const Badge = ({ children, tone = 'blue' }) => {
  const tones = {
    blue: 'bg-blue-50 text-blue-700 ring-blue-100',
    green: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
    amber: 'bg-amber-50 text-amber-700 ring-amber-100',
    red: 'bg-red-50 text-red-700 ring-red-100',
    slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  }

  return <span className={`inline-flex rounded-full px-3 py-1 text-xs font-black ring-1 ${tones[tone] || tones.blue}`}>{children}</span>
}

const PendingBalanceCell = ({ row }) => {
  if (row.historicalAccount) return <Badge tone="slate">N/A — Cancelled</Badge>
  if (!row.hasClientAccount || row.pendingBalance === null || row.pendingBalance === undefined) {
    return <Badge tone="slate">N/A</Badge>
  }

  const pendingBalance = Number(row.pendingBalance || 0)

  return pendingBalance > 0.009
    ? <span className="font-black text-amber-700">{money(pendingBalance)}</span>
    : <Badge tone="green">Paid</Badge>
}

const OverdueCell = ({ row }) => {
  if (!row.hasClientAccount || row.historicalAccount) return <Badge tone="slate">N/A</Badge>

  const overdueCount = Number(row.overdueCount || 0)
  const overdueAmount = Number(row.overdueAmount || 0)

  if (overdueCount <= 0) return <Badge tone="green">Current</Badge>

  return (
    <div className="min-w-[120px]">
      <Badge tone="red">{overdueCount} overdue</Badge>
      <p className="mt-1 text-xs font-black text-red-700">{money(overdueAmount)}</p>
    </div>
  )
}

const DocumentsCell = ({ row }) => {
  if (row.historicalAccount) return <Badge tone="slate">Historical record</Badge>
  if (!row.hasClientAccount || row.documentsComplete === null || row.documentsComplete === undefined) {
    return <Badge tone="slate">N/A</Badge>
  }

  const required = Number(row.requiredDocumentCount || 0)
  const completed = Number(row.completedRequiredDocumentCount || 0)
  const missing = Number(row.missingRequiredDocumentCount || 0)

  if (required <= 0) return <Badge tone="green">No required docs</Badge>

  if (row.documentsComplete) {
    return (
      <div className="min-w-[120px]">
        <Badge tone="green">Complete</Badge>
        <p className="mt-1 text-xs font-semibold text-slate-500">{completed}/{required} submitted</p>
      </div>
    )
  }

  return (
    <div className="min-w-[120px]">
      <Badge tone="amber">{missing} missing</Badge>
      <p className="mt-1 text-xs font-semibold text-slate-500">{completed}/{required} submitted</p>
    </div>
  )
}

const PaginationControls = ({ page, pageSize, totalItems, onPageChange, onPageSizeChange }) => {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  const currentPage = Math.min(page, totalPages)
  const start = totalItems ? ((currentPage - 1) * pageSize) + 1 : 0
  const end = Math.min(currentPage * pageSize, totalItems)

  return (
    <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm font-semibold text-slate-600">Showing {start}-{end} of {totalItems} records</p>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Records per page" value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))} className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-black text-slate-700">
          {[5, 10, 20, 50].map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
        <button type="button" onClick={() => onPageChange(currentPage - 1)} disabled={currentPage <= 1} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 disabled:cursor-not-allowed disabled:text-slate-300">Previous</button>
        <span className="h-9 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-black text-slate-700">Page {currentPage} of {totalPages}</span>
        <button type="button" onClick={() => onPageChange(currentPage + 1)} disabled={currentPage >= totalPages} className="h-9 rounded-lg border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 disabled:cursor-not-allowed disabled:text-slate-300">Next</button>
      </div>
    </div>
  )
}

export default function RecentUnitRecords({
  rows = [], projectSlug, showProject = false, canOpenAccount = false, canOpenHistory = false, isLoading = false, unavailable = false,
}) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const searchTerms = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const records = rows.filter((row) => {
    if (!row.hasClientAccount || (status !== 'all' && row.accountStatus !== status)) return false
    if (!searchTerms.length) return true
    const fields = [row.unitCode, row.buyer, row.accountReference, row.combinationReference, row.projectName,
      ...(row.unitMembers || []).map((unit) => unit.unitId)]
    const searchable = fields.join(' ').toLowerCase()
    return searchTerms.every((term) => searchable.includes(term))
  })
  const currentPage = Math.min(page, Math.max(1, Math.ceil(records.length / pageSize)))
  const pageRows = records.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const columns = [...(showProject ? ['Project'] : []), 'Unit', 'Buyer', 'TCP', 'Cash Collected', 'Refunded', 'Retained', 'Discount',
    'Settlement', 'Pending Balance', 'Overdue', 'Documents', 'Status']
  let emptyMessage = 'No recent unit records yet.'
  if (isLoading) emptyMessage = 'Loading recent unit records…'
  else if (unavailable) emptyMessage = 'Recent unit records are unavailable.'
  else if (searchTerms.length || status !== 'all') emptyMessage = 'No recent unit records match your filters.'

  return (
    <div className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <h2 className="text-lg font-black text-slate-950">Recent Unit Records</h2>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative w-full sm:w-64">
            <FiSearch aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input type="search" aria-label="Search recent unit records" placeholder="Search unit, buyer, or account"
              className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm"
              value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} />
          </div>
          <select aria-label="Filter by buyer account status" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
            <option value="all">All Account Statuses</option>
            {Object.entries(buyerAccountStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-[1680px] w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50"><tr>{columns.map((head) => <th scope="col" key={head} className="px-5 py-3 text-left text-xs font-black uppercase tracking-wider text-slate-500">{head}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">
            {!pageRows.length && <tr><td colSpan={columns.length} className="px-5 py-8 text-center text-sm font-semibold text-slate-500">{emptyMessage}</td></tr>}
            {pageRows.map((row) => {
              const slug = row.projectSlug || projectSlug
              const canOpen = canOpenAccount && (!row.historicalAccount || canOpenHistory)
              const path = canOpen && buyerAccountListingPath(slug, row.listingId, row.historicalAccount ? row.accountId : null)
              return <tr key={`${slug}:${row.accountId ? `account-${row.accountId}` : `listing-${row.listingId || row.id}`}`} className="align-top transition hover:bg-slate-50">
                {showProject && <td className="px-5 py-4 font-semibold text-slate-700">{row.projectName}</td>}
                <td className="px-5 py-4 font-black text-slate-950">
                  {path ? <Link to={path} className="text-blue-700 underline underline-offset-2">{row.unitCode}</Link> : row.unitCode}
                  {row.combinationReference && <p className="pt-1 text-xs text-slate-500">{row.combinationReference} · {row.unitMembers?.map((unit) => unit.unitId).join(', ')}</p>}
                </td>
                <td className="px-5 py-4 font-semibold text-slate-700">{row.buyer}<p className="text-xs text-slate-500">{row.accountReference}</p></td>
                <td className="px-5 py-4 font-black text-slate-900">{money(row.tcp)}</td>
                <td className="px-5 py-4 font-semibold text-emerald-700">{money(row.cashCollected ?? row.collected)}</td>
                <td className="px-5 py-4 font-semibold text-slate-700">{row.refundAmount == null ? '—' : money(row.refundAmount)}</td>
                <td className="px-5 py-4 font-semibold text-slate-700">{row.retainedCash == null ? '—' : money(row.retainedCash)}</td>
                <td className="px-5 py-4 font-semibold text-amber-700">{money(row.discountApplied)}</td>
                <td className="px-5 py-4 font-semibold text-indigo-700">{row.progress || '0%'}</td>
                <td className="px-5 py-4"><PendingBalanceCell row={row} /></td>
                <td className="px-5 py-4"><OverdueCell row={row} /></td>
                <td className="px-5 py-4"><DocumentsCell row={row} /></td>
                <td className="px-5 py-4"><Badge tone={row.status === 'Fully Paid' ? 'green' : row.status?.includes('Pending') ? 'amber' : 'blue'}>{row.status}</Badge></td>
              </tr>
            })}
          </tbody>
        </table>
      </div>
      <PaginationControls
        page={currentPage}
        pageSize={pageSize}
        totalItems={records.length}
        onPageChange={setPage}
        onPageSizeChange={(size) => { setPageSize(size); setPage(1) }}
      />
    </div>
  )
}
