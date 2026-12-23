// Pure policy for one in-house commission milestone, one account, one Network.
// Callers must first discover the full recipient list from the database.
export const validateExactBulkRecipients = ({ profitId, sellers = [], entries = [] }) => {
  const error = (message) => Object.assign(new Error(message), { statusCode: 400 });
  if ((profitId != null && (!Number.isSafeInteger(Number(profitId)) || Number(profitId) <= 0))
    || !Array.isArray(entries) || entries.length > 100)
    throw error('Invalid batch recipients.');
  const companyKey = profitId == null ? '' : `company:${Number(profitId)}`;
  const expected = new Set([...(companyKey ? [companyKey] : []),
    ...sellers.map(s=>`seller:${Number(s.commissionId)}`)]);
  if (expected.size !== sellers.length + Number(Boolean(companyKey))) throw error('Saved recipient IDs are duplicated.');
  const incoming = new Map();
  for (const entry of entries) {
    const id = Number(entry?.commissionId);
    const key = entry?.type === 'company' ? companyKey :
      entry?.type === 'seller' && Number.isSafeInteger(id) && id > 0 ? `seller:${id}` : '';
    if (!key || incoming.has(key)) throw error('Recipient list has a duplicate or invalid entry.');
    incoming.set(key,entry);
  }
  if (incoming.size !== expected.size || [...expected].some(key=>!incoming.has(key)))
    throw error('Recipients changed. Refresh and review all payees again.');
  return { expected:[...expected], incoming };
};

export const isLiveBulkStageEligible = (computedStatus) => ['Eligible','Released','Earned on Cancellation'].includes(computedStatus);
export const isForfeitedRelease = (status) => ['Forfeited on Cancellation', 'Cancelled'].includes(status);
export const isSettledRelease = (status) => status === 'Released' || isForfeitedRelease(status);
export const isCompanyProfitSourcePayable = (accountStatus, sourceStatus) => accountStatus === 'cancelled'
  ? ['Earned on Cancellation', 'Released'].includes(sourceStatus)
  : ['Eligible', 'Released'].includes(sourceStatus);

export const companyProfitStageStatus = (status, accountStatus, sourceStatus) => {
  if (status === 'Released' || accountStatus !== 'cancelled') return status;
  if (isForfeitedRelease(sourceStatus)) return 'Forfeited on Cancellation';
  if (sourceStatus === 'On Hold') return 'On Hold';
  if (isCompanyProfitSourcePayable(accountStatus, sourceStatus)) {
    return status === 'On Hold' ? 'On Hold' : 'Earned on Cancellation';
  }
  return 'Cancellation Review';
};

export const countPendingBulkRecipients = (companyStatus, sellerStatuses = []) =>
  Number(['Pending', 'Earned on Cancellation'].includes(companyStatus)) + sellerStatuses.filter(status=>!isSettledRelease(status)).length;

export const inHouseReleaseStages = ['1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention'];

export const releaseDateOnly = value => value instanceof Date
  ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);

export const historicalMilestoneDateProblem = (milestones, stage, actualDate) => {
  const stageIndex = inHouseReleaseStages.indexOf(stage);
  for (const milestone of milestones) {
    const index = inHouseReleaseStages.indexOf(milestone.release_stage);
    if (index < 0 || index === stageIndex) continue;
    const savedDate = releaseDateOnly(milestone.actual_release_date);
    const released = milestone.release_status === 'Released';
    if (index < stageIndex && (!released || !savedDate || savedDate > actualDate)) {
      return `Record ${milestone.release_stage} on or before this date first.`;
    }
    if (index > stageIndex && released && savedDate && savedDate < actualDate) {
      return `This date must be on or before the recorded ${milestone.release_stage} (${savedDate}).`;
    }
  }
  return '';
};

