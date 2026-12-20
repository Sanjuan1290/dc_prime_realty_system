export const copySharedReceiptDetails = (forms, selectedKey, recipientKeys = Object.keys(forms || {})) => {
  const sourceForm = forms?.[selectedKey];
  const source = sourceForm?.receiptDetails;
  const paymentMethod = sourceForm?.paymentMethod;
  if (!paymentMethod || !source?.receiptDate || !String(source?.witnessName || '').trim()) {
    return { forms, copied: 0, reason: 'missing_source' };
  }

  const sharedFields = { receiptDate: source.receiptDate, witnessName: source.witnessName };
  const bankFields = {};
  if (paymentMethod !== 'cash') {
    for (const field of ['bankName', 'accountNumber']) {
      if (String(source[field] ?? '').trim()) bankFields[field] = source[field];
    }
  }

  const recipients = new Set(recipientKeys);
  let copied = 0;
  const updated = Object.fromEntries(Object.entries(forms).map(([key, form]) => {
    if (key === selectedKey || !recipients.has(key)) return [key, form];
    const receipt = form.receiptDetails || {};
    const methodChanged = form.paymentMethod !== paymentMethod;
    const resetBank = paymentMethod === 'cash' || methodChanged ? { bankName: '', accountNumber: '' } : {};
    const fields = { ...sharedFields, ...resetBank, ...bankFields };
    if (!methodChanged && Object.entries(fields).every(([field, value]) => receipt[field] === value)) return [key, form];
    copied += 1;
    return [key, { ...form, paymentMethod, receiptDetails: { ...receipt, ...fields } }];
  }));
  return { forms: copied ? updated : forms, copied, reason: copied ? 'copied' : 'unchanged' };
};

