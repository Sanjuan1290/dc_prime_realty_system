import PerformanceLeaderboard from '../../components/Reports/PerformanceLeaderboard'
import SalesAnalytics from '../../components/Reports/SalesAnalytics'
import RecentUnitRecords from '../../components/Reports/RecentUnitRecords'
import { applyContractSalesToTrend, grossSalesWithFees } from '../../utils/reportPerformance'
import { includeUnrankedSellers, mergePerformance } from '../../utils/reportPerformance'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueries, useQuery } from '@tanstack/react-query'
import {
  Area,
  Bar,
  BarChart,
  Cell,
  CartesianGrid,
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
  FiArrowRight,
  FiCalendar,
  FiCheckCircle,
  FiDownload,
  FiGrid,
  FiLayers,
  FiMapPin,
  FiTrendingDown,
  FiTrendingUp,
  FiUsers,
  FiX,
} from 'react-icons/fi'
import PageHeader from '../../components/Shared/PageHeader'
import StatusAlert from '../../components/Shared/StatusAlert'
import { useFetch, useFetchPost } from '../../utils/useFetch'
import useCurrentUser from '../../utils/useCurrentUser'
import { PERMISSIONS, hasPermission } from '../../config/permissions'

const money = (value) => new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  minimumFractionDigits: 2,
}).format(Number(value || 0))
const compactMoney = (value) => new Intl.NumberFormat('en-PH', {
  notation: 'compact',
  maximumFractionDigits: 1,
}).format(Number(value || 0))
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


const projectScopeOptions = [
  { value: 'lot', label: 'Lot Projects' },
]

const getProjectType = (project = {}, fallback = 'lot') => {
  const type = String(project.project_type || project.type || fallback).toLowerCase()
  return type === 'house_lot' || type === 'house-and-lot' || type === 'house_and_lot'
    ? 'house_lot'
    : 'lot'
}

const padDatePart = (value) => String(value).padStart(2, '0')
const toDateInput = (date) => `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`

const parseDateInput = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)

  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) return null

  return date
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

  return {
    from: toDateInput(start),
    to: toDateInput(end),
  }
}

const defaultDateRange = () => resolvePresetDateRange('this_month')

const inclusiveDaySpan = (fromDate, toDate) => {
  const from = parseDateInput(fromDate)
  const to = parseDateInput(toDate)
  if (!from || !to || from > to) return 0

  const fromUtc = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())
  const toUtc = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate())
  return Math.floor((toUtc - fromUtc) / 86400000) + 1
}

