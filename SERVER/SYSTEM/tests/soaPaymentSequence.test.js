import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveNewSoaPaymentType } from '../services/soaPaymentSequence.service.js';

const schedules = (reservation, downpayment) => [
  { id: 1, type: 'monthly', unpaid: 43958.33 },
  { id: 2, type: 'reservation', unpaid: reservation },
  { id: 3, type: 'downpayment', unpaid: downpayment },
  { id: 4, type: 'legal_misc', unpaid: 1000 },
];

test('a partly paid reservation blocks downpayment, monthly and balloon payments', () => {
  const rows = schedules(0.01, 25000);
  assert.throws(() => resolveNewSoaPaymentType(rows, 3, 'downpayment'), /reservation fee in full/);
  assert.throws(() => resolveNewSoaPaymentType(rows, 1, 'monthly_amortization'), /reservation fee in full/);
  assert.throws(() => resolveNewSoaPaymentType(rows, null, 'balloon'), /reservation fee in full/);
  assert.equal(resolveNewSoaPaymentType(rows, 2, 'other'), 'reservation');
  assert.equal(resolveNewSoaPaymentType(rows, 4, 'other'), 'legal_misc');
  assert.equal(resolveNewSoaPaymentType(rows, null, 'full_payment'), 'full_payment');
});

test('every downpayment installment must be paid before monthly or balloon payments', () => {
  const rows = [...schedules(0, 0), { id: 5, type: 'downpayment', unpaid: 100 }];
  assert.throws(() => resolveNewSoaPaymentType(rows, 1, 'advance_payment'), /downpayment in full/);
  assert.throws(() => resolveNewSoaPaymentType(rows, null, 'balloon'), /downpayment in full/);
  assert.equal(resolveNewSoaPaymentType(rows, 5, 'other'), 'downpayment');
});

test('monthly type comes from the schedule and validates the selected row', () => {
  const rows = schedules(0, 0);
  assert.equal(resolveNewSoaPaymentType(rows, 1, 'advance_payment'), 'monthly_amortization');
  assert.equal(resolveNewSoaPaymentType(rows, null, 'balloon'), 'balloon');
  assert.throws(() => resolveNewSoaPaymentType(rows, 1, 'reservation'), /must match the selected SOA row/);
  assert.throws(() => resolveNewSoaPaymentType(rows, 2, 'reservation'), /no longer payable/);
  assert.throws(() => resolveNewSoaPaymentType(rows, 99, 'monthly_amortization'), /no longer payable/);
  assert.throws(() => resolveNewSoaPaymentType(rows, null, 'other'), /Select an unpaid SOA row/);
});
