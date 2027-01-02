import RecentUnitRecords from '../../components/Reports/RecentUnitRecords'
import PerformanceLeaderboard from '../../components/Reports/PerformanceLeaderboard'
import SalesAnalytics from '../../components/Reports/SalesAnalytics'
import { applyContractSalesToTrend, grossSalesWithFees } from '../../utils/reportPerformance'
import { useEffect, useId, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import useCurrentUser from '../../utils/useCurrentUser'
import { hasPermission, PERMISSIONS } from '../../config/permissions'
import { useQuery } from '@tanstack/react-query'
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import {
  FiActivity,
  FiAlertTriangle,
  FiGrid,
  FiInfo,
  FiLayers,
  FiMapPin,
  FiTrendingDown,
  FiTrendingUp,
  FiUsers,
} from 'react-icons/fi'
import PageHeader from '../../components/Shared/PageHeader'
import StatusAlert from '../../components/Shared/StatusAlert'
import { useFetch } from '../../utils/useFetch'

const money = (value) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2 }).format(Number(value || 0))
const compactMoney = (value) => new Intl.NumberFormat('en-PH', { notation: 'compact', maximumFractionDigits: 1 }).format(Number(value || 0))
const number = (value) => new Intl.NumberFormat('en-PH').format(Number(value || 0))

const chartColors = {
  blue: '#2563eb',
  green: '#059669',
  amber: '#d97706',
  red: '#dc2626',
  indigo: '#4f46e5',
  slate: '#475569',
  violet: '#7c3aed',
}

const dateRangeOptions = [
  { value: 'this_month', label: 'This Month' },
  { value: 'last_month', label: 'Last Month' },
  { value: '2_months', label: '2 Months' },
  { value: '3_months', label: '3 Months' },
  { value: '6_months', label: '6 Months' },
  { value: '12_months', label: '12 Months' },
  { value: 'custom', label: 'Custom' },
]

const padDatePart = (value) => String(value).padStart(2, '0')
const toDateInput = (date) => `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`

const parseDateInput = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

const exceedsTwelveMonths = (fromDate, toDate) => {
  const from = parseDateInput(fromDate)
  const to = parseDateInput(toDate)
  if (!from || !to || from > to) return false
  const maximumEnd = new Date(from.getFullYear() + 1, from.getMonth(), from.getDate())
  maximumEnd.setDate(maximumEnd.getDate() - 1)
  return to > maximumEnd
}

const resolvePresetDateRange = (range, today = new Date()) => {
  let start
  let end

  if (range === 'last_month') {
    start = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    end = new Date(today.getFullYear(), today.getMonth(), 0)
  } else {
    const monthCount = Number.parseInt(String(range).match(/^(\d+)_months$/)?.[1] || '1', 10)
    start = new Date(today.getFullYear(), today.getMonth() - Math.max(monthCount - 1, 0), 1)
    end = new Date(today.getFullYear(), today.getMonth() + 1, 0)
  }

  return { from: toDateInput(start), to: toDateInput(end) }
}

const defaultDateRange = () => resolvePresetDateRange('this_month')

