import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { REVIEW_ACTIONS } from '../../SERVER/SYSTEM/config/reviewActions.js';
import { automaticReviewPriority } from '../../SERVER/SYSTEM/config/reviewPriorities.js';

const migration = readFileSync(new URL('../../SERVER/SYSTEM/migrations/20261209_review_center_priorities.sql', import.meta.url), 'utf8');
async function migrate(connection) {
  for (const statement of migration.split(';').map(value => value.trim()).filter(Boolean)) {
    await connection.query(statement);
  }
}

export async function applyPriorityMigration(admin) {
  const actions = [...Object.keys(REVIEW_ACTIONS), 'qa.legacy_action'];
  const savedAt = '2026-01-02 03:04:05';
  const [[user]] = await admin.query('SELECT id FROM users ORDER BY id LIMIT 1');
  const reviewValues = actions.map(action => [action,'operations','qa_migration',action,user.id,'operations_staff','{"old":1}','closed',savedAt]);
  const approvalValues = actions.map(action => [action,'operations','qa_migration',action,user.id,'{"old":1}','qa','Legacy APR','approved','2026-12-30',savedAt]);
  await admin.query('INSERT INTO operational_reviews(action_key,department,entity_type,entity_id,initiated_by_user_id,initiated_by_role,after_snapshot_json,status,updated_at) VALUES ?', [reviewValues]);
  await admin.query('INSERT INTO protected_change_requests(action_key,department,entity_type,entity_id,requested_by_user_id,request_payload_json,request_payload_hash,reason,status,expires_at,updated_at) VALUES ?', [approvalValues]);
  const [[sample]] = await admin.query("SELECT operational_review_id id FROM operational_reviews WHERE action_key='payment.void'");
  const [event] = await admin.query("INSERT INTO operational_review_events(operational_review_id,event_type,message) VALUES (?,'created','Original history')", [sample.id]);
  const [audit] = await admin.query("INSERT INTO audit_cases(operational_review_id,opened_by_auditor_user_id,finding,status) VALUES (?,?,'Legacy finding','closed')", [sample.id,user.id]);
  await migrate(admin);
  for (const [table, status, snapshot] of [['operational_reviews','closed','after_snapshot_json'],['protected_change_requests','approved','request_payload_json']]) {
    const [rows] = await admin.query(`SELECT action_key,priority,automatic_priority,status,updated_at,JSON_EXTRACT(${snapshot},'$.old') evidence FROM ${table} WHERE entity_type='qa_migration'`);
    assert.equal(rows.length, actions.length);
    for (const row of rows) {
      assert.equal(row.automatic_priority, automaticReviewPriority(row.action_key), row.action_key);
      assert.equal(row.priority, row.automatic_priority);
      assert.equal(row.status, status);
      assert.equal(row.updated_at, savedAt);
      assert.equal(Number(row.evidence), 1);
    }
    await admin.query(`UPDATE ${table} SET priority='low',updated_at=updated_at WHERE action_key='payment.void'`);
  }
  await migrate(admin);
  for (const table of ['operational_reviews','protected_change_requests']) {
    const [[row]] = await admin.query(`SELECT priority,automatic_priority,updated_at FROM ${table} WHERE action_key='payment.void'`);
    assert.deepEqual(row, { priority:'low',automatic_priority:'high',updated_at:savedAt });
  }
  const [[history]] = await admin.query('SELECT message FROM operational_review_events WHERE operational_review_event_id=?', [event.insertId]);
  const [[finding]] = await admin.query('SELECT finding,severity,status FROM audit_cases WHERE audit_case_id=?', [audit.insertId]);
  assert.equal(history.message,'Original history');
  assert.deepEqual(finding,{ finding:'Legacy finding',severity:null,status:'closed' });
  await admin.query('DELETE FROM audit_cases WHERE audit_case_id=?', [audit.insertId]);
  await admin.query('DELETE FROM operational_review_events WHERE operational_review_event_id=?', [event.insertId]);
  await admin.query("DELETE FROM operational_reviews WHERE entity_type='qa_migration'");
  await admin.query("DELETE FROM protected_change_requests WHERE entity_type='qa_migration'");
  console.log(`Phase 3 migration: ${actions.length} actions backfilled in each table, including an unknown action. Rerun retained overrides, statuses, timestamps, snapshots, and prior history.`);
}

