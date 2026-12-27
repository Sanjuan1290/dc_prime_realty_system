const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const boundedPercent = (value) => Number.isFinite(Number(value)) ? Math.min(Math.max(Number(value), 0), 100) : 0

function PaymentBar({ label, percent, amount, description }) {
  const value = percent == null ? null : boundedPercent(percent)
  return (
    <section aria-label={label} className="rounded-xl border border-blue-200 bg-blue-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm font-bold text-blue-950">
        <span>{label}</span>
        <span>{amount == null ? '' : money.format(amount)}{amount == null ? '' : ' · '}{value == null ? '—' : `${value.toFixed(2)}%`}</span>
      </div>
      {value != null ? (
        <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}
          aria-valuetext={`${value.toFixed(2)}%`} className="mt-2 h-2 overflow-hidden rounded-full bg-blue-100">
          <div className="h-full rounded-full bg-blue-600" style={{ width: `${value}%` }} />
        </div>
      ) : null}
      <p className="mt-2 text-xs text-blue-800">{description}</p>
    </section>
  )
}

export default function CommissionPaymentProgress({ paymentPercent = 0, cancellationPayments, tcp = 0 }) {
  if (!cancellationPayments) return (
    <div className="mt-3">
      <PaymentBar label="Total Payment Made (%)" percent={paymentPercent}
        description="Principal paid plus earned contract credits. Interest and penalties are excluded." />
    </div>
  )

  const { beforeRefund, afterRefund, refund, preRefundPercent } = cancellationPayments
  return (
    <div className="mt-3 grid gap-2 sm:grid-cols-2">
      <PaymentBar label="Payment Progress Before Refund" percent={preRefundPercent} amount={beforeRefund}
        description={preRefundPercent == null
          ? 'The pre-refund milestone percentage needs verification.'
          : 'The amount shown is cash collected. Commission progress uses principal paid and earned contract credits before the refund.'} />
      <PaymentBar label="Payments After Refund" percent={tcp > 0 ? afterRefund / tcp * 100 : null} amount={afterRefund}
        description={`Cash retained as a share of TCP after a ${money.format(refund)} refund.`} />
    </div>
  )
}
