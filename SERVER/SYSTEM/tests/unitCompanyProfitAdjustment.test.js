import test from 'node:test';
import assert from 'node:assert/strict';
import { planUnitCompanyProfit } from '../services/unitCompanyProfitAdjustment.service.js';

test('unit rate and fixed amount both reconcile to the planned payout milestones', () => {
  const byRate = planUnitCompanyProfit({ basis: 'rate', value: '1.2', base: 10000 });
  assert.equal(byRate.amount, 120);
  const byAmount = planUnitCompanyProfit({ basis: 'amount', value: '0.03', base: 100000 });
  assert.equal(byAmount.amount, 0.03);
  assert.ok(byAmount.stages.every(stage => stage.amount >= 0));
  assert.equal(byAmount.stages.reduce((sum, stage) => sum + Math.round(stage.amount * 100), 0), 3);
});

test('released and documented payouts keep their exact amounts during an adjustment', () => {
  const stages = [
    { id: 1, status: 'Released', amount: 200, weight: 20, locked: true },
    { id: 2, status: 'On Hold', amount: 200, weight: 20, locked: true },
    { id: 3, status: 'Pending', amount: 300, weight: 25, locked: false },
    { id: 4, status: 'Pending', amount: 300, weight: 25, locked: false },
  ];
  const plan = planUnitCompanyProfit({ basis: 'amount', value: '500.01', base: 10000, stages });
  assert.equal(plan.lockedAmount, 400);
  assert.equal(plan.stages[0], stages[0]);
  assert.equal(plan.stages[1], stages[1]);
  assert.deepEqual(plan.stages.map(row => row.amount), [200,200,50.01,50]);
  assert.throws(() => planUnitCompanyProfit({ basis:'amount', value:300, base:10000, stages }), /below payout amounts/);
  assert.throws(() => planUnitCompanyProfit({ basis:'amount', value:900, base:10000, stages:stages.slice(0,2) }), /milestone is closed/);
});
