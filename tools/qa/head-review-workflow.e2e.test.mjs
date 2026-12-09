// Run from the repository root with the existing local MySQL QA fixture on
// port 13307. All writes use a fresh, disposable schema on that instance.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { applyPriorityMigration, checkPriorityAcceptance } from './review-priority.acceptance.mjs';

const require = createRequire(new URL('../../SERVER/SYSTEM/package.json', import.meta.url));
const mysql = require('mysql2/promise');
const admin = await mysql.createConnection({host:'127.0.0.1',port:13307,user:'root',dateStrings:true});
const [[instance]] = await admin.query('SELECT @@datadir AS datadir, @@port AS port');
assert.equal(instance.port, 13307);
assert.equal(realpathSync(instance.datadir).toLowerCase(),realpathSync(resolve('QA_REPORTS/.runtime/mysql')).toLowerCase());
const schema = 'qa_phase2_review_' + Date.now().toString(36);
const qaUser = 'phase2_' + Date.now().toString(36);
const password = 'phase2-local-fixture-password';
const id = value => String.fromCharCode(96) + value + String.fromCharCode(96);
const source = 'dc_prime_realty_system_db';
let db;
try {
  await admin.query('CREATE DATABASE '+id(schema));
  await admin.query('CREATE USER '+id(qaUser)+"@'127.0.0.1' IDENTIFIED BY ?",[password]);
  await admin.query('GRANT ALL ON '+id(schema)+'.* TO '+id(qaUser)+"@'127.0.0.1'");
  await admin.query('USE '+id(schema));
  for(const table of [
    'users','user_project_access','lot_projects','lot_project_listings','lot_project_settings','documents',
    'lot_project_listing_cadastral_lots','lot_project_cadastral_lot_numbers','lot_project_listing_documents',
    'lot_project_accounts','lot_project_client_profiles','lot_project_listing_bulk_batches','lot_project_listing_bulk_rows',
    'operational_reviews','operational_review_events','protected_change_requests','audit_cases','audit_logs',
    'internal_notifications','seller_groups','accredited_sellers','lot_project_payment_proofs',
  ]) await admin.query('CREATE TABLE '+id(table)+' LIKE '+id(source)+'.'+id(table));
  const copy = async (table, where = '', args = []) => {
    const [columns] = await admin.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? AND GENERATION_EXPRESSION='' ORDER BY ORDINAL_POSITION",
      [schema, table]
    );
    const names = columns.map(column => id(column.name)).join(',');
    await admin.query('INSERT INTO '+id(table)+' ('+names+') SELECT '+names+' FROM '+id(source)+'.'+id(table)+' '+where,args);
  };
  await copy('users');
  await applyPriorityMigration(admin);
  const [[project]]=await admin.query(`SELECT l.lot_project_id projectId,p.lot_project_slug slug
    FROM ${source}.lot_project_listings l JOIN ${source}.lot_projects p ON p.lot_project_id=l.lot_project_id
    WHERE l.lot_project_listing_status='available' AND l.current_account_id IS NULL
    GROUP BY l.lot_project_id,p.lot_project_slug HAVING COUNT(*)>1 LIMIT 1`);
  const [fixtures]=await admin.query(`SELECT lot_project_listing_id id FROM ${source}.lot_project_listings
    WHERE lot_project_id=? AND lot_project_listing_status='available' AND current_account_id IS NULL ORDER BY lot_project_listing_id LIMIT 2`,[project.projectId]);
  const [main, other]=fixtures.map(row=>row.id);
  await copy('lot_projects','WHERE lot_project_id=?',[project.projectId]);
  await copy('lot_project_listings','WHERE lot_project_listing_id IN (?,?)',[main,other]);
  await copy('lot_project_settings','WHERE lot_project_id=?',[project.projectId]);
  await copy('documents','ORDER BY document_id LIMIT 2');
  const [[document]]=await admin.query('SELECT document_id FROM documents LIMIT 1');
  Object.assign(process.env,{TIDB_HOST:'127.0.0.1',TIDB_PORT:'13307',TIDB_USERNAME:qaUser,TIDB_PASSWORD:password,TIDB_DATABASE:schema,TIDB_SSL:'false',NODE_ENV:'test',JWT_SECRET:'qa-phase2-only-secret-'.repeat(3)});
  ({db}=await import('../../SERVER/SYSTEM/db/connect.js'));
  const workflow=await import('../../SERVER/SYSTEM/controllers/System/workflow.controller.js');
  const {updateLotProjectListingDocumentRequirements:edit}=await import('../../SERVER/SYSTEM/controllers/Lot_Projects/ListingProfile/Documents.controller.js');
  const {requestLotProjectSettingsCode,updateLotProjectSettings}=await import('../../SERVER/SYSTEM/controllers/Lot_Projects/Settings/Settings.controller.js');
  const {getHeadReviewEditContext}=await import('../../SERVER/SYSTEM/services/headReviewEdit.service.js');
  const {createOperationalReview}=await import('../../SERVER/SYSTEM/services/operationalReview.service.js');
  const {PERMISSIONS}=await import('../../SERVER/SYSTEM/config/permissions.js');
  const {createProtectedChangeRequest,consumeProtectedChange}=await import('../../SERVER/SYSTEM/services/protectedChange.service.js');
  const actor=async(role,index=0)=>{
    const [rows]=await db.query('SELECT id,role FROM users WHERE role=? AND status=? ORDER BY id',[role,'active']);
    return {...rows[index],all_projects_access:1,permissions:Object.values(PERMISSIONS)};
  };
  const staff=await actor('operations_staff'), staff2=await actor('operations_staff',1);
  const head=await actor('operations_head'), wrongHead=await actor('sales_head');
  const auditor=await actor('auditor'), owner=await actor('system_admin'), superAdmin=await actor('super_admin');
  const send=async(handler,user,{params={},body={},query={},url='/qa-phase2'}={})=>{
    const response={statusCode:200,body:null,status(code){this.statusCode=code;return this},json(data){this.body=data;return this}};
    await handler({authUser:user,method:'PUT',originalUrl:url,params,body,query,headers:{}},response);
    return response;
  };
  const load=async reviewId=>(await db.query('SELECT * FROM operational_reviews WHERE operational_review_id=?',[reviewId]))[0][0];
  const docs=async listingId=>(await db.query('SELECT lot_project_listing_document_is_required AS required FROM lot_project_listing_documents WHERE lot_project_listing_id=?',[listingId]))[0];
  const save=(user,listingId,isRequired,extra={})=>send(edit,user,{
    params:{projectSlug:project.slug,listingId},
    body:{documents:[{documentId:document.document_id,isRequired,status:'active'}],...extra},
    url:'/projects/lot-projects/'+project.slug+'/listings/'+listingId+'/document-requirements',
  });
  const first=await save(staff,main,true);
  assert.equal(first.statusCode,200,first.body?.message);
  const selected=first.body.review.reviewId;
  const competitor=(await save(staff,main,false)).body.review.reviewId;
  const initial=await load(selected);
  const context=await getHeadReviewEditContext(db,head,initial);
  assert.ok(context?.version);
  for(const denied of [staff2,wrongHead,{...head,all_projects_access:0},auditor,owner,superAdmin]){
    assert.equal((await save(denied,main,true,{headReviewEdit:context})).statusCode,403);
  }
  let result=await save(head,other,true,{headReviewEdit:context});
  assert.equal(result.body.code,'HEAD_REVIEW_TARGET_MISMATCH',result.body?.message);
  assert.equal((await docs(other)).length,0);
  assert.equal((await save(head,main,false,{headReviewEdit:context})).body.code,'HEAD_REVIEW_NO_CHANGE');

  await db.query('UPDATE lot_project_listing_documents SET lot_project_listing_document_is_required=1 WHERE lot_project_listing_id=?',[main]);
  assert.equal((await save(head,main,false,{headReviewEdit:context})).body.code,'HEAD_REVIEW_RECORD_CHANGED');
  const fresh=await getHeadReviewEditContext(db,head,await load(selected));
  await admin.query(`CREATE TRIGGER fail_head_event BEFORE INSERT ON operational_review_events FOR EACH ROW BEGIN
    IF NEW.event_type='head_edited_and_confirmed' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Controlled test failure'; END IF; END`);
  const failed=await save(head,main,false,{headReviewEdit:fresh});
  assert.equal(failed.statusCode,500,failed.body?.message);
  assert.equal((await docs(main))[0].required,1);
  assert.equal((await load(selected)).status,'pending_head_review');
  await admin.query('DROP TRIGGER fail_head_event');

  const args={headReviewEdit:fresh};
  const applied=await save(head,main,false,args);
  assert.equal(applied.statusCode,200,applied.body?.message);
  assert.equal(applied.body.review.reviewId,selected);
  const current=await load(selected);
  assert.equal(current.status,'pending_auditor_review');
  assert.equal(current.revision,2);
  assert.equal(current.head_reviewed_by_user_id,head.id);
  assert.equal(current.approval_type,'head_corrected');
  assert.deepEqual(current.before_snapshot_json,initial.before_snapshot_json);
  assert.equal((await load(competitor)).status,'pending_head_review');
  assert.equal((await save(head,main,false,args)).body.alreadyApplied,true);
  const [[count]]=await db.query("SELECT COUNT(*) AS total FROM operational_review_events WHERE operational_review_id=? AND event_type='head_edited_and_confirmed'",[selected]);
  assert.equal(count.total,1);
  const [[evidence]]=await db.query("SELECT metadata_json FROM operational_review_events WHERE operational_review_id=? AND event_type='head_edited_and_confirmed'",[selected]);
  const metadata=typeof evidence.metadata_json==='string'?JSON.parse(evidence.metadata_json):evidence.metadata_json;
  assert.ok(metadata.changedFields.includes('documentRequirements'));
  await db.query(`UPDATE operational_review_events
    SET metadata_json=JSON_SET(metadata_json,'$.previousAfterSnapshot.reviewed_by_user_id',?)
    WHERE operational_review_id=? AND event_type='head_edited_and_confirmed'`,[staff2.id,selected]);
  const reviewed = await send(workflow.getOperationalReview,auditor,{params:{id:selected}});
  assert.equal(reviewed.statusCode,200,reviewed.body?.message);
  const [[historicalReviewer]] = await db.query("SELECT TRIM(CONCAT_WS(' ',first_name,middle_name,last_name)) name FROM users WHERE id=?",[staff2.id]);
  assert.equal(reviewed.body.data.lookups.user[staff2.id],historicalReviewer.name);
  const [[dedupe]]=await db.query("SELECT COUNT(*) total,COUNT(DISTINCT user_id) recipients FROM internal_notifications WHERE operational_review_id=? AND notification_type='audit_review_required'",[selected]);
  assert.ok(dedupe.total>0);
  assert.equal(dedupe.total,dedupe.recipients);
  const auditorQueue=await send(workflow.listOperationalReviews,auditor,{query:{scope:'queue'}});
  assert.equal(auditorQueue.statusCode,200,auditorQueue.body?.message);
  assert.ok(auditorQueue.body.data.some(review=>review.operational_review_id===selected));
  const separateAuditor=await send(workflow.listOperationalReviews,{...auditor,id:head.id},{query:{scope:'queue'}});
  assert.ok(!separateAuditor.body.data.some(review=>review.operational_review_id===selected));
  assert.equal((await send(workflow.auditorVerifyReview,{...auditor,id:head.id},{params:{id:selected}})).statusCode,403);
  assert.equal((await send(workflow.auditorVerifyReview,auditor,{params:{id:selected}})).statusCode,200);
  console.log('Normal record save: exact REV, separate pending review, actor and project scope, no-op, stale version, rollback, duplicate prevention, and independent audit passed.');

  const returned=await send(workflow.returnReviewForCorrection,head,{params:{id:competitor},body:{reason:'Correct the document requirements.'}});
  assert.equal(returned.statusCode,200,returned.body?.message);
  assert.equal((await save(staff2,main,true,{reviewId:competitor})).statusCode,409);
  const ownQueue=await send(workflow.listOperationalReviews,staff,{query:{scope:'queue'}});
  const ownHistory=await send(workflow.listOperationalReviews,staff,{query:{scope:'submissions'}});
  assert.ok(ownQueue.body.data.some(row=>row.operational_review_id===competitor));
  assert.ok(ownHistory.body.data.some(row=>row.operational_review_id===competitor));
  const foreign=await send(workflow.listOperationalReviews,staff2,{query:{scope:'submissions'}});
  assert.equal(foreign.body.data.length,0);
  assert.equal((await save(staff,main,true,{reviewId:competitor})).body.review.reviewId,competitor);
  assert.equal((await load(competitor)).status,'pending_head_review');
  assert.equal((await send(workflow.confirmHeadReview,head,{params:{id:competitor},body:{}})).statusCode,200);
  const finding=await send(workflow.openAuditCase,auditor,{params:{id:competitor},body:{finding:'Document needs independent verification.',assigneeId:owner.id}});
  assert.equal(finding.statusCode,201,finding.body?.message);
  const caseId=finding.body.data.auditCaseId;
  assert.equal((await send(workflow.resolveAuditCaseByAdmin,auditor,{params:{caseId},body:{resolutionMode:'without_edit',notes:'Valid evidence now available.'}})).statusCode,403);
  assert.equal((await send(workflow.resolveAuditCaseByAdmin,owner,{params:{caseId},body:{resolutionMode:'without_edit',notes:'Valid evidence now available.'}})).statusCode,200);
  assert.equal((await send(workflow.auditorVerifyReview,{...auditor,id:owner.id},{params:{id:competitor}})).statusCode,403);
  assert.equal((await send(workflow.returnCorrectedAuditCase,auditor,{params:{id:competitor},body:{comments:'Add additional justification.'}})).statusCode,200);
  assert.equal((await send(workflow.resolveAuditCaseByAdmin,superAdmin,{params:{caseId},body:{resolutionMode:'without_edit',notes:'Independent evidence documented.'}})).statusCode,403);
  assert.equal((await send(workflow.resolveAuditCaseByAdmin,owner,{params:{caseId},body:{resolutionMode:'without_edit',notes:'Independent evidence documented.'}})).statusCode,200);
  assert.equal((await send(workflow.auditorVerifyReview,auditor,{params:{id:competitor}})).statusCode,200);
  assert.equal((await load(competitor)).status,'closed');
  console.log('Staff return and same-REV resubmission, read-only submissions, assigned Administrator correction and independent closure passed.');

  const payload={releaseDayOne:8,releaseDayTwo:22,companyName:'QA Company',companyEmail:'test@example.test',
    companyContactNumber:'0468660616',reservationContactName:'QA Contact',reservationContactEmail:'contact@example.test',
    reservationContactNumber:'09123456789',reason:'Verify the protected settings workflow.'};
  const request=await send(requestLotProjectSettingsCode,staff,{params:{projectSlug:project.slug},body:payload});
  assert.ok([200,202].includes(request.statusCode),JSON.stringify(request.body));
  const approvalId=request.body.data?.approvalRequestId || request.body.approval_request_id || request.body.data?.requestId;
  assert.ok(approvalId,JSON.stringify(request.body));
  const apply=(user,body)=>send(updateLotProjectSettings,user,{params:{projectSlug:project.slug},body});
  assert.equal((await apply(staff,{...payload,approvalRequestId:approvalId})).statusCode,409);
  assert.equal((await send(workflow.reviewProtectedChangeRequest,staff,{params:{requestId:approvalId},body:{decision:'approve'}})).statusCode,403);
  assert.equal((await send(workflow.reviewProtectedChangeRequest,head,{params:{requestId:approvalId},body:{decision:'approve'}})).statusCode,200);
  assert.equal((await apply(staff,{...payload,releaseDayOne:9,approvalRequestId:approvalId})).statusCode,409);
  assert.equal((await apply(staff2,{...payload,approvalRequestId:approvalId})).statusCode,403);
  const lowerSettingsApr=await send(workflow.changeProtectedRequestPriority,auditor,{params:{requestId:approvalId},
    body:{priority:'low',expectedPriority:'high',reason:'The settings change has verified supporting documents.'}});
  assert.equal(lowerSettingsApr.statusCode,200,lowerSettingsApr.body?.message);
  const grant=await apply(staff,{...payload,approvalRequestId:approvalId});
  assert.equal(grant.statusCode,200,grant.body?.message);
  assert.equal(grant.body.review.status,'pending_auditor_review');
  assert.equal((await apply(staff,{...payload,approvalRequestId:approvalId})).statusCode,409);
  for(const [ordinal,decision] of [[1,'pending'],[2,'approve'],[3,'reject'],[4,'return']]) {
    const con=await db.getConnection();
    let apr;
    try{
      await con.beginTransaction();
      apr=await createProtectedChangeRequest(con,{actor:staff,actionKey:'project.settings.update',department:'operations',
        projectId:project.projectId,entityType:'lot_project_settings',entityId:project.projectId,payload:{ordinal},reason:'QA approval tracking scenario.'});
      await con.commit();
    } finally {con.release()}
    if(decision!=='pending') assert.equal((await send(workflow.reviewProtectedChangeRequest,head,{params:{requestId:apr.requestId},body:{decision,note:'QA decision notes.'}})).statusCode,200);
  }
  const aprList=await send(workflow.listProtectedChangeRequests,staff,{query:{limit:20}});
  assert.equal(aprList.statusCode,200,aprList.body?.message);
  for(const status of ['pending','approved','rejected','returned']) {
    assert.ok(aprList.body.data.some(row=>row.status===status),status);
    const filtered=await send(workflow.listProtectedChangeRequests,staff,{query:{status}});
    assert.equal(filtered.body.data.length,1);
    assert.equal(filtered.body.data[0].status,status);
  }
  assert.ok(aprList.body.data.every(row=>!Object.hasOwn(row,'request_payload_json')&&!Object.hasOwn(row,'request_payload_hash')));
  assert.equal((await send(workflow.listProtectedChangeRequests,staff2)).body.data.length,0);
  const headAprs=await send(workflow.listProtectedChangeRequests,head,{query:{status:'pending'}});
  assert.equal(headAprs.body.data.length,1);
  assert.ok(Object.hasOwn(headAprs.body.data[0],'request_payload_json'));
  const pendingApr=aprList.body.data.find(row=>row.status==='pending');
  await db.query('UPDATE protected_change_requests SET expires_at=DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE protected_change_request_id=?',[pendingApr.protected_change_request_id]);
  const expired=await send(workflow.listProtectedChangeRequests,staff,{query:{status:'expired'}});
  assert.equal(expired.body.data[0].protected_change_request_id,pendingApr.protected_change_request_id);
  assert.equal(expired.body.data[0].status,'expired');
  const ownRev=await send(workflow.listOperationalReviews,staff,{query:{scope:'submissions'}});
  assert.ok(ownRev.body.data.every(row=>row.initiated_by_user_id===staff.id));
  const approvedApr=aprList.body.data.find(row=>row.status==='approved');
  const settingConnection=await db.getConnection();
  let pendingSettings;
  try {
    await settingConnection.beginTransaction();
    pendingSettings=await createOperationalReview(settingConnection,{
      actor:staff,actionKey:'project.settings.update',department:'operations',projectId:project.projectId,
      entityType:'lot_project_settings',entityId:project.projectId,beforeSnapshot:{releaseDayOne:7},afterSnapshot:{releaseDayOne:8},
    });
    await settingConnection.commit();
  } finally { settingConnection.release(); }
  const settingContext=await getHeadReviewEditContext(db,head,await load(pendingSettings.reviewId));
  const foreignApproval=await apply(head,{...payload,releaseDayOne:9,approvalRequestId:approvedApr.protected_change_request_id,headReviewEdit:settingContext});
  assert.equal(foreignApproval.statusCode,403,foreignApproval.body?.message);
  assert.equal((await load(pendingSettings.reviewId)).status,'pending_head_review');
  const directHead=await apply(head,{...payload,releaseDayOne:9,headReviewEdit:settingContext});
  assert.equal(directHead.statusCode,200,directHead.body?.message);
  assert.equal(directHead.body.review.reviewId,pendingSettings.reviewId);
  assert.equal(directHead.body.review.status,'pending_auditor_review');
  console.log('Staff-owned APR statuses and filters, protected payload, requester validation, single APR consumption, and resulting REV routing passed.');
  await checkPriorityAcceptance({ db, workflow, project, main, actor, send, load,
    createOperationalReview, createProtectedChangeRequest, consumeProtectedChange,
    settingsApproval: approvalId, settingsReview: grant.body.review.reviewId });
} finally {
  await db?.end();
  if (schema.startsWith('qa_phase2_review_')) await admin.query('DROP DATABASE IF EXISTS '+id(schema));
  await admin.query('DROP USER IF EXISTS '+id(qaUser)+"@'127.0.0.1'");
  await admin.end();
}
