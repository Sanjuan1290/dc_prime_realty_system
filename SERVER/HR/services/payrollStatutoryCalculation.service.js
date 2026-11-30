export const earningKeys = [
  'basic_pay', 'overtime_pay', 'rest_day_pay', 'regular_holiday_pay', 'special_holiday_pay',
  'night_differential', 'rice_allowance', 'transportation_allowance', 'attendance_bonus',
  'commission', 'performance_bonus', 'other_incentive', 'other_allowance', 'manual_earning',
  'thirteenth_month', 'other_benefit', 'de_minimis_benefit',
];
export const taxFrequencies = ['daily', 'weekly', 'semi_monthly', 'monthly', 'annual'];
export const payrollRuleTypes = ['company', 'sss', 'philhealth', 'pagibig', 'bir'];
export const ATTENDANCE_DEDUCTION_TYPES = ['late', 'undertime', 'absence'];
const failure = message => Object.assign(new Error(message), { statusCode: 400, code: 'INVALID_PAYROLL_RULE' });
export const toCents = (value, field = 'Amount') => {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(String(value ?? ''));
  if (!match) throw failure(`${field} must be a non-negative decimal amount with at most two decimal places.`);
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
};
export const decimal = value => value === null ? null : (value / 100).toFixed(2);
const add = items => items.reduce((total, value) => total + value, 0);
const ratio = (value, numerator, denominator) => {
  const parts = BigInt(value) * BigInt(numerator);
  return Number((parts + BigInt(Math.floor(denominator / 2))) / BigInt(denominator));
};
const rate = (value, basisPoints) => ratio(value, basisPoints, 10_000);
const boundedInt = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw failure(`Enter a valid ${label}.`);
  return value;
};
const bps = value => boundedInt(value, 0, 10_000, 'rate in basis points');
const bands = (rows, length, normalize) => {
  if (!Array.isArray(rows) || !rows.length || rows.length > 150) throw failure('Provide ordered schedule brackets.');
  const results = rows.map(row => {
    if (!Array.isArray(row) || row.length !== length) throw failure('Check each schedule row and its columns.');
    return normalize(row);
  });
  if (results[0][0] !== 0 || results.some((row, i) => i && row[0] <= results[i - 1][0])) {
    throw failure('Bracket lower bounds must begin at zero and increase without duplicates.');
  }
  return results;
};

