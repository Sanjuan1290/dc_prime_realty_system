const labels = {
  Pending: 'Not Eligible',
  'Partially Released': 'Partial',
  Released: 'Completed',
}

const styles = {
  Eligible: 'border-blue-200 bg-blue-50 text-blue-700',
  'Awaiting Release Date': 'border-amber-200 bg-amber-50 text-amber-700',
  'Earned on Cancellation': 'border-violet-200 bg-violet-50 text-violet-700',
  'Forfeited on Cancellation': 'border-slate-300 bg-slate-100 text-slate-600',
  Pending: 'border-amber-200 bg-amber-50 text-amber-700',
  Released: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  'Partially Released': 'border-indigo-200 bg-indigo-50 text-indigo-700',
  'On Hold': 'border-amber-200 bg-amber-50 text-amber-700',
  Cancelled: 'border-red-200 bg-red-50 text-red-700',
}

export default function CommissionReleaseStatusPill({ status }) {
  return (
    <span className={`inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-black ${styles[status] || styles.Pending}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {labels[status] || status || labels.Pending}
    </span>
  )
}
