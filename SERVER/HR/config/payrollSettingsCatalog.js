import { earningKeys } from '../services/payrollStatutoryCalculation.service.js';

const source = {
  dole: 'https://nwpc.dole.gov.ph/wp-content/uploads/2024/11/Workers-Statutory-Monetary-Benefits-Handbook-2024-Edition.pdf',
  cww: 'https://elibrary.judiciary.gov.ph/thebookshelf/showdocs/11/40740',
  sss: 'https://www.sss.gov.ph/wp-content/uploads/2024/12/2025-SSS-Contribution-Table-rev.pdf',
  philhealth: 'https://www.philhealth.gov.ph/advisories/2025/PA2025-0002.pdf',
  pagibig: 'https://www.pagibigfund.gov.ph/documents/Circular%20No.%20%20460%20-%20Guidelines%20on%20the%20%20Pag-IBIG%20Fund%27s%20Implementation%20of%20Increase%20in%20the%20MFS%20Effective%20February%202024.pdf',
  bir: 'https://bir-cdn.bir.gov.ph/local/pdf/Annex%20E%20RR%2011-2018.pdf',
  annualTax: 'https://www.bir.gov.ph/income-tax',
  benefits: 'https://bir-cdn.bir.gov.ph/BIR/pdf/RR%20No.%2029-2025.pdf',
};
const field = (key, label, type = 'text', options = {}) => ({ key, label, type, ...options });
const number = (key, label, min, max, decimals = 0, optional = false) =>
  field(key, label, 'number', { min, max, decimals, optional });
const amount = (key, label, optional = false) => number(key, label, 0, 999999999999.99, 2, optional);
const percent = (key, label, max = 100, decimals = 2) => number(key, label, 0, max, decimals);
const select = (key, label, choices) => field(key, label, 'select', { choices });
const template = (label, values, reference = '') => ({ label, values, reference });
const entries = values => Object.fromEntries(values.map(value => [value, value]));
const earningLabels = Object.fromEntries(earningKeys.map(key => [
  key, key === 'thirteenth_month' ? '13th Month Pay' : key.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase()),
]));
const taxChoices = {
  regular: 'Taxable Regular Compensation',
  supplementary: 'Taxable Supplementary Compensation',
  exempt: 'Non-Taxable / Exempt',
  de_minimis: 'De Minimis Benefit',
  other_benefits: '13th Month and Other Benefits',
};
const premiumFields = [
  ['ordinaryOvertime', 'Ordinary Day Overtime', 125],
  ['restDay', 'Rest-Day Work', 130], ['restDayOvertime', 'Rest-Day Overtime', 169],
  ['specialDay', 'Special Non-Working Day', 130], ['specialOvertime', 'Special-Day Overtime', 169],
  ['specialRestDay', 'Special Day on Rest Day', 150], ['specialRestOvertime', 'Special Rest-Day Overtime', 195],
  ['regularHoliday', 'Regular Holiday', 200], ['regularHolidayOvertime', 'Regular Holiday Overtime', 260],
  ['regularHolidayRest', 'Regular Holiday on Rest Day', 260], ['regularHolidayRestOvertime', 'Regular Holiday Rest-Day Overtime', 338],
  ['doubleRegular', 'Double Regular Holiday', 300], ['doubleRegularOvertime', 'Double Regular Holiday Overtime', 390],
  ['doubleRegularRest', 'Double Regular Holiday on Rest Day', 390], ['doubleRegularRestOvertime', 'Double Regular Holiday Rest-Day Overtime', 507],
  ['doubleSpecial', 'Double Special Non-Working Day', 150], ['doubleSpecialOvertime', 'Double Special-Day Overtime', 195],
  ['doubleSpecialRest', 'Double Special Day on Rest Day', 195], ['doubleSpecialRestOvertime', 'Double Special Rest-Day Overtime', 253.5],
  ['nightDifferential', 'Night Differential, Additional', 10],
];
const sssRows = Array.from({ length: 61 }, (_, index) => {
  const msc = 5000 + index * 500;
  const regular = Math.min(msc, 20000);
  const employeeSS = regular / 20;
  const employeeMPF = (msc - regular) / 20;
  const employerSS = regular / 10;
  const employerMPF = (msc - regular) / 10;
  const ec = msc < 15000 ? 10 : 30;
  return { lower: index === 0 ? 0 : msc - 250, upper: index === 60 ? null : msc + 249.99,
    msc, employeeSS, employeeMPF, employeeTotal: employeeSS + employeeMPF,
    employerSS, employerMPF, ec, employerTotal: employerSS + employerMPF + ec };
});
const semiMonthlyTax = [
  [0, 10417, 0, 0, 0], [10417.01, 16666.99, 0, 15, 10417],
  [16667, 33332.99, 937.50, 20, 16667], [33333, 83332.99, 4270.70, 25, 33333],
  [83333, 333332.99, 16770.70, 30, 83333], [333333, null, 91770.70, 35, 333333],
].map(([lower, upper, fixed, rate, threshold]) => ({ frequency: 'semi_monthly', lower, upper, fixed, rate, threshold }));
const annualTax = [
  [0, 250000, 0, 0, 0], [250000.01, 400000, 0, 15, 250000], [400000.01, 800000, 22500, 20, 400000],
  [800000.01, 2000000, 102500, 25, 800000], [2000000.01, 8000000, 402500, 30, 2000000],
  [8000000.01, null, 2202500, 35, 8000000],
].map(([lower, upper, fixed, rate, threshold]) => ({ frequency: 'annual', lower, upper, fixed, rate, threshold }));
const benefit = (name, limit, period, eligibility, options = {}) => template(name, {
  name, limit, period, eligibility, amount: null, description: name, category: 'Statutory de minimis',
  limitType: 'php', documents: 'Payroll record and evidence of eligibility or award', taxCategory: 'de_minimis',
  excessTreatment: 'other_benefits_then_taxable', active: true, ...options,
}, source.benefits);

