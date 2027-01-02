import { Bar, BarChart, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { commissionComparisonRows } from '../../utils/reportPerformance'

const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const compact = new Intl.NumberFormat('en-PH', { notation: 'compact', maximumFractionDigits: 1 })

const CommissionTooltip = ({ active, payload }) => {
  const row = payload?.[0]?.payload
  if (!active || !row) return null
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-lg">
      <p className="font-black text-slate-950">{row.label}</p>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-slate-700">
        <dt>Seller Commissions</dt><dd className="text-right">{currency.format(row.sellers)}</dd>
        <dt>Company Profit</dt><dd className="text-right">{currency.format(row.profit)}</dd>
        <dt className="font-black">Total</dt><dd className="text-right font-black">{currency.format(row.total)}</dd>
      </dl>
    </div>
  )
}

export const CommissionComparisonChart = ({ projectStats }) => (
  <ResponsiveContainer width="100%" height="100%">
    <BarChart layout="vertical" data={commissionComparisonRows(projectStats)} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
      <XAxis type="number" tickFormatter={value => compact.format(value)} tick={{ fontSize: 11 }} />
      <YAxis type="category" dataKey="label" width={140} tick={{ fontSize: 11 }} />
      <Tooltip content={<CommissionTooltip />} />
      <Legend />
      <Bar dataKey="sellers" name="Seller Commissions" stackId="total" fill="#2563eb" />
      <Bar dataKey="profit" name="Company Profit" stackId="total" fill="#0f766e" />
    </BarChart>
  </ResponsiveContainer>
)

export const NetworkSalesChart = ({ networks, isLoading, isError }) => {
  const rows = (networks || []).slice(0, 8).map(row => ({ name: row.label, netSales: row.net, salesCount: row.transactions }))
  if (!rows.length) {
    return <div className="flex h-full items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 text-center text-sm font-semibold text-slate-500">
      {isLoading ? 'Loading network sales…' : isError ? 'Network sales could not be loaded.' : 'No network sales in the selected period.'}
    </div>
  }
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={rows} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="name" tickFormatter={value => value.length > 18 ? `${value.slice(0, 17)}…` : value} tick={{ fontSize: 11 }} />
        <YAxis yAxisId="money" tickFormatter={value => compact.format(value)} tick={{ fontSize: 11 }} />
        <YAxis yAxisId="count" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} />
        <Tooltip formatter={(value, name) => name === 'Net Sales' ? currency.format(value) : value} />
        <Legend />
        <Bar yAxisId="money" dataKey="netSales" name="Net Sales" fill="#4f46e5" radius={[8, 8, 0, 0]} />
        <Line yAxisId="count" type="monotone" dataKey="salesCount" name="Sales Count" stroke="#d97706" strokeWidth={3} dot />
      </ComposedChart>
    </ResponsiveContainer>
  )
}
