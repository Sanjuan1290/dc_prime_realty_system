import test from 'node:test';
import assert from 'node:assert/strict';
import { planUnitCompanyProfit } from '../services/unitCompanyProfitAdjustment.service.js';

test('Company Profit is calculated from the rate and reconciles to the planned payout milestones', () => {
  const byRate = planUnitCompanyProfit({ basis: 'rate', value: '1.2', base: 10000 });
  assert.equal(byRate.amount, 120);
  const smallRate = planUnitCompanyProfit({ value: '0.0003', base: 10000 });
  assert.equal(smallRate.amount, 0.03);
  assert.ok(smallRate.stages.every(stage => stage.amount >= 0));
  assert.equal(smallRate.stages.reduce((sum, stage) => sum + Math.round(stage.amount * 100), 0), 3);
});

test('Company Profit rejects fixed amounts and out-of-range or overprecise rates', () => {
  assert.throws(() => planUnitCompanyProfit({ basis: 'amount', value: '2', base: 10000 }), /Enter a Company Profit rate/);
  for (const value of ['-1', '100.0001', '0.00001', '']) {
    assert.throws(() => planUnitCompanyProfit({ value, base: 10000 }), /Enter a Company Profit rate/);
  }
  assert.equal(planUnitCompanyProfit({ value: '0', base: 10000 }).amount, 0);
  assert.equal(planUnitCompanyProfit({ value: '100', base: 10000 }).amount, 10000);
});

test('released and documented payouts keep their exact amounts during an adjustment', () => {
  const stages = [
    { id: 1, status: 'Released', amount: 200, weight: 20, locked: true },
    { id: 2, status: 'On Hold', amount: 200, weight: 20, locked: true },
    { id: 3, status: 'Pending', amount: 300, weight: 25, locked: false },
    { id: 4, status: 'Pending', amount: 300, weight: 25, locked: false },
  ];
  const plan = planUnitCompanyProfit({ value: '5.0001', base: 10000, stages });
  assert.equal(plan.lockedAmount, 400);
  assert.equal(plan.stages[0], stages[0]);
  assert.equal(plan.stages[1], stages[1]);
  assert.deepEqual(plan.stages.map(row => row.amount), [200,200,50.01,50]);
  assert.throws(() => planUnitCompanyProfit({ value: '3', base: 10000, stages }), /below payout amounts/);
  assert.throws(() => planUnitCompanyProfit({ value: '9', base: 10000, stages: stages.slice(0, 2) }), /milestone is closed/);
});
