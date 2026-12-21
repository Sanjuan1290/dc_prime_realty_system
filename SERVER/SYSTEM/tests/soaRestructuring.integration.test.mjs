import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import mysql from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { PERMISSIONS, roleHasPermission } from '../config/permissions.js';
import { getStaticRolePolicy } from '../config/rolePolicies.js';
import { roleHasPermission as clientHasPermission } from '../../../CLIENT/SYSTEM/src/config/permissions.js';

test('default and customized SOA permissions match across the client and server', () => {
  const keys = [
    PERMISSIONS.SOA_RESTRUCTURING_HISTORY, PERMISSIONS.SOA_RESTRUCTURING_REQUEST,
    PERMISSIONS.SOA_RESTRUCTURING_APPROVE, PERMISSIONS.SOA_RESTRUCTURING_AUTHORIZE,
    PERMISSIONS.SOA_RESTRUCTURING_APPLY, PERMISSIONS.SOA_RESTRUCTURING_AUDIT,
  ];
  const defaults = {
    super_admin: [true, true, false, true, true, false],
    system_admin: [true, true, false, true, true, false],
    accounting_head: [true, false, true, false, false, false],
    accounting_staff: [false, false, false, false, false, false],
    auditor: [true, false, false, false, false, true],
    sales_head: [true, false, false, false, false, false],
  };
  const customized = {
    ...defaults,
    accounting_head: [true, true, false, false, false, false],
    accounting_staff: [true, true, false, false, false, false],
    auditor: [true, false, false, false, false, false],
  };
  for (const [role, expected] of Object.entries(defaults)) {
    const standard = { role, permissions: getStaticRolePolicy(role).recommended };
    const custom = { role, permissions: keys.filter((key) => {
      if (role === 'accounting_head') return key !== PERMISSIONS.SOA_RESTRUCTURING_APPROVE;
      if (role === 'auditor') return key !== PERMISSIONS.SOA_RESTRUCTURING_AUDIT;
      return true;
    }) };
    for (const check of [roleHasPermission, clientHasPermission]) {
      assert.deepEqual(keys.map((key) => check(standard, key)), expected, `${role} default`);
      assert.deepEqual(keys.map((key) => check(custom, key)), customized[role], `${role} customized`);
    }
  }
});

const port = 33462;
const integration = process.env.QA_SOA_RESTRUCTURING_MYSQL_PORT === String(port) ? test : test.skip;