export function normalizeStatutoryRule(type, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure('Enter a valid configuration object.');
  switch (type) {
    case 'sss': {
      const brackets = bands(input.brackets, 5, row => row.map(value => toCents(value)));
      if (brackets.length < 2 || brackets.some((row, i) => row[1] <= 0 || row[2] <= 0 || row[3] <= 0
        || (i && row[1] <= brackets[i - 1][1]))) throw failure('SSS needs the official MSC and positive employee and employer amounts for each bracket.');
      return { brackets };
    }
    case 'philhealth': {
      const minimum = toCents(input.minimum);
      const maximum = toCents(input.maximum);
      const employeeRate = bps(input.employee_rate_bps);
      const employerRate = bps(input.employer_rate_bps);
      if (minimum <= 0 || maximum <= minimum || !employeeRate || !employerRate) throw failure('Verify the PhilHealth salary floor, ceiling, and shares.');
      return { minimum, maximum, employeeRate, employerRate };
    }
    case 'pagibig': {
      const maximum = toCents(input.maximum);
      const brackets = bands(input.brackets, 3, ([lower, employee, employer]) => [toCents(lower), bps(employee), bps(employer)]);
      if (!maximum || brackets.at(-1)[0] > maximum || brackets.some(([, employee, employer]) => !employee || !employer)) {
        throw failure('Verify the Pag-IBIG fund salary cap and contribution rates.');
      }
      return { maximum, brackets };
    }
    case 'bir': {
      const taxTables = Object.fromEntries(taxFrequencies.map(frequency => {
        const brackets = bands(input[frequency], 3, ([lower, fixedTax, marginal]) => [toCents(lower), toCents(fixedTax), bps(marginal)]);
        if (brackets.length < 2 || brackets[0][1] || brackets[0][2] || !brackets.at(-1)[2]) throw failure(`Verify the complete ${frequency} BIR table.`);
        return [frequency, brackets];
      }));
      const benefitsCeiling = toCents(input.other_benefits_ceiling, 'Annual 13th month and other benefits ceiling');
      if (!benefitsCeiling) throw failure('Confirm the applicable annual 13th month and other benefits ceiling.');
      return { ...taxTables, benefitsCeiling };
    }
    case 'company': {
      const annualWorkdays = boundedInt(input.annual_workdays, 1, 366, 'annual divisor');
      const ordinaryMinutes = boundedInt(input.ordinary_minutes, 60, 720, 'ordinary working minutes');
      if (input.contribution_collection !== 'second_half_actual' || input.tax_frequency !== 'semi_monthly') {
        throw failure('The active payroll workflow uses semi-monthly pay with contributions computed on actual monthly earnings in the second cutoff.');
      }
      const earnings = {};
      for (const key of earningKeys) {
        const rule = input.earnings?.[key];
        const allowedTax = ['thirteenth_month', 'other_benefit', 'de_minimis_benefit'].includes(key) ? ['benefit_review'] : ['regular', 'supplementary', 'exempt'];
        if (!rule || !allowedTax.includes(rule.tax) || typeof rule.sss !== 'boolean' || typeof rule.pagibig !== 'boolean') {
          throw failure(`Confirm tax and contribution treatment for ${key.replaceAll('_', ' ')}.`);
        }
        earnings[key] = { tax: rule.tax, sss: rule.sss, pagibig: rule.pagibig };
      }
      if (earnings.basic_pay.tax !== 'regular' || !earnings.basic_pay.sss || !earnings.basic_pay.pagibig) throw failure('Basic pay must be included as regular compensation for the standard payroll calculation.');
      const requiredIds = input.required_ids;
      if (!Array.isArray(requiredIds) || new Set(requiredIds).size !== requiredIds.length
        || requiredIds.some(id => !['sss', 'philhealth', 'pagibig', 'tin'].includes(id))) throw failure('Choose which statutory identification numbers are required.');
      const approvedMultiplier = value => {
        if (value === undefined || value === null || value === '') return null;
        if (!/^\d{1,2}(?:\.\d{1,4})?$/.test(String(value)) || Number(value) <= 0 || Number(value) > 10) {
          throw failure('Enter a verified hours multiplier greater than 0 and up to 10.');
        }
        return Number(value);
      };
      const restDayHolidayRates = Object.fromEntries(['regular', 'regular_overtime', 'special', 'special_overtime']
        .map(key => [key, approvedMultiplier(input.rest_day_holiday_rates?.[key])]));
      const separationProration = input.separation_proration || 'requires_review';
      if (!['requires_review', 'scheduled_workdays'].includes(separationProration)) throw failure('Select an approved final-pay proration method.');
      return { annualWorkdays, ordinaryMinutes, earnings, requiredIds, restDayHolidayRates, separationProration,
        restDayOvertimeRate: approvedMultiplier(input.rest_day_overtime_rate),
        taxFrequency: input.tax_frequency, contributionCollection: input.contribution_collection };
    }
    default:
      throw failure('Select an applicable payroll configuration category.');
  }
}

const bracketFor = (brackets, amount) => brackets.findLast(row => row[0] <= amount);
const ready = (extra = {}) => ({ status: 'calculated', ...extra });
export function calculateWithholdingTax(taxable, brackets, bracketBasis = taxable) {
  const [threshold, fixed, marginal] = bracketFor(brackets, bracketBasis);
  return ready({ taxable, threshold, fixed, marginal, amount: fixed + rate(taxable - threshold, marginal) });
}

export function calculateAnnualTaxAdjustment({ taxBands, currentEmployerTaxable, previousEmployerTaxable, currentEmployerWithheld, previousEmployerWithheld }) {
  const annualTaxable = currentEmployerTaxable + previousEmployerTaxable;
  const annualTax = calculateWithholdingTax(annualTaxable, taxBands).amount;
  const totalWithheld = currentEmployerWithheld + previousEmployerWithheld;
  return { annualTaxable, annualTax, totalWithheld, withholdingAdjustment: annualTax - totalWithheld };
}

