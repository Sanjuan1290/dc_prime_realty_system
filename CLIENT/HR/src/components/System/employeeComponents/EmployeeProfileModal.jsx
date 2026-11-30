import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FiX } from 'react-icons/fi'
import { requestApi } from '../../../utils/apiClient'
import GovernmentIds from './GovernmentIds'
import EmployeeAvatar from './EmployeeAvatar'
import EmployeeInstallmentPlans from './EmployeeInstallmentPlans'
import EmployeeRecurringEarnings from './EmployeeRecurringEarnings'
import StatusAlert from '../../Shared/StatusAlert'

const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const action = 'rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100'
const fields = items => (
  <dl className="grid gap-3 sm:grid-cols-2">
    {items.map(([label, value]) => <div key={label} className="rounded-xl border border-slate-200 bg-white p-3">
      <dt className="text-xs font-bold text-slate-500">{label}</dt><dd className="mt-1 break-words font-semibold text-slate-900">{value ?? '—'}</dd>
    </div>)}
  </dl>
)

export default function EmployeeProfileModal({
  employee, governmentIdAccess, canViewCompensation, canViewAttendance, canViewPayroll, canViewInstallments, canManageInstallments,
  onClose, onEmploymentHistory, onPayrollHistory,
}) {
  const [tab, setTab] = useState('personal')
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit' }).format(new Date()))
  const id = employee.employee_id
  const profile = useQuery({ queryKey: ['employees', id], queryFn: () => requestApi(`/employees/${id}`) })
  const history = useQuery({ queryKey: ['employee-profile-compensation', id], queryFn: () => requestApi(`/employees/${id}/employment-history`), enabled: tab === 'compensation' && canViewCompensation })
  const attendance = useQuery({
    queryKey: ['employee-profile-attendance', id, month], enabled: tab === 'attendance' && canViewAttendance && /^\d{4}-\d{2}$/.test(month),
    queryFn: () => {
      const [year, number] = month.split('-').map(Number)
      const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate()
      return requestApi(`/attendance?employeeId=${id}&dateFrom=${month}-01&dateTo=${month}-${lastDay}&limit=100`)
    },
  })
  const data = profile.data?.data || employee
  const dates = data.rest_days?.map(day => day[0].toUpperCase() + day.slice(1)).join(', ')
  const tabs = [
    ['personal', 'Personal Information'], ['employment', 'Employment Information'],
    ...(canViewCompensation ? [['compensation', 'Compensation & Salary History']] : []),
    ...(governmentIdAccess.view ? [['ids', 'Government IDs & Documents']] : []),
    ...(canViewAttendance ? [['attendance', 'Attendance History']] : []),
    ...(canViewPayroll ? [['payroll', 'Payroll History']] : []),
  ]
  const current = history.data?.current
  return <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-sm sm:p-6">
    <section role="dialog" aria-modal="true" aria-label="Employee Profile" className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="flex min-w-0 items-center gap-4">
          <EmployeeAvatar employee={data} className="h-24 w-24 rounded-full text-2xl" />
          <div className="min-w-0 break-words">
            <h2 className="text-xl font-bold text-slate-950">Employee Profile</h2>
            <p className="mt-1 text-sm text-slate-600">{data.full_name} · {data.employee_code}</p>
          </div>
        </div>
        <button type="button" onClick={onClose} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100" aria-label="Close Employee Profile"><FiX /></button>
      </header>
      <nav aria-label="Employee profile sections" className="flex shrink-0 flex-wrap gap-2 border-b border-slate-200 px-5 py-2">
        {tabs.map(([key, label]) => <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)} className="rounded-lg px-3 py-2 text-xs font-bold text-blue-700 aria-pressed:bg-blue-50">{label}</button>)}
      </nav>
      <div className="overflow-y-auto bg-slate-50 p-5 text-sm">
        {profile.isError && <StatusAlert type="error" message={profile.error.message} />}
        {tab === 'personal' && fields([['Full Name', data.full_name], ['Email', data.email], ['Contact Number', data.contact_number], ['Address', data.address]])}
        {tab === 'employment' && fields([
          ['Employee Code', data.employee_code], ['Attendance Barcode', data.barcode_code], ['Position', data.position], ['Department', data.department],
          ['Employment Type', data.employment_label || data.employment_type?.replaceAll('_', ' ')], ['Employment Status', data.employee_status],
          ['Date Hired', data.hire_date], ['Date Separated', data.separated_on], ['Rest Days', dates], ['Payroll Frequency', 'Semi-monthly'],
          ['Work Schedule', data.work_schedule ? `${data.work_schedule.start}–${data.work_schedule.end}` : null],
          ['Unpaid Break', data.work_schedule ? `${data.work_schedule.break_minutes} minutes from ${data.work_schedule.break_start}` : null],
        ])}
        {tab === 'ids' && <GovernmentIds employeeId={id} access={governmentIdAccess} />}
        {tab === 'compensation' && <div className="space-y-3">
          {history.isPending && <p>Loading compensation history…</p>}
          {history.isError && <StatusAlert type="error" message={history.error.message} />}
          {current && fields([
            ['Monthly Basic Salary', peso.format(Number(current.monthly_basic_salary))], ['Effective Date', current.effective_from],
            ['Rice Allowance', peso.format(Number(current.rice_allowance))], ['Transportation Allowance', peso.format(Number(current.transportation_allowance))],
          ])}
          <button type="button" className={action} onClick={onEmploymentHistory}>Open Employment &amp; Compensation History</button>
          {canViewInstallments && <EmployeeRecurringEarnings employeeId={id} canEdit={canManageInstallments} />}
          {canViewInstallments && <EmployeeInstallmentPlans employeeId={id} canEdit={canManageInstallments} />}
        </div>}
        {tab === 'payroll' && <button type="button" className={action} onClick={onPayrollHistory}>Open Employee Payroll History</button>}
        {tab === 'attendance' && <div className="space-y-3">
          <label className="flex items-center gap-2 font-semibold">Attendance Month<input className="rounded-lg border border-slate-300 bg-white px-2 py-1" type="month" value={month} onChange={event => setMonth(event.target.value)} /></label>
          {attendance.isFetching && <p>Loading attendance…</p>}
          {attendance.isError && <StatusAlert type="error" message={attendance.error.message} />}
          {attendance.isSuccess && <table className="w-full text-left">
            <thead className="bg-blue-50"><tr>{['Date', 'Time In', 'Time Out', 'Time Out Source'].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-200">
              {(attendance.data.data || []).map(row => <tr key={row.employee_attendance_id}>
                {[row.attendance_date, row.actual_time_in, row.actual_time_out, row.time_out_source].map((value, index) => <td key={index} className="p-2">{value || '—'}</td>)}
              </tr>)}
              {!attendance.data.data?.length && <tr><td colSpan={4} className="p-3 text-slate-500">No attendance entries for this month.</td></tr>}
            </tbody>
          </table>}
        </div>}
      </div>
    </section>
  </div>
}
