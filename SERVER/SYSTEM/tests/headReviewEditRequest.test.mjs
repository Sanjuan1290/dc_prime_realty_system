import assert from 'node:assert/strict';
import test from 'node:test';
import { attachHeadReviewEdit } from '../../../CLIENT/SYSTEM/src/utils/headReviewEditRequest.js';
import { getReviewRecordLink } from '../../../CLIENT/SYSTEM/src/utils/reviewRecordLinks.js';
import { dismissReviewRecordQuery } from '../../../CLIENT/SYSTEM/src/utils/reviewRecordNavigation.js';

const headEdit = { reviewId: 21, revision: 3, version: 'a'.repeat(64) };
const args = { actorRole: 'operations_head', reviewId: 21, mode: 'correct', headEdit };
const listing = {
  entity_type: 'lot_project_listing', entity_id: '60064', action_key: 'listing.documents.update',
  lot_project_slug: 'project-qa', recordLocation: { kind: 'listing_profile', listingId: 60064 },
};
const url = review => new URL(getReviewRecordLink({ ...args, review }), 'http://127.0.0.1');

test('a Head record link sends the exact selected review and versions on its normal save only', () => {
  const location = url(listing);
  assert.equal(location.searchParams.get('tab'), 'documents');
  assert.equal(location.searchParams.get('reviewView'), null);
  const data = JSON.stringify({ reviewId: 21, documents: [{ documentId: 7 }] });
  const base = '/projects/lot-projects/project-qa/listings/';
  assert.deepEqual(JSON.parse(attachHeadReviewEdit(base + '60064/document-requirements', data, location)), {
    documents: [{ documentId: 7 }], headReviewEdit: headEdit,
  });
  for (const path of [base + '60065/document-requirements', base + '60064', base + '60064/client-profile']) {
    assert.equal(attachHeadReviewEdit(path, data, location), data);
  }
  const dismissed = dismissReviewRecordQuery(location.searchParams);
  assert.equal(dismissed.get('headRecordVersion'), null);
  assert.equal(dismissed.get('reviewReturnId'), '21');
});

test('payment and seller edits keep business authorizations and leave other review modes alone', () => {
  const payment = {
    ...listing, action_key: 'payment.create', entity_type: 'lot_project_payment', entity_id: '30',
    recordLocation: { kind: 'listing_profile', accountId: 91, listingId: 60064, paymentId: 30 },
  };
  const paymentPath = '/projects/lot-projects/project-qa/listings/60064/payments/30';
  const body = JSON.stringify({ amount: 123, approvalRequestId: 99, reviewId: 21 });
  assert.deepEqual(JSON.parse(attachHeadReviewEdit(paymentPath, body, url(payment))), {
    amount: 123, approvalRequestId: 99, headReviewEdit: headEdit,
  });
  assert.equal(attachHeadReviewEdit(paymentPath + '/correction-code', body, url(payment)), body);
  assert.equal(attachHeadReviewEdit(paymentPath, body, new URL('http://127.0.0.1/?reviewId=21&auditCaseId=6')), body);

  const seller = {
    action_key: 'seller.edit', entity_type: 'accredited_seller', entity_id: '552',
    recordLocation: { kind: 'seller', sellerId: 552, sellerUserId: 44, sellerGroupId: 4, groupType: 'in_house' },
  };
  assert.equal(JSON.parse(attachHeadReviewEdit('/user/editUser/44', '{}', url(seller))).headReviewEdit.reviewId, 21);
  assert.equal(attachHeadReviewEdit('/user/editUser/552', '{}', url(seller)), '{}');
});
