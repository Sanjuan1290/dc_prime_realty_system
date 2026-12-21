import {
  addMonthsToDate, getComputedSoaTerms, getMonthlyAmortizationAmount, getOrdinalLabel,
  getStoredRowDiscountInfo, getStoredScheduleType, plainDate,
} from '../controllers/Lot_Projects/_shared/lotProject.shared.js';

const cents = (value) => Math.round(Number(value || 0) * 100);
const money = (value) => value / 100;
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };
const isInstallment = (row) => ['monthly', 'downpayment'].includes(row.type);
const lastDate = (rows) => rows.map((row) => row.dueDate).filter(Boolean).sort().at(-1) || null;
const firstDate = (rows) => rows.map((row) => row.dueDate).filter(Boolean).sort()[0] || null;

export function normalizeRestructuringProposal(input = {}) {
  const text = (key) => typeof input?.[key] === 'string' ? input[key].trim() : '';
  const count = (key, minimum) => {
    const value = input?.[key];
    const parsed = Number(value);
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' ||
        !Number.isInteger(parsed) || parsed < minimum || parsed > 600) {
      fail('Enter valid installment counts, up to 600.');
    }
    return parsed;
  };
  const nextDueDate = text('nextDueDate');
  const parsedDate = new Date(`${nextDueDate}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDueDate) || !Number.isFinite(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== nextDueDate || nextDueDate >= '9950-01-01') {
    fail('Enter a valid next due date.');
  }
  const reason = text('reason');
  const buyerConsent = text('buyerConsent');
  const overdueArrangement = text('overdueArrangement');
  if (reason.length < 5 || reason.length > 1000) fail('Enter a restructuring reason of 5 to 1,000 characters.');
  if (buyerConsent.length < 5 || buyerConsent.length > 1000) fail('Identify the signed buyer consent or its document reference.');
  if (overdueArrangement.length > 1000) fail('Keep the overdue arrangement within 1,000 characters.');
  return {
    monthlyTotal: count('monthlyTotal', 0),
    requestedDownpaymentRemaining: count('requestedDownpaymentRemaining', 0),
    nextDueDate, reason, buyerConsent, overdueArrangement,
  };
}

export function buildRestructuringPlan({ profile, schedules, payments, allocations, reliefScheduleIds, penalties, proposal, today, previousSummary }) {
  const terms = getComputedSoaTerms(profile, schedules);
  if (terms.modeOfPayment === 'cash') fail('Restructuring requires an active installment contract.', 409);
  // The saved reservation rate is the agreed rate, including an agreed zero rate.
  const annualRate = Number(profile.soa_annual_interest_rate ?? terms.annualInterestRate);
  if (!Number.isFinite(annualRate) || annualRate < 0) fail('The contract interest rate must be reconciled first.', 409);

  const fundedIds = new Set(payments.filter((payment) => payment.lot_project_payment_status === 'Verified')
    .map((payment) => Number(payment.lot_project_payment_id)));
  const allocationsByRow = new Map();
  const allocationsByPayment = new Map();
  const referencedRows = new Set(payments.map((payment) => Number(payment.lot_project_payment_schedule_id)).filter(Boolean));
  for (const id of reliefScheduleIds) referencedRows.add(id);
  for (const allocation of allocations) {
    const scheduleId = Number(allocation.lot_project_payment_schedule_id);
    const paymentId = Number(allocation.lot_project_payment_id);
    referencedRows.add(scheduleId);
    if (!fundedIds.has(paymentId)) continue;
    const amount = cents(allocation.applied_amount);
    allocationsByRow.set(scheduleId, (allocationsByRow.get(scheduleId) || 0) + amount);
    allocationsByPayment.set(paymentId, (allocationsByPayment.get(paymentId) || 0) + amount);
  }

  let balloonPrincipal = 0;
  for (const payment of payments.filter((item) => fundedIds.has(Number(item.lot_project_payment_id)))) {
    const amount = cents(payment.lot_project_payment_amount);
    const allocated = allocationsByPayment.get(Number(payment.lot_project_payment_id)) || 0;
    if (payment.lot_project_payment_type === 'balloon' && !allocated) balloonPrincipal += amount;
    else if (allocated !== amount) fail('Verified payments and their allocations must be reconciled before restructuring.', 409);
  }

  const rows = schedules.map((row) => {
    const id = Number(row.lot_project_payment_schedule_id);
    const type = getStoredScheduleType(row);
    const dueDate = plainDate(row.due_date, null);
    const penalty = penalties.get(id) || {};
    const paid = cents(row.amount_paid);
    const paidPrincipal = cents(row.paid_principal_amount);
    const paidInterest = cents(row.paid_interest_amount);
    const interest = cents(row.interest_amount);
    const gross = type === 'legal_misc' ? 0 : cents(row.principal_amount);
    const discount = cents(getStoredRowDiscountInfo(row, profile).discountAmount);
    const penaltyOutstanding = cents(penalty.outstandingPenaltyAmount ?? Math.max(Number(row.penalty_amount) - Number(row.paid_penalty_amount), 0));
    const baseDue = cents(getStoredRowDiscountInfo({ ...row, penalty_amount: 0 }, profile).cashDueAmount);
    const principal = gross - discount - paidPrincipal;
    const interestOutstanding = interest - paidInterest;
    const outstanding = cents(penalty.unpaidBaseAmount ?? Math.max(money(baseDue - paid + cents(row.paid_penalty_amount)), 0)) + penaltyOutstanding;
    if (paid !== (allocationsByRow.get(id) || 0) || principal < 0 || interestOutstanding < 0 ||
        (type !== 'legal_misc' && outstanding !== principal + interestOutstanding + penaltyOutstanding)) {
      fail('The stored schedule and payment balances must be reconciled before restructuring.', 409);
    }
    const complete = outstanding === 0 && (paid > 0 || discount > 0 || ['Paid', 'Advance'].includes(row.schedule_status));
    const protectedRow = paid > 0 || complete || referencedRows.has(id) || penaltyOutstanding > 0 ||
      cents(row.penalty_amount) > 0 || cents(row.calculated_penalty_amount) > 0 || Boolean(penalty.reliefs?.length);
    return { id, type, dueDate, description: row.description, gross, discount, paid, paidPrincipal,
      paidInterest, principal, interestOutstanding, penaltyOutstanding, outstanding, complete, protectedRow };
  });
  const activeIds = new Set(rows.map(({ id }) => id));
  if ([...allocationsByRow.keys()].some((id) => !activeIds.has(id))) {
    fail('A verified payment points to an inactive installment. Reconcile the account first.', 409);
  }
  if (sum(rows, 'gross') + balloonPrincipal !== cents(terms.principalTcp)) {
    fail('The schedule principal does not reconcile to the saved contract price.', 409);
  }

  const overdue = rows.filter((row) => row.dueDate && row.dueDate < today && row.outstanding > 0);
  if (overdue.length && proposal.overdueArrangement.length < 5) {
    fail('Document the separate arrangement for overdue installments. Accounting Head approval is required.');
  }
  const replaced = rows.filter((row) => isInstallment(row) && row.dueDate > today && !row.protectedRow && row.outstanding > 0);
  if (!replaced.length) fail('This account has no unpaid future installments available to restructure.', 409);
  const replacedIds = new Set(replaced.map(({ id }) => id));
  const retained = rows.filter(({ id }) => !replacedIds.has(id));
  const lockedInstallments = retained.filter(isInstallment);
  const lastRetainedDueDate = lastDate(lockedInstallments);
  if (proposal.nextDueDate <= today || (lastRetainedDueDate && proposal.nextDueDate <= lastRetainedDueDate)) {
    fail('Choose a future due date after all retained installments.');
  }

  const monthlyRows = rows.filter((row) => row.type === 'monthly');
  const downpaymentRows = rows.filter((row) => row.type === 'downpayment');
  const lockedMonthly = retained.filter((row) => row.type === 'monthly');
  const lockedDownpayment = retained.filter((row) => row.type === 'downpayment');
  const completedMonthly = lockedMonthly.filter((row) => row.complete).length;
  const completedDownpayment = lockedDownpayment.filter((row) => row.complete).length;
  const monthlyCount = proposal.monthlyTotal - lockedMonthly.length;
  const downpaymentCount = proposal.requestedDownpaymentRemaining - (lockedDownpayment.length - completedDownpayment);
  const futureMonthly = replaced.filter((row) => row.type === 'monthly');
  const futureDownpayment = replaced.filter((row) => row.type === 'downpayment');
  const financedPrincipal = sum(futureMonthly, 'principal');
  const downpaymentPrincipal = sum(futureDownpayment, 'principal');
  const downpaymentDiscount = sum(futureDownpayment, 'discount');
  for (const [label, principal, count] of [
    ['monthly', financedPrincipal, monthlyCount], ['downpayment', downpaymentPrincipal, downpaymentCount],
  ]) {
    if (count < 0 || (principal === 0 && count !== 0) || (principal > 0 && (count < 1 || principal < count))) {
      fail(`Choose ${label} terms that cover the replaceable balance and keep all retained installments.`);
    }
  }
  const newRows = [];
  const addRow = (type, ordinal, principal, interest, discount = 0) => {
    newRows.push({
      type, dueDate: addMonthsToDate(proposal.nextDueDate, newRows.length),
      description: `${getOrdinalLabel(ordinal)} ${type === 'monthly' ? 'Monthly Payment' : 'Downpayment'}`,
      principalAmount: money(principal + discount), discountAmount: money(discount),
      interest: money(interest), dueAmount: money(principal + discount + interest),
      totalDue: money(principal + interest),
    });
  };
  for (let index = 0; index < downpaymentCount; index += 1) {
    const portion = (value) => Math.floor(value * (index + 1) / downpaymentCount) - Math.floor(value * index / downpaymentCount);
    addRow('downpayment', lockedDownpayment.length + index + 1, portion(downpaymentPrincipal), 0, portion(downpaymentDiscount));
  }
  const monthlyAmount = cents(getMonthlyAmortizationAmount(money(financedPrincipal), annualRate, monthlyCount));
  let remaining = financedPrincipal;
  for (let index = 0; index < monthlyCount; index += 1) {
    const interest = Math.round(remaining * annualRate / 1200);
    const termsAfter = monthlyCount - index - 1;
    const principal = termsAfter ? Math.min(Math.max(monthlyAmount - interest, 1), remaining - termsAfter) : remaining;
    addRow('monthly', lockedMonthly.length + index + 1, principal, interest);
    remaining -= principal;
  }
  if (newRows.length === replaced.length && newRows.every((row, index) => {
    const previous = replaced[index];
    return row.type === previous.type && row.dueDate === previous.dueDate &&
      cents(row.totalDue) === previous.outstanding && cents(row.interest) === previous.interestOutstanding;
  })) fail('The proposal leaves the future schedule unchanged.');

  const principal = sum(rows, 'principal');
  const retainedOpen = retained.filter((row) => row.outstanding > 0);
  const currentOpen = rows.filter((row) => row.outstanding > 0);
  const futureInterest = (items) => sum(items.filter((row) => row.dueDate >= today), 'interestOutstanding');
  const common = {
    completedMonthly, completedDownpayment, annualRate,
    outstandingPrincipal: money(principal), existingPenalties: money(sum(rows, 'penaltyOutstanding')),
    paidPrincipal: money(sum(rows, 'paidPrincipal') + balloonPrincipal),
    paidInterest: money(sum(rows, 'paidInterest')),
    startingDate: terms.startingDate, firstDueDate: terms.firstDueDate,
  };
  const before = {
    ...common, monthlyTotal: previousSummary?.monthlyTotal ?? terms.monthlyTerms, monthlyRemaining: monthlyRows.length - completedMonthly,
    downpaymentTotal: previousSummary?.downpaymentTotal ?? terms.downpaymentTerms,
    downpaymentRemaining: downpaymentRows.length - completedDownpayment,
    monthlyPayment: money(futureMonthly[0]?.outstanding || 0),
    futureInterest: money(futureInterest(rows)), nextDueDate: firstDate(currentOpen.filter((row) => row.dueDate > today)),
    maturityDate: lastDate(rows.filter(isInstallment)), totalOutstanding: money(sum(rows, 'outstanding')),
  };
  const after = {
    ...common, monthlyTotal: proposal.monthlyTotal, monthlyRemaining: proposal.monthlyTotal - completedMonthly,
    downpaymentTotal: lockedDownpayment.length + downpaymentCount, downpaymentRemaining: proposal.requestedDownpaymentRemaining,
    monthlyPayment: newRows.find((row) => row.type === 'monthly')?.totalDue || 0,
    futureInterest: money(futureInterest(retained)) + sum(newRows, 'interest'),
    nextDueDate: proposal.nextDueDate, maturityDate: lastDate([...lockedInstallments, ...newRows]),
    totalOutstanding: money(sum(retainedOpen, 'outstanding') + newRows.reduce((total, row) => total + cents(row.totalDue), 0)),
  };
  after.futureInterest = money(cents(after.futureInterest));
  const displayRetained = (row) => ({
    id: row.id, description: row.description, dueDate: row.dueDate, principal: money(row.principal),
    outstandingInterest: money(row.interestOutstanding), outstandingPenalty: money(row.penaltyOutstanding),
    totalDue: money(row.outstanding), overdue: Boolean(row.dueDate && row.dueDate < today),
  });
  return {
    before, after, newRows, retainedObligations: retainedOpen.map(displayRetained),
    replacedIds: [...replacedIds], hasOverdue: overdue.length > 0,
  };
}
