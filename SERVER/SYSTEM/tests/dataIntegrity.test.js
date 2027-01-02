import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dirname, '..', '..', '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

test('the effective Data Integrity grant and the user-bound PIN session are both required', async () => {
  const { requirePermission } = await import('../middleware/auth.middleware.js');
  const { PERMISSIONS } = await import('../config/permissions.js');
  const { createDataIntegrityAccessToken, DATA_INTEGRITY_ACCESS_COOKIE, requireDataIntegrityPin } =
    await import('../middleware/dataIntegrityAccess.middleware.js');
  const permission = PERMISSIONS.SYSTEM_DATA_INTEGRITY_VIEW;
  const user = { id: 81, role: 'auditor', permissions: [permission] };
  const { token } = createDataIntegrityAccessToken({ userId: user.id });
  const request = (actor, cookie) => {
    let status = 200;
    const req = { authUser: actor, cookies: { [DATA_INTEGRITY_ACCESS_COOKIE]: cookie } };
    const res = { status(code) { status = code; return this; }, json() {}, clearCookie() {} };
    requirePermission(permission)(req, res, () => requireDataIntegrityPin(req, res, () => {}));
    return status;
  };
  assert.equal(request({ ...user, permissions: [] }, token), 403);
  assert.equal(request(user), 401);
  assert.equal(request({ ...user, id: 82 }, token), 401);
  assert.equal(request(user, token), 200);
});

test('Data Integrity stays hidden from navigation and opens only through the PIN gate at /portal/data-integrity', () => {
  const router = read('SERVER/SYSTEM/routers/System/dataIntegrity.routers.js');
  const accessMiddleware = read('SERVER/SYSTEM/middleware/dataIntegrityAccess.middleware.js');
  const accessController = read('SERVER/SYSTEM/controllers/System/dataIntegrityAccess.controller.js');
  const server = read('SERVER/SYSTEM/server.js');
  const app = read('CLIENT/SYSTEM/src/App.jsx');
  const accessPage = read('CLIENT/SYSTEM/src/pages/System/DataIntegrityAccess.jsx');
  const layout = read('CLIENT/SYSTEM/src/layout/SystemLayout.jsx');
  const dashboard = read('CLIENT/SYSTEM/src/pages/Lot_Projects/Dashboard.jsx');
  const listingProfile = read('CLIENT/SYSTEM/src/pages/Lot_Projects/ListingProfile.jsx');

  assert.match(router, /router\.use\(authenticateUser\)/);
  assert.match(router, /router\.use\(requirePermission\(PERMISSIONS\.SYSTEM_DATA_INTEGRITY_VIEW\)\)/);
  assert.match(router, /router\.get\('\/access-session', getDataIntegrityAccessStatus\)/);
  assert.match(router, /router\.post\('\/unlock', unlockDataIntegrity\)/);
  assert.match(router, /router\.post\('\/lock', lockDataIntegrity\)/);
  assert.match(router, /router\.use\(requireDataIntegrityPin\)/);
  assert.match(router, /router\.get\('\/', getDataIntegrityReport\)/);
  assert.match(router, /router\.get\('\/summary', getDataIntegritySummary\)/);
  assert.match(router, /router\.get\('\/accounts\/:accountId', getDataIntegrityAccount\)/);
  assert.doesNotMatch(router, /requireExactRole\('super_admin', 'system_admin'\)/);
  assert.doesNotMatch(router, /router\.(put|patch|delete)\(/i);

  assert.match(accessMiddleware, /DATA_INTEGRITY_PINCODE/);
  assert.match(accessMiddleware, /httpOnly:\s*true/);
  assert.match(accessMiddleware, /path:\s*'\/api\/v1\/data-integrity'/);
  assert.match(accessMiddleware, /Number\(payload\.userId\) !== Number\(userId \|\| 0\)/);
  assert.match(accessMiddleware, /MAX_FAILED_ATTEMPTS = 5/);
  assert.match(accessMiddleware, /LOCKOUT_MS = 15 \* 60 \* 1000/);
  assert.match(accessController, /dataIntegrityPinMatches\(pin\)/);
  assert.match(accessController, /createDataIntegrityAccessToken\(\{ userId: req\.authUser\?\.id \}\)/);
  assert.match(accessController, /Data Integrity unlocked/);

  assert.match(server, /app\.use\('\/api\/v1\/data-integrity', dataIntegrityRouter\)/);
  assert.match(app, /const DataIntegrityAccess = lazy/);
  assert.equal((app.match(/path="\/portal\/data-integrity"/g) || []).length, 1);
  assert.doesNotMatch(app, /path="data-integrity"/);
  assert.match(accessPage, /Open Data Integrity/);
  assert.match(accessPage, /hasPermission\(user, PERMISSIONS\.SYSTEM_DATA_INTEGRITY_VIEW\)/);
  assert.doesNotMatch(accessPage, /isFullAccessAdministrator/);
  assert.match(accessPage, /Data Integrity PIN/);
  assert.match(accessPage, /\/data-integrity\/unlock/);
  assert.match(accessPage, /useAvailablePoll\(systemAvailability, 30_000\)/);
  assert.doesNotMatch(layout, /label: "Data Integrity"|pathname: "data-integrity"/);
  assert.doesNotMatch(dashboard, /data-integrity\/summary|View Integrity Report|>Data Integrity</);
  assert.doesNotMatch(listingProfile, /data-integrity\/summary|View Breakdown|>Account Integrity</);
});

test('Data Integrity controller stays read-only and reuses canonical SOA helpers', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');

  assert.match(controller, /getComputedSoaTerms/);
  assert.match(controller, /getLatestActiveScheduleGenerationPredicate/);
  assert.match(controller, /getListingSoaRows/);
  assert.match(controller, /readOnly:\s*true/);
  assert.doesNotMatch(controller, /connection\.query\(\s*`\s*(?:UPDATE|INSERT|DELETE|ALTER|TRUNCATE)\b/i);
  assert.doesNotMatch(controller, /connection\.execute\(\s*`\s*(?:UPDATE|INSERT|DELETE|ALTER|TRUNCATE)\b/i);
});

test('financial integrity checks are discount-aware and do not double-count reservation credit', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');
  const page = read('CLIENT/SYSTEM/src/pages/System/DataIntegrity.jsx');
  const modal = read('CLIENT/SYSTEM/src/components/System/dataIntegrityComponents/DataIntegrityDetailsModal.jsx');

  assert.match(controller, /soa_sale_discount_percentage/);
  assert.match(controller, /soa_sale_discount_amount/);
  const progress = read('SERVER/SYSTEM/utils/commissionProgress.js');
  assert.match(controller, /getAccountPaymentProgress/);
  assert.match(progress, /approvedDpDiscount/);
  assert.match(progress, /earnedDpDiscount/);
  assert.match(progress, /principalPaid \+ earnedDpDiscount \+ waivedLmf/);
  assert.doesNotMatch(progress, /principalPaid \+[^\n]*reservation/i);
  assert.match(controller, /reservationFeeDownpaymentCredit/);
  assert.match(controller, /soa_lmf_waived_amount/);
  assert.match(controller, /penaltyWaivedAmount/);
  assert.match(page, /Sale discounts, DP discounts, LMF waivers, and penalty reliefs/);
  assert.match(page, /Discounts & Waivers/);
  assert.match(modal, /Reservation credit changes the cash still required for DP; it is not counted twice/);
  assert.match(modal, /Sale Discount/);
  assert.match(modal, /Approved DP Discount/);
  assert.match(modal, /DP Discount Earned to Date/);
  assert.match(modal, /LMF Waiver/);
  assert.match(modal, /Penalty Waived/);
});

