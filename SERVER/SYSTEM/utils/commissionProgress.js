const toNumber = (value) => {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
};

const roundMoney = (value) => Math.round((toNumber(value) + Number.EPSILON) * 100) / 100;
const clean = (value) => String(value ?? '').trim().toLowerCase();

export const calculateProgressFromPrincipal = ({
  terms = {}, verifiedCash = 0, principalPaid = 0, downpaymentPaid = 0, lmfWaived = 0,
} = {}) => {
  const approvedDpDiscount = roundMoney(terms.downpaymentDiscountTotal);
  const remainingDpCash = roundMoney(terms.downpaymentTotal);
  const earnedDpDiscount = approvedDpDiscount <= 0
    ? 0
    : remainingDpCash <= 0
      ? approvedDpDiscount
      : roundMoney(Math.min(approvedDpDiscount, approvedDpDiscount * (downpaymentPaid / remainingDpCash)));
  const tcp = roundMoney(terms.tcp);
  const waivedLmf = roundMoney(Math.min(Math.max(0, lmfWaived), toNumber(terms.legalMiscFeeAmount)));
  const settledValue = roundMoney(Math.min(principalPaid + earnedDpDiscount + waivedLmf, tcp));
  const remainingBalance = roundMoney(Math.max(tcp - settledValue, 0));
  const settledCents = Math.round(settledValue * 100);
  const tcpCents = Math.round(tcp * 100);

  return {
    tcp,
    verifiedCash: roundMoney(verifiedCash),
    principalPaid: roundMoney(principalPaid),
    downpaymentPaid: roundMoney(downpaymentPaid),
    approvedDpDiscount,
    earnedDpDiscount,
    settledValue,
    // A displayed two-decimal percentage must never cross a stored milestone early.
    paymentPercent: tcpCents > 0 ? Math.floor(settledCents * 10000 / tcpCents) / 100 : 0,
    remainingBalance,
    paymentComplete: tcp > 0 && remainingBalance <= 0.009,
  };
};

export const calculateCommissionPaymentProgress = ({
  terms = {}, payments = [], cutoffDate = null,
} = {}) => {
  const totals = { verifiedCash: 0, principalPaid: 0, downpaymentPaid: 0 };
  for (const payment of payments) {
    if (clean(payment.lot_project_payment_status) !== 'verified') continue;
    const date = String(payment.lot_project_payment_date || '').slice(0, 10);
    if (cutoffDate && (!date || date > cutoffDate)) continue;
    const cash = toNumber(payment.lot_project_payment_amount);
    const principal = Math.max(0, cash - toNumber(payment.interest) - toNumber(payment.penalty));
    totals.verifiedCash += cash;
    totals.principalPaid += principal;
    if (['downpayment', 'down_payment'].includes(clean(payment.lot_project_payment_type))) {
      totals.downpaymentPaid += principal;
    }
  }
  return calculateProgressFromPrincipal({ terms, ...totals });
};
