// Buyer payment or commission activity requires independent Accounting Head approval.
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import { db } from '../../../db/connect.js';
import { getProjectBySlug, getListingLookupWhere, getErrorMessage, getUserFullName, tableExists } from '../_shared/lotProject.shared.js';
import { isOwnerAdministrator } from '../../../config/permissions.js';
import { getReservationCommissionPreview, replaceReservationCommissions } from '../Commissions/commissionHierarchy.service.js';
import { syncCommissionProgressForListing } from '../../../services/commissionProgress.service.js';
import { sellerChangeError, isSellerChangeStageUntouched, isNetworkProfitStageUntouched, safeJsonHash, sellerChangePayload, sellerChangeSnapshot } from '../../../services/assignedSellerChangeGuard.service.js';
import { sendEmail } from '../../../services/email.service.js';
import { createProtectedChangeRequest, consumeProtectedChange } from '../../../services/protectedChange.service.js';
import { assertEntityNotReviewLocked, createOperationalReview } from '../../../services/operationalReview.service.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';

const ACTION = 'lot_project_assigned_seller_change';
const REVIEW_ACTION = 'commission.assigned_seller_change';
const codeSecret = () => {
  const secret = String(process.env.DESTRUCTIVE_ACTION_CODE_SECRET || process.env.JWT_SECRET || '');
  if (!secret) throw sellerChangeError('Verification is not configured. Contact the system administrator.', 500);
  return secret;
};
const hashCode = code => crypto.createHmac('sha256', codeSecret()).update(String(code)).digest('hex');
const codeValid = (code, hash) => {
  const a = Buffer.from(hashCode(code), 'hex');
  const b = Buffer.from(String(hash || ''), 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const fail = (res, error) => res.status(Number(error.statusCode || 0) || 400).json({ success: false, code: error.code, message: getErrorMessage(error) });
const getActor = req => {
  const actor = req.authUser;
  if (!actor?.id) throw sellerChangeError('Sign in before changing a seller.', 401);
  if (!['super_admin', 'system_admin', 'accounting_head', 'accounting_staff'].includes(actor.role)) throw sellerChangeError('You do not have permission to change this seller.', 403);
  return actor;
};
const getContext = async (connection, req, { lock = false } = {}) => {
  const project = await getProjectBySlug(req.params.projectSlug);
  if (!project) throw sellerChangeError('Project not found.', 404);
  const lookup = getListingLookupWhere(String(req.params.listingId || ''), 'l');
  const [rows] = await connection.query(`SELECT l.lot_project_listing_id,l.lot_project_listing_unit_id,l.lot_project_listing_status,l.current_account_id,
      l.lot_project_listing_area_sqm,l.lot_project_listing_price_per_sqm,l.lot_project_listing_installment_price_per_sqm,
      l.lot_project_listing_cash_price_per_sqm,l.lot_project_listing_net_selling_price,l.lot_project_listing_tcp,
      a.lot_project_account_id,a.account_reference,a.account_status,
      cp.lot_project_client_profile_id,cp.lot_project_client_profile_status,cp.assigned_accredited_seller_id,cp.sale_channel,
      cp.soa_selected_base_selling_price,cp.soa_selected_price_per_sqm,cp.soa_selected_net_selling_price,cp.soa_selected_tcp,
      CONCAT_WS(' ',u.first_name,u.middle_name,u.last_name) AS current_seller_name
    FROM lot_project_listings l
    JOIN lot_project_accounts a ON a.lot_project_account_id=l.current_account_id
    JOIN lot_project_client_profiles cp ON cp.lot_project_client_profile_id=a.lot_project_client_profile_id
    LEFT JOIN accredited_sellers acs ON acs.accredited_seller_id=cp.assigned_accredited_seller_id
    LEFT JOIN users u ON u.id=acs.user_id
    WHERE l.lot_project_id=? AND ${lookup.sql} LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`,
  [project.lot_project_id, ...lookup.params]);
  const listing = rows[0];
  if (!listing) throw sellerChangeError('Active buyer account not found.', 404);
  if (Number(req.body?.accountId || req.query?.accountId || 0) !== Number(listing.lot_project_account_id)) {
    throw sellerChangeError('Buyer account changed. Refresh the page and try again.');
  }
  if (String(listing.lot_project_listing_status).toLowerCase() !== 'sold'
    || !['active', 'closed_fully_paid'].includes(listing.account_status) || listing.lot_project_client_profile_status !== 'active') {
    throw sellerChangeError('Seller changes are available for current active or fully paid buyer accounts.');
  }
  if (!Number(listing.assigned_accredited_seller_id)) throw sellerChangeError('This buyer account has no assigned seller.');
  return { project, listing };
};
const getEvidence = async (connection, listing, { lock = false } = {}) => {
  const profileId = Number(listing.lot_project_client_profile_id);
  const accountId = Number(listing.lot_project_account_id);
  const locked = lock ? ' FOR UPDATE' : '';
  // Treat old NULL account references as belonging to the same unique client profile.
  const [payments] = await connection.query(`SELECT lot_project_payment_id AS paymentId, lot_project_payment_amount AS amount,
       lot_project_payment_date AS paymentDate, lot_project_payment_status AS status, lot_project_payment_reference_id AS reference
     FROM lot_project_payments WHERE lot_project_account_id=? OR (lot_project_client_profile_id=? AND lot_project_account_id IS NULL)
     ORDER BY lot_project_payment_id${locked}`,[accountId,profileId]);
  const [paidSchedules]=await connection.query(`SELECT lot_project_payment_schedule_id FROM lot_project_payment_schedules
     WHERE (lot_project_account_id=? OR (lot_project_client_profile_id=? AND lot_project_account_id IS NULL))
       AND (amount_paid>0 OR paid_penalty_amount>0 OR paid_interest_amount>0 OR paid_principal_amount>0
            OR date_paid IS NOT NULL OR schedule_status IN ('Paid','Partial','Advance')) LIMIT 1${locked}`,[accountId,profileId]);
  const [commissions] = await connection.query(`SELECT c.*, CONCAT_WS(' ',u.first_name,u.middle_name,u.last_name) AS seller_name
    FROM lot_project_commissions c LEFT JOIN accredited_sellers s ON s.accredited_seller_id=c.accredited_seller_id
    LEFT JOIN users u ON u.id=s.user_id
    WHERE c.lot_project_client_profile_id=? AND (c.lot_project_account_id=? OR c.lot_project_account_id IS NULL)
    ORDER BY c.lot_project_commission_id${locked}`,[profileId,accountId]);
  if (!commissions.length) throw sellerChangeError('Saved commission details are missing. Contact Accounting before changing the seller.');
  const [receiptRows] = await connection.query(`SELECT lot_project_commission_receipt_id AS receiptId,
       lot_project_commission_id AS commissionId, accredited_seller_id AS payeeId, reference_number AS reference,
       receipt_date AS receiptDate, receipt_status AS status, total_amount AS amount
     FROM lot_project_commission_receipts WHERE lot_project_account_id=? OR (lot_project_client_profile_id=? AND lot_project_account_id IS NULL)
     ORDER BY lot_project_commission_receipt_id${locked}`,[accountId,profileId]);
  const ids = commissions.map(row=>Number(row.lot_project_commission_id));
  const [releases] = await connection.query(`SELECT * FROM lot_project_commission_releases WHERE lot_project_commission_id IN (${ids.map(()=>'?').join(',')}) ORDER BY lot_project_commission_release_id${locked}`,ids);
  let profitAccounts=[]; let profitReleases=[]; let profitFiles=[];
  if (await tableExists(connection,'lot_project_network_profit_accounts')) {
    [profitAccounts] = await connection.query(`SELECT * FROM lot_project_network_profit_accounts WHERE lot_project_account_id=? ORDER BY id${locked}`,[accountId]);
    if (profitAccounts.length) {
      if (!(await tableExists(connection,'lot_project_network_profit_releases'))) throw sellerChangeError('Network profit records are incomplete. Contact Accounting.');
      const pids=profitAccounts.map(row=>Number(row.id));
      [profitReleases] = await connection.query(`SELECT * FROM lot_project_network_profit_releases WHERE profit_account_id IN (${pids.map(()=>'?').join(',')}) ORDER BY id${locked}`,pids);
      if (await tableExists(connection,'lot_project_network_profit_signed_files')) {
        [profitFiles]=await connection.query(`SELECT f.id FROM lot_project_network_profit_signed_files f
           JOIN lot_project_network_profit_releases r ON r.id=f.profit_release_id
           WHERE r.profit_account_id IN (${pids.map(()=>'?').join(',')}) LIMIT 1`,pids);
      }
    }
  }
  const hasCommissionRelease = receiptRows.length > 0 || commissions.some(row => Number(row.released_commission_amount) > 0)
    || releases.some(row => row.release_status === 'Released' || row.actual_release_date);
  const [[unitProfitAdjustment]] = profitAccounts.length && await tableExists(connection,'lot_project_unit_company_profit_adjustments')
    ? await connection.query('SELECT id FROM lot_project_unit_company_profit_adjustments WHERE lot_project_account_id=? LIMIT 1',[accountId])
    : [[]];
  // Buyer payments can make a milestone eligible before any commission payout.
  const hasProtectedCommissionActivity = hasCommissionRelease || profitFiles.length > 0 || Boolean(unitProfitAdjustment)
    || commissions.some(row => !['Pending','On Hold'].includes(row.commission_status))
    || releases.some(row => row.scheduled_release_date || !isSellerChangeStageUntouched(
      row.release_status === 'Eligible' ? { ...row, release_status: 'Pending' } : row
    ))
    || profitReleases.some(row => !isNetworkProfitStageUntouched(row));
  const hasActivity = hasProtectedCommissionActivity || payments.length > 0 || paidSchedules.length > 0
    || commissions.some(row => Number(row.payment_percent) > 0)
    || releases.some(row => row.release_status === 'Eligible');
  return { payments, commissions, releases, receiptRows, profitAccounts, profitReleases,
    hasActivity, hasCommissionRelease, hasProtectedCommissionActivity };
};

const describeFinancialImpact = (evidence) => ({
  payments: evidence.payments,
  commissionReleases: evidence.releases.map(row => ({
    releaseId: Number(row.lot_project_commission_release_id), commissionId: Number(row.lot_project_commission_id),
    stage: row.release_stage, status: row.release_status, amount: Number(row.net_release_amount),
    releaseDate: row.actual_release_date,
  })),
  receipts: evidence.receiptRows,
  companyProfit: evidence.profitAccounts.map(row => ({
    network: row.network_name_snapshot, rate: Number(row.company_profit_rate_snapshot), amount: Number(row.gross_profit_snapshot),
  })),
  companyProfitReleases: evidence.profitReleases.map(row => ({
    releaseId: Number(row.id), stage: row.release_stage, status: row.release_status,
    amount: Number(row.release_amount), releaseDate: row.actual_release_date, reference: row.payment_reference,
  })),
});

const getTransferSeller = async (connection, projectId, sellerId, lock) => {
  const [[seller]] = await connection.query(`SELECT s.accredited_seller_id,
      TRIM(CONCAT_WS(' ',u.first_name,u.middle_name,u.last_name)) AS full_name,
      g.seller_group_name, g.seller_group_type
    FROM accredited_sellers s JOIN users u ON u.id=s.user_id
    JOIN seller_groups g ON g.seller_group_id=s.seller_group_id
    JOIN seller_group_lot_project_rates gr ON gr.seller_group_id=g.seller_group_id AND gr.lot_project_id=?
    WHERE s.accredited_seller_id=? AND s.accredited_seller_status='active' AND u.status='active'
      AND g.seller_group_status='active' AND gr.seller_group_lot_project_rate_status='active'
      AND COALESCE(s.is_system_dummy,0)=0 AND u.role IN ('sales_agent','external_group')
    LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [projectId, sellerId]);
  if (!seller) throw sellerChangeError('Select a seller with active accreditation for this project.');
  return seller;
};

const buildProposal = async (connection, req, { lock = false } = {}) => {
  const { project, listing } = await getContext(connection,req,{lock});
  const evidence = await getEvidence(connection,listing,{lock});
  const newSellerId=Number(req.body?.newSellerId || 0);
  if (!Number.isSafeInteger(newSellerId)||newSellerId<=0) throw sellerChangeError('Select a replacement seller.',400);
  if (newSellerId===Number(listing.assigned_accredited_seller_id)) throw sellerChangeError('Choose a different seller.');
  const previous=sellerChangeSnapshot(evidence.commissions);
  const protectedTransfer = evidence.hasActivity || listing.account_status === 'closed_fully_paid';
  const seller = protectedTransfer ? await getTransferSeller(connection, project.lot_project_id, newSellerId, lock) : null;
  const savedExternalAllocation = evidence.commissions.every(row => row.commission_role === 'external_group');
  const changesCommissionStructure = seller && (seller.seller_group_type === 'external') !== savedExternalAllocation;
  if (changesCommissionStructure && evidence.hasProtectedCommissionActivity) {
    throw sellerChangeError('Switching between In-House and External commission structures requires an Accounting correction when commission or Company Profit records have payout, hold, or adjustment history.');
  }
  const impact = protectedTransfer ? describeFinancialImpact(evidence) : undefined;
  if (protectedTransfer && !changesCommissionStructure) {
    const oldSellerId = Number(listing.assigned_accredited_seller_id);
    const transferred = evidence.commissions.filter(row => Number(row.accredited_seller_id) === oldSellerId
      || (row.commission_seller_type === 'selling_agent' && Number(row.sale_owner_accredited_seller_id) === oldSellerId));
    if (!transferred.length) throw sellerChangeError('The assigned seller has no matching saved commission. Review this account before transferring it.');
    if (transferred.length > 1 || previous.some(row => row.accreditedSellerId === newSellerId)) {
      throw sellerChangeError('The replacement would overlap existing commission allocations. Review the recipients before transferring this account.');
    }
    const commissionId = Number(transferred[0].lot_project_commission_id);
    const next = previous.map(row => row.commissionId === commissionId
      ? { ...row, accreditedSellerId: newSellerId, sellerName: seller.full_name, sellerGroup: seller.seller_group_name }
      : row);
    const fingerprint = safeJsonHash({ accountId: listing.lot_project_account_id, oldSellerId, next, previous, impact });
    const preview = { assignedSeller: seller, groupType: seller.seller_group_type,
      companyProfitRate: Number(evidence.profitAccounts[0]?.company_profit_rate_snapshot
        ?? evidence.commissions[0].company_profit_rate_snapshot ?? 0) };
    return { project, listing, evidence, preview, previous, next, fingerprint, newSellerId, commissionId, impact,
      protectedTransfer, preservesAllocation: true };
  }
  // Existing reservation allocation is the authoritative sale base, not new project prices.
  const savedBase=Number(evidence.commissions[0].commission_base_amount||0);
  if (!(savedBase>0) || evidence.commissions.some(r=>Math.abs(Number(r.commission_base_amount||0)-savedBase)>.01)) {
    throw sellerChangeError('Saved commission amounts need review before the seller can be changed.');
  }
  if(lock){
    const [[network]]=await connection.query('SELECT seller_group_id FROM accredited_sellers WHERE accredited_seller_id=? LIMIT 1',[newSellerId]);
    if (!network?.seller_group_id) throw sellerChangeError('Replacement seller is no longer available.');
    // Use the same seller/network lock order as the reservation and replacement flows.
    await connection.query('SELECT seller_group_id FROM seller_groups WHERE seller_group_id=? FOR UPDATE',[network.seller_group_id]);
    await connection.query('SELECT accredited_seller_id FROM accredited_sellers WHERE seller_group_id=? ORDER BY user_id FOR UPDATE',[network.seller_group_id]);
  }
  const preview=await getReservationCommissionPreview(connection,project.lot_project_id,{
    ...listing, lot_project_listing_net_selling_price: savedBase,
    // commissionBase logic prefers SOA snapshot; override all listed sale-base fields.
    soa_selected_base_selling_price: savedBase, soa_selected_net_selling_price: savedBase,
    soa_selected_tcp: savedBase, lot_project_listing_tcp: savedBase,
  },newSellerId);
  if (!preview.isValid) throw sellerChangeError('The new seller has an incomplete commission setup.');
  const next=preview.hierarchy.map(r=>({accreditedSellerId:r.accreditedSellerId,sellerName:r.sellerName,role:r.role,
    rate:r.rate,grossCommission:r.estimatedAmount,commissionBase:preview.commissionBase}));
  const fingerprint=safeJsonHash({accountId:listing.lot_project_account_id,currentSellerId:listing.assigned_accredited_seller_id,
    previous,oldReleaseRows:evidence.releases,oldProfit:evidence.profitAccounts,oldProfitReleases:evidence.profitReleases,
    newSellerId,preview:{hierarchy:next,poolRate:preview.poolRate,companyProfitRate:preview.companyProfitRate,groupType:preview.groupType},
    ...(protectedTransfer ? { impact } : {})});
  return {project,listing,evidence,preview,previous,next,fingerprint,newSellerId,protectedTransfer,impact};
};
export const getAssignedSellerChangeOptions=async(req,res)=>{
  const connection=await db.getConnection();
  try {
    getActor(req);
    const {project,listing}=await getContext(connection,req);
    const evidence=await getEvidence(connection,listing);
    // Search is server-side: sellers beyond the first page must still be discoverable.
    // Preserve the existing eligibility constraints and validate the chosen seller
    // again in buildProposal before issuing any authorization.
    const query=String(req.query?.q || '').trim().slice(0,100).toLowerCase();
    const pattern=`%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
    const filters=query ? ` AND (
      LOWER(CONCAT_WS(' ',u.first_name,u.middle_name,u.last_name)) LIKE ?
      OR LOWER(g.seller_group_name) LIKE ?
      OR LOWER(u.role) LIKE ?
      OR LOWER(REPLACE(u.role,'_',' ')) LIKE ?
      OR CAST(s.accredited_seller_id AS CHAR) LIKE ?
      OR LOWER(COALESCE(u.account_code,'')) LIKE ?
    )` : '';
    const params=[project.lot_project_id,listing.assigned_accredited_seller_id,...(query?Array(6).fill(pattern):[])];
    const [matches]=await connection.query(`SELECT s.accredited_seller_id AS id, u.role,CONCAT_WS(' ',u.first_name,u.middle_name,u.last_name) AS name,
      g.seller_group_name AS network, g.seller_group_type AS networkType, u.account_code AS accountCode
      FROM accredited_sellers s JOIN users u ON u.id=s.user_id
      JOIN seller_groups g ON g.seller_group_id=s.seller_group_id
      JOIN seller_group_lot_project_rates gr ON gr.seller_group_id=g.seller_group_id AND gr.lot_project_id=?
        AND gr.seller_group_lot_project_rate_status='active'
      WHERE s.accredited_seller_status='active' AND u.status='active' AND g.seller_group_status='active'
        AND COALESCE(s.is_system_dummy,0)=0 AND (u.role='sales_agent' OR u.role='external_group')
        AND s.accredited_seller_id<>? ${filters} ORDER BY name, s.accredited_seller_id LIMIT 101`,params);
    return res.json({success:true,data:{accountId:listing.lot_project_account_id,unitId:listing.lot_project_listing_unit_id,
      oldSellerName:listing.current_seller_name,candidates:matches.slice(0,100),hasMore:matches.length>100,
      currentCommissions:sellerChangeSnapshot(evidence.commissions),
      protectedTransfer:evidence.hasActivity || listing.account_status === 'closed_fully_paid',
      hasCommissionRelease:evidence.hasCommissionRelease}});
  } catch(error){return fail(res,error)} finally{connection.release()}
};
export const previewAssignedSellerChange=async(req,res)=>{
  const connection=await db.getConnection();
  try {getActor(req);const result=await buildProposal(connection,req);
    return res.json({success:true,data:{accountId:result.listing.lot_project_account_id,oldSellerName:result.listing.current_seller_name,
      previous:result.previous,next:result.next.map((row,index)=>({...row,
        commissionType:result.preview.hierarchy?.[index]?.commissionType || null,
        sellerGroup:row.sellerGroup || result.preview.hierarchy?.[index]?.groupName || null,
        reportsUnder:result.preview.hierarchy?.[index+1]?.sellerName,
      })),fingerprint:result.fingerprint,newSellerId:result.newSellerId,
      oldCompanyProfitRate:Number(result.evidence.profitAccounts[0]?.company_profit_rate_snapshot
        ?? result.evidence.commissions[0]?.company_profit_rate_snapshot ?? 0),
      companyProfitRate:result.preview.companyProfitRate,networkType:result.preview.groupType,
      protectedTransfer:Boolean(result.protectedTransfer),preservesAllocation:Boolean(result.preservesAllocation),
      hasCommissionRelease:result.evidence.hasCommissionRelease,impact:result.impact}});
  } catch(error){return fail(res,error)}finally{connection.release()}
};
const getRequestData=(req,proposal)=>{
  const reason=String(req.body?.reason||'').trim();
  if (reason.length<10 || reason.length>500) throw sellerChangeError('Enter a reason of 10–500 characters.',400);
  if(String(req.body?.fingerprint||'')!==proposal.fingerprint)throw sellerChangeError('Seller or commission details changed. Review the latest preview.');
  return {reason,payload:{
    ...sellerChangePayload({accountId:proposal.listing.lot_project_account_id,listingId:proposal.listing.lot_project_listing_id,
      currentSellerId:proposal.listing.assigned_accredited_seller_id,newSellerId:proposal.newSellerId,fingerprint:proposal.fingerprint,reason}),
    ...(proposal.protectedTransfer ? {
      mode: proposal.preservesAllocation ? 'transfer' : 'replace_unreleased_allocation',
      before: { assignedSellerName: proposal.listing.current_seller_name, hierarchy: proposal.previous },
      after: { assignedSellerName: proposal.preview.assignedSeller.full_name, hierarchy: proposal.next,
        ...(proposal.preservesAllocation ? {} : { companyProfitRate: proposal.preview.companyProfitRate, networkType: proposal.preview.groupType }) },
      ...proposal.impact,
    } : {}),
  }};
};
export const requestAssignedSellerChange=async(req,res)=>{
  const connection=await db.getConnection();
  try{
    const actor=getActor(req); await connection.beginTransaction();
    const proposal=await buildProposal(connection,req,{lock:true});const {reason,payload}=getRequestData(req,proposal);
    await assertEntityNotReviewLocked(connection,{actor,entityType:'lot_project_commission_account',entityId:proposal.listing.lot_project_account_id});
    if(!proposal.protectedTransfer && actor.role==='accounting_head') {await connection.commit();return res.json({success:true,data:{status:'approved',directHeadApproval:true}})}
    if(proposal.protectedTransfer || !isOwnerAdministrator(actor)){
      const result=await createProtectedChangeRequest(connection,{actor,actionKey:REVIEW_ACTION,department:'accounting',projectId:proposal.project.lot_project_id,
        entityType:'lot_project_commission_account',entityId:proposal.listing.lot_project_account_id,
        entityLabel:`Unit ${proposal.listing.lot_project_listing_unit_id}`,payload,reason,exclusiveEntityRequest:true,
        requireIndependentHead:proposal.protectedTransfer === true});
      await writeAuditLog(connection,req,{action:'create',module:'Review Center',entityType:'protected_change_request',
        entityId:String(result.requestId),entityLabel:result.requestNumber||String(result.requestId),
        title:'Requested assigned seller change',description:`Requested Accounting Head approval for unit ${proposal.listing.lot_project_listing_unit_id}.`,
        metadata:{accountId:proposal.listing.lot_project_account_id,oldSellerId:proposal.listing.assigned_accredited_seller_id,newSellerId:proposal.newSellerId,reason}});
      await connection.commit();return res.json({success:true,data:{status:result.status,approvalRequestId:result.requestId,requestNumber:result.requestNumber}});
    }
    const password=String(req.body?.password||'');
    if(!actor.password_hash || !password || !(await bcrypt.compare(password,actor.password_hash))) throw sellerChangeError('Incorrect account password.',401);
    if(!actor.email) throw sellerChangeError('Your account needs an email address to receive the verification code.');
    const code=String(crypto.randomInt(100000,1000000));
    const hash=safeJsonHash(payload);
    await connection.query("UPDATE destructive_action_verifications SET status='expired' WHERE user_id=? AND action_type=? AND status='pending'",[actor.id,ACTION]);
    const [insert]=await connection.query(`INSERT INTO destructive_action_verifications(user_id,action_type,entity_type,entity_id,code_hash,payload_hash,reason,expires_at,status,request_ip)
      VALUES (?,?,'lot_project_account',?,?,?,?,DATE_ADD(NOW(),INTERVAL 10 MINUTE),'pending',?)`,
      [actor.id,ACTION,String(proposal.listing.lot_project_account_id),hashCode(code),hash,reason,req.ip||null]);
    await sendEmail({to:actor.email,subject:`Change Assigned Seller · ${proposal.listing.lot_project_listing_unit_id}`,
      text:`Hello ${getUserFullName(actor)},\n\nVerification code: ${code}\nUnit: ${proposal.listing.lot_project_listing_unit_id}\nReason: ${reason}\nExpires in 10 minutes. Do not share this code.`,
      html:`<p>Your verification code for Change Assigned Seller is <strong>${code}</strong>.</p><p>Expires in 10 minutes.</p>`});
    await connection.commit();return res.json({success:true,data:{status:'pending',verificationId:Number(insert.insertId)}});
  }catch(error){try{await connection.rollback()}catch{}return fail(res,error)}finally{connection.release()}
};
export const confirmAssignedSellerChange=async(req,res)=>{
  const connection=await db.getConnection();
  try{
    const actor=getActor(req);await connection.beginTransaction();
    const approvalRequestId = Number(req.body?.approvalRequestId || 0);
    if (approvalRequestId && await tableExists(connection,'lot_project_assigned_seller_changes')) {
      const { listing } = await getContext(connection,req,{lock:true});
      const [[applied]] = await connection.query(`SELECT change_id FROM lot_project_assigned_seller_changes
         WHERE lot_project_account_id=? AND new_seller_id=? AND changed_by_user_id=? AND authorization_id=?
          AND authorization_type='head_approval' LIMIT 1`,
      [listing.lot_project_account_id,Number(req.body?.newSellerId || 0),actor.id,approvalRequestId]);
      if (applied) {
        await connection.commit();
        return res.json({success:true,alreadyApplied:true,message:'This seller change was already applied.',data:{changeId:Number(applied.change_id)}});
      }
    }
    const proposal=await buildProposal(connection,req,{lock:true});const {reason,payload}=getRequestData(req,proposal);
    if(!(await tableExists(connection,'lot_project_assigned_seller_changes')))throw sellerChangeError('Apply the Phase 7 database migration before using this feature.',500);
    await assertEntityNotReviewLocked(connection,{actor,entityType:'lot_project_commission_account',entityId:proposal.listing.lot_project_account_id});
    let approvalType='department_head',approvalId=null,headUserId=actor.id;
    let approvalPriority = null;
    if(!proposal.protectedTransfer && isOwnerAdministrator(actor)){
      const verificationId=Number(req.body?.verificationId||0),code=String(req.body?.code||'');
      if(!verificationId||!/^\d{6}$/.test(code))throw sellerChangeError('Enter the 6-digit email verification code.',400);
      const [[v]]=await connection.query(`SELECT *,expires_at<=NOW() AS expired FROM destructive_action_verifications
       WHERE destructive_action_verification_id=? AND user_id=? AND action_type=? AND entity_type='lot_project_account' AND entity_id=? FOR UPDATE`,
       [verificationId,actor.id,ACTION,String(proposal.listing.lot_project_account_id)]);
      if(!v || v.status!=='pending'||Number(v.expired))throw sellerChangeError('Verification expired. Request a new code.');
      if(v.payload_hash!==safeJsonHash(payload))throw sellerChangeError('Details changed since verification. Request a new code.');
      if(!codeValid(code,v.code_hash)){
        const attempts=Number(v.attempt_count||0)+1;
        await connection.query(`UPDATE destructive_action_verifications SET attempt_count=?,status=? WHERE destructive_action_verification_id=?`,
          [attempts,attempts>=Number(v.max_attempts||5)?'locked':'pending',verificationId]);
        await connection.commit();return res.status(401).json({success:false,message:'Incorrect code. Try again.'});
      }
      approvalType='emergency_super_admin';approvalId=verificationId;
      await connection.query(`UPDATE destructive_action_verifications SET status='used',attempt_count=attempt_count+1,verified_at=NOW(),used_at=NOW() WHERE destructive_action_verification_id=?`,[verificationId]);
    }else if(proposal.protectedTransfer || actor.role!=='accounting_head'){
      approvalId=approvalRequestId;
      const approved=await consumeProtectedChange(connection,{requestId:approvalId,actor,actionKey:REVIEW_ACTION,entityType:'lot_project_commission_account',entityId:proposal.listing.lot_project_account_id,payload});
      headUserId=approved.reviewed_by_head_user_id;approvalType='head_approval';
      approvalPriority = approved.priority;
    }
    await connection.query('UPDATE lot_project_client_profiles SET assigned_accredited_seller_id=?,sale_channel=? WHERE lot_project_client_profile_id=?',[
      proposal.newSellerId,proposal.preview.groupType==='external'?'external_group':'distributed',proposal.listing.lot_project_client_profile_id]);
    let savedCommissions = proposal.next;
    if (proposal.preservesAllocation) {
      const released = proposal.evidence.releases.filter(row =>
        Number(row.lot_project_commission_id) === proposal.commissionId && row.release_status === 'Released');
      if (released.length) {
        if (!(await tableExists(connection,'lot_project_transferred_release_payees'))) {
          throw sellerChangeError('Apply the unit commission changes migration before transferring released commissions.',503);
        }
        const original = proposal.evidence.commissions.find(row => Number(row.lot_project_commission_id) === proposal.commissionId);
        const payeeId = original.commission_rate_type === 'direct'
          ? original.sale_owner_accredited_seller_id || original.accredited_seller_id : original.accredited_seller_id;
        await connection.query(`INSERT INTO lot_project_transferred_release_payees (release_id,original_payee_id)
          VALUES ? ON DUPLICATE KEY UPDATE release_id=release_id`,
        [released.map(row=>[row.lot_project_commission_release_id,payeeId])]);
      }
      await connection.query(`UPDATE lot_project_commissions
        SET accredited_seller_id=?, sale_owner_accredited_seller_id=?, seller_display_name_snapshot=?,
            seller_group_name_snapshot=?, lot_project_account_id=?, updated_at=NOW()
        WHERE lot_project_commission_id=? AND lot_project_client_profile_id=?`, [
        proposal.newSellerId,proposal.newSellerId,proposal.preview.assignedSeller.full_name,
        proposal.preview.assignedSeller.seller_group_name,proposal.listing.lot_project_account_id,
        proposal.commissionId,proposal.listing.lot_project_client_profile_id,
      ]);
    } else {
      // Replace provisional allocations using the approved Network distribution.
      for (const profit of proposal.evidence.profitAccounts){
        await connection.query('DELETE FROM lot_project_network_profit_releases WHERE profit_account_id=?',[profit.id]);
        await connection.query('DELETE FROM lot_project_network_profit_accounts WHERE id=?',[profit.id]);
      }
      const base = Number(proposal.evidence.commissions[0].commission_base_amount);
      savedCommissions = await replaceReservationCommissions(connection,proposal.project.lot_project_id,{
        ...proposal.listing, lot_project_listing_net_selling_price:base,
        soa_selected_base_selling_price:base, soa_selected_net_selling_price:base,
        soa_selected_tcp:base, lot_project_listing_tcp:base,
      },proposal.listing.lot_project_client_profile_id,proposal.newSellerId);
      await connection.query('UPDATE lot_project_commissions SET lot_project_account_id=? WHERE lot_project_client_profile_id=? AND lot_project_account_id IS NULL',[
        proposal.listing.lot_project_account_id,proposal.listing.lot_project_client_profile_id]);
      if (proposal.protectedTransfer) await syncCommissionProgressForListing(connection, proposal.listing);
    }
    const original = {hierarchy:proposal.previous,networkProfit:proposal.evidence.profitAccounts,
      ...(proposal.protectedTransfer ? {financialImpact:proposal.impact} : {networkProfitStages:proposal.evidence.profitReleases})};
    const reassigned = {hierarchy:proposal.next,companyProfitRate:proposal.preview.companyProfitRate,networkType:proposal.preview.groupType,
      ...(proposal.preservesAllocation ? {transferredCommissionId:proposal.commissionId, preservedReleaseIds:proposal.impact.commissionReleases
        .filter(row=>row.commissionId===proposal.commissionId).map(row=>row.releaseId), approverId:headUserId} : {})};
    const [saved]=await connection.query('INSERT INTO lot_project_assigned_seller_changes (lot_project_id,lot_project_listing_id,lot_project_account_id,lot_project_client_profile_id,old_seller_id,new_seller_id,old_sale_channel,new_sale_channel,before_snapshot_json,after_snapshot_json,changed_by_user_id,reason,authorization_type,authorization_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[
      proposal.project.lot_project_id,proposal.listing.lot_project_listing_id,proposal.listing.lot_project_account_id,proposal.listing.lot_project_client_profile_id,
      proposal.listing.assigned_accredited_seller_id,proposal.newSellerId,proposal.listing.sale_channel,
      proposal.preview.groupType==='external'?'external_group':'distributed',JSON.stringify(original),JSON.stringify(reassigned),actor.id,reason,approvalType,approvalId]);
    const workflow=await createOperationalReview(connection,{actor,actionKey:REVIEW_ACTION,department:'accounting',projectId:proposal.project.lot_project_id,
      entityType:'lot_project_commission_account',entityId:proposal.listing.lot_project_account_id,
      entityLabel:`Unit ${proposal.listing.lot_project_listing_unit_id} — ${proposal.listing.account_reference}`,
      beforeSnapshot:{projectSlug:req.params.projectSlug,listingId:proposal.listing.lot_project_listing_id,accountId:proposal.listing.lot_project_account_id,
        assignedSellerId:proposal.listing.assigned_accredited_seller_id,assignedSellerName:proposal.listing.current_seller_name,...original},
      afterSnapshot:{projectSlug:req.params.projectSlug,listingId:proposal.listing.lot_project_listing_id,accountId:proposal.listing.lot_project_account_id,
        assignedSellerId:proposal.newSellerId,assignedSellerName:proposal.preview.assignedSeller.full_name,...reassigned,changeId:saved.insertId},
      headPreApprovedByUserId:headUserId,approvalPriority});
    await writeAuditLog(connection,req,{action:'update',module:'Commissions',entityType:'lot_project_account',entityId:String(proposal.listing.lot_project_account_id),
      entityLabel:proposal.listing.account_reference,title:'Changed assigned seller',description:`Assigned seller updated for unit ${proposal.listing.lot_project_listing_unit_id}.`,
      metadata:{changeId:saved.insertId,reason,oldSellerId:proposal.listing.assigned_accredited_seller_id,newSellerId:proposal.newSellerId,
        before:original,after:reassigned,approvalId,approverId:headUserId,authorizationType:approvalType,reviewId:workflow.reviewId,reviewNumber:workflow.reviewNumber}});
    await connection.commit();return res.json({success:true,message:'Assigned Seller Updated',data:{changeId:Number(saved.insertId),newSellerId:proposal.newSellerId,commissions:savedCommissions,workflow}});
  }catch(error){try{await connection.rollback()}catch{}return fail(res,error)}finally{connection.release()}
};


