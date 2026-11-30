import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculateAnnualTaxAdjustment, calculateCumulativeWithholding, calculatePhilippinePayroll, calculateWithholdingTax,
  calculatePayrollAttendanceDeductions, normalizeStatutoryRule, splitAttendanceDeductions } from '../services/payrollStatutoryCalculation.service.js';
import { normalizePayrollSettingsSnapshot, payrollSettingsEqual, validatePayrollSettingsPayload } from '../services/payrollSettings.service.js';
import { calculateAttendancePayrollRow, summarizeAttendancePayrollRows } from '../services/payrollAttendance.service.js';
import { seal, unseal, validateIdentificationDocument } from '../services/governmentIdStorage.service.js';
import { payrollReportCsv } from '../services/payrollReporting.service.js';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { ruleFixtures } from './payrollUpgradeFixtures.mjs';

const versions = Object.fromEntries(Object.entries(ruleFixtures).map(([type, config], i) => [type, { ...config, id: i + 1,
  approved_by: 1, rules: normalizeStatutoryRule(type, config.rules) }]));
const earnings = [{ category: 'basic_pay', amount: 1_500_000 }];

test('attendance rules support percentage and fixed amounts and limit total deductions to basic pay', () => {
  const policies = { late: { mode: 'percentage', value: 25.5 }, absence: { mode: 'fixed_amount', value: 50.25 } };
  const { attendance_deduction_rules: rules } = validatePayrollSettingsPayload({ attendance_deduction_rules: policies });
  assert.deepEqual(normalizePayrollSettingsSnapshot({ attendance_deduction_rules_json: JSON.stringify(rules) }).attendance_deduction_rules, rules);
  assert.equal(payrollSettingsEqual({}, { attendance_deduction_rules: rules }), false);
  const input = { missedPay: 10000, basicPay: 750000, attendance: { lateMinutes: 10, undertimeMinutes: 10, absenceMinutes: 80 }, rules };
  assert.deepEqual(calculatePayrollAttendanceDeductions(input), [255, 1000, 5025]);
  assert.deepEqual(calculatePayrollAttendanceDeductions({ ...input, attendance: { lateMinutes: 100 } }), [2550, 0, 0]);
  assert.deepEqual(calculatePayrollAttendanceDeductions({ ...input, rules: undefined, attendance: { absenceMinutes: 5400 }, missedPay: 761552 }), [0, 0, 750000]);
  for (const deduction of [{ mode: 'percentage', value: 101 }, { mode: 'fixed_amount', value: 'letters' }, { mode: 'fixed_amount', value: '0.001' }]) {
    assert.throws(() => validatePayrollSettingsPayload({ attendance_deduction_rules: { late: deduction } }), { code: 'INVALID_ATTENDANCE_DEDUCTION_RULE' });
  }
});
const base = { versions, earnings, deductions: [], month: '2025-10', taxDate: '2025-11-07', firstHalf: false, monthlyBasic: 3_000_000,
  prior: { id: 1, monthlyBasis: { sss: 1_500_000, pagibig: 1_500_000 } } };

test('retains statutory shares, SSS bracket and monthly credits and reconciles employer cost independently', () => {
  const detail = calculatePhilippinePayroll({ ...base, deductions: [{ category: 'salary_loan', amount: 15000 }] });
  assert.deepEqual(detail.issues, []);
  assert.equal(detail.agency.sss.msc, 3_000_000);
  assert.equal(detail.agency.sss.employee, 150000);
  assert.equal(detail.agency.sss.employer, 300000);
  assert.equal(detail.agency.sss.ec, 3000);
  assert.equal(detail.agency.philhealth.employee, 75000);
  assert.equal(detail.agency.pagibig.employee, 20000);
  assert.equal(detail.tax.taxable, 1255000);
  assert.equal(detail.tax.amount, 31995);
  assert.equal(detail.statutory, 276995);
  assert.equal(detail.net, detail.gross - detail.statutory - 15000);
  assert.equal(detail.employerCost, detail.gross + 398000);
});

