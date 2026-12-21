import { buildReviewPayloadHash } from './operationalReview.service.js';
import { createInternalNotifications, notifyDepartmentHeads } from './internalNotification.service.js';
import { DEPARTMENT_HEAD_ROLE, isOwnerAdministrator, PERMISSIONS, roleHasPermission } from '../config/permissions.js';
import {writeAuditLog} from '../controllers/System/auditLogs.controller.js';
import { automaticReviewPriority } from '../config/reviewPriorities.js';

const requestNumber=(id)=>`APR-${String(id).padStart(8,'0')}`;
const json=(value)=>JSON.stringify(value ?? null);

export const createProtectedChangeRequest=async(connection,{actor,actionKey,department,projectId=null,entityType,entityId,entityLabel=null,payload,reason,expiresHours=24,reuseEntityRequest=false,requireIndependentHead=false,exclusiveEntityRequest=false,ownerDirect=false})=>{
  if(!actor?.id)throw Object.assign(new Error('Authenticated requester is required.'),{statusCode:401});
  const expectedHead=DEPARTMENT_HEAD_ROLE[department]; if(!expectedHead)throw Object.assign(new Error('Invalid approval department.'),{statusCode:400});
  if(actor.role===expectedHead&&!requireIndependentHead)return {directHeadApproval:true,status:'approved',reviewedByHeadUserId:actor.id};
  const cleanReason=String(reason||'').trim(); if(cleanReason.length<5)throw Object.assign(new Error('Enter a clear reason for this protected change.'),{statusCode:400});
  const payloadHash=buildReviewPayloadHash(payload);
  if (exclusiveEntityRequest) {
    // The caller holds the buyer-account lock while checking and creating an APR.
    const [[prior]] = await connection.query(`SELECT protected_change_request_id, request_number, status,
        requested_by_user_id, request_payload_hash
        FROM protected_change_requests WHERE action_key=? AND entity_type=? AND entity_id=?
         AND status IN ('pending','approved') AND expires_at>NOW()
        ORDER BY protected_change_request_id DESC LIMIT 1 FOR UPDATE`, [actionKey, entityType, String(entityId)]);
    if (prior) {
      if (Number(prior.requested_by_user_id) !== Number(actor.id)) {
        throw Object.assign(new Error(`${prior.request_number} is already open for this account. Resolve that request first.`), {statusCode:409});
      }
      if (prior.request_payload_hash === payloadHash) {
        return {requestId:Number(prior.protected_change_request_id),requestNumber:prior.request_number,status:prior.status,reused:true};
      }
      await connection.query("UPDATE protected_change_requests SET status='expired' WHERE protected_change_request_id=?",
        [prior.protected_change_request_id]);
      await writeAuditLog(connection,null,{actor,action:'update',module:'Review Center',entityType:'protected_change_request',
        entityId:String(prior.protected_change_request_id),entityLabel:prior.request_number,
        title:'Superseded approval request',metadata:{before:{status:prior.status},after:{status:'expired'},reason:cleanReason}});
    }
  }
  if(reuseEntityRequest){
    const [requests]=await connection.query("SELECT * FROM protected_change_requests WHERE requested_by_user_id=? AND action_key=? AND entity_type=? AND entity_id=? AND status IN ('pending','approved','returned') AND expires_at>NOW() ORDER BY protected_change_request_id DESC LIMIT 1 FOR UPDATE",[actor.id,actionKey,entityType,String(entityId)]);
    const prior=requests[0];
    if(prior){
      if(prior.request_payload_hash===payloadHash&&prior.status!=='returned')return {requestId:Number(prior.protected_change_request_id),requestNumber:prior.request_number,status:prior.status,reused:true};
      await writeAuditLog(connection,null,{actor,action:'update',module:'Review Center',entityType:'protected_change_request',entityId:String(prior.protected_change_request_id),entityLabel:prior.request_number,title:'Resubmitted bulk approval',metadata:{before:{payload:prior.request_payload_json,status:prior.status,note:prior.head_note},after:{payload,status:'pending'},reason:cleanReason}});
      await connection.query("UPDATE protected_change_requests SET status='pending',request_payload_json=?,request_payload_hash=?,reason=?,reviewed_by_head_user_id=NULL,head_note=NULL,reviewed_at=NULL WHERE protected_change_request_id=?",[json(payload),payloadHash,cleanReason,prior.protected_change_request_id]);
      await notifyDepartmentHeads(connection,{department,projectId,reviewId:null,title:`Bulk approval resubmitted · ${prior.request_number}`,message:cleanReason});
      return {requestId:Number(prior.protected_change_request_id),requestNumber:prior.request_number,status:'pending',reused:true};
    }
  }
  await connection.query("UPDATE protected_change_requests SET status='expired' WHERE requested_by_user_id=? AND action_key=? AND entity_type=? AND entity_id=? AND status='pending' AND expires_at<=NOW()",[actor.id,actionKey,entityType,String(entityId)]);
  const [existing]=await connection.query("SELECT protected_change_request_id,request_number,status FROM protected_change_requests WHERE requested_by_user_id=? AND action_key=? AND entity_type=? AND entity_id=? AND request_payload_hash=? AND status IN ('pending','approved') AND expires_at>NOW() ORDER BY protected_change_request_id DESC LIMIT 1 FOR UPDATE",[actor.id,actionKey,entityType,String(entityId),payloadHash]);
  if(existing[0])return {requestId:Number(existing[0].protected_change_request_id),requestNumber:existing[0].request_number,status:existing[0].status,reused:true};
  const approvedExpiresHours = Math.max(1, Math.min(168, Number(expiresHours) || 24));
  const priority = automaticReviewPriority(actionKey);
  const [result]=await connection.query(`INSERT INTO protected_change_requests(action_key,department,lot_project_id,entity_type,entity_id,entity_label,requested_by_user_id,request_payload_json,request_payload_hash,reason,expires_at,automatic_priority,priority) VALUES(?,?,?,?,?,?,?,?,?,?,DATE_ADD(NOW(), INTERVAL ? HOUR),?,?)`,[actionKey,department,projectId||null,entityType,String(entityId),entityLabel,actor.id,json(payload),payloadHash,cleanReason,approvedExpiresHours,priority,priority]);
  const id=Number(result.insertId),number=requestNumber(id); await connection.query('UPDATE protected_change_requests SET request_number=? WHERE protected_change_request_id=?',[number,id]);
  const [[expiry]] = await connection.query('SELECT expires_at AS expiresAt FROM protected_change_requests WHERE protected_change_request_id=?',[id]);
  const expiresAt = expiry?.expiresAt || null;
  if (ownerDirect && actionKey === 'soa.restructure' && isOwnerAdministrator(actor)) {
    await connection.query("UPDATE protected_change_requests SET status='approved' WHERE protected_change_request_id=?", [id]);
    return {requestId:id,requestNumber:number,status:'approved',expiresAt};
  }
  const recipients=await notifyDepartmentHeads(connection,{department,projectId,reviewId:null,title:`Protected change approval · ${entityLabel||entityType}`,message:`${number} requires ${department} Head approval before it can be applied.`,
    ...(actionKey==='soa.restructure' ? { permissionKey:PERMISSIONS.SOA_RESTRUCTURING_APPROVE, excludeUserIds:[Number(actor.id)] } : {})});
  if(!recipients.length){const [admins]=await connection.query("SELECT id FROM users WHERE role='system_admin' AND status='active'");await createInternalNotifications(connection,{userIds:admins.map(r=>r.id),type:'approval_has_no_head',title:`No ${department} Head available`,message:`${number} is waiting for a Head but none has project coverage.`});}
  return {requestId:id,requestNumber:number,status:'pending',expiresAt};
};

