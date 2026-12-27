import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePrincipalPrepayment, validatePrincipalQuote } from '../services/principalPrepayment.service.js';

const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
const financed = 600000;
const amount = 13346.67;
const date = '2025-12-01';

function fixture({ interestRate = 12, paidCurrent = 0, penalty = 0, overdue = false } = {}) {
  const monthly = interestRate ? amount : 10000;
  let balance = financed;
  const snapshots = new Map();
  const rows = Array.from({ length: 60 }, (_, index) => {
    const id = index + 1;
    const interest = round(balance * interestRate / 1200);
    const principal = id === 60 ? balance : round(monthly - interest);
    const due = round(principal + interest);
    balance = round(balance - principal);
    const paid = id < (overdue ? 23 : 24) ? due : id === 24 ? paidCurrent : 0;
    snapshots.set(id, {
      baseDueAmount: due, unpaidBaseAmount: round(due - paid),
      outstandingPenaltyAmount: id === 23 ? penalty : 0, paidPenaltyAmount: 0,
    });
    return {
      lot_project_payment_schedule_id: id, description: `${id} Monthly Payment`,
      due_date: new Date(Date.UTC(2024, index, 1)).toISOString().slice(0, 10),
      due_amount: due, principal_amount: principal, interest_amount: interest, amount_paid: paid,
    };
  });
  return { rows, snapshots, effectiveDate: date, terms: {
    monthlyAmortization: monthly, monthlyTerms: 60, annualInterestRate: interestRate, modeOfPayment: 'installment',
  } };
}

test('600,000 reducing-balance example settles month 24 and ends after 26 more payments', () => {
  const input = fixture();
  const plan = calculatePrincipalPrepayment({ ...input, totalReceived: 113346.67 });
  assert.equal(plan.summary.valid, true);
  assert.equal(plan.summary.appliedToDues, 13346.67);
  assert.equal(plan.summary.principalBefore, 401834.86);
  assert.equal(plan.summary.appliedToPrincipal, 100000);
  assert.equal(plan.summary.principalAfter, 301834.86);
  assert.equal(plan.summary.regularMonthlyPayment, amount);
  assert.equal(plan.summary.remainingPayments, 26);
  assert.equal(plan.summary.originalMaturityDate, '2028-12-01');
  assert.equal(plan.summary.expectedFinishDate, '2028-02-01');
  assert.equal(plan.summary.nextInterest, 3018.35);
  assert.equal(plan.summary.finalPayment, 10231.33);
  assert.equal(plan.revised.every(row => row.amount_paid === 0), true);
  assert.equal(round(plan.revised.reduce((sum, row) => sum + row.interest, 0)), 42063.22);
  assert.doesNotThrow(() => validatePrincipalQuote(plan, plan.quoteKey));
  assert.throws(() => validatePrincipalQuote(plan, 'stale'), { code: 'PRINCIPAL_PAYMENT_QUOTE_CHANGED' });
});

test('already-paid and partially paid bills use only remaining dues and the full normal installment minimum', () => {
  const paid = calculatePrincipalPrepayment({ ...fixture({ paidCurrent: amount }), totalReceived: amount });
  assert.equal(paid.summary.appliedToDues, 0);
  assert.equal(paid.summary.appliedToPrincipal, amount);
  const insufficient = calculatePrincipalPrepayment({ ...fixture({ paidCurrent: 5000 }), totalReceived: 21693.33 });
  assert.equal(insufficient.summary.unpaidDues, 8346.67);
  assert.equal(insufficient.summary.minimumExtra, amount);
  assert.throws(() => validatePrincipalQuote(insufficient, insufficient.quoteKey), { code: 'INSUFFICIENT_EXTRA_PRINCIPAL' });
});

test('overdue dues, penalties and interest are allocated before principal', () => {
  const plan = calculatePrincipalPrepayment({ ...fixture({ overdue: true, penalty: 100 }), totalReceived: 126793.34 });
  assert.equal(plan.summary.appliedToDues, 26793.34);
  assert.equal(plan.summary.appliedToPrincipal, 100000);
  assert.equal(plan.dues[0].penalty, 100);
  assert.ok(plan.dues.every(due => due.interest > 0));
  assert.equal(plan.summary.principalAfter, 301834.86);
});

