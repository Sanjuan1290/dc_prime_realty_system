import Pagination from '../../../../shared/Pagination.jsx'
import { HR_FEATURE_FLAGS } from '../../config/featureFlags'
import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FiActivity, FiClock, FiDollarSign, FiDownload, FiFileText, FiPlus, FiSearch, FiSettings, FiMoreHorizontal, FiCheckCircle, FiUpload, FiRotateCcw } from 'react-icons/fi'
import PageHeader from '../../components/Shared/PageHeader'
import ActionPanelModal, { ActionPanelButton } from '../../components/Shared/ActionPanelModal'
import StatusAlert from '../../components/Shared/StatusAlert'
import GeneratePayrollModal from '../../components/System/employeeSalaryComponents/GeneratePayrollModal'
import SalaryDetailModal from '../../components/System/employeeSalaryComponents/SalaryDetailModal'
import SignedSalaryReceiptsModal from '../../components/System/employeeSalaryComponents/SignedSalaryReceiptsModal'
import FundReleaseReceiptModal from '../../components/System/employeeSalaryComponents/FundReleaseReceiptModal'
import SalaryHistoryModal from '../../components/System/employeeSalaryComponents/SalaryHistoryModal'
import PayrollSettingsModal from '../../components/System/employeeSalaryComponents/PayrollSettingsModal'
import FinanceSalaryExport from '../../components/System/employeeSalaryComponents/FinanceSalaryExport'
import PayrollReportsModal from '../../components/System/employeeSalaryComponents/PayrollReportsModal'
import { centsMoney } from '../../components/System/employeeSalaryComponents/StatutoryBreakdown'
import {
  getManilaMonth,
  formatPayrollDate,
  money,
  payrollAdditionTotal,
  payrollAllowanceTotal,
  payrollStatusLabel,
  payrollStatusTone,
} from '../../components/System/employeeSalaryComponents/payrollFormatters'
import useCurrentUser from '../../utils/useCurrentUser'
import { useFetch, useFetchPost } from '../../utils/useFetch'
import { PERMISSIONS, canOpenPayrollSettings, hasPermission } from '../../config/permissions'

const SummaryCard = ({ label, value, detail }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4">
    <p className="text-xs font-bold text-slate-600">{label}</p>
    <p className="mt-1 text-lg font-black tabular-nums text-slate-950">{value}</p>
    {detail && <p className="mt-1 text-xs text-slate-500">{detail}</p>}
  </div>
)

