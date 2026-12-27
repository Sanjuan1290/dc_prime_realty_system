export const EXTRA_PRINCIPAL = 'extra_principal';
export const EXTRA_PRINCIPAL_LABEL = 'Extra Payment to Principal';

export function readPrincipalPayment(value) {
  if (!value) return null;
  const record = typeof value === 'string' ? JSON.parse(value) : value;
  if (record.version !== 1 || !Array.isArray(record.dues)) {
    throw new Error('Unsupported extra principal payment record.');
  }
  return record;
}

export function principalPaymentSummary(value) {
  const record = readPrincipalPayment(value);
  return record?.summary || null;
}