test('applies official contribution floors, caps, tier boundaries, and full-amount zero status for first cutoff', () => {
  const low = calculatePhilippinePayroll({ ...base, earnings: [{ category: 'basic_pay', amount: 150000 }], monthlyBasic: 300000, prior: null });
  const high = calculatePhilippinePayroll({ ...base, earnings: [{ category: 'basic_pay', amount: 10_000_000 }], monthlyBasic: 20_000_000 });
  assert.equal(low.agency.sss.msc, 500000);
  assert.equal(low.agency.sss.ec, 1000);
  assert.equal(low.agency.philhealth.employee, 25000);
  assert.equal(low.agency.pagibig.employee, 1500);
  assert.equal(high.agency.sss.msc, 3500000);
  assert.equal(high.agency.philhealth.employee, 250000);
  assert.equal(high.agency.pagibig.employee, 20000);
  const first = calculatePhilippinePayroll({ ...base, firstHalf: true, prior: null });
  assert.equal(first.agency.sss.status, 'not_applicable');
  assert.equal(first.agency.sss.employee, 0);
});

test('verified tax tables support four withholding frequencies and use regular pay to select the periodic bracket', () => {
  const bir = versions.bir.rules;
  assert.equal(calculateWithholdingTax(100000, bir.daily).amount, 4725);
  assert.equal(calculateWithholdingTax(600000, bir.weekly).amount, 17880);
  assert.equal(calculateWithholdingTax(1500000, bir.semi_monthly).amount, 68745);
  assert.equal(calculateWithholdingTax(3000000, bir.monthly).amount, 137505);
  assert.equal(calculateWithholdingTax(1000000, bir.semi_monthly).amount, 0);
  const withSupplement = calculatePhilippinePayroll({ ...base, firstHalf: true,
    earnings: [...earnings, { category: 'commission', amount: 500000 }] });
  assert.equal(withSupplement.tax.marginal, 1500);
  assert.equal(withSupplement.tax.amount, 143745);
});

test('computes annual settlement and cumulative withholding from earlier compensation and tax', () => {
  const annual = calculateAnnualTaxAdjustment({ taxBands: versions.bir.rules.annual,
    currentEmployerTaxable: 30000000, previousEmployerTaxable: 10000000, currentEmployerWithheld: 2500000, previousEmployerWithheld: 200000 });
  assert.equal(annual.annualTax, 2250000);
  assert.equal(annual.withholdingAdjustment, -450000);
  const adjusted = calculateCumulativeWithholding({ taxBands: versions.bir.rules.semi_monthly,
    payrollPeriods: 2, taxableToDate: 3000000, withheldToDate: 68745 });
  assert.equal(adjusted.amount, 68745);
});

const assessment = { taxYear: 2025, method: 'cumulative_average', payrollPeriods: 4,
  currentEmployerTaxable: 3000000, previousEmployerTaxable: 0, currentEmployerWithheld: 77000, previousEmployerWithheld: 0,
  priorCappedBenefits: 8500000, deMinimisEligible: 100000 };
test('uses the 13th-month ceiling as an exemption on qualifying benefits, with verified de minimis overflow', () => {
  const detail = calculatePhilippinePayroll({ ...base, assessment, earnings: [...earnings,
    { category: 'thirteenth_month', amount: 700000 }, { category: 'de_minimis_benefit', amount: 200000 }] });
  assert.equal(detail.tax.benefits.benefitExempt, 500000);
  assert.equal(detail.tax.benefits.benefitTaxable, 300000);
  assert.equal(detail.tax.exempt, 600000);
  assert.equal(detail.tax.supplementary, 300000);
  assert.equal(detail.net, detail.gross - detail.statutory);
});

