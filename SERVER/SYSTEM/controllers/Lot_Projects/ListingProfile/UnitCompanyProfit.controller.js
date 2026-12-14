import {
  db, getProjectBySlug, getListingForPayment, getErrorMessage, tableExists, todayDateOnly,
} from '../_shared/lotProject.shared.js';
import { planUnitCompanyProfit } from '../../../services/unitCompanyProfitAdjustment.service.js';
import { provisionNetworkCompanyProfit } from '../../../services/networkCompanyProfit.service.js';
import { safeJsonHash } from '../../../services/assignedSellerChangeGuard.service.js';
import { createProtectedChangeRequest, consumeProtectedChange } from '../../../services/protectedChange.service.js';
import { assertEntityNotReviewLocked, createOperationalReview } from '../../../services/operationalReview.service.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';

const actionKey = 'commission.adjust_unit_company_profit';
const entityType = 'lot_project_commission_account';
const historyTable = 'lot_project_unit_company_profit_adjustments';
const problem = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

async function loadPlan(connection, project, listing, request) {
  const accountId = Number(listing.lot_project_account_id);
  const [records] = await connection.query(
    'SELECT * FROM lot_project_network_profit_accounts WHERE lot_project_id=? AND lot_project_account_id=? ORDER BY id FOR UPDATE',
    [project.lot_project_id, accountId]
  );
  const requestedId = Number(request.profitId || 0);
  const profit = requestedId ? records.find(row => Number(row.id) === requestedId) : records[0];
  if ((requestedId && !profit) || (!requestedId && records.length > 1)) throw problem('Select the Company Profit record for this buyer account.');

  const [[origin]] = await connection.query(
    `SELECT c.lot_project_commission_id, c.commission_base_amount,
            g.seller_group_id, g.seller_group_type, g.seller_group_status, g.seller_group_name
       FROM lot_project_commissions c
       JOIN lot_project_client_profiles p ON p.lot_project_client_profile_id=c.lot_project_client_profile_id
       JOIN accredited_sellers s ON s.accredited_seller_id=p.assigned_accredited_seller_id
       JOIN seller_groups g ON g.seller_group_id=s.seller_group_id
      WHERE c.lot_project_client_profile_id=? AND c.accredited_seller_id=p.assigned_accredited_seller_id
        AND (c.lot_project_account_id=? OR c.lot_project_account_id IS NULL)
      ORDER BY c.lot_project_commission_id LIMIT 1 FOR UPDATE`,
    [listing.lot_project_client_profile_id, accountId]
  );
  if (!profit && (origin?.seller_group_type !== 'in_house' || origin.seller_group_status !== 'active')) {
    throw problem('An active In-House Network is required to set up Company Profit for this buyer account.');
  }

  let stages = [];
  if (profit) {
    const [rows] = await connection.query(
      `SELECT * FROM lot_project_network_profit_releases WHERE profit_account_id=?
        ORDER BY FIELD(release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention') FOR UPDATE`,
      [profit.id]
    );
    if (rows.length !== 5) throw problem('Saved Company Profit milestones are incomplete. Resolve the payout records first.');
    let filed = new Set();
    if (await tableExists(connection, 'lot_project_network_profit_signed_files')) {
      const [files] = await connection.query(
        'SELECT profit_release_id FROM lot_project_network_profit_signed_files WHERE profit_release_id IN (?) FOR UPDATE',
        [rows.map(row => row.id)]
      );
      filed = new Set(files.map(row => Number(row.profit_release_id)));
    }
    stages = rows.map(row => ({
      id: Number(row.id), stage: row.release_stage, status: row.release_status,
      amount: Number(row.release_amount), weight: Number(row.release_percent), date: row.actual_release_date,
      reference: row.payment_reference,
      locked: !['Pending', 'On Hold'].includes(row.release_status) || Boolean(row.actual_release_date ||
        row.payment_reference || row.receipt_date || row.released_by_user_id || row.release_recorded_at || filed.has(Number(row.id))),
    }));
  }
  const commissionBase = Number(profit?.commission_base_snapshot ?? origin?.commission_base_amount);
  const oldAmount = Number(profit?.gross_profit_snapshot ?? 0);
  const oldRate = Number(profit?.company_profit_rate_snapshot ?? 0);
  const next = planUnitCompanyProfit({ basis: request.basis, value: request.value, base: commissionBase, stages });
  if (oldAmount === next.amount && oldRate === next.rate) throw problem('Enter a change to the current Company Profit.', 400);
  const plan = {
    listingId: Number(listing.lot_project_listing_id), accountId, commissionBase,
    profitId: Number(profit?.id ?? 0), networkId: Number(profit?.seller_group_id ?? origin?.seller_group_id),
    network: profit?.network_name_snapshot ?? origin?.seller_group_name,
    oldAmount, oldRate, beforeStages: stages, ...next,
  };
  return { plan, origin, fingerprint: safeJsonHash(plan) };
}