export const getProtectedChangeForUpdate=async(connection,id)=>{const [rows]=await connection.query('SELECT * FROM protected_change_requests WHERE protected_change_request_id=? LIMIT 1 FOR UPDATE',[Number(id)]);return rows[0]||null;};

export const approveProtectedChange=async(connection,{requestId,actor,approve=true,note='',decision=null})=>{
  const row=await getProtectedChangeForUpdate(connection,requestId); if(!row)throw Object.assign(new Error('Approval request not found.'),{statusCode:404});
  if(row.status!=='pending')throw Object.assign(new Error('This approval request is no longer pending.'),{statusCode:409});
  const [[expiry]] = await connection.query('SELECT (expires_at <= NOW()) AS expired FROM protected_change_requests WHERE protected_change_request_id=?',[row.protected_change_request_id]);
  if(Number(expiry?.expired)===1){await connection.query("UPDATE protected_change_requests SET status='expired' WHERE protected_change_request_id=?",[row.protected_change_request_id]);throw Object.assign(new Error('This approval request has expired.'),{statusCode:409});}
  if(actor?.role!==DEPARTMENT_HEAD_ROLE[row.department])throw Object.assign(new Error(`Only the ${row.department} Head can review this request.`),{statusCode:403});
  if (row.action_key === 'soa.restructure' && !roleHasPermission(actor, PERMISSIONS.SOA_RESTRUCTURING_APPROVE)) {
    throw Object.assign(new Error('SOA Restructuring approval permission is required.'), {statusCode:403});
  }
    if(Number(actor.id)===Number(row.requested_by_user_id))throw Object.assign(new Error('An independent Head must review this request.'),{statusCode:403});
  if(row.lot_project_id && !Number(actor.all_projects_access||actor.admin_all_projects||0)){const [scope]=await connection.query('SELECT 1 FROM user_project_access WHERE user_id=? AND lot_project_id=? LIMIT 1',[actor.id,row.lot_project_id]);if(!scope.length)throw Object.assign(new Error('This approval request is outside your project scope.'),{statusCode:403});}
  const next=decision==='return'?'returned':approve?'approved':'rejected';
  if(['returned','rejected'].includes(next)&&String(note||'').trim().length<5)throw Object.assign(new Error('Explain the return or rejection (at least 5 characters).'),{statusCode:400});
  await writeAuditLog(connection,null,{actor,action:next==='approved'?'approve':next==='returned'?'return':'reject',module:'Review Center',entityType:'protected_change_request',entityId:String(row.protected_change_request_id),entityLabel:row.request_number,title:`Head decision: ${next}`,metadata:{before:{status:row.status,payload:row.request_payload_json},after:{status:next,note:String(note||'').trim()}}});
  await connection.query('UPDATE protected_change_requests SET status=?,reviewed_by_head_user_id=?,head_note=?,reviewed_at=NOW() WHERE protected_change_request_id=?',[next,actor.id,String(note||'').trim()||null,row.protected_change_request_id]);
    await createInternalNotifications(connection,{userIds:[row.requested_by_user_id],type:`protected_change_${next}`,title:`${next[0].toUpperCase()+next.slice(1)} · ${row.request_number}`,message:String(note||'').trim()||`${row.request_number} was ${next}.`});
  return {...row,status:next,reviewed_by_head_user_id:actor.id};
};

