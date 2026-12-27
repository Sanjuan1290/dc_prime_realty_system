import { createHash } from 'node:crypto';
import {
  buildBalloonAdjustedMonthlyRows, columnExists, getComputedSoaTerms, getExistingSoaScheduleRows,
  getLatestPrincipalPayment, getListingPenaltySnapshots, getStoredRowDiscountAmount, getStoredScheduleType, plainDate,
} from '../controllers/Lot_Projects/_shared/lotProject.shared.js';
import { readPrincipalPayment } from '../utils/principalPayment.js';

const cents = value => Math.round(Number(value || 0) * 100);
const money = value => value / 100;
const conflict = (message, code = 'PRINCIPAL_PAYMENT_UNAVAILABLE') => Object.assign(new Error(message), { statusCode: 409, code });
const pesos = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
const rowId = row => Number(row.lot_project_payment_schedule_id);
const paymentFields = ['amount_paid', 'date_paid', 'reference_id', 'schedule_status', 'paid_penalty_amount', 'paid_interest_amount', 'paid_principal_amount', 'beginning_balance', 'ending_balance'];

export function calculatePrincipalPrepayment({ rows, snapshots, terms, effectiveDate, totalReceived = 0, previous = null, originalMaturityDate = null, contract = {} }) {
  const monthly = rows.filter(row => getStoredScheduleType(row) === 'monthly');
  const futureMonthly = monthly.filter(row => plainDate(row.due_date, '') > effectiveDate);
  if (terms.modeOfPayment !== 'installment' || !futureMonthly.length || monthly.some(row => !row.due_date)) {
    throw conflict('Extra principal requires an installment account with a dated remaining monthly schedule.');
  }
  const monthlyRate = Number(terms.annualInterestRate) / 1200;
  const preservedScheduleIds = new Set(rows.filter(row => {
    const snapshot = snapshots.get(rowId(row));
    return plainDate(row.due_date, '') > effectiveDate && row.schedule_status === 'Paid' && snapshot
      && !cents(snapshot.unpaidBaseAmount) && !cents(snapshot.outstandingPenaltyAmount);
  }).map(rowId));
  const future = futureMonthly.filter(row => !preservedScheduleIds.has(rowId(row)));
  if (future.some(row => cents(row.amount_paid) > 0)
    || futureMonthly.some(row => preservedScheduleIds.has(rowId(row)) && (monthlyRate !== 0 || cents(row.interest_amount) !== 0))) {
    throw conflict('An advance installment has accrued interest or is partially paid. Accounting must review it before applying extra principal.', 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED');
  }
  if (!future.length) throw conflict('There are no unpaid future installments to revise.');
  const regular = cents(previous?.summary.regularMonthlyPayment ?? terms.monthlyAmortization);
  const principal = future.reduce((sum, row) => sum + cents(row.principal_amount), 0);
  if (regular <= 0 || principal <= 0) throw conflict('There is no financed principal available for an extra payment.');
  let balance = principal;
  for (const row of future) {
    const rowPrincipal = cents(row.principal_amount);
    const rowInterest = cents(row.interest_amount);
    if (Math.abs(rowInterest - Math.round(balance * monthlyRate)) > 1
      || Math.abs(cents(row.due_amount) - rowPrincipal - rowInterest) > 1) {
      throw conflict('The saved schedule does not match the supported interest-free or monthly reducing-balance calculation. Accounting must review the contract.');
    }
    balance -= rowPrincipal;
  }
  const dues = [];
  let reductionFromEarlierDues = 0;
  for (const row of rows) {
    const kind = getStoredScheduleType(row);
    const dueDate = plainDate(row.due_date, null);
    const snapshot = snapshots.get(rowId(row));
    const unpaid = Math.max(0, cents(snapshot?.unpaidBaseAmount));
    const penalty = Math.max(0, cents(snapshot?.outstandingPenaltyAmount));
    if (dueDate && dueDate > effectiveDate) {
      if (['reservation', 'downpayment'].includes(kind) && unpaid + penalty > 0) {
        throw conflict('Finish the reservation and downpayment schedule before paying extra toward financed principal.');
      }
      continue;
    }
    if (!unpaid && !penalty) continue;
    const basePaid = Math.max(0, cents(snapshot.baseDueAmount) - unpaid);
    const interest = Math.min(unpaid, Math.max(0, cents(row.interest_amount) - basePaid));
    const principalApplied = kind === 'legal_misc' ? 0 : unpaid - interest;
    const cashPrincipalDue = Math.max(0, cents(snapshot.baseDueAmount) - cents(row.interest_amount));
    const discount = cents(getStoredRowDiscountAmount(row, contract));
    const newDiscountCredit = cashPrincipalDue > 0 ? Math.round(discount * principalApplied / cashPrincipalDue) : 0;
    const beginningBalance = Math.max(0, cents(row.beginning_balance) - reductionFromEarlierDues);
    reductionFromEarlierDues += principalApplied + newDiscountCredit;
    const endingBalance = Math.max(0, cents(row.ending_balance) - reductionFromEarlierDues);
    dues.push({
      scheduleId: rowId(row), kind, amount: money(unpaid + penalty), interest: money(interest), penalty: money(penalty),
      principal: money(principalApplied), beginningBalance: money(beginningBalance), endingBalance: money(endingBalance),
      paidPenalty: Number(snapshot.paidPenaltyAmount || 0),
      before: Object.fromEntries(paymentFields.map(key => [key, row[key] ?? null])),
    });
  }
  const due = dues.reduce((sum, row) => sum + cents(row.amount), 0);
  const received = cents(totalReceived);
  const extra = received - due;
  const fullPaymentRequired = extra >= principal;
  const valid = extra >= regular && !fullPaymentRequired;
  const revised = valid ? buildBalloonAdjustedMonthlyRows(future, {
    financedBalance: money(principal), monthlyAmortization: money(regular), annualInterestRate: terms.annualInterestRate,
  }, money(extra)).rows.filter(row => !row.cancelled) : [];
  if (valid && (!revised.length || revised.some(row => cents(row.dueAmount) > regular))) {
    throw conflict('The revised schedule cannot preserve the regular monthly installment.');
  }
  const summary = {
    effectiveDate, totalReceived: money(received), unpaidDues: money(due),
    appliedToDues: money(Math.min(received, due)), minimumExtra: money(regular), regularMonthlyPayment: money(regular),
    appliedToPrincipal: valid ? money(extra) : null,
    principalBefore: money(principal), principalAfter: valid ? money(principal - extra) : null,
    remainingPayments: valid ? revised.length : null, expectedFinishDate: plainDate(revised.at(-1)?.due_date, null),
    originalTerm: previous?.summary.originalTerm ?? terms.monthlyTerms,
    originalMaturityDate: previous?.summary.originalMaturityDate ?? originalMaturityDate ?? plainDate(monthly.at(-1).due_date),
    finalPayment: revised.at(-1)?.dueAmount ?? null,
    nextInterest: revised[0]?.interest ?? null,
    valid, fullPaymentRequired,
    message: fullPaymentRequired ? 'This amount would settle the financed principal. Use the dated Full Payment quote and confirmation.'
      : valid ? null : `Pay ${pesos.format(money(due))} in current and overdue dues plus at least ${pesos.format(money(regular))} toward principal.`,
  };
  const preserved = [...preservedScheduleIds];
  const quoteKey = createHash('sha256').update(JSON.stringify([summary, dues, revised.map(row => [rowId(row), row.dueAmount, row.interest]), preserved])).digest('hex');
  return { version: 1, summary, quoteKey, dues, replaced: future, revised, preserved };
}

export async function assertPrincipalChronology(connection, listing, effectiveDate, paymentId = null) {
  const [later] = await connection.query(
    `SELECT lot_project_payment_id FROM lot_project_payments
     WHERE lot_project_account_id = ? AND lot_project_payment_status = 'Verified'
     AND (lot_project_payment_date > ? OR (lot_project_payment_date = ? AND ? IS NOT NULL AND lot_project_payment_id > ?))
     LIMIT 1`,
    [listing.lot_project_account_id, effectiveDate, effectiveDate, paymentId, paymentId],
  );
  if (later.length) throw conflict('Later verified payments depend on this schedule. Use Accounting payment corrections to resolve those receipts before posting this change.', 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED');
}

export async function quotePrincipalPrepayment(connection, listing, paymentDate, amount, { paymentId = null } = {}) {
  if (listing.account_status !== 'active' || listing.lot_project_listing_sold_substatus === 'fully_paid') {
    throw conflict('Only an active installment buyer account with an unpaid balance can accept extra principal.');
  }
  if (!(await columnExists(connection, 'lot_project_payments', 'lot_project_payment_principal_json'))
      || !(await columnExists(connection, 'lot_project_payment_schedules', 'principal_prepayment_retired'))) {
    throw conflict('Apply the Extra Payment to Principal database migration before using this option.');
  }
  await assertPrincipalChronology(connection, listing, paymentDate, paymentId);
  const previous = await getLatestPrincipalPayment(connection, listing, { excludePaymentId: paymentId });
  if (previous && paymentDate < previous.summary.effectiveDate) {
    throw conflict('The payment date precedes an existing principal payment. Use Accounting payment corrections.', 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED');
  }
  const [[profile]] = await connection.query('SELECT * FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ?', [listing.lot_project_client_profile_id]);
  const context = { ...listing, ...profile };
  const rows = await getExistingSoaScheduleRows(connection, listing.lot_project_id, listing.lot_project_listing_id,
    listing.lot_project_client_profile_id, listing.lot_project_account_id);
  const method = String(context.soa_interest_method || '').toLowerCase();
  if (method && !['reducing_balance', 'monthly_reducing_balance', 'none', 'interest_free'].includes(method)) {
    throw conflict('The saved contract interest method is unavailable for extra principal.');
  }
  const snapshots = await getListingPenaltySnapshots(connection, listing.lot_project_id, listing.lot_project_listing_id, context, rows, paymentDate);
  const originalRows = previous ? [] : await getExistingSoaScheduleRows(connection, listing.lot_project_id,
    listing.lot_project_listing_id, listing.lot_project_client_profile_id, listing.lot_project_account_id, { includeCancelled: true });
  const originalMaturityDate = plainDate(originalRows.findLast(row => !Number(row.principal_prepayment_retired)
    && getStoredScheduleType(row) === 'monthly')?.due_date, null);
  return calculatePrincipalPrepayment({ rows, snapshots, terms: getComputedSoaTerms(context, rows), effectiveDate: paymentDate,
    totalReceived: amount, previous, originalMaturityDate, contract: context });
}

export function validatePrincipalQuote(plan, quoteKey) {
  if (!plan.summary.valid) throw conflict(plan.summary.message, plan.summary.fullPaymentRequired ? 'FULL_PAYMENT_REQUIRED' : 'INSUFFICIENT_EXTRA_PRINCIPAL');
  if (plan.quoteKey !== quoteKey) throw conflict('The principal payment quote changed. Refresh the preview and confirm the new allocation.', 'PRINCIPAL_PAYMENT_QUOTE_CHANGED');
}

export async function assertPaymentAfterPrincipalCheckpoint(connection, listing, paymentDate, paymentId = null) {
  const latest = await getLatestPrincipalPayment(connection, listing);
  if (latest && (paymentDate < latest.summary.effectiveDate
      || (paymentDate === latest.summary.effectiveDate && paymentId !== null && paymentId <= latest.paymentId))) {
    throw conflict('An extra principal payment already changed this schedule. Use Accounting payment corrections to resolve dependent receipts newest first.', 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED');
  }
}

export async function postPrincipalPrepayment(connection, listing, paymentId, reference, plan, { previousVersions = [] } = {}) {
  const [[payment]] = await connection.query(
    `SELECT lot_project_payment_status, lot_project_payment_amount, lot_project_payment_type
       FROM lot_project_payments WHERE lot_project_payment_id = ? AND lot_project_account_id = ? FOR UPDATE`,
    [paymentId, listing.lot_project_account_id],
  );
  if (payment?.lot_project_payment_status !== 'Verified' || payment.lot_project_payment_type !== 'extra_principal'
      || cents(payment.lot_project_payment_amount) !== cents(plan.summary.totalReceived)) {
    throw conflict('Only a verified payment matching the confirmed extra principal allocation can revise the SOA.');
  }
  const paymentDate = plan.summary.effectiveDate;
  for (const due of plan.dues) {
    const paid = money(cents(due.before.amount_paid) + cents(due.amount));
    const interest = Number(due.before.paid_interest_amount || 0) + due.interest;
    const principal = Number(due.before.paid_principal_amount || 0) + due.principal;
    await connection.query(
      `UPDATE lot_project_payment_schedules
       SET amount_paid = ?, date_paid = ?, reference_id = ?, schedule_status = 'Paid',
           paid_penalty_amount = ?, paid_interest_amount = ?, paid_principal_amount = ?, beginning_balance = ?, ending_balance = ?
       WHERE lot_project_payment_schedule_id = ? AND lot_project_account_id = ?`,
      [paid, paymentDate, reference, due.paidPenalty + due.penalty, interest, principal, due.beginningBalance,
        due.endingBalance, due.scheduleId, listing.lot_project_account_id],
    );
    await connection.query(
      'INSERT INTO lot_project_payment_allocations (lot_project_payment_id, lot_project_payment_schedule_id, applied_amount) VALUES (?, ?, ?)',
      [paymentId, due.scheduleId, due.amount],
    );
  }
  const replaced = plan.replaced.map(row => ({ id: rowId(row), status: row.schedule_status }));
  await connection.query(
    `UPDATE lot_project_payment_schedules SET schedule_status = 'Cancelled', principal_prepayment_retired = 1
      WHERE lot_project_account_id = ? AND lot_project_payment_schedule_id IN (?)`,
    [listing.lot_project_account_id, replaced.map(row => row.id)],
  );
  // Share the existing generation key with paid rows so existing account-scoped
  // reports and receipt links continue to use the same paid schedule IDs.
  const created = [];
  for (const row of plan.revised) {
    const [result] = await connection.query(
      `INSERT INTO lot_project_payment_schedules (
         lot_project_id, lot_project_listing_id, lot_project_client_profile_id, lot_project_account_id,
         due_date, description, beginning_balance, due_amount, interest_amount, principal_amount,
         monthly_amortization_amount, ending_balance, schedule_status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Unpaid', ?)`,
      [listing.lot_project_id, listing.lot_project_listing_id, listing.lot_project_client_profile_id, listing.lot_project_account_id,
        row.due_date, row.description, plan.summary.principalAfter, row.dueAmount, row.interest, row.principalAmount,
        row.monthlyAmortizationAmount, plan.summary.principalAfter, row.created_at],
    );
    created.push(result.insertId);
  }
  const record = { version: 1, summary: plan.summary, dues: plan.dues, replaced, created, preserved: plan.preserved, previousVersions };
  await connection.query('UPDATE lot_project_payments SET lot_project_payment_principal_json = ? WHERE lot_project_payment_id = ?',
    [JSON.stringify(record), paymentId]);
  return record;
}

export async function restorePrincipalPrepayment(connection, listing, payment) {
  const record = readPrincipalPayment(payment.lot_project_payment_principal_json);
  if (!record) return null;
  const paymentId = Number(payment.lot_project_payment_id);
  await assertPrincipalChronology(connection, listing, record.summary.effectiveDate, paymentId);
  const accountId = listing.lot_project_account_id;
  await connection.query(
    `UPDATE lot_project_payment_schedules SET schedule_status = 'Cancelled', principal_prepayment_retired = 1
     WHERE lot_project_account_id = ? AND lot_project_payment_schedule_id IN (?)`, [accountId, record.created],
  );
  for (const row of record.replaced) {
    await connection.query(
      'UPDATE lot_project_payment_schedules SET schedule_status = ?, principal_prepayment_retired = 0 WHERE lot_project_payment_schedule_id = ? AND lot_project_account_id = ?',
      [row.status, row.id, accountId],
    );
  }
  for (const due of record.dues) {
    await connection.query(
      `UPDATE lot_project_payment_schedules SET ${paymentFields.map(key => `${key} = ?`).join(', ')}
       WHERE lot_project_payment_schedule_id = ? AND lot_project_account_id = ?`,
      [...paymentFields.map(key => due.before[key]), due.scheduleId, accountId],
    );
  }
  await connection.query('DELETE FROM lot_project_payment_allocations WHERE lot_project_payment_id = ?', [paymentId]);
  return record;
}
