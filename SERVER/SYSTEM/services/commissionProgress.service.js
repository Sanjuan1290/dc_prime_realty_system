import {
  columnExists,
  plainDate,
  tableExists,
  todayDateOnly,
} from '../controllers/Lot_Projects/_shared/lotProject.shared.js';

import { calculateCommissionPaymentProgress } from '../utils/commissionProgress.js';
import { getAccountPaymentProgress, groupAccountPayments, loadProjectAccountReportLedger } from '../controllers/Lot_Projects/Dashboard/accountReportLedger.js';
import { applyCombinedCommissionDocumentCounts } from './commissionDocumentRequirements.service.js';

const toNumber = (value) => {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number : 0;
};

const clean = (value) => String(value ?? '').trim();

export { calculateCommissionPaymentProgress };

export async function applyCommissionAccountProgress(connection, rows, projectId, {
  cutoffDate = todayDateOnly(), clientProfileId = null,
} = {}) {
  if (!rows.length) return;
  const { accounts, payments } = await loadProjectAccountReportLedger(connection, projectId, cutoffDate, { clientProfileId });
  const byProfile = new Map(accounts.map(account => [String(account.lot_project_client_profile_id), account]));
  const paymentsByAccount = groupAccountPayments(payments);
  for (const row of rows) {
    const account = byProfile.get(String(row.lot_project_client_profile_id));
    const accountId = row.buyer_account_id ?? row.lot_project_account_id;
    if (!account || (accountId && String(accountId) !== String(account.account_id))) {
      Object.assign(row, { computed_payment_percent: 0, computed_payment_complete: false, total_paid: 0 });
      continue;
    }
    const cancelled = account.account_status === 'cancelled';
    const cancellationDate = cancelled ? account.cancellation_date || account.cancelled_at : null;
    const cancelledOn = plainDate(cancellationDate, null);
    const date = cancelledOn && cancelledOn < cutoffDate ? cancelledOn : cutoffDate;
    const progress = getAccountPaymentProgress(account, paymentsByAccount.get(String(account.account_id)) || [], date);
    const evidenceMatches = !cancelled || (cancelledOn && Number(account.soa_selected_tcp) > 0
      && Number(account.cash_collected_at_cancellation) === progress.verifiedCash);
    const savedPercent = toNumber(row.commission_payment_percent_at_cancellation ?? account.commissionable_retained_percent);
    Object.assign(row, {
      computed_payment_percent: evidenceMatches ? progress.paymentPercent : savedPercent,
      computed_payment_complete: evidenceMatches ? progress.paymentComplete : savedPercent >= 100,
      total_paid: progress.verifiedCash,
      actual_remaining_balance: progress.remainingBalance,
      unpaid_scheduled_due: progress.remainingBalance,
    });
  }
}

const getFreshCommissionContext = async (connection, listing = {}) => {
  const listingId = Number(listing.lot_project_listing_id || listing.listingId || 0);
  const requestedAccountId = Number(listing.lot_project_account_id || listing.accountId || 0);
  if (!listingId) return null;

  const accountJoin = requestedAccountId
    ? 'account.lot_project_account_id = ?'
    : 'account.lot_project_account_id = l.current_account_id';
  const hasPreRefundProgress = await columnExists(connection, 'lot_project_accounts', 'commission_payment_percent_at_cancellation');
  const [rows] = await connection.query(
    `
      SELECT
        l.*,
        account.lot_project_account_id,
        account.account_status,
        ${hasPreRefundProgress ? 'account.commission_payment_percent_at_cancellation' : 'NULL AS commission_payment_percent_at_cancellation'},
        cp.*
      FROM lot_project_listings l
      INNER JOIN lot_project_accounts account
        ON ${accountJoin}
       AND account.lot_project_listing_id = l.lot_project_listing_id
       AND account.lot_project_id = l.lot_project_id
      INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = account.lot_project_client_profile_id
      WHERE l.lot_project_listing_id = ?
      LIMIT 1
    `,
    requestedAccountId ? [requestedAccountId, listingId] : [listingId]
  );

  return rows[0] || null;
};