export const payrollSettingsCatalog = {
  calendar: {
    label: 'Payroll Calendar',
    description: 'Cutoff boundaries, payday rules and employee contribution timing.',
    fields: [number('firstCutoffEnd', 'First Cutoff Ends on Day', 1, 27),
      number('firstPayday', 'First Payday, Same Month', 2, 31), number('secondPayday', 'Second Payday, Following Month', 1, 31),
      select('holidayAdjustment', 'Holiday Payday Adjustment', entries(['Use scheduled date', 'Previous working day', 'Next working day'])),
      ...['sss', 'philhealth', 'pagibig'].map(key => select(key, `${{ sss: 'SSS', philhealth: 'PhilHealth', pagibig: 'Pag-IBIG' }[key]} Employee Contribution Timing`,
        { split: 'Split across both cutoffs', first: 'First cutoff only', second: 'Second cutoff only' }))],
    templates: [template('Company semi-monthly schedule', { firstCutoffEnd: 15, firstPayday: 22, secondPayday: 7,
      holidayAdjustment: 'Use scheduled date', sss: 'split', philhealth: 'split', pagibig: 'split' })],
  },
  salary_policy: {
    label: 'Salary and Earnings Policy',
    description: 'Define an annual divisor and approved proration method. Select an approved policy for each employee under Employee Assignments.',
    fields: [field('name', 'Policy Name'), number('annualWorkdays', 'Annual Workday Divisor', 1, 366),
      number('periodsPerMonth', 'Payroll Periods per Month', 1, 31),
      ...['New-Hire', 'Separation', 'Mid-Cutoff Change'].map((label, index) => select(
        ['newHireProration', 'separationProration', 'midCutoffProration'][index], `${label} Proration`,
        { scheduled_workdays: 'Eligible scheduled workdays', requires_review: 'Review each case' }))],
    templates: [['Standard salary basis', 261], ['Approved compressed-workweek salary basis', 208]].map(([name, annualWorkdays]) =>
      template(name, { name, annualWorkdays, periodsPerMonth: 2, newHireProration: 'scheduled_workdays',
        separationProration: 'requires_review', midCutoffProration: 'requires_review' })),
  },
  work_policy: {
    label: 'Work Policies',
    description: 'Define the paid-hour basis for standard and approved compressed workweek arrangements. Maintain actual schedules, breaks and rest days in Attendance.',
    fields: [field('name', 'Policy Name'), select('arrangement', 'Arrangement', { standard: 'Standard', compressed: 'Approved compressed workweek' }),
      number('paidHours', 'Ordinary Paid Hours per Day', 1, 12, 2)],
    templates: [template('Standard 8-hour work policy', { name: 'Standard 8-hour work policy', arrangement: 'standard', paidHours: 8 }),
      template('Approved 10-hour compressed workweek', { name: 'Approved 10-hour compressed workweek', arrangement: 'compressed', paidHours: 10 }, source.cww)],
  },
  premium_pay: {
    label: 'Premium Pay Rates',
    description: 'Enter total percentages of hourly basic pay for qualifying work. Night differential is an additional percentage. Confirm the applicable holiday advisory and base-pay treatment during review.',
    fields: premiumFields.map(([key, label]) => percent(key, `${label} (%)`, key === 'nightDifferential' ? 100 : 1000)),
    templates: [template('DOLE premium reference rates', Object.fromEntries(premiumFields.map(([key, , rate]) => [key, rate])), source.dole)],
  },
  attendance_adjustments: {
    label: 'Attendance-Based Adjustments',
    description: 'Payroll prices approved missed time. Attendance owns the eligibility and timekeeping inputs.',
    fields: ['Late', 'Undertime', 'Absence', 'Unpaid Leave'].map((label, index) => percent(
      ['late', 'undertime', 'absence', 'unpaidLeave'][index], `${label} Deduction (%)`)),
    templates: [template('Workbook missed-time policy', { late: 100, undertime: 100, absence: 100, unpaidLeave: 100 })],
  },
  earnings_tax: {
    label: 'Earnings and Tax Classification',
    description: 'Choose one BIR compensation category per earning. Statutory contribution bases are maintained in the agency rules.',
    fields: Object.entries(earningLabels).map(([key, label]) => select(key, label, taxChoices)),
    templates: [],
  },
  sss: {
    label: 'SSS Contribution Rules',
    description: 'Use the complete monthly compensation schedule, with employee and employer components and employer-only EC.',
    fields: [field('basisReference', 'Covered Monthly Compensation Rule', 'textarea')],
    tables: [
      { key: 'brackets', label: 'SSS Brackets', columns: [
        amount('lower', 'From'), amount('upper', 'Through', true), amount('msc', 'MSC'),
        amount('employeeSS', 'EE Regular SS'), amount('employeeMPF', 'EE MPF'), amount('employeeTotal', 'EE Total'),
        amount('employerSS', 'ER Regular SS'), amount('employerMPF', 'ER MPF'), amount('ec', 'ER EC'), amount('employerTotal', 'ER Total'),
      ] },
    ],
    templates: [template('SSS business employers and employees, 61 brackets', {
      basisReference: 'Use covered monthly compensation under the SSS rules. Document covered or excluded types of remuneration for this employer.',
      brackets: sssRows,
    }, source.sss)],
  },
  philhealth: {
    label: 'PhilHealth Contribution Rules',
    description: 'Use monthly basic salary before attendance deductions. The total rate is the sum of the employee and employer shares.',
    fields: [amount('minimum', 'Monthly Salary Floor (PHP)'), amount('maximum', 'Monthly Salary Ceiling (PHP)'),
      percent('employeeRate', 'Employee Share (%)'), percent('employerRate', 'Employer Share (%)')],
    templates: [template('PhilHealth monthly basic salary schedule',
      { minimum: 10000, maximum: 100000, employeeRate: 2.5, employerRate: 2.5 }, source.philhealth)],
  },
  pagibig: {
    label: 'Pag-IBIG Contribution Rules',
    description: 'Use actual fund salary to select the bracket, then apply the fund salary ceiling to the basis.',
    fields: [amount('maximum', 'Maximum Fund Salary (PHP)'), field('basisReference', 'Fund Salary Rule', 'textarea')],
    tables: [{ key: 'brackets', label: 'Fund Salary Brackets', columns: [
      amount('lower', 'From'), amount('upper', 'Through', true), percent('employeeRate', 'Employee (%)'), percent('employerRate', 'Employer (%)'),
    ] }],
    templates: [template('Pag-IBIG Circular 460', { maximum: 10000,
      basisReference: 'Use the fund salary definition in Circular 460 and document applicable covered compensation and allowances.',
      brackets: [{ lower: 0, upper: 1500, employeeRate: 1, employerRate: 2 },
        { lower: 1500.01, upper: null, employeeRate: 2, employerRate: 2 }],
    }, source.pagibig)],
  },
  bir: {
    label: 'BIR Withholding Tax',
    description: 'Verify the centavo boundaries in Annex E, including the printed ₱10,417 transition. The regular semi-monthly table and annual schedule are draft references.',
    fields: [amount('benefitsCeiling', 'Annual 13th Month and Other Benefits Ceiling (PHP)'),
      field('annualReference', 'Annual Schedule Reference')],
    tables: [{ key: 'brackets', label: 'Withholding and Annual Tax Brackets', columns: [
      select('frequency', 'Frequency', { daily: 'Daily', weekly: 'Weekly', semi_monthly: 'Semi-monthly', monthly: 'Monthly', annual: 'Annual' }),
      amount('lower', 'From'), amount('upper', 'Through', true), amount('fixed', 'Fixed Tax'),
      percent('rate', 'Rate (%)'), amount('threshold', 'Excess Threshold'),
    ] }],
    templates: [template('BIR semi-monthly and annual tables',
      { benefitsCeiling: 90000, annualReference: source.annualTax, brackets: [...semiMonthlyTax, ...annualTax] }, source.bir)],
  },
  benefit: {
    label: 'De Minimis Benefits',
    description: 'Add a custom benefit or start from a statutory template. Edits and deactivation add versions under the same benefit ID.',
    fields: [field('name', 'Benefit Name'), field('category', 'Benefit Category'), field('description', 'Description', 'textarea'),
      amount('amount', 'Benefit Amount (PHP)', true), amount('limit', 'Tax-Exempt Limit', true),
      select('limitType', 'Limit Type', { php: 'Peso amount', days: 'Days', minimum_wage_percent: '% of regional minimum wage', none: 'No exemption' }),
      select('period', 'Applicable Period', entries(['Monthly', 'Semi-Annual', 'Annual', 'Per qualifying day', 'Per payment'])),
      field('eligibility', 'Eligibility Conditions', 'textarea'), field('documents', 'Required Supporting Documents', 'textarea'),
      select('taxCategory', 'Tax Classification', taxChoices),
      select('excessTreatment', 'Taxable Excess Treatment', { other_benefits_then_taxable: 'Apply other-benefits ceiling, then taxable', supplementary: 'Taxable supplementary', regular: 'Taxable regular', review: 'Manual review' }),
      field('active', 'Active', 'boolean')],
    templates: [
      benefit('Rice Subsidy', 2500, 'Monthly', 'Monthly subsidy or qualifying rice in kind within the monetary limit.'),
      benefit('Clothing Allowance', 8000, 'Annual', 'Uniform or clothing allowance.'),
      benefit('Medical Assistance', 12000, 'Annual', 'Actual qualifying medical assistance.'),
      benefit('Laundry Allowance', 400, 'Monthly', 'Laundry allowance paid to the employee.'),
      benefit('Achievement Awards', 12000, 'Annual', 'Established written plan that does not favor highly paid employees.'),
      benefit('Christmas and Anniversary Gifts', 6000, 'Annual', 'Christmas or major anniversary gifts.'),
      benefit('Medical Cash Allowance for Dependents', 2000, 'Semi-Annual', 'Employee dependents. The regulation also specifies a monthly alternative of ₱333.'),
      benefit('Overtime / Night-Shift Meal Allowance', 30, 'Per qualifying day', 'Qualifying overtime or night work. Use the applicable regional basic minimum wage.', { limitType: 'minimum_wage_percent' }),
      benefit('CBA and Productivity Incentives', 12000, 'Annual', 'Combined cap across CBA and productivity incentive payments.'),
      benefit('Monetized Unused Vacation Leave', 12, 'Annual', 'Private employee with unused vacation leave credits.', { limitType: 'days' }),
    ],
  },
};