const shortLabel = (value = '', max = 18) => {
  const text = String(value || '-')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const isMoneyChartKey = (dataKey = '') => {
  const key = String(dataKey || '')

  if (/count|entries|units|clients|projects|listings|collections/i.test(key)) {
    return false
  }

  return /totalSales|pendingSales|salesAmount|collected|discount|settled|inventory|commission|released|eligible|remaining|value|amount|gross|net/i.test(key)
}

const ChartTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null

  const title = label || payload[0]?.name || ''

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      {title ? <p className="font-black text-slate-900">{title}</p> : null}
      <div className="mt-2 grid gap-1.5">
        {payload.map((item, index) => {
          const isPeso = isMoneyChartKey(item.dataKey)
          const markerColor = item.color || item.fill || item.stroke || item.payload?.color || item.payload?.fill || item.payload?.payload?.color || '#94a3b8'
          return (
            <div key={`${item.dataKey}-${index}`} className="flex items-center gap-2 font-semibold text-slate-600">
              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: markerColor }} />
              <span>{item.name}: <span className="font-black text-slate-950">{isPeso ? money(item.value) : number(item.value)}</span></span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const ChartCard = ({ title, description, children, footer }) => (
  <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
    <div>
      <h2 className="text-lg font-black text-slate-950">{title}</h2>
      {description ? <p className="mt-1 text-sm font-semibold text-slate-500">{description}</p> : null}
    </div>
    <div className="mt-5 h-72">{children}</div>
    {footer ? <p className="mt-3 text-xs font-semibold text-slate-500">{footer}</p> : null}
  </div>
)

const EmptyChart = ({ message = 'No chart data yet.' }) => (
  <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 text-sm font-semibold text-slate-500">
    {message}
  </div>
)

const DateRangeFilter = ({ range, onRangeChange, dateFrom, setDateFrom, dateTo, setDateTo, isFetching }) => {
  const isCustom = range === 'custom'

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="text-sm font-black text-slate-950">Graph Date Filter</p>
          <p className="mt-1 text-sm font-semibold text-slate-500">
            Presets cover complete calendar months. Custom accepts exact dates. Financial cards and trend charts use the selected range.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 xl:min-w-[620px]">
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">Range</span>
            <select value={range} onChange={(event) => onRangeChange(event.target.value)} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50">
              {dateRangeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>

          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">From date</span>
            <input type="date" value={dateFrom} max={isCustom ? dateTo || undefined : undefined} onChange={(event) => setDateFrom(event.target.value)} disabled={!isCustom} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500" />
          </label>

          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">To date</span>
            <input type="date" value={dateTo} min={isCustom ? dateFrom || undefined : undefined} onChange={(event) => setDateTo(event.target.value)} disabled={!isCustom} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500" />
          </label>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs font-bold text-slate-500">
        {isFetching ? <span className="text-blue-700">Updating report data...</span> : null}
      </div>
    </section>
  )
}

const SnapshotCard = ({ label, formula, helper, className, icon: Icon, children }) => {
  const helpId = useId()
  const [openFrom, setOpenFrom] = useState(null)

  useEffect(() => {
    if (!openFrom) return
    const dismiss = event => {
      if (event.key === 'Escape') setOpenFrom(null)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [openFrom])

  return (
    <div
      className={`relative rounded-3xl border p-5 shadow-sm ${className}`}
      onPointerEnter={event => {
        if (event.pointerType !== 'touch') setOpenFrom(current => current || 'hover')
      }}
      onPointerLeave={() => setOpenFrom(current => current === 'hover' ? null : current)}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">{label}</p>
          {children}
        </div>
        <button
          type="button"
          aria-label={`About ${label}`}
          aria-describedby={helpId}
          aria-expanded={Boolean(openFrom)}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) setOpenFrom('focus')
          }}
          onBlur={() => setOpenFrom(null)}
          onClick={() => setOpenFrom(current => current === 'tap' ? null : 'tap')}
          className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/80 text-current shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <Icon aria-hidden="true" className="h-5 w-5" />
          <FiInfo aria-hidden="true" className="absolute bottom-1 right-1 h-3 w-3" />
        </button>
      </div>
      <div id={helpId} role="tooltip" hidden={!openFrom} className="absolute inset-x-0 top-full z-20 pt-1">
        <div className="rounded-xl bg-slate-900 px-4 py-3 text-xs leading-relaxed text-white shadow-lg">
          {formula ? <p className="font-black">Formula: {formula}</p> : null}
          {helper ? <p className={formula ? 'mt-1' : undefined}>{helper}</p> : null}
        </div>
      </div>
    </div>
  )
}

const MetricCard = ({ label, value, formula, helper, secondary, tone = 'slate', icon }) => {
  const tones = {
    slate: 'bg-white text-slate-950 border-slate-200',
    blue: 'bg-blue-50 text-blue-700 border-blue-100',
    green: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    red: 'bg-red-50 text-red-700 border-red-100',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-100',
  }

  return (
    <SnapshotCard label={label} formula={formula} helper={helper} className={tones[tone] || tones.slate} icon={icon}>
      <p className="mt-3 break-words text-2xl font-black">{value}</p>
      {secondary ? <p className="mt-1 text-xs font-bold text-slate-600">{secondary}</p> : null}
    </SnapshotCard>
  )
}

const PenaltySummaryCard = ({ paid, outstanding, isLoading = false }) => (
  <SnapshotCard label="Penalty Summary" helper="Penalties on current buyer accounts reserved in the selected period." className="border-red-100 bg-red-50 text-red-700" icon={FiAlertTriangle}>
    <div className="mt-4 grid grid-cols-2 overflow-hidden rounded-2xl border border-red-100 bg-white/80">
      <div className="min-w-0 p-3">
        <p className="text-[8px] font-black uppercase tracking-wide text-emerald-700">Paid Penalties</p>
        <p className="mt-1 break-words text-[8px] font-black text-emerald-700">{isLoading ? '...' : money(paid)}</p>
      </div>
      <div className="min-w-0 border-l border-red-100 p-3">
        <p className="text-[8px] font-black uppercase tracking-wide text-red-700">Outstanding Penalties</p>
        <p className="mt-1 break-words text-[8px] font-black text-red-700">{isLoading ? '...' : money(outstanding)}</p>
      </div>
    </div>
  </SnapshotCard>
)

const SectionHeader = ({ title, description }) => (
  <div>
    <h2 className="text-lg font-black text-slate-950">{title}</h2>
    {description ? <p className="mt-1 text-sm font-semibold text-slate-500">{description}</p> : null}
  </div>
)

const InfoMetric = ({ label, value, helper }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
    <p className="text-xs font-black uppercase tracking-wide text-slate-500">{label}</p>
    <p className="mt-2 text-xl font-black text-slate-950">{value}</p>
    {helper ? <p className="mt-1 text-xs font-semibold text-slate-500">{helper}</p> : null}
  </div>
)

const Reports = () => {
  const { projectSlug } = useParams()

  const [alert, setAlert] = useState(null)
  const [dateRange, setDateRange] = useState('this_month')
  const [dateFrom, setDateFrom] = useState(() => defaultDateRange().from)
  const [dateTo, setDateTo] = useState(() => defaultDateRange().to)
  const { data: currentUser } = useCurrentUser()
  const canOpenAccount = hasPermission(currentUser?.user, PERMISSIONS.LOT_LISTING_PROFILE_VIEW)
  const canOpenHistory = hasPermission(currentUser?.user, PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW)
  const hasInvalidDateRange = dateRange === 'custom' && (!dateFrom || !dateTo || dateFrom > dateTo)
  const canLoadDateRange = !hasInvalidDateRange

  const handleRangeChange = (value) => {
    setDateRange(value)
    if (value !== 'custom') {
      const nextRange = resolvePresetDateRange(value)
      setDateFrom(nextRange.from)
      setDateTo(nextRange.to)
    }
  }

  const dashboardQuery = useMemo(() => {
    const params = new URLSearchParams({ range: dateRange, from: dateFrom, to: dateTo })
    return params.toString()
  }, [dateRange, dateFrom, dateTo])

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: ['lot-dashboard', projectSlug, dashboardQuery],
    queryFn: () => useFetch(`/projects/lot-projects/${projectSlug}/dashboard?${dashboardQuery}`),
    enabled: Boolean(projectSlug) && canLoadDateRange,
  })

  const project = data?.data?.project || {}
  const analytics = useQuery({
    queryKey: ['lot-sales-analytics', projectSlug, dashboardQuery],
    queryFn: () => useFetch(`/projects/lot-projects/${projectSlug}/sales-analytics?${dashboardQuery}`),
    enabled: Boolean(projectSlug) && canLoadDateRange,
  })
  const reportSales = analytics.data?.data
  const salesTrend = applyContractSalesToTrend(data?.data?.salesTrend, reportSales)
  const stats = data?.data?.stats || {}
  const salesValue = value => analytics.isLoading ? '…' : reportSales ? money(value) : 'Unavailable'



  const primarySnapshotStats = [
    { label: 'Total Gross Sales', value: isLoading ? '...' : money(stats.totalGrossSales ?? grossSalesWithFees(reportSales?.total)), formula: 'Base Selling Price + Legal / Misc. Fees', helper: 'Contracted sales in the selected period, before discounts and cancellations.', tone: 'blue', icon: FiTrendingUp },
    { label: 'Cash Collected', value: isLoading ? '...' : money(stats.totalCashCollected ?? stats.totalCollected), formula: 'Verified payments', helper: 'Includes payments received from buyers who later cancelled.', tone: 'green', icon: FiActivity },
    { label: 'Net Cash Collectibles', value: isLoading ? '...' : money(stats.netCashCollectibles), formula: 'Current gross collectibles less earned downpayment discounts', helper: `${money(stats.grossCashCollectibles ?? stats.cashCollectibles)} gross collectibles less ${money(stats.currentCollectiblesDiscount)} earned discount.`, tone: 'amber', icon: FiGrid },
    { label: 'Total Number of Reservations', value: isLoading ? '...' : number(stats.reservationCount), formula: 'Reservations by original date', helper: 'Reservation count includes finalized cancellations.', secondary: `Units sold ${analytics.isLoading ? '…' : reportSales ? number(reportSales.total.units) : 'unavailable'}`, tone: 'indigo', icon: FiUsers },
    { label: 'Total Net Sales', value: salesValue(reportSales?.total?.net), formula: 'Saved Net Selling Price', helper: 'After sale discounts and before legal / misc. fees.', tone: 'slate', icon: FiLayers },
  ]

  const cancellationSnapshotStats = [
    { label: 'Pending Cancellations', value: isLoading ? '...' : `${number(stats.pendingCancellation)} · ${money(stats.pendingCancellationValue)}`, formula: 'Current pending-cancellation units and TCP', helper: 'Operational cases still awaiting a final cancellation decision.', tone: 'amber', icon: FiAlertTriangle },
    { label: 'Finalized Cancellations', value: isLoading ? '...' : `${number(stats.cancelledCount)} · ${money(stats.cancelledValue)}`, formula: 'Cancellation events and value in the selected range', helper: 'Historical cancellation activity, separate from current inventory status.', tone: 'slate', icon: FiTrendingDown },
    { label: 'Refunded Amount', value: isLoading ? '...' : money(stats.totalRefundedAmount), formula: 'Sum of refunded cancellation settlements', helper: 'Cash returned to cancelled buyers in the selected range.', tone: 'blue', icon: FiTrendingDown },
    { label: 'Discontinued Amount', value: isLoading ? '...' : money(stats.totalDiscontinuedAmount), formula: 'Cancellation cash collected − refunded amount', helper: 'Cancelled-buyer cash retained by the company in the selected range.', tone: 'amber', icon: FiActivity },
  ]

  const commissionChartData = [
    { label: 'Gross Commission', value: Number(stats.totalCommission || 0), color: chartColors.blue },
    { label: 'Eligible to Release', value: Number(stats.eligibleCommission || 0), color: chartColors.violet },
    { label: 'Released', value: Number(stats.releasedCommission || 0), color: chartColors.green },
    { label: 'Net Remaining', value: Number(stats.netRemainingCommission || 0), color: chartColors.red },
    { label: 'Forfeited on Cancellation', value: Number(stats.forfeitedCommission || 0), color: chartColors.amber },
  ]

  const inventoryChartData = [
    { label: 'Listed', value: Number(stats.listedLotValue || 0), color: chartColors.slate },
    { label: 'Available', value: Number(stats.availableLotValue || 0), color: chartColors.green },
    { label: 'Sold', value: Number(stats.soldLotValue || 0), color: chartColors.indigo },
  ]

  const groupChartData = (reportSales?.networks || []).slice(0, 8).map(row => ({
    name: row.label,
    netSales: row.net,
    salesCount: row.transactions,
  }))

  return (
    <main className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <PageHeader title={`${project.lot_project_name || project.name || 'Lot Project'} Reports`} description="Project sales, collections, commissions, inventory, unit activity, and reporting." icon={FiMapPin} />
      </section>

      {alert ? <StatusAlert type={alert.type} message={alert.message} onClose={alert.type === 'loading' ? undefined : () => setAlert(null)} /> : null}
      {isLoading ? <StatusAlert type="loading" message="Loading project reports..." /> : null}
      {!isLoading && isFetching ? <StatusAlert type="info" message="Refreshing report data..." /> : null}
      {isError ? <StatusAlert type="error" message={error?.message || 'Failed to load project reports.'} /> : null}

      <DateRangeFilter
        range={dateRange}
        onRangeChange={handleRangeChange}
        dateFrom={dateFrom}
        setDateFrom={setDateFrom}
        dateTo={dateTo}
        setDateTo={setDateTo}
        isFetching={isFetching}
      />

      {hasInvalidDateRange ? <StatusAlert type="error" message="The From date must be earlier than or equal to the To date." /> : null}

      <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <SectionHeader title="Business Snapshot" description="Main numbers to check first." />

        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
          {primarySnapshotStats.slice(0, 2).map((item) => <MetricCard key={item.label} {...item} />)}
          <PenaltySummaryCard paid={stats.totalPenaltyPaid} outstanding={stats.totalPenaltyOutstanding} isLoading={isLoading} />
          {primarySnapshotStats.slice(2).map((item) => <MetricCard key={item.label} {...item} />)}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {cancellationSnapshotStats.map((item) => <MetricCard key={item.label} {...item} />)}
        </div>
      </section>

      {canLoadDateRange ? <SalesAnalytics data={analytics.data?.data} isLoading={analytics.isLoading} error={analytics.error} /> : null}

      <section className="grid gap-6 grid-cols-1">
        <PerformanceLeaderboard
          sellers={data?.data?.performanceRankings?.sellerPerformance || []}
          networks={data?.data?.performanceRankings?.groupPerformance || []}
          salesAnalytics={analytics.data?.data}
          scope="project"
        />

        <RecentUnitRecords
          rows={data?.data?.recentUnits}
          projectSlug={projectSlug}
          canOpenAccount={canOpenAccount}
          canOpenHistory={canOpenHistory}
          isLoading={isLoading}
          unavailable={isError || !canLoadDateRange}
        />
      </section>

      <section className="grid gap-6 grid-cols-1">
        <ChartCard title="Network Sales Comparison" description="Net sales after sale discounts and before legal / misc. fees, with sales counts by network.">
          {groupChartData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={groupChartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="name" tickFormatter={value => shortLabel(value, 18)} tick={{ fontSize: 11 }} />
                <YAxis yAxisId="money" tickFormatter={compactMoney} tick={{ fontSize: 11 }} />
                <YAxis yAxisId="count" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip content={<ChartTooltip />} />
                <Legend />
                <Bar yAxisId="money" dataKey="netSales" name="Net Sales" fill={chartColors.indigo} radius={[8, 8, 0, 0]} />
                <Line yAxisId="count" type="monotone" dataKey="salesCount" name="Sales Count" stroke={chartColors.amber} strokeWidth={3} dot />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <EmptyChart message={analytics.isLoading ? 'Loading network sales…' : analytics.isError ? 'Network sales could not be loaded.' : 'No network sales in the selected period.'} />}
        </ChartCard>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Sales and Settlement Trend" description="Outstanding value is the balance at the end of each period, including earlier contracts and payments.">
          {salesTrend.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={salesTrend} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={18} />
                <YAxis yAxisId="money" tickFormatter={compactMoney} tick={{ fontSize: 11 }} />
                <Tooltip content={<ChartTooltip />} />
                <Legend />
                <Area yAxisId="money" type="monotone" dataKey="totalGrossSales" name="Gross Sales" stroke={chartColors.blue} fill={chartColors.blue} fillOpacity={0.12} strokeWidth={3} />
                <Line yAxisId="money" type="monotone" dataKey="totalNetSales" name="Net Sales" stroke="#7e22ce" strokeWidth={3} dot={false} />
                <Line yAxisId="money" type="monotone" dataKey="collected" name="Cash Collected" stroke={chartColors.green} strokeWidth={3} dot={false} />
                <Line yAxisId="money" type="monotone" dataKey="discountApplied" name="Earned Downpayment Discount" stroke={chartColors.amber} strokeWidth={3} dot={false} />
                <Line yAxisId="money" type="monotone" dataKey="settledValue" name="Settled Value" stroke={chartColors.indigo} strokeWidth={3} dot={false} />
                <Line yAxisId="money" type="monotone" dataKey="outstandingValue" name="Outstanding Value" stroke={chartColors.red} strokeWidth={3} dot={false} />
                <Line yAxisId="money" type="monotone" dataKey="payableCommission" name="Payable Commission" stroke={chartColors.violet} strokeWidth={3} dot={false} />
              </ComposedChart>
            </ResponsiveContainer>
          ) : <EmptyChart />}
        </ChartCard>

        <ChartCard title="Commission Comparison" description="Net remaining includes eligible amounts awaiting release.">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart layout="vertical" data={commissionChartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal={false} />
              <XAxis type="number" tickFormatter={compactMoney} tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="label" width={140} tick={{ fontSize: 11 }} />
              <Tooltip content={<ChartTooltip />} />
              <Bar dataKey="value" name="Amount" radius={[0, 8, 8, 0]}>
                {commissionChartData.map((item) => <Cell key={item.label} fill={item.color} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </section>

      <section>
        <ChartCard title="Inventory Value Comparison" description="Column chart for listed, available, and sold lot value.">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={inventoryChartData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 12 }} />
              <YAxis tickFormatter={compactMoney} tick={{ fontSize: 11 }} />
              <Tooltip content={<ChartTooltip />} />
              <Bar dataKey="value" name="Amount" radius={[8, 8, 0, 0]}>
                {inventoryChartData.map((item) => <Cell key={item.label} fill={item.color} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

      </section>



    </main>
  )
}

export default Reports