export function calculateCumulativeWithholding({ taxBands, payrollPeriods, taxableToDate, withheldToDate }) {
  const averageTaxable = ratio(taxableToDate, 1, payrollPeriods);
  const average = calculateWithholdingTax(averageTaxable, taxBands);
  const cumulativeTax = average.amount * payrollPeriods;
  return { ...average, averageTaxable, taxableToDate, withheldToDate, cumulativeTax, payrollPeriods, amount: Math.max(0, cumulativeTax - withheldToDate) };
}

export const splitAttendanceDeductions = (total, minuteWeights) => {
  let remaining = total;
  let remainingMinutes = add(minuteWeights);
  return minuteWeights.map(minutes => {
    const amount = remainingMinutes > 0 ? ratio(remaining, minutes, remainingMinutes) : 0;
    remaining -= amount;
    remainingMinutes -= minutes;
    return amount;
  });
};

export function calculatePayrollAttendanceDeductions({ missedPay, basicPay, attendance, rules }) {
  const minutes = ATTENDANCE_DEDUCTION_TYPES.map(type => Number(attendance[`${type}Minutes`] || 0));
  const baseline = splitAttendanceDeductions(missedPay, minutes);
  const deductions = ATTENDANCE_DEDUCTION_TYPES.map((type, index) => {
    if (!minutes[index]) return 0;
    const rule = rules?.[type];
    if (!rule) return baseline[index];
    const value = toCents(rule.value);
    return rule.mode === 'fixed_amount' ? value : rate(baseline[index], value);
  });
  const total = add(deductions);
  return total > basicPay ? splitAttendanceDeductions(basicPay, deductions) : deductions;
}

function contributions({ versions, month, firstHalf, monthlyBasic, sssBasis, pagibigBasis, blocked }) {
  const result = {};
  for (const agency of ['sss', 'philhealth', 'pagibig']) {
    const version = versions[agency];
    if (!version || !version.approved_by) {
      result[agency] = { status: version ? 'requires_verification' : 'not_configured', month, employee: null, employer: null, ec: null };
      continue;
    }
    const rules = version.rules;
    if (firstHalf) {
      result[agency] = { status: 'not_applicable', month, employee: 0, employer: 0, ec: 0, reason: 'Collected in second cutoff' };
      continue;
    }
    if (blocked) {
      result[agency] = { status: 'requires_verification', month, employee: null, employer: null, ec: null };
      continue;
    }
    if (agency === 'sss') {
      const [threshold, msc, employee, employer, ec] = bracketFor(rules.brackets, sssBasis);
      result[agency] = ready({ month, basis: sssBasis, threshold, msc, employee, employer, ec });
    } else if (agency === 'philhealth') {
      const { minimum, maximum, employeeRate, employerRate } = rules;
      const basis = Math.max(minimum, Math.min(monthlyBasic, maximum));
      const totalRate = employeeRate + employerRate;
      const premium = rate(basis, totalRate);
      const employee = ratio(premium, employeeRate, totalRate);
      result[agency] = ready({ month, monthlyBasic, basis, minimum, maximum, employeeRate, employerRate, premium, employee, employer: premium - employee, ec: 0 });
    } else {
      const basis = Math.min(rules.maximum, pagibigBasis);
      const [threshold, employeeRate, employerRate] = bracketFor(rules.brackets, basis);
      result[agency] = ready({ month, fundSalary: pagibigBasis, basis, maximum: rules.maximum, threshold, employeeRate, employerRate, employee: rate(basis, employeeRate), employer: rate(basis, employerRate), ec: 0 });
    }
  }
  return result;
}

