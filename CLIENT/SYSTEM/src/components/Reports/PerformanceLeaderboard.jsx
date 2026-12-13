import { useMemo, useState } from 'react'
import { includeUnrankedSellers, rankPerformance } from '../../utils/reportPerformance'

const money = (value) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(value || 0))
const number = (value) => new Intl.NumberFormat('en-PH').format(Number(value || 0))
const selectClass = 'h-10 min-w-0 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700'
const metrics = [{ value: 'salesAmount', label: 'Sales Value' }, { value: 'units', label: 'Units Sold' }, { value: 'cashCollected', label: 'Cash Collected' }, { value: 'grossCommission', label: 'Earnings' }, { value: 'releasedCommission', label: 'Released' }]

const PerformanceLeaderboard = ({ sellers = [], networks = [], salesAnalytics, scope = 'project', rosterLoading = false, rosterError = false }) => {
  const [tab,setTab] = useState('seller')
  const [type,setType] = useState('all')
  const [role,setRole] = useState('all')
  const [metric,setMetric] = useState('salesAmount')
  const [search,setSearch] = useState('')
  const [page,setPage] = useState(1)
  const [pageSize,setPageSize] = useState(10)
  const [salesBasis, setSalesBasis] = useState('direct')
  const [project, setProject] = useState('all')
  const [network, setNetwork] = useState('all')
  const enhanced = Boolean(salesAnalytics && tab === 'seller')
  const sellerMetrics = useMemo(() => new Map((salesAnalytics?.sellers || []).map(row => [Number(row.id), row])), [salesAnalytics])
  const roster = useMemo(() => includeUnrankedSellers(sellers,
    (salesAnalytics?.sellers || []).map(row => row.identity).filter(Boolean)), [sellers, salesAnalytics])
  const eligibleRoster = useMemo(() => {
    if (!enhanced) return roster
    if (salesBasis === 'team') return roster.filter(seller => seller.role !== 'sales_agent')
    return roster.filter(seller => ['sales_agent', 'external_group'].includes(seller.role))
  }, [enhanced, roster, salesBasis])
  const networkOptions = useMemo(() => [...new Map(roster.filter(row => row.groupId).map(row => [String(row.groupId), row.group])).entries()]
    .sort(([, left], [, right]) => String(left).localeCompare(String(right))), [roster])
  const sellerRows = useMemo(() => {
    if (!enhanced) return eligibleRoster
    return eligibleRoster.flatMap(row => {
      const stats = sellerMetrics.get(Number(row.id))
      const projectTotals = project === 'all' ? row : row.projects?.find(item => String(item.id) === project)
      const sales = (project === 'all' ? stats : stats?.projects?.[project])?.[salesBasis]
      if (project !== 'all' && !projectTotals && !sales?.transactions) return []
      return [{
        ...row, ...(projectTotals || { grossCommission: 0, releasedCommission: 0, remainingCommission: 0 }),
        id: row.id, projectCount: project === 'all' ? Math.max(row.projectCount || 0, Object.keys(stats?.projects || {}).length) : 1,
        transactions: sales?.transactions || 0, units: sales?.units || 0, salesAmount: sales?.net || 0,
        cancelledUnits: sales?.cancelledUnits || 0,
        area: sales?.area || 0, cashSales: sales?.cashSales || 0, installmentSales: sales?.installmentSales || 0,
        cashCollected: sales?.collected || 0,
      }]
    }).filter(row => network === 'all' || String(row.groupId) === network)
  }, [enhanced, network, project, salesBasis, sellerMetrics, eligibleRoster])
  const rankMetric = !enhanced && metric === 'transactions' ? 'salesAmount' : metric
  const zeroSaleSellers = sellerRows.filter((seller) => Number(seller.units || 0) === 0).length
  const roles = useMemo(() => [...new Set(eligibleRoster.map(seller => seller.role).filter(Boolean))].sort(), [eligibleRoster])
  const filtered = useMemo(() => rankPerformance(tab === 'network' ? networks : sellerRows, { metric: rankMetric, search, networkType: type, role: tab === 'seller' ? role : 'all' }), [tab, networks, sellerRows, rankMetric, search, type, role])
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, totalPages)
  const rows = filtered.slice((current-1)*pageSize, current*pageSize)
  const changeFilter = (setter) => (value) => { setter(value); setPage(1) }
  return (
    <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <header className="flex flex-col gap-3 border-b border-slate-200 p-5 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h2 className="text-lg font-black text-slate-950">Seller Performance Details</h2>
          <p className="mt-1 text-xs font-semibold text-slate-500">{enhanced ? 'Direct sales credit the originating seller. Team sales credit the hierarchy saved on the sale. Commission amounts are shown separately.' : 'Sales use buyer accounts reserved in the selected period. Cash includes verified payments from those accounts in that period.'} {scope === 'system' ? 'All selected projects.' : 'Current Lot Project only.'}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => { changeFilter(setTab)('network') }} className={`rounded-xl px-4 py-2 text-xs font-black ${tab === 'network' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Company / Network</button>
          <button type="button" onClick={() => { changeFilter(setTab)('seller') }} className={`rounded-xl px-4 py-2 text-xs font-black ${tab === 'seller' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}>Sellers</button>
        </div>
      </header>
      {rosterLoading ? <p className="border-b border-slate-100 bg-blue-50 px-5 py-3 text-xs font-semibold text-blue-800">Loading accredited seller directory…</p> : null}
      {rosterError ? <p role="alert" className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-xs font-semibold text-amber-800">Accredited seller directory could not load. Sellers with no reported activity may be missing from this list; try refreshing.</p> : null}
      {enhanced && salesAnalytics.unverifiedAttribution > 0 ? <p className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-xs font-semibold text-amber-800">{number(salesAnalytics.unverifiedAttribution)} reservation(s) have incomplete original seller or team attribution.</p> : null}
      <div className="border-b border-slate-100 px-5 py-3 text-xs font-semibold text-slate-600" aria-live="polite">
        {tab === 'seller' ? `${number(sellerRows.length)} accredited sellers ranked · ${number(zeroSaleSellers)} with no sales in selected period` : `${number(networks.length)} Networks ranked`}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 px-5 py-4">
        <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-xs font-black text-slate-500">Search<input aria-label="Search performance" value={search} onChange={(event) => changeFilter(setSearch)(event.target.value)} placeholder="Seller, Network, payee..." className={selectClass} /></label>
        <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Network Type<select aria-label="Network Type" className={selectClass} value={type} onChange={(event) => changeFilter(setType)(event.target.value)}><option value="all">All Networks</option><option value="in_house">In-House</option><option value="external">External</option></select></label>
        {tab === 'seller' ? <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Seller Role<select aria-label="Seller Role" value={role} className={selectClass} onChange={(event) => changeFilter(setRole)(event.target.value)}><option value="all">All Roles</option>{roles.map((r) => <option key={r} value={r}>{r.replaceAll('_',' ')}</option>)}</select></label> : null}
        {enhanced ? <>
          <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Network<select className={selectClass} value={network} onChange={event => changeFilter(setNetwork)(event.target.value)}><option value="all">All Networks</option>{networkOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          {scope === 'system' ? <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Project<select className={selectClass} value={project} onChange={event => changeFilter(setProject)(event.target.value)}><option value="all">All Lot Projects</option>{salesAnalytics.projects.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}</select></label> : null}
          <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Sales Attribution<select className={selectClass} value={salesBasis} onChange={event => { changeFilter(setSalesBasis)(event.target.value); setRole('all') }}><option value="direct">Direct Sales</option><option value="team">Team Sales</option></select></label>
        </> : null}
        <label className="flex flex-col gap-1 text-xs font-black text-slate-500">Rank By<select aria-label="Rank By" value={rankMetric} className={selectClass} onChange={(event) => changeFilter(setMetric)(event.target.value)}>{metrics.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}{enhanced ? <option value="transactions">Transactions</option> : null}</select></label>
      </div>
      <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="bg-slate-50 text-[10px] uppercase tracking-wide text-slate-500"><tr>{['Rank',tab === 'network' ? 'Company / Network' : 'Seller','Type / Role','Projects', ...(enhanced ? ['Transactions'] : []),'Units Sold', ...(enhanced ? ['Units Cancelled', 'Area Sold (sqm)'] : []),'Sales Value', ...(enhanced ? ['Cash Sales', 'Installment Sales'] : []),'Cash Collected',tab === 'network' ? 'Network Earnings' : 'Gross Commission','Released','Remaining'].map((head) => <th key={head} className="px-3 py-3">{head}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">
        {rows.map((row,idx) => {
          const key = `${tab}:${row.id}`
          return <tr key={key} className="align-top">
            <td className="px-3 py-4 font-black text-blue-700">#{(current-1)*pageSize+idx+1}</td>
            <td className="px-3 py-4"><p className="font-black text-slate-900">{tab === 'network' ? row.group : row.seller}</p><p className="mt-1 text-xs text-slate-500">{tab === 'network' ? row.payee : row.group}</p>{tab === 'seller' && row.status === 'inactive' ? <span className="ml-1 inline-block rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-700">Inactive</span> : null}</td>
            <td className="px-3 py-4 font-semibold capitalize text-slate-600">{tab === 'network' ? (row.groupType === 'in_house' ? 'In-House' : 'External') : String(row.role || '').replaceAll('_',' ')}</td>
            <td className="px-3 py-4">{number(row.projectCount ?? 1)}</td>{enhanced ? <td className="px-3 py-4">{number(row.transactions)}</td> : null}<td className="px-3 py-4 font-black">{number(row.units)}</td>
            {enhanced ? <><td className="px-3 py-4">{number(row.cancelledUnits)}</td><td className="px-3 py-4">{number(row.area)}</td></> : null}
            <td className="px-3 py-4 font-black text-blue-700">{money(row.salesAmount)}</td>
            {enhanced ? <><td className="px-3 py-4">{money(row.cashSales)}</td><td className="px-3 py-4">{money(row.installmentSales)}</td></> : null}
            <td className="px-3 py-4 font-semibold text-emerald-700">{money(row.cashCollected)}</td>
            <td className="px-3 py-4"><p className="font-black">{money(row.grossCommission)}</p>{tab === 'network' ? <p className="mt-1 text-[10px] text-slate-500">{row.groupType === 'in_house' ? 'In-House Company Profit' : 'External Network Commission'}</p> : null}</td>
            <td className="px-3 py-4 font-semibold text-emerald-700">{money(row.releasedCommission)}</td><td className="px-3 py-4 font-semibold text-amber-700">{money(row.remainingCommission)}</td>
          </tr>
        })}
        {!rows.length ? <tr><td colSpan={enhanced ? 15 : 10} className="px-5 py-10 text-center font-semibold text-slate-500">No accredited sellers or Networks match the current filters.</td></tr> : null}
      </tbody></table></div>
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 p-4 text-xs font-semibold text-slate-600"><span>Showing {filtered.length ? (current-1)*pageSize+1 : 0}–{Math.min(current*pageSize,filtered.length)} of {filtered.length} · {scope === 'system' ? 'Cross-project' : 'Project'} ranking</span><div className="flex items-center gap-2"><select aria-label="Rows per page" value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }} className={selectClass}>{[5,10,20,50].map((size) => <option key={size} value={size}>{size}</option>)}</select><button type="button" onClick={() => setPage((p) => Math.max(1,p-1))} disabled={current === 1} className="rounded-lg border px-3 py-2 disabled:opacity-40">Previous</button><span>{current} / {totalPages}</span><button type="button" onClick={() => setPage((p) => Math.min(totalPages,p+1))} disabled={current >= totalPages} className="rounded-lg border px-3 py-2 disabled:opacity-40">Next</button></div></footer>
    </section>
  )
}

export default PerformanceLeaderboard


