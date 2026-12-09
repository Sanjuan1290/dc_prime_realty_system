import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  assertEntityNotReviewLocked,
  buildReviewPayloadHash,
  createOperationalReview,
} from '../services/operationalReview.service.js';
import { resolveAuditCaseResponders } from '../services/auditCaseResponder.service.js';
import { authorizeGovernedAction } from '../services/governedAction.service.js';
import { REVIEW_ACTIONS } from '../config/reviewActions.js';

const readProjectFile = (relativePath) => readFile(new URL(`../../../${relativePath}`, import.meta.url), 'utf8');

// Minimal mysql2-style fake: each handler is [regex, (sql, params) => result].
const fakeConnection = (handlers = []) => {
  const calls = [];
  return {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      for (const [pattern, respond] of handlers) {
        if (pattern.test(sql)) return respond(sql, params);
      }
      if (/^\s*INSERT/i.test(sql)) return [{ insertId: 41 }];
      if (/^\s*UPDATE|^\s*DELETE/i.test(sql)) return [{ affectedRows: 1 }];
      return [[]];
    },
  };
};
const withApprovalTypeColumn = [/information_schema\.COLUMNS/, () => [[{ 1: 1 }]]];

test('every registered review action names a valid department and entity', () => {
  for (const [key, definition] of Object.entries(REVIEW_ACTIONS)) {
    assert.ok(['marketing', 'sales', 'accounting', 'operations'].includes(definition.department), key);
    assert.ok(definition.entityType, key);
    assert.ok(definition.label, key);
  }
});

test('every actionKey used in the code is registered', async () => {
  const sources = await Promise.all([
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ReservationCorrection.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ReserveListing.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/ClientProfile.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/BuyerForms/BuyerForms.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/Commissions/Commissions.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/PaymentProofs.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/SignedAcknowledgement.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/Documents.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/Listings/Listings.controller.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/Listings/ListingImports.controller.js',
    'SERVER/SYSTEM/controllers/System/sellerGroup.controller.js',
    'SERVER/SYSTEM/controllers/System/users.controllers.js',
    'SERVER/SYSTEM/controllers/Lot_Projects/Settings/Settings.controller.js',
  ].map(readProjectFile));
  const keys = new Set(sources.join('\n').match(/actionKey: '([a-z_.]+)'/g)?.map((match) => match.slice(12, -1)) || []);
  keys.add('payment.edit'); keys.add('payment.void'); keys.add('reservation.correct_unit'); keys.add('project.settings.update');
  for (const key of keys) assert.ok(REVIEW_ACTIONS[key], `${key} is not registered`);
});

test('unregistered review actions are rejected', async () => {
  const connection = fakeConnection([withApprovalTypeColumn]);
  await assert.rejects(
    createOperationalReview(connection, { actor: { id: 1, role: 'accounting_staff' }, actionKey: 'payment.mystery', department: 'accounting', entityType: 'x', entityId: 1 }),
    /not registered/
  );
  await assert.rejects(
    createOperationalReview(connection, { actor: { id: 1, role: 'sales_staff' }, actionKey: 'payment.create', department: 'sales', entityType: 'x', entityId: 1 }),
    /belongs to accounting/
  );
});

test('Super Admin emergency change goes to the Auditor without a fake Head reviewer', async () => {
  const connection = fakeConnection([withApprovalTypeColumn]);
  const result = await createOperationalReview(connection, {
    actor: { id: 9, role: 'super_admin' }, actionKey: 'payment.edit', department: 'accounting',
    entityType: 'lot_project_payment', entityId: 5, headPreApprovedByUserId: 9,
  });
  assert.equal(result.status, 'pending_auditor_review');
  assert.equal(result.approvalType, 'emergency_super_admin');
  const insert = connection.calls.find((call) => /INSERT INTO operational_reviews/.test(call.sql));
  assert.equal(insert.params[11], null, 'head_reviewed_by_user_id must be null');
  assert.equal(insert.params.at(-1), 'emergency_super_admin');
});

test('A separate Head operation keeps the original Staff review and creates its own review', async () => {
  const open = { operational_review_id: 77, review_number: 'REV-00000077', status: 'pending_head_review', claimed_by_user_id: null, initiated_by_user_id: 3, after_snapshot_json: { amount: 100 } };
  const connection = fakeConnection([
    withApprovalTypeColumn,
    [/FROM operational_reviews\s+WHERE entity_type = \? AND entity_id = \? AND department = \?/, () => [[open]]],
  ]);
  const result = await createOperationalReview(connection, {
    actor: { id: 4, role: 'accounting_head' }, actionKey: 'payment.edit', department: 'accounting',
    entityType: 'lot_project_payment', entityId: 5, afterSnapshot: { amount: 120 },
  });
  assert.deepEqual([result.reviewId, result.status, result.headCorrected], [41, 'pending_auditor_review', undefined]);
  assert.ok(connection.calls.some((call) => /INSERT INTO operational_reviews/.test(call.sql)));
  assert.ok(!connection.calls.some((call) => /UPDATE operational_reviews[\s\S]*after_snapshot_json/.test(call.sql)), 'prior review evidence is immutable');
});