const minimumWageEarnings = new Set(['basic_pay', 'overtime_pay', 'regular_holiday_pay', 'special_holiday_pay', 'night_differential']);
const reviewIssue = message => ({ dependency: 'bir', message: `${message} Confirm with accountant/DOLE/BIR.` });
const allowanceCategories = new Set(['rice_allowance', 'transportation_allowance', 'attendance_bonus', 'other_allowance']);
export function calculatePhilippinePayroll({
  versions, earnings, deductions, month, taxDate, firstHalf, monthlyBasic, prior = null, assessment = null,
  requiresAnnualization = false, cumulativeAlreadyApplied = false, collectAtFirstCutoff = false, issues = [],
}) {
  const policy = versions.company?.approved_by ? versions.company.rules : null;
  const lines = earnings.map(line => ({ ...line, ...(policy?.earnings[line.category] || {}) }));
  const gross = add(lines.map(line => line.amount));
  const basic = add(lines.filter(line => line.category === 'basic_pay').map(line => line.amount));
  const allowances = add(lines.filter(line => allowanceCategories.has(line.category)).map(line => line.amount));
  const attendanceDeductions = add(deductions.filter(line => line.attendance).map(line => line.amount));
  const other = add(deductions.map(line => line.amount));
  const monthlyBasis = {
    sss: Math.max(0, add(lines.filter(line => line.sss).map(line => line.amount)) - attendanceDeductions),
    pagibig: Math.max(0, add(lines.filter(line => line.pagibig).map(line => line.amount)) - attendanceDeductions),
  };
  const sssBasis = monthlyBasis.sss + (prior?.monthlyBasis.sss || 0);
  const pagibigBasis = monthlyBasis.pagibig + (prior?.monthlyBasis.pagibig || 0);
  const agency = contributions({
    versions, month, firstHalf: firstHalf && !collectAtFirstCutoff, monthlyBasic, sssBasis, pagibigBasis,
    blocked: !policy || (!firstHalf && issues.some(issue => issue.dependency === 'prior_cutoff')),
  });
  const completeShares = Object.values(agency).every(row => row.employee !== null);
  const employeeContributions = completeShares ? add(Object.values(agency).map(row => row.employee)) : null;
  const employer = completeShares ? add(Object.values(agency).map(row => row.employer + row.ec)) : null;
  const taxVersion = versions.bir;
  const eligibleAssessment = assessment?.taxYear === Number(taxDate.slice(0, 4)) ? assessment : null;
  const isMwe = eligibleAssessment?.minimumWage || false;
  const exemptByMwe = line => isMwe && minimumWageEarnings.has(line.category);
  const grossRegular = add(lines.filter(line => line.tax === 'regular' && !exemptByMwe(line)).map(line => line.amount));
  const regular = Math.max(0, grossRegular - (isMwe ? 0 : attendanceDeductions));
  let supplementary = add(lines.filter(line => line.tax === 'supplementary' && !exemptByMwe(line)).map(line => line.amount));
  let exempt = Math.max(0, add(lines.filter(line => line.tax === 'exempt' || exemptByMwe(line)).map(line => line.amount)) - (isMwe ? attendanceDeductions : 0));
  const benefit = add(lines.filter(line => ['thirteenth_month', 'other_benefit'].includes(line.category)).map(line => line.amount));
  const deMinimis = add(lines.filter(line => line.category === 'de_minimis_benefit').map(line => line.amount));
  let benefits = null;
  if (benefit || deMinimis) {
    if (!eligibleAssessment || eligibleAssessment.deMinimisEligible > deMinimis) {
      issues = [...issues, reviewIssue('Qualifying benefits need a verified tax assessment with year-to-date totals.')];
    } else if (taxVersion?.approved_by) {
      const deMinimisEligible = eligibleAssessment.deMinimisEligible;
      const qualifying = benefit + deMinimis - deMinimisEligible;
      const remaining = Math.max(0, taxVersion.rules.benefitsCeiling - eligibleAssessment.priorCappedBenefits);
      const benefitExempt = Math.min(remaining, qualifying);
      const benefitTaxable = qualifying - benefitExempt;
      exempt += benefitExempt + deMinimisEligible;
      supplementary += benefitTaxable;
      benefits = { benefit, deMinimis, deMinimisEligible, qualifying, remaining, benefitExempt, benefitTaxable };
    }
  }
  const taxBasis = {
    regular, supplementary, exempt, mandatoryContributions: employeeContributions, date: taxDate,
    frequency: policy?.taxFrequency || 'semi_monthly', minimumWage: isMwe, benefits, assessment: eligibleAssessment,
  };
  let tax = { ...taxBasis, status: taxVersion ? 'requires_verification' : 'not_configured', amount: null };
  if (taxVersion?.approved_by && policy && completeShares) {
    const regularNet = Math.max(0, regular - employeeContributions);
    const taxable = Math.max(0, regular + supplementary - employeeContributions);
    const tables = taxVersion.rules;
    const periodicBands = tables[policy.taxFrequency];
    const assessmentMode = eligibleAssessment?.method;
    const previouslyEmployed = (eligibleAssessment?.previousEmployerTaxable || 0) > 0 || (eligibleAssessment?.previousEmployerWithheld || 0) > 0;
    const mustAverage = cumulativeAlreadyApplied || previouslyEmployed || (supplementary > 0 && (supplementary >= regularNet || bracketFor(periodicBands, regularNet)[2] === 0));
    if (requiresAnnualization && assessmentMode !== 'annualized') {
      issues = [...issues, reviewIssue('This payroll needs a verified annual tax settlement.')];
    } else if (mustAverage && !['cumulative_average', 'annualized'].includes(assessmentMode)) {
      issues = [...issues, reviewIssue('This payroll requires a cumulative-average or annualized withholding calculation.')];
    } else if (!issues.some(issue => issue.dependency === 'bir')) {
      if (assessmentMode === 'annualized') {
        const annual = calculateAnnualTaxAdjustment({
          taxBands: tables.annual, currentEmployerTaxable: eligibleAssessment.currentEmployerTaxable + taxable,
          previousEmployerTaxable: eligibleAssessment.previousEmployerTaxable,
          currentEmployerWithheld: eligibleAssessment.currentEmployerWithheld, previousEmployerWithheld: eligibleAssessment.previousEmployerWithheld,
        });
        tax = { ...taxBasis, ...ready({ method: 'annualized', taxable, ...annual, amount: annual.withholdingAdjustment }) };
      } else if (assessmentMode === 'cumulative_average') {
        const calculation = calculateCumulativeWithholding({
          taxBands: periodicBands, payrollPeriods: eligibleAssessment.payrollPeriods,
          taxableToDate: taxable + eligibleAssessment.currentEmployerTaxable + eligibleAssessment.previousEmployerTaxable,
          withheldToDate: eligibleAssessment.currentEmployerWithheld + eligibleAssessment.previousEmployerWithheld,
        });
        tax = { ...taxBasis, ...calculation, method: 'cumulative_average', taxable };
      } else {
        tax = { ...taxBasis, ...calculateWithholdingTax(taxable, periodicBands, regularNet), method: 'periodic' };
      }
    }
  }
  const statutory = tax.amount === null || employeeContributions === null ? null : tax.amount + employeeContributions;
  const net = statutory === null ? null : gross - statutory - other;
  if (net !== null && net < 0) issues = [...issues, { dependency: 'net', message: 'Payroll has negative net pay. Review authorized deductions and compensation.' }];
  for (const type of payrollRuleTypes) {
    if (!versions[type]?.approved_by) issues = [...issues, {
      dependency: type, message: `${type.toUpperCase()} configuration ${versions[type] ? 'requires approval' : 'is missing'}. Confirm with accountant/DOLE/BIR.`,
    }];
  }
  return {
    schema_version: 1, earnings: lines, deductions, agency, tax, monthlyBasis, gross, statutory, other, employer, net,
    basic, allowances, additionalEarnings: gross - basic - allowances,
    totalDeductions: statutory === null ? null : statutory + other,
    employerCost: employer === null ? null : gross + employer, issues,
    ruleVersions: Object.fromEntries(payrollRuleTypes.map(type => [type, versions[type] || null])),
    priorPayroll: prior ? { id: prior.id, monthlyBasis: prior.monthlyBasis } : null,
  };
}