const EmployeeSalary = () => {
  const { data: currentUserData } = useCurrentUser()
  const queryClient = useQueryClient()
  const canGenerate = HR_FEATURE_FLAGS.writesEnabled && hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_GENERATE)
  const canRecalculate = HR_FEATURE_FLAGS.writesEnabled && hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_RECALCULATE_DRAFT)
  const canFinalize = HR_FEATURE_FLAGS.writesEnabled && hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_FINALIZE)
  const canRelease = HR_FEATURE_FLAGS.payrollRelease && hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_RELEASE)
  const canPrintReceipt = hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_RECEIPT_PRINT)
  const canExportReceipt = hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_RECEIPT_EXPORT)
  const canViewPayrollHistory = hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_HISTORY_VIEW)
  const canManagePayrollSettings = HR_FEATURE_FLAGS.writesEnabled && hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_SETTINGS_MANAGE)
  const canViewPayrollSettings = canOpenPayrollSettings(currentUserData?.user)
  const canExportPayrollSummary = hasPermission(currentUserData?.user, PERMISSIONS.PAYROLL_SUMMARY_EXPORT)

  const [month, setMonth] = useState(getManilaMonth())
  const [periodType, setPeriodType] = useState('first_half')
  const [department, setDepartment] = useState('all')
  const [payrollStatus, setPayrollStatus] = useState('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const changeFilter = (setter, value) => { setter(value); setPage(1) }
  const [showGenerate, setShowGenerate] = useState(false)
  const [payrollSettingsSection, setPayrollSettingsSection] = useState(null)
  const [showFinanceExport, setShowFinanceExport] = useState(false)
  const [showReports, setShowReports] = useState(false)
  const [selectedPayrollId, setSelectedPayrollId] = useState(null)
  const [selectedPayrollTab, setSelectedPayrollTab] = useState('salary')
  const [selectedReceiptPayrollId, setSelectedReceiptPayrollId] = useState(null)
  const [historyEmployee, setHistoryEmployee] = useState(null)
  const [signedPayroll, setSignedPayroll] = useState(null)
  const [actionsPayroll, setActionsPayroll] = useState(null)
  const [alert, setAlert] = useState(null)

  const periodQueryString = useMemo(() => new URLSearchParams({ month, period_type: periodType }).toString(), [month, periodType])
  const registerQueryString = useMemo(() => new URLSearchParams({
    month,
    period_type: periodType,
    ...(department !== 'all' ? { department } : {}),
    ...(payrollStatus !== 'all' ? { payroll_status: payrollStatus } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  }).toString(), [month, periodType, department, payrollStatus, search])

  const periodQuery = useQuery({
    queryKey: ['employee-salary', 'period', periodQueryString],
    queryFn: () => useFetch(`/employee-payroll/period-preview?${periodQueryString}`),
  })
  const registerQuery = useQuery({
    queryKey: ['employee-salary', 'register', registerQueryString],
    queryFn: () => useFetch(`/employee-payroll/drafts?${registerQueryString}`),
    keepPreviousData: true,
  })
  const departmentsQuery = useQuery({
    queryKey: ['employee-salary', 'departments', periodQueryString],
    queryFn: () => useFetch(`/employee-payroll/drafts?${periodQueryString}`),
    keepPreviousData: true,
  })

  const rows = registerQuery.data?.data || []
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)))
  const pageRows = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const period = periodQuery.data?.data || null
  const departmentRows = departmentsQuery.data?.data || []
  const departments = useMemo(() => Array.from(new Set(departmentRows.map((row) => row.department_snapshot).filter(Boolean))).sort((a, b) => a.localeCompare(b)), [departmentRows])
  const summary = registerQuery.data?.summary || {}
  const hasFilters = department !== 'all' || payrollStatus !== 'all' || Boolean(search.trim())
  const calculationValue = amount => amount == null && !summary.pendingCalculation ? 'Unavailable' : centsMoney(amount)

  const recalcMutation = useMutation({
    mutationFn: (payrollId) => useFetchPost(`/employee-payroll/drafts/${payrollId}/recalculate`, {}, { confirmationHandled: 'compact' }),
    onSuccess: (result) => {
      setAlert({ type: 'success', message: result.message || 'Draft payroll recalculated.' })
      queryClient.invalidateQueries({ queryKey: ['employee-salary'] })
    },
    onError: (error) => setAlert({ type: 'error', message: error?.message || 'Unable to recalculate Draft payroll.' }),
  })

  const openPayroll = (payrollId, tab = 'salary') => {
    setSelectedPayrollId(payrollId)
    setSelectedPayrollTab(tab)
  }

  const handleGenerated = (result) => {
    const generated = result?.data?.generated?.length || 0
    const skipped = result?.data?.skipped?.length || 0
    setAlert({
      type: skipped ? 'warning' : 'success',
      message: skipped
        ? `${generated} payroll draft(s) created. ${skipped} employee(s) need changes; see the payroll window for details.`
        : result?.message || `Draft payroll generated for ${generated} employee(s).`,
    })
  }

  return (
    <main className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <PageHeader title="Payroll" description="Start a draft for the selected cutoff, then review and finalize pay before release." icon={FiDollarSign} />
        <div className="flex flex-wrap gap-2">

          {canExportPayrollSummary ? <button type="button" onClick={() => setShowFinanceExport(true)} disabled={!period} className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"><FiDownload />Export to Finance (CSV)</button> : null}
          {canExportPayrollSummary && <button type="button" onClick={() => setShowReports(true)} className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 hover:bg-slate-50">Payroll Reports</button>}
          {canViewPayrollSettings ? <button type="button" onClick={() => setPayrollSettingsSection('general')} className="inline-flex h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-black text-slate-700 hover:bg-slate-50"><FiSettings />Payroll Settings</button> : null}
          {canGenerate ? <button type="button" onClick={() => setShowGenerate(true)} disabled={!period} className="inline-flex h-11 items-center gap-2 rounded-xl bg-blue-600 px-5 text-sm font-black text-white hover:bg-blue-700 disabled:opacity-50"><FiPlus />Create Payroll Draft</button> : null}
        </div>
      </div>

      {alert ? <StatusAlert type={alert.type} message={alert.message} onClose={() => setAlert(null)} /> : null}
      {periodQuery.isError ? <StatusAlert type="error" message={periodQuery.error?.message || 'Unable to resolve the payroll period.'} /> : null}
      {registerQuery.isError ? <StatusAlert type="error" message={registerQuery.error?.message || 'Unable to load employee salary.'} /> : null}

      <section className="rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="grid gap-3 border-b border-slate-200 p-4 sm:grid-cols-2 xl:grid-cols-5">
          <label className="block"><span className="mb-1 block text-xs font-black uppercase tracking-wide text-slate-500">Month</span><input type="month" value={month} onChange={(event) => { changeFilter(setMonth, event.target.value); setDepartment('all') }} className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold" /></label>
          <label className="block"><span className="mb-1 block text-xs font-black uppercase tracking-wide text-slate-500">Payroll Period</span><select value={periodType} onChange={(event) => { changeFilter(setPeriodType, event.target.value); setDepartment('all') }} className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"><option value="first_half">1–15</option><option value="second_half">16–End of Month</option></select></label>
          <label className="block"><span className="mb-1 block text-xs font-black uppercase tracking-wide text-slate-500">Department</span><select value={department} onChange={(event) => changeFilter(setDepartment, event.target.value)} className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"><option value="all">All Departments</option>{departments.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <label className="block"><span className="mb-1 block text-xs font-black uppercase tracking-wide text-slate-500">Payroll Status</span><select value={payrollStatus} onChange={(event) => changeFilter(setPayrollStatus, event.target.value)} className="h-10 w-full rounded-xl border border-slate-300 px-3 text-sm font-semibold"><option value="all">All Statuses</option><option value="draft">Draft</option><option value="finalized">Finalized</option><option value="corrected">Corrected</option><option value="released">Released</option><option value="cancelled">Cancelled</option></select></label>
          <label className="block"><span className="mb-1 block text-xs font-black uppercase tracking-wide text-slate-500">Search Employee</span><span className="relative block"><FiSearch className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input value={search} onChange={(event) => changeFilter(setSearch, event.target.value)} placeholder="Name, code, position..." className="h-10 w-full rounded-xl border border-slate-300 pl-10 pr-3 text-sm font-semibold" /></span></label>
        </div>

        <div className="flex flex-col gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
          <div><span className="font-black text-slate-900">{period?.periodLabel || 'Payroll period'}</span>{period?.scheduledReleaseDate ? <span className="ml-3 rounded-full bg-blue-50 px-3 py-1 text-xs font-black text-blue-700">Scheduled payday {formatPayrollDate(period.scheduledReleaseDate, { short: true })}</span> : null}</div>
          <p className="text-xs font-semibold text-slate-500">Official receipts are available after finalization.</p>
        </div>

        {registerQuery.isSuccess && summary.employeeCount > 0 && <div className="space-y-4 border-b border-slate-200 bg-slate-50/60 p-4">
          <section aria-labelledby="payroll-calculation-summary">
            <h2 id="payroll-calculation-summary" className="text-sm font-black text-slate-900">Payroll calculation</h2>
            <p className="mb-3 mt-1 text-xs text-slate-600">{hasFilters ? 'Totals reflect the current filters.' : 'Totals for the selected cutoff.'}{summary.draftCount > 0 ? ` Includes ${summary.draftCount} ${summary.draftCount === 1 ? 'draft' : 'drafts'}.` : ''}</p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <SummaryCard label="Employees in payroll" value={summary.employeeCount} />
              <SummaryCard label="Basic pay for cutoff" value={calculationValue(summary.basic)} />
              <SummaryCard label="Gross earnings" value={calculationValue(summary.gross)} detail={summary.allowances != null ? `Includes ${centsMoney(summary.allowances)} in allowances` : undefined} />
              <SummaryCard label="Employee deductions" value={calculationValue(summary.deductions)} />
              <SummaryCard label="Net pay" value={calculationValue(summary.net)} detail="Take-home pay after deductions" />
              <SummaryCard label="Employer contributions" value={calculationValue(summary.employer)} />
              <SummaryCard label="Total employer cost" value={calculationValue(summary.employerCost)} detail="Gross earnings plus employer contributions" />
            </div>
          </section>
          {summary.pendingCalculation > 0 && <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
            <p>{summary.pendingCalculation} {summary.pendingCalculation === 1 ? 'draft needs' : 'drafts need'} further calculation. Open View Salary to see what each draft needs.</p>
            {canViewPayrollSettings && <button type="button" className="font-bold underline underline-offset-2" onClick={() => setPayrollSettingsSection('statutory')}>Review Contribution and Tax Rules</button>}
          </div>}
          <section aria-labelledby="payroll-release-summary">
            <h2 id="payroll-release-summary" className="mb-3 text-sm font-black text-slate-900">Fund release</h2>
            <div className="grid gap-2 sm:grid-cols-2">
              <SummaryCard label="Ready to release" value={summary.pendingReleaseCount > 0 ? calculationValue(summary.pendingRelease) : 'None ready'} detail="Finalized or corrected payroll awaiting payment" />
              <SummaryCard label="Paid to employees" value={summary.releasedCount > 0 ? calculationValue(summary.released) : 'No payments recorded'} detail="Net pay recorded as released" />
            </div>
          </section>
        </div>}
        <div className="overflow-x-auto">
          <table className="min-w-[1320px] w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50"><tr>{['Employee', 'Position', 'Basic Pay', 'Deductions', 'OT / Additions', 'Allowances', 'Net Pay', 'Status', 'Actions'].map((head) => <th key={head} className="px-4 py-3 text-left text-xs font-black uppercase tracking-wide text-slate-500">{head}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {registerQuery.isLoading ? <tr><td colSpan={9} className="px-5 py-16 text-center font-semibold text-slate-500">Loading employee salary...</td></tr> : null}
              {registerQuery.isSuccess && !rows.length ? <tr><td colSpan={9} className="px-5 py-12 text-center">
                <p className="font-black text-slate-800">{hasFilters ? 'No payroll matches these filters' : 'No payroll records for this cutoff'}</p>
                <p className="mt-1 text-sm text-slate-600">{hasFilters ? 'Clear the filters to see all payroll records for the cutoff.' : canGenerate ? 'Use Create Payroll Draft to calculate pay from attendance and saved compensation.' : 'A payroll user with draft creation access can start this cutoff.'}</p>
              </td></tr> : null}
              {pageRows.map((row) => <tr key={row.employee_payroll_id} className="align-top hover:bg-slate-50">
                <td className="px-4 py-4"><p className="font-black text-slate-950">{row.employee_name_snapshot}</p><p className="mt-1 font-mono text-xs font-bold text-blue-700">{row.employee_code || `Employee #${row.employee_id}`}</p><p className="mt-1 text-xs font-semibold text-slate-500">{row.department_snapshot || '—'}</p></td>
                <td className="px-4 py-4 font-semibold text-slate-700">{row.position_snapshot || '—'}</td>
                <td className="px-4 py-4 font-black text-slate-950">{money(row.half_month_basic)}</td>
                <td className="px-4 py-4 font-semibold text-rose-700">{row.statutory_calculation ? centsMoney(row.statutory_calculation.totalDeductions) : row.payroll_status === 'draft' ? 'Pending Calculation' : 'Unavailable'}</td>
                <td className="px-4 py-4 font-semibold text-slate-700">{money(payrollAdditionTotal(row))}</td>
                <td className="px-4 py-4 font-semibold text-slate-700">{row.statutory_calculation ? centsMoney(row.statutory_calculation.allowances) : money(payrollAllowanceTotal(row))}</td>
                <td className="px-4 py-4 text-base font-black text-emerald-700">{row.statutory_calculation ? centsMoney(row.statutory_calculation.net) : row.payroll_status === 'draft' ? 'Pending Calculation' : row.net_fund_release == null ? 'Unavailable' : money(row.net_fund_release)}</td>
                <td className="px-4 py-4"><span className={`inline-flex rounded-full px-3 py-1 text-xs font-black ring-1 ${payrollStatusTone(row.payroll_status)}`}>{payrollStatusLabel(row.payroll_status)}</span>{row.calculation_warnings?.length ? <p className="mt-2 max-w-[220px] text-xs font-semibold leading-4 text-amber-700">{row.calculation_warnings.length} calculation warning(s)</p> : null}</td>
                <td className="px-4 py-4"><div className="flex items-center gap-2">
                  <button type="button" onClick={() => openPayroll(row.employee_payroll_id, 'salary')} className="inline-flex h-9 items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-black text-blue-700 hover:bg-blue-100"><FiFileText />View Salary</button>
                  <button type="button" onClick={() => setActionsPayroll(row)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 transition-colors motion-reduce:transition-none"><FiMoreHorizontal />Other Actions</button>
                </div></td>
              </tr>)}
            </tbody>
          </table>
        </div>
        <Pagination label="Payroll pagination" page={currentPage} pageSize={pageSize} total={rows.length} disabled={registerQuery.isFetching} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1) }} />
      </section>

      {actionsPayroll ? <ActionPanelModal
        title="Salary Actions"
        subtitle={`${actionsPayroll.employee_name_snapshot} · ${payrollStatusLabel(actionsPayroll.payroll_status)}`}
        ariaLabel={`Payroll actions for ${actionsPayroll.employee_name_snapshot}`}
        onClose={() => setActionsPayroll(null)}
      >
        <ActionPanelButton icon={FiActivity} title="Attendance Details" description="Review hours and deductions" tone="blue" onClick={() => { openPayroll(actionsPayroll.employee_payroll_id, 'attendance'); setActionsPayroll(null) }} />
        {canRecalculate && actionsPayroll.payroll_status === 'draft' ? <ActionPanelButton icon={FiRotateCcw} title="Recalculate Draft" description="Update pay from saved attendance" tone="amber" disabled={recalcMutation.isPending} onClick={() => { recalcMutation.mutate(actionsPayroll.employee_payroll_id); setActionsPayroll(null) }} /> : null}
        {canFinalize && actionsPayroll.payroll_status === 'draft' ? <ActionPanelButton icon={FiCheckCircle} title="Final Review" description="Check pay before finalizing" tone="green" onClick={() => { openPayroll(actionsPayroll.employee_payroll_id, 'salary'); setActionsPayroll(null) }} /> : null}
        {HR_FEATURE_FLAGS.signedReceipts && actionsPayroll.payroll_status === 'released' && canPrintReceipt ? <ActionPanelButton icon={FiUpload} title="Receipts" description="View, upload, print or download receipts" tone="violet" onClick={() => { setSignedPayroll(actionsPayroll); setActionsPayroll(null) }} /> : null}
        <ActionPanelButton icon={FiFileText} title="Preview Receipt" description="View the pay acknowledgment" tone="blue" onClick={() => { setSelectedReceiptPayrollId(actionsPayroll.employee_payroll_id); setActionsPayroll(null) }} />
        {canViewPayrollHistory ? <ActionPanelButton icon={FiClock} title="Salary History" description="See previous pay periods" tone="slate" onClick={() => { setHistoryEmployee({ employee_id: actionsPayroll.employee_id, employee_code: actionsPayroll.employee_code, full_name: actionsPayroll.employee_name_snapshot }); setActionsPayroll(null) }} /> : null}
      </ActionPanelModal> : null}
      {signedPayroll ? <SignedSalaryReceiptsModal payrollId={signedPayroll.employee_payroll_id} employeeName={signedPayroll.employee_name_snapshot} canUpload={false} canPrint={canPrintReceipt} canExport={false} onClose={() => setSignedPayroll(null)} /> : null}
      {showFinanceExport ? <FinanceSalaryExport period={period} onClose={() => setShowFinanceExport(false)} /> : null}
      {showReports && <PayrollReportsModal onClose={() => setShowReports(false)} />}
      {payrollSettingsSection ? <PayrollSettingsModal initialSection={payrollSettingsSection} onClose={() => setPayrollSettingsSection(null)} onSaved={() => { setPayrollSettingsSection(null); setAlert({ type: 'success', message: 'Current payroll settings updated. Recalculate affected drafts to apply the changes.' }) }} /> : null}
      {showGenerate ? <GeneratePayrollModal month={month} periodType={periodType} periodLabel={period?.periodLabel} scheduledReleaseDate={period?.scheduledReleaseDate} onClose={() => setShowGenerate(false)} onGenerated={handleGenerated} /> : null}
      {selectedPayrollId ? <SalaryDetailModal canManagePayrollSettings={canManagePayrollSettings} payrollId={selectedPayrollId} initialTab={selectedPayrollTab} canRecalculate={canRecalculate} canFinalize={canFinalize} canRelease={canRelease} canPrintReceipt={canPrintReceipt} canExportReceipt={canExportReceipt} onClose={() => setSelectedPayrollId(null)} onUpdated={() => registerQuery.refetch()} /> : null}
      {selectedReceiptPayrollId ? <FundReleaseReceiptModal payrollId={selectedReceiptPayrollId} canPrint={canPrintReceipt} canExport={false} onClose={() => setSelectedReceiptPayrollId(null)} /> : null}
      {historyEmployee ? <SalaryHistoryModal employee={historyEmployee} canRelease={canRelease} canPrintReceipt={canPrintReceipt} canExportReceipt={canExportReceipt} onClose={() => setHistoryEmployee(null)} /> : null}
    </main>
  )
}

export default EmployeeSalary







