export const scheduledPaymentTypes = {
  reservation: 'reservation',
  downpayment: 'downpayment',
  monthly: 'monthly_amortization',
  legal_misc: 'legal_misc',
}

export function getPendingSoaPaymentStage(rows) {
  const pending = rows.filter(row => row.unpaid >= 0.01)
  if (pending.some(row => row.type === 'reservation')) return 'reservation'
  if (pending.some(row => row.type === 'downpayment')) return 'downpayment'
  return null
}

export function canPaySoaSchedule(type, pendingStage) {
  return Object.hasOwn(scheduledPaymentTypes, type)
    && (type === 'legal_misc' || !pendingStage || type === pendingStage)
}

export const soaPaymentPrerequisiteMessage = stage => stage === 'reservation'
  ? 'Pay the reservation fee in full before making the downpayment or paying installments.'
  : 'Pay the downpayment in full before making monthly or balloon payments.'