integration('SOA Restructuring preserves the buyer ledger and applies governance atomically', { timeout: 90000 }, async (t) => {
  const database = 'dc_prime_soa_restructuring_qa';
  const username = 'qa_soa_restructuring';
  const password = randomBytes(24).toString('hex');
  const admin = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', multipleStatements: true, dateStrings: true });
  const [[instance]] = await admin.query('SELECT @@port AS port,@@datadir AS directory');
  assert.equal(instance.port, port);
  assert.equal(resolve(instance.directory).toLowerCase(),
    resolve(fileURLToPath(new URL('../../../QA_REPORTS/.runtime/soa-restructuring-mysql/', import.meta.url))).toLowerCase());
  assert.equal((await admin.query('SHOW DATABASES LIKE ?', [database]))[0].length, 0);
  let activePool;
  let userCreated = false;
  let databaseCreated = false;
  const nativeFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = nativeFetch;
    await activePool?.end();
    if (userCreated) await admin.query("DROP USER 'qa_soa_restructuring'@'127.0.0.1'");
    if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
    await admin.end();
  });
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  const schema = await readFile(new URL('../../../DATABASES/FRESH_START/01_REALTY_SCHEMA_ONLY_105_TABLES.sql', import.meta.url), 'utf8');
  await admin.query(schema.replace(/^CREATE DATABASE.*;\r?\n/m, '').replaceAll('dc_prime_realty_system_db', database));
  await admin.query('SET NAMES utf8mb4');
  for (const migration of [
    '20261122_review_center_batches.sql', '20261209_review_center_priorities.sql', '20261212_combined_listings.sql',
    '20261221_soa_restructuring.sql', '20261221_soa_restructuring.sql',
  ]) await admin.query(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
  await admin.query("CREATE USER 'qa_soa_restructuring'@'127.0.0.1' IDENTIFIED BY ?", [password]);
  userCreated = true;
  await admin.query(`GRANT ALL ON ${database}.* TO '${username}'@'127.0.0.1'`);
  Object.assign(process.env, { TIDB_HOST: '127.0.0.1', TIDB_PORT: String(port), TIDB_USERNAME: username,
    TIDB_PASSWORD: password, TIDB_DATABASE: database, TIDB_SSL: 'false', RESEND_API_KEY: 'qa', EMAIL_FROM: 'qa@example.invalid' });
  activePool = (await import('../db/connect.js')).db;
  const shared = await import('../controllers/Lot_Projects/_shared/lotProject.shared.js');
  const api = await import('../controllers/Lot_Projects/ListingProfile/SoaRestructuring.controller.js');
  const workflow = await import('../controllers/System/workflow.controller.js');
  const { createLotProjectListingPayment, updateLotProjectListingSoaTerms } = await import('../controllers/Lot_Projects/ListingProfile/PaymentsSOA.controller.js');
  const { copyRoleDefaultsToUser, hydrateUserPermissions } = await import('../services/accessControl.service.js');
  const { summarizeSoaFinancials } = await import('../services/accountFinancialSnapshot.service.js');
  let emailCode;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    const text = JSON.parse(options.body).text;
    const matchedCode = text.match(/Your verification code is (\d{6})/);
    if (matchedCode) emailCode = matchedCode[1];
    return new Response(JSON.stringify({ id: 'synthetic-message' }), { status: 200 });
  };

  const [projectRow] = await admin.query("INSERT INTO lot_projects(lot_project_name,lot_project_slug,lot_project_location,lot_project_location_code) VALUES ('QA Restructuring','qa-soa','Test','QA')");
  const projectId = projectRow.insertId;
  const makeActor = async (role, name, scopes = [projectId], additional = []) => {
    const email = `${name}@qa.invalid`;
    const [result] = await admin.query(
      "INSERT INTO users(first_name,last_name,email,password_hash,role,all_projects_access) VALUES (?, 'QA', ?, 'unused', ?, 0)", [name, email, role],
    );
    const id = result.insertId;
    await copyRoleDefaultsToUser(admin, { userId: id, role });
    for (const scope of scopes) await admin.query('INSERT INTO user_project_access(user_id,lot_project_id) VALUES (?,?)', [id, scope]);
    for (const key of additional) await admin.query('INSERT IGNORE INTO user_permissions(user_id,permission_key) VALUES (?,?)', [id, key]);
    return hydrateUserPermissions({ id, role, email }, admin);
  };
  const owner = await makeActor('super_admin', 'owner');
  const systemAdmin = await makeActor('system_admin', 'sysadmin');
  const head = await makeActor('accounting_head', 'head', [projectId], [PERMISSIONS.SOA_RESTRUCTURING_REQUEST]);
  const staff = await makeActor('accounting_staff', 'staff', [projectId], [PERMISSIONS.SOA_RESTRUCTURING_REQUEST]);
  const defaultStaff = await makeActor('accounting_staff', 'default-staff');
  const defaultHead = await makeActor('accounting_head', 'default-head');
  const auditor = await makeActor('auditor', 'auditor');
  const wrongDepartment = await makeActor('sales_head', 'sales', [projectId], [
    PERMISSIONS.SOA_RESTRUCTURING_APPROVE, PERMISSIONS.SOA_RESTRUCTURING_REQUEST,
  ]);
  const outside = await makeActor('accounting_head', 'outside', [], [PERMISSIONS.SOA_RESTRUCTURING_REQUEST]);
  const noApprover = { ...head, permissions: head.permissions.filter((key) => key !== PERMISSIONS.SOA_RESTRUCTURING_APPROVE) };
  const noAudit = { ...auditor, permissions: auditor.permissions.filter((key) => key !== PERMISSIONS.SOA_RESTRUCTURING_AUDIT) };

  let sequence = 0;
  const today = shared.todayDateOnly();
  const future = shared.addMonthsToDate(today, 2);
  const makeAccount = async ({ price = 720000, monthlyTerms = 60, rate = 0, reservation = 0,
    dpTerms = 0, dpPercent = 0, due = future, penalty = false, combined = false } = {}) => {
    const unit = `QA-${++sequence}`;
    const [listing] = await admin.query(
      `INSERT INTO lot_project_listings(lot_project_id,lot_project_listing_unit_id,lot_project_listing_unit_type,
       lot_project_listing_tcp,lot_project_listing_status,lot_project_listing_sold_substatus,annual_interest_rate)
       VALUES (?,?,'Inner',?,'sold','active',?)`, [projectId, unit, price, rate],
    );
    const listingId = listing.insertId;
    const [profile] = await admin.query(
      `INSERT INTO lot_project_client_profiles(lot_project_id,lot_project_listing_id,buyer_full_name,soa_selected_tcp,
       soa_reservation_fee,soa_downpayment_percentage,soa_downpayment_terms,soa_monthly_terms,soa_annual_interest_rate,
       soa_starting_date,soa_first_due_date,soa_penalty_calculation_method,soa_penalty_rate_percent)
       VALUES (?,?,'QA Buyer',?,?,?,?,?,?,?,?,?,0.05)`,
      [projectId, listingId, price, reservation, dpPercent, dpTerms, monthlyTerms, rate, today, due, penalty ? 'daily' : 'none'],
    );
    const profileId = profile.insertId;
    const [account] = await admin.query(
      `INSERT INTO lot_project_accounts(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,account_reference,unit_id_snapshot)
       VALUES (?,?,?,?,?)`, [projectId, listingId, profileId, `ACCT-${unit}`, unit],
    );
    const accountId = account.insertId;
    await admin.query('UPDATE lot_project_listings SET current_account_id=? WHERE lot_project_listing_id=?', [accountId, listingId]);
    if (combined) {
      const members = [{ id: listingId, unitId: unit, area: 100 }, { id: listingId + 10000, unitId: 'QA-99', area: 120 }];
      const [group] = await admin.query('INSERT INTO lot_project_listing_combinations(project_id,primary_listing_id,members,created_by) VALUES (?,?,?,?)',
        [projectId, listingId, JSON.stringify(members), owner.id]);
      await admin.query("INSERT INTO lot_project_combination_accounts(account_id,combination_id,documents,reservation_snapshot) VALUES (?,?,'[]','{}')", [accountId, group.insertId]);
    }
    const listingKeys = { lot_project_id: projectId, lot_project_listing_id: listingId,
      lot_project_client_profile_id: profileId, lot_project_account_id: accountId };
    const terms = shared.getComputedSoaTerms({
      soa_selected_tcp: price, soa_reservation_fee: reservation, soa_downpayment_percentage: dpPercent,
      soa_downpayment_terms: dpTerms, soa_monthly_terms: monthlyTerms, soa_annual_interest_rate: rate, soa_starting_date: today, soa_first_due_date: due,
    });
    const schedules = shared.recomputeComputedSoaBalances(shared.createComputedSoaRows(terms), terms);
    const ids = [];
    for (const row of schedules) {
      const [result] = await admin.query(
        `INSERT INTO lot_project_payment_schedules(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,lot_project_account_id,
         due_date,description,due_amount,interest_amount,principal_amount,monthly_amortization_amount,schedule_status,beginning_balance,ending_balance,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'2025-01-01 10:00:00')`,
        [projectId, listingId, profileId, accountId, row.dueDate, row.description, row.dueAmount, row.interest,
          row.principalAmount, row.monthlyAmortizationAmount, row.status, row.beginningBalance, row.endingBalance],
      );
      ids.push({ ...row, scheduleId: result.insertId });
    }
    return { listingId, profileId, accountId, listingKeys, ids };
  };

  const pay = async (fixture, row, principal, { type = 'monthly_amortization', interest = 0, date = today } = {}) => {
    const amount = principal + interest;
    const reference = `QA-PAY-${++sequence}`;
    const [result] = await admin.query(
      `INSERT INTO lot_project_payments(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,lot_project_account_id,
       lot_project_payment_schedule_id,lot_project_payment_type,lot_project_payment_amount,lot_project_payment_date,lot_project_payment_reference_id)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [projectId, fixture.listingId, fixture.profileId, fixture.accountId, row.scheduleId, type, amount, date, reference],
    );
    await admin.query('INSERT INTO lot_project_payment_allocations(lot_project_payment_id,lot_project_payment_schedule_id,applied_amount) VALUES (?,?,?)',
      [result.insertId, row.scheduleId, amount]);
    await admin.query(`UPDATE lot_project_payment_schedules SET amount_paid=?,paid_principal_amount=?,paid_interest_amount=?,
      date_paid=?,reference_id=?,schedule_status=? WHERE lot_project_payment_schedule_id=?`,
      [amount, principal, interest, date, reference, amount >= row.dueAmount ? 'Paid' : 'Partial', row.scheduleId]);
  };
  const call = async (handler, actor, fixture, body = {}, params = {}, query = {}) => {
    const request = { params: { projectSlug: 'qa-soa', listingId: String(fixture.listingId), ...params },
      authUser: actor, body, query, headers: { authorization: `Bearer ${jwt.sign({ id: actor.id, authVersion: 0 }, process.env.JWT_SECRET)}` },
      socket: { remoteAddress: '127.0.0.1' } };
    const response = { code: 200, payload: null, status(value) { this.code = value; return this; },
      json(value) { this.payload = value; return this; } };
    await handler(request, response);
    return response;
  };
  const expect = (response, code) => {
    assert.equal(response.code, code, JSON.stringify(response.payload));
    return response.payload.data;
  };
  const proposal = (terms, options = {}) => ({ monthlyTotal: terms, requestedDownpaymentRemaining: 0,
    nextDueDate: shared.addMonthsToDate(today, 15), reason: 'Buyer signed revised installment terms.',
    buyerConsent: 'Signed addendum QA-123', ...options });
  const previewAndSubmit = async (fixture, actor, inputs) => {
    const preview = expect(await call(api.previewSoaRestructuring, actor, fixture, inputs), 200);
    const response = await call(api.requestSoaRestructuring, actor, fixture, { proposal: preview.proposal, token: preview.token });
    return { preview, request: expect(response, 200) };
  };
  const issue = async (fixture, request, actor = owner) =>
    expect(await call(api.sendSoaRestructuringCode, actor, fixture, { requestId: request.requestId }), 200);
  const apply = (fixture, request, verification, actor = owner) => call(api.applySoaRestructuring, actor, fixture,
    { requestId: request.requestId, verificationId: verification.verificationId, code: emailCode });

  await t.test('60 to 36 months retains 12 paid rows and applies a High-priority Auditor review', async () => {
    const fixture = await makeAccount();
    for (const [index, row] of fixture.ids.slice(0, 12).entries()) {
      await pay(fixture, row, 12000, { type: index ? 'advance_payment' : 'monthly_amortization' });
    }
    const [sellerUser] = await admin.query(
      "INSERT INTO users(first_name,last_name,email,password_hash,role) VALUES ('QA','Seller','qa-seller@example.invalid','unused','sales_agent')",
    );
    const [seller] = await admin.query('INSERT INTO accredited_sellers(user_id) VALUES (?)', [sellerUser.insertId]);
    const [commission] = await admin.query(
      `INSERT INTO lot_project_commissions(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,lot_project_account_id,
       accredited_seller_id,commission_role,commission_seller_type,commission_base_amount,gross_commission_amount,released_commission_amount)
       VALUES (?,?,?,?,?,'sales_agent','main_seller',720000,30000,6000)`,
      [projectId, fixture.listingId, fixture.profileId, fixture.accountId, seller.insertId],
    );
    await admin.query(`INSERT INTO lot_project_commission_releases(lot_project_commission_id,release_stage,release_status,
      release_trigger_percent,net_release_amount,actual_release_date)
      VALUES (?,'1st Release','Released',10,6000,?), (?,'2nd Release','Pending',20,6000,NULL)`,
    [commission.insertId, today, commission.insertId]);
    const getReleases = async () => (await admin.query('SELECT * FROM lot_project_commission_releases WHERE lot_project_commission_id=? ORDER BY lot_project_commission_release_id', [commission.insertId]))[0];
    const originalReleased = (await getReleases())[0];
    const paymentQuery = 'SELECT * FROM lot_project_payments WHERE lot_project_account_id=? ORDER BY lot_project_payment_id';
    const allocationQuery = `SELECT a.* FROM lot_project_payment_allocations a JOIN lot_project_payments p
      ON p.lot_project_payment_id=a.lot_project_payment_id WHERE p.lot_project_account_id=? ORDER BY a.lot_project_payment_allocation_id`;
    const paidQuery = "SELECT * FROM lot_project_payment_schedules WHERE lot_project_account_id=? AND amount_paid>0 ORDER BY lot_project_payment_schedule_id";
    const snapshot = async () => Promise.all([paymentQuery, allocationQuery, paidQuery].map(async (sql) => (await admin.query(sql, [fixture.accountId]))[0]));
    const original = await snapshot();
    const preview = expect(await call(api.previewSoaRestructuring, staff, fixture, proposal(36)), 200);
    const submission = { proposal: preview.proposal, token: preview.token };
    const submitted = await Promise.all([
      call(api.requestSoaRestructuring, staff, fixture, submission),
      call(api.requestSoaRestructuring, staff, fixture, submission),
    ]);
    const [request, duplicate] = submitted.map((response) => expect(response, 200));
    assert.equal(request.status, 'pending');
    assert.equal(preview.review.before.monthlyTotal, 60);
    assert.equal(preview.review.after.completedMonthly, 12);
    assert.equal(preview.review.after.outstandingPrincipal, 576000);
    assert.equal(preview.review.after.monthlyRemaining, 24);
    assert.equal(preview.review.after.monthlyPayment, 24000);
    assert.equal(duplicate.requestId, request.requestId);
    assert.equal([request, duplicate].filter((item) => item.reused).length, 1);
    expect(await call(api.sendSoaRestructuringCode, owner, fixture, { requestId: request.requestId }), 409);
    expect(await call(workflow.reviewProtectedChangeRequest, noApprover, fixture, { decision: 'approve' }, { requestId: request.requestId }), 403);
    expect(await call(workflow.reviewProtectedChangeRequest, outside, fixture, { decision: 'approve' }, { requestId: request.requestId }), 403);
    expect(await call(workflow.reviewProtectedChangeRequest, defaultHead, fixture, { decision: 'approve' }, { requestId: request.requestId }), 200);
    const expired = await issue(fixture, request);
    await admin.query('UPDATE destructive_action_verifications SET expires_at=DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE destructive_action_verification_id=?', [expired.verificationId]);
    expect(await apply(fixture, request, expired), 400);
    const verification = await issue(fixture, request, systemAdmin);
    expect(await apply(fixture, request, verification, owner), 400);
    const applied = expect(await apply(fixture, request, verification, systemAdmin), 200);
    assert.deepEqual(await snapshot(), original);
    const [released, unreleased] = await getReleases();
    assert.deepEqual(released, originalReleased);
    assert.equal(unreleased.release_status, 'Eligible');
    expect(await apply(fixture, request, verification, systemAdmin), 409);
    const stored = await shared.getExistingSoaScheduleRows(activePool, projectId, fixture.listingId, fixture.profileId, fixture.accountId);
    assert.equal(stored.length, 36);
    assert.equal(stored.filter((row) => row.soa_replaced_by_version).length, 0);
    const [[saved]] = await admin.query('SELECT * FROM lot_project_client_profiles WHERE lot_project_client_profile_id=?', [fixture.profileId]);
    assert.equal(saved.soa_starting_date, today);
    assert.equal(saved.soa_first_due_date, future);
    assert.equal(saved.soa_monthly_terms, 36);
    const [[audit]] = await admin.query('SELECT * FROM operational_reviews WHERE operational_review_id=?', [applied.reviewId]);
    assert.equal(audit.priority, 'high');
    assert.equal(audit.status, 'pending_auditor_review');
    assert.equal(audit.head_reviewed_by_user_id, defaultHead.id);
    expect(await call(workflow.auditorVerifyReview, noAudit, fixture, {}, { id: applied.reviewId }), 403);
    expect(await call(workflow.auditorVerifyReview, auditor, fixture, {}, { id: applied.reviewId }), 200);
    const history = expect(await call(api.listSoaRestructuringHistory, auditor, fixture), 200);
    assert.equal(history[0].version, 1);
    expect(await call(api.listSoaRestructuringHistory, staff, fixture), 403);
    const view = await shared.getListingSoaRows(activePool, projectId, fixture.listingId, { ...saved, ...fixture.listingKeys }, [], { accountId: fixture.accountId });
    assert.equal(summarizeSoaFinancials({ soaRows: view }).remainingLotPrincipal, 576000);

    const next = stored.find((row) => row.soa_created_in_version);
    expect(await call(createLotProjectListingPayment, systemAdmin, fixture, {
      amount: 24000, paymentDate: today, paymentType: 'monthly_amortization', method: 'Cash',
      soaRowId: next.lot_project_payment_schedule_id, requestKey: 'qa-soa-new-payment-after-revision',
    }), 201);
    const afterPaymentView = await shared.getListingSoaRows(activePool, projectId, fixture.listingId, { ...saved, ...fixture.listingKeys }, [], { accountId: fixture.accountId });
    assert.equal(summarizeSoaFinancials({ soaRows: afterPaymentView }).remainingLotPrincipal, 552000);
    const oldLedger = await snapshot();
    for (let i = 0; i < original.length; i += 1) assert.deepEqual(oldLedger[i].slice(0, 12), original[i]);
    expect(await call(createLotProjectListingPayment, systemAdmin, fixture, {
      amount: 12000, paymentDate: today, paymentType: 'balloon', method: 'Cash',
      requestKey: 'qa-soa-balloon-after-revision',
    }), 201);
    const afterBalloon = await shared.getListingSoaRows(activePool, projectId, fixture.listingId, { ...saved, ...fixture.listingKeys }, [], { accountId: fixture.accountId });
    assert.equal(summarizeSoaFinancials({ soaRows: afterBalloon }).remainingLotPrincipal, 540000);
  });

  await t.test('combined reservation-only account extends downpayment and interest-bearing monthly terms', async () => {
    const fixture = await makeAccount({ price: 450000, monthlyTerms: 12, rate: 7, reservation: 15000, dpTerms: 3, dpPercent: 20, combined: true });
    await pay(fixture, fixture.ids.find((row) => row.scheduleType === 'reservation'), 15000, { type: 'reservation' });
    const { preview, request } = await previewAndSubmit(fixture, owner,
      proposal(18, { requestedDownpaymentRemaining: 5, nextDueDate: shared.addMonthsToDate(today, 3) }));
    assert.match(preview.review.account.unit, /99/);
    assert.equal(preview.review.after.outstandingPrincipal, 435000);
    assert.equal(preview.review.after.downpaymentRemaining, 5);
    assert.ok(preview.review.after.futureInterest > preview.review.before.futureInterest);
    assert.equal(preview.review.newRows.filter((row) => row.type === 'monthly').length, 18);
    expect(await apply(fixture, request, await issue(fixture, request)), 200);
  });

  await t.test('overdue and partial obligations keep their due dates and charges and require independent APR', async () => {
    const fixture = await makeAccount({ price: 120000, monthlyTerms: 12, due: shared.addMonthsToDate(today, -3), penalty: true });
    const partial = fixture.ids[5];
    await pay(fixture, partial, 2500);
    expect(await call(api.previewSoaRestructuring, owner, fixture, proposal(14)), 400);
    const { preview, request } = await previewAndSubmit(fixture, head, proposal(14, { overdueArrangement: 'Buyer will settle the arrears separately through Accounting.' }));
    assert.equal(preview.review.retainedObligations.find((row) => row.id === partial.scheduleId).principal, 7500);
    assert.ok(preview.review.retainedObligations.some((row) => row.overdue && row.outstandingPenalty > 0));
    assert.equal(preview.review.before.existingPenalties, preview.review.after.existingPenalties);
    expect(await call(workflow.reviewProtectedChangeRequest, head, fixture, { decision: 'approve' }, { requestId: request.requestId }), 403);
    expect(await call(workflow.reviewProtectedChangeRequest, defaultHead, fixture, { decision: 'approve' }, { requestId: request.requestId }), 200);
    expect(await apply(fixture, request, await issue(fixture, request)), 200);
    const [[retained]] = await admin.query('SELECT * FROM lot_project_payment_schedules WHERE lot_project_payment_schedule_id=?', [partial.scheduleId]);
    assert.equal(retained.due_date, partial.dueDate);
    assert.equal(Number(retained.paid_principal_amount), 2500);
  });

  await t.test('a payment after approval invalidates the token and role grants cannot bypass project, approval or email requirements', async () => {
    const fixture = await makeAccount({ monthlyTerms: 12, price: 120000 });
    for (const actor of [defaultStaff, defaultHead, wrongDepartment, outside, auditor]) expect(await call(api.previewSoaRestructuring, actor, fixture, proposal(14)), 403);
    const { request } = await previewAndSubmit(fixture, staff, proposal(14));
    expect(await call(workflow.reviewProtectedChangeRequest, owner, fixture, { decision: 'approve' }, { requestId: request.requestId }), 403);
    expect(await call(workflow.reviewProtectedChangeRequest, defaultHead, fixture, { decision: 'approve' }, { requestId: request.requestId }), 200);
    const verification = await issue(fixture, request);
    await pay(fixture, fixture.ids[0], 10000, { type: 'advance_payment' });
    expect(await apply(fixture, request, verification), 409);
    expect(await call(api.sendSoaRestructuringCode, staff, fixture, { requestId: request.requestId }), 403);
    expect(await call(api.applySoaRestructuring, staff, fixture, { requestId: request.requestId, verificationId: verification.verificationId, code: emailCode }), 403);
  });

  await t.test('zero-payment due-date-only changes roll back the schedule, verification and APR together', async () => {
    const fixture = await makeAccount({ monthlyTerms: 8, price: 80000 });
    const { request } = await previewAndSubmit(fixture, owner, proposal(8, { nextDueDate: shared.addMonthsToDate(today, 4) }));
    const verification = await issue(fixture, request);
    await admin.query(`CREATE TRIGGER qa_soa_restructuring_fail BEFORE INSERT ON lot_project_soa_restructurings
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic version-write failure'`);
    try {
      expect(await apply(fixture, request, verification), 500);
      const [[profile]] = await admin.query('SELECT soa_restructuring_version FROM lot_project_client_profiles WHERE lot_project_client_profile_id=?', [fixture.profileId]);
      assert.equal(profile.soa_restructuring_version, 0);
      const [[apr]] = await admin.query('SELECT status FROM protected_change_requests WHERE protected_change_request_id=?', [request.requestId]);
      assert.equal(apr.status, 'approved');
      const [[email]] = await admin.query('SELECT status FROM destructive_action_verifications WHERE destructive_action_verification_id=?', [verification.verificationId]);
      assert.equal(email.status, 'pending');
      const existing = await shared.getExistingSoaScheduleRows(activePool, projectId, fixture.listingId, fixture.profileId, fixture.accountId);
      assert.deepEqual(existing.map((row) => row.lot_project_payment_schedule_id), fixture.ids.map((row) => row.scheduleId));
    } finally {
      await admin.query('DROP TRIGGER qa_soa_restructuring_fail');
    }
    expect(await apply(fixture, request, verification), 200);
    const existing = await shared.getExistingSoaScheduleRows(activePool, projectId, fixture.listingId, fixture.profileId, fixture.accountId);
    assert.equal(existing[0].due_date, shared.addMonthsToDate(today, 4));
    expect(await call(updateLotProjectListingSoaTerms, owner, fixture, { monthlyTerms: 11 }), 409);
    const second = await previewAndSubmit(fixture, owner, proposal(10, { nextDueDate: shared.addMonthsToDate(today, 5) }));
    const applied = expect(await apply(fixture, second.request, await issue(fixture, second.request)), 200);
    assert.equal(applied.version, 2);
    const history = expect(await call(api.listSoaRestructuringHistory, defaultHead, fixture), 200);
    assert.deepEqual(history.map((row) => row.version), [2, 1]);
    assert.equal(history[0].summary.outstandingPrincipal, 80000);
  });

  await t.test('ordinary zero-payment editing remains available until a signed contract is approved', async () => {
    const fixture = await makeAccount({ monthlyTerms: 8, price: 80000, due: shared.addMonthsToDate(today, 3) });
    const ordinary = await call(updateLotProjectListingSoaTerms, owner, fixture, { monthlyTerms: 10 });
    expect(ordinary, 200);
    const [contract] = await admin.query("INSERT INTO documents(document_name,document_code) VALUES ('Signed Contract to Sell','CTS')");
    await admin.query(`INSERT INTO lot_project_client_documents(lot_project_id,lot_project_listing_id,lot_project_client_profile_id,
      lot_project_account_id,document_id,lot_project_client_document_status) VALUES (?,?,?,?,?,'Approved')`,
      [projectId, fixture.listingId, fixture.profileId, fixture.accountId, contract.insertId]);
    expect(await call(updateLotProjectListingSoaTerms, owner, fixture, { monthlyTerms: 12 }), 409);
    const { request } = await previewAndSubmit(fixture, owner, proposal(12));
    expect(await apply(fixture, request, await issue(fixture, request)), 200);
  });
});