test('a payment between due dates keeps earned interest and recalculates the next scheduled interest', () => {
  const input = fixture({ paidCurrent: amount });
  const plan = calculatePrincipalPrepayment({ ...input, effectiveDate: '2025-12-15', totalReceived: 100000 });
  assert.deepEqual(plan.dues, []);
  assert.equal(plan.summary.principalAfter, 301834.86);
  assert.equal(plan.revised[0].due_date, '2026-01-01');
  assert.equal(plan.summary.nextInterest, 3018.35);
});

test('interest-free installments shorten and a payoff requires Full Payment', () => {
  const input = fixture({ interestRate: 0 });
  const plan = calculatePrincipalPrepayment({ ...input, totalReceived: 110000 });
  assert.equal(plan.summary.principalAfter, 260000);
  assert.equal(plan.summary.remainingPayments, 26);
  assert.equal(plan.summary.regularMonthlyPayment, 10000);
  assert.equal(plan.summary.nextInterest, 0);
  for (const totalReceived of [370000, 400000]) {
    const payoff = calculatePrincipalPrepayment({ ...input, totalReceived });
    assert.throws(() => validatePrincipalQuote(payoff, payoff.quoteKey), { code: 'FULL_PAYMENT_REQUIRED' });
  }
});

test('interest-free prepayment preserves the first two fully paid future installments', () => {
  const effectiveDate = '2026-12-27';
  const regular = 57200;
  const rows = Array.from({ length: 12 }, (_, index) => ({
    lot_project_payment_schedule_id: index + 1,
    description: `${index + 1} Monthly Payment`,
    due_date: new Date(Date.UTC(2027, index + 2, 27)).toISOString().slice(0, 10),
    schedule_status: index < 2 ? 'Paid' : 'Unpaid',
    amount_paid: index < 2 ? regular : 0,
    due_amount: regular,
    principal_amount: regular,
    interest_amount: 0,
  }));
  const monthlyTerms = rows.length;
  const terms = { modeOfPayment: 'installment', monthlyTerms, monthlyAmortization: regular, annualInterestRate: 0 };
  const snapshots = new Map(rows.map(row => [row.lot_project_payment_schedule_id, {
    baseDueAmount: regular, unpaidBaseAmount: regular - row.amount_paid, outstandingPenaltyAmount: 0,
  }]));
  const downpayment = { ...rows[0], lot_project_payment_schedule_id: 99, description: '3rd Downpayment', due_date: '2027-02-27' };
  snapshots.set(99, { baseDueAmount: regular, unpaidBaseAmount: 0, outstandingPenaltyAmount: 0 });
  const input = { rows: [downpayment, ...rows], snapshots, terms, effectiveDate, totalReceived: regular };
  const plan = calculatePrincipalPrepayment(input);
  assert.deepEqual(plan.preserved, [99, 1, 2]);
  assert.equal(plan.replaced[0], rows[2]);
  assert.equal(plan.summary.appliedToDues, 0);
  assert.equal(plan.summary.principalBefore, 572000);
  assert.equal(plan.summary.principalAfter, 514800);
  assert.equal(plan.summary.remainingPayments, 9);
  assert.equal(plan.summary.expectedFinishDate, '2028-01-27');
  assert.throws(() => calculatePrincipalPrepayment({ ...input, terms: { ...terms, annualInterestRate: 12 } }), {
    code: 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED',
  });
});

test('unrecognized interest schedules and already-posted advance installments require review', () => {
  const input = fixture();
  input.rows[24].interest_amount = 1;
  assert.throws(() => calculatePrincipalPrepayment(input), /supported interest-free or monthly reducing-balance/);
  input.rows[24].amount_paid = 1;
  assert.throws(() => calculatePrincipalPrepayment(input), { code: 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED' });
});
