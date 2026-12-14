import {
  canPaySoaSchedule,
  getPendingSoaPaymentStage,
  scheduledPaymentTypes,
  soaPaymentPrerequisiteMessage,
} from '../../../CLIENT/shared/soaPaymentSequence.js';

export function resolveNewSoaPaymentType(rows, scheduleId, requestedType) {
  const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
  if (!rows.length) throw conflict('No active SOA schedule is available for this account.');
  if (requestedType === 'full_payment') return requestedType;

  const pendingStage = getPendingSoaPaymentStage(rows);
  if (requestedType === 'balloon') {
    if (pendingStage) throw conflict(soaPaymentPrerequisiteMessage(pendingStage));
    return requestedType;
  }

  if (!scheduleId) throw conflict('Select an unpaid SOA row for this payment.');
  const target = rows.find(row => row.id === scheduleId);
  if (!target || target.unpaid < 0.01) throw conflict('This SOA row is no longer payable. Refresh the statement and select an unpaid row.');
  if (!canPaySoaSchedule(target.type, pendingStage)) {
    throw conflict(pendingStage ? soaPaymentPrerequisiteMessage(pendingStage) : 'Select a payable SOA row for this payment.');
  }

  const paymentType = scheduledPaymentTypes[target.type];
  const requestedScheduledType = requestedType === 'advance_payment' ? 'monthly_amortization' : requestedType;
  if (requestedScheduledType !== 'other' && requestedScheduledType !== paymentType) {
    throw conflict('The payment type must match the selected SOA row. Refresh the statement and select the row again.');
  }
  return paymentType;
}