const getDocumentCompletion = async (connection, context = {}) => {
  const listingId = Number(context.lot_project_listing_id || 0);
  const clientProfileId = Number(context.lot_project_client_profile_id || 0);
  if (!listingId || !clientProfileId || !(await tableExists(connection, 'lot_project_listing_documents'))) {
    return { required: 0, completed: 0, complete: true };
  }
  const accountChecklist = { lot_project_account_id: context.lot_project_account_id };
  await applyCombinedCommissionDocumentCounts(connection, [accountChecklist]);
  if (accountChecklist.required_document_count !== undefined) {
    const required = accountChecklist.required_document_count;
    const completed = accountChecklist.completed_required_document_count;
    return { required, completed, complete: completed >= required };
  }

  const [requiredRows] = await connection.query(
    `
      SELECT COUNT(*) AS total
      FROM lot_project_listing_documents lpd
      WHERE lpd.lot_project_listing_id = ?
        AND lpd.lot_project_listing_document_status = 'active'
        AND lpd.lot_project_listing_document_is_required = 1
    `,
    [listingId]
  );
  const [completedRows] = await connection.query(
    `
      SELECT COUNT(*) AS total
      FROM lot_project_listing_documents lpd
      INNER JOIN lot_project_client_documents lcd
        ON lcd.lot_project_listing_id = lpd.lot_project_listing_id
       AND lcd.document_id = lpd.document_id
       AND lcd.lot_project_client_profile_id = ?
       AND lcd.lot_project_client_document_status IN ('Submitted', 'Approved')
      WHERE lpd.lot_project_listing_id = ?
        AND lpd.lot_project_listing_document_status = 'active'
        AND lpd.lot_project_listing_document_is_required = 1
    `,
    [clientProfileId, listingId]
  );

  const required = toNumber(requiredRows[0]?.total);
  const completed = toNumber(completedRows[0]?.total);
  return { required, completed, complete: required <= 0 || completed >= required };
};

/**
 * Synchronize stored commission payment progress immediately inside the same
 * transaction that changed the financial inputs. The Commissions page keeps its
 * own read-time synchronization as a fallback, but normal correctness no longer
 * depends on someone opening that page.
 */