test('payment and SOA integrity checks compare verified allocations without treating balloon payments as unallocated errors', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');

  assert.match(controller, /Verified payment allocation does not balance/);
  assert.match(controller, /type !== 'balloon'/);
  assert.match(controller, /SOA paid amount does not match payment allocations/);
  assert.match(controller, /verified_allocation_total/);
  assert.match(controller, /clean\(row\.lot_project_payment_type\)\.toLowerCase\(\) === 'balloon'/);
});

test('commission integrity checks releases, deductions, dates, and historical payment support', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');

  assert.match(controller, /Commission released total does not match released milestones/);
  assert.match(controller, /Commission remaining amount does not reconcile/);
  assert.match(controller, /reconcileCommission\(\{/);
  assert.match(controller, /const allDeductions = reconciliation\.deductions/);
  assert.match(controller, /Stored commission remaining does not match the canonical release-stage reconciliation/);
  assert.match(controller, /Historical release is not supported by encoded payment history/);
  assert.match(controller, /getAccountPaymentProgress\([^\n]*actualDate\)/);
  assert.match(controller, /release_trigger_percent/);
  assert.match(controller, /Commission release predates the buyer account/);
  assert.match(controller, /release_recorded_at/);
});

test('Proof of Income integrity validates included release amounts and chronology', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');

  assert.match(controller, /Proof of Income total does not match included releases/);
  assert.match(controller, /Proof of Income contains a non-released commission stage/);
  assert.match(controller, /Receipt item amount differs from the commission release/);
  assert.match(controller, /Proof of Income date predates an included commission release/);
  assert.match(controller, /Proof of Income date is in the future/);
});

