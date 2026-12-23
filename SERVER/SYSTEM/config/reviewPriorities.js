export const REVIEW_PRIORITIES = Object.freeze(['low', 'normal', 'high']);
export const AUDIT_CASE_SEVERITIES = Object.freeze(['low', 'moderate', 'high']);

// Classify transaction risk independently of required approvals or workflow status.
export const REVIEW_ACTION_PRIORITIES = Object.freeze({
  'payment.create': 'normal',
  'payment.create_with_penalty_waiver': 'high',
  'payment.full_settlement_charge_review': 'high',
  'payment.edit': 'high',
  'soa.penalty_policy': 'high',
  'payment.void': 'high',
  'payment.lmf_waiver': 'high',
  'payment.penalty_extension.create': 'high',
  'payment.penalty_extension.update': 'high',
  'payment.penalty_correction.create': 'high',
  'payment.penalty_waiver.create': 'high',
  'payment.penalty_restore': 'high',
  'commission.adjust_unit': 'high',
  'commission.adjust_unit_company_profit': 'high',
  'commission.assigned_seller_change': 'high',
  'payment_proof.verify': 'normal',
  'commission.release': 'high',
  'commission.hold': 'high',
  'commission.unhold': 'high',
  'signed_receipt.upload': 'normal',
  'cancellation.settle': 'high',
  'cancellation.void_unpaid': 'high',
  'reservation.create': 'normal',
  'buyer_profile.edit': 'high',
  'buyer_form.approve': 'normal',
  'reservation.controlled_correction': 'high',
  'reservation.correct_unit': 'high',
  'cancellation.start': 'high',
  'cancellation.cancel': 'high',
  'listing.create': 'normal',
  'listing.combine': 'normal',
  'listing.uncombine': 'normal',
  'listing.edit': 'high',
  'listing.bulk_edit': 'high',
  'listing.bulk_protected_edit': 'high',
  'listing.delete': 'high',
  'listing.import': 'normal',
  'listing.import_undo': 'high',
  'listing.documents.update': 'normal',
  'project.settings.update': 'high',
  'listing.protected_edit': 'high',
  'cancellation.release_unit': 'high',
  'network.create': 'normal',
  'network.edit': 'low',
  'network.status': 'normal',
  'network.delete': 'normal',
  'network.rates.update': 'high',
  'network.members.import': 'normal',
  'network.members.import.undo': 'high',
  'seller.create': 'normal',
  'network.members.bulk_edit': 'high',
  'seller.manager_restore': 'high',
  'seller.manager_replace': 'high',
  'seller.status': 'normal',
  'seller.edit': 'normal',
});

const BUYER_CONTACT_FIELDS = new Set([
  'contactNo', 'residencePhoneNumber', 'email', 'presentAddress', 'presentZipCode', 'permanentAddress', 'permanentZipCode',
  'secondBuyerContactNo', 'secondBuyerResidencePhoneNumber', 'secondBuyerEmail',
  'secondBuyerPresentAddress', 'secondBuyerPresentZipCode', 'secondBuyerPermanentAddress', 'secondBuyerPermanentZipCode',
]);

export function automaticReviewPriority(actionKey, beforeSnapshot, afterSnapshot) {
  if (actionKey === 'buyer_profile.edit' && beforeSnapshot?.profile && afterSnapshot?.profile) {
    const before = beforeSnapshot.profile;
    const after = afterSnapshot.profile;
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
    if (changed.length && changed.every(key => BUYER_CONTACT_FIELDS.has(key))) return 'low';
  }
  return Object.hasOwn(REVIEW_ACTION_PRIORITIES, actionKey) ? REVIEW_ACTION_PRIORITIES[actionKey] : 'normal';
}

export const highestReviewPriority = (...priorities) =>
  REVIEW_PRIORITIES[Math.max(-1, ...priorities.map(priority => REVIEW_PRIORITIES.indexOf(priority)))] ?? null;

export function reviewRevisionPriority(review, actionPriority, approvalPriority = null) {
  const automaticPriority = highestReviewPriority(review.automatic_priority, actionPriority);
  if (!approvalPriority && automaticPriority === review.automatic_priority) return null;
  return {
    automaticPriority,
    priority: highestReviewPriority(review.priority, automaticPriority, approvalPriority),
  };
}
