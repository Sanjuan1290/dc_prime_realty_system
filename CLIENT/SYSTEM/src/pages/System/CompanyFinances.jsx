import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { FiEdit2, FiEye, FiTag, FiAlertTriangle, FiTrash2, FiDownload, FiCalendar, FiX } from 'react-icons/fi'
import { useFetch, useFetchBlob, useFetchPost, useFetchPut } from '../../utils/useFetch'
import { requestApi } from '../../utils/apiClient'
import useCurrentUser from '../../utils/useCurrentUser'
import { hasPermission, hasProjectScope, PERMISSIONS } from '../../config/permissions'
import StatusAlert from '../../components/Shared/StatusAlert'
import { financeRangeOptions, getFinancePresetRange } from './companyFinanceDateRanges'

const php = (value) => new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'}).format(Number(value || 0))
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const field = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-semibold text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100'
const btn = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-50'
const Card = ({children,className=''}) => <div className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${className}`}>{children}</div>
const Label = ({children}) => <span className="mb-1 block text-sm font-semibold text-slate-700">{children}</span>

const propertySources = new Set(['property', 'commission', 'commission_archive', 'network_payout', 'refund'])

function TransactionDetails({ transaction, user, onClose }) {
  const dialogRef = useRef(null)
  const { source, reference } = transaction
  const hasPropertySource = propertySources.has(source)
  const recordId = reference.split(':')[1]
  const unitQuery = useQuery({
    queryKey: ['company-finance-transaction-unit', source, recordId],
    queryFn: () => requestApi(`/company-finances/transactions/${source}/${encodeURIComponent(recordId)}/unit`, { redirectOnUnavailable: false }),
    enabled: hasPropertySource,
    retry: false,
  })
  const unit = unitQuery.data?.data
  const canOpenUnit = unit?.listing_id && hasPermission(user, PERMISSIONS.LOT_PROJECT_VIEW)
    && hasPermission(user, PERMISSIONS.LOT_LISTING_PROFILE_VIEW) && hasProjectScope(user, unit.project_slug)
  const unitPath = canOpenUnit
    ? `/portal/lot-projects/${encodeURIComponent(unit.project_slug)}/listings/${unit.listing_id}${unit.account_id ? `/accounts/${unit.account_id}` : ''}`
    : null

  useEffect(() => {
    const dialog = dialogRef.current
    const trigger = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      trigger?.focus()
    }
  }, [])

  const fields = [
    ['Amount', `${transaction.kind === 'income' ? '+' : '−'}${php(transaction.amount)}`],
    ['Category', transaction.category],
    ['Transaction date', transaction.txn_date],
    ['Recorded at', transaction.recorded_at || 'Time not recorded'],
    ['Reference', reference],
  ]

  return (
    <dialog ref={dialogRef} aria-labelledby="finance-transaction-details-title" onCancel={event => { event.preventDefault(); onClose() }} className="m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 shadow-2xl backdrop:bg-slate-950/60">
      <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h2 id="finance-transaction-details-title" className="text-lg font-black text-slate-950">Transaction Details</h2>
          <p className="mt-1 break-words text-sm text-slate-600">{transaction.title}</p>
        </div>
        <button type="button" aria-label="Close transaction details" onClick={onClose} className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100"><FiX aria-hidden="true" /></button>
      </header>
      <div className="space-y-5 p-5">
        <section aria-labelledby="finance-property-unit-title" className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
          <h3 id="finance-property-unit-title" className="text-sm font-black text-slate-950">Property Unit</h3>
          {!hasPropertySource ? <p className="text-sm text-slate-600">No property unit is linked to this transaction.</p> : null}
          {unitQuery.isLoading ? <StatusAlert type="loading" message="Loading property unit…" /> : null}
          {unitQuery.isError ? <div className="space-y-2">
            <StatusAlert type="error" message={unitQuery.error.message || 'Unable to load the property unit.'} />
            {unitQuery.error.status !== 404 ? <button type="button" onClick={() => unitQuery.refetch()} className="rounded-lg px-2 py-1 text-sm font-semibold text-blue-700 hover:bg-blue-50">Try again</button> : null}
          </div> : null}
          {unit ? <>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-slate-600">Project</dt><dd className="break-words font-bold text-slate-900">{unit.project_name || 'Unavailable'}</dd></div>
              <div><dt className="text-slate-600">Unit ID</dt><dd className="break-words font-bold text-slate-900">{unit.unit_id || 'Unavailable'}</dd></div>
              {unit.project_location ? <div className="sm:col-span-2"><dt className="text-slate-600">Location</dt><dd className="break-words font-semibold text-slate-900">{unit.project_location}</dd></div> : null}
            </dl>
            {unitPath ? <Link to={unitPath} className={`${btn} border border-slate-300 bg-white text-blue-700 hover:bg-blue-50`}>Open Unit</Link> : null}
          </> : null}
        </section>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {fields.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-slate-600">{label}</dt><dd className="break-words font-semibold text-slate-900">{value}</dd></div>)}
          {transaction.notes ? <div className="col-span-2 min-w-0"><dt className="text-slate-600">Notes</dt><dd className="whitespace-pre-wrap break-words text-slate-900">{transaction.notes}</dd></div> : null}
        </dl>
      </div>
    </dialog>
  )
}

export default function CompanyFinances(){
  const queryClient = useQueryClient()
  const {data:userData} = useCurrentUser()
  const user = userData?.user
  const canEdit=hasPermission(user,PERMISSIONS.COMPANY_FINANCES_EDIT)
  const canCategories=hasPermission(user,PERMISSIONS.COMPANY_FINANCES_CATEGORIES)
  const [dateRange,setDateRange]=useState('this_month')
  const [from,setFrom]=useState(()=>getFinancePresetRange('this_month',today()).from)
  const [to,setTo]=useState(()=>getFinancePresetRange('this_month',today()).to)
  const [tab,setTab]=useState('transactions')
  const [page,setPage]=useState(1)
  const [details,setDetails]=useState(null)
  const [exporting,setExporting]=useState(false)
  const [exportKind,setExportKind]=useState('all')
  const [exportSource,setExportSource]=useState('all')
  const [exportCategory,setExportCategory]=useState('all')
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  const [formMode,setFormMode]=useState(null)
  const [entry,setEntry]=useState({kind:'expense',amount:'',transaction_date:today(),category_id:'',description:'',notes:''})
  const [categoryName,setCategoryName]=useState('')
  const [categoryKind,setCategoryKind]=useState('expense')
  const [renamingCategory,setRenamingCategory]=useState(null)
  const [newCategoryName,setNewCategoryName]=useState('')
  const [voidId,setVoidId]=useState(null)
  const [voidReason,setVoidReason]=useState('')
  const finance=useQuery({queryKey:['company-finances',from,to,page],queryFn:()=>useFetch(`/company-finances/overview?${new URLSearchParams({from,to,page:String(page)})}`),enabled:!!user&&Boolean(from&&to)&&from<=to})
  const categories=useQuery({queryKey:['company-finance-categories'],queryFn:()=>useFetch('/company-finances/categories'),enabled:!!user})
  const data=finance.data?.data
  const list=categories.data?.data||[]
  const activeCategories=useMemo(()=>list.filter(c=>c.kind===entry.kind&&Number(c.is_active)===1&&!Number(c.protected)),[list,entry.kind])
  const refresh=()=>{queryClient.invalidateQueries({queryKey:['company-finances']});queryClient.invalidateQueries({queryKey:['company-finance-categories']})}
  const mutation=useMutation({mutationFn:({path,body,method})=>method==='PUT'?useFetchPut(path,body,{confirmationHandled:'compact'}):useFetchPost(path,body,{confirmationHandled:'compact'}),onSuccess:()=>{setError('');setFormMode(null);setVoidId(null);refresh()},onError:e=>setError(e.message||'Unable to save. Please check your entries.')})
  const changeEntry=(prop,value)=>setEntry(old=>({...old,[prop]:value}))
  const saveEntry=(e)=>{e.preventDefault();mutation.mutate({path:`/company-finances/transactions/${entry.id}`,body:entry,method:'PUT'})}
  const editing=(record)=>{const matched=list.find(c=>c.name===record.category&&c.kind===record.kind);setEntry({id:Number(record.reference.split(':')[1]),kind:record.kind,amount:String(record.amount),transaction_date:record.txn_date,category_id:matched?.id||'',description:record.title,notes:record.notes||''});setFormMode('edit');setError('')}
  const handleCategory=(e)=>{e.preventDefault();mutation.mutate({path:'/company-finances/categories',body:{name:categoryName,kind:categoryKind}});setCategoryName('')}
  const exportFile=async()=>{
    if(!data?.configured || exporting || !from || !to || from>to) return
    setExporting(true)
    setError('')
    setNotice('')
    try {
      // Every export reloads the complete filtered date range; page 1 never limits the file.
      const exportTo=to>today()?today():to
      const params=new URLSearchParams({from,to:exportTo})
      params.set('kind',exportKind)
      params.set('source',exportSource)
      params.set('category',exportCategory)
      params.set('format','csv')
      params.set('profile','transfer')
      const result=await useFetchBlob(`/company-finances/transactions/export?${params}`,{redirectOnUnavailable:false})
      const url=URL.createObjectURL(result.blob)
      const anchor=document.createElement('a')
      anchor.href=url
      anchor.download=`DCP-Company-Finances-${from}-to-${exportTo}-finance.csv`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      setNotice('Finance CSV downloaded. Upload the original file in Finance → Imports. Edited files will be rejected.')
    }catch(e){setError(e.message||'Unable to export transactions. Please try again.')}
    finally{setExporting(false)}
  }
  const exportCategories=useMemo(()=>['all',...new Set([
    ...list.map(c=>c.name),
    'Salary','Property Collections','Commissions','Refunds',
  ])].sort((a,b)=>a==='all'?-1:b==='all'?1:a.localeCompare(b)),[list])

  const pageInfo=data?.page_size?data:{page:1,page_size:100,total_pages:1,range_start:0,range_end:0,total_records:0}
  const changeDate=(setter,value)=>{setPage(1);setter(value)}
  const changeRange=(value)=>{
    setDateRange(value)
    setPage(1)
    if(value==='custom') return // Keep displayed dates as a starting point for editing.
    const next=getFinancePresetRange(value,today())
    if(next){setFrom(next.from);setTo(next.to)}
  }
  const isCustomRange=dateRange==='custom'
  return <main className="mx-auto max-w-7xl space-y-5 pb-10">
    <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
      <div><p className="text-xs font-bold uppercase tracking-wider text-blue-600">D&C Prime Realty</p><h1 className="text-2xl font-black text-slate-950">Company Finances</h1><p className="mt-1 text-sm text-slate-600">Money received, money spent, and the remaining balance. No bank connection needed.</p></div>

    </header>
    {error?<StatusAlert type="error" message={error}/>:null}
    {notice?<StatusAlert type="success" message={notice} onClose={()=>setNotice('')}/>:null}
    {finance.isError?<StatusAlert type="error" message={finance.error?.message||'Unable to load finances.'}/>:null}
    <Card>
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="flex items-center gap-2 text-sm font-black text-slate-950"><FiCalendar /> Report Date Filter</p>
          <p className="mt-1 text-sm font-semibold text-slate-500">Preset ranges cover complete calendar months. Custom lets you choose exact start and end dates.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3 xl:min-w-[620px]">
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">Range</span>
            <select aria-label="Date range" value={dateRange} onChange={e=>changeRange(e.target.value)} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50">
              {financeRangeOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">From Date</span>
            <input aria-label="From date" type="date" value={from} max={isCustomRange?(to||undefined):undefined} onChange={e=>changeDate(setFrom,e.target.value)} disabled={!isCustomRange} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"/>
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">To Date</span>
            <input aria-label="To date" type="date" value={to} min={isCustomRange?(from||undefined):undefined} onChange={e=>changeDate(setTo,e.target.value)} disabled={!isCustomRange} className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"/>
          </label>
        </div>
      </div>
      {!from||!to?<p className="mt-3 text-sm font-semibold text-red-700">Choose both From and To dates.</p>:null}
      {from&&to&&from>to?<p className="mt-3 text-sm font-semibold text-red-700">From date cannot be after To date.</p>:null}
    </Card>
    {finance.isLoading?<StatusAlert type="loading" message="Loading transactions…"/>:null}
    {data?<>
      <div className="grid gap-3 sm:grid-cols-3"><Card className="sm:col-span-3 lg:col-span-1"><p className="text-sm font-semibold text-slate-500">Available Balance</p><p className="mt-1 text-3xl font-black text-slate-900">{data.balance_verified?php(data.available_balance):'Needs Review'}</p><p className="mt-2 text-xs text-slate-500">As of {to} · Calculated from ₱0.00 using recorded transactions.</p>{!data.balance_verified?<p className="mt-1 text-xs font-bold text-amber-700">Some source records need reconciliation.</p>:null}</Card><Card><p className="text-sm font-semibold text-slate-500">Money In</p><p className="mt-1 text-2xl font-black text-emerald-700">{php(data.money_in)}</p><p className="mt-2 text-xs text-slate-500">For selected dates</p></Card><Card><p className="text-sm font-semibold text-slate-500">Money Out</p><p className="mt-1 text-2xl font-black text-rose-700">{php(data.money_out)}</p><p className="mt-2 text-xs text-slate-500">For selected dates</p></Card></div>

      <Card className="border-blue-200 bg-blue-50/30">
        <h2 className="text-base font-black text-slate-900">Where does the money come from?</h2>
        <p className="mt-1 text-sm text-slate-600">The balance starts at ₱0.00. Recorded collections and income add money; paid expenses subtract it.</p>
        <div className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
          <div><span className="text-slate-500">Property Collections</span><p className="font-bold">{php(data.sources?.property_collections)}</p></div>
          <div><span className="text-slate-500">Commissions & Network</span><p className="font-bold">{php(Number(data.sources?.commissions_paid||0)+Number(data.sources?.network_payouts||0))}</p></div>
          <div><span className="text-slate-500">Other Income</span><p className="font-bold">{php(data.sources?.other_income)}</p></div>
        </div>
      </Card>
      {(data.warnings||[]).length?<Card className="border-amber-300 bg-amber-50"><h3 className="flex items-center gap-2 text-sm font-black text-amber-950"><FiAlertTriangle/> Balance needs checking</h3>{data.warnings.map(w=><p className="mt-2 text-sm text-amber-900" key={w}>• {w}</p>)}<p className="mt-2 text-xs text-amber-700">Check the listed source transactions before relying on this balance.</p></Card>:null}
      {tab==='transactions'?<div className="mb-3 grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1"><span className="text-xs font-semibold text-slate-600">Export type</span><select aria-label="Export transaction type" value={exportKind} onChange={e=>setExportKind(e.target.value)} className={field}><option value="all">All income and expenses</option><option value="income">Income only</option><option value="expense">Expenses only</option></select></label>
        <label className="grid gap-1"><span className="text-xs font-semibold text-slate-600">Export source</span><select aria-label="Export source" value={exportSource} onChange={e=>setExportSource(e.target.value)} className={field}>{['all','manual','property','salary','commission','commission_archive','network_payout','refund'].map(s=><option key={s} value={s}>{s==='all'?'All sources':s.replaceAll('_',' ')}</option>)}</select></label>
        <label className="grid gap-1"><span className="text-xs font-semibold text-slate-600">Export category</span><select aria-label="Export category" value={exportCategory} onChange={e=>setExportCategory(e.target.value)} className={field}>{exportCategories.map(c=><option key={c} value={c}>{c==='all'?'All categories':c}</option>)}</select></label>
      </div>:null}
      <div className="flex flex-wrap items-center gap-2"><div className="flex-1"/>{tab==='transactions'?<>
        <button onClick={exportFile} disabled={exporting || !data.total_records || !data.transfer_export_ready} className={`${btn} border border-slate-300 bg-white text-slate-700`} title="Upload this file in Finance → Imports. Maximum 500 payments per file."><FiDownload/> {exporting?'Preparing CSV…':'Export to Finance (CSV)'}</button>
      </>:null}{['transactions','categories'].map(t=><button key={t} onClick={()=>{setTab(t);setError('')}} className={`${btn} ${tab===t?'bg-slate-900 text-white':'bg-slate-100 text-slate-600'}`}>{t==='transactions'?'Transactions':'Categories'}</button>)}</div>
      {tab==='transactions' && !data.balance_verified?<p className="mt-2 text-xs font-semibold text-amber-700">Finance transfer files are unavailable while reconciliation warnings remain.</p>:null}
      {tab==='transactions'?<Card>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-black text-slate-950">Transactions <span className="text-sm font-semibold text-slate-500">({pageInfo.total_records.toLocaleString('en-PH')} total)</span></h2>
          <span className="text-xs font-semibold text-slate-500">100 per page</span>
        </div>
        <p className="mt-1 text-xs text-slate-500">Newest recorded transactions first. Automatic entries are read-only; correct them in their original module. Dates filter by payment date.</p>
        <div className="mt-4 overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full min-w-[860px] border-collapse text-left text-sm">
            <thead className="bg-slate-50 text-xs font-black uppercase tracking-wide text-slate-600">
              <tr>
                <th scope="col" className="px-3 py-3">Name</th>
                <th scope="col" className="px-3 py-3">Type</th>
                <th scope="col" className="px-3 py-3">Category</th>
                <th scope="col" className="px-3 py-3">Entry</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3">Date & Time</th>
                <th scope="col" className="whitespace-nowrap px-3 py-3 text-right">Amount</th>
                <th scope="col" className="px-3 py-3 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!(data.transactions||[]).length?<tr><td colSpan={7} className="px-3 py-10 text-center text-sm text-slate-500">No transactions for these dates.</td></tr>:
              data.transactions.map(tx=><tr key={tx.reference} className="hover:bg-slate-50/80">
                <td className="max-w-[240px] px-3 py-3 font-semibold text-slate-900"><span className="block break-words">{tx.title}</span></td>
                <td className="px-3 py-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${tx.kind==='income'?'bg-emerald-50 text-emerald-700':'bg-rose-50 text-rose-700'}`}>{tx.kind==='income'?'Income':'Expense'}</span></td>
                <td className="px-3 py-3 text-slate-700">{tx.category}</td>
                <td className="px-3 py-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${tx.source==='manual'?'bg-blue-50 text-blue-700':'bg-slate-100 text-slate-700'}`}>{tx.source==='manual'?'Manual':'Automatic'}</span></td>
                <td className="whitespace-nowrap px-3 py-3 tabular-nums text-slate-600">{tx.recorded_at || <><span>{tx.txn_date}</span><span className="block text-xs text-amber-700">Time not recorded</span></>}</td>
                <td className={`whitespace-nowrap px-3 py-3 text-right font-black tabular-nums ${tx.kind==='income'?'text-emerald-700':'text-rose-700'}`}>{tx.kind==='income'?'+':'−'}{php(tx.amount)}</td>
                <td className="px-3 py-3 text-center">
                  <div className="flex items-center justify-center gap-1">
                    <button type="button" aria-haspopup="dialog" aria-label={`Details for ${tx.title}`} onClick={()=>setDetails(tx)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-50"><FiEye aria-hidden="true" /> Details</button>
                    {canEdit && tx.source==='manual'?<>
                      <button type="button" title="Edit transaction" aria-label={`Edit ${tx.title}`} onClick={()=>editing(tx)} className="rounded-lg p-2 text-blue-700 hover:bg-blue-50"><FiEdit2/></button>
                      <button type="button" title="Void transaction" aria-label={`Void ${tx.title}`} onClick={()=>{setVoidId(Number(tx.reference.split(':')[1]));setError('')}} className="rounded-lg p-2 text-red-700 hover:bg-red-50"><FiTrash2/></button>
                    </>:null}
                  </div>
                </td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <p className="text-xs font-semibold text-slate-600">Showing {pageInfo.range_start.toLocaleString('en-PH')}–{pageInfo.range_end.toLocaleString('en-PH')} of {pageInfo.total_records.toLocaleString('en-PH')} records</p>
          <nav aria-label="Transaction pages" className="flex items-center gap-2">
            <button type="button" disabled={pageInfo.page<=1 || finance.isFetching} onClick={()=>setPage(Math.max(1,pageInfo.page-1))} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Previous</button>
            <span className="whitespace-nowrap px-2 text-xs font-bold text-slate-700">Page {pageInfo.page} of {pageInfo.total_pages}</span>
            <button type="button" disabled={pageInfo.page>=pageInfo.total_pages || finance.isFetching} onClick={()=>setPage(pageInfo.page+1)} className={`${btn} border border-slate-300 bg-white text-slate-700`}>Next</button>
          </nav>
        </div>
      </Card>:<Card><h2 className="text-lg font-black text-slate-900">Income & Expense Categories</h2><p className="mt-1 text-sm text-slate-500">Archive unused categories instead of deleting transaction history.</p>{canCategories?<form onSubmit={handleCategory} className="mt-4 flex flex-wrap gap-2"><select value={categoryKind} onChange={e=>setCategoryKind(e.target.value)} className={`${field} sm:w-40`}><option value="expense">Expense</option><option value="income">Income</option></select><input required minLength={2} maxLength={90} placeholder="Category name" value={categoryName} onChange={e=>setCategoryName(e.target.value)} className={`${field} flex-1`}/><button disabled={mutation.isPending} className={`${btn} bg-blue-600 text-white`}><FiTag/> Add Category</button></form>:null}<div className="mt-4 grid gap-2 sm:grid-cols-2">{list.map(cat=><div key={cat.id} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2"><div className="min-w-0 flex-1"><p className="text-sm font-semibold">{cat.name}</p><p className="text-xs text-slate-500">{cat.kind==='income'?'Income':'Expense'}{!Number(cat.is_active)?' · Archived':''}{Number(cat.protected)?' · Automatic':''}</p></div>{canCategories&&!Number(cat.protected)?(renamingCategory===cat.id?<div className="flex flex-wrap gap-1"><input autoFocus aria-label="New category name" className={`${field} !w-36`} value={newCategoryName} onChange={e=>setNewCategoryName(e.target.value)}/><button className={`${btn} !px-2 bg-blue-600 text-white`} disabled={newCategoryName.trim().length<2} onClick={()=>{mutation.mutate({path:`/company-finances/categories/${cat.id}`,method:'PUT',body:{name:newCategoryName}});setRenamingCategory(null)}}>Save</button><button className={`${btn} !px-2 bg-slate-100`} onClick={()=>setRenamingCategory(null)}>Cancel</button></div>:<><button className={`${btn} !px-2 text-blue-700`} onClick={()=>{setRenamingCategory(cat.id);setNewCategoryName(cat.name)}} aria-label={`Rename ${cat.name}`}><FiEdit2/></button><button className={`${btn} !px-2 text-slate-600`} onClick={()=>mutation.mutate({path:`/company-finances/categories/${cat.id}`,method:'PUT',body:{is_active:!Number(cat.is_active)}})}>{Number(cat.is_active)?'Archive':'Restore'}</button></>):null}</div>)}</div></Card>}
    </>:null}
    {details ? <TransactionDetails transaction={details} user={user} onClose={() => setDetails(null)} /> : null}
    {formMode?<div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-3" role="dialog" aria-modal="true"><form onSubmit={saveEntry} className="max-h-[92vh] w-full max-w-lg space-y-4 overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl"><h2 className="text-xl font-black">{formMode==='edit'?(entry.kind==='income'?'Edit Income':'Edit Expense'):entry.kind==='income'?'Add Income':'Add Expense'}</h2>{error?<p className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{error}</p>:null}<label className="block"><Label>Amount (₱) *</Label><input className={field} required type="number" min="0.01" step="0.01" value={entry.amount} onChange={e=>changeEntry('amount',e.target.value)}/></label><label className="block"><Label>Category *</Label><select required className={field} value={entry.category_id} onChange={e=>changeEntry('category_id',e.target.value)}><option value="">Choose category</option>{activeCategories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label className="block"><Label>Date *</Label><input required type="date" max={today()} className={field} value={entry.transaction_date} onChange={e=>changeEntry('transaction_date',e.target.value)}/></label><label className="block"><Label>What is it for? *</Label><input className={field} required maxLength={240} value={entry.description} onChange={e=>changeEntry('description',e.target.value)} placeholder="e.g. Office electricity bill"/></label><label className="block"><Label>Notes (optional)</Label><textarea rows={2} maxLength={1000} className={field} value={entry.notes} onChange={e=>changeEntry('notes',e.target.value)}/></label><div className="flex justify-end gap-2"><button type="button" className={`${btn} bg-slate-100 text-slate-700`} onClick={()=>{setFormMode(null);setError('')}}>Cancel</button><button disabled={mutation.isPending} className={`${btn} bg-blue-600 text-white`}>{mutation.isPending?'Saving…':'Save'}</button></div></form></div>:null}
    {voidId?<div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 p-4" role="dialog" aria-modal="true"><div className="w-full max-w-md space-y-4 rounded-2xl bg-white p-5"><h2 className="text-lg font-black">Void this transaction?</h2><p className="text-sm text-slate-600">The record will remain in audit history, but will no longer count toward totals.</p><label className="block"><Label>Reason *</Label><textarea className={field} required minLength={5} maxLength={500} value={voidReason} onChange={e=>setVoidReason(e.target.value)} placeholder="Why is this transaction incorrect?"/></label><div className="flex justify-end gap-2"><button onClick={()=>setVoidId(null)} className={`${btn} bg-slate-100`}>Cancel</button><button disabled={voidReason.trim().length<5||mutation.isPending} onClick={()=>mutation.mutate({path:`/company-finances/transactions/${voidId}/void`,body:{reason:voidReason}})} className={`${btn} bg-red-600 text-white`}>Void Transaction</button></div></div></div>:null}
  </main>
}



