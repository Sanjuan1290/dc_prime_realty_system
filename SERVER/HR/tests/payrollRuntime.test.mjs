import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateAndStoreDraftPayroll} from '../services/employeePayroll.service.js';
import { summarizePayrollRegister } from '../services/payrollReporting.service.js';
test('standalone HR draft generation returns the domain error for a missing employee',async()=>{
  let employeeQueried=false;
  const connection={query:async(sql)=>{
    if(sql.includes('FROM employees e'))employeeQueried=true;
    return [[]];
  }};
  await assert.rejects(calculateAndStoreDraftPayroll(connection,{employeeId:42,period:{month:'2026-10',periodType:'first_half'},today:'2026-10-30'}),{code:'EMPLOYEE_NOT_FOUND',statusCode:404});
  assert.ok(employeeQueried);
});

test('payroll summary keeps partial calculations out of totals and tracks approved releases separately', () => {
  const calculated = {
    basic: 750000, gross: 860000, allowances: 100000, net: 700000,
    other: 20000, statutory: 140000, totalDeductions: 160000, employer: 135000, employerCost: 995000,
  };
  const incomplete = {
    ...calculated, net: null, statutory: null, totalDeductions: null, employer: null, employerCost: null,
  };
  const summary = summarizePayrollRegister([
    { payroll_status: 'draft', statutory_calculation: incomplete },
    { payroll_status: 'finalized', statutory_calculation: calculated },
    { payroll_status: 'corrected', statutory_calculation: calculated },
    { payroll_status: 'released', net_fund_release: '6400.00', half_month_basic: '7000', gross_pay: '7400.00' },
    { payroll_status: 'cancelled', statutory_calculation: calculated },
  ]);

  assert.equal(summary.employeeCount, 4);
  assert.equal(summary.draftCount, 1);
  assert.equal(summary.pendingCalculation, 1);
  assert.equal(summary.basic, 2950000);
  assert.equal(summary.gross, 3320000);
  assert.equal(summary.allowances, 300000);
  assert.equal(summary.other, 60000);
  for (const key of ['statutory', 'deductions', 'net', 'employer', 'employerCost']) assert.equal(summary[key], null);
  assert.equal(summary.pendingRelease, 1400000);
  assert.equal(summary.pendingReleaseCount, 2);
  assert.equal(summary.released, 640000);
  assert.equal(summary.releasedCount, 1);
});

test('payroll summary distinguishes calculated zero amounts, draft pay and no records', () => {
  const detail = { basic: 200000, gross: 200000, allowances: 0, net: 200000,
    other: 0, statutory: 0, totalDeductions: 0, employer: 0, employerCost: 200000 };
  const summary = summarizePayrollRegister([{ payroll_status: 'draft', statutory_calculation: detail }]);
  assert.equal(summary.pendingCalculation, 0);
  assert.equal(summary.deductions, 0);
  assert.equal(summary.employer, 0);
  assert.equal(summary.employerCost, 200000);
  assert.equal(summary.net, 200000);
  assert.equal(summary.pendingReleaseCount, 0);
  assert.equal(summary.releasedCount, 0);
  assert.equal(summarizePayrollRegister([]).employeeCount, 0);
  assert.equal(summarizePayrollRegister([{ payroll_status: 'draft', net_fund_release: '2000' }]).net, null);
});
