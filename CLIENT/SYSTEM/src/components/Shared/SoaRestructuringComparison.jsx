import { formatDate, money, percent } from './DoubleCheckComponents/core/doubleCheckFormatters'

const fields = [
  ['Total monthly terms', 'monthlyTotal'], ['Completed monthly installments', 'completedMonthly'],
  ['Remaining monthly installments', 'monthlyRemaining'], ['Total downpayment terms', 'downpaymentTotal'],
  ['Completed downpayment installments', 'completedDownpayment'], ['Remaining downpayment installments', 'downpaymentRemaining'],
  ['Principal already paid', 'paidPrincipal', money], ['Interest already paid', 'paidInterest', money],
  ['Outstanding principal', 'outstandingPrincipal', money], ['Future monthly payment', 'monthlyPayment', money],
  ['Agreed annual interest rate', 'annualRate', percent], ['Future interest', 'futureInterest', money],
  ['Existing unpaid penalties', 'existingPenalties', money], ['Total outstanding', 'totalOutstanding', money],
  ['Original starting date', 'startingDate', formatDate], ['Original First Due Date', 'firstDueDate', formatDate],
  ['Next future due date', 'nextDueDate', formatDate], ['Maturity date', 'maturityDate', formatDate],
]

export default function SoaRestructuringComparison({ before, after }) {
  if (!before || !after) return null
  return <div className="overflow-x-auto rounded-xl border border-slate-200">
    <table className="w-full text-left text-sm">
      <thead className="bg-slate-50 text-slate-600"><tr>
        <th className="px-3 py-2" scope="col">Terms and balances</th>
        <th className="px-3 py-2" scope="col">Current</th>
        <th className="px-3 py-2" scope="col">Revised</th>
      </tr></thead>
      <tbody>{fields.map(([label, key, format = String]) => <tr key={key} className="border-t border-slate-100">
        <th scope="row" className="px-3 py-2 font-medium">{label}</th>
        <td className="px-3 py-2 tabular-nums">{before[key] == null ? '—' : format(before[key])}</td>
        <td className="px-3 py-2 font-semibold tabular-nums">{after[key] == null ? '—' : format(after[key])}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

export function SoaRestructuringEvidence({ proposal }) {
  if (!proposal) return null
  return <dl className="grid gap-3 rounded-xl bg-slate-50 p-3 text-sm">
    {[
      ['Restructuring reason', proposal.reason],
      ['Signed buyer consent reference', proposal.buyerConsent],
      ['Approved arrangement for overdue installments', proposal.overdueArrangement],
    ].filter(([, value]) => value).map(([label, value]) => <div key={label}>
      <dt className="font-semibold text-slate-700">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{value}</dd>
    </div>)}
  </dl>
}

export function SoaRestructuringSchedule({ review }) {
  return <>
    {!!review.retainedObligations?.length && <section>
      <h3 className="mb-2 text-sm font-bold">Retained obligations</h3>
      <ul className="divide-y rounded-xl border px-3 text-sm">{review.retainedObligations.map((row) => <li key={row.id} className="flex flex-wrap justify-between gap-x-3 py-2">
        <span>{row.description} {row.dueDate && <span className="text-slate-500">· {formatDate(row.dueDate)}</span>}
          {row.overdue && <span className="ml-2 font-semibold text-amber-800">Overdue</span>}</span>
        <span className="tabular-nums">{money(row.totalDue)}{row.outstandingPenalty > 0 && <span className="ml-2 text-slate-600">({money(row.outstandingPenalty)} penalty)</span>}</span>
      </li>)}</ul>
    </section>}
    {!!review.newRows?.length && <section>
      <h3 className="mb-2 text-sm font-bold">Revised future installments</h3>
      <div className="max-h-64 overflow-auto rounded-xl border">
        <table className="w-full text-left text-sm"><thead className="sticky top-0 bg-slate-50 text-slate-600"><tr>
          {['Installment', 'Due date', 'Principal', 'Interest', 'Payment'].map((label) => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}
        </tr></thead><tbody>{review.newRows.map((row) => <tr key={row.dueDate} className="border-t border-slate-100">
          <td className="px-3 py-2">{row.description}</td><td className="whitespace-nowrap px-3 py-2">{formatDate(row.dueDate)}</td>
          <td className="px-3 py-2 tabular-nums">{money(row.principalAmount - row.discountAmount)}</td>
          <td className="px-3 py-2 tabular-nums">{money(row.interest)}</td>
          <td className="px-3 py-2 font-semibold tabular-nums">{money(row.totalDue)}</td>
        </tr>)}</tbody></table>
      </div>
    </section>}
  </>
}
