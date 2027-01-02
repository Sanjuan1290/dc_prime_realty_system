import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { getListingPricingForMode } from '../controllers/Lot_Projects/_shared/listingPricing.js';
import { getListingPricingForMode as previewPricing } from '../../../CLIENT/SYSTEM/src/utils/listingPricing.js';
import { buildPerformanceRankings } from '../controllers/Lot_Projects/Dashboard/reportPerformance.service.js';

test('combined pricing sums member TCPs and seller reporting counts lots once', () => {
  const listing = { combinationMembers: [
    { area: 100, installmentPricePerSqm: 4000, cashPricePerSqm: 3800, lmfRate: 5 },
    { area: 150, installmentPricePerSqm: 3000, cashPricePerSqm: 2800, lmfRate: 7 },
  ] };
  for (const mode of ['installment', 'cash']) {
    assert.deepEqual(previewPricing(listing, mode, 3), getListingPricingForMode(listing, mode, 3));
  }
  assert.equal(getListingPricingForMode(listing).tcp, 901500);
  const sale = { account_id: 1, seller_id: 10, unit_count: 2, sale_amount: 901500, cash_collected: 50000 };
  const result = buildPerformanceRankings({ sales: [sale, sale] });
  assert.equal(result.sellerPerformance[0].units, 2);
  assert.equal(result.sellerPerformance[0].salesAmount, 901500);
  assert.equal(result.sellerPerformance[0].cashCollected, 50000);
});

const integration = process.env.QA_COMBINED_LISTINGS_MYSQL_PORT === '33428' ? test : test.skip;

