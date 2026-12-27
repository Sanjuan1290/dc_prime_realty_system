import DoubleCheckShell from './core/DoubleCheckShell'
import DoubleCheckSection from './core/DoubleCheckSection'
import DoubleCheckFields from './core/DoubleCheckFields'
import { formatDate, money, pick, titleCase } from './core/doubleCheckFormatters'

const paymentFields = (payment = {}) => {
  const penaltyHandling = String(pick(payment, 'penaltyHandling', 'penalty_handling') || 'apply').toLowerCase()
  const fields = [
    { label: 'Payment Type', value: pick(payment, 'paymentType', 'type'), formatter: titleCase },
    { label: 'Amount', value: pick(payment, 'amount'), formatter: money, tone: 'financial' },
    { label: 'Payment Date', value: pick(payment, 'paymentDate'), formatter: formatDate },
    { label: 'Method', value: pick(payment, 'method'), formatter: titleCase },
    ...(payment.receivedFrom ? [{ label: 'Paid By / Remitter', value: payment.receivedFrom }] : []),
    { label: 'Bank / Provider', value: pick(payment, 'bankName') },
    { label: 'Account No. / Wallet', value: pick(payment, 'accountNumber') },
    { label: 'Reference ID / OR / Transaction No.', value: pick(payment, 'referenceId'), wide: true },
  ]
  const principal = payment.principalPayment
  if (principal) fields.push(
    { label: 'Applied to Current and Overdue Dues', value: principal.appliedToDues, formatter: money, tone: 'financial' },
    { label: 'Applied Directly to Principal', value: principal.appliedToPrincipal, formatter: money, tone: 'financial' },
    { label: 'New Principal Balance', value: principal.principalAfter, formatter: money, tone: 'financial' },
    { label: 'Monthly Installment (Unchanged)', value: principal.regularMonthlyPayment, formatter: money },
    { label: 'Expected Remaining Payments', value: principal.remainingPayments },
    { label: 'Expected Finish Date', value: principal.expectedFinishDate, formatter: formatDate },
  )
  if (penaltyHandling === 'waive') fields.push(
    { label: 'Penalty Handling', value: 'Waive penalty for this payment', wide: true },
    { label: 'Calculated Penalty to Waive', value: pick(payment, 'penaltyPreviewAmount'), formatter: money, tone: 'financial' },
    { label: 'Waiver Reason', value: pick(payment, 'penaltyWaiverReason'), wide: true },
    { label: 'Internal Notes', value: pick(payment, 'penaltyWaiverInternalNotes'), wide: true },
  )
  return fields
}

const PaymentDoubleCheck = ({ request, onConfirm, onCancel }) => {
  const data = request.data || {}
  const account = data.account || request.meta?.account || {}
  const current = data.currentPayment || null
  const payment = data.newPaymentValues || data.payment || data
  const steps = [
    { key: 'account', title: 'Account', content: <DoubleCheckSection title="Account" helper="Verify the buyer account for this payment." tone="blue"><DoubleCheckFields fields={[
      { label: 'Project', value: pick(account, 'project') },
      { label: account.unitCount > 1 ? 'Units' : 'Unit', value: pick(account, 'unit') },
      { label: 'Buyer', value: pick(account, 'buyer'), wide: true },
      { label: 'Account Reference', value: pick(account, 'accountReference'), wide: true },
    ]} /></DoubleCheckSection> },
    { key: 'payment', title: current ? 'Payment Changes' : 'Payment Details', content: <div className="space-y-4">{current ? <DoubleCheckSection title="Currently Saved Payment" helper="Use this only to compare with the edited values." tone="slate"><DoubleCheckFields fields={paymentFields(current)} /></DoubleCheckSection> : null}<DoubleCheckSection title={current ? 'New Payment Values' : 'Payment Details'} helper="Verify every payment value that will be posted." tone="amber"><DoubleCheckFields fields={paymentFields(payment)} /></DoubleCheckSection></div> },
  ]
  return <DoubleCheckShell title={request.title || (current ? 'Review Payment Changes' : 'Review SOA Payment')} description={request.description || 'Verify the account and payment values before posting.'} confirmLabel={request.confirmLabel || (current ? 'Confirm & Save Payment Changes' : 'Confirm & Add Payment')} summary={request.summary || [pick(account, 'buyer'), pick(account, 'unit')].filter(Boolean).join(' · ')} steps={steps} onConfirm={onConfirm} onCancel={onCancel} />
}

export default PaymentDoubleCheck



