import { earningKeys } from '../services/payrollStatutoryCalculation.service.js';

// SSS Circular 2024-006. Bracket lower bounds increase by ₱500 from ₱5,250.
// Aggregate SSS amounts include the mandatory provident fund where applicable.
const sss = {
  brackets: Array.from({ length: 61 }, (_, i) => {
    const msc = 5000 + 500 * i;
    return [i ? msc - 250 : 0, msc, msc * 0.05, msc * 0.10, msc < 15000 ? 10 : 30];
  }),
};
// BIR RR 11-2018, Annex E and section 2.79(B)(5)(b).
// The daily fixture omits the ambiguous printed last row. Tests use lower rows.
const bir = {
  daily: [[0, 0, 0], [685, 0, 1500], [1096, 61.65, 2000], [2192, 280.85, 2500], [5479, 1102.60, 3000]],
  weekly: [[0, 0, 0], [4808, 0, 1500], [7692, 432.60, 2000], [15385, 1971.20, 2500], [38462, 7740.45, 3000], [153846, 42355.65, 3500]],
  semi_monthly: [[0, 0, 0], [10417, 0, 1500], [16667, 937.50, 2000], [33333, 4270.70, 2500], [83333, 16770.70, 3000], [333333, 91770.70, 3500]],
  monthly: [[0, 0, 0], [20833, 0, 1500], [33333, 1875, 2000], [66667, 8541.80, 2500], [166667, 33541.80, 3000], [666667, 183541.80, 3500]],
  annual: [[0, 0, 0], [250000, 0, 1500], [400000, 22500, 2000], [800000, 102500, 2500], [2000000, 402500, 3000], [8000000, 2202500, 3500]],
  other_benefits_ceiling: 90000,
};
const company = {
  annual_workdays: 260, ordinary_minutes: 480, contribution_collection: 'second_half_actual', tax_frequency: 'semi_monthly',
  required_ids: ['sss'],
  earnings: Object.fromEntries(earningKeys.map(key => [key, {
    tax: ['thirteenth_month', 'other_benefit', 'de_minimis_benefit'].includes(key) ? 'benefit_review' : key === 'basic_pay' ? 'regular' : 'supplementary',
    sss: true, pagibig: true,
  }])),
};
export const ruleFixtures = {
  company: { effective_from: '2025-01-01', official_reference: 'Synthetic company policy approval for QA', rules: company },
  sss: { effective_from: '2025-01-01', official_reference: 'https://www.sss.gov.ph/wp-content/uploads/2024/12/CI-2024-006-Publication.pdf', rules: sss },
  philhealth: { effective_from: '2025-01-01', official_reference: 'https://www.philhealth.gov.ph/advisories/2025/PA2025-0002.pdf',
    rules: { minimum: 10000, maximum: 100000, employee_rate_bps: 250, employer_rate_bps: 250 } },
  pagibig: { effective_from: '2024-02-01', official_reference: 'https://www.pagibigfund.gov.ph/about_publication_circulars_memberservices.html',
    rules: { maximum: 10000, brackets: [[0, 100, 200], ['1500.01', 200, 200]] } },
  bir: { effective_from: '2023-01-01', official_reference: 'https://bir-cdn.bir.gov.ph/local/pdf/RR%20No.%2011-2018.pdf', rules: bir },
};