const exceedsTwelveMonths = (fromDate, toDate) => {
  const from = parseDateInput(fromDate)
  const to = parseDateInput(toDate)
  if (!from || !to || from > to) return false

  const maximumEnd = new Date(from.getFullYear() + 1, from.getMonth(), from.getDate())
  maximumEnd.setDate(maximumEnd.getDate() - 1)
  return to > maximumEnd
}
const shortLabel = (value = '', max = 18) => {
  const text = String(value || '-')
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const isMoneyChartKey = (dataKey = '') => {
  const key = String(dataKey || '')
  if (/count|entries|units|clients|projects|listings|collections|reservations/i.test(key)) return false
  return /sales|collected|collectibles|discount|inventory|commission|released|eligible|remaining|value|amount|gross|net/i.test(key)
}

const ChartTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null
  const title = label || payload[0]?.payload?.project || payload[0]?.name || ''

  return (
    <div className="min-w-[185px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      {title ? <p className="font-black text-slate-900">{title}</p> : null}
      <div className="mt-2 grid gap-1.5">
        {payload.map((item, index) => {
          const markerColor = item.color || item.fill || item.stroke || item.payload?.fill || '#94a3b8'
          return (
            <div key={`${item.dataKey}-${index}`} className="flex items-center gap-2 font-semibold text-slate-600">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-sm"
                style={{ backgroundColor: markerColor }}
              />
              <span>
                {item.name}: <span className="font-black text-slate-950">{isMoneyChartKey(item.dataKey) ? money(item.value) : number(item.value)}</span>
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

const ChartCard = ({ title, description, children }) => (
  <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="text-lg font-black text-slate-950">{title}</h2>
    {description ? <p className="mt-1 text-sm font-semibold text-slate-500">{description}</p> : null}
    <div className="mt-5 h-72">{children}</div>
  </div>
)

const EmptyChart = ({ message = 'No chart data for this date range.' }) => (
  <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 text-center text-sm font-semibold text-slate-500">
    {message}
  </div>
)

const MetricCard = ({ label, value, formula, helper, icon: Icon, tone = 'blue' }) => {
  const tones = {
    blue: 'bg-blue-50 text-blue-700 border-blue-100',
    green: 'bg-emerald-50 text-emerald-700 border-emerald-100',
    amber: 'bg-amber-50 text-amber-700 border-amber-100',
    slate: 'bg-white text-slate-950 border-slate-200',
    indigo: 'bg-indigo-50 text-indigo-700 border-indigo-100',
    red: 'bg-red-50 text-red-700 border-red-100',
  }

  return (
    <div className={`rounded-3xl border p-5 shadow-sm ${tones[tone] || tones.blue}`}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">{label}</p>
          <p className="mt-3 break-words text-2xl font-black">{value}</p>
          {formula ? <p className="mt-2 text-xs font-black text-slate-700">Formula: {formula}</p> : null}
          {helper ? <p className="mt-1 text-xs font-semibold text-slate-500">{helper}</p> : null}
        </div>
        {Icon ? <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/80 shadow-sm"><Icon className="h-5 w-5" /></div> : null}
      </div>
    </div>
  )
}

const PenaltySummaryCard = ({ paid, outstanding, format }) => (
  <div className="rounded-3xl border border-red-100 bg-red-50 p-5 shadow-sm">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-black uppercase tracking-[0.16em] text-slate-500">Penalty Summary</p>
        <div className="mt-4 grid grid-cols-2 overflow-hidden rounded-2xl border border-red-100 bg-white/80">
          <div className="min-w-0 p-3">
            <p className="text-[8px] font-black uppercase tracking-wide text-emerald-700">Paid Penalties</p>
            <p className="mt-1 break-words text-[8px] font-black text-emerald-700">{format(paid)}</p>
          </div>
          <div className="min-w-0 border-l border-red-100 p-3">
            <p className="text-[8px] font-black uppercase tracking-wide text-red-700">Outstanding Penalties</p>
            <p className="mt-1 break-words text-[8px] font-black text-red-700">{format(outstanding)}</p>
          </div>
        </div>
        <p className="mt-2 text-xs font-semibold text-slate-500">For the selected reservation accounts.</p>
      </div>
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/80 text-red-700 shadow-sm">
        <FiAlertTriangle className="h-5 w-5" />
      </div>
    </div>
  </div>
)

const DateRangeFilter = ({
  range,
  onRangeChange,
  fromDate,
  onFromDateChange,
  toDate,
  onToDateChange,
  isFetching,
  isSystemAdmin,
  isSuperAdmin,
  daySpan,
}) => {
  const isCustom = range === 'custom'

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div>
          <p className="flex items-center gap-2 text-sm font-black text-slate-950"><FiCalendar /> Report Date Filter</p>
          <p className="mt-1 text-sm font-semibold text-slate-500">
            Preset ranges cover complete calendar months. Custom lets you choose exact start and end dates.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-3 xl:min-w-[620px]">
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">Range</span>
            <select value={range} onChange={(event) => onRangeChange(event.target.value)} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50">
              {dateRangeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">From date</span>
            <input type="date" value={fromDate} max={isCustom ? toDate || undefined : undefined} onChange={(event) => onFromDateChange(event.target.value)} disabled={!isCustom} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500" />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">To date</span>
            <input type="date" value={toDate} min={isCustom ? fromDate || undefined : undefined} onChange={(event) => onToDateChange(event.target.value)} disabled={!isCustom} className="h-11 rounded-xl border border-slate-300 bg-white px-3 text-sm font-black text-slate-700 outline-none focus:border-blue-400 focus:ring-4 focus:ring-blue-50 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500" />
          </label>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3 t  ext-xs font-bold text-slate-500">
        <span>{isSystemAdmin || isSuperAdmin ? 'Administrators may load longer custom ranges after confirmation.' : 'Select a supported date range.'}</span>
        {daySpan > 0 ? <span className="rounded-full bg-slate-100 px-2.5 py-1">Selected: {number(daySpan)} day{daySpan === 1 ? '' : 's'}</span> : null}
        {isFetching ? <span className="text-blue-700">Updating report data...</span> : null}
      </div>
    </section>
  )
}

const mergeCompanyTrend = (projectReports = []) => {
  const byPeriod = new Map()
  projectReports.forEach((project) => {
    ;(project.salesTrend || []).forEach((item) => {
      const current = byPeriod.get(item.period) || {
        period: item.period,
        label: item.label,
        reservations: 0,
        totalGrossSales: 0,
        cashCollected: 0,
        netCashCollectibles: 0,
        totalNetSales: 0,
      }
      current.reservations += Number(item.saleCount || 0)
      current.totalGrossSales += Number(item.totalGrossSales ?? item.totalSales ?? 0)
      current.cashCollected += Number(item.collected || 0)
      current.netCashCollectibles += Number(item.netCashCollectibles || 0)
      current.totalNetSales += Number(item.totalNetSales ?? item.netSales ?? 0)
      byPeriod.set(item.period, current)
    })
  })
  return [...byPeriod.values()].sort((a, b) => String(a.period).localeCompare(String(b.period)))
}

const mergeCancellationTrend = (projectReports = []) => {
  const byPeriod = new Map()
  projectReports.forEach((project) => {
    ;(project.cancellationTrend || []).forEach((item) => {
      const current = byPeriod.get(item.period) || {
        period: item.period,
        label: item.label,
        cancellationCount: 0,
        cancellationAmount: 0,
      }
      current.cancellationCount += Number(item.cancellationCount || 0)
      current.cancellationAmount += Number(item.cancellationAmount || 0)
      byPeriod.set(item.period, current)
    })
  })
  return [...byPeriod.values()].sort((a, b) => String(a.period).localeCompare(String(b.period)))
}

const Reports = () => {
  const [dateRange, setDateRange] = useState('this_month')
  const [fromDate, setFromDate] = useState(() => defaultDateRange().from)
  const [toDate, setToDate] = useState(() => defaultDateRange().to)
  const [approvedLongRangeKey, setApprovedLongRangeKey] = useState('')
  const [projectScope, setProjectScope] = useState('lot')
  const [exportAlert, setExportAlert] = useState(null)
  const [isExporting, setIsExporting] = useState(false)
  const [showExportModal, setShowExportModal] = useState(false)
  const { data: currentUserData } = useCurrentUser()
  const currentUser = currentUserData?.user || {}
  const canExport = hasPermission(currentUser, PERMISSIONS.SYSTEM_REPORTS_EXPORT)
  const canOpenAccount = hasPermission(currentUser, PERMISSIONS.LOT_LISTING_PROFILE_VIEW)
  const canOpenHistory = hasPermission(currentUser, PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW)
  const canViewCompanyFinances = hasPermission(currentUser, PERMISSIONS.COMPANY_FINANCES_VIEW)
  const role = currentUser.role || 'super_admin'
  const isSystemAdmin = role === 'system_admin'
  const isSuperAdmin = role === 'super_admin'
  const roleBasePath = `/portal/${role}`
  const houseLotEnabled = import.meta.env.VITE_FEATURE_HOUSE_LOT === 'true'
  const projectsPath = projectScope === 'lot'
    ? `${roleBasePath}/lot-projects`
    : projectScope === 'house_lot'
      ? `${roleBasePath}/house-lot-projects`
      : `${roleBasePath}/projects`
  const selectedDaySpan = inclusiveDaySpan(fromDate, toDate)
  const hasInvalidOrder = selectedDaySpan <= 0
  const isLongerThanTwelveMonths = exceedsTwelveMonths(fromDate, toDate)
  const longRangeKey = `${fromDate}:${toDate}`
  const administratorNeedsConfirmation = (isSuperAdmin || isSystemAdmin) && dateRange === 'custom' && isLongerThanTwelveMonths && approvedLongRangeKey !== longRangeKey
  const canLoadRange = !hasInvalidOrder && !administratorNeedsConfirmation
  const financeQuery = useQuery({
    queryKey: ['company-finances',fromDate,toDate],
    queryFn: () => useFetch(`/company-finances/overview?${new URLSearchParams({from:fromDate,to:toDate})}`, { redirectOnUnavailable: false }),
    enabled: canViewCompanyFinances && canLoadRange,
  })

  const resetApproval = () => setApprovedLongRangeKey('')

  const handleRangeChange = (value) => {
    setDateRange(value)
    resetApproval()

    if (value !== 'custom') {
      const nextRange = resolvePresetDateRange(value)
      setFromDate(nextRange.from)
      setToDate(nextRange.to)
    }
  }

  const handleCancelLongRange = () => {
    const fallbackRange = '3_months'
    const fallbackDates = resolvePresetDateRange(fallbackRange)

    setDateRange(fallbackRange)
    setFromDate(fallbackDates.from)
    setToDate(fallbackDates.to)
    resetApproval()
  }

  const dashboardQuery = useMemo(() => {
    const params = new URLSearchParams({
      range: dateRange,
      from: fromDate,
      to: toDate,
    })
    return params.toString()
  }, [dateRange, fromDate, toDate])

  const shouldLoadLotProjects = projectScope !== 'house_lot'
  const shouldLoadHouseLotProjects = projectScope !== 'lot' && houseLotEnabled
  const analytics = useQuery({
    queryKey: ['system-sales-analytics', dashboardQuery],
    queryFn: () => useFetch(`/projects/reports/sales-analytics?${dashboardQuery}`, { redirectOnUnavailable: false }),
    enabled: shouldLoadLotProjects && canLoadRange,
  })

  const lotProjectsQuery = useQuery({
    queryKey: ['system-dashboard-lot-projects'],
    queryFn: () => useFetch('/projects/lot-projects', { redirectOnUnavailable: false }),
    enabled: shouldLoadLotProjects,
  })

  const houseLotProjectsQuery = useQuery({
    queryKey: ['system-dashboard-house-lot-projects'],
    queryFn: () => useFetch('/projects/house-lot-projects', { redirectOnUnavailable: false }),
    enabled: shouldLoadHouseLotProjects,
  })

  const selectedProjects = useMemo(() => {
    const lotProjects = shouldLoadLotProjects
      ? (lotProjectsQuery.data?.data || []).map((project) => ({
          ...project,
          projectType: getProjectType(project, 'lot'),
          dashboardBasePath: '/projects/lot-projects',
        }))
      : []

    const houseLotProjects = shouldLoadHouseLotProjects
      ? (houseLotProjectsQuery.data?.data || []).map((project) => ({
          ...project,
          projectType: getProjectType(project, 'house_lot'),
          dashboardBasePath: '/projects/house-lot-projects',
        }))
      : []

    return [...lotProjects, ...houseLotProjects]
  }, [
    houseLotProjectsQuery.data,
    lotProjectsQuery.data,
    shouldLoadHouseLotProjects,
    shouldLoadLotProjects,
  ])

  const dashboards = useQueries({
    queries: selectedProjects.map((project) => {
      const slug = project.slug || project.lot_project_slug || project.house_lot_project_slug
      return {
        queryKey: ['system-dashboard-project-stats', project.projectType, slug, dashboardQuery],
        queryFn: () => useFetch(`${project.dashboardBasePath}/${encodeURIComponent(slug)}/dashboard?${dashboardQuery}`, { redirectOnUnavailable: false }),
        enabled: canLoadRange,
      }
    }),
  })
  const isDashboardsLoading = dashboards.some(query => query.isLoading)
  const isDashboardsFetching = dashboards.some(query => query.isFetching)
  const failedDashboards = canLoadRange ? selectedProjects.flatMap((project, index) =>
    dashboards[index].isError ? [{ project, query: dashboards[index] }] : []
  ) : []

  const projectReports = useMemo(() => canLoadRange ? selectedProjects.flatMap((project, index) => {
    const dashboard = dashboards[index].data?.data
    if (!dashboard) return []
    const payload = dashboard.project || project
    return [{
      id: payload.id || payload.lot_project_id || project.id || project.lot_project_id,
      slug: project.slug || project.lot_project_slug || project.house_lot_project_slug,
      name: payload.name || payload.lot_project_name || payload.house_lot_project_name || project.name || project.lot_project_name || project.house_lot_project_name || 'Project',
      projectType: project.projectType,
      stats: dashboard.stats || {},
      salesTrend: dashboard.salesTrend || [],
      cancellationTrend: dashboard.cancellationTrend || [],
      recentUnits: dashboard.recentUnits || [],
      sellerPerformance: dashboard.performanceRankings?.sellerPerformance || [],
      groupPerformance: dashboard.performanceRankings?.groupPerformance || [],
    }]
  }) : [], [canLoadRange, dashboards, selectedProjects])
  const lotReports = projectReports.filter((report) => report.projectType === 'lot')
  const recentUnits = lotReports.flatMap((report) => report.recentUnits
    .filter((row) => row.hasClientAccount)
    .map((row) => ({ ...row, projectName: report.name, projectSlug: report.slug })))
    .sort((left, right) => String(right.activityAt || '').localeCompare(String(left.activityAt || '')))
  const recentUnitsUnavailable = !canLoadRange || (!lotReports.length && (lotProjectsQuery.isError ||
    failedDashboards.some(({ project }) => project.projectType === 'lot')))

  const summary = useMemo(() => projectReports.reduce((total, report) => {
    const stats = report.stats || {}
    total.totalGrossSales += Number(stats.totalGrossSales ?? stats.totalSales ?? 0)
    total.cashCollected += Number(stats.totalCashCollected ?? stats.totalCollected ?? 0)
    total.grossCashCollectibles += Number(stats.grossCashCollectibles ?? stats.cashCollectibles ?? 0)
    total.discountApplied += Number(stats.discountApplied || 0)
    total.currentCollectiblesDiscount += Number(stats.currentCollectiblesDiscount || 0)
    total.netCashCollectibles += Number(stats.netCashCollectibles || 0)
    total.penaltyAccumulated += Number(stats.totalPenaltyAccumulated || 0)
    total.penaltyPaid += Number(stats.totalPenaltyPaid || 0)
    total.penaltyOutstanding += Number(stats.totalPenaltyOutstanding || 0)
    total.reservationCount += Number(stats.reservationCount || 0)
    total.totalNetSales += Number(stats.totalNetSales || 0)
    total.cancelledCount += Number(stats.cancelledCount || 0)
    total.cancelledValue += Number(stats.cancelledValue || 0)
    total.totalRefundedAmount += Number(stats.totalRefundedAmount || 0)
    total.totalDiscontinuedAmount += Number(stats.totalDiscontinuedAmount || 0)
    total.totalCommission += Number(stats.totalCommission || 0)
    total.eligibleCommission += Number(stats.eligibleCommission || 0)
    total.releasedCommission += Number(stats.releasedCommission || 0)
    total.netRemainingCommission += Number(stats.netRemainingCommission || 0)
    total.forfeitedCommission += Number(stats.forfeitedCommission || 0)
    total.listedInventory += Number(stats.listedLotValue || 0)
    total.availableInventory += Number(stats.availableLotValue || 0)
    total.soldInventory += Number(stats.soldLotValue || 0)
    total.pendingCancellationValue += Number(stats.pendingCancellationValue || 0)
    total.pendingCancellationCount += Number(stats.pendingCancellation || 0)
    return total
  }, {
    totalGrossSales: 0,
    cashCollected: 0,
    grossCashCollectibles: 0,
    discountApplied: 0,
    currentCollectiblesDiscount: 0,
    netCashCollectibles: 0,
    penaltyAccumulated: 0,
    penaltyPaid: 0,
    penaltyOutstanding: 0,
    reservationCount: 0,
    totalNetSales: 0,
    cancelledCount: 0,
    cancelledValue: 0,
    totalRefundedAmount: 0,
    totalDiscontinuedAmount: 0,
    totalCommission: 0,
    eligibleCommission: 0,
    releasedCommission: 0,
    netRemainingCommission: 0,
    forfeitedCommission: 0,
    listedInventory: 0,
    availableInventory: 0,
    soldInventory: 0,
    pendingCancellationValue: 0,
    pendingCancellationCount: 0,
  }), [projectReports])

  const sellerRosterQuery = useQuery({
    queryKey: ['system-reports-accredited-seller-roster'],
    queryFn: () => useFetch('/projects/reports/seller-roster', { redirectOnUnavailable: false }),
    enabled: shouldLoadLotProjects,
  })
  const crossProjectSellers = useMemo(() => includeUnrankedSellers(
    mergePerformance(projectReports, 'sellerPerformance'),
    shouldLoadLotProjects ? (sellerRosterQuery.data?.data || []) : [],
  ), [projectReports, shouldLoadLotProjects, sellerRosterQuery.data])
  const crossProjectNetworks = useMemo(() => mergePerformance(projectReports, 'groupPerformance'), [projectReports])
  const reportSales = analytics.data?.data
  const salesValue = value => analytics.isLoading ? '…' : reportSales ? money(value) : 'Unavailable'
  const companySalesTrend = useMemo(() => {
    const trend = mergeCompanyTrend(projectReports)
    return shouldLoadLotProjects ? applyContractSalesToTrend(trend, reportSales) : trend
  }, [projectReports, reportSales, shouldLoadLotProjects])
  const salesByProject = new Map(reportSales?.projects.map(project => [Number(project.id), project]))
  const cancellationTrend = useMemo(() => mergeCancellationTrend(projectReports), [projectReports])
  const projectSalesChart = projectReports.map((report) => ({
    project: shortLabel(report.name),
    totalGrossSales: report.projectType === 'lot'
      ? (report.stats?.totalGrossSales ?? (reportSales ? grossSalesWithFees(salesByProject.get(Number(report.id))) : null))
      : Number(report.stats?.totalGrossSales ?? report.stats?.totalSales ?? 0),
    cashCollected: Number(report.stats?.totalCashCollected || 0),
    discountApplied: Number(report.stats?.discountApplied || 0),
    netCashCollectibles: Number(report.stats?.netCashCollectibles || 0),
  }))
  const projectReservationChart = projectReports.map((report) => ({
    project: shortLabel(report.name),
    reservations: Number(report.stats?.reservationCount || 0),
    cancellations: Number(report.stats?.cancelledCount || 0),
    paymentEntries: report.salesTrend.reduce((sum, item) => sum + Number(item.collectionCount || 0), 0),
  }))
  const projectInventoryChart = projectReports.map((report) => ({
    project: shortLabel(report.name),
    listedInventory: Number(report.stats?.listedLotValue || 0),
    availableInventory: Number(report.stats?.availableLotValue || 0),
    soldInventory: Number(report.stats?.soldLotValue || 0),
    pendingCancellationValue: Number(report.stats?.pendingCancellationValue || 0),
    cancelledInventoryValue: Number(report.stats?.cancelledInventoryValue || 0),
  }))
  const projectDueChart = projectReports.map((report) => ({
    project: shortLabel(report.name),
    dueSoon: Number(report.stats?.dueSoonCount || 0),
    overdue: Number(report.stats?.overdueCount || 0),
  }))
  const commissionChartData = [
    { label: 'Gross Commission', value: Number(summary.totalCommission || 0), color: chartColors.blue },
    { label: 'Eligible to Release', value: Number(summary.eligibleCommission || 0), color: chartColors.violet },
    { label: 'Released', value: Number(summary.releasedCommission || 0), color: chartColors.green },
    { label: 'Net Remaining', value: Number(summary.netRemainingCommission || 0), color: chartColors.red },
    { label: 'Forfeited on Cancellation', value: Number(summary.forfeitedCommission || 0), color: chartColors.amber },
  ]
  const isProjectsLoading = (shouldLoadLotProjects && lotProjectsQuery.isLoading)
    || (shouldLoadHouseLotProjects && houseLotProjectsQuery.isLoading)
  const isProjectsError = (shouldLoadLotProjects && lotProjectsQuery.isError)
    || (shouldLoadHouseLotProjects && houseLotProjectsQuery.isError)
  const projectsError = lotProjectsQuery.error || houseLotProjectsQuery.error
  const isLoading = isProjectsLoading || (canLoadRange && isDashboardsLoading)
  const dashboardsUnavailable = !canLoadRange || (!projectReports.length && (isProjectsError || failedDashboards.length > 0))
  const dashboardValue = value => isLoading && !projectReports.length ? '…' : dashboardsUnavailable ? 'Unavailable' : value
  const dashboardMoney = value => dashboardValue(money(value))
  const finance = financeQuery.data?.data
  const selectedScopeLabel = projectScopeOptions.find((option) => option.value === projectScope)?.label || 'All Projects'

  const handleExportPdf = async () => {
    if (!canExport || !canLoadRange || isExporting) return

    const printWindow = window.open('about:blank', '_blank')
    if (printWindow) printWindow.opener = null

    setIsExporting(true)
    setExportAlert({ type: 'loading', message: 'Preparing report PDF...' })

    try {
      const filename = `DC-Prime-Management-Summary_${fromDate}_to_${toDate}.pdf`
      await useFetchPost('/projects/reports/export-audit', {
        from: fromDate,
        to: toDate,
        filename,
      }, { confirmationHandled: 'technical' })

      const params = new URLSearchParams({
        range: dateRange,
        from: fromDate,
        to: toDate,
        projectScope,
      })
      const printUrl = `/portal/reports/print?${params.toString()}`

      if (printWindow) printWindow.location.replace(printUrl)
      else window.open(printUrl, '_blank', 'noopener,noreferrer')

      setShowExportModal(false)
      setExportAlert({ type: 'success', message: 'Management Summary PDF opened in a print-ready view.' })
    } catch (error) {
      try { printWindow?.close() } catch {}
      setExportAlert({ type: 'error', message: error?.message || 'Unable to prepare the report PDF.' })
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <main className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <PageHeader title="Reports" description="Company sales, reservations, cancellations, inventory, collections, and performance reporting." icon={FiLayers} />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="grid gap-1 sm:min-w-56">
            <span className="text-xs font-black uppercase tracking-wide text-slate-500">Project type</span>
            <select
              value={projectScope}
              onChange={(event) => setProjectScope(event.target.value)}
              className="h-11 rounded-xl border border-slate-200 bg-white px-3 text-sm font-black text-slate-700 shadow-sm outline-none transition focus:border-blue-400 focus:ring-4 focus:ring-blue-50"
            >
              {projectScopeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>

          {canExport ? (
            <button type="button" onClick={() => setShowExportModal(true)} disabled={!canLoadRange || isExporting || selectedProjects.length === 0} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-black text-white shadow-sm hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
              <FiDownload /> Export PDF
            </button>
          ) : null}
        </div>
      </div>

      {isProjectsLoading ? <StatusAlert type="loading" message="Loading system dashboard..." /> : null}
      {isProjectsError ? <StatusAlert type="error" message={`Failed to load a project list. ${projectsError?.message || ''}${projectsError?.requestId ? ` Request ID ${projectsError.requestId}.` : ''}`} /> : null}
      {projectScope === 'house_lot' && !houseLotEnabled ? <StatusAlert type="info" message="House & Lot project reporting is not active yet." /> : null}
      {isDashboardsLoading && projectReports.length > 0 ? <p role="status" className="text-sm text-slate-600">Loading remaining project totals…</p> : null}
      {failedDashboards.length > 0 && (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950" aria-label="Project report errors">
          <p role="status" className="font-bold">{projectReports.length ? 'Project dashboard totals are based on available data.' : 'Project dashboard totals are unavailable.'}</p>
          <ul className="mt-2 space-y-2">
            {failedDashboards.map(({ project, query }) => {
              const name = project.name || project.lot_project_name || project.house_lot_project_name || project.slug
              return (
                <li key={`${project.projectType}:${project.slug || name}`} className="flex flex-wrap items-center justify-between gap-2">
                  <span><strong>{name}</strong> · {query.error?.message || 'Failed to load.'}{query.error?.requestId && ` Request ID ${query.error.requestId}.`}</span>
                  <button type="button" onClick={() => query.refetch()} disabled={query.isFetching} aria-label={`Retry ${name}`} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-bold disabled:opacity-50">Retry</button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {exportAlert ? <StatusAlert type={exportAlert.type} message={exportAlert.message} onClose={exportAlert.type === 'loading' ? undefined : () => setExportAlert(null)} /> : null}

      <DateRangeFilter
        range={dateRange}
        onRangeChange={handleRangeChange}
        fromDate={fromDate}
        onFromDateChange={(value) => { setFromDate(value); resetApproval() }}
        toDate={toDate}
        onToDateChange={(value) => { setToDate(value); resetApproval() }}
        isFetching={isDashboardsFetching}
        isSystemAdmin={isSystemAdmin}
        isSuperAdmin={isSuperAdmin}
        daySpan={selectedDaySpan}
      />

      {canViewCompanyFinances ? (
        <section className="mb-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Company cash summary">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div><h2 className="text-lg font-black text-slate-900">Company Cash Summary</h2><p className="text-sm text-slate-500">Actual received and paid money from the company finance tracker.</p></div><Link to={`${roleBasePath}/company-finances`} className="text-sm font-bold text-blue-700 hover:underline">Open Company Finances</Link></div>
          {!canLoadRange ? <p className="text-sm text-slate-500">Company cash will load when the selected dates are applied.</p> : financeQuery.isError ? <p className="text-sm font-semibold text-amber-700">Company cash summary unavailable. {financeQuery.error?.message}{financeQuery.error?.requestId && ` Request ID ${financeQuery.error.requestId}.`}</p> : !finance ? <p className="text-sm text-slate-500">Loading company cash…</p> : <>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-xl bg-slate-50 p-4"><p className="text-sm text-slate-500">Money In</p><p className="mt-1 text-xl font-black text-emerald-700">{money(finance.money_in)}</p></div>
              <div className="rounded-xl bg-slate-50 p-4"><p className="text-sm text-slate-500">Money Out</p><p className="mt-1 text-xl font-black text-rose-700">{money(finance.money_out)}</p></div>
              <div className="rounded-xl bg-blue-50 p-4"><p className="text-sm text-blue-800">Available Cash</p><p className="mt-1 text-xl font-black text-blue-950">{finance.balance_verified ? money(finance.available_balance) : 'Needs Review'}</p></div>
            </div>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-600"><span>Property Collections: <strong>{money(finance.sources?.property_collections)}</strong></span><span>Commission & Network Paid: <strong>{money(Number(finance.sources?.commissions_paid||0)+Number(finance.sources?.network_payouts||0))}</strong></span><span>Property Refunds Paid <strong>{money(finance.sources?.refunds_paid)}</strong></span></div>
            <p className="mt-3 text-sm text-slate-600">Balance begins at ₱0.00 and includes recorded property payments and other income, less paid expenses. Cash Collected below is a separate sales measure.</p>
            {(finance.warnings||[]).map(w=><p key={w} className="mt-2 text-sm font-semibold text-amber-800">⚠ {w}</p>)}
          </>}
        </section>
      ) : null}

      {hasInvalidOrder ? <StatusAlert type="error" message="The From date must be earlier than or equal to the To date." /> : null}
      {administratorNeedsConfirmation ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-950 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <FiAlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
              <div><p className="font-black">Large date range</p><p className="mt-1 text-sm font-semibold">This report covers {number(selectedDaySpan)} days and may take longer to load.</p></div>
            </div>
            <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
              <button
                type="button"
                onClick={handleCancelLongRange}
                className="h-10 rounded-xl border border-amber-300 bg-white px-4 text-sm font-black text-amber-900 hover:bg-amber-100"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setApprovedLongRangeKey(longRangeKey)}
                className="h-10 rounded-xl bg-amber-600 px-4 text-sm font-black text-white hover:bg-amber-700"
              >
                Continue and load
              </button>
            </div>
          </div>
        </section>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
        <MetricCard label="Total Gross Sales" value={dashboardMoney(summary.totalGrossSales)} formula={shouldLoadLotProjects ? 'Saved Base Selling Price + Legal / Misc. Fees' : 'Saved Base Selling Price'} helper="Contracted sales in the selected period, before discounts and cancellations." icon={FiTrendingUp} tone="blue" />
        <MetricCard label="Cash Collected" value={dashboardMoney(summary.cashCollected)} formula="Verified payments dated within the selected range" helper="Includes payments received from buyers who later cancelled." icon={FiActivity} tone="green" />
        <PenaltySummaryCard paid={summary.penaltyPaid} outstanding={summary.penaltyOutstanding} format={dashboardMoney} />
        <MetricCard label="Net Cash Collectibles" value={dashboardMoney(summary.netCashCollectibles)} formula="Current gross collectibles less earned downpayment discounts" helper={dashboardsUnavailable ? null : `${money(summary.grossCashCollectibles)} gross collectibles less ${money(summary.currentCollectiblesDiscount)} earned discount.`} icon={FiGrid} tone="amber" />
        <MetricCard label="Total Number of Reservations" value={dashboardValue(number(summary.reservationCount))} formula="Reservations by original date" helper={<>
          {shouldLoadLotProjects && <span className="block font-black text-slate-700">Units sold {analytics.isLoading ? '…' : reportSales ? number(reportSales.total.units) : 'unavailable'}</span>}
          <span>Reservation count includes finalized cancellations.</span>
        </>} icon={FiUsers} tone="indigo" />
        <MetricCard label="Total Net Sales" value={shouldLoadLotProjects ? salesValue(reportSales?.total?.net) : dashboardMoney(summary.totalNetSales)} formula="Saved Net Selling Price" helper="After sale discounts and before legal / misc. fees." icon={FiLayers} tone="slate" />
      </section>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Pending Cancellations" value={dashboardValue(`${number(summary.pendingCancellationCount)} · ${money(summary.pendingCancellationValue)}`)} formula="Current pending-cancellation units and TCP" helper="Operational cases still awaiting a final cancellation decision." icon={FiAlertTriangle} tone="amber" />
        <MetricCard label="Finalized Cancellations" value={dashboardValue(`${number(summary.cancelledCount)} · ${money(summary.cancelledValue)}`)} formula="Cancellation events and value in the selected range" helper="Historical cancellation activity, separate from current inventory status." icon={FiTrendingDown} tone="slate" />
        <MetricCard label="Refunded Amount" value={dashboardMoney(summary.totalRefundedAmount)} formula="Sum of refunds paid in the selected range, by actual refund payment date" icon={FiTrendingDown} tone="blue" />
        <MetricCard label="Discontinued Amount" value={dashboardMoney(summary.totalDiscontinuedAmount)} formula="Cancellation cash collected − refunded amount" helper="Cancelled-buyer cash retained by the company across the included projects in the selected range." icon={FiActivity} tone="amber" />
      </section>

      {shouldLoadLotProjects && canLoadRange ? <SalesAnalytics company data={analytics.data?.data} isLoading={analytics.isLoading} error={analytics.error} /> : null}
      <PerformanceLeaderboard sellers={crossProjectSellers} networks={crossProjectNetworks} salesAnalytics={shouldLoadLotProjects ? analytics.data?.data : null} scope="system" rosterLoading={shouldLoadLotProjects && sellerRosterQuery.isLoading} rosterError={shouldLoadLotProjects && sellerRosterQuery.isError} />
      {shouldLoadLotProjects && (
        <RecentUnitRecords
          rows={recentUnits}
          showProject
          canOpenAccount={canOpenAccount}
          canOpenHistory={canOpenHistory}
          isLoading={!lotReports.length && isLoading}
          unavailable={recentUnitsUnavailable}
        />
      )}

      <section className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-start justify-between gap-4"><div><p className="text-sm font-black text-slate-950">{selectedScopeLabel}</p><p className="mt-2 text-3xl font-black">{number(projectReports.length)}</p><p className="mt-1 text-sm font-semibold text-slate-500">Project workspaces included in this report view.</p></div><div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><FiMapPin className="h-6 w-6" /></div></div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl bg-slate-50 p-4"><p className="text-xs font-black uppercase text-slate-500">Listed Inventory</p><p className="mt-1 font-black">{money(summary.listedInventory)}</p></div>
            <div className="rounded-2xl bg-emerald-50 p-4"><p className="text-xs font-black uppercase text-emerald-700">Available Inventory</p><p className="mt-1 font-black text-emerald-950">{money(summary.availableInventory)}</p></div>
            <div className="rounded-2xl bg-indigo-50 p-4"><p className="text-xs font-black uppercase text-indigo-700">Sold / Active Inventory</p><p className="mt-1 font-black text-indigo-950">{money(summary.soldInventory)}</p></div>
          </div>
          <Link to={projectsPath} className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-black text-white hover:bg-blue-700">Open Projects <FiArrowRight /></Link>
        </div>


        <ChartCard title="Reservations per Project" description="Reservation events, cancellations, and verified payment entries in the selected range.">
          {projectReservationChart.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={projectReservationChart} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="project" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Bar dataKey="reservations" name="Reservations" fill={chartColors.blue} radius={[8, 8, 0, 0]} /><Bar dataKey="cancellations" name="Cancellations" fill={chartColors.red} radius={[8, 8, 0, 0]} /><Bar dataKey="paymentEntries" name="Payment Entries" fill={chartColors.green} radius={[8, 8, 0, 0]} /></BarChart></ResponsiveContainer> : <EmptyChart />}
        </ChartCard>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Company Sales Trend" description="The chart uses the same gross sales, cash, net collectibles, reservations, and net sales definitions as the summary cards.">
          {companySalesTrend.length ? <ResponsiveContainer width="100%" height="100%"><ComposedChart data={companySalesTrend} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={18} /><YAxis yAxisId="money" tickFormatter={compactMoney} tick={{ fontSize: 11 }} /><YAxis yAxisId="count" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Area yAxisId="money" type="monotone" dataKey="totalGrossSales" name="Gross Sales" stroke={chartColors.blue} fill={chartColors.blue} fillOpacity={0.12} strokeWidth={3} /><Line yAxisId="money" type="monotone" dataKey="cashCollected" name="Cash Collected" stroke={chartColors.green} strokeWidth={3} dot={false} /><Line yAxisId="money" type="monotone" dataKey="netCashCollectibles" name="Cash Collectibles − Discount" stroke={chartColors.amber} strokeWidth={3} dot={false} /><Line yAxisId="money" type="monotone" dataKey="totalNetSales" name="Total Net Sales" stroke={chartColors.indigo} strokeWidth={3} dot={false} /><Line yAxisId="count" type="monotone" dataKey="reservations" name="Total Number of Reservations" stroke={chartColors.violet} strokeWidth={3} dot /></ComposedChart></ResponsiveContainer> : <EmptyChart />}
        </ChartCard>
        <ChartCard title="Sales Summary per Project" description="Gross sales, cash collected, discount, and remaining net collectibles by project.">
          {projectSalesChart.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={projectSalesChart} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="project" tick={{ fontSize: 11 }} /><YAxis tickFormatter={compactMoney} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Bar dataKey="totalGrossSales" name="Gross Sales" fill={chartColors.blue} radius={[8, 8, 0, 0]} /><Bar dataKey="cashCollected" name="Cash Collected" fill={chartColors.green} radius={[8, 8, 0, 0]} /><Bar dataKey="discountApplied" name="Discount Applied" fill={chartColors.amber} radius={[8, 8, 0, 0]} /><Bar dataKey="netCashCollectibles" name="Net Collectibles" fill={chartColors.slate} radius={[8, 8, 0, 0]} /></BarChart></ResponsiveContainer> : <EmptyChart />}
        </ChartCard>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
        <ChartCard title="Cancellation Trend" description="Finalized cancellation events and their recorded value across the selected dates.">
          {cancellationTrend.length ? <ResponsiveContainer width="100%" height="100%"><ComposedChart data={cancellationTrend} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" tick={{ fontSize: 11 }} minTickGap={18} /><YAxis yAxisId="money" tickFormatter={compactMoney} tick={{ fontSize: 11 }} /><YAxis yAxisId="count" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Bar yAxisId="count" dataKey="cancellationCount" name="Cancellations" fill={chartColors.red} radius={[8, 8, 0, 0]} /><Line yAxisId="money" type="monotone" dataKey="cancellationAmount" name="Cancelled Value" stroke={chartColors.slate} strokeWidth={3} dot /></ComposedChart></ResponsiveContainer> : <EmptyChart message="No finalized cancellations in this date range." />}
        </ChartCard>
        <ChartCard title="Unit Dues per Project" description="Current due-soon and overdue unit schedules.">
          {projectDueChart.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={projectDueChart} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="project" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Bar dataKey="dueSoon" name="Due Soon" fill={chartColors.blue} radius={[8, 8, 0, 0]} /><Bar dataKey="overdue" name="Overdue" fill={chartColors.red} radius={[8, 8, 0, 0]} /></BarChart></ResponsiveContainer> : <EmptyChart />}
        </ChartCard>
      </section>

      <section className="grid gap-6 xl:grid-cols-2">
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

        <ChartCard title="Inventory by Project" description="Current listed, available, sold, pending-cancellation, and cancelled values by project.">
          {projectInventoryChart.length ? <ResponsiveContainer width="100%" height="100%"><BarChart data={projectInventoryChart} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="project" tick={{ fontSize: 11 }} /><YAxis tickFormatter={compactMoney} tick={{ fontSize: 11 }} /><Tooltip content={<ChartTooltip />} /><Legend /><Bar dataKey="listedInventory" name="Listed" fill={chartColors.slate} radius={[8, 8, 0, 0]} /><Bar dataKey="availableInventory" name="Available" fill={chartColors.amber} radius={[8, 8, 0, 0]} /><Bar dataKey="soldInventory" name="Sold / Active" fill={chartColors.indigo} radius={[8, 8, 0, 0]} /><Bar dataKey="pendingCancellationValue" name="Pending Cancellation" fill={chartColors.violet} radius={[8, 8, 0, 0]} /><Bar dataKey="cancelledInventoryValue" name="Cancelled" fill={chartColors.red} radius={[8, 8, 0, 0]} /></BarChart></ResponsiveContainer> : <EmptyChart />}
        </ChartCard>
      </section>


      {showExportModal ? (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4" role="dialog" aria-modal="true" aria-labelledby="export-summary-title">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 p-6">
              <div>
                <p className="text-xs font-black uppercase tracking-[0.16em] text-blue-700">PDF Export</p>
                <h2 id="export-summary-title" className="mt-1 text-xl font-black text-slate-950">Export Management Summary</h2>
                <p className="mt-2 text-sm font-semibold text-slate-500">Create a concise management PDF using the report period currently selected on this page.</p>
              </div>
              <button type="button" onClick={() => setShowExportModal(false)} disabled={isExporting} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-50" aria-label="Close export dialog">
                <FiX className="h-5 w-5" />
              </button>
            </div>

            <div className="grid gap-5 p-6">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-xs font-black uppercase tracking-wide text-slate-500">Report</p>
                  <p className="mt-1 font-black text-slate-950">Management Summary</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-xs font-black uppercase tracking-wide text-slate-500">Project Scope</p>
                  <p className="mt-1 font-black text-slate-950">{selectedScopeLabel}</p>
                  <p className="mt-1 text-xs font-semibold text-slate-500">{number(selectedProjects.length)} project{selectedProjects.length === 1 ? '' : 's'} included</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:col-span-2">
                  <p className="text-xs font-black uppercase tracking-wide text-slate-500">Reporting Period</p>
                  <p className="mt-1 font-black text-slate-950">{fromDate} to {toDate}</p>
                </div>
              </div>

              <section className="rounded-2xl border border-slate-200 p-4">
                <h3 className="font-black text-slate-950">Included in the PDF</h3>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {[
                    'Executive Summary',
                    'Sales & Collections',
                    'Inventory Summary',
                    'Cancellations',
                    'Payment Status',
                    'Commission Summary',
                    'Project Summary',
                    'Summary Comparison',
                  ].map((label) => (
                    <div key={label} className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                      <FiCheckCircle className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>{label}</span>
                    </div>
                  ))}
                </div>
              </section>

              <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4 text-sm font-semibold text-blue-950">
                <p className="font-black">Summary export only</p>
                <p className="mt-1 text-blue-800">Detailed transaction records, buyer-level tables, individual unit rows, payment transactions, and seller-level records are not included.</p>
              </div>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-slate-200 p-6 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setShowExportModal(false)} disabled={isExporting} className="h-11 rounded-xl border border-slate-300 bg-white px-5 text-sm font-black text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
              <button type="button" onClick={handleExportPdf} disabled={isExporting || !canLoadRange} className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-black text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                <FiDownload className={isExporting ? 'animate-pulse' : ''} /> {isExporting ? 'Preparing PDF...' : 'Export Summary PDF'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

    </main>
  )
}

export default Reports






