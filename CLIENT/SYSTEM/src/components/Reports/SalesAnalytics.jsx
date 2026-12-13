import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

const money = value => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(value || 0)
const number = value => new Intl.NumberFormat('en-PH').format(value || 0)
const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'
const heading = 'text-base font-black text-slate-950'
const modes = [['cash', 'Cash Sales'], ['installment', 'Installment Sales'], ['unclassified', 'Unclassified']]
const levels = { country: 'Country', region: 'Region', province: 'Province / State', city: 'City / Municipality' }
const metricLabels = [
  ['transactions', 'Transactions', number], ['units', 'Physical units sold', number],
  ['gross', 'Gross contract value', money], ['discount', 'Sale discounts', money],
  ['net', 'Net contract value', money], ['lmf', 'Legal / misc. fees', money],
  ['collected', 'Verified collections in range', money], ['average', 'Average contract value', money],
]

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

export default function SalesAnalytics({ data, isLoading, error, company = false }) {
  const [period, setPeriod] = useState('month')
  const [location, setLocation] = useState('city')
  if (isLoading) return <p role="status" className={card}>Loading sales analytics…</p>
  if (error) return <p role="status" className={card}>{error.message || 'Sales analytics could not load.'}</p>
  if (!data) return null
  const series = data.periods[period]
  const best = series.reduce((highest, row) => !highest || row.net > highest.net ? row : highest, null)
  const largestAge = data.ages.filter(row => row.label !== 'Unknown' && row.count).sort((a, b) => b.count - a.count)[0]
  const visibleModes = modes.filter(([key]) => key !== 'unclassified' || data.modes[key].transactions)
  const origins = data.locations[location]

  return (
    <section aria-label="Sales analytics" className="space-y-4">
      <div className={card}>
        <h2 className={heading}>Cash and Installment Sales</h2>
        <p className="mt-1 text-sm text-slate-600">Contract values for active, pending-cancellation and fully paid accounts reserved in the selected dates. Verified collections use the payment date.</p>
        <div className="my-4 grid gap-3 sm:grid-cols-3">
          {visibleModes.filter(([key]) => key !== 'unclassified').map(([key, label]) => (
            <div key={key} className="rounded-xl bg-blue-50 p-3"><p className="text-sm font-semibold text-slate-700">{label}</p><p className="text-xl font-black text-blue-950">{money(data.modes[key].net)}</p><p className="text-xs text-slate-600">{data.modes[key].share}% of contract value</p></div>
          ))}
          <div className="rounded-xl bg-slate-100 p-3"><p className="text-sm font-semibold text-slate-700">Combined Contract Sales</p><p className="text-xl font-black text-slate-950">{money(data.total.net)}</p></div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-slate-600"><tr><th scope="col" className="p-2 text-left">Metric</th>{visibleModes.map(([key, label]) => <th scope="col" key={key} className="p-2 text-right">{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{metricLabels.map(([key, label, format]) => (
              <tr key={key}><th scope="row" className="p-2 text-left font-medium">{label}</th>{visibleModes.map(([mode]) => <td key={mode} className="whitespace-nowrap p-2 text-right">{format(data.modes[mode][key])}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </div>
      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={heading}>Sales by Contract Period</h2>
          <select aria-label="Sales period" className="rounded-lg border border-slate-300 p-2 text-sm" value={period} onChange={event => setPeriod(event.target.value)}>
            <option value="month">Monthly</option><option value="quarter">Quarterly</option><option value="year">Yearly</option>
          </select>
        </div>
        {best ? <>
          <p className="my-2 text-sm text-slate-700">Highest contract value in {best.label} · <strong>{money(best.net)}</strong></p>
          {company && data.projects[0] ? <p className="text-sm text-slate-700">Top project · <strong>{data.projects[0].label}</strong> · {money(data.projects[0].net)}</p> : null}
          <div className="mt-3 h-56" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={series}><CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="label" /><YAxis tickFormatter={value => number(value)} width={84} /><Tooltip formatter={value => [money(value), 'Net contract value']} /><Bar dataKey="net" fill="#2563eb" radius={[4, 4, 0, 0]} /></BarChart>
            </ResponsiveContainer>
          </div>
          <div className="max-h-56 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-slate-600"><tr>{['Period', 'Transactions', 'Units sold', 'Net contract value'].map(label => <th scope="col" key={label} className="p-2 text-left">{label}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{series.map(row => <tr key={row.label}><th scope="row" className="p-2 text-left">{row.label}</th><td className="p-2">{number(row.transactions)}</td><td className="p-2">{number(row.units)}</td><td className="p-2">{money(row.net)}</td></tr>)}</tbody>
            </table>
          </div>
        </> : <p className="mt-3 text-sm text-slate-600">No contracts in the selected dates.</p>}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h2 className={heading}>Principal Buyer Age at Reservation</h2>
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
          <p className="mt-1 text-sm text-slate-600">Present address at reservation. One principal buyer per account.</p>
          {origins.length ? <Distribution items={origins.filter(item => item.label !== 'Unclassified').slice(0, 8).concat(origins.filter(item => item.label === 'Unclassified'))} /> : <p className="mt-3 text-sm text-slate-600">No buyers in the selected dates.</p>}
        </div>
      </div>
    </section>
  )
}
