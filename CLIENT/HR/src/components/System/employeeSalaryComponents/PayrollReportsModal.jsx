import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FiDownload, FiPrinter, FiX } from 'react-icons/fi'
import { requestApi, requestApiBlob } from '../../../utils/apiClient'
import { openElementInPdfPrintWindow } from '../../../utils/pdfExportUtils'
import StatusAlert from '../../Shared/StatusAlert'

const types = {
  monthly: 'Monthly Payroll Summary', employee: 'Employee Payroll History', earnings: 'Earnings Breakdown',
  contributions: 'Statutory Contributions', withholding: 'Withholding Tax', deductions: 'Other Deductions',
  employer_cost: 'Employer Payroll Cost', release: 'Payroll Release History', reconciliation: 'Finance Payroll Reconciliation',
}
const presets = { month: 'This Month', last_month: 'Last Month', six_months: 'Last 6 Months', year: 'One Year', custom: 'Custom Date Range' }
const manilaDate = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const dateRange = (preset, today) => {
  const [year, month] = today.split('-').map(Number)
  const date = (offset, day) => new Date(Date.UTC(year, month - 1 + offset, day)).toISOString().slice(0, 10)
  if (preset === 'last_month') return { from: date(-1, 1), to: date(0, 0) }
  if (preset === 'six_months') return { from: date(-5, 1), to: today }
  if (preset === 'year') return { from: date(-11, 1), to: today }
  return { from: date(0, 1), to: today }
}
const field = 'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm'
const button = 'inline-flex h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 disabled:opacity-50'
const heading = key => key.replaceAll('_', ' ').replace(/\b(sss|bir|msc|ec|pagibig)\b/g, value => value === 'pagibig' ? 'Pag-IBIG' : value.toUpperCase())
const nonMoney = new Set(['payroll_reference', 'employee_code', 'employee_name', 'department', 'period_start', 'period_end', 'status',
  'contribution_month', 'tax_date', 'tax_method', 'release_date', 'payment_method', 'payment_reference', 'reversal_date', 'month', 'payroll_count'])
const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })

export default function PayrollReportsModal({ onClose, employeeId }) {
  const today = manilaDate()
  const [type, setType] = useState(employeeId ? 'employee' : 'monthly')
  const [preset, setPreset] = useState('month')
  const [dates, setDates] = useState(() => dateRange('month', today))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const printable = useRef(null)
  const search = new URLSearchParams({ type, ...dates, ...(employeeId ? { employee_id: employeeId } : {}) })
  const path = `/employee-payroll/reports?${search}`
  const validRange = Boolean(dates.from && dates.to && dates.from <= dates.to && dates.to <= today)
  const query = useQuery({ queryKey: ['payroll-reports', path], enabled: validRange, queryFn: () => requestApi(path) })
  const report = query.data?.data
  const filename = `hr-payroll-${type}-${dates.from}-${dates.to}`
  const exportReport = async format => {
    setBusy(true)
    setError('')
    try {
      if (format === 'pdf') {
        await openElementInPdfPrintWindow(printable.current, { filename, pageSize: 'A4 landscape' })
      } else {
        const { blob } = await requestApiBlob(`${path}&format=csv`)
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${filename}.csv`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30000)
      }
    } catch (failure) { setError(failure.message) }
    finally { setBusy(false) }
  }

  return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-3 sm:p-6">
    <section role="dialog" aria-modal="true" aria-label="Payroll Reports" className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
      <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <h2 className="text-xl font-bold text-slate-950">Payroll Reports</h2><button type="button" aria-label="Close Payroll Reports" onClick={onClose} className="rounded-xl p-2 text-slate-500 hover:bg-slate-100"><FiX /></button>
      </header>
      <div className="grid gap-3 border-b border-slate-200 bg-slate-50 p-4 sm:grid-cols-4">
        <label className="text-xs font-bold">Report<select className={field} value={type} onChange={event => setType(event.target.value)}>
          {Object.entries(types).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
        <label className="text-xs font-bold">Date Range<select className={field} value={preset} onChange={event => {
          const value = event.target.value
          setPreset(value)
          if (value !== 'custom') setDates(dateRange(value, today))
        }}>{Object.entries(presets).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
        <label className="text-xs font-bold">From<input className={field} type="date" value={dates.from} max={dates.to} onChange={event => { setPreset('custom'); setDates({ ...dates, from: event.target.value }) }} /></label>
        <label className="text-xs font-bold">To<input className={field} type="date" value={dates.to} min={dates.from} max={today} onChange={event => { setPreset('custom'); setDates({ ...dates, to: event.target.value }) }} /></label>
      </div>
      <div className="min-h-0 overflow-auto p-4">
        {!validRange && <StatusAlert type="warning" message="Choose a date range ending today or earlier." />}
        {(error || query.isError) && <StatusAlert type="error" message={error || query.error.message} />}
        {query.isFetching && <p className="text-sm text-slate-600">Loading payroll records…</p>}
        {report && <article ref={printable} className="min-w-[620px] bg-white text-slate-950">
          <style>{'@media print { table { font-size: 9pt !important; } thead { display: table-header-group; } tr { break-inside: avoid; } th, td { overflow-wrap: anywhere; } }'}</style>
          <h3 className="text-base font-bold">D&amp;C Prime Realty · {types[type]}</h3>
          <p className="mb-3 text-sm text-slate-600">{dates.from} to {dates.to} · {report.rows.length} record(s)</p>
          {['release', 'reconciliation'].includes(type) && <p className="mb-2 text-sm text-slate-600">Filtered by actual release or reversal date.</p>}
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-blue-50"><tr>{report.columns.map(key => <th key={key} className="border border-slate-200 px-2 py-1.5 capitalize">{heading(key)}</th>)}</tr></thead>
            <tbody>{report.rows.map((row, index) => <tr key={index}>{report.columns.map(key => <td key={key} className="border border-slate-200 px-2 py-1.5">
              {row[key] == null ? '—' : nonMoney.has(key) ? String(row[key]) : peso.format(Number(row[key]))}
            </td>)}</tr>)}</tbody>
          </table>
          {!report.rows.length && <p className="mt-3 text-sm text-slate-600">No approved payroll records match this date range.</p>}
        </article>}
      </div>
      <footer className="flex flex-wrap justify-end gap-2 border-t border-slate-200 p-4">
        <button type="button" className={button} disabled={!report?.rows.length || busy} onClick={() => exportReport('csv')}><FiDownload />Export CSV</button>
        <button type="button" className={button} disabled={!report?.rows.length || busy} onClick={() => exportReport('pdf')}><FiPrinter />Print / Save PDF</button>
      </footer>
    </section>
  </div>
}