test('leaves amounts unresolved for missing rules and blocks exceptional compensation without an assessment', () => {
  const missing = calculatePhilippinePayroll({ ...base, versions: { ...versions, sss: null } });
  assert.equal(missing.agency.sss.status, 'not_configured');
  assert.equal(missing.statutory, null);
  assert.equal(missing.net, null);
  const special = calculatePhilippinePayroll({ ...base, earnings: [...earnings, { category: 'commission', amount: 1500000 }] });
  assert.equal(special.tax.amount, null);
  assert.match(special.issues[0].message, /cumulative-average/);
  const unverified = calculatePhilippinePayroll({ ...base, versions: { ...versions, bir: { ...versions.bir, approved_by: null } } });
  assert.equal(unverified.tax.status, 'requires_verification');
  assert.equal(unverified.tax.amount, null);
});

test('applies approved ordinary minutes, trims early punches, recognizes leave and reconciles attendance deductions', () => {
  const schedule = { scheduledTimeIn: '09:00:00', scheduledTimeOut: '20:00:00', lateAfter: '09:00:00', breakStart: '12:00:00', breakMinutes: 60, regularWorkingMinutes: 480 };
  const row = (attendance) => calculateAttendancePayrollRow({ date: '2025-10-01', attendance, restDays: [], schedule, useOrdinaryPolicy: true });
  const worked = row({ actual_time_in: '08:00:00', actual_time_out: '20:00:00' });
  assert.equal(worked.regularAttendedSeconds, 8 * 3600);
  assert.equal(worked.totalWorkedSeconds, 10 * 3600);
  assert.equal(worked.overtimeSeconds, 2 * 3600);
  const short = row({ actual_time_in: '09:10:00', actual_time_out: '17:30:00' });
  const summary = summarizeAttendancePayrollRows({ rows: [short, row({ attendance_status: 'paid_leave' }), row({ attendance_status: 'unpaid_leave' })], regularWorkingMinutes: 480 });
  assert.equal(summary.ptoMinutes, 480);
  assert.deepEqual([summary.lateMinutes, summary.undertimeMinutes, summary.absenceMinutes], [10, 30, 480]);
  assert.equal(splitAttendanceDeductions(100, [10, 30, 480]).reduce((a, b) => a + b), 100);
});

test('validates decoded documents and binds encrypted data to its employee record', async () => {
  const png = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#0000ff' } }).png().toBuffer();
  const jpg = await sharp(png).jpeg().toBuffer();
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = Buffer.from(await pdf.save());
  assert.equal(await validateIdentificationDocument(png, 'image/png', 'synthetic.png'), 'synthetic.png');
  assert.equal(await validateIdentificationDocument(jpg, 'image/jpeg', 'synthetic.jpeg'), 'synthetic.jpeg');
  assert.equal(await validateIdentificationDocument(bytes, 'application/pdf', 'synthetic.pdf'), 'synthetic.pdf');
  await assert.rejects(validateIdentificationDocument(jpg, 'image/png', 'synthetic.png'), { code: 'HR_ID_INVALID_FILE' });
  await assert.rejects(validateIdentificationDocument(bytes.subarray(0, 100), 'application/pdf', 'synthetic.pdf'), { code: 'HR_ID_INVALID_FILE' });
  pdf.addJavaScript('synthetic', 'void(0);');
  await assert.rejects(validateIdentificationDocument(Buffer.from(await pdf.save()), 'application/pdf', 'synthetic.pdf'), { code: 'HR_ID_INVALID_FILE' });
  const key = randomBytes(32);
  const data = Buffer.from('TEST-SYNTHETIC-NUMBER');
  const encrypted = seal(data, 'employee:1:passport', key);
  assert.notDeepEqual(encrypted, data);
  assert.deepEqual(unseal(encrypted, 'employee:1:passport', key), data);
  assert.throws(() => unseal(encrypted, 'employee:2:passport', key));
});

test('report CSV prevents spreadsheet formulas and retains negative refunds', () => {
  const csv = payrollReportCsv({ columns: ['name', 'tax'], rows: [{ name: '=Example', tax: '-10.05' }] });
  assert.ok(csv.includes(`"'=Example","-10.05"`));
});