test('all review and case stages leave records editable without querying a review lock', async () => {
  const connection = fakeConnection([[ /FROM operational_reviews WHERE entity_type=\?/, () => { throw new Error('No review-lock SELECT allowed'); } ]]);
  for (const status of ['pending_head_review','pending_auditor_review','returned_for_correction','audit_case_open','correction_required','pending_auditor_recheck']) {
    assert.equal(await assertEntityNotReviewLocked(connection, { entityType: 'p', entityId: 1, status }), true);
  }
  assert.equal(connection.calls.length, 0);
});

test('Audit Case responders: emergency, original Head, fallback, reassigned', async () => {
  const connection = fakeConnection([
    [/u\.role = 'system_admin'/, () => [[{ id: 7 }, { id: 8 }]]],
    [/WHERE u\.role = \? AND u\.status = 'active'/, () => [[{ id: 4 }, { id: 5 }]]],
    [/WHERE id = \? AND status = 'active'/, (_sql, params) => [params[0] === 6 ? [{ id: 6 }] : []]],
  ]);
  assert.deepEqual(await resolveAuditCaseResponders(connection, { approval_type: 'emergency_super_admin', initiated_by_role: 'super_admin', department: 'accounting' }), { mode: 'system_admin_case_responder', userIds: [7, 8], originalHeadUserId: null });
  assert.equal((await resolveAuditCaseResponders(connection, { department: 'accounting', head_reviewed_by_user_id: 4 })).mode, 'original_head');
  const fallback = await resolveAuditCaseResponders(connection, { department: 'accounting', head_reviewed_by_user_id: 99 });
  assert.deepEqual([fallback.mode, fallback.userIds], ['department_head_fallback', [4, 5]]);
  assert.deepEqual((await resolveAuditCaseResponders(connection, { department: 'accounting', head_reviewed_by_user_id: 4, assigned_responder_user_id: 6 })).userIds, [6]);
});

test('Governed actions: Head direct, Super Admin emergency, Staff files a request then applies after approval', async () => {
  const base = { actionKey: 'cancellation.start', projectId: 1, entityId: 20, entityLabel: 'LA-0101', payload: { action: 'start_cancellation', actorId: 3 } };
  const head = await authorizeGovernedAction(fakeConnection(), { ...base, actor: { id: 4, role: 'sales_head' } });
  assert.deepEqual([head.authorized, head.authorizationType, head.headPreApprovedByUserId, head.department], [true, 'department_head', 4, 'sales']);
  const emergency = await authorizeGovernedAction(fakeConnection(), { ...base, actor: { id: 9, role: 'super_admin' } });
  assert.equal(emergency.authorizationType, 'emergency_super_admin');

  const pending = await authorizeGovernedAction(fakeConnection(), { ...base, actor: { id: 3, role: 'sales_staff' } });
  assert.equal(pending.authorized, false);
  assert.equal(pending.pending.status, 'pending');

  const hash = buildReviewPayloadHash(base.payload);
  const approvedRow = {
    protected_change_request_id: 12, request_number: 'APR-00000012', status: 'approved', requested_by_user_id: 3,
    action_key: 'cancellation.start', entity_type: 'lot_project_cancellation', entity_id: '20',
    request_payload_hash: hash, expires_at: new Date(Date.now() + 3600_000), reviewed_by_head_user_id: 4,
  };
  const approvedConnection = fakeConnection([
    [/status IN \('pending','approved'\)/, () => [[approvedRow]]],
    [/WHERE protected_change_request_id=\? LIMIT 1 FOR UPDATE/, () => [[approvedRow]]],
  ]);
  const applied = await authorizeGovernedAction(approvedConnection, { ...base, actor: { id: 3, role: 'sales_staff' } });
  assert.deepEqual([applied.authorized, applied.authorizationType, applied.headPreApprovedByUserId], [true, 'head_approval', 4]);
  assert.ok(approvedConnection.calls.some((call) => /status='used'/.test(call.sql)));
});

test('Cancellations and reserved/sold edits are wired to Head approval and the Auditor', async () => {
  const listings = await readProjectFile('SERVER/SYSTEM/controllers/Lot_Projects/Listings/Listings.controller.js');
  assert.match(listings, /cancellationReviewActionKey\(statusTransitionAction\)/);
  assert.match(listings, /governedActionKey = 'listing\.protected_edit'/);
  assert.match(listings, /createOperationalReview\(connection, \{[\s\S]*actionKey: governedActionKey/);
  assert.match(listings, /consume: false/);
});

test('Review Center retains status and correction controls in the compact layout', async () => {
  const page = await readProjectFile('CLIENT/SYSTEM/src/pages/System/ReviewCenter.jsx');
  assert.match(page, /Awaiting Department Head Review/);
  assert.match(page, /Awaiting Auditor Review/);
  assert.match(page, /ReviewInformationDialog/);
  assert.match(page, /setAction\('no-issue'\)/);
  assert.match(page, /Super Admin direct entry/);
  assert.doesNotMatch(page, /Correct &amp; Confirm/);
  assert.match(page, /resolve-with-notes/);
  assert.match(page, /canApplyAuditCorrection/);
  assert.match(page, /Operational Review Queue/);
});