test('protected file integrity checks metadata without triggering remote malware scans', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');
  const modal = read('CLIENT/SYSTEM/src/components/System/dataIntegrityComponents/DataIntegrityDetailsModal.jsx');

  assert.match(controller, /VALID_SCAN_STATUSES/);
  assert.match(controller, /missing protected storage metadata/);
  assert.match(controller, /unknown malware scan status/);
  assert.doesNotMatch(controller, /cloudinary\.api|moderation|perception_point/i);
  assert.match(modal, /does not consume Cloudinary or Perception Point quota by re-scanning files/);
});

test('project and listing workspaces do not advertise or fetch Data Integrity', () => {
  const dashboard = read('CLIENT/SYSTEM/src/pages/Lot_Projects/Dashboard.jsx');
  const listingProfile = read('CLIENT/SYSTEM/src/pages/Lot_Projects/ListingProfile.jsx');

  assert.doesNotMatch(dashboard, /data-integrity/);
  assert.doesNotMatch(dashboard, /integrityQuery|canViewDataIntegrity|View Integrity Report/);
  const reports = read('CLIENT/SYSTEM/src/pages/Lot_Projects/Reports.jsx');
  assert.doesNotMatch(reports, /data-integrity/);
  assert.doesNotMatch(reports, /integrityQuery|canViewDataIntegrity|View Integrity Report/);
  assert.doesNotMatch(listingProfile, /data-integrity/);
  assert.doesNotMatch(listingProfile, /integritySummaryQuery|canViewDataIntegrity|View Breakdown/);
});

test('PIN-protected Data Integrity page still supports a direct account deep-link when the owner knows the URL', () => {
  const page = read('CLIENT/SYSTEM/src/pages/System/DataIntegrity.jsx');

  assert.match(page, /searchParams\.get\('viewAccountId'\)/);
  assert.match(page, /useState\(viewAccountId \|\| scopedAccountId \|\| null\)/);
  assert.match(page, /if \(viewAccountId\) setSelectedAccountId\(viewAccountId\)/);
  assert.doesNotMatch(page, /params\.set\('viewAccountId'/);
  assert.match(page, /if \(scopedAccountId\) params\.set\('accountId'/);
  assert.match(page, /<option value="all">All records<\/option>/);
});

test('Data Integrity UI is explicitly read-only and links users back to source records instead of repairing them', () => {
  const page = read('CLIENT/SYSTEM/src/pages/System/DataIntegrity.jsx');
  const modal = read('CLIENT/SYSTEM/src/components/System/dataIntegrityComponents/DataIntegrityDetailsModal.jsx');

  assert.match(page, /Read-only by design/);
  assert.match(page, /never automatically edits payments, SOA rows, discounts, commissions, receipts, account status, or protected files/);
  assert.match(modal, /Read-only integrity checker/);
  assert.match(modal, /Open Buyer Account/);
  assert.match(page, /staleTime:\s*0/);
  assert.match(page, /refetchOnMount:\s*'always'/);
});


test('Integrity Records uses server-backed pagination capped at 10 records per page', () => {
  const controller = read('SERVER/SYSTEM/controllers/System/dataIntegrity.controller.js');
  const page = read('CLIENT/SYSTEM/src/pages/System/DataIntegrity.jsx');

  assert.match(controller, /const DATA_INTEGRITY_PAGE_SIZE = 10/);
  assert.match(controller, /paginateIntegrityReports/);
  assert.match(controller, /limit:\s*DATA_INTEGRITY_PAGE_SIZE/);
  assert.match(controller, /reports\.slice\(offset, offset \+ DATA_INTEGRITY_PAGE_SIZE\)/);
  assert.match(controller, /pagination:\s*pageResult\.pagination/);
  assert.match(controller, /req\.query\.page/);
  assert.match(controller, /req\.query\.search/);
  assert.match(controller, /req\.query\.status/);
  assert.match(controller, /req\.query\.recordFilter/);
  assert.match(controller, /req\.query\.category/);

  assert.match(page, /const \[page, setPage\] = useState\(1\)/);
  assert.match(page, /params\.set\('page', String\(page\)\)/);
  assert.match(page, /pagination = query\.data\?\.pagination/);
  assert.match(page, /10 records per page/);
  assert.match(page, /Page \{pagination\.page\} of \{pagination\.totalPages\}/);
  assert.match(page, />Previous<\/button>/);
  assert.match(page, />Next<\/button>/);
});



