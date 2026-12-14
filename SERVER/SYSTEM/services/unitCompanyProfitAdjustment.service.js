import { COMPANY_PROFIT_STAGES, roundProfitMoney } from './networkCompanyProfitTerms.js';

const problem = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const roundRate = value => Math.round(value * 10000) / 10000;

export function planUnitCompanyProfit({ basis, value, base, stages = [] }) {
  const precision = basis === 'rate' ? 4 : 2;
  const input = String(value ?? '').trim();
  if (!['rate', 'amount'].includes(basis) || !new RegExp(`^\\d+(?:\\.\\d{1,${precision}})?$`).test(input)) {
    throw problem('Enter a nonnegative rate or peso amount.', 400);
  }
  const number = Number(input);
  if (!(base > 0)) throw problem('A saved commission base is required for this account.');
  if (number > (basis === 'rate' ? 100 : base)) throw problem('Company Profit cannot exceed the saved commission base.', 400);
  const rate = basis === 'rate' ? number : roundRate(number / base * 100);
  const amount = basis === 'amount' ? number : roundProfitMoney(base * rate / 100);
  const previous = stages.length ? stages : COMPANY_PROFIT_STAGES.map(([stage, triggerPercent, weight]) => ({
    stage, triggerPercent, weight, status: 'Pending', amount: 0, locked: false,
  }));
  const lockedAmount = roundProfitMoney(previous.reduce((sum, stage) => sum + (stage.locked ? stage.amount : 0), 0));
  const unpaid = previous.filter(stage => !stage.locked);
  const weight = unpaid.reduce((sum, stage) => sum + stage.weight, 0);
  if (amount < lockedAmount) throw problem('Company Profit cannot be reduced below payout amounts already recorded or documented.');
  const remaining = roundProfitMoney(amount - lockedAmount);
  if (remaining && !weight) throw problem('Every payout milestone is closed. An increase requires a separate payout authorization.');
  let cumulativeWeight = 0;
  let allocated = 0;
  const next = previous.map(stage => {
    if (stage.locked) return stage;
    cumulativeWeight += stage.weight;
    const nextAllocated = weight ? roundProfitMoney(remaining * cumulativeWeight / weight) : 0;
    const stageAmount = roundProfitMoney(nextAllocated - allocated);
    allocated = nextAllocated;
    return { ...stage, amount: stageAmount };
  });
  return { rate, amount, lockedAmount, stages: next };
}