export async function adjustUnitCompanyProfit(req, res) {
  const connection = await db.getConnection();
  try {
    const actor = req.authUser;
    if (!actor?.id) throw problem('Sign in to adjust Company Profit.', 401);
    const action = req.params.action;
    if (!['preview', 'request', 'apply'].includes(action)) throw problem('Company Profit action not found.', 404);
    const project = await getProjectBySlug(req.params.projectSlug);
    if (!project) throw problem('Project not found.', 404);
    if (!(await tableExists(connection, historyTable))) throw problem('Apply the unit Company Profit settings migration before using adjustments.', 503);
    await connection.beginTransaction();
    const listing = await getListingForPayment(connection, project, req.params.listingId, { forUpdate: true });
    const accountId = Number(listing?.lot_project_account_id || 0);
    if (!accountId || accountId !== Number(req.body?.accountId) || !['active','closed_fully_paid'].includes(listing.account_status)) {
      throw problem('Open the current active or fully paid buyer account for this unit.');
    }
    const approvalId = Number(req.body?.approvalRequestId || 0);
    if (action === 'apply' && approvalId) {
      const [[applied]] = await connection.query(`SELECT id, effective_date FROM ${historyTable}
         WHERE approval_request_id=? AND lot_project_account_id=? AND submitted_by_user_id=?`, [approvalId, accountId, actor.id]);
      if (applied) {
        await connection.commit();
        return res.json({ success:true, alreadyApplied:true, message:'This Company Profit adjustment was already applied.', data:applied });
      }
    }
    const { plan, origin, fingerprint } = await loadPlan(connection, project, listing, req.body || {});
    if (action === 'preview') {
      await connection.commit();
      return res.json({ success:true, data:{ ...plan, fingerprint } });
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 10 || reason.length > 500) throw problem('Enter a reason of 10–500 characters.',400);
    if (req.body?.fingerprint !== fingerprint) throw problem('Company Profit or payout details changed. Review the latest preview.');
    const entityLabel = `Unit ${listing.lot_project_listing_unit_id}`;
    await assertEntityNotReviewLocked(connection,{actor,entityType,entityId:accountId});
    const payload = { ...plan, fingerprint, reason, basis:req.body.basis,
      before: {companyProfitRate:plan.oldRate,companyProfitAmount:plan.oldAmount,payoutMilestones:plan.beforeStages},
      after: {companyProfitRate:plan.rate,companyProfitAmount:plan.amount,payoutMilestones:plan.stages},
    };
    if (action === 'request') {
      const approval = await createProtectedChangeRequest(connection, { actor, actionKey, department:'accounting',
        projectId:project.lot_project_id, entityType, entityId:accountId, entityLabel, payload, reason,
        requireIndependentHead:true, exclusiveEntityRequest:true });
      await writeAuditLog(connection,req,{action:'create',module:'Review Center',entityType:'protected_change_request',
        entityId:String(approval.requestId),entityLabel:approval.requestNumber,title:'Requested unit Company Profit adjustment',
        metadata:{accountId,network:plan.network,oldAmount:plan.oldAmount,newAmount:plan.amount,reason}});
      await connection.commit();
      return res.json({success:true,data:{approvalRequestId:approval.requestId,requestNumber:approval.requestNumber,status:approval.status}});
    }
    const approved = await consumeProtectedChange(connection,{requestId:approvalId,actor,actionKey,entityType,entityId:accountId,payload});
    const profitId = plan.profitId || await provisionNetworkCompanyProfit(connection, {
      projectId:project.lot_project_id, listingId:plan.listingId, clientProfileId:listing.lot_project_client_profile_id,
      networkId:plan.networkId, commissionBase:plan.commissionBase, companyProfitRate:plan.rate,
      companyProfitAmount:plan.amount, sourceCommissionId:origin?.lot_project_commission_id,
      releasePlan:plan.stages.map(stage=>({...stage,releasePercent:stage.weight})),
    });
    if (!profitId) throw problem('Company Profit could not be configured for this account.');
    if (plan.profitId) {
      await connection.query(`UPDATE lot_project_network_profit_accounts SET company_profit_rate_snapshot=?,gross_profit_snapshot=?
        WHERE id=? AND lot_project_account_id=?`,[plan.rate,plan.amount,profitId,accountId]);
      for (const stage of plan.stages) {
        if (stage.locked || stage.amount === plan.beforeStages.find(prior=>prior.id===stage.id).amount) continue;
        const [updated] = await connection.query(`UPDATE lot_project_network_profit_releases SET release_amount=?
          WHERE id=? AND profit_account_id=? AND release_status IN ('Pending','On Hold')`,[stage.amount,stage.id,profitId]);
        if (updated.affectedRows !== 1) throw problem('A payout milestone changed. Run a new preview.');
      }
    }
    const effectiveDate = todayDateOnly();
    const [history] = await connection.query(`INSERT INTO ${historyTable} (
      lot_project_account_id,profit_account_id,approval_request_id,submitted_by_user_id,approved_by_user_id,effective_date,
      reason,old_rate,new_rate,old_amount,new_amount,before_stages,after_stages) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [accountId,profitId,approvalId,actor.id,approved.reviewed_by_head_user_id,effectiveDate,
      reason,plan.oldRate,plan.rate,plan.oldAmount,plan.amount,JSON.stringify(plan.beforeStages),JSON.stringify(plan.stages)]);
    const scope = {projectSlug:project.lot_project_slug,listingId:plan.listingId,accountId,profitId,network:plan.network,commissionBase:plan.commissionBase};
    const beforeSnapshot = {...scope,companyProfitRate:plan.oldRate,companyProfitAmount:plan.oldAmount,payoutMilestones:plan.beforeStages};
    const afterSnapshot = {...scope,companyProfitRate:plan.rate,companyProfitAmount:plan.amount,payoutMilestones:plan.stages,
      adjustmentId:Number(history.insertId),effectiveDate,reason,approvalRequestId:approvalId};
    const review = await createOperationalReview(connection,{actor,actionKey,department:'accounting',projectId:project.lot_project_id,
      entityType,entityId:accountId,entityLabel,beforeSnapshot,afterSnapshot,
      headPreApprovedByUserId:approved.reviewed_by_head_user_id,approvalPriority:approved.priority});
    await writeAuditLog(connection,req,{action:'update',module:'Commissions',entityType,entityId:String(accountId),entityLabel,
      title:'Adjusted unit Company Profit',metadata:{before:beforeSnapshot,after:afterSnapshot,
        approverId:approved.reviewed_by_head_user_id,reviewId:review.reviewId}});
    await connection.commit();
    return res.json({success:true,message:'Company Profit settings updated.',data:{...afterSnapshot,review}});
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return res.status(error.statusCode || 500).json({success:false,code:error.code,message:getErrorMessage(error)});
  } finally {
    connection.release();
  }
}