export const consumeProtectedChange=async(connection,{requestId,actor,actionKey,entityType,entityId,payload,allowOwnerHandoff=false})=>{
  const row=await getProtectedChangeForUpdate(connection,requestId); if(!row)throw Object.assign(new Error('Approval request not found.'),{statusCode:404});
  if(row.status!=='approved')throw Object.assign(new Error('Department Head approval is required before this change can be applied.'),{statusCode:409,code:'HEAD_APPROVAL_REQUIRED'});
  const ownerHandoff = allowOwnerHandoff && row.action_key === 'soa.restructure' && actionKey === row.action_key
    && roleHasPermission(actor, PERMISSIONS.SOA_RESTRUCTURING_APPLY);
  if(!ownerHandoff && Number(row.requested_by_user_id)!==Number(actor?.id))throw Object.assign(new Error('This approval belongs to a different requester.'),{statusCode:403});
  if(Number(row.reviewed_by_head_user_id)===Number(actor.id))throw Object.assign(new Error('This request requires independent Head approval.'),{statusCode:403});
  if(row.action_key!==actionKey||row.entity_type!==entityType||String(row.entity_id)!==String(entityId))throw Object.assign(new Error('This approval does not match the requested record/action.'),{statusCode:409});
  const hash=buildReviewPayloadHash(payload); if(hash!==row.request_payload_hash)throw Object.assign(new Error('The proposed change no longer matches what the Head approved. Request approval again.'),{statusCode:409,code:'APPROVED_PAYLOAD_CHANGED'});
  const [[expiry]] = await connection.query('SELECT (expires_at <= NOW()) AS expired FROM protected_change_requests WHERE protected_change_request_id=?',[row.protected_change_request_id]);
  if(Number(expiry?.expired)===1)throw Object.assign(new Error('This Head approval has expired. Request a new approval.'),{statusCode:409});
  await connection.query("UPDATE protected_change_requests SET status='used',used_at=NOW() WHERE protected_change_request_id=?",[row.protected_change_request_id]);
  return row;
};