export const syncCommissionProgressForListing = async (connection, listing = {}) => {
  if (!connection || !(await tableExists(connection, 'lot_project_commissions'))) {
    return { commissionCount: 0, paymentPercent: null };
  }

  const context = await getFreshCommissionContext(connection, listing);
  if (!context) return { commissionCount: 0, paymentPercent: null };

  const projectId = Number(context.lot_project_id || 0);
  const listingId = Number(context.lot_project_listing_id || 0);
  const clientProfileId = Number(context.lot_project_client_profile_id || 0);
  const accountId = Number(context.lot_project_account_id || 0);

  await applyCommissionAccountProgress(connection, [context], projectId, { clientProfileId });
  const progress = {
    paymentPercent: context.computed_payment_percent,
    paymentComplete: context.computed_payment_complete,
    remainingBalance: context.actual_remaining_balance,
    verifiedCash: context.total_paid,
  };

  const hasCommissionAccountId = await columnExists(connection, 'lot_project_commissions', 'lot_project_account_id');
  const commissionScope = hasCommissionAccountId && accountId
    ? `(lot_project_account_id = ? OR (lot_project_account_id IS NULL AND lot_project_client_profile_id = ?))`
    : 'lot_project_client_profile_id = ?';
  const commissionParams = hasCommissionAccountId && accountId
    ? [projectId, listingId, accountId, clientProfileId]
    : [projectId, listingId, clientProfileId];

  const [commissions] = await connection.query(
    `
      SELECT lot_project_commission_id, commission_role
      FROM lot_project_commissions
      WHERE lot_project_id = ?
        AND lot_project_listing_id = ?
        AND ${commissionScope}
      ORDER BY lot_project_commission_id ASC
      FOR UPDATE
    `,
    commissionParams
  );

  if (!commissions.length) {
    return { commissionCount: 0, ...progress };
  }

  const cancellationFrozen = clean(context.account_status).toLowerCase() === 'cancelled';
  if (cancellationFrozen) return { commissionCount: commissions.length, ...progress, cancellationFrozen };

  for (const commission of commissions) {
    await connection.query(
      `
        UPDATE lot_project_commissions
        SET payment_percent = ?
        WHERE lot_project_commission_id = ?
          AND ABS(COALESCE(payment_percent, 0) - ?) > 0.004
      `,
      [progress.paymentPercent, commission.lot_project_commission_id, progress.paymentPercent]
    );
  }

  // Cancellation settlement already classified every unreleased milestone as
  // Earned on Cancellation or Forfeited on Cancellation. Never re-run normal
  // live eligibility against a cancelled historical account.
  if (await tableExists(connection, 'lot_project_commission_releases')) {
    const documents = await getDocumentCompletion(connection, context);
    const retentionReady = progress.paymentComplete && documents.complete;
    const hasExternalReceiptSchema =
      (await columnExists(connection, 'lot_project_commission_releases', 'external_agent_receipt_status'))
      && (await columnExists(connection, 'lot_project_commission_releases', 'external_receipt_hold_source_release_id'));

    for (const commission of commissions) {
      if (hasExternalReceiptSchema && clean(commission.commission_role).toLowerCase() === 'external_group') {
        const [releaseRows] = await connection.query(
          `
            SELECT *
            FROM lot_project_commission_releases
            WHERE lot_project_commission_id = ?
            ORDER BY FIELD(release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention')
          `,
          [commission.lot_project_commission_id]
        );

        for (let index = 0; index < releaseRows.length; index += 1) {
          const release = releaseRows[index];
          const current = clean(release.release_status) || 'Pending';
          if (['Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation'].includes(current)) {
            continue;
          }

          const triggerPercent = toNumber(release.release_trigger_percent);
          const isRetention = clean(release.release_stage).toLowerCase() === 'retention';
          const baseStatus = isRetention
            ? retentionReady && progress.paymentPercent >= triggerPercent
              ? 'Eligible'
              : 'On Hold'
            : progress.paymentPercent >= triggerPercent
              ? 'Eligible'
              : 'Pending';

          const previous = index > 0 ? releaseRows[index - 1] : null;
          const previousReceiptSubmitted = clean(previous?.external_agent_receipt_status).toLowerCase() === 'submitted';
          const previousReceiptBlocks = Boolean(
            baseStatus === 'Eligible'
            && previous
            && clean(previous.release_status) === 'Released'
            && !previousReceiptSubmitted
          );

          const existingReceiptHoldSource = Number(release.external_receipt_hold_source_release_id || 0);
          let nextStatus = baseStatus;
          let nextReceiptHoldSource = null;

          if (previousReceiptBlocks) {
            if (current === 'On Hold' && !existingReceiptHoldSource) {
              // Keep manual/default holds independent from receipt-created holds.
              nextStatus = 'On Hold';
              nextReceiptHoldSource = null;
            } else {
              nextStatus = 'On Hold';
              nextReceiptHoldSource = Number(previous.lot_project_commission_release_id);
            }
          } else if (current === 'On Hold' && !existingReceiptHoldSource) {
            nextStatus = 'On Hold';
            nextReceiptHoldSource = null;
          }

          const currentReceiptHoldSource = existingReceiptHoldSource || null;
          if (nextStatus !== current || nextReceiptHoldSource !== currentReceiptHoldSource) {
            await connection.query(
              `
                UPDATE lot_project_commission_releases
                SET
                  release_status = ?,
                  external_receipt_hold_source_release_id = ?
                WHERE lot_project_commission_release_id = ?
                  AND lot_project_commission_id = ?
              `,
              [
                nextStatus,
                nextReceiptHoldSource,
                release.lot_project_commission_release_id,
                commission.lot_project_commission_id,
              ]
            );
            release.release_status = nextStatus;
            release.external_receipt_hold_source_release_id = nextReceiptHoldSource;
          }
        }
        continue;
      }

      await connection.query(
        `
          UPDATE lot_project_commission_releases
          SET release_status = CASE
            WHEN release_status IN ('Released', 'Cancelled', 'Earned on Cancellation', 'Forfeited on Cancellation') THEN release_status
            WHEN release_status = 'On Hold' THEN release_status
            WHEN release_stage = 'Retention' AND ? = 0 THEN 'On Hold'
            WHEN ? >= release_trigger_percent THEN 'Eligible'
            ELSE 'Pending'
          END
          WHERE lot_project_commission_id = ?
        `,
        [retentionReady ? 1 : 0, progress.paymentPercent, commission.lot_project_commission_id]
      );
    }
  }

  return {
    commissionCount: commissions.length,
    ...progress,
    cancellationFrozen,
  };
};