integration('isolated MySQL combined listing preview, hold, uncombine and reservation lifecycle', { timeout: 90000 }, async t => {
  const host = '127.0.0.1';
  const port = 33428;
  const database = 'dc_prime_combined_listings_qa';
  const username = 'qa_combined_listings';
  const password = randomBytes(24).toString('hex');
  const admin = await mysql.createConnection({ host, port, user: 'root', multipleStatements: true, dateStrings: true });
  let schemaCreated = false;
  let userCreated = false;
  let pool;
  t.after(async () => {
    await pool?.end();
    if (userCreated) await admin.query("DROP USER 'qa_combined_listings'@'127.0.0.1'");
    if (schemaCreated) await admin.query('DROP DATABASE dc_prime_combined_listings_qa');
    await admin.end();
  });
  const [[instance]] = await admin.query('SELECT @@port AS port, @@datadir AS directory');
  assert.equal(instance.port, port);
  const qaDirectory = new URL('../../../QA_REPORTS/.runtime/combined-listings-mysql/', import.meta.url);
  const { fileURLToPath } = await import('node:url');
  assert.equal(resolve(instance.directory).toLowerCase(), resolve(fileURLToPath(qaDirectory)).toLowerCase());
  const schema = await readFile(new URL('../../../DATABASES/FRESH_START/01_REALTY_SCHEMA_ONLY_105_TABLES.sql', import.meta.url), 'utf8');
  assert.equal((await admin.query('SHOW DATABASES LIKE ?', [database]))[0].length, 0);
  await admin.query(`CREATE DATABASE ${database}`);
  schemaCreated = true;
  await admin.query(schema.replace(/^CREATE DATABASE.*;\r?\n/m, '').replace(/dc_prime_realty_system_db/g, database));
  await admin.query('SET NAMES utf8mb4');
  const migration = await readFile(new URL('../migrations/20261212_combined_listings.sql', import.meta.url), 'utf8');
  await admin.query(await readFile(new URL('../migrations/20261130_lot_listing_classification.sql', import.meta.url), 'utf8'));
  await admin.query(await readFile(new URL('../migrations/20261122_review_center_batches.sql', import.meta.url), 'utf8'));
  await admin.query(await readFile(new URL('../migrations/20261209_review_center_priorities.sql', import.meta.url), 'utf8'));
  await admin.query(migration);
  await admin.query(migration);
  const buyerHistoryMigration = await readFile(new URL('../migrations/20261221_buyer_account_history_reporting.sql', import.meta.url), 'utf8');
  await admin.query(buyerHistoryMigration);
  await admin.query(buyerHistoryMigration);
  const demographicMigration = await readFile(new URL('../migrations/20261213_buyer_demographics.sql', import.meta.url), 'utf8');
  await admin.query(demographicMigration);
  await admin.query(demographicMigration);
  const attributionMigration = await readFile(new URL('../migrations/20261213_sales_report_attribution.sql', import.meta.url), 'utf8');
  await admin.query(attributionMigration);
  await admin.query(attributionMigration);
  const unitProfitMigration = await readFile(new URL('../migrations/20261214_unit_company_profit_adjustments.sql', import.meta.url), 'utf8');
  await admin.query(unitProfitMigration);
  await admin.query(unitProfitMigration);
  const preRefundMigration = await readFile(new URL('../migrations/20261223_pre_refund_commission_progress.sql', import.meta.url), 'utf8');
  await admin.query(preRefundMigration);
  await admin.query(preRefundMigration);
  await admin.query(await readFile(new URL('../migrations/20261118_full_payment_settlements.sql', import.meta.url), 'utf8'));
  const extraPrincipalMigration = await readFile(new URL('../migrations/20261227_extra_principal_payments.sql', import.meta.url), 'utf8');
  await admin.query(extraPrincipalMigration);
  await admin.query(extraPrincipalMigration);
  await admin.query("CREATE USER 'qa_combined_listings'@'127.0.0.1' IDENTIFIED BY ?", [password]);
  userCreated = true;
  await admin.query("GRANT ALL ON dc_prime_combined_listings_qa.* TO 'qa_combined_listings'@'127.0.0.1'");
  const jwtSecret = randomBytes(32).toString('hex');
  Object.assign(process.env, { TIDB_HOST: host, TIDB_PORT: String(port), TIDB_USERNAME: username, TIDB_PASSWORD: password, TIDB_DATABASE: database, TIDB_SSL: 'false', JWT_SECRET: jwtSecret });
  pool = (await import('../db/connect.js')).db;
  await t.test('combined listing labels show sorted Unit IDs with a shared project prefix', async () => {
    const { formatCombinationUnitLabel } = await import('../controllers/Lot_Projects/_shared/listingCombinations.js');
    const format = (...unitIds) => formatCombinationUnitLabel({
      reference: 'COMB-000001', members: unitIds.map(unitId => ({ unitId })),
    }, 'LA');
    assert.equal(format('LA-1806', 'LA-1804', 'LA-1805'), 'LA-1804/1805/1806');
    assert.equal(format('LA-100', 'LA-010'), 'LA-010/100');
    assert.equal(format('LA-1804', 'PE-1805'), 'LA-1804/PE-1805');
    assert.equal(format(), 'COMB-000001');
  });

  const [project] = await admin.query("INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Combined','qa-combined','Test','QA')");
  const [actorRow] = await admin.query("INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Administrator','combined-admin@qa.invalid','synthetic','super_admin')");
  const [auditorUser] = await admin.query("INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Auditor','combination-auditor@qa.invalid','synthetic','auditor')");
  const token = jwt.sign({ id: actorRow.insertId, authVersion: 0 }, jwtSecret);
  const [sellerUser] = await admin.query("INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Seller','combined-seller@qa.invalid','synthetic','external_group')");
  const [group] = await admin.query("INSERT INTO seller_groups(seller_group_name,seller_group_type,seller_group_external_account_user_id) VALUES ('QA Network','external',?)", [sellerUser.insertId]);
  const [seller] = await admin.query('INSERT INTO accredited_sellers(user_id,seller_group_id) VALUES (?,?)', [sellerUser.insertId, group.insertId]);
  await admin.query("INSERT INTO seller_group_lot_project_rates(seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate) VALUES (?,?,'external',8)", [group.insertId, project.insertId]);
  const ids = [];
  for (const [index, area, price, lotType] of [[1, 100, 4000, 'Inner'], [2, 150, 3000, 'Corner'], [3, 250, 2000, 'End']]) {
    const [unit] = await admin.query(
      `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
          lot_project_listing_area_sqm,lot_project_listing_price_per_sqm,lot_project_listing_installment_price_per_sqm,
          lot_project_listing_cash_price_per_sqm,lot_project_listing_reservation_fee,lot_project_listing_classification)
       VALUES (?,?,?,?,?,?,?,50000,'Residential')`, [project.insertId, `QA-${index}`, lotType, area, price, price, price - 100]);
    ids.push(unit.insertId);
  }
  const [identity] = await admin.query("INSERT INTO documents(document_name) VALUES ('QA Shared ID')");
  const [lotDocument] = await admin.query("INSERT INTO documents(document_name) VALUES ('QA Lot Plan')");
  for (const [unitId, documentId] of [[ids[0], identity.insertId], [ids[1], identity.insertId], [ids[2], lotDocument.insertId]]) {
    await admin.query('INSERT INTO lot_project_listing_documents(lot_project_id,lot_project_listing_id,document_id) VALUES (?,?,?)', [project.insertId, unitId, documentId]);
  }
  const listingHandlers = await import('../controllers/Lot_Projects/Listings/ListingCombinations.controller.js');
  const profileHandlers = await import('../controllers/Lot_Projects/ListingProfile/ListingProfile.controller.js');
  const { reserveLotProjectListing } = await import('../controllers/Lot_Projects/ListingProfile/ReserveListing.controller.js');
  const { getLotProjectListings, requestLotProjectCancellationActionCode, updateLotProjectListing } =
    await import('../controllers/Lot_Projects/Listings/Listings.controller.js');
  const { validateBulkListingEdit, applyBulkListingEdit } = await import('../controllers/Lot_Projects/Listings/ListingBulk.controller.js');
  const { normalizedListing } = await import('../controllers/Lot_Projects/Listings/listingBulkFields.js');
  const { getLotProjectListingAccountHistory } = await import('../controllers/Lot_Projects/Accounts/Accounts.controller.js');
  const { createLotProjectListingPayment, getLotProjectListingPaymentPreflight, previewLotProjectListingPayment } = await import('../controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');
  const { getLotProjectCommissions } = await import('../controllers/Lot_Projects/Commissions/Commissions.controller.js');
  const { getLotProjectPaymentLogs } = await import('../controllers/Lot_Projects/PaymentLogs/PaymentLogs.controller.js');
  const { loadSalesAnalytics } = await import('../controllers/Lot_Projects/Dashboard/salesAnalytics.service.js');
  const { updateLotProjectClientProfile } = await import('../controllers/Lot_Projects/ListingProfile/ClientProfile.controller.js');
  const { getNextCashReference, mapListingRow, refreshStaleDailyPenaltyCaches, todayDateOnly } =
    await import('../controllers/Lot_Projects/_shared/lotProject.shared.js');
  const call = async (handler, { body = {}, params = {}, query = {}, role = 'super_admin', actor } = {}) => {
    let status = 200;
    let result;
    const authToken = actor ? jwt.sign({ id: actor.id, authVersion: 0 }, jwtSecret) : token;
    await handler({ params: { projectSlug: 'qa-combined', ...params }, body, query, headers: { authorization: `Bearer ${authToken}` },
      authUser: actor || { id: actorRow.insertId, role, first_name: 'QA', last_name: 'Administrator' } },
      { status(code) { status = code; return this; }, json(value) { result = value; return this; } });
    return { status, ...result };
  };
  const ok = (result, code = 200) => { assert.equal(result.status, code, result.message); return result.data; };
  await t.test('project creation appears in the Auditor queue and rolls back with its audit log', async () => {
    const { createLotProject } = await import('../controllers/System/projects.controller.js');
    const { getOperationalReview, listOperationalReviews } = await import('../controllers/System/workflow.controller.js');
    const { getReviewRecordLink } = await import('../../../CLIENT/SYSTEM/src/utils/reviewRecordLinks.js');
    const result = await call(createLotProject, { body: {
      name: 'QA Review Project', location: 'Test', locationCode: 'QAR', cadastralLots: ['101'],
      defaultDocuments: [{ document_id: identity.insertId, is_required: true }],
    } });
    ok(result, 201);
    const auditor = { id: auditorUser.insertId, role: 'auditor' };
    const queue = ok(await call(listOperationalReviews, { actor: auditor, query: { actionKey: 'project.create', context: 'review_queue' } }));
    assert.equal(queue.length, 1);
    const [review] = queue;
    assert.equal(review.lot_project_id, result.lot_project_id);
    assert.equal(review.status, 'pending_auditor_review');
    assert.equal(review.needs_my_action, true);
    const details = ok(await call(getOperationalReview, { actor: auditor, params: { id: review.operational_review_id } }));
    assert.equal(details.action_label, 'Project creation');
    assert.equal(details.events[0].event_type, 'created');
    assert.equal(getReviewRecordLink({ review: details, reviewId: review.operational_review_id }), '/portal/lot-projects/qa-review-project');
    const [[log]] = await admin.query("SELECT metadata_json FROM audit_logs WHERE title='Created lot project' AND entity_id=?", [String(result.lot_project_id)]);
    assert.equal(log.metadata_json.reviewId, review.operational_review_id);

    await admin.query(`CREATE TRIGGER qa_fail_project_audit BEFORE INSERT ON audit_logs FOR EACH ROW
      BEGIN IF NEW.entity_label = 'QA Project Rollback' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'QA audit failure'; END IF; END`);
    try {
      const rejected = await call(createLotProject, { body: { name: 'QA Project Rollback', location: 'Test', locationCode: 'QAB' } });
      assert.equal(rejected.status, 500);
      assert.equal((await admin.query("SELECT 1 FROM lot_projects WHERE lot_project_location_code='QAB'"))[0].length, 0);
      assert.equal((await admin.query("SELECT 1 FROM operational_reviews WHERE entity_label='QA Project Rollback'"))[0].length, 0);
    } finally {
      await admin.query('DROP TRIGGER qa_fail_project_audit');
    }
  });

  await t.test('project creation repair previews safely and concurrent runs use the original audit evidence once', async () => {
    const [oldProject] = await admin.query(`INSERT INTO lot_projects
      (lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code)
      VALUES ('QA Historical Project','qa-historical-project','Test','QAH')`);
    const [batch] = await admin.query(`INSERT INTO audit_log_archive_batches
      (retention_days, cutoff_at, record_count, export_filename, export_sha256, export_csv)
      VALUES (365, NOW(), 1, 'qa-project.csv', REPEAT('0', 64), '')`);
    await admin.query(`INSERT INTO audit_logs_archive
      (audit_log_archive_batch_id,original_audit_log_id,actor_user_id,actor_role,action,module,entity_type,entity_id,entity_label,title,metadata_json,audit_log_created_at)
      VALUES (?,810001,?,'super_admin','create','Projects','lot_project',?,'Original Project Name','Created lot project',?, '2025-01-01 00:00:00')`,
    [batch.insertId, actorRow.insertId, String(oldProject.insertId), JSON.stringify({ status: 'inactive' })]);
    const run = async (...args) => {
      const { stdout } = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL('../scripts/backfill-project-creation-review.mjs', import.meta.url)), '--slug=qa-historical-project', ...args,
      ], { env: { ...process.env, DOTENV_CONFIG_QUIET: 'true' } });
      return JSON.parse(stdout);
    };
    const reviews = async () => (await admin.query("SELECT * FROM operational_reviews WHERE action_key='project.create' AND entity_id=?", [String(oldProject.insertId)]))[0];
    assert.equal((await run()).result, 'missing_review');
    assert.equal((await reviews()).length, 0);
    const outcomes = await Promise.all([run('--apply'), run('--apply')]);
    assert.deepEqual(outcomes.map(({ result }) => result).sort(), ['already_queued', 'queued']);
    const rows = await reviews();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'pending_auditor_review');
    assert.equal(rows[0].initiated_by_user_id, actorRow.insertId);
    assert.equal(rows[0].entity_label, 'Original Project Name');
    assert.equal(rows[0].after_snapshot_json.originalAuditLogId, '810001');
    assert.equal(rows[0].after_snapshot_json.status, 'inactive');
  });

  await t.test('Realty access settings hide moved modules and preserve legacy grants when saving', async () => {
    const { getRoleAccessDefaults, getUserAccessControl, updateRoleAccessDefaults, updateUserAccessControl, applyRoleDefaultsToUser } =
      await import('../controllers/System/accessControl.controller.js');
    const [staff] = await admin.query("INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Access','access@qa.invalid','synthetic','operations_staff')");
    const params = { id: staff.insertId, role: 'operations_staff' };
    await admin.query("INSERT INTO user_permissions(user_id,permission_key,allowed) VALUES (?,'attendance.view',1)", [staff.insertId]);
    await admin.query("INSERT INTO role_permission_defaults(role,permission_key,allowed) VALUES ('operations_staff','employee_salary.view',1) ON DUPLICATE KEY UPDATE allowed=1");
    const catalogResponse = await call(getRoleAccessDefaults);
    ok(catalogResponse);
    assert.ok(catalogResponse.catalog.some(({ group }) => group === 'Projects'));
    assert.ok(!catalogResponse.catalog.some(({ group }) => ['Attendance', 'Employees', 'Employee Salary'].includes(group)));
    assert.ok(!catalogResponse.defaults.operations_staff.includes('employee_salary.view'));
    assert.ok(!catalogResponse.policies.operations_staff.ceiling.includes('attendance.view'));
    const defaultsChange = await call(updateRoleAccessDefaults, { params, body: { permissions: ['system.projects.view', 'attendance.manage'] } });
    ok(defaultsChange);
    assert.deepEqual(defaultsChange.permissions, ['system.projects.view']);
    ok(await call(updateUserAccessControl, { params, body: { permissions: ['system.projects.view', 'attendance.manage'], project_ids: [project.insertId] } }));
    ok(await call(applyRoleDefaultsToUser, { params }));
    const access = await call(getUserAccessControl, { params });
    ok(access);
    assert.deepEqual(access.user.permissions, ['system.projects.view']);
    const [userGrants] = await admin.query('SELECT permission_key FROM user_permissions WHERE user_id=? ORDER BY permission_key', [staff.insertId]);
    assert.deepEqual(userGrants.map(({ permission_key }) => permission_key), ['attendance.view', 'system.projects.view']);
    const [[legacyDefault]] = await admin.query("SELECT allowed FROM role_permission_defaults WHERE role='operations_staff' AND permission_key='employee_salary.view'");
    assert.equal(Number(legacyDefault.allowed), 1);
  });

  await t.test('Audit Logs cards count all matching recent and archived records across pages', async () => {
    const { getAuditLogs } = await import('../controllers/System/auditLogs.controller.js');
    const module = 'QA Audit Filter';
    const today = todayDateOnly();
    const olderDate = '2020-01-04';
    const row = (action, title, date = today, area = module) => [action, area, title, `${date} 12:00:00`];
    await admin.query('INSERT INTO audit_logs (action, module, title, audit_log_created_at) VALUES ?', [[
      ...Array.from({ length: 6 }, () => row('create', 'QA match')),
      row('update', 'QA match'), row('delete', 'Outside search'),
      row('delete', 'QA match', olderDate), row('update', 'QA match', today, 'QA Other Module'),
      row('update', 'QA match', olderDate, 'QA Other Module'),
    ]]);
    const [batch] = await admin.query(`INSERT INTO audit_log_archive_batches
      (retention_days, cutoff_at, record_count, export_filename, export_sha256, export_csv)
      VALUES (365, NOW(), 3, 'qa.csv', REPEAT('0', 64), '')`);
    await admin.query(`INSERT INTO audit_logs_archive
      (audit_log_archive_batch_id, original_audit_log_id, action, module, title, audit_log_created_at) VALUES ?`, [[
      [batch.insertId, 800001, ...row('delete', 'QA match', olderDate)],
      [batch.insertId, 800002, ...row('update', 'Outside search', olderDate)],
      [batch.insertId, 800003, ...row('delete', 'QA match', '2020-01-05')],
    ]]);
    const filters = { module, search: 'QA match', limit: '5' };
    const fetchLogs = async (query, actor) => {
      const result = await call(getAuditLogs, { query: { ...filters, ...query }, actor });
      ok(result);
      return result;
    };
    const filtered = await fetchLogs({ from: today, to: today, page: '2' });
    assert.equal(filtered.data.length, 2);
    assert.equal(filtered.pagination.total, 7);
    assert.deepEqual(filtered.summary, { total: 7, created: 6, updated: 1, deleted: 0, archiveEligible: 0, archived: 0 });

    const pastQuery = { from: olderDate, to: olderDate, action: 'delete' };
    const older = await fetchLogs(pastQuery);
    assert.deepEqual(older.summary, { total: 1, created: 0, updated: 0, deleted: 1, archiveEligible: 1, archived: 1 });
    assert.deepEqual((await fetchLogs({ ...pastQuery, search: 'no matching records' })).summary,
      { total: 0, created: 0, updated: 0, deleted: 0, archiveEligible: 0, archived: 0 });
    await admin.query("INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (?, 'audit.logs.view', 1)",
      [auditorUser.insertId]);
    const auditor = await fetchLogs(pastQuery, { id: auditorUser.insertId, role: 'auditor' });
    assert.equal(auditor.summary.total, 1);
    assert.equal(auditor.summary.archived, null);
    assert.equal(older.archivePolicy.eligibleTotal, 2);
  });
  const previewSelection = () => call(listingHandlers.previewListingCombination, { body: { listingIds: ids } });
  const createSelection = previewVersion => call(listingHandlers.createListingCombination, { body: { listingIds: ids, previewVersion } });
  const setClassification = classification => admin.query('UPDATE lot_project_listings SET lot_project_listing_classification = ? WHERE lot_project_listing_id = ?', [classification, ids[1]]);
  const makeBulkRows = async (listingIds, values) => {
    const [listings] = await admin.query(
      `SELECT l.*, (
         SELECT GROUP_CONCAT(c.lot_project_cadastral_lot_number)
           FROM lot_project_listing_cadastral_lots links
           JOIN lot_project_cadastral_lot_numbers c USING (lot_project_cadastral_lot_number_id)
          WHERE links.lot_project_listing_id = l.lot_project_listing_id
       ) AS cadastral_lots
       FROM lot_project_listings l WHERE l.lot_project_listing_id IN (?) ORDER BY l.lot_project_listing_id`,
      [listingIds]
    );
    return listings.map((listing, index) => {
      const original = normalizedListing(listing);
      return { listingId: listing.lot_project_listing_id, excelRowNumber: index + 2,
        expectedStatus: mapListingRow(listing).status, original, values: { ...original, ...values } };
    });
  };
  const validateBulk = rows => call(validateBulkListingEdit, { body: { rows } });
  const saveBulk = rows => call(applyBulkListingEdit, { body: { rows, reason: 'Synthetic bulk classification' } });

  const firstPreview = ok(await previewSelection());
  assert.deepEqual(firstPreview.members.map(member => member.lotType), ['Inner', 'Corner', 'End']);
  await setClassification('Commercial');
  assert.match((await previewSelection()).message, /same classification/);
  assert.equal((await createSelection(firstPreview.previewVersion)).status, 409);
  await setClassification(null);
  const unclassified = await previewSelection();
  assert.equal(unclassified.status, 409);
  assert.match(unclassified.message, /Set a classification for QA-2/);
  await setClassification(' residential ');
  const [[packageCount]] = await admin.query('SELECT COUNT(*) AS count FROM lot_project_listing_combinations');
  assert.equal(packageCount.count, 0);

  const combine = async (expectedFee = 50000) => {
    const preview = ok(await previewSelection());
    assert.equal(preview.area, 500);
    assert.equal(preview.installmentTcp, 1350000);
    assert.equal(preview.reservationFee, expectedFee);
    assert.ok(preview.members.every(member => member.classification === 'Residential'));
    return ok(await createSelection(preview.previewVersion), 201);
  };
  let combination = await combine();
  await admin.query("UPDATE lot_project_listing_combinations SET members = JSON_REMOVE(members, '$[1].lotType', '$[1].classification') WHERE id = ?", [combination.id]);
  const view = await call(getLotProjectListings, { query: { saleablePackages: '1', search: 'QA-3' } });
  assert.equal(ok(view).length, 1);
  assert.equal(view.data[0].lotType, 'Combined');
  assert.equal(view.data[0].unitLabel, 'QA-1/2/3');
  assert.equal(view.data[0].unitCode, combination.reference);
  for (const search of [view.data[0].unitLabel, combination.reference]) {
    const matches = ok(await call(getLotProjectListings, { query: { saleablePackages: '1', search } }));
    assert.deepEqual(matches.map(listing => listing.id), [ids[0]]);
  }
  assert.deepEqual(view.data[0].combination.members.map(member => member.lotType), ['Inner', 'Corner', 'End']);
  assert.equal(view.overview.available, 1);
  const unreserved = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
  assert.equal(unreserved.account, null);
  assert.equal(unreserved.combination.canEditMembers, true);
  assert.equal(unreserved.combination.unitLabel, view.data[0].unitLabel);
  assert.equal(unreserved.combination.reference, combination.reference);
  assert.equal(unreserved.listing.balance, '—');
  assert.equal(unreserved.listing.balanceAmount, null);
  assert.deepEqual(unreserved.combination.members.map(member => member.lotType), ['Inner', 'Corner', 'End']);
  const [[original]] = await admin.query("SELECT JSON_CONTAINS_PATH(members, 'one', '$[1].lotType') AS hasLotType FROM lot_project_listing_combinations WHERE id = ?", [combination.id]);
  assert.equal(original.hasLotType, 0);
  await t.test('bulk classification checks the whole package and saves its members together', async () => {
    const partial = await makeBulkRows([ids[1]], { classification: 'Agricultural' });
    const preview = await validateBulk(partial);
    assert.equal(preview.valid, false, preview.message);
    assert.equal(preview.errors[0].unitCode, 'QA-2');
    assert.match(preview.errors[0].errors[0], new RegExp(`${combination.reference} would have different classifications`));
    const rejected = await saveBulk(partial);
    assert.equal(rejected.status, 409);
    assert.deepEqual(rejected.errors, preview.errors);

    const mixedFields = await validateBulk(await makeBulkRows(ids, { classification: 'Agricultural', lotAreaSqm: 999 }));
    assert.equal(mixedFields.valid, false);
    assert.match(mixedFields.errors[0].errors[0], /only Classification/);
    const clearing = await validateBulk(await makeBulkRows(ids, { classification: '' }));
    assert.equal(clearing.valid, false);
    assert.match(clearing.errors[0].errors[0], /Enter a classification/);

    const rows = await makeBulkRows(ids, { classification: 'Agricultural' });
    const full = await validateBulk(rows);
    assert.equal(full.valid, true, JSON.stringify(full.errors));
    assert.equal(full.changedCount, 3);
    const attempts = await Promise.all([saveBulk(rows), saveBulk(rows)]);
    assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [200, 409], JSON.stringify(attempts));
    const saved = attempts.find(attempt => attempt.status === 200);
    assert.equal(saved.changedCount, 3);
    assert.ok(saved.reviewId);
    const [history] = await admin.query(
      `SELECT after_snapshot_json->>'$.classification' AS classification, changed_fields_json AS changes
         FROM lot_project_listing_bulk_rows WHERE batch_id = ? ORDER BY lot_project_listing_id`, [saved.batchId]
    );
    assert.deepEqual(history.map(row => row.classification), ['Agricultural', 'Agricultural', 'Agricultural']);
    assert.ok(history.every(row => Object.keys(row.changes).join() === 'classification'));
    assert.ok((await makeBulkRows(ids, {})).every(row => row.original.classification === 'Agricultural'));
    const profile = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
    assert.notEqual(profile.combination.memberVersion, unreserved.combination.memberVersion);
    assert.equal(profile.combination.installmentTcp, unreserved.combination.installmentTcp);
    assert.deepEqual(profile.combination.members.map(member => member.classification), ['Agricultural', 'Agricultural', 'Agricultural']);

    await setClassification(null);
    const fillMissing = await makeBulkRows([ids[1]], { classification: 'Agricultural' });
    assert.equal((await validateBulk(fillMissing)).valid, true);
    ok(await saveBulk(fillMissing));
    ok(await saveBulk(await makeBulkRows(ids, { classification: 'Residential' })));
  });
  assert.equal((await call(profileHandlers.holdLotProjectListing, { body: { clientName: 'QA Buyer' }, params: { listingId: ids[1] } })).status, 409);
  ok(await call(profileHandlers.holdLotProjectListing, { body: { clientName: 'QA Buyer', combinationId: combination.id }, params: { listingId: ids[0] } }));
  const getStatuses = async () => (await admin.query(
    'SELECT lot_project_listing_status AS status FROM lot_project_listings WHERE lot_project_id = ? ORDER BY lot_project_listing_id', [project.insertId]
  ))[0].map(row => row.status);
  assert.deepEqual(await getStatuses(), ['hold', 'hold', 'hold']);
  const held = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
  assert.equal(held.combination.canEditMembers, true);
  const heldEdit = { unitCode: 'QA-2', status: 'hold', lotType: 'Corner', oldUnitIds: 'QA-OLD-2',
    combinationMemberEdit: { id: combination.id, version: held.combination.memberVersion } };
  const heldPriceEdit = await call(updateLotProjectListing, { body: { ...heldEdit, cashPricePerSqm: 1 }, params: { listingId: ids[1] } });
  assert.equal(heldPriceEdit.code, 'PROTECTED_LISTING_CONTRACT_FIELDS_LOCKED');
  ok(await call(updateLotProjectListing, { body: heldEdit, params: { listingId: ids[1] } }));
  assert.deepEqual(await getStatuses(), ['hold', 'hold', 'hold']);
  const [operationsStaff] = await admin.query(
    "INSERT INTO users(first_name,last_name,email,password_hash,role,all_projects_access) VALUES ('QA','Operations','combination-operations@qa.invalid','synthetic','operations_staff',1)"
  );
  ok(await call(listingHandlers.uncombineListings, {
    actor: { id: operationsStaff.insertId, role: 'operations_staff', all_projects_access: 1 },
    params: { combinationId: combination.id },
  }));
  assert.deepEqual(await getStatuses(), ['available', 'available', 'available']);
  await admin.query('UPDATE lot_project_listings SET lot_project_listing_reservation_fee = 45000 WHERE lot_project_listing_id = ?', [ids[2]]);
  combination = await combine(null);
  const preEdit = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[0] } }));
  const editMember = (body, role) => call(updateLotProjectListing, { body, role, params: { listingId: ids[1] } });
  const editBody = {
    unitCode: 'QA-2', status: 'available', lotType: 'End', lotAreaSqm: 150,
    installmentPricePerSqm: 3100, cashPricePerSqm: 2900, legalMiscRate: 0, reservationFee: 50000,
  };
  const packageEdit = { ...editBody, combinationMemberEdit: { id: combination.id, version: preEdit.combination.memberVersion } };
  assert.equal((await editMember(editBody)).status, 409);
  assert.equal((await editMember(packageEdit, 'auditor')).status, 403);
  assert.equal((await editMember({ ...packageEdit, classification: 'Commercial' })).status, 409);
  assert.equal((await editMember({ ...packageEdit, status: 'hold' })).status, 409);
  ok(await editMember(packageEdit));
  assert.equal((await editMember(packageEdit)).status, 409);
  const edited = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[0] } }));
  assert.equal(edited.combination.installmentTcp, 1365000);
  assert.deepEqual(edited.combination.members.map(member => member.lotType), ['Inner', 'End', 'End']);
  const { getReservationCommissionPreviewController } = await import('../controllers/Lot_Projects/Commissions/CommissionConfiguration.controller.js');
  const commissionPreview = (query = {}) => call(getReservationCommissionPreviewController, {
    query: { listingId: ids[0], sellerId: seller.insertId, ...query },
  });
  const packageCommission = ok(await commissionPreview({ combinationMemberVersion: edited.combination.memberVersion }));
  assert.equal(packageCommission.listing.unitCount, 3);
  assert.equal(packageCommission.commissionBase, 1365000);
  assert.equal(packageCommission.pricing.pricePerSqm, 2730);
  assert.equal(packageCommission.hierarchy[0].estimatedAmount, 109200);
  assert.equal((await commissionPreview({ combinationMemberVersion: preEdit.combination.memberVersion })).status, 409);
  const discountedCashCommission = ok(await commissionPreview({ modeOfPayment: 'cash', saleDiscountPercentage: 10 }));
  assert.equal(discountedCashCommission.commissionBase, 1300000);
  assert.equal(discountedCashCommission.pricing.netSellingPrice, 1170000);
  assert.equal(discountedCashCommission.hierarchy[0].estimatedAmount, 104000);
  const body = {
    combinationId: combination.id,
    combinationMemberVersion: edited.combination.memberVersion,
    clientProfile: { buyerFirstName: 'Fixture', buyerLastName: 'Buyer', birthDate: '1985-01-02', placeOfBirth: 'Test', citizenship: 'Filipino',
      gender: 'Male', civilStatus: 'Single', contactNo: '09000000000', employmentStatus: 'Employed', monthlyIncome: '50000',
      structuredAddresses: {
        present: { countryCode: 'PH', regionCode: '0400000000', provinceCode: '0402100000', cityCode: '0402103000', street: 'Original Street', postalCode: '4102' },
        permanentSameAsPresent: true,
      } },
    reservation: { paymentTerms: { sellerId: seller.insertId, reservationFee: 50000, downpaymentPercentage: 20,
      reservationFeeTreatment: 'apply_to_downpayment', monthlyTerms: 12, downpaymentTerms: 1, interestRate: 0 } },
  };
  const staleReservation = await call(reserveLotProjectListing, {
    body: { ...body, combinationMemberVersion: preEdit.combination.memberVersion }, params: { listingId: ids[0] },
  });
  assert.equal(staleReservation.status, 409);
  assert.match(staleReservation.message, /Refresh the package/);
  const attempts = await Promise.all([1, 2].map(() => call(reserveLotProjectListing, { body, params: { listingId: ids[0] } })));
  assert.deepEqual(attempts.map(attempt => attempt.status).sort(), [201, 409], JSON.stringify(attempts));
  const reserve = attempts.find(attempt => attempt.status === 201);
  ok(reserve, 201);
  await admin.query("UPDATE lot_project_combination_accounts SET reservation_snapshot = JSON_OBJECT() WHERE account_id = ?", [reserve.account_id]);
  await admin.query(buyerHistoryMigration);
  await admin.query(buyerHistoryMigration);
  const [[backfilledPackage]] = await admin.query('SELECT reservation_snapshot FROM lot_project_combination_accounts WHERE account_id = ?', [reserve.account_id]);
  const packageSnapshot = typeof backfilledPackage.reservation_snapshot === 'string'
    ? JSON.parse(backfilledPackage.reservation_snapshot) : backfilledPackage.reservation_snapshot;
  assert.equal(packageSnapshot.combinationReference, combination.reference);
  assert.deepEqual(packageSnapshot.members.map(member => member.unitId), ['QA-1', 'QA-2', 'QA-3']);
  const [[savedPackageCommission]] = await admin.query(`SELECT commission_base_amount, gross_commission_amount
    FROM lot_project_commissions WHERE lot_project_account_id = ?`, [reserve.account_id]);
  assert.equal(Number(savedPackageCommission.commission_base_amount), packageCommission.commissionBase);
  assert.equal(Number(savedPackageCommission.gross_commission_amount), packageCommission.estimatedTotal);
  assert.deepEqual(await getStatuses(), ['sold', 'sold', 'sold']);
  assert.notEqual((await call(reserveLotProjectListing, { body, params: { listingId: ids[0] } })).status, 201);
  assert.equal((await call(listingHandlers.uncombineListings, { params: { combinationId: combination.id } })).status, 409);
  const [[accountCount]] = await admin.query('SELECT COUNT(*) AS count FROM lot_project_accounts');
  assert.equal(accountCount.count, 1);
  const [schedule] = await admin.query('SELECT lot_project_payment_schedule_id, description, due_amount FROM lot_project_payment_schedules WHERE lot_project_account_id = ?', [reserve.account_id]);
  assert.equal(schedule.filter(row => row.description.includes('Reservation')).length, 1);
  assert.equal(schedule.reduce((total, row) => total + Math.round(Number(row.due_amount) * 100), 0), 136500000);
  const feeRow = schedule.find(row => row.description.includes('Reservation'));
  assert.equal(Number(feeRow.due_amount), 50000);
  const monthlyRow = schedule.find(row => row.description.includes('Monthly'));
  const monthlyRequest = { params: { listingId: ids[0] }, body: {
    amount: Number(monthlyRow.due_amount), paymentType: 'monthly_amortization', method: 'Cash',
    soaRowId: monthlyRow.lot_project_payment_schedule_id,
  } };
  for (const handler of [previewLotProjectListingPayment, createLotProjectListingPayment]) {
    const blockedMonthly = await call(handler, monthlyRequest);
    assert.equal(blockedMonthly.status, 409);
    assert.match(blockedMonthly.message, /reservation fee in full/);
  }
  const paymentRequest = { params: { listingId: ids[0] }, body: {
    amount: 50000, paymentType: 'reservation', method: 'Cash', soaRowId: feeRow.lot_project_payment_schedule_id,
    requestKey: 'combined-listings-qa-one-fee',
  } };
  const payment = await call(createLotProjectListingPayment, paymentRequest);
  ok(payment, 201);
  const blockedAfterReservation = await call(createLotProjectListingPayment, monthlyRequest);
  assert.equal(blockedAfterReservation.status, 409);
  assert.match(blockedAfterReservation.message, /downpayment in full/);
  const dateKey = todayDateOnly().replaceAll('-', '');
  const paymentSequence = String(payment.payment_id).padStart(4, '0');
  assert.equal(payment.reference_id, `CASH-${dateKey}-${combination.reference}-P${paymentSequence}`);
  const setPaymentReference = async reference => {
    await admin.query('UPDATE lot_project_payments SET lot_project_payment_reference_id = ? WHERE lot_project_payment_id = ?',
      [reference, payment.payment_id]);
    await admin.query('UPDATE lot_project_payment_schedules SET reference_id = ? WHERE lot_project_payment_schedule_id = ?',
      [reference, feeRow.lot_project_payment_schedule_id]);
  };
  const assertSavedReference = async reference => {
    const replay = await call(createLotProjectListingPayment, paymentRequest);
    ok(replay);
    assert.equal(replay.idempotent_replay, true);
    assert.equal(replay.payment_id, payment.payment_id);
    assert.equal(replay.reference_id, reference);
    const profile = ok(await call(profileHandlers.getLotProjectListingProfile, { params: paymentRequest.params }));
    assert.deepEqual(profile.combination.members.map(member => member.unitId), ['QA-1', 'QA-2', 'QA-3']);
    assert.equal(profile.payments[0].referenceId, reference);
    assert.equal(profile.soaRows.find(row => row.description === feeRow.description).referenceId, reference);
  };
  await assertSavedReference(payment.reference_id);
  const legacyReference = `CASH-${dateKey}-QA1-P${paymentSequence}`;
  await setPaymentReference(legacyReference);
  await assertSavedReference(legacyReference);
  const combinedPaymentAudit = async (search, unitLabel) => {
    const audit = await call(getLotProjectPaymentLogs, { query: { category: 'buyer_payment', action: 'created', search } });
    assert.equal(audit.status, 200, audit.message);
    assert.equal(audit.data.length, 1);
    assert.equal(audit.stats.buyerPaymentLogs, 1);
    assert.equal(audit.canViewListingProfiles, true);
    const [log] = audit.data;
    assert.equal(log.unit, unitLabel);
    assert.equal(log.listingId, ids[0]);
    assert.equal(log.paymentId, payment.payment_id);
    assert.equal(log.amount, 50000);
    return log;
  };
  for (const search of ['QA-2', 'QA-3', 'QA-1/2/3']) {
    const log = await combinedPaymentAudit(search, 'QA-1/2/3');
    assert.equal(log.historicalAccountId, null);
    assert.equal(log.referenceId, legacyReference);
  }
  await setPaymentReference(payment.reference_id);
  const preflight = ok(await call(getLotProjectListingPaymentPreflight, { params: { listingId: ids[0] } }));
  assert.equal(preflight.accountId, reserve.account_id);
  assert.equal(preflight.unitLabel, 'QA-1/2/3');
  assert.equal(preflight.unitCount, 3);
  assert.equal(preflight.latestPayment.referenceId, payment.reference_id);
  for (const search of ['QA-3', 'QA-1/2/3']) {
    const commissions = ok(await call(getLotProjectCommissions, { query: { search } }));
    assert.ok(commissions.length > 0);
    assert.ok(commissions.every(row => row.accountId === reserve.account_id && row.unit === 'QA-1/2/3' && row.unitCount === 3));
  }
  assert.equal(await getNextCashReference(admin, 'QA-1', 1), `CASH-${dateKey}-QA1-P0001`);
  assert.equal(await getNextCashReference(admin, 'QA-1', 1, {
    packageReference: 'COMB-030001',
  }), `CASH-${dateKey}-COMB-030001-P0001`);
  const member = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
  assert.equal(member.account.id, reserve.account_id);
  assert.equal(member.listing.balanceAmount, 1315000);
  assert.equal(member.combination.canEditMembers, true);
  assert.match(member.client.presentAddress, /Original Street/);
  assert.equal(member.client.structuredAddresses.present.cityCode, '0402103000');
  assert.equal(member.client.permanentAddress, member.client.presentAddress);
  const reportDate = todayDateOnly();
  const report = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.equal(report.modes.installment.net, 1365000);
  assert.equal(report.modes.installment.collected, 50000);
  assert.deepEqual(report.networks, [{ id: group.insertId, label: 'QA Network', net: 1365000, transactions: 1 }]);
  const receipt = { key: reportDate, paymentCount: 1, totalReceived: 50000, typicalPayment: 50000 };
  assert.deepEqual(report.paymentReceipts.day, [receipt]);
  const nextDay = new Date(`${reportDate}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const receiptDate = nextDay.toISOString().slice(0, 10);
  const changeReceipt = (date, method, status) => admin.query(
    `UPDATE lot_project_payments
        SET lot_project_payment_date = ?, lot_project_payment_method = ?, lot_project_payment_status = ?
      WHERE lot_project_payment_id = ?`, [date, method, status, payment.payment_id]
  );
  const laterReport = (projectIds = [project.insertId]) => loadSalesAnalytics(admin, { projectIds, from: receiptDate, to: receiptDate });
  await changeReceipt(receiptDate, 'Cash', 'Verified');
  const receiptsOnly = await laterReport();
  assert.equal(receiptsOnly.total.transactions, 0);
  assert.deepEqual(receiptsOnly.paymentReceipts.day, [{ ...receipt, key: receiptDate }]);
  assert.deepEqual((await laterReport([])).paymentReceipts.day, []);
  await changeReceipt(receiptDate, 'Check', 'Verified');
  assert.deepEqual((await laterReport()).paymentReceipts.day, []);
  await changeReceipt(receiptDate, 'Cash', 'Cancelled');
  assert.deepEqual((await laterReport()).paymentReceipts.day, []);
  await changeReceipt(reportDate, 'Cash', 'Verified');
  assert.equal(report.modes.installment.transactions, 1);
  assert.equal(report.modes.installment.activeUnits, 3);
  assert.equal(report.modes.cash.net, 0);
  assert.equal(report.total.transactions, 1);
  assert.equal(report.total.units, 3);
  await t.test('reservation totals use the same original contract date as units sold', async () => {
    const { getLotProjectDashboard } = await import('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
    const contractDate = new Date(Date.parse(`${reportDate}T00:00:00Z`) - 45 * 86400000).toISOString().slice(0, 10);
    const setContractDate = date => admin.query(`UPDATE lot_project_reservation_demographics d
      JOIN lot_project_reservation_history h ON h.lot_project_reservation_history_id = d.reservation_history_id
      SET d.contract_date = ? WHERE h.lot_project_account_id = ?`, [date, reserve.account_id]);
    const dashboard = async (from, to = from) => ok(await call(getLotProjectDashboard, {
      query: { range: 'custom', from, to },
    }));
    assert.equal((await dashboard(reportDate)).stats.reservationCount, 1);
    const [updated] = await setContractDate(contractDate);
    assert.equal(updated.affectedRows, 1);
    try {
      const recentPeriod = await dashboard(reportDate);
      const olderPeriod = await dashboard(contractDate);
      assert.equal(recentPeriod.stats.reservationCount, 0);
      assert.equal(olderPeriod.stats.reservationCount, 1);
      assert.equal(recentPeriod.stats.netCashCollectibles, olderPeriod.stats.netCashCollectibles);
      assert.equal(recentPeriod.stats.totalCashCollected, 50000);
      assert.equal(olderPeriod.stats.totalCashCollected, 0);
      assert.equal(recentPeriod.salesTrend[0].outstandingValue, olderPeriod.salesTrend[0].outstandingValue - 50000);
      assert.equal((await dashboard(contractDate, reportDate)).stats.reservationCount, 1);
      assert.equal((await loadSalesAnalytics(admin, {
        projectIds: [project.insertId], from: reportDate, to: reportDate,
      })).total.units, 0);
      assert.equal((await loadSalesAnalytics(admin, {
        projectIds: [project.insertId], from: contractDate, to: contractDate,
      })).total.units, 3);
    } finally {
      await setContractDate(reportDate);
    }
  });
  assert.match(report.locations.city[0].label, /Bacoor/);
  assert.equal(report.ages.reduce((sum, row) => sum + row.count, 0), 1);
  assert.equal(JSON.stringify(report).includes('Original Street'), false);
  await admin.query("UPDATE lot_project_listings SET lot_project_listing_sold_substatus = 'fully_paid' WHERE lot_project_listing_id = ?", [ids[0]]);
  const fullyPaid = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.equal(fullyPaid.modes.installment.fullyPaidUnits, 3);
  assert.equal(fullyPaid.modes.installment.activeUnits, 0);
  await admin.query("UPDATE lot_project_listings SET lot_project_listing_sold_substatus = 'active' WHERE lot_project_listing_id = ?", [ids[0]]);
  const moved = {
    ...body.clientProfile,
    structuredAddresses: {
      present: { countryCode: 'PH', regionCode: '1300000000', cityCode: '1381300000', street: 'New Street', postalCode: '1100' },
      permanent: { countryCode: 'US', regionName: 'California', cityName: 'San Francisco', street: 'Market Street', postalCode: '94103' },
    },
  };
  ok(await call(updateLotProjectClientProfile, { params: { listingId: ids[0] }, body: moved }));
  const updatedBuyer = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[0] } }));
  assert.match(updatedBuyer.client.presentAddress, /New Street/);
  assert.match(updatedBuyer.client.permanentAddress, /Market Street/);
  const historicalReport = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.deepEqual(historicalReport.locations, report.locations);
  const [anotherProject] = await admin.query("INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Cash','qa-cash','Test','QB')");
  await admin.query("INSERT INTO seller_group_lot_project_rates(seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate) VALUES (?,?,'external',8)", [group.insertId, anotherProject.insertId]);
  const [cashUnit] = await admin.query(
    `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
      lot_project_listing_area_sqm,lot_project_listing_price_per_sqm,lot_project_listing_installment_price_per_sqm,
      lot_project_listing_cash_price_per_sqm,lot_project_listing_reservation_fee,lot_project_listing_lmf_rate)
     VALUES (?,'QB-1','Inner',100,4000,4000,3900,50000,10)`, [anotherProject.insertId]
  );
  const cashReservation = await call(reserveLotProjectListing, { params: { projectSlug: 'qa-cash', listingId: cashUnit.insertId }, body: {
    clientProfile: { ...body.clientProfile, structuredAddresses: undefined, presentAddress: 'Saved Legacy Address', presentZipCode: '4100' },
    reservation: { paymentTerms: { sellerId: seller.insertId, modeOfPayment: 'cash', reservationFee: 50000, saleDiscountPercentage: 5 } },
  } });
  ok(cashReservation, 201);
  const [replacementUser] = await admin.query("INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Replacement','combined-replacement@qa.invalid','synthetic','external_group')");
  const [replacement] = await admin.query('INSERT INTO accredited_sellers(user_id,seller_group_id) VALUES (?,?)', [replacementUser.insertId, group.insertId]);
  // Model the persisted results of a later seller reassignment.
  await admin.query('UPDATE lot_project_client_profiles SET assigned_accredited_seller_id = ? WHERE lot_project_client_profile_id = ?',
    [replacement.insertId, cashReservation.client_profile_id]);
  await admin.query('UPDATE lot_project_commissions SET accredited_seller_id = ?, sale_origin_accredited_seller_id = ? WHERE lot_project_account_id = ?',
    [replacement.insertId, replacement.insertId, cashReservation.account_id]);
  await admin.query(
    `INSERT INTO lot_project_assigned_seller_changes (lot_project_id, lot_project_listing_id, lot_project_account_id,
       lot_project_client_profile_id, old_seller_id, new_seller_id, old_sale_channel, new_sale_channel, before_snapshot_json,
       after_snapshot_json, changed_by_user_id, reason, authorization_type)
     VALUES (?, ?, ?, ?, ?, ?, 'external_group', 'external_group', ?, ?, ?, 'Synthetic reassignment', 'direct')`,
    [anotherProject.insertId, cashUnit.insertId, cashReservation.account_id, cashReservation.client_profile_id,
      seller.insertId, replacement.insertId, JSON.stringify({ hierarchy: [] }), '{}', actorRow.insertId]
  );
  await admin.query("UPDATE lot_project_accounts SET account_status = 'closed_fully_paid' WHERE lot_project_account_id = ?", [cashReservation.account_id]);
  const company = await loadSalesAnalytics(admin, { projectIds: null, from: reportDate, to: reportDate });
  const cashOnly = await loadSalesAnalytics(admin, { projectIds: [anotherProject.insertId], from: reportDate, to: reportDate });
  assert.equal(company.total.transactions, 2);
  assert.deepEqual(company.paymentReceipts.day, [receipt]);
  assert.deepEqual(cashOnly.paymentReceipts.day, []);
  assert.deepEqual(cashOnly.networks, [{ id: group.insertId, label: 'QA Network', net: 370500, transactions: 1 }]);
  assert.equal(company.total.net, historicalReport.total.net + cashOnly.total.net);
  assert.equal(company.modes.cash.net, 370500);
  assert.equal(company.modes.cash.fullyPaidUnits, 1);
  assert.equal(company.modes.cash.gross, 390000);
  assert.equal(company.modes.cash.discount, 19500);
  assert.equal(company.modes.cash.lmf, 39000);
  assert.equal(company.modes.cash.tcp, 409500);
  assert.equal(cashOnly.locations.city[0].label, 'Unclassified');
  assert.equal(cashOnly.sellers.find(row => row.id === seller.insertId).direct.transactions, 1);
  assert.equal(cashOnly.sellers.some(row => row.id === replacement.insertId), false);
  // A pre-migration reservation can still use its original reservation audit.
  await admin.query(
    `UPDATE lot_project_reservation_demographics d JOIN lot_project_accounts a
       ON a.lot_project_reservation_history_id = d.reservation_history_id
       SET d.seller_attribution = NULL WHERE a.lot_project_account_id = ?`, [cashReservation.account_id]
  );
  const legacyCash = await loadSalesAnalytics(admin, { projectIds: [anotherProject.insertId], from: reportDate, to: reportDate });
  assert.equal(legacyCash.sellers.find(row => row.id === seller.insertId).direct.transactions, 1);
  assert.equal(legacyCash.sellers.some(row => row.id === replacement.insertId), false);
  assert.equal(member.combination.members.length, 3);
  assert.equal(member.payments.length, 1);
  assert.equal(member.documents.length, 2);
  assert.deepEqual(member.documents.find(document => document.document_id === identity.insertId).unitIds, ['QA-1', 'QA-2']);
  await t.test('buyer document actions use the active package account for requirements from another member lot', async () => {
    const {
      approveLotProjectListingDocument, clearLotProjectListingDocument, createLotProjectDocumentUploadSignature,
    } = await import('../controllers/Lot_Projects/ListingProfile/Documents.controller.js');
    assert.equal(member.account.status, 'active');
    assert.equal(member.account.isCurrent, true);
    assert.equal(member.listing.id, ids[0]);
    assert.equal(member.listing.clientProfileId, reserve.client_profile_id);
    const document = member.documents.find(row => row.document_id === lotDocument.insertId);
    const [commissions] = ok(await call(getLotProjectCommissions, { query: { search: 'QA-1' } }));
    assert.equal(commissions.requiredDocumentCount, 2);
    assert.equal(commissions.documentsComplete, false);
    const params = { listingId: member.combination.primaryListingId, documentId: document.id };
    const file = await call(createLotProjectDocumentUploadSignature, {
      params, body: { fileName: 'qa.txt', fileType: 'text/plain', fileSize: 12 },
    });
    assert.equal(file.status, 400);
    assert.match(file.message, /Only PDF, JPG, and PNG files are allowed/);
    assert.match((await call(approveLotProjectListingDocument, { params })).message, /Upload QA Lot Plan before approving it/);
    await admin.query(`UPDATE lot_project_client_documents
      SET lot_project_client_document_file_name='qa-lot-plan.pdf', lot_project_client_document_status='Submitted'
      WHERE lot_project_client_document_id=? AND lot_project_account_id=?`, [document.id, reserve.account_id]);
    ok(await call(approveLotProjectListingDocument, { params }));
    const readDocument = async () => {
      const profile = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[2] } }));
      return profile.documents.find(row => row.id === document.id);
    };
    assert.equal((await readDocument()).status, 'Approved');
    ok(await call(clearLotProjectListingDocument, { params }));
    assert.equal((await readDocument()).status, 'Missing');
  });
  await t.test('sold package members support identity corrections with contract fields locked', async () => {
    await admin.query(
      "INSERT INTO lot_project_cadastral_lot_numbers (lot_project_id, lot_project_cadastral_lot_number) VALUES (?, 'QA-1314')",
      [project.insertId]
    );
    const current = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
    const target = {
      unitCode: 'QA-22', oldUnitIds: 'QA-2, QA-OLD-2', lotType: 'Corner', cadastralLots: ['QA-1314'], status: 'sold',
      combinationMemberEdit: { id: combination.id, version: current.combination.memberVersion },
    };
    const priceEdit = await editMember({ ...target, reservationFee: 25 });
    assert.equal(priceEdit.code, 'PROTECTED_LISTING_CONTRACT_FIELDS_LOCKED');
    assert.equal((await editMember({ ...target, status: 'fully_paid' })).status, 409);
    assert.equal((await editMember({ ...target, documentRequirements: [] })).status, 409);
    assert.match((await editMember({ ...target, classification: 'Commercial' })).message, /match the other lots/);
    const saved = await editMember(target);
    ok(saved);
    assert.equal(saved.review?.status, 'pending_auditor_review');
    const [[review]] = await admin.query('SELECT action_key FROM operational_reviews WHERE operational_review_id = ?', [saved.review.reviewId]);
    assert.equal(review.action_key, 'listing.protected_edit');
    const updated = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[1] } }));
    const changed = updated.combination.members.find(item => item.id === ids[1]);
    assert.equal(changed.unitId, 'QA-22');
    assert.equal(changed.oldUnitIds, 'QA-2, QA-OLD-2');
    assert.equal(changed.lotType, 'Corner');
    assert.deepEqual(changed.cadastralLots, ['QA-1314']);
    assert.equal(updated.combination.installmentTcp, current.combination.installmentTcp);
    assert.equal(updated.account.accountReference, current.account.accountReference);
    assert.deepEqual(updated.soaRows, current.soaRows);
    assert.deepEqual(await getStatuses(), ['sold', 'sold', 'sold']);
  });
  assert.deepEqual(member.documents.find(document => document.document_id === lotDocument.insertId).unitIds, ['QA-3']);
  const [[originalFee]] = await admin.query('SELECT lot_project_listing_reservation_fee AS fee FROM lot_project_listings WHERE lot_project_listing_id = ?', [ids[2]]);
  assert.equal(Number(originalFee.fee), 45000);
  const history = await call(getLotProjectListingAccountHistory, { params: { listingId: ids[2] } });
  assert.equal(ok(history)[0].id, reserve.account_id);
  assert.equal(history.currentAccountId, reserve.account_id);

  const listing = { unitCode: 'QA-1', lotType: 'Inner', lotAreaSqm: 100, installmentPricePerSqm: 4000,
    cashPricePerSqm: 3900, legalMiscRate: 0, annualInterestRate: 0, reservationFee: 50000 };
  const transition = async (status, statusTransitionAction, fields = {}) => {
    const payload = { ...listing, status, statusTransitionAction, ...fields };
    if (['settle_cancellation', 'reset_to_available'].includes(statusTransitionAction)) {
      const { createSensitiveActionVerification } = await import('../services/sensitiveActionVerification.service.js');
      const authorization = await import('../services/cancellationVerification.service.js');
      Object.assign(payload, await createSensitiveActionVerification(admin, { userId: actorRow.insertId,
        actionType: authorization.CANCELLATION_VERIFICATION_ACTION, entityType: authorization.CANCELLATION_VERIFICATION_ENTITY,
        entityId: ids[0], reason: 'Synthetic QA cancellation',
        payload: authorization.buildCancellationVerificationPayload({ actor: { id: actorRow.insertId },
          project: { id: project.insertId }, listing: { lot_project_listing_id: ids[0], lot_project_listing_unit_id: 'QA-1' },
          account: { lot_project_account_id: reserve.account_id }, body: payload }),
      }));
    }
    ok(await call(updateLotProjectListing, { body: payload, params: { listingId: ids[0] } }));
  };
  const { getGroupProjectAnalytics } = await import('../controllers/System/sellerGroup.controller.js');
  const groupCancellationTotals = async (date, projectId = project.insertId) => {
    const { summary } = ok(await call(getGroupProjectAnalytics, {
      params: { groupId: group.insertId, projectId },
      query: { from: date, to: date },
    }));
    return { units: summary.cancelledUnits, value: summary.cancelledValue };
  };
  await transition('pending_for_cancellation', 'start_cancellation');
  assert.deepEqual(await getStatuses(), ['pending_for_cancellation', 'pending_for_cancellation', 'pending_for_cancellation']);
  assert.deepEqual(await groupCancellationTotals(reportDate), { units: 0, value: 0 });
  const pending = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.equal(pending.total.units, 3);
  assert.equal(pending.modes.installment.pendingCancellationUnits, 3);
  assert.equal(pending.sellers.find(row => row.id === seller.insertId).direct.cancelledUnits, 0);
  await t.test('combined listing refund code validates the refund date before sending', async qa => {
    const actor = { id: actorRow.insertId, role: 'super_admin', email: 'combined-admin@qa.invalid' };
    const requestCode = refundDate => call(requestLotProjectCancellationActionCode, {
      actor,
      params: { listingId: ids[0] },
      body: {
        status: 'cancelled', statusTransitionAction: 'settle_cancellation',
        cancellationAccountHistoryTreatment: 'keep', cancellationRefundType: 'partial_refund',
        cancellationReason: 'Synthetic QA refund', refundAmount: 1000, refundDate,
      },
    });
    const mockEmail = qa.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'https://api.resend.com/emails');
      const email = JSON.parse(options.body);
      assert.deepEqual(email.to, [actor.email]);
      assert.match(email.text, /Refund amount: PHP 1000\.00/);
      return new Response(JSON.stringify({ id: 'qa-refund-email' }));
    });
    const originalEmailEnv = { RESEND_API_KEY: process.env.RESEND_API_KEY, EMAIL_FROM: process.env.EMAIL_FROM };
    qa.after(() => {
      for (const [key, value] of Object.entries(originalEmailEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, { RESEND_API_KEY: 'qa-resend-key', EMAIL_FROM: 'qa@qa.invalid' });

    assert.deepEqual(await requestCode(''), { status: 400, message: 'Enter the actual refund payment date.' });
    assert.deepEqual(await requestCode('2999-12-31'), { status: 400, message: 'The refund payment date cannot be in the future.' });
    assert.equal(mockEmail.mock.callCount(), 0);
    assert.ok(ok(await requestCode(todayDateOnly())).verificationId);
    assert.equal(mockEmail.mock.callCount(), 1);
    assert.deepEqual(await getStatuses(), ['pending_for_cancellation', 'pending_for_cancellation', 'pending_for_cancellation']);
  });
  await transition('sold', 'cancel_cancellation');
  assert.deepEqual(await getStatuses(), ['sold', 'sold', 'sold']);
  await transition('pending_for_cancellation', 'start_cancellation');
  await admin.query(`UPDATE lot_project_commission_releases r JOIN lot_project_commissions c
    ON c.lot_project_commission_id = r.lot_project_commission_id
    SET r.release_trigger_percent = 3 WHERE c.lot_project_account_id = ? AND r.release_stage = '1st Release'`, [reserve.account_id]);
  await transition('cancelled', 'settle_cancellation', {
    cancellationAccountHistoryTreatment: 'keep', cancellationRefundType: 'full_refund',
    refundDate: reportDate, cancellationReason: 'Synthetic QA cancellation',
  });
  const [[settlementAudit]] = await admin.query("SELECT metadata_json FROM audit_logs WHERE title='Settled listing cancellation' ORDER BY audit_log_id DESC LIMIT 1");
  assert.equal(settlementAudit.metadata_json.packageReference, combination.reference);
  assert.deepEqual(settlementAudit.metadata_json.packageUnitIds, ['QA-1', 'QA-2', 'QA-3']);
  assert.equal(Number(settlementAudit.metadata_json.accountId), reserve.account_id);
  assert.deepEqual(await getStatuses(), ['cancelled', 'cancelled', 'cancelled']);
  const oldBuyerCommissions = async () => ok(await call(getLotProjectCommissions, {
    query: { accountStatus: 'cancelled' },
  })).filter(row => String(row.accountId) === String(reserve.account_id));
  const [cancelledCommission] = await oldBuyerCommissions();
  assert.equal(cancelledCommission.releaseMilestones[0].status, 'Earned on Cancellation');
  assert.equal(cancelledCommission.releaseMilestones[1].status, 'Forfeited on Cancellation');
  assert.deepEqual(cancelledCommission.cancellationPayments, { beforeRefund: 50000, refund: 50000, afterRefund: 0, preRefundPercent: 3.66 });
  await t.test('previous full refunds restore reached milestones to review on the original buyer account', async () => {
    const { reconcilePreviouslyCancelledAccount } = await import('../services/lotProjectAccount.service.js');
    await admin.beginTransaction();
    try {
      await admin.query('UPDATE lot_project_accounts SET commission_payment_percent_at_cancellation = NULL WHERE lot_project_account_id = ?', [reserve.account_id]);
      await admin.query(`UPDATE lot_project_commission_releases SET release_status = 'Forfeited on Cancellation',
        cancellation_earning_reason = 'Retained commissionable payments ended at 0%, below the 3% trigger.'
        WHERE lot_project_commission_release_id = ?`, [cancelledCommission.releaseMilestones[0].releaseId]);
      const preview = await reconcilePreviouslyCancelledAccount(admin, reserve.account_id);
      assert.deepEqual(preview, { paymentPercent: 3.66, restoredStages: 1 });
      const applied = await reconcilePreviouslyCancelledAccount(admin, reserve.account_id, { dryRun: false });
      assert.deepEqual(applied, preview);
      const [[stage]] = await admin.query('SELECT release_status FROM lot_project_commission_releases WHERE lot_project_commission_release_id = ?',
        [cancelledCommission.releaseMilestones[0].releaseId]);
      assert.equal(stage.release_status, 'On Hold');
      assert.equal((await reconcilePreviouslyCancelledAccount(admin, reserve.account_id)).restoredStages, undefined);
    } finally {
      await admin.rollback();
    }
  });
  const afterCancellation = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.equal(afterCancellation.total.transactions, 0);
  assert.equal(afterCancellation.modes.installment.transactions, 0);
  assert.equal(afterCancellation.modes.installment.cancelledTransactions, 1);
  assert.equal(afterCancellation.modes.installment.cancelledUnits, 3);
  assert.equal(afterCancellation.total.net, 0);
  assert.equal(afterCancellation.total.collected, 0);
  assert.deepEqual(afterCancellation.paymentReceipts.day, [receipt]);
  assert.equal(afterCancellation.demographicsCount, 1);
  assert.deepEqual(afterCancellation.locations, report.locations);
  const activityAfterCancellation = afterCancellation.sellers.find(row => row.id === seller.insertId).direct;
  assert.equal(activityAfterCancellation.transactions, 1);
  assert.equal(activityAfterCancellation.units, 0);
  assert.equal(activityAfterCancellation.cancelledUnits, 3);
  assert.deepEqual(await groupCancellationTotals(reportDate), { units: 3, value: 1365000 });
  assert.deepEqual(await groupCancellationTotals(receiptDate), { units: 0, value: 0 });
  assert.deepEqual(await groupCancellationTotals(reportDate, anotherProject.insertId), { units: 0, value: 0 });
  await transition('available', 'reset_to_available', { confirmSaleDataDeletion: true });
  assert.deepEqual(await getStatuses(), ['available', 'available', 'available']);
  assert.deepEqual(await groupCancellationTotals(reportDate), { units: 3, value: 1365000 });
  const archivedPackageEdit = await makeBulkRows(ids, { classification: 'Agricultural' });
  const archivedPackagePreview = await validateBulk(archivedPackageEdit);
  assert.equal(archivedPackagePreview.valid, false);
  assert.match(archivedPackagePreview.errors[0].errors[0], /locked for member edits/);
  assert.equal((await saveBulk(archivedPackageEdit)).status, 409);
  assert.equal((await editMember({ ...packageEdit, combinationMemberEdit: { id: combination.id, version: edited.combination.memberVersion } })).status, 409);
  ok(await call(listingHandlers.uncombineListings, { params: { combinationId: combination.id } }));
  const archivedPayment = await combinedPaymentAudit('QA-3', 'QA-1/2/3');
  assert.equal(archivedPayment.historicalAccountId, String(reserve.account_id));
  const archived = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[2], accountId: reserve.account_id } }));
  assert.equal(archived.readOnly, true);
  assert.equal(archived.combination.members.length, 3);
  assert.deepEqual(archived.combination.members.map(member => member.unitId), ['QA-1', 'QA-2', 'QA-3']);
  await t.test('cancelled combined buyer account remains a single history row after releasing and reselling its units', async () => {
    const { getLotProjectDashboard } = await import('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
    const before = ok(await call(getLotProjectDashboard, { query: { range: 'this_month' } }));
    const records = before.recentUnits.filter(row => row.accountId === reserve.account_id);
    assert.equal(records.length, 1);
    assert.equal(records[0].unitCode, 'QA-1/2/3');
    assert.equal(records[0].combinationReference, combination.reference);
    assert.equal(records[0].pendingBalance, null);
    assert.equal(records[0].overdueCount, null);
    assert.equal(records[0].cashCollected, 50000);
    assert.equal(records[0].refundAmount, 50000);
    assert.equal(records[0].retainedCash, 0);
    assert.equal(records[0].documents, 'Historical record');
    const { combinationId, combinationMemberVersion, ...individual } = body;
    const resale = await call(reserveLotProjectListing, {
      body: { ...individual, clientProfile: { ...individual.clientProfile, buyerFirstName: 'Replacement' } },
      params: { listingId: ids[0] },
    });
    ok(resale, 201);
    assert.notEqual(resale.account_id, reserve.account_id);
    const [original] = await oldBuyerCommissions();
    assert.deepEqual(original.cancellationPayments, cancelledCommission.cancellationPayments);
    assert.equal(original.releaseMilestones[0].status, 'Earned on Cancellation');
    const dashboard = ok(await call(getLotProjectDashboard, { query: { range: 'this_month' } }));
    const { recentUnits } = dashboard;
    assert.equal(recentUnits.find(row => row.accountId === resale.account_id).accountStatus, 'active');
    assert.equal(recentUnits.find(row => row.accountId === reserve.account_id).accountStatus, 'cancelled');
    assert.equal(dashboard.stats.totalCashCollected, 50000, 'selected-period cash retains verified payments from cancelled accounts');
    const [[replacementTerms]] = await admin.query('SELECT soa_selected_tcp FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ?', [resale.client_profile_id]);
    assert.equal(dashboard.stats.netCashCollectibles, Number(replacementTerms.soa_selected_tcp),
      'current collectible balance includes only the active replacement account');
    const { getSystemReports } = await import('../controllers/System/reports.controller.js');
    const systemReport = ok(await call(getSystemReports, {
      query: { projectId: project.insertId, from: reportDate, to: reportDate },
    }));
    assert.equal(systemReport.summary.refundedAmount, 50000);
    assert.equal(systemReport.summary.discontinuedAmount, 0);
    assert.equal(systemReport.summary.collectedInRange, 50000);
    assert.equal(systemReport.summary.outstandingAmount, Number(replacementTerms.soa_selected_tcp));
    const commissions = ok(await call(getLotProjectCommissions, { query: { search: 'QA-1' } }));
    assert.ok(commissions.some(row => row.accountId === reserve.account_id && row.historicalAccount));
    assert.ok(commissions.some(row => row.accountId === resale.account_id && !row.historicalAccount));
    const historical = ok(await call(profileHandlers.getLotProjectListingProfile, {
      params: { listingId: ids[0], accountId: reserve.account_id },
    }));
    assert.equal(historical.readOnly, true);
    assert.equal(historical.combination.reference, combination.reference);
    const { PERMISSIONS } = await import('../config/permissions.js');
    const profileOnly = { id: auditorUser.insertId, role: 'auditor', permissions: [PERMISSIONS.LOT_LISTING_PROFILE_VIEW] };
    const historicalProfile = actor => call(profileHandlers.getLotProjectListingProfile, {
      params: { listingId: ids[0], accountId: reserve.account_id }, actor,
    });
    assert.equal((await historicalProfile(profileOnly)).status, 403);
    const profileWithHistory = { ...profileOnly, permissions: [...profileOnly.permissions, PERMISSIONS.LOT_ACCOUNT_HISTORY_VIEW] };
    const restricted = ok(await historicalProfile(profileWithHistory));
    assert.deepEqual(restricted.payments, []);
    assert.deepEqual(restricted.soaRows, []);
    assert.equal(restricted.financialSnapshot, null);
    for (const field of ['total_paid', 'totalPaid', 'balance', 'balanceAmount', 'payment_count',
      'refundAmount', 'releasedCommissionAtCancellation', 'commissionAdjustment', 'commission_rate', 'gross_commission_amount']) {
      assert.equal(Object.hasOwn(restricted.listing, field), false, field);
    }
    const withPayments = ok(await historicalProfile({
      ...profileWithHistory, permissions: [...profileWithHistory.permissions, PERMISSIONS.LOT_PAYMENTS_VIEW],
    }));
    assert.equal(withPayments.listing.totalPaid, 50000);
    assert.equal(Object.hasOwn(withPayments.financialSnapshot, 'commission'), false);
    const { updateLotProjectCommission } = await import('../controllers/Lot_Projects/Commissions/Commissions.controller.js');
    await admin.query(`INSERT INTO lot_project_settings(lot_project_id, release_day_one) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE release_day_one = VALUES(release_day_one)`, [project.insertId, Number(reportDate.slice(-2))]);
    const releaseMilestone = (releaseId) => call(updateLotProjectCommission, {
      params: { commissionId: original.commissionId },
      body: {
        action: 'release_stage', releaseId, paymentMethod: 'cash',
        receiptDetails: { receiptDate: reportDate, witnessName: 'QA Witness' },
      },
    });
    assert.equal((await releaseMilestone(original.releaseMilestones[1].releaseId)).status, 409);
    const firstRelease = original.releaseMilestones[0].releaseId;
    ok(await releaseMilestone(firstRelease));
    assert.equal((await releaseMilestone(firstRelease)).alreadyApplied, true);
    const [[receiptOwner]] = await admin.query(`SELECT receipt.lot_project_account_id AS accountId, COUNT(*) AS total
      FROM lot_project_commission_receipts receipt JOIN lot_project_commission_receipt_items item
      ON item.lot_project_commission_receipt_id = receipt.lot_project_commission_receipt_id
      WHERE item.lot_project_commission_release_id = ? GROUP BY receipt.lot_project_account_id`, [firstRelease]);
    assert.equal(Number(receiptOwner.accountId), Number(reserve.account_id));
    assert.equal(Number(receiptOwner.total), 1);
    const { getAccreditedSellerIncomeRangeReport, getAccreditedSellerProofOfIncomeData } =
      await import('../controllers/System/accredited.controller.js');
    const { getAccreditedSellerProofOfIncomeSignedCopy } = await import('../controllers/System/ProofOfIncomeSignedCopies.controller.js');
    await admin.query("INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (?, 'system.accredited.view', 1)", [auditorUser.insertId]);
    const auditor = { id: auditorUser.insertId, role: 'auditor' };
    const [scopedUser] = await admin.query(`INSERT INTO users(first_name,last_name,email,password_hash,role,all_projects_access)
      VALUES ('QA','Income Reviewer','qa-income-reviewer@qa.invalid','synthetic','accounting_staff',0)`);
    await admin.query("INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (?, 'system.accredited.view', 1)", [scopedUser.insertId]);
    const scoped = { id: scopedUser.insertId, role: 'accounting_staff' };
    const readIncome = actor => call(getAccreditedSellerIncomeRangeReport, {
      actor, params: { sellerId: original.accreditedSellerId }, query: { startDate: reportDate, endDate: reportDate },
    });
    const readReceipts = (actor, query) => call(getAccreditedSellerProofOfIncomeData, {
      actor, params: { sellerId: original.accreditedSellerId }, query,
    });
    assert.equal(ok(await readIncome(auditor)).entries.length, 1);
    const [receipt] = ok(await readReceipts(auditor)).receipts;
    assert.ok(receipt.receiptId);
    const readSigned = actor => call(getAccreditedSellerProofOfIncomeSignedCopy, {
      actor, params: { sellerId: original.accreditedSellerId, receiptId: receipt.receiptId },
    });
    assert.equal(ok(await readSigned(auditor)).signedCopy, null);
    assert.equal((await readReceipts(auditor, { purpose: 'print' })).status, 403);
    await admin.query("INSERT INTO user_permissions (user_id, permission_key, allowed) VALUES (?, 'system.accredited.print', 1)", [auditor.id]);
    assert.equal(ok(await readReceipts(auditor, { purpose: 'print' })).receipts.length, 1);
    assert.equal(ok(await readIncome(scoped)).entries.length, 0);
    await admin.query('INSERT INTO user_project_access(user_id,lot_project_id) VALUES (?,?)', [scoped.id, anotherProject.insertId]);
    assert.equal(ok(await readReceipts(scoped)).receipts.length, 0);
    assert.equal((await readSigned(scoped)).status, 403);
    const { requireProjectAccessBySlug } = await import('../middleware/auth.middleware.js');
    const verifyProjectScope = (actor) => {
      let allowed = false;
      let status = 200;
      const res = { status(code) { status = code; return this; }, json() { return this; } };
      return requireProjectAccessBySlug({ authUser: actor }, res, () => { allowed = true; }, 'qa-combined')
        .then(() => ({ allowed, status }));
    };
    assert.deepEqual(await verifyProjectScope(scoped), { allowed: false, status: 403 });
    await admin.query('INSERT INTO user_project_access(user_id,lot_project_id) VALUES (?,?)', [scoped.id, project.insertId]);
    assert.deepEqual(await verifyProjectScope(scoped), { allowed: true, status: 200 });
    assert.equal(ok(await readIncome(scoped)).entries.length, 1);
    assert.equal(ok(await readReceipts(scoped)).receipts.length, 1);
    const archiveRelease = (sourceReleaseId, sourceReceiptId) => admin.query(
      `INSERT INTO lot_project_archived_commission_releases (
        lot_project_cancelled_sale_archive_id, lot_project_reservation_history_id,
        source_commission_release_id, source_commission_id, source_commission_receipt_id,
        lot_project_id, lot_project_listing_id, lot_project_account_id, lot_project_client_profile_id,
        accredited_seller_id, sale_owner_accredited_seller_id, project_name_snapshot, unit_id_snapshot, buyer_name_snapshot,
        commission_role, commission_seller_type, commission_rate_type, commission_rate, gross_commission_amount,
        release_stage, release_trigger_percent, release_percent, gross_release_amount, deduction_amount,
        net_release_amount, actual_release_date, receipt_date, receipt_reference_number, receipt_total_amount)
       SELECT arc.lot_project_cancelled_sale_archive_id, arc.lot_project_reservation_history_id,
        ?, c.lot_project_commission_id, ?, c.lot_project_id, c.lot_project_listing_id,
        c.lot_project_account_id, c.lot_project_client_profile_id, receipt.accredited_seller_id,
        c.sale_owner_accredited_seller_id, 'QA Combined', arc.unit_id_snapshot, arc.buyer_name_snapshot,
        c.commission_role, c.commission_seller_type, c.commission_rate_type, c.commission_rate, c.gross_commission_amount,
        r.release_stage, r.release_trigger_percent, r.release_percent, r.gross_release_amount, r.deduction_amount,
        r.net_release_amount, r.actual_release_date, receipt.receipt_date, receipt.reference_number, receipt.total_amount
       FROM lot_project_commission_releases r
       JOIN lot_project_commissions c ON c.lot_project_commission_id = r.lot_project_commission_id
       JOIN lot_project_commission_receipts receipt ON receipt.lot_project_commission_receipt_id = ?
       JOIN lot_project_accounts a ON a.lot_project_account_id = c.lot_project_account_id
       JOIN lot_project_cancelled_sale_archives arc ON arc.lot_project_reservation_history_id = a.lot_project_reservation_history_id
       WHERE r.lot_project_commission_release_id = ?`,
      [sourceReleaseId, sourceReceiptId, receipt.receiptId, firstRelease],
    );
    const [copied] = await archiveRelease(firstRelease, receipt.receiptId);
    assert.equal(copied.affectedRows, 1);
    const [both] = ok(await readReceipts(auditor, { purpose: 'print' })).receipts;
    assert.equal(both.isArchived, false);
    assert.equal(both.totalAmount, receipt.totalAmount);
    assert.deepEqual(both.releases, receipt.releases);
    assert.deepEqual(both.units.map(unit => unit.unitId), ['QA-1', 'QA-2', 'QA-3']);
    assert.equal(ok(await readReceipts(scoped)).receipts.length, 1);
    const incomeWithArchive = ok(await readIncome(scoped));
    assert.equal(incomeWithArchive.entries.length, 1);
    assert.equal(incomeWithArchive.summary.netIncome, receipt.totalAmount);
    assert.deepEqual(incomeWithArchive.entries[0].units.map(unit => unit.unitId), ['QA-1', 'QA-2', 'QA-3']);
    const [legacy] = await archiveRelease(900000001, 900000002);
    assert.equal(legacy.affectedRows, 1);
    const archivedOnly = ok(await readReceipts(auditor)).receipts.find(row => row.receiptId === 900000002);
    assert.equal(archivedOnly.isArchived, true);
    assert.equal(archivedOnly.releases.length, 1);
    assert.equal(archivedOnly.totalAmount, receipt.totalAmount);
    assert.equal(ok(await readIncome(auditor)).summary.netIncome, receipt.totalAmount * 2);

    const { getAccountPaymentProgress, loadProjectAccountReportLedger } = await import('../controllers/Lot_Projects/Dashboard/accountReportLedger.js');
    const { loadSellerReleaseForBatch } = await import('../controllers/Lot_Projects/Commissions/Commissions.controller.js');
    await admin.beginTransaction();
    try {
      await admin.query('DELETE FROM lot_project_payments WHERE lot_project_account_id = ?', [reserve.account_id]);
      const archiveLedger = await loadProjectAccountReportLedger(admin, project.insertId, reportDate, { clientProfileId: reserve.client_profile_id });
      assert.equal(archiveLedger.payments.length, 1);
      assert.ok(archiveLedger.payments[0].archivedPayment);
      assert.equal(getAccountPaymentProgress(archiveLedger.accounts[0], archiveLedger.payments, reportDate).verifiedCash, 50000);

      const [[schedule]] = await admin.query(`SELECT lot_project_payment_schedule_id AS id FROM lot_project_payment_schedules
        WHERE lot_project_account_id = ? AND description LIKE '%Monthly%' ORDER BY lot_project_payment_schedule_id LIMIT 1`, [resale.account_id]);
      const [payment] = await admin.query(`INSERT INTO lot_project_payments (lot_project_id, lot_project_listing_id,
        lot_project_client_profile_id, lot_project_account_id, lot_project_payment_type, lot_project_payment_amount, lot_project_payment_date)
        VALUES (?, ?, ?, ?, 'monthly_amortization', 205000, ?)`, [project.insertId, ids[0], resale.client_profile_id, resale.account_id, reportDate]);
      await admin.query(`INSERT INTO lot_project_payment_allocations (lot_project_payment_id, lot_project_payment_schedule_id, applied_amount)
        VALUES (?, ?, 205000)`, [payment.insertId, schedule.id]);
      const [replacementCommission] = commissions.filter(row => row.accountId === resale.account_id);
      const replacementRelease = replacementCommission.releaseMilestones[0].releaseId;
      await admin.query('UPDATE lot_project_commission_releases SET release_trigger_percent = 20 WHERE lot_project_commission_release_id = ?', [replacementRelease]);
      await admin.query(`UPDATE lot_project_client_profiles SET soa_selected_tcp = 1000000, soa_dp_discount_percentage = 0,
        soa_penalty_calculation_method = 'monthly_started', soa_penalty_rate_percent = 1 WHERE lot_project_client_profile_id = ?`, [resale.client_profile_id]);
      await admin.query(`UPDATE lot_project_reservation_history SET tcp_snapshot = 1000000
        WHERE lot_project_account_id = ?`, [resale.account_id]);
      for (const [interest, penalty] of [[25000, 0], [0, 25000]]) {
        await admin.query(`UPDATE lot_project_payment_schedules SET interest_amount = ?, penalty_amount = ?, calculated_penalty_amount = ?, paid_penalty_amount = ?
          WHERE lot_project_payment_schedule_id = ?`, [interest, penalty, penalty, penalty, schedule.id]);
        const ledger = await loadProjectAccountReportLedger(admin, project.insertId, reportDate, { clientProfileId: resale.client_profile_id });
        const progress = getAccountPaymentProgress(ledger.accounts[0], ledger.payments, reportDate);
        assert.equal(progress.verifiedCash, 205000);
        assert.equal(progress.principalPaid, 180000);
        assert.equal(progress.paymentPercent, 18);
        const loaded = await loadSellerReleaseForBatch(admin, {
          releaseId: replacementRelease, commissionId: replacementCommission.commissionId, projectId: project.insertId,
        });
        assert.equal(loaded.paymentPercent, 18);
        assert.equal(loaded.computedStatus, 'Pending');
      }
    } finally {
      await admin.rollback();
    }
    const previewPath = fileURLToPath(new URL('../scripts/preview-commission-principal-corrections.mjs', import.meta.url));
    const preview = execFileSync(process.execPath, [previewPath, String(project.insertId)], { encoding: 'utf8' });
    const previewResult = JSON.parse(preview.trim().split(/\r?\n/).at(-1));
    assert.equal(previewResult.readOnly, true);
    assert.ok(previewResult.accountsReviewed >= 2);
    const [[releasedStage]] = await admin.query('SELECT release_status FROM lot_project_commission_releases WHERE lot_project_commission_release_id = ?', [firstRelease]);
    assert.equal(releasedStage.release_status, 'Released');
  });
  assert.deepEqual(archived.listing.commissionAdjustment.companyProfit, []);
  const { provisionNetworkCompanyProfit } = await import('../services/networkCompanyProfit.service.js');
  const [profitNetwork] = await admin.query("INSERT INTO seller_groups (seller_group_name, seller_group_type) VALUES ('QA Network Payout', 'in_house')");
  const profitId = await provisionNetworkCompanyProfit(admin, {
    projectId: project.insertId, listingId: ids[0], clientProfileId: reserve.client_profile_id,
    networkId: profitNetwork.insertId, commissionBase: 1000000, companyProfitRate: 1,
  });
  const withProfit = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { listingId: ids[2], accountId: reserve.account_id } }));
  assert.deepEqual(withProfit.listing.commissionAdjustment.companyProfit, [
    { id: profitId, network: 'QA Network Payout', companyProfitRate: 1, totalProfit: 10000 },
  ]);
  const anotherAccount = ok(await call(profileHandlers.getLotProjectListingProfile, {
    params: { projectSlug: 'qa-cash', listingId: cashUnit.insertId },
  }));
  assert.deepEqual(anotherAccount.listing.commissionAdjustment.companyProfit, []);
  const archivedReport = await loadSalesAnalytics(admin, { projectIds: [project.insertId], from: reportDate, to: reportDate });
  assert.equal(archivedReport.sellers.find(row => row.id === seller.insertId).direct.cancelledUnits, 3);
  await admin.query(
    `INSERT INTO lot_project_reservation_history (lot_project_id, lot_project_listing_id, unit_id_snapshot, reserved_at, reservation_status)
     VALUES (?, ?, 'QB-1', ?, 'cancelled')`, [anotherProject.insertId, cashUnit.insertId, reportDate]
  );
  const legacyHistoryOnly = await loadSalesAnalytics(admin, { projectIds: [anotherProject.insertId], from: reportDate, to: reportDate });
  assert.equal(legacyHistoryOnly.total.transactions, 1);
  assert.equal(legacyHistoryOnly.demographicsCount, 2);
  assert.equal(legacyHistoryOnly.unverifiedAttribution, 1);
  const activity = ok(await call(listingHandlers.listCombinationActivity));
  assert.equal(activity.length, 4);

  await t.test('combine and uncombine produce one auditable Review Center task per transaction', async () => {
    const workflow = await import('../controllers/System/workflow.controller.js');
    const auditor = { id: auditorUser.insertId, role: 'auditor' };
    const [tasks] = await admin.query(`SELECT r.*, (SELECT COUNT(*) FROM internal_notifications n
      WHERE n.operational_review_id=r.operational_review_id AND n.notification_type='audit_review_required' AND n.user_id=?) AS notifications
      FROM operational_reviews r WHERE entity_type='lot_project_listing_combination' ORDER BY operational_review_id`, [auditor.id]);
    assert.deepEqual(tasks.map(row => row.action_key), ['listing.combine','listing.uncombine','listing.combine','listing.uncombine']);
    assert.ok(tasks.every(row => row.status === 'pending_auditor_review' && row.priority === 'normal'));
    assert.ok(tasks.every(row => Number(row.notifications) === 1));
    assert.equal(tasks[1].approval_type, 'direct_audit');
    assert.equal(tasks[1].head_reviewed_by_user_id, null);
    const queueQuery = { context: 'review_queue', actionKey: 'listing.uncombine', priority: 'normal', search: 'QA-3' };
    const secondPage = await call(workflow.listOperationalReviews, { actor: auditor, query: { ...queueQuery, sort:'newest', page:2, limit:1 } });
    const [row] = ok(secondPage);
    assert.equal(secondPage.pagination.total, 2);
    assert.equal(row.operational_review_id, tasks[1].operational_review_id);
    assert.equal(Number(row.affected_records), 3);
    const detail = ok(await call(workflow.getOperationalReview, { actor: auditor, params: { id: row.operational_review_id } }));
    const snapshot = value => typeof value === 'string' ? JSON.parse(value) : value;
    assert.equal(snapshot(detail.before_snapshot_json).status, 'hold');
    assert.equal(snapshot(detail.after_snapshot_json).arrangement, 'Individual listings');
    assert.equal(snapshot(detail.after_snapshot_json).unitIds.length, 3);
    const count = ok(await call(workflow.getReviewCenterSummary, { actor: auditor }));
    assert.ok(count.affectedRecords >= 12);
    ok(await call(workflow.auditorVerifyReview, { actor: auditor, params: { id: row.operational_review_id } }));
    const afterReview = ok(await call(workflow.listOperationalReviews, { actor: auditor, query: queueQuery }));
    assert.equal(afterReview.length, 1);
    const history = ok(await call(workflow.listOperationalReviews, {
      actor: auditor, query: { ...queueQuery, scope:'history', context:'', status:'closed' },
    }));
    assert.equal(history[0].operational_review_id, row.operational_review_id);
    ok(await call(workflow.openAuditCase, {
      actor: auditor, params: { id: afterReview[0].operational_review_id },
      body: { finding:'Review the saved combination evidence.', severity:'low', assigneeId:actorRow.insertId },
    }), 201);
    const cases = ok(await call(workflow.listOperationalReviews, { actor: auditor, query: { ...queueQuery, scope:'cases', context:'', sort:'oldest' } }));
    assert.equal(cases[0].operational_review_id, afterReview[0].operational_review_id);
  });

  await t.test('Excel listing imports accept an optional project prefix and detect equivalent Unit IDs', async () => {
    const [importProject] = await admin.query(
      "INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Import','qa-import','Test','LA')"
    );
    const { validateLotProjectListingImport, importLotProjectListings } = await import('../controllers/Lot_Projects/Listings/ListingImports.controller.js');
    const runImport = (handler, unitNumbers) => call(handler, { params: { projectSlug: 'qa-import' }, body: {
      rows: unitNumbers.map((unitNumber, index) => ({
        excelRowNumber: index + 2, unitNumber, installmentPricePerSqm: 1300, cashPricePerSqm: 1000, lotAreaSqm: 300,
      })),
    } });

    const unitNumbers = ['0101', 'LA-0102', ' la-0103-A '];
    const unitCodes = ['LA-0101', 'LA-0102', 'LA-0103-A'];
    const preview = ok(await runImport(validateLotProjectListingImport, unitNumbers));
    assert.equal(preview.validRows, 3);
    assert.deepEqual(preview.rows.map(row => row.unitCode), unitCodes);
    const malformed = ok(await runImport(validateLotProjectListingImport, ['LA-', 'LA-LA-0104']));
    assert.equal(malformed.invalidRows, 2);
    assert.match(malformed.rows[0].errors[0], /Unit ID is required/);
    assert.match(malformed.rows[1].errors[0], /prefix only once/);
    const duplicate = await runImport(importLotProjectListings, ['0101', 'LA-0101']);
    assert.equal(duplicate.status, 400);
    assert.match(duplicate.errors[0].message, /Duplicate Unit ID/);

    const saved = ok(await runImport(importLotProjectListings, unitNumbers), 201);
    assert.deepEqual(saved.listings.map(row => row.unitCode), unitCodes);
    const [listings] = await admin.query(
      'SELECT lot_project_listing_unit_id AS unitCode FROM lot_project_listings WHERE lot_project_id = ? ORDER BY lot_project_listing_id',
      [importProject.insertId]
    );
    assert.deepEqual(listings.map(row => row.unitCode), unitCodes);
    const existing = ok(await runImport(validateLotProjectListingImport, ['LA-0101', '0102']));
    assert.equal(existing.invalidRows, 2);
    assert.ok(existing.rows.every(row => row.errors[0].includes('already exists')));
  });

  await t.test('staff payment corrections notify the Head through an exact APR and owners use email verification alone', async qa => {
    const [correctionProject] = await admin.query(
      "INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Corrections','qa-corrections','Test','QC')"
    );
    await admin.query("INSERT INTO seller_group_lot_project_rates(seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate) VALUES (?,?,'external',8)", [group.insertId, correctionProject.insertId]);
    const [unit] = await admin.query(
      `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
        lot_project_listing_area_sqm,lot_project_listing_price_per_sqm,lot_project_listing_installment_price_per_sqm,
        lot_project_listing_cash_price_per_sqm,lot_project_listing_reservation_fee)
       VALUES (?,'QC-1','Inner',100,4000,4000,3900,50000)`, [correctionProject.insertId]
    );
    const actorFor = async (role, name) => {
      const email = `${name}@qa.invalid`;
      const [created] = await admin.query(
        'INSERT INTO users(first_name,last_name,email,password_hash,role,all_projects_access) VALUES (?,?,?,?,?,1)',
        ['QA', name, email, 'synthetic', role]
      );
      return { id: created.insertId, role, email, first_name: 'QA', last_name: name, all_projects_access: 1 };
    };
    const staff = await actorFor('accounting_staff', 'correction-staff');
    const head = await actorFor('accounting_head', 'correction-head');
    const otherStaff = await actorFor('accounting_staff', 'other-correction-staff');
    const owner = { id: actorRow.insertId, role: 'super_admin', email: 'combined-admin@qa.invalid' };
    const { requestLotProjectPaymentCorrectionCode, deleteLotProjectListingPayment } = await import('../controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');
    const { listInternalNotifications, listProtectedChangeRequests, reviewProtectedChangeRequest } = await import('../controllers/System/workflow.controller.js');
    const params = { projectSlug: 'qa-corrections', listingId: unit.insertId };
    const reserved = await call(reserveLotProjectListing, { params, body: {
      clientProfile: body.clientProfile,
      reservation: { paymentTerms: { sellerId: seller.insertId, reservationFee: 50000, modeOfPayment: 'cash' } },
    } });
    ok(reserved, 201);
    await qa.test('Accounting Head approval applies penalty settings and starts the Auditor review', async () => {
      const { updateLotProjectListingSoaTerms } = await import('../controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');
      const terms = async () => (await admin.query(`SELECT soa_penalty_rate_percent AS rate, soa_penalty_grace_days AS grace
        FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ?`, [reserved.client_profile_id]))[0][0];
      const original = await terms();
      const proposal = ok(await call(updateLotProjectListingSoaTerms, { params, actor: staff, body: {
        dailyPenaltyRate: 0, penaltyGraceDays: 5, penaltyPolicyReason: 'Verify approval before changing the daily penalty.',
      } }), 202);
      assert.deepEqual(await terms(), original);
      const [[request]] = await admin.query('SELECT request_payload_json FROM protected_change_requests WHERE protected_change_request_id = ?', [proposal.requestId]);
      const payload = typeof request.request_payload_json === 'string' ? JSON.parse(request.request_payload_json) : request.request_payload_json;
      assert.equal(payload.before.dailyPenaltyRate, Number(original.rate));
      assert.equal(payload.after.dailyPenaltyRate, 0);
      assert.ok(Number.isFinite(payload.after.penaltyDifference));
      const decide = actor => call(reviewProtectedChangeRequest, { actor, params: { requestId: proposal.requestId }, body: { decision: 'approve' } });
      assert.equal((await decide(staff)).status, 403);
      assert.equal(ok(await decide(head)).status, 'used');
      const saved = await terms();
      assert.equal(Number(saved.rate), 0);
      assert.equal(Number(saved.grace), 5);
      const [[review]] = await admin.query(`SELECT status FROM operational_reviews
        WHERE action_key = 'soa.penalty_policy' AND entity_id = ?`, [reserved.account_id]);
      assert.equal(review.status, 'pending_auditor_review');
      assert.equal((await decide(head)).status, 409);
    });
    const [[fee]] = await admin.query("SELECT lot_project_payment_schedule_id AS id FROM lot_project_payment_schedules WHERE lot_project_account_id = ? AND description LIKE '%Reservation%'", [reserved.account_id]);
    const createFee = async label => {
      const result = await call(createLotProjectListingPayment, { params, actor: staff, body: {
        amount: 50000, paymentType: 'reservation', method: 'Cash', soaRowId: fee.id, requestKey: `payment-correction-qa-${label}`,
      } });
      ok(result, 201);
      return result.payment_id;
    };
    const paymentId = await createFee('apr');
    const paymentParams = { ...params, paymentId };
    const reason = 'Correct a synthetic duplicate payment';
    const check = (actor = staff) => call(requestLotProjectPaymentCorrectionCode, { params: paymentParams, actor, body: { action: 'void', reason } });
    const apply = (actor, approvalRequestId, correctionReason = reason) => call(deleteLotProjectListingPayment, {
      params: paymentParams, actor, body: { reason: correctionReason, approvalRequestId },
    });
    const approval = ok(await check(), 202);
    assert.equal(approval.status, 'pending');
    assert.equal(ok(await check(), 202).approvalRequestId, approval.approvalRequestId);
    assert.equal((await apply(staff, approval.approvalRequestId)).status, 409);
    const inbox = ok(await call(listInternalNotifications, { actor: head }));
    assert.equal(inbox.filter(item => item.message.includes(approval.requestNumber)).length, 1);
    const queue = ok(await call(listProtectedChangeRequests, { actor: head, query: { status: 'pending' } }));
    assert.ok(queue.some(item => item.request_number === approval.requestNumber));
    ok(await call(reviewProtectedChangeRequest, { actor: head, params: { requestId: approval.approvalRequestId }, body: { decision: 'approve' } }));
    assert.equal(ok(await check()).approvalRequestId, approval.approvalRequestId);
    assert.equal((await apply(otherStaff, approval.approvalRequestId)).status, 403);
    assert.equal((await apply(staff, approval.approvalRequestId, 'Different proposed reason')).status, 409);
    const applied = await apply(staff, approval.approvalRequestId);
    ok(applied);
    assert.equal(applied.review.status, 'pending_auditor_review');
    const [[used]] = await admin.query('SELECT status FROM protected_change_requests WHERE protected_change_request_id = ?', [approval.approvalRequestId]);
    assert.equal(used.status, 'used');

    const ownerPaymentId = await createFee('owner');
    const ownerParams = { ...params, paymentId: ownerPaymentId };
    const mockFetch = qa.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, 'https://api.resend.com/emails');
      assert.deepEqual(JSON.parse(options.body).to, [owner.email]);
      return new Response(JSON.stringify({ id: 'qa-email' }));
    });
    let verification;
    let code;
    try {
      const previousApiKey = process.env.RESEND_API_KEY;
      const previousFrom = process.env.EMAIL_FROM;
      process.env.RESEND_API_KEY = 'qa-resend-key';
      process.env.EMAIL_FROM = 'qa@qa.invalid';
      try {
        verification = ok(await call(requestLotProjectPaymentCorrectionCode, { params: ownerParams, actor: owner, body: { action: 'void', reason } }));
        const email = JSON.parse(mockFetch.mock.calls[0].arguments[1].body);
        code = email.text.match(/verification code is (\d{6})/)[1];
      } finally {
        if (previousApiKey === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = previousApiKey;
        if (previousFrom === undefined) delete process.env.EMAIL_FROM;
        else process.env.EMAIL_FROM = previousFrom;
      }
    } finally {
      mockFetch.mock.restore();
    }
    assert.equal((await call(deleteLotProjectListingPayment, { params: ownerParams, actor: owner, body: { reason } })).status, 400);
    const ownerApplied = await call(deleteLotProjectListingPayment, { params: ownerParams, actor: owner, body: { reason, verificationId: verification.verificationId, code } });
    ok(ownerApplied);
    assert.equal(ownerApplied.review.status, 'pending_auditor_review');

    const returnedPaymentId = await createFee('returned');
    const returnedParams = { ...params, paymentId: returnedPaymentId };
    const [[originalReview]] = await admin.query(
      "SELECT operational_review_id AS id FROM operational_reviews WHERE entity_type = 'lot_project_payment' AND entity_id = ? AND initiated_by_user_id = ?",
      [String(returnedPaymentId), staff.id]
    );
    await admin.query("UPDATE operational_reviews SET status = 'returned_for_correction' WHERE operational_review_id = ?", [originalReview.id]);
    const returned = ok(await call(requestLotProjectPaymentCorrectionCode, { params: returnedParams, actor: staff,
      body: { action: 'void', reason, reviewId: originalReview.id } }));
    assert.equal(returned.authorizationType, 'returned_review');
    assert.equal((await call(deleteLotProjectListingPayment, { params: returnedParams, actor: otherStaff,
      body: { reason, reviewId: originalReview.id } })).status, 409);
    const returnedApplied = await call(deleteLotProjectListingPayment, { params: returnedParams, actor: staff,
      body: { reason, reviewId: originalReview.id } });
    ok(returnedApplied);
    assert.equal(returnedApplied.review.reviewId, originalReview.id);
    assert.equal(returnedApplied.review.status, 'pending_head_review');

    const headPaymentId = await createFee('head');
    const headParams = { ...params, paymentId: headPaymentId };
    const headCheck = ok(await call(requestLotProjectPaymentCorrectionCode, { params: headParams, actor: head,
      body: { action: 'void', reason } }));
    assert.equal(headCheck.authorizationType, 'department_head');
    const headApplied = await call(deleteLotProjectListingPayment, { params: headParams, actor: head, body: { reason } });
    ok(headApplied);
    assert.equal(headApplied.review.status, 'pending_auditor_review');

    await qa.test('seller transfers and unit profit approvals preserve payout history', async sellerQa => {
      const { getAssignedSellerChangeOptions, previewAssignedSellerChange, requestAssignedSellerChange, confirmAssignedSellerChange } =
        await import('../controllers/Lot_Projects/ListingProfile/AssignedSellerChange.controller.js');
      const { adjustUnitCompanyProfit } = await import('../controllers/Lot_Projects/ListingProfile/UnitCompanyProfit.controller.js');
      const { getCommissionReleaseReceipt } = await import('../controllers/Lot_Projects/Commissions/CommissionReleaseReceipt.controller.js');
      const { loadNetworkCompanyProfitReleaseTerms } = await import('../services/networkCompanyProfit.service.js');
      const { loadProjectPerformance } = await import('../controllers/Lot_Projects/Dashboard/reportPerformance.service.js');
      const createPartner = async (name, poolRate = 8) => {
        const user = await actorFor('external_group', name);
        const [network] = await admin.query(
          "INSERT INTO seller_groups(seller_group_name,seller_group_type,seller_group_external_account_user_id) VALUES (?,'external',?)", [name,user.id]
        );
        await admin.query("INSERT INTO seller_group_lot_project_rates(seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate) VALUES (?,?,'external',?)",
          [network.insertId,correctionProject.insertId,poolRate]);
        const [partner] = await admin.query('INSERT INTO accredited_sellers(user_id,seller_group_id) VALUES (?,?)',[user.id,network.insertId]);
        return partner.insertId;
      };
      const partner = await createPartner('commission-partner');
      const secondPartner = await createPartner('commission-second-partner');
      const makeBuyerAccount = async (unitCode, sellerId = seller.insertId, price = 4000) => {
        const [listing] = await admin.query(
          `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
            lot_project_listing_area_sqm,lot_project_listing_price_per_sqm,lot_project_listing_installment_price_per_sqm,
            lot_project_listing_cash_price_per_sqm,lot_project_listing_reservation_fee)
           VALUES (?,?,'Inner',100,?,?,?,50000)`, [correctionProject.insertId,unitCode,price,price,price - 100]
        );
        const listingParams = {...params,listingId:listing.insertId};
        const result = await call(reserveLotProjectListing,{params:listingParams,body:{
          clientProfile:body.clientProfile,reservation:{paymentTerms:{sellerId,reservationFee:50000,modeOfPayment:'cash'}},
        }});
        ok(result,201);
        return {params:listingParams,accountId:result.account_id,profileId:result.client_profile_id};
      };
      const approve = id => call(reviewProtectedChangeRequest,{
        actor:head,params:{requestId:id},body:{decision:'approve'},
      });
      const beforePayment = await makeBuyerAccount('QC-2');
      const financial = await makeBuyerAccount('QC-3');
      const prepare = async (account, newSellerId, actor = staff) => {
        const proposal = {accountId:account.accountId,newSellerId};
        const preview = ok(await call(previewAssignedSellerChange,{ actor, params:account.params,body:proposal }));
        return {preview,body:{...proposal,fingerprint:preview.fingerprint,reason:'Correct the assigned seller on this synthetic account.'}};
      };
      await sellerQa.test('Accounting Staff dashboards keep reads on one connection and penalty refreshes serialize', async reportQa => {
        const account = await makeBuyerAccount('QC-5');
        await admin.query(`UPDATE lot_project_client_profiles
          SET soa_penalty_calculation_method = 'daily', soa_penalty_rate_percent = 1
          WHERE lot_project_client_profile_id = ?`, [account.profileId]);
        await admin.query(`UPDATE lot_project_payment_schedules
          SET due_date = DATE_SUB(?, INTERVAL 5 DAY), penalty_calculated_through = NULL
          WHERE lot_project_account_id = ?`, [reportDate, account.accountId]);
        const readCache = async () => (await admin.query(`SELECT lot_project_payment_schedule_id, penalty_amount, penalty_calculated_through
          FROM lot_project_payment_schedules WHERE lot_project_account_id = ? ORDER BY lot_project_payment_schedule_id`, [account.accountId]))[0];
        const before = await readCache();
        assert.ok(before.length > 0);

        const { getLotProjectDashboard } = await import('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
        const { getSystemDashboardSummary, getLotProjects } = await import('../controllers/System/projects.controller.js');
        const { getSalesAnalytics } = await import('../controllers/Lot_Projects/Dashboard/SalesAnalytics.controller.js');
        for (const handler of [getSystemDashboardSummary, getLotProjects, getSalesAnalytics]) {
          ok(await call(handler, { actor: staff, query: { range: 'this_month' } }));
        }
        const acquire = pool.getConnection.bind(pool);
        let acquiredConnections = 0;
        const acquireOnce = reportQa.mock.method(pool, 'getConnection', async () => {
          acquiredConnections += 1;
          assert.equal(acquiredConnections, 1, 'Dashboard must reuse its borrowed connection');
          return acquire();
        });
        const nestedQuery = reportQa.mock.method(pool, 'query', () => {
          throw new Error('Dashboard must run all SQL on its borrowed connection');
        });
        try {
          const dashboard = ok(await call(getLotProjectDashboard, {
            actor: staff, params: account.params, query: { range: 'this_month' },
          }));
          assert.ok(dashboard.stats.totalUnits > 0);
          assert.deepEqual(await readCache(), before);
        } finally {
          acquireOnce.mock.restore();
          nestedQuery.mock.restore();
        }

        const refresh = async () => {
          const connection = await pool.getConnection();
          try {
            return await refreshStaleDailyPenaltyCaches(connection, { lotProjectId: correctionProject.insertId, asOfDate: reportDate });
          } finally {
            connection.release();
          }
        };
        const results = await Promise.all([refresh(), refresh()]);
        assert.deepEqual(results.map(result => result.refreshed).sort(), [0, 1]);
        assert.ok((await readCache()).every(row => row.penalty_calculated_through === reportDate));
      });
      await sellerQa.test('a paid reservation uses the external project rate when changing commission structures before payout', async inHouseQa => {
        const divisionManager = await actorFor('division_manager', 'network-reassignment-dm');
        const [inHouse] = await admin.query(
          "INSERT INTO seller_groups(seller_group_name,seller_group_type,seller_group_head_user_id) VALUES ('QA In-House','in_house',?)",
          [divisionManager.id]
        );
        await admin.query(`INSERT INTO seller_group_lot_project_rates
          (seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate,company_profit_rate)
          VALUES (?,?,'in_house',9,1)`, [inHouse.insertId,correctionProject.insertId]);
        const addInHouseSeller = async (user, reportsUnder = null) => {
          const [sellerRow] = await admin.query(`INSERT INTO accredited_sellers
            (user_id,seller_group_id,accredited_seller_reports_under_user_id) VALUES (?,?,?)`,
          [user.id,inHouse.insertId,reportsUnder]);
          return sellerRow.insertId;
        };
        await addInHouseSeller(divisionManager);
        const director = await actorFor('sales_director', 'network-reassignment-sd');
        await addInHouseSeller(director, divisionManager.id);
        const manager = await actorFor('unit_manager', 'network-reassignment-um');
        await addInHouseSeller(manager, director.id);
        const agent = await addInHouseSeller(await actorFor('sales_agent', 'network-reassignment-sa'), manager.id);
        await inHouseQa.test('the four-lot hierarchy preview uses the whole price for commissions and Company Profit', async () => {
          const memberIds = [];
          for (const [index, [area, price]] of [[200, 2400], [300, 2500], [300, 2700], [400, 2700]].entries()) {
            const [member] = await admin.query(`INSERT INTO lot_project_listings
              (lot_project_id, lot_project_listing_unit_id, lot_project_listing_unit_type, lot_project_listing_area_sqm,
               lot_project_listing_price_per_sqm, lot_project_listing_installment_price_per_sqm,
               lot_project_listing_cash_price_per_sqm, lot_project_listing_reservation_fee, lot_project_listing_lmf_rate,
               lot_project_listing_classification)
              VALUES (?,?,'Inner',?,?,?,?,50000,10,'Residential')`,
            [correctionProject.insertId, `QC-8${index + 1}`, area, price, price, price - 300]);
            memberIds.push(member.insertId);
          }
          const preview = (listingId, query = {}) => call(getReservationCommissionPreviewController, {
            params, query: { listingId, sellerId: agent, ...query },
          });
          const individual = ok(await preview(memberIds[0]));
          assert.equal(individual.listing.unitCount, 1);
          assert.equal(individual.commissionBase, 480000);
          const selection = ok(await call(listingHandlers.previewListingCombination, { params, body: { listingIds: memberIds } }));
          ok(await call(listingHandlers.createListingCombination, {
            params, body: { listingIds: memberIds, previewVersion: selection.previewVersion },
          }), 201);
          const groupPreview = ok(await preview(memberIds[0], { saleDiscountPercentage: 5 }));
          assert.equal(groupPreview.listing.unitCount, 4);
          assert.equal(groupPreview.pricing.lotAreaSqm, 1200);
          assert.equal(groupPreview.pricing.pricePerSqm, 2600);
          assert.equal(groupPreview.commissionBase, 3120000);
          assert.equal(groupPreview.hierarchy.length, 4);
          assert.equal(groupPreview.estimatedTotal, 249600);
          assert.equal(groupPreview.estimatedCompanyProfit, 31200);
        });
        await inHouseQa.test('Release All creates one receipt per seller without a Company Profit record', async () => {
          const { releaseAllInHouseMilestone } = await import('../controllers/Lot_Projects/Commissions/InHouseBulkRelease.controller.js');
          await admin.query(`UPDATE seller_group_lot_project_rates SET company_profit_rate=0
            WHERE seller_group_id=? AND lot_project_id=?`, [inHouse.insertId, correctionProject.insertId]);
          const sellerOnly = await makeBuyerAccount('QC-6', agent, 1900);
          await admin.query(`UPDATE seller_group_lot_project_rates SET company_profit_rate=1
            WHERE seller_group_id=? AND lot_project_id=?`, [inHouse.insertId, correctionProject.insertId]);
          await admin.query(`INSERT INTO lot_project_settings(lot_project_id,release_day_one) VALUES (?,?)
            ON DUPLICATE KEY UPDATE release_day_one=VALUES(release_day_one)`, [correctionProject.insertId, Number(reportDate.slice(-2))]);
          const [[fee]] = await admin.query(`SELECT lot_project_payment_schedule_id AS id FROM lot_project_payment_schedules
            WHERE lot_project_account_id=? AND description LIKE '%Reservation%'`, [sellerOnly.accountId]);
          ok(await call(createLotProjectListingPayment, { actor: head, params: sellerOnly.params, body: {
            amount: 50000, paymentType: 'reservation', method: 'Cash', soaRowId: fee.id, requestKey: 'release-all-seller-only-qa',
          } }), 201);
          const [sellers] = await admin.query(`SELECT lot_project_commission_id AS commissionId
            FROM lot_project_commissions WHERE lot_project_account_id=? ORDER BY lot_project_commission_id`, [sellerOnly.accountId]);
          assert.equal(sellers.length, 4);
          const [savedProfit] = await admin.query(
            'SELECT id FROM lot_project_network_profit_accounts WHERE lot_project_account_id=?', [sellerOnly.accountId]
          );
          assert.deepEqual(savedProfit, []);
          const recipients = sellers.map(({ commissionId }) => ({
            commissionId, type: 'seller', paymentMethod: 'cash', receiptDetails: { receiptDate: reportDate, witnessName: 'QA Witness' },
          }));
          const releaseBatch = (entries) => call(releaseAllInHouseMilestone, {
            actor: head,
            params: { ...sellerOnly.params, accountId: sellerOnly.accountId, networkId: inHouse.insertId },
            body: { stage: '1st Release', confirmReleaseAll: true, recipients: entries },
          });
          assert.equal((await releaseBatch(recipients.slice(1))).status, 400);
          const response = await releaseBatch(recipients);
          const batch = ok(response);
          assert.equal(batch.released.length, 4);
          assert.ok(batch.released.every(row => row.type === 'seller' && row.receiptId > 0));
          assert.equal((await releaseBatch(recipients)).alreadyApplied, true);
          const [[receiptCount]] = await admin.query(
            'SELECT COUNT(*) AS count FROM lot_project_commission_receipts WHERE lot_project_account_id=?',
            [sellerOnly.accountId]
          );
          assert.equal(receiptCount.count, 4);
          for (const released of batch.released) {
            const receipt = ok(await call(getCommissionReleaseReceipt, { params: {
              ...sellerOnly.params, commissionId: released.commissionId, releaseId: released.releaseId,
            } }));
            assert.equal(receipt.receipt.receiptId, released.receiptId);
          }
        });
        await inHouseQa.test('historical Release All checks the selected date and records sellers and Company Profit together', async () => {
          const { previewHistoricalInHouseMilestone, releaseAllInHouseMilestone } = await import('../controllers/Lot_Projects/Commissions/InHouseBulkRelease.controller.js');
          const historical = await makeBuyerAccount('QC-7', agent, 1900);
          const daysBeforeToday = days => new Date(Date.parse(`${reportDate}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
          const actualReleaseDate = daysBeforeToday(1);
          const paymentDate = daysBeforeToday(2);
          const [[fee]] = await admin.query(`SELECT lot_project_payment_schedule_id AS id FROM lot_project_payment_schedules
            WHERE lot_project_account_id=? AND description LIKE '%Reservation%'`, [historical.accountId]);
          const payment = await call(createLotProjectListingPayment, { actor: head, params: historical.params, body: {
            amount: 50000, paymentType: 'reservation', method: 'Cash', soaRowId: fee.id, requestKey: 'historical-release-all-qa',
          } });
          ok(payment, 201);
          await admin.query(`UPDATE lot_project_client_profiles SET soa_is_historical_entry=1, soa_starting_date=?
            WHERE lot_project_client_profile_id=?`, [daysBeforeToday(4), historical.profileId]);
          await admin.query('UPDATE lot_project_payments SET lot_project_payment_date=? WHERE lot_project_payment_id=?',
            [paymentDate, payment.payment_id]);
          const [[profit]] = await admin.query('SELECT id FROM lot_project_network_profit_accounts WHERE lot_project_account_id=?',
            [historical.accountId]);
          const [sellers] = await admin.query(`SELECT lot_project_commission_id AS commissionId FROM lot_project_commissions
            WHERE lot_project_account_id=? ORDER BY lot_project_commission_id`, [historical.accountId]);
          assert.equal(sellers.length, 4);
          const batchParams = { ...historical.params, profitId: profit.id };
          const stage = '1st Release';
          const preview = date => call(previewHistoricalInHouseMilestone, {
            actor: head, params: batchParams, query: { stage, actualReleaseDate: date },
          });
          const tooEarly = ok(await preview(daysBeforeToday(3)));
          assert.match(tooEarly.blockers[`seller:${sellers[0].commissionId}`], /requires 20%/);
          assert.deepEqual(ok(await preview(actualReleaseDate)).blockers, {});
          const releases = () => admin.query(`SELECT r.release_status, r.actual_release_date, r.release_recorded_at,
              r.release_entry_mode, r.historical_release_note
            FROM lot_project_commission_releases r JOIN lot_project_commissions c USING (lot_project_commission_id)
            WHERE c.lot_project_account_id=? AND r.release_stage=?`, [historical.accountId, stage]).then(([rows]) => rows);
          const receiptDetails = { receiptDate: actualReleaseDate, witnessName: 'QA Witness' };
          const receipts = [{ type: 'company', paymentMethod: 'cash', receiptDetails },
            ...sellers.map(seller => ({ ...seller, type: 'seller', paymentMethod: 'cash', receiptDetails }))];
          const record = (recipients, date = actualReleaseDate) => call(releaseAllInHouseMilestone, {
            actor: head, params: batchParams, body: {
              stage, releaseMode: 'historical', actualReleaseDate: date, historicalNote: 'QA register',
              confirmReleaseAll: true, recipients,
            },
          });
          assert.equal((await record(receipts, daysBeforeToday(3))).status, 409);
          assert.equal((await record([{ ...receipts[0], receiptDetails: { ...receiptDetails, receiptDate: paymentDate } }, ...receipts.slice(1)])).status, 400);
          assert.ok((await releases()).every(row => row.release_status !== 'Released'));
          const batch = ok(await record(receipts));
          assert.equal(batch.released.length, 5);
          assert.ok((await releases()).every(row => row.actual_release_date === actualReleaseDate
            && row.release_status === 'Released' && row.release_entry_mode === 'historical'
            && row.historical_release_note === 'QA register' && row.release_recorded_at));
          const [[company]] = await admin.query(`SELECT actual_release_date, release_recorded_at, payment_reference
            FROM lot_project_network_profit_releases WHERE profit_account_id=? AND release_stage=?`, [profit.id, stage]);
          assert.equal(company.actual_release_date, actualReleaseDate);
          assert.ok(company.release_recorded_at);
          assert.ok(company.payment_reference.includes(actualReleaseDate.replaceAll('-', '')));
          assert.equal((await record(receipts)).alreadyApplied, true);
        });
        const external = await createPartner('network-reassignment-external', 7);
        const account = await makeBuyerAccount('QC-4', agent, 1900);
        const schedules = async () => (await admin.query(
          'SELECT * FROM lot_project_payment_schedules WHERE lot_project_account_id=? ORDER BY lot_project_payment_schedule_id',
          [account.accountId]))[0];
        const [fee] = await schedules();
        const payment = await call(createLotProjectListingPayment,{actor:head,params:account.params,body:{
          amount:50000,paymentType:'reservation',method:'Cash',soaRowId:fee.lot_project_payment_schedule_id,requestKey:'switch-network-qa',
        }});
        ok(payment,201);
        const paymentRows = async () => (await admin.query('SELECT * FROM lot_project_payments WHERE lot_project_payment_id=?',[payment.payment_id]))[0];
        const paymentBefore = await paymentRows();
        const schedulesBefore = await schedules();
        const change = await prepare(account,external);
        const { preview } = change;
        assert.equal(preview.protectedTransfer,true);
        assert.equal(preview.preservesAllocation,false);
        assert.equal(preview.networkType,'external');
        assert.equal(preview.oldCompanyProfitRate,1);
        assert.equal(preview.companyProfitRate,0);
        assert.equal(preview.previous.length,4);
        assert.ok(preview.impact.commissionReleases.some(stage=>stage.status==='Eligible'));
        assert.deepEqual(preview.next.map(row=>[row.accreditedSellerId,row.role,row.rate,row.grossCommission]),
          [[external,'external_group',7,12600]]);
        const approval = ok(await call(requestAssignedSellerChange,{actor:staff,params:account.params,body:change.body}));
        const confirm = () => call(confirmAssignedSellerChange,{actor:staff,params:account.params,body:{
          ...change.body,approvalRequestId:approval.approvalRequestId,
        }});
        assert.equal((await confirm()).status,409);
        ok(await approve(approval.approvalRequestId));
        assert.equal(ok(await confirm()).workflow.status,'pending_auditor_review');
        assert.equal((await confirm()).alreadyApplied,true);
        assert.deepEqual(await paymentRows(),paymentBefore);
        assert.deepEqual(await schedules(),schedulesBefore);
        const [saved] = await admin.query(`SELECT lot_project_commission_id AS id,accredited_seller_id AS seller,
          commission_role AS role,commission_rate AS rate,gross_commission_amount AS gross,payment_percent AS progress
          FROM lot_project_commissions WHERE lot_project_client_profile_id=?`,[account.profileId]);
        assert.deepEqual(saved.map(row=>[row.seller,row.role,Number(row.rate),Number(row.gross)]),
          [[external,'external_group',7,12600]]);
        assert.ok(Number(saved[0].progress) >= 20);
        const [milestones] = await admin.query('SELECT * FROM lot_project_commission_releases WHERE lot_project_commission_id=?',[saved[0].id]);
        assert.equal(milestones.length,5);
        assert.equal(milestones.find(row=>row.release_stage==='1st Release').release_status,'Eligible');
        assert.equal((await admin.query('SELECT id FROM lot_project_network_profit_accounts WHERE lot_project_account_id=?',[account.accountId]))[0].length,0);

        await admin.query("UPDATE lot_project_commission_releases SET release_status='Released', actual_release_date=? WHERE lot_project_commission_id=? AND release_stage='1st Release'",
          [reportDate,saved[0].id]);
        const blocked = await call(previewAssignedSellerChange,{actor:staff,params:account.params,body:{accountId:account.accountId,newSellerId:agent}});
        assert.equal(blocked.status,409);
        assert.match(blocked.message,/payout, hold, or adjustment history/);
      });
      const normal = await prepare(beforePayment,partner,head);
      assert.equal(normal.preview.protectedTransfer,false);
      assert.equal(ok(await call(requestAssignedSellerChange,{actor:head,params:beforePayment.params,body:normal.body})).directHeadApproval,true);
      ok(await call(confirmAssignedSellerChange,{actor:head,params:beforePayment.params,body:normal.body}));
      const [[feeRow]] = await admin.query("SELECT lot_project_payment_schedule_id AS id FROM lot_project_payment_schedules WHERE lot_project_account_id=? AND description LIKE '%Reservation%'", [financial.accountId]);
      const recorded = await call(createLotProjectListingPayment,{actor:head,params:financial.params,body:{
        amount:50000,paymentType:'reservation',method:'Cash',soaRowId:feeRow.id,requestKey:'financial-reassignment-qa',
      }});
      ok(recorded,201);
      const [[commission]] = await admin.query("SELECT lot_project_commission_id AS id,gross_commission_amount AS gross FROM lot_project_commissions WHERE lot_project_account_id=?", [financial.accountId]);
      const paymentSnapshot = async () => (await admin.query('SELECT * FROM lot_project_payments WHERE lot_project_payment_id=?',[recorded.payment_id]))[0];
      const paymentBefore = await paymentSnapshot();
      assert.equal(ok(await call(getAssignedSellerChangeOptions,{ actor:staff,params:financial.params,query:{accountId:financial.accountId} })).protectedTransfer,true);
      const paid = await prepare(financial,partner);
      assert.equal(paid.preview.hasCommissionRelease,false);
      const paidApproval = ok(await call(requestAssignedSellerChange,{actor:staff,params:financial.params,body:paid.body}));
      const competing = await prepare(financial,secondPartner,otherStaff);
      assert.equal((await call(requestAssignedSellerChange,{actor:otherStaff,params:financial.params,body:competing.body})).status,409);
      ok(await approve(paidApproval.approvalRequestId));
      const first = await call(confirmAssignedSellerChange,{ actor:staff,params:financial.params,body:{...paid.body,approvalRequestId:paidApproval.approvalRequestId} });
      assert.equal(ok(first).workflow.status,'pending_auditor_review');

      const releaseSnapshot = async () => (await admin.query('SELECT * FROM lot_project_commission_releases WHERE lot_project_commission_id=? ORDER BY lot_project_commission_release_id',[commission.id]))[0];
      await admin.query("UPDATE lot_project_commission_releases SET release_status='Released',actual_release_date=? WHERE lot_project_commission_id=? AND release_stage IN ('1st Release','2nd Release')",
        [reportDate,commission.id]);
      const stagesBefore = await releaseSnapshot();
      const [receipt] = await admin.query(`INSERT INTO lot_project_commission_receipts(lot_project_id,lot_project_listing_id,
        lot_project_client_profile_id,lot_project_account_id,lot_project_commission_id,accredited_seller_id,bank_name,account_number,
        receipt_date,reference_number,witness_name,total_amount) VALUES (?,?,?,?,?,?,'QA Bank','QA-ACCOUNT',?,'QA-ORIGINAL-PAYOUT','QA Witness',?)`,
        [correctionProject.insertId,financial.params.listingId,financial.profileId,financial.accountId,commission.id,partner,reportDate,stagesBefore[1].net_release_amount]);
      await admin.query('INSERT INTO lot_project_commission_receipt_items(lot_project_commission_receipt_id,lot_project_commission_release_id,release_amount) VALUES (?,?,?)',
        [receipt.insertId,stagesBefore[1].lot_project_commission_release_id,stagesBefore[1].net_release_amount]);
      const released = await prepare(financial,secondPartner);
      assert.equal(released.preview.hasCommissionRelease,true);
      assert.equal(released.preview.impact.commissionReleases.filter(stage=>stage.status==='Released').length,2);
      const approval = ok(await call(requestAssignedSellerChange,{actor:staff,params:financial.params,body:released.body}));
      ok(await approve(approval.approvalRequestId));
      const confirm = () => call(confirmAssignedSellerChange,{actor:staff,params:financial.params,body:{...released.body,approvalRequestId:approval.approvalRequestId}});
      assert.equal(ok(await confirm()).workflow.status,'pending_auditor_review');
      assert.equal((await confirm()).alreadyApplied,true);
      assert.deepEqual(await releaseSnapshot(),stagesBefore);
      assert.deepEqual(await paymentSnapshot(),paymentBefore);
      const [[current]] = await admin.query('SELECT lot_project_commission_id AS id,accredited_seller_id AS seller,gross_commission_amount AS gross FROM lot_project_commissions WHERE lot_project_account_id=?',[financial.accountId]);
      assert.deepEqual(current,{id:commission.id,seller:secondPartner,gross:commission.gross});
      const receiptResponse = await call(getCommissionReleaseReceipt,{params:{...financial.params,commissionId:commission.id,releaseId:stagesBefore[0].lot_project_commission_release_id}});
      assert.equal(receiptResponse.legacyReceipt.sellerId,partner);
      const linkedReceipt = ok(await call(getCommissionReleaseReceipt,{params:{...financial.params,commissionId:commission.id,releaseId:stagesBefore[1].lot_project_commission_release_id}}));
      assert.equal(linkedReceipt.accreditedSellerId,partner);
      assert.equal(linkedReceipt.receipt.referenceNumber,'QA-ORIGINAL-PAYOUT');
      const report = await loadProjectPerformance(admin,correctionProject.insertId,reportDate,reportDate);
      assert.equal(report.sellerPerformance.find(row=>row.id===secondPartner).grossCommission,Number(commission.gross));

      const { getLotProjectDashboard } = await import('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
      const historicalDate = '2026-01-15';
      const readDashboard = async () => ok(await call(getLotProjectDashboard, {
        params: financial.params, query: { range: 'custom', from: historicalDate, to: reportDate },
      }));
      const beforeProfit = (await readDashboard()).stats.companyProfit;
      const profitId = await provisionNetworkCompanyProfit(admin,{
        projectId:correctionProject.insertId,listingId:financial.params.listingId,clientProfileId:financial.profileId,
        networkId:profitNetwork.insertId,commissionBase:1000000,companyProfitRate:1,sourceCommissionId:commission.id,
      });
      const profitStages = async () => (await admin.query('SELECT * FROM lot_project_network_profit_releases WHERE profit_account_id=? ORDER BY id',[profitId]))[0];
      await admin.query("UPDATE lot_project_network_profit_releases SET release_status='Released',actual_release_date=?,payment_reference='QA-COMPANY-RECEIPT' WHERE profit_account_id=? AND release_stage='1st Release'",[reportDate,profitId]);
      const priorProfitStages = await profitStages();
      const profitAction = (action, payload) => call(adjustUnitCompanyProfit,{actor:staff,
        params:{...financial.params,action},body:{accountId:financial.accountId,profitId,value:'2',...payload}});
      const plan = ok(await profitAction('preview'));
      assert.equal(plan.amount,20000);
      assert.equal(plan.lockedAmount,2000);
      const proposal = {fingerprint:plan.fingerprint,reason:'Synthetic unit-level Company Profit agreement.'};
      const profitApproval = ok(await profitAction('request',proposal));
      ok(await approve(profitApproval.approvalRequestId));
      const applyProfit = () => profitAction('apply',{...proposal,approvalRequestId:profitApproval.approvalRequestId});
      assert.equal(ok(await applyProfit()).review.status,'pending_auditor_review');
      assert.equal((await applyProfit()).alreadyApplied,true);
      const currentProfitStages = await profitStages();
      assert.deepEqual(currentProfitStages[0],priorProfitStages[0]);
      assert.deepEqual(currentProfitStages.map(stage=>stage.id),priorProfitStages.map(stage=>stage.id));
      assert.equal(currentProfitStages.reduce((sum,stage)=>sum+Number(stage.release_amount),0),20000);
      const receipts = await loadNetworkCompanyProfitReleaseTerms(admin,[profitId]);
      assert.deepEqual(receipts.get(Number(priorProfitStages[0].id)),{companyProfitRate:1,totalProfit:10000});
      await admin.query("UPDATE lot_project_accounts SET reservation_date=? WHERE lot_project_account_id=?", [historicalDate,financial.accountId]);
      const historical = await loadProjectPerformance(admin,correctionProject.insertId,historicalDate,historicalDate,{hasProfitAdjustments:true});
      assert.equal(historical.groupPerformance.find(row=>row.id===profitNetwork.insertId).companyProfit,10000);
      const currentProfitReport = await loadProjectPerformance(admin,correctionProject.insertId,historicalDate,reportDate,{hasProfitAdjustments:true});
      assert.equal(currentProfitReport.groupPerformance.find(row=>row.id===profitNetwork.insertId).companyProfit,20000);

      const revisedPlan = ok(await profitAction('preview', { value: '2.5' }));
      const revision = { value: '2.5', fingerprint: revisedPlan.fingerprint, reason: 'Second Company Profit change on the same day.' };
      const revisedApproval = ok(await profitAction('request', revision));
      ok(await approve(revisedApproval.approvalRequestId));
      ok(await profitAction('apply', { ...revision, approvalRequestId: revisedApproval.approvalRequestId }));

      const dashboard = await readDashboard();
      assert.ok(dashboard.stats.totalUnits > 0);
      assert.equal(dashboard.performanceRankings.groupPerformance.find(row => row.id === profitNetwork.insertId).companyProfit, 25000);
      assert.equal(dashboard.stats.companyProfit.gross, beforeProfit.gross + 25000);
      assert.equal(dashboard.stats.companyProfit.released, beforeProfit.released + 2000);
      assert.equal(dashboard.stats.companyProfit.remaining, beforeProfit.remaining + 23000);
      const profitBeforeBothRevisions = await loadProjectPerformance(admin, correctionProject.insertId, historicalDate, historicalDate, { hasProfitAdjustments: true });
      assert.equal(profitBeforeBothRevisions.groupPerformance.find(row => row.id === profitNetwork.insertId).companyProfit, 10000);
      const other = ok(await call(profileHandlers.getLotProjectListingProfile,{params:beforePayment.params}));
      assert.deepEqual(other.listing.commissionAdjustment.companyProfit,[]);

      await sellerQa.test('Commission Comparison reconciles saved Company Profit stages for the original buyer', async () => {
        await admin.query("UPDATE lot_project_accounts SET account_status='cancelled' WHERE lot_project_account_id=?", [financial.accountId]);
        await admin.query(`UPDATE lot_project_commission_releases SET release_status=CASE release_stage
          WHEN '1st Release' THEN 'Released' WHEN '2nd Release' THEN 'Earned on Cancellation'
          WHEN '4th Release' THEN 'On Hold' ELSE 'Forfeited on Cancellation' END WHERE lot_project_commission_id=?`, [commission.id]);
        const data = await readDashboard();
        const stages = new Map((await profitStages()).map(row => [row.release_stage, Number(row.release_amount)]));
        const forfeited = stages.get('3rd Release') + stages.get('Retention');
        assert.deepEqual(data.stats.companyProfit, {
          gross: beforeProfit.gross + 25000,
          released: beforeProfit.released + 2000,
          eligible: beforeProfit.eligible + stages.get('2nd Release'),
          remaining: beforeProfit.remaining + 23000 - forfeited,
          forfeited: beforeProfit.forfeited + forfeited,
        });
      });
    });
  });

  await t.test('verified extra principal uses one receipt and versions the single and combined schedules', async () => {
    const { createLotProjectAccount } = await import('../services/lotProjectAccount.service.js');
    const { getAccountPaymentProgress, loadProjectAccountReportLedger } = await import('../controllers/Lot_Projects/Dashboard/accountReportLedger.js');
    const { getSystemReports } = await import('../controllers/System/reports.controller.js');
    const { getLotProjectListingAccountHistory } = await import('../controllers/Lot_Projects/Accounts/Accounts.controller.js');
    const { getExistingSoaScheduleRows, getListingPayments, getListingForPayment, getListingSoaRows, rebuildListingPaymentAllocationsChronologically } =
      await import('../controllers/Lot_Projects/_shared/lotProject.shared.js');
    const { assertPrincipalChronology, postPrincipalPrepayment, quotePrincipalPrepayment, restorePrincipalPrepayment } =
      await import('../services/principalPrepayment.service.js');
    const [projectRow] = await admin.query(
      "INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('Principal QA','principal-qa','Test','QP')",
    );
    const projectId = projectRow.insertId;
    const effectiveDate = '2025-12-01';
    const round = value => Math.round((value + Number.EPSILON) * 100) / 100;
    for (const combined of [false, true]) {
      const rate = combined ? 0 : 12;
      const monthly = combined ? 10000 : 13346.67;
      const installmentsAlreadyPaid = combined ? 26 : 23;
      const nextInstallmentIndex = combined ? 26 : 24;
      const unit = combined ? 'QP-2' : 'QP-1';
      const insertUnit = code => admin.query(
        `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
           lot_project_listing_area_sqm,lot_project_listing_price_per_sqm,annual_interest_rate,
           lot_project_listing_reservation_fee,lot_project_listing_status,lot_project_listing_sold_substatus)
         VALUES (?,?, 'Inner', 300,2000,?,0,'sold','active')`, [projectId, code, rate],
      );
      const [primary] = await insertUnit(unit);
      const listingId = primary.insertId;
      const params = { listingId, projectSlug: 'principal-qa' };
      const [profile] = await admin.query(
        `INSERT INTO lot_project_client_profiles(lot_project_id,lot_project_listing_id,buyer_full_name,
          soa_selected_tcp,soa_mode_of_payment,soa_reservation_fee,soa_downpayment_percentage,
          soa_downpayment_terms,soa_monthly_terms,soa_starting_date,soa_first_due_date,soa_annual_interest_rate)
         VALUES (?,?,'Principal Test Buyer',600000,'installment',0,0,0,60,'2024-01-01','2024-01-01',?)`,
        [projectId, listingId, rate],
      );
      const { accountId } = await createLotProjectAccount(admin, {
        projectId, listingId, clientProfileId: profile.insertId, buyerName: 'Principal Test Buyer', unitId: unit,
        reservedAt: '2024-01-01',
      });
      if (combined) {
        const [member] = await insertUnit('QP-3');
        const members = [{ id: listingId, unitId: unit, area: 150 }, { id: member.insertId, unitId: 'QP-3', area: 150 }];
        const [group] = await admin.query(
          'INSERT INTO lot_project_listing_combinations(project_id,primary_listing_id,members,created_by) VALUES (?,?,?,?)',
          [projectId, listingId, JSON.stringify(members), actorRow.insertId],
        );
        await admin.query('INSERT INTO lot_project_combination_accounts(account_id,combination_id,documents,reservation_snapshot) VALUES (?,?,?,?)',
          [accountId, group.insertId, '[]', JSON.stringify({ members, primaryListingId: listingId, combinationReference: 'COMB-QA' })]);
        await admin.query('INSERT INTO lot_project_active_combination_members(listing_id,combination_id) VALUES (?,?),(?,?)',
          [listingId, group.insertId, member.insertId, group.insertId]);
      }
      let principal = 600000;
      const originalRows = Array.from({ length: 60 }, (_, index) => {
        const id = index + 1;
        const interest = round(principal * rate / 1200);
        const paidPrincipal = id === 60 ? principal : round(monthly - interest);
        const due = round(paidPrincipal + interest);
        const date = new Date(Date.UTC(2024, index, 1)).toISOString().slice(0, 10);
        const before = principal;
        principal = round(principal - paidPrincipal);
        return [projectId, listingId, profile.insertId, accountId, date, `${id} Monthly Payment`, before, due,
          interest, paidPrincipal, monthly, id <= installmentsAlreadyPaid ? principal : before,
          id <= installmentsAlreadyPaid ? due : 0, id <= installmentsAlreadyPaid ? interest : 0, id <= installmentsAlreadyPaid ? paidPrincipal : 0,
          id <= installmentsAlreadyPaid ? 'Paid' : 'Unpaid', id <= installmentsAlreadyPaid ? date : null, '2024-01-01 01:00:00'];
      });
      await admin.query(`INSERT INTO lot_project_payment_schedules(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,
        lot_project_account_id,due_date,description,beginning_balance,due_amount,interest_amount,principal_amount,
        monthly_amortization_amount,ending_balance,amount_paid,paid_interest_amount,paid_principal_amount,schedule_status,date_paid,created_at)
        VALUES ?`, [originalRows]);
      const readRows = () => getExistingSoaScheduleRows(admin, projectId, listingId, profile.insertId, accountId);
      const start = await readRows();
      for (const schedule of start.slice(0, installmentsAlreadyPaid)) {
        const [payment] = await admin.query(
          `INSERT INTO lot_project_payments(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,
             lot_project_account_id,lot_project_payment_schedule_id,lot_project_payment_type,lot_project_payment_date,lot_project_payment_amount)
           VALUES (?,?,?,?,?,'monthly_amortization',?,?)`,
          [projectId, listingId, profile.insertId, accountId, schedule.lot_project_payment_schedule_id,
            schedule.due_date > effectiveDate ? effectiveDate : schedule.due_date, schedule.due_amount],
        );
        await admin.query('INSERT INTO lot_project_payment_allocations (lot_project_payment_id,lot_project_payment_schedule_id,applied_amount) VALUES (?,?,?)',
          [payment.insertId, schedule.lot_project_payment_schedule_id, schedule.due_amount]);
      }
      const body = { amount: round((combined ? 0 : monthly) + 100000), paymentDate: effectiveDate, paymentType: 'extra_principal', method: 'Cash',
        requestKey: `principal-qa-${unit}` };
      const preview = await call(previewLotProjectListingPayment, { params, body });
      ok(preview);
      assert.equal(preview.principalPayment.appliedToDues, combined ? 0 : monthly);
      assert.equal(preview.principalPayment.appliedToPrincipal, 100000);
      assert.equal(preview.principalPayment.principalAfter, combined ? 240000 : 301834.86);
      assert.equal(preview.principalPayment.remainingPayments, combined ? 24 : 26);
      assert.equal(preview.principalPayment.expectedFinishDate, '2028-02-01');
      const stale = await call(createLotProjectListingPayment, { params, body: { ...body, principalQuoteKey: 'stale' } });
      assert.equal(stale.status, 409);
      assert.equal(stale.code, 'PRINCIPAL_PAYMENT_QUOTE_CHANGED');
      const post = () => call(createLotProjectListingPayment, { params, body: { ...body, principalQuoteKey: preview.principalQuoteKey } });
      const results = await Promise.all([post(), post()]);
      assert.deepEqual(results.map(row => row.status).sort(), [200, 201], JSON.stringify(results));
      const paymentId = results[0].payment_id;
      assert.equal(paymentId, results[1].payment_id);
      const active = await readRows();
      assert.deepEqual(active.slice(0, installmentsAlreadyPaid), start.slice(0, installmentsAlreadyPaid));
      assert.equal(active.length, 50);
      assert.equal(active[23].schedule_status, 'Paid');
      assert.equal(Number(active[23].ending_balance), combined ? 360000 : 401834.86);
      assert.equal(active[nextInstallmentIndex].due_date, combined ? '2026-03-01' : '2026-01-01');
      assert.equal(Number(active[nextInstallmentIndex].interest_amount), combined ? 0 : 3018.35);
      assert.equal(active[nextInstallmentIndex].schedule_status, 'Unpaid');
      assert.equal(Number(active.at(-1).due_amount), combined ? 10000 : 10231.33);
      const [[posted]] = await admin.query('SELECT * FROM lot_project_payments WHERE lot_project_payment_id = ?', [paymentId]);
      const storedRecord = posted.lot_project_payment_principal_json;
      const record = typeof storedRecord === 'string' ? JSON.parse(storedRecord) : storedRecord;
      assert.equal(record.replaced.length, combined ? 34 : 36);
      assert.equal(record.created.length, combined ? 24 : 26);
      assert.deepEqual(record.preserved, combined ? start.slice(24, 26).map(row => row.lot_project_payment_schedule_id) : []);
      const [[retired]] = await admin.query(
        'SELECT COUNT(*) AS count FROM lot_project_payment_schedules WHERE lot_project_account_id = ? AND principal_prepayment_retired = 1 AND schedule_status = ?',
        [accountId, 'Cancelled'],
      );
      assert.equal(retired.count, combined ? 34 : 36);
      const receipts = await getListingPayments(admin, projectId, listingId, profile.insertId, accountId);
      assert.deepEqual(receipts.find(row => row.paymentId === paymentId).principalPayment, preview.principalPayment);
      const postedProfile = ok(await call(profileHandlers.getLotProjectListingProfile, { params }));
      const entry = postedProfile.soaRows.find(row => row.scheduleType === 'extra_principal');
      assert.equal(entry.datePaid, effectiveDate);
      assert.equal(entry.referenceId, results[0].reference_id);
      assert.equal(entry.amountPaid, 100000);
      assert.equal(entry.appliedToDues, combined ? 0 : monthly);
      assert.equal(entry.remainingDue, 0);
      assert.equal(entry.endingBalance, preview.principalPayment.principalAfter);
      assert.equal(postedProfile.soaRows.filter(row => row.scheduleType === 'extra_principal').length, 1);
      assert.equal(postedProfile.soaRows.at(-1).endingBalance, preview.principalPayment.principalAfter);
      assert.equal(postedProfile.listing.balanceAmount, preview.principalPayment.principalAfter);
      assert.equal(postedProfile.financialSnapshot.receivable.remainingLotPrincipal, preview.principalPayment.principalAfter);
      assert.equal(postedProfile.financialSnapshot.receivable.remainingMonthlyPayments, combined ? 24 : 26);
      assert.equal(postedProfile.financialSnapshot.receivable.expectedFinishDate, '2028-02-01');
      assert.equal(postedProfile.financialSnapshot.cash.verifiedCollections, round(monthly * (combined ? 26 : 24) + 100000));
      assert.deepEqual(await readRows(), active);
      const ledger = await loadProjectAccountReportLedger(admin, projectId, effectiveDate, { clientProfileId: profile.insertId });
      assert.equal(getAccountPaymentProgress(ledger.accounts[0], ledger.payments, effectiveDate).principalPaid, round(600000 - preview.principalPayment.principalAfter));
      assert.equal(getAccountPaymentProgress(ledger.accounts[0], ledger.payments, effectiveDate).verifiedCash, round(monthly * (combined ? 26 : 24) + 100000));
      const report = ok(await call(getSystemReports, { query: { projectId, from: '2024-01-01', to: effectiveDate } }));
      const reportedPayments = report.payments.filter(row => row.id === paymentId);
      assert.equal(reportedPayments.length, 1);
      assert.equal(reportedPayments[0].amount, body.amount);
      assert.equal(reportedPayments[0].principalPayment.appliedToPrincipal, 100000);
      const reportAccount = report.outstandingAccounts.find(row => row.accountReference === postedProfile.account.accountReference);
      assert.equal(reportAccount.outstanding, preview.principalPayment.principalAfter);
      const history = ok(await call(getLotProjectListingAccountHistory, { params }));
      assert.equal(history.find(row => row.id === accountId).verifiedPaymentTotal, postedProfile.financialSnapshot.cash.verifiedCollections);
      const listing = await getListingForPayment(admin, { lot_project_id: projectId }, String(listingId));

      await admin.beginTransaction();
      try {
        await admin.query("UPDATE lot_project_payments SET lot_project_payment_status = 'Pending' WHERE lot_project_payment_id = ?", [paymentId]);
        await assert.rejects(postPrincipalPrepayment(admin, listing, paymentId, 'fixture', { summary: preview.principalPayment }), /Only a verified payment/);
        await admin.query("UPDATE lot_project_payments SET lot_project_payment_status = 'Rejected' WHERE lot_project_payment_id = ?", [paymentId]);
        await assert.rejects(postPrincipalPrepayment(admin, listing, paymentId, 'fixture', { summary: preview.principalPayment }), /Only a verified payment/);
        await restorePrincipalPrepayment(admin, listing, posted);
        await admin.query("UPDATE lot_project_payments SET lot_project_payment_status = 'Cancelled' WHERE lot_project_payment_id = ?", [paymentId]);
        assert.deepEqual((await readRows()).map(row => row.lot_project_payment_schedule_id), start.map(row => row.lot_project_payment_schedule_id));
        await rebuildListingPaymentAllocationsChronologically(admin, listing, { finalAsOfDate: effectiveDate });
        assert.equal((await readRows()).length, 60);
      } finally {
        await admin.rollback();
      }

      const scheduled = { paymentDate: active[nextInstallmentIndex].due_date, amount: monthly, paymentType: 'Monthly', method: 'Cash',
        soaRowId: active[nextInstallmentIndex].lot_project_payment_schedule_id, requestKey: `following-principal-qa-${unit}` };
      ok(await call(createLotProjectListingPayment, { params, body: scheduled }), 201);
      const after = await readRows();
      const paidEntries = rows => rows.slice(0, installmentsAlreadyPaid)
        .map(({ updated_at, penalty_calculated_through, ...row }) => row);
      assert.deepEqual(paidEntries(after), paidEntries(start));
      assert.equal(after[nextInstallmentIndex].schedule_status, 'Paid');
      assert.ok(['Overdue', 'Unpaid'].includes(after[nextInstallmentIndex + 1].schedule_status));
      assert.equal(Number(after[nextInstallmentIndex].interest_amount), combined ? 0 : 3018.35);
      assert.equal(Number(after[nextInstallmentIndex].ending_balance), combined ? 230000 : 291506.54);
      await assert.rejects(assertPrincipalChronology(admin, listing, effectiveDate, paymentId), { code: 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED' });
      const backdated = await call(previewLotProjectListingPayment, { params, body });
      assert.equal(backdated.status, 409);
      assert.equal(backdated.code, 'PRINCIPAL_PAYMENT_CORRECTION_REQUIRED');
      const payoff = await call(previewLotProjectListingPayment, {
        params, body: { paymentDate: scheduled.paymentDate, paymentType: 'Full Payment' },
      });
      ok(payoff);
      assert.equal(payoff.fullSummary.reviewRequired, false);
      assert.equal(payoff.fullSummary.principalOutstanding, combined ? 230000 : 291506.54);
      const secondExtra = await call(previewLotProjectListingPayment, {
        params, body: { ...body, paymentDate: scheduled.paymentDate, amount: 100000 },
      });
      ok(secondExtra);
      assert.equal(secondExtra.principalPayment.unpaidDues, 0);
      assert.equal(secondExtra.principalPayment.principalAfter, combined ? 130000 : 191506.54);
      assert.equal(secondExtra.principalPayment.originalMaturityDate, '2028-12-01');
      assert.equal(secondExtra.principalPayment.regularMonthlyPayment, monthly);
      const excess = await call(createLotProjectListingPayment, {
        params, body: { ...body, paymentDate: scheduled.paymentDate, amount: 500000, requestKey: `principal-payoff-qa-${unit}` },
      });
      assert.equal(excess.status, 409);
      assert.equal(excess.code, 'FULL_PAYMENT_REQUIRED');
      const revisedProfile = ok(await call(profileHandlers.getLotProjectListingProfile, { params }));
      assert.equal(revisedProfile.financialSnapshot.receivable.remainingLotPrincipal, payoff.fullSummary.principalOutstanding);
      const secondPost = await call(createLotProjectListingPayment, {
        params, body: { ...body, paymentDate: scheduled.paymentDate, amount: 100000, requestKey: `second-principal-qa-${unit}`,
          principalQuoteKey: secondExtra.principalQuoteKey },
      });
      ok(secondPost, 201);
      const secondProfile = ok(await call(profileHandlers.getLotProjectListingProfile, { params }));
      assert.deepEqual(secondProfile.soaRows.filter(row => row.scheduleType === 'extra_principal').map(row => row.endingBalance),
        [preview.principalPayment.principalAfter, secondExtra.principalPayment.principalAfter]);
      assert.equal(secondProfile.financialSnapshot.receivable.remainingLotPrincipal, secondExtra.principalPayment.principalAfter);

      const [[latestReceipt]] = await admin.query('SELECT * FROM lot_project_payments WHERE lot_project_payment_id = ?', [secondPost.payment_id]);
      const [[buyerTerms]] = await admin.query('SELECT * FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ?', [profile.insertId]);
      const readStatement = async (readOnly = false) => getListingSoaRows(admin, projectId, listingId, { ...listing, ...buyerTerms },
        await getListingPayments(admin, projectId, listingId, profile.insertId, accountId), { accountId, readOnly });
      await admin.beginTransaction();
      try {
        await restorePrincipalPrepayment(admin, listing, latestReceipt);
        await admin.query('UPDATE lot_project_payments SET lot_project_payment_amount = 120000 WHERE lot_project_payment_id = ?', [secondPost.payment_id]);
        const edit = await quotePrincipalPrepayment(admin, listing, scheduled.paymentDate, 120000, { paymentId: secondPost.payment_id });
        await postPrincipalPrepayment(admin, listing, secondPost.payment_id, latestReceipt.lot_project_payment_reference_id, edit);
        const editedStatement = await readStatement();
        assert.deepEqual(editedStatement.filter(row => row.scheduleType === 'extra_principal').map(row => row.amountPaid), [100000, 120000]);
        assert.equal(editedStatement.at(-1).endingBalance, secondExtra.principalPayment.principalAfter - 20000);
      } finally {
        await admin.rollback();
      }

      await admin.beginTransaction();
      try {
        await restorePrincipalPrepayment(admin, listing, latestReceipt);
        await admin.query("UPDATE lot_project_payments SET lot_project_payment_status = 'Cancelled' WHERE lot_project_payment_id = ?", [secondPost.payment_id]);
        const voidedStatement = await readStatement();
        assert.equal(voidedStatement.filter(row => row.scheduleType === 'extra_principal').length, 1);
        assert.equal(voidedStatement.at(-1).endingBalance, payoff.fullSummary.principalOutstanding);
      } finally {
        await admin.rollback();
      }

      await admin.query("UPDATE lot_project_accounts SET account_status = 'cancelled' WHERE lot_project_account_id = ?", [accountId]);
      await admin.query('UPDATE lot_project_listings SET current_account_id = NULL WHERE lot_project_listing_id = ?', [listingId]);
      const historicalStatement = ok(await call(profileHandlers.getLotProjectListingProfile, { params: { ...params, accountId } }));
      assert.equal(historicalStatement.readOnly, true);
      assert.equal(historicalStatement.account.id, accountId);
      assert.equal(historicalStatement.soaRows.filter(row => row.scheduleType === 'extra_principal').length, 2);
      assert.equal(historicalStatement.financialSnapshot.receivable.remainingLotPrincipal, secondExtra.principalPayment.principalAfter);
    }
  });

  await t.test('package correction preserves posted allocations and rolls back the whole transfer on failure', async () => {
    const { previewReservationCorrection, correctReservationUnit, getReservationCorrectionOptions } =
      await import('../controllers/Lot_Projects/ListingProfile/ReservationCorrection.controller.js');
    const { getLotProjectDashboard } = await import('../controllers/Lot_Projects/Dashboard/Dashboard.controller.js');
    const { getSalesAnalytics } = await import('../controllers/Lot_Projects/Dashboard/SalesAnalytics.controller.js');
    const projectSlug = 'qa-package-correction';
    const [correctionProject] = await admin.query(`INSERT INTO lot_projects
      (lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Package Correction',?,'Test','QPC')`, [projectSlug]);
    const projectId = correctionProject.insertId;
    await admin.query(`INSERT INTO seller_group_lot_project_rates
      (seller_group_id,lot_project_id,commission_structure_type,seller_group_pool_rate) VALUES (?,?,'external',8)`, [group.insertId, projectId]);
    const createUnit = async (ordinal) => (await admin.query(`INSERT INTO lot_project_listings
      (lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,lot_project_listing_classification,lot_project_listing_area_sqm,
       lot_project_listing_price_per_sqm,lot_project_listing_installment_price_per_sqm,lot_project_listing_cash_price_per_sqm,lot_project_listing_reservation_fee)
      VALUES (?,?,'Inner','Residential',100,2000,2000,1800,50000)`, [projectId, `QPC-${ordinal}`]))[0].insertId;
    const createPackage = async (ordinals) => {
      const listingIds = await Promise.all(ordinals.map(createUnit));
      const selection = ok(await call(listingHandlers.previewListingCombination, { params: { projectSlug }, body: { listingIds } }));
      return ok(await call(listingHandlers.createListingCombination, { params: { projectSlug }, body: { listingIds, previewVersion: selection.previewVersion } }), 201);
    };
    const source = await createPackage([1, 2]);
    const destination = await createPackage([3, 4]);
    const standAlone = await createUnit(5);
    const [salesHead] = await admin.query(`INSERT INTO users(first_name,last_name,email,password_hash,role)
      VALUES ('QA','Package Head','package-head@qa.invalid','synthetic','sales_head')`);
    const actor = { id: salesHead.insertId, role: 'sales_head' };
    const params = { projectSlug, listingId: source.primaryListingId };
    const reserveResult = await call(reserveLotProjectListing, { params, body: {
      ...body, combinationId: source.id, combinationMemberVersion: source.memberVersion,
      clientProfile: { ...body.clientProfile, buyerLastName: 'Package Correction' },
    } });
    ok(reserveResult, 201);
    const accountId = reserveResult.account_id;
    const [[fee]] = await admin.query(`SELECT lot_project_payment_schedule_id, due_amount FROM lot_project_payment_schedules
      WHERE lot_project_account_id = ? ORDER BY lot_project_payment_schedule_id LIMIT 1`, [accountId]);
    ok(await call(createLotProjectListingPayment, { params, body: {
      amount: Number(fee.due_amount), paymentType: 'reservation', method: 'Cash',
      soaRowId: fee.lot_project_payment_schedule_id, requestKey: 'qa-package-correction-reservation-payment',
    } }), 201);
    const fetchRecords = async () => ({
      schedules: (await admin.query(`SELECT lot_project_payment_schedule_id, due_amount, amount_paid, schedule_status
        FROM lot_project_payment_schedules WHERE lot_project_account_id=? ORDER BY lot_project_payment_schedule_id`, [accountId]))[0],
      payments: (await admin.query(`SELECT lot_project_payment_id, lot_project_payment_reference_id, lot_project_payment_amount
        FROM lot_project_payments WHERE lot_project_account_id=? ORDER BY lot_project_payment_id`, [accountId]))[0],
      allocations: (await admin.query(`SELECT allocation.lot_project_payment_schedule_id, allocation.applied_amount
        FROM lot_project_payment_allocations allocation JOIN lot_project_payments payment USING (lot_project_payment_id)
        WHERE payment.lot_project_account_id=? ORDER BY allocation.lot_project_payment_allocation_id`, [accountId]))[0],
    });
    const before = await fetchRecords();
    assert.equal(before.payments.length, 1);
    assert.ok(before.allocations.length > 0);
    const { provisionNetworkCompanyProfit } = await import('../services/networkCompanyProfit.service.js');
    const [profitNetwork] = await admin.query("INSERT INTO seller_groups(seller_group_name,seller_group_type) VALUES ('QA Package Profit','in_house')");
    const profitId = await provisionNetworkCompanyProfit(admin, {
      projectId, listingId: source.primaryListingId, clientProfileId: reserveResult.client_profile_id,
      networkId: profitNetwork.insertId, commissionBase: 400000, companyProfitRate: 1,
    });
    assert.ok(profitId);
    await admin.query("UPDATE lot_project_network_profit_releases SET release_status='Released' WHERE profit_account_id=? AND release_stage='1st Release'", [profitId]);
    const blocked = ok(await call(getReservationCorrectionOptions, { actor, params }));
    assert.match(blocked.hardBlockers.join(' '), /Company Profit has already been released/);
    await admin.query("UPDATE lot_project_network_profit_releases SET release_status='Pending' WHERE profit_account_id=?", [profitId]);
    const options = ok(await call(getReservationCorrectionOptions, { actor, params }));
    assert.deepEqual(options.destinations.map(row => row.id), [destination.primaryListingId]);
    assert.equal((await call(previewReservationCorrection, { actor, params, body: { destinationListingId: standAlone } })).status, 409);
    const preview = ok(await call(previewReservationCorrection, { actor, params, body: { destinationListingId: destination.primaryListingId } }));
    assert.equal(preview.correctionMode, 'controlled');
    assert.deepEqual(preview.before.packageUnitIds, ['QPC-1', 'QPC-2']);
    assert.deepEqual(preview.after.packageUnitIds, ['QPC-3', 'QPC-4']);
    const payload = {
      destinationListingId: destination.primaryListingId, reason: 'The team selected the wrong package.',
      packageVersions: { source: preview.before.packageVersion, destination: preview.after.packageVersion },
    };
    assert.equal((await call(correctReservationUnit, { actor, params, body: { ...payload, packageVersions: null } })).status, 409);
    const apply = () => call(correctReservationUnit, { actor, params, body: payload });
    await admin.query(`CREATE TRIGGER qa_reject_package_transfer BEFORE UPDATE ON lot_project_combination_accounts
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic package correction failure'`);
    try {
      assert.equal((await apply()).status, 500);
      const [[origin]] = await admin.query('SELECT lot_project_listing_id FROM lot_project_accounts WHERE lot_project_account_id=?', [accountId]);
      assert.equal(origin.lot_project_listing_id, source.primaryListingId);
      assert.deepEqual(await fetchRecords(), before);
    } finally {
      await admin.query('DROP TRIGGER qa_reject_package_transfer');
    }
    const corrected = ok(await apply());
    assert.equal(corrected.accountId, accountId);
    assert.equal(corrected.workflow.status, 'pending_auditor_review');
    assert.deepEqual(await fetchRecords(), before);
    const [[mapping]] = await admin.query('SELECT combination_id, reservation_snapshot FROM lot_project_combination_accounts WHERE account_id=?', [accountId]);
    assert.equal(mapping.combination_id, destination.id);
    assert.deepEqual(mapping.reservation_snapshot.members.map(member => member.unitId), ['QPC-3', 'QPC-4']);
    const [inventory] = await admin.query('SELECT lot_project_listing_status FROM lot_project_listings WHERE lot_project_id=? ORDER BY lot_project_listing_unit_id', [projectId]);
    assert.deepEqual(inventory.map(row => row.lot_project_listing_status), ['available', 'available', 'sold', 'sold', 'available']);
    const dashboard = ok(await call(getLotProjectDashboard, { params: { projectSlug }, query: { range: 'this_month' } }));
    assert.deepEqual(dashboard.stats.inventoryCashValue, { available: 540000, hold: 0, sold: 360000, pendingCancellation: 0, listed: 900000 });
    const report = ok(await call(getSalesAnalytics, { params: { projectSlug }, query: { range: 'this_month' } }));
    assert.equal(report.modes.installment.net, 400000);
    assert.equal(report.modes.installment.transactions, 1);
    assert.equal(report.modes.installment.units, 2);
  });
});