export async function checkPriorityAcceptance({
  db, workflow, project, main, actor, send, load, createOperationalReview, createProtectedChangeRequest,
  consumeProtectedChange, settingsApproval, settingsReview,
}) {
  const areas = ['operations','accounting','sales','marketing'];
  const auditor = await actor('auditor');
  const admin = await actor('system_admin');
  const superAdmin = await actor('super_admin');
  const staff2 = await actor('operations_staff',1);
  const transaction = async callback => {
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const result = await callback(connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  };
  const revPriority = (actor, id, expectedPriority, priority, reason = 'Verify queue urgency.') =>
    send(workflow.changeOperationalReviewPriority,actor,{params:{id},body:{expectedPriority,priority,reason}});
  const aprPriority = (actor, requestId, expectedPriority, priority, reason = 'Verify request urgency.') =>
    send(workflow.changeProtectedRequestPriority,actor,{params:{requestId},body:{expectedPriority,priority,reason}});
  const revList = (actor, query = {}) => send(workflow.listOperationalReviews,actor,{query});
  const aprList = (actor, query = {}) => send(workflow.listProtectedChangeRequests,actor,{query});
  const actionsFor = {
    operations: ['listing.documents.update','listing.delete','project.settings.update'],
    accounting: ['payment.create','payment.void','commission.release'],
    sales: ['reservation.create','reservation.correct_unit','cancellation.start'],
    marketing: ['seller.edit','network.rates.update','seller.manager_replace'],
  };
  const rev = (actor, department, label, action = actionsFor[department][0], extra = {}) => transaction(connection =>
    createOperationalReview(connection,{actor,actionKey:action,department,projectId:project.projectId,
      entityType:'lot_project_listing',entityId:main,entityLabel:label,beforeSnapshot:{unitCode:'QA-UNIT'},
      afterSnapshot:{unitCode:'QA-UNIT',receiptReference:'QA-RECEIPT-7'},...extra}));
  const makeApr = (actor, department, label, action = actionsFor[department][0], extra = {}) => transaction(connection =>
    createProtectedChangeRequest(connection,{actor,actionKey:action,department,projectId:project.projectId,
      entityType:'lot_project_listing',entityId:main,entityLabel:label,payload:{label},
      reason:'Original private APR reason.',...extra}));
  const inspectQueue = async (list, user, base, ids, idKey) => {
    for (let i=0; i<ids.length; i++) {
      const result = await list(user,{...base,limit:1,page:i+1});
      assert.equal(result.statusCode,200,result.body?.message);
      assert.equal(result.body.data[0]?.[idKey],ids[i],`${user.role} page ${i+1}`);
      assert.equal(result.body.pagination.total,4);
      assert.deepEqual(result.body.priorityCounts,{ high:2,normal:1,low:1 });
    }
    const filtered = await list(user,{...base,priority:'normal',limit:1});
    assert.equal(filtered.body.pagination.total,1);
    assert.deepEqual(filtered.body.priorityCounts,{ high:2,normal:1,low:1 });
    assert.equal(filtered.body.data[0][idKey],ids[2]);
  };

  const fixtureUsers = {};
  for (const department of areas) {
    for (const suffix of ['staff','head']) {
      const role = department + '_' + suffix;
      const [[existing]] = await db.query("SELECT id FROM users WHERE role=? AND status='active' LIMIT 1",[role]);
      if (!existing) await db.query("INSERT INTO users(first_name,last_name,email,password_hash,role,account_category) VALUES ('QA',?,?,?,?,'system')",[role,role+'@phase3.test','fixture-only',role]);
      fixtureUsers[role]=await actor(role);
    }
    const staff = fixtureUsers[department+'_staff'], head = fixtureUsers[department+'_head'];
    for (const stage of ['head','staff']) {
      const prefix = `P3-REV-${department}-${stage}`;
      const regular = await rev(staff,department,prefix+' normal');
      const newer = await rev(staff,department,prefix+' newer',actionsFor[department][1]);
      const older = await rev(staff,department,prefix+' older',actionsFor[department][2]);
      const minor = await rev(staff,department,prefix+' minor');
      assert.equal((await revPriority(superAdmin,minor.reviewId,'normal','low')).statusCode,200);
      const ids = [older.reviewId,newer.reviewId,regular.reviewId,minor.reviewId];
      await db.query("UPDATE operational_reviews SET created_at='2026-11-20' WHERE operational_review_id=?", [older.reviewId]);
      if (stage==='staff') {
        for (const id of ids) assert.equal((await send(workflow.returnReviewForCorrection,head,{params:{id},body:{reason:'Review restored to the original submitter.'}})).statusCode,200);
      }
      await inspectQueue(revList,stage==='head'?head:staff,{search:prefix},ids,'operational_review_id');
    }
    const prefix = `P3-APR-${department}`;
    const aprs = [
      await makeApr(staff,department,prefix+' normal'),
      await makeApr(staff,department,prefix+' newer',actionsFor[department][1]),
      await makeApr(staff,department,prefix+' older',actionsFor[department][2]),
      await makeApr(staff,department,prefix+' minor'),
    ];
    assert.equal((await aprPriority(superAdmin,aprs[3].requestId,'normal','low')).statusCode,200);
    const ids = [aprs[2].requestId,aprs[1].requestId,aprs[0].requestId,aprs[3].requestId];
    await db.query("UPDATE protected_change_requests SET created_at='2026-11-20' WHERE protected_change_request_id=?", [ids[0]]);
    for (const viewer of [staff,head,auditor,superAdmin]) {
      await inspectQueue(aprList,viewer,{search:prefix,status:'pending'},ids,'protected_change_request_id');
    }
    assert.equal((await aprList(admin,{search:prefix})).body.pagination.total,0);
  }

  const staff = fixtureUsers.operations_staff;
  const head = fixtureUsers.operations_head;
  const unrelated = fixtureUsers.sales_head;
  const unscoped = {...head,all_projects_access:0,admin_all_projects:0};
  const ordinary = await rev(staff,'operations','P3 permission target');
  const previous = await load(ordinary.reviewId);
  assert.equal(previous.priority,'normal');
  const lowReview = await rev(fixtureUsers.marketing_staff,'marketing','P3 minor admin','network.edit');
  assert.equal((await load(lowReview.reviewId)).automatic_priority,'low');
  const salesStaff = fixtureUsers.sales_staff;
  const salesHead = fixtureUsers.sales_head;
  const profile = { buyerName:'Buyer A', email:'buyer@phase3.test', monthlyIncome:'100' };
  const buyer = await rev(salesStaff,'sales','P3 buyer contact','buyer_profile.edit',{
    beforeSnapshot:{profile}, afterSnapshot:{profile:{...profile,email:'new@phase3.test'}},
  });
  assert.equal(buyer.priority,'low');
  assert.equal((await rev(salesStaff,'sales','P3 buyer financial change','buyer_profile.edit',{
    beforeSnapshot:{profile}, afterSnapshot:{profile:{...profile,email:'new@phase3.test',monthlyIncome:'200'}},
  })).priority,'high');
  assert.equal((await send(workflow.returnReviewForCorrection,salesHead,{params:{id:buyer.reviewId},body:{reason:'Correct the buyer selection.'}})).statusCode,200);
  const {resubmitReturnedOperationalReview} = await import('../../SERVER/SYSTEM/services/operationalReview.service.js');
  await transaction(async connection => resubmitReturnedOperationalReview(connection,{
    review:await load(buyer.reviewId),actor:salesStaff,department:'sales',projectId:project.projectId,
    beforeSnapshot:{profile},afterSnapshot:{profile:{...profile,buyerName:'Buyer B'}},
  }));
  assert.equal((await load(buyer.reviewId)).priority,'high');
  assert.equal((await revPriority(head,ordinary.reviewId,'normal','high','  ')).statusCode,400);
  for (const denied of [staff,staff2,unrelated,unscoped,admin,superAdmin,{...head,permissions:[]}]) {
    assert.equal((await revPriority(denied,ordinary.reviewId,'normal','high')).statusCode,403,denied.role);
  }
  const [[notificationCount]] = await db.query('SELECT COUNT(*) total FROM internal_notifications WHERE operational_review_id=?',[ordinary.reviewId]);
  assert.equal((await revPriority(head,ordinary.reviewId,'normal','high',' Escalated by the Head. ')).statusCode,200);
  assert.equal((await revPriority(head,ordinary.reviewId,'normal','high')).statusCode,409);
  assert.equal((await revPriority(head,ordinary.reviewId,'high','low')).statusCode,403);
  assert.equal((await revPriority(auditor,ordinary.reviewId,'high','normal')).statusCode,403); // Still pending Head review.
  const after = await load(ordinary.reviewId);
  for (const field of ['status','revision','created_at','updated_at','after_snapshot_json','automatic_priority']) assert.deepEqual(after[field],previous[field],field);
  const [[notificationCountAfter]] = await db.query('SELECT COUNT(*) total FROM internal_notifications WHERE operational_review_id=?',[ordinary.reviewId]);
  assert.deepEqual(notificationCountAfter,notificationCount);
  const [[priorityEvent]] = await db.query("SELECT actor_role,message,from_status,to_status FROM operational_review_events WHERE operational_review_id=? AND event_type='priority_changed'",[ordinary.reviewId]);
  assert.deepEqual(priorityEvent,{actor_role:head.role,message:'Escalated by the Head.',from_status:null,to_status:null});
  assert.equal((await send(workflow.confirmHeadReview,head,{params:{id:ordinary.reviewId}})).statusCode,200);
  assert.equal((await revPriority(auditor,ordinary.reviewId,'high','normal')).statusCode,200);
  assert.equal((await revPriority(auditor,ordinary.reviewId,'normal','high')).statusCode,200);
  assert.equal((await revPriority(admin,ordinary.reviewId,'high','low')).statusCode,403);
  assert.equal((await revPriority(superAdmin,ordinary.reviewId,'high','normal')).statusCode,200);
  assert.equal((await revPriority(superAdmin,ordinary.reviewId,'normal','high')).statusCode,403);

  const concurrentRev = await rev(staff,'operations','P3 concurrent REV');
  const concurrentApr = await makeApr(staff,'operations','P3 concurrent APR');
  for (const [change,id] of [[revPriority,concurrentRev.reviewId],[aprPriority,concurrentApr.requestId]]) {
    const responses = await Promise.all([change(head,id,'normal','high'),change(superAdmin,id,'normal','low')]);
    assert.deepEqual(responses.map(response=>response.statusCode).sort(),[200,409]);
  }

  const inherited = await makeApr(staff,'operations','P3 inheritance','listing.documents.update');
  const requestId = inherited.requestId;
  assert.equal((await aprPriority(head,requestId,'normal','high','')).statusCode,400);
  for (const denied of [staff,staff2,unrelated,unscoped,admin,{...head,permissions:[]}]) {
    assert.equal((await aprPriority(denied,requestId,'normal','high')).statusCode,403,denied.role);
  }
  assert.equal((await aprPriority(head,requestId,'normal','high')).statusCode,200);
  assert.equal((await aprPriority(head,requestId,'normal','high')).statusCode,409);
  assert.equal((await aprPriority(head,requestId,'high','low')).statusCode,403);
  assert.equal((await aprPriority(auditor,requestId,'high','normal')).statusCode,200);
  assert.equal((await aprPriority(auditor,requestId,'normal','high')).statusCode,200);
  assert.equal((await aprPriority(superAdmin,requestId,'high','low')).statusCode,200);
  assert.equal((await aprPriority(superAdmin,requestId,'low','high')).statusCode,403);
  assert.equal((await aprPriority(head,requestId,'low','high',' Escalation for the resulting transaction. ')).statusCode,200);
  const history = user => send(workflow.listProtectedRequestPriorityHistory,user,{params:{requestId},query:{limit:2}});
  for(const viewer of [staff,head,auditor,superAdmin]) {
    const result = await history(viewer);
    assert.equal(result.statusCode,200,result.body?.message);
    assert.equal(result.body.pagination.total,5);
    assert.equal(result.body.data[0].reason,'Escalation for the resulting transaction.');
    assert.equal(result.body.data[0].previous_priority,'low');
    assert.equal(result.body.data[0].new_priority,'high');
  }
  for(const viewer of [staff2,unscoped,unrelated,admin]) assert.equal((await history(viewer)).statusCode,403);
  const metadata = (await aprList(auditor,{search:inherited.requestNumber})).body.data[0];
  for (const key of ['request_payload_json','request_payload_hash','reason','head_note']) assert.equal(Object.hasOwn(metadata,key),false);
  const execution = {requestId,actor:staff,actionKey:'listing.documents.update',entityType:'lot_project_listing',entityId:main,payload:{label:'P3 inheritance'}};
  await assert.rejects(transaction(connection=>consumeProtectedChange(connection,execution)),{code:'HEAD_APPROVAL_REQUIRED'});
  for (const viewer of [auditor,admin,superAdmin]) assert.equal((await send(workflow.reviewProtectedChangeRequest,viewer,{params:{requestId},body:{decision:'approve'}})).statusCode,403);
  assert.equal((await send(workflow.reviewProtectedChangeRequest,head,{params:{requestId},body:{decision:'approve'}})).statusCode,200);
  const inheritedReview = await transaction(async connection => {
    const approval = await consumeProtectedChange(connection,execution);
    return createOperationalReview(connection,{actor:staff,actionKey:'listing.documents.update',department:'operations',
      projectId:project.projectId,entityType:'lot_project_listing',entityId:main,entityLabel:'P3 inherited high',
      beforeSnapshot:{unitCode:'QA-UNIT'},afterSnapshot:{unitCode:'QA-UNIT',receiptReference:'QA-RECEIPT-7'},
      headPreApprovedByUserId:approval.reviewed_by_head_user_id,approvalPriority:approval.priority});
  });
  assert.equal(inheritedReview.automaticPriority,'normal');
  assert.equal(inheritedReview.priority,'high');
  assert.equal(inheritedReview.status,'pending_auditor_review');
  const [[used]] = await db.query('SELECT status,priority FROM protected_change_requests WHERE protected_change_request_id=?',[requestId]);
  assert.deepEqual(used,{status:'used',priority:'high'});
  const [[settingsApr]] = await db.query('SELECT status,priority FROM protected_change_requests WHERE protected_change_request_id=?',[settingsApproval]);
  assert.deepEqual(settingsApr,{status:'used',priority:'low'});
  const settings = await load(settingsReview);
  assert.equal(settings.automatic_priority,'high');
  assert.equal(settings.priority,'high');
  console.log('Phase 3 permissions and inheritance: reason, actor scope, stale attempts, directional permissions, APR/REV history, no workflow changes from priority, and both inheritance directions passed.');

  const promote = id => send(workflow.confirmHeadReview,head,{params:{id}});
  for (const [viewer,prefix] of [[auditor,'P3 Auditor queue'],[admin,'P3 System Admin correction'],[superAdmin,'P3 Super Admin correction']]) {
    const normal = await rev(staff,'operations',prefix+' normal');
    const newer = await rev(staff,'operations',prefix+' newer','listing.delete');
    const older = await rev(staff,'operations',prefix+' older','project.settings.update');
    const minor = await rev(staff,'operations',prefix+' minor');
    assert.equal((await revPriority(superAdmin,minor.reviewId,'normal','low')).statusCode,200);
    const ids = [older.reviewId,newer.reviewId,normal.reviewId,minor.reviewId];
    await db.query("UPDATE operational_reviews SET created_at='2026-11-21' WHERE operational_review_id=?",[older.reviewId]);
    if(viewer!==auditor) {
      await db.query(`INSERT INTO audit_cases(operational_review_id,opened_by_auditor_user_id,case_number,finding,status,severity)
        VALUES (?,?,?,'Historical finding','closed','high')`,[older.reviewId,auditor.id,`QA-OLD-${older.reviewId}`]);
    }
    let latestCaseNumber;
    for (const id of ids) {
      const submitted = await promote(id);
      assert.equal(submitted.statusCode,200,submitted.body?.message);
      if(viewer!==auditor) {
        const issue = await send(workflow.openAuditCase,auditor,{params:{id},body:{finding:'Separate severity review.',assigneeId:viewer.id,severity:'low'}});
        assert.equal(issue.statusCode,201,issue.body?.message);
        if(id===older.reviewId) latestCaseNumber=issue.body.data.caseNumber;
      }
    }
    await inspectQueue(revList,viewer,{search:prefix},ids,'operational_review_id');
    if(viewer!==auditor) {
      const cases = await revList(auditor,{scope:'cases',search:prefix,priority:'high',limit:1});
      assert.equal(cases.body.data[0].case_severity,'low');
      assert.equal(cases.body.data[0].priority,'high');
      assert.equal(cases.body.data[0].case_number,latestCaseNumber);
    } else {
      const queue = await revList(auditor,{context:'review_queue',search:prefix,page:1,limit:1});
      assert.equal(queue.statusCode,200,queue.body?.message);
      assert.equal(queue.body.pagination.total,4);
      assert.equal(queue.body.data[0].operational_review_id,older.reviewId);
      assert.equal(queue.body.data[0].case_number,null);
      assert.equal(queue.body.data[0].case_severity,null);
    }
  }
  const narrowing = await revList(auditor,{search:'QA-RECEIPT-7',priority:'high',status:'pending_auditor_review',
    actionKey:'listing.documents.update',department:'operations',project:project.projectId,submittedBy:staff.id,reviewer:head.id});
  assert.ok(narrowing.body.data.some(row=>row.operational_review_id===inheritedReview.reviewId));
  assert.equal((await revList(auditor,{search:'P3 Auditor queue',dateTo:'2026-11-21'})).body.pagination.total,1);
  assert.equal((await revList(auditor,{search:'P3 Auditor queue',dateFrom:'2026-11-22'})).body.pagination.total,3);
  await db.query("UPDATE operational_reviews SET created_at='2026-11-21 16:00:00' WHERE operational_review_id=?",[inheritedReview.reviewId]);
  const midnight = {search:'P3 inherited high',dateFrom:'2026-11-22',dateTo:'2026-11-22'};
  assert.equal((await revList(auditor,midnight)).body.pagination.total,1);
  assert.equal((await revList(auditor,{...midnight,dateTimeSource:'Asia/Manila'})).body.pagination.total,0);
  const lowOnly = await revList(fixtureUsers.marketing_head,{search:'P3 minor admin',priority:'low'});
  assert.deepEqual(lowOnly.body.priorityCounts,{high:0,normal:0,low:1});
  assert.equal(lowOnly.body.data[0].operational_review_id,lowReview.reviewId);
  const hidden = await revList(unscoped,{search:'P3-REV-operations-head'});
  assert.deepEqual(hidden.body.priorityCounts,{high:0,normal:0,low:0});
  console.log('Phase 3 queues: all 11 roles, category scopes, HIGH/NORMAL/LOW counters, oldest-first ordering across pages, filters, and independent Audit Case severity passed.');

  const {createBulkListingReview} = await import('../../SERVER/SYSTEM/services/bulkListingReview.service.js');
  const {getBulkApprovalRows,getBulkReviewRows,reviewBulkRows} = await import('../../SERVER/SYSTEM/controllers/System/bulkReview.controller.js');
  const proposal = { rows:[{before:{unitCode:'QA-BULK'},after:{unitCode:'QA-BULK'}}] };
  const batchApproval = await makeApr(staff,'operations','P3 protected bulk','listing.bulk_protected_edit',{
    entityType:'lot_project_listing_bulk_batch',payload:proposal,
  });
  assert.equal((await send(getBulkApprovalRows,head,{params:{requestId:batchApproval.requestId}})).body.data.length,1);
  assert.equal((await send(getBulkApprovalRows,staff,{params:{requestId:batchApproval.requestId}})).body.data.length,1);
  assert.equal((await send(getBulkApprovalRows,auditor,{params:{requestId:batchApproval.requestId}})).statusCode,403);
  assert.equal((await send(workflow.reviewProtectedChangeRequest,head,{params:{requestId:batchApproval.requestId},body:{decision:'approve'}})).statusCode,200);
  const {batchReview,rowIds} = await transaction(async connection => {
    const approved = await consumeProtectedChange(connection,{
      requestId:batchApproval.requestId,actor:staff,actionKey:'listing.bulk_protected_edit',
      entityType:'lot_project_listing_bulk_batch',entityId:main,payload:proposal,
    });
    const [batch] = await connection.query('INSERT INTO lot_project_listing_bulk_batches(lot_project_id,adjustment_reason,changed_count) VALUES (?,?,2)',
      [project.projectId,'Protected priority workflow test.']);
    const rowIds = [];
    for(const suffix of ['1','2']) {
      const unitCode = 'QA-BULK-'+suffix;
      const [row] = await connection.query('INSERT INTO lot_project_listing_bulk_rows(batch_id,lot_project_listing_id,before_snapshot_json,after_snapshot_json,changed_fields_json) VALUES (?,?,?,?,?)',
        [batch.insertId,main,JSON.stringify({unitCode,lotAreaSqm:100}),JSON.stringify({unitCode,lotAreaSqm:101}),'["lotAreaSqm"]']);
      rowIds.push(row.insertId);
    }
    const batchReview = await createBulkListingReview(connection,{actor:staff,project:{lot_project_id:project.projectId,lot_project_name:'QA'},
      batchId:batch.insertId,reason:'Protected priority workflow test.',changedCount:2,changedFieldCount:2,
      headPreApprovedByUserId:approved.reviewed_by_head_user_id,approvalPriority:approved.priority});
    return {batchReview,rowIds};
  });
  assert.equal(batchReview.priority,'high');
  const params = {id:batchReview.reviewId};
  const bulkQueue = await revList(auditor,{search:batchReview.reviewNumber,category:'bulk'});
  assert.equal(bulkQueue.body.data[0]?.operational_review_id,batchReview.reviewId);
  assert.deepEqual(bulkQueue.body.priorityCounts,{high:1,normal:0,low:0});
  assert.equal((await revList(auditor,{search:batchReview.reviewNumber,category:'individual'})).body.pagination.total,0);
  assert.equal((await send(getBulkReviewRows,auditor,{params})).body.data.length,2);
  assert.equal((await send(reviewBulkRows,head,{params,body:{rowIds,decision:'no_issue'}})).statusCode,403);
  assert.equal((await send(reviewBulkRows,auditor,{params,body:{rowIds:[rowIds[0]],decision:'no_issue'}})).statusCode,200);
  const issue = {rowIds:[rowIds[1]],decision:'report_issue',note:'Independent minor finding.',assigneeId:admin.id};
  assert.equal((await send(reviewBulkRows,auditor,{params,body:{...issue,severity:'invalid'}})).statusCode,400);
  const reported = await send(reviewBulkRows,auditor,{params,body:{...issue,severity:'low'}});
  assert.equal(reported.statusCode,200,reported.body?.message);
  const [[linked]] = await db.query('SELECT r.priority,c.severity FROM lot_project_listing_bulk_rows b JOIN operational_reviews r ON r.operational_review_id=b.operational_review_id JOIN audit_cases c ON c.audit_case_id=b.audit_case_id WHERE b.row_id=?',[rowIds[1]]);
  assert.deepEqual(linked,{priority:'high',severity:'low'});
  console.log('Phase 3 bulk regression: protected batch APR access and use, normal bulk review, Auditor-only row decisions, and separate severity on the high-priority finding REV passed.');
}
