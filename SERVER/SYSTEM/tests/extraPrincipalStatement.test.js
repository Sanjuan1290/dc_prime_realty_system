import test from 'node:test';
import assert from 'node:assert/strict';
import { createExtraPrincipalRows, recomputeComputedSoaBalances } from '../controllers/Lot_Projects/_shared/lotProject.shared.js';
import { summarizeSoaFinancials } from '../services/accountFinancialSnapshot.service.js';

const paymentDate = '2026-12-27';
const contract = { principalTcp: 858000 };
const referenceId = 'CASH-20261227-LA1806-P360002';
const advanceDues = [50000, 40533.33, 40533.33, 40533.34, 57200, 57200];
const dueDate = index => new Date(Date.UTC(2026, 11 + index, 27)).toISOString().slice(0, 10);
const paidRows = advanceDues.map((amount, index) => ({
  id: index + 1,
  scheduleType: index === 0 ? 'reservation' : index < 4 ? 'downpayment' : 'monthly',
  dueDate: dueDate(Math.max(0, index - 1)),
  datePaid: paymentDate,
  paymentId: [300001, 300002, 330001, 330002, 330003, 360001][index],
  dueAmount: amount,
  principalAmount: amount,
  amountPaid: amount,
  paidPrincipalAmount: amount,
  status: 'Paid',
}));
const revisedRows = [...Array(7).fill(57200), 21600].map((amount, index) => ({
  id: index + 7,
  scheduleType: 'monthly',
  dueDate: dueDate(index + 5),
  dueAmount: amount,
  principalAmount: amount,
  status: 'Unpaid',
}));
const receipt = {
  paymentId: 360002, paymentDate, referenceId, paymentTypeValue: 'extra_principal', status: 'Verified', amount: 150000,
  principalPayment: { appliedToDues: 0, appliedToPrincipal: 150000, principalBefore: 572000, principalAfter: 422000,
    originalMaturityDate: '2028-02-27', regularMonthlyPayment: 57200 },
};

test('LA-1806 statement applies one extra-principal receipt after the same-day advance allocations', () => {
  const rows = recomputeComputedSoaBalances([
    ...revisedRows, ...paidRows, ...createExtraPrincipalRows([receipt, receipt], paymentDate),
  ].map(row => ({ ...row })), contract, { preserveScheduledAmounts: true });
  const verifiedPayments = [...advanceDues.map(amount => ({ amount, status: 'Verified' })), receipt];
  const summary = summarizeSoaFinancials({ soaRows: rows, payments: verifiedPayments, asOfDate: paymentDate });
  assert.equal(rows[5].endingBalance, 572000);
  assert.deepEqual(rows.filter(row => row.scheduleType === 'extra_principal').map(row => ({
    datePaid: row.datePaid, referenceId: row.referenceId, amountPaid: row.amountPaid,
    totalDue: row.totalDue, endingBalance: row.endingBalance,
  })), [{ datePaid: paymentDate, referenceId, amountPaid: 150000, totalDue: 0, endingBalance: 422000 }]);
  assert.equal(rows.at(-1).endingBalance, 422000);
  assert.equal(summary.verifiedCollections, 436000);
  assert.equal(summary.remainingLotPrincipal, 422000);
  assert.equal(summary.totalAccountOutstanding, 422000);
  assert.equal(summary.overdueRowCount, 0);
  assert.equal(summary.remainingMonthlyPayments, 8);
  assert.equal(summary.regularMonthlyPayment, 57200);
  assert.equal(summary.expectedFinishDate, '2027-12-27');
  assert.equal(summary.originalMaturityDate, '2028-02-27');
  assert.deepEqual(rows.slice(7).map(row => row.dueAmount), revisedRows.map(row => row.dueAmount));
});

test('non-verified and later-dated extra principal never appears in the active statement', () => {
  const payments = ['Pending', 'Rejected', 'Cancelled'].map((status, index) => ({ ...receipt, paymentId: index + 1, status }));
  payments.push({ ...receipt, paymentDate: '2026-12-28' });
  assert.deepEqual(createExtraPrincipalRows(payments, paymentDate), []);
});
