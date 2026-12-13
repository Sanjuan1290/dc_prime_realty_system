import { useId, useState } from 'react'
import { FiInfo } from 'react-icons/fi'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatPhilippineCalendarDate } from '../../utils/formatDateTime'

const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value || 0)
const number = value => new Intl.NumberFormat('en-PH').format(value || 0)
const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'
const heading = 'text-base font-black text-slate-950'
const modes = [
  ['cash', 'Cash Sales', 'Sales using the cash price.'],
  ['installment', 'Installment Sales', 'Sales where the buyer pays over time.'],
  ['unclassified', 'Unclassified', 'Sales with no cash or installment choice on file.'],
]
const levels = { country: 'Country', region: 'Region', province: 'Province / State', city: 'City / Municipality' }
const salesWithFees = ({ net, lmf }) => Number(net ?? 0) + Number(lmf ?? 0)
const receiptPeriods = { month: 'By month', day: 'By exact date', dayOfMonth: 'By day of month' }
const receiptMetrics = { totalReceived: 'Total received', typicalPayment: 'Typical payment' }
const receiptMonthFormat = new Intl.DateTimeFormat('en-PH', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const compactMoney = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', notation: 'compact' })

function receiptPeriodLabel(period, key) {
  if (period === 'dayOfMonth') return `Day ${Number(key)}`
  if (period === 'day') return formatPhilippineCalendarDate(key, { style: 'medium' })
  return receiptMonthFormat.format(new Date(`${key}-01T00:00:00Z`))
}

function SalesHelp({ label, description }) {
  const id = useId()

  return (
    <>
      <button type="button" aria-describedby={id} onClick={event => event.currentTarget.focus()} className="inline-flex items-center gap-1 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600">
        {label}<FiInfo aria-hidden="true" className="h-3 w-3 shrink-0 text-slate-500" />
      </button>
      <span id={id} role="tooltip" className="invisible absolute bottom-full left-0 z-20 w-56 max-w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium leading-relaxed text-white shadow-lg group-focus-within/sales-help:visible group-hover/sales-help:visible">
        {description}
      </span>
    </>
  )
}

function Distribution({ items }) {
  return (
    <ul className="mt-3 space-y-2">
      {items.map(({ label, count, share }, index) => (
        <li key={`${label}-${index}`}>
          <div className="flex justify-between gap-2 text-sm text-slate-700"><span>{label}</span><strong className="shrink-0">{number(count)} · {share}%</strong></div>
          <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-blue-500" style={{ width: `${share}%` }} />
          </div>
        </li>
      ))}
    </ul>
  )
}

function PaymentReceipts({ receipts }) {
  const headingId = useId()
  const [period, setPeriod] = useState('month')
  const [metric, setMetric] = useState('totalReceived')
  const series = receipts[period].map(row => ({ ...row, label: receiptPeriodLabel(period, row.key) }))
  const highest = series.reduce((best, row) => {
    if (!row.paymentCount) return best
    return !best || row[metric] > best[metric] ? row : best
  }, null)
  const selectClass = 'rounded-lg border border-slate-300 p-2 text-sm'

  return (
    <section aria-labelledby={headingId} className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id={headingId} className={heading}>Payments Received Over Time</h2>
          <p className="mt-1 text-sm text-slate-600">Uses the date money came in, including early, late, and balloon payments.</p>
          <p className="mt-1 text-xs text-slate-600">Includes verified property collections counted as Money In by Company Finances.</p>
        </div>
        {highest && <div className="flex flex-wrap gap-2">
          <select aria-label="Group payments" className={selectClass} value={period} onChange={event => setPeriod(event.target.value)}>
            {Object.entries(receiptPeriods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="Payment chart measure" className={selectClass} value={metric} onChange={event => setMetric(event.target.value)}>
            {Object.entries(receiptMetrics).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>}
      </div>
      {highest ? <>
        <p className="mt-3 text-sm text-slate-700">
          {metric === 'totalReceived' ? 'Most received' : 'Highest typical payment'} · {highest.label} · <strong>{money(highest[metric])}</strong>
        </p>
        {period === 'dayOfMonth' && <p className="mt-1 text-xs text-slate-600">Groups payments by the day number across selected months, such as every 15th.</p>}
        {period === 'day' && <p className="mt-1 text-xs text-slate-600">Each row shows a date when at least one payment came in.</p>}
        <div className="mt-3 h-56" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="label" minTickGap={24} />
              <YAxis tickFormatter={value => compactMoney.format(value)} width={68} />
              <Tooltip formatter={value => [money(value), receiptMetrics[metric]]} />
              <Bar dataKey={metric} fill="#2563eb" maxBarSize={72} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="mb-2 text-xs text-slate-600">Typical payment is the middle amount when payments are sorted from smallest to largest.</p>
        <div className="max-h-56 overflow-auto">
          <table aria-label="Payment amounts by period" className="w-full text-sm tabular-nums">
            <thead className="sticky top-0 bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="p-2 text-left">{period === 'month' ? 'Month' : period === 'day' ? 'Date' : 'Day of month'}</th>
                <th scope="col" className="p-2 text-right">Total received</th>
                <th scope="col" className="p-2 text-right">Payments</th>
                <th scope="col" className="p-2 text-right">Typical payment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {series.map(row => <tr key={row.key}>
                <th scope="row" className="p-2 text-left">{row.label}</th>
                <td className="p-2 text-right">{money(row.totalReceived)}</td>
                <td className="p-2 text-right">{number(row.paymentCount)}</td>
                <td className="p-2 text-right">{row.typicalPayment == null ? '—' : money(row.typicalPayment)}</td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </> : <p className="mt-3 text-sm text-slate-600">No payments received in the selected dates.</p>}
    </section>
  )
}

export default function SalesAnalytics({ data, isLoading, error, company = false }) {
  const [period, setPeriod] = useState('month')
  const [location, setLocation] = useState('city')
  const [includeFees, setIncludeFees] = useState(false)
  if (isLoading) return <p role="status" className={card}>Loading sales analytics…</p>
  if (error) return <p role="status" className={card}>{error.message || 'Sales analytics could not load.'}</p>
  if (!data) return null
  const series = data.periods[period]
  const best = series.filter(row => row.transactions).reduce((highest, row) => !highest || row.net > highest.net ? row : highest, null)
  const topProject = company && data.projects.find(row => row.transactions)
  const largestAge = data.ages.filter(row => row.label !== 'Unknown' && row.count).sort((a, b) => b.count - a.count)[0]
  const visibleModes = modes.filter(([key]) => key !== 'unclassified' || data.modes[key].transactions || data.modes[key].cancelledTransactions)
  const totalWithFees = salesWithFees(data.total)
  const origins = data.locations[location]

  return (
    <section aria-label="Sales analytics" className="space-y-4">
      <div className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className={heading}>Cash and Installment Sales</h2>
            <p className="mt-1 text-sm text-slate-600">
              {includeFees ? 'Net selling prices plus legal / misc. fees.' : 'Net selling prices.'}
              {' Cancelled sales are shown under the date they were reserved.'}
            </p>
          </div>
          <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700">
            <input type="checkbox" checked={includeFees} onChange={event => setIncludeFees(event.target.checked)} className="h-4 w-4 accent-blue-600" />
            Include legal / misc. fees
          </label>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {visibleModes.map(([key, label, description]) => {
            const mode = data.modes[key]
            const value = includeFees ? salesWithFees(mode) : mode.net
            const share = includeFees ? (totalWithFees ? Math.round(value / totalWithFees * 1000) / 10 : 0) : mode.share
            const counts = [
              ['Units sold', mode.units, 'Counts each lot sold, including lots paid in full. Cancelled sales are left out.'],
              ['Sales transactions', mode.transactions, 'Counts each sale once, even when it includes several lots. Cancelled sales are left out.'],
            ]
            if (mode.activeUnits != null) {
              counts.push(['Active / sold units', mode.activeUnits, 'Sold lots with an active account that has not been marked paid in full.'])
              if (key !== 'cash') counts.push(['Fully paid units', mode.fullyPaidUnits, 'Lots marked as paid in full.'])
              counts.push(['Cancelled units', mode.cancelledUnits, 'Counts each lot from a sale that was cancelled.'])
              if (mode.pendingCancellationUnits > 0) counts.push(['Units pending cancellation', mode.pendingCancellationUnits, 'Lots waiting for cancellation to finish.'])
              if (mode.cancelledTransactions > 0) counts.push(['Cancelled transactions', mode.cancelledTransactions, 'Counts each cancelled sale once, even when it included several lots.'])
            }
            return (
              <div key={key} role="group" aria-label={label} className="rounded-xl bg-blue-50 p-3">
                <div className="group/sales-help relative text-sm font-semibold text-slate-700">
                  <SalesHelp label={label} description={description} />
                </div>
                <p className="text-xl font-black text-blue-950">{money(value)}</p>
                <p className="text-xs text-slate-600">{share}% of {includeFees ? 'sales with fees' : 'net sales'}</p>
                <dl className="mt-3 grid gap-x-5 gap-y-2 border-t border-blue-100 pt-3 text-xs text-slate-700 sm:grid-cols-2">
                  {counts.map(([metric, count, help]) => (
                    <div key={metric} className="group/sales-help relative flex items-baseline justify-between gap-2">
                      <dt><SalesHelp label={metric} description={help} /></dt><dd className="font-black tabular-nums text-slate-950">{number(count)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )
          })}
        </div>
        {data.total.unverifiedPricing > 0 ? <p className="mt-3 text-sm text-amber-800">{number(data.total.unverifiedPricing)} reservation(s) have incomplete saved pricing. Totals reflect the amounts that could be verified.</p> : null}
      </div>
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={heading}>Sales by Contract Period</h2>
          <select aria-label="Sales period" className="rounded-lg border border-slate-300 p-2 text-sm" value={period} onChange={event => setPeriod(event.target.value)}>
            <option value="month">Monthly</option><option value="quarter">Quarterly</option><option value="year">Yearly</option>
          </select>
        </div>
        {best ? <p className="my-2 text-sm text-slate-700">Highest net sales in {best.label} · <strong>{money(best.net)}</strong></p> : <p className="mt-3 text-sm text-slate-600">No sales in the selected dates.</p>}
        {topProject ? <p className="text-sm text-slate-700">Top project · <strong>{topProject.label}</strong> · {money(topProject.net)}</p> : null}
        {series.length ? <>
          <div className="mt-3 h-56" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" /><YAxis tickFormatter={value => number(value)} width={84} /><Tooltip formatter={value => [money(value), 'Net sales']} /><Bar dataKey="net" fill="#2563eb" maxBarSize={72} radius={[4, 4, 0, 0]} /></BarChart>
            </ResponsiveContainer>
          </div>
          <div className="max-h-56 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-slate-600"><tr>{['Period', 'Sales transactions', 'Units sold', 'Net sales'].map(label => <th scope="col" key={label} className="p-2 text-left">{label}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{series.map(row => <tr key={row.label}><th scope="row" className="p-2 text-left">{row.label}</th><td className="p-2">{number(row.transactions)}</td><td className="p-2">{number(row.units)}</td><td className="p-2">{money(row.net)}</td></tr>)}</tbody>
            </table>
          </div>
        </> : null}
      </div>
      {data.paymentReceipts && <PaymentReceipts receipts={data.paymentReceipts} />}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h2 className={heading}>Principal Buyer Age at Reservation</h2>
          <p className="mt-1 text-sm text-slate-600">{number(data.demographicsCount)} reservations, including finalized cancellations.</p>
          {largestAge ? <p className="mt-1 text-sm text-slate-600">Most common age group · {largestAge.label}</p> : null}
          <Distribution items={data.ages} />
        </div>
        <div className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className={heading}>Principal Buyer Residence</h2>
            <select aria-label="Buyer location level" className="rounded-lg border border-slate-300 p-2 text-sm" value={location} onChange={event => setLocation(event.target.value)}>
              {Object.entries(levels).map(([level, label]) => <option key={level} value={level}>{label}</option>)}
            </select>
          </div>
          <p className="mt-1 text-sm text-slate-600">Present address at reservation, including finalized cancellations.</p>
          {origins.length ? <Distribution items={origins.filter(item => item.label !== 'Unclassified').slice(0, 8).concat(origins.filter(item => item.label === 'Unclassified'))} /> : <p className="mt-3 text-sm text-slate-600">No buyers in the selected dates.</p>}
        </div>
      </div>
    </section>
  )
}
