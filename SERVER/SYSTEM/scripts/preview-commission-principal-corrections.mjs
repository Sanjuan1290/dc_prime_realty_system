import { db } from '../db/connect.js';
import { columnExists, plainDate, todayDateOnly } from '../controllers/Lot_Projects/_shared/lotProject.shared.js';
import { getAccountPaymentProgress, groupAccountPayments, loadProjectAccountReportLedger } from '../controllers/Lot_Projects/Dashboard/accountReportLedger.js';

const today = todayDateOnly();
const projectArgument = process.argv[2];
const projectFilter = projectArgument ? Number(projectArgument) : null;
let connection;

const proposeStage = (stage, progress, cancelled) => {
  const stored = stage.release_status;
  const reached = progress.paymentPercent >= Number(stage.release_trigger_percent)
    && (stage.release_stage !== 'Retention' || progress.paymentComplete);
  if (['Released', 'Cancelled', 'On Hold'].includes(stored)) {
    return { proposed: stored, reached, review: !reached && ['Released', 'On Hold'].includes(stored) };
  }
  if (cancelled) {
    return { proposed: reached ? (stored === 'Forfeited on Cancellation' ? 'On Hold' : 'Earned on Cancellation')
      : 'Forfeited on Cancellation', reached };
  }
  return { proposed: reached ? stored : stage.release_stage === 'Retention' ? 'On Hold' : 'Pending', reached };
};

try {
  if (process.argv.length > 3 || (projectArgument && (!Number.isSafeInteger(projectFilter) || projectFilter <= 0))) {
    throw new Error('Usage: node scripts/preview-commission-principal-corrections.mjs [project-id]');
  }
  connection = await db.getConnection();
  await connection.query('START TRANSACTION READ ONLY');
  const hasFrozen = await columnExists(connection, 'lot_project_accounts', 'commission_payment_percent_at_cancellation');
  const [rows] = await connection.query(
    `SELECT c.lot_project_id, a.lot_project_account_id, a.account_status,
           ${hasFrozen ? 'a.commission_payment_percent_at_cancellation' : 'NULL'} AS frozen_percent,
           c.lot_project_commission_id, c.payment_percent, r.lot_project_commission_release_id,
           r.release_stage, r.release_trigger_percent, r.release_status
     FROM lot_project_commissions c
     JOIN lot_project_accounts a ON a.lot_project_id = c.lot_project_id
       AND a.lot_project_listing_id = c.lot_project_listing_id
       AND a.lot_project_client_profile_id = c.lot_project_client_profile_id
       AND (c.lot_project_account_id IS NULL OR a.lot_project_account_id = c.lot_project_account_id)
     LEFT JOIN lot_project_commission_releases r ON r.lot_project_commission_id = c.lot_project_commission_id
     ${projectFilter ? 'WHERE c.lot_project_id = ?' : ''}
     ORDER BY c.lot_project_id, a.lot_project_account_id, c.lot_project_commission_id, r.lot_project_commission_release_id`,
    projectFilter ? [projectFilter] : [],
  );
  const byProject = new Map();
  for (const row of rows) {
    if (!byProject.has(row.lot_project_id)) byProject.set(row.lot_project_id, new Map());
    const byAccount = byProject.get(row.lot_project_id);
    const key = String(row.lot_project_account_id);
    if (!byAccount.has(key)) byAccount.set(key, []);
    byAccount.get(key).push(row);
  }

  let affected = 0;
  let skipped = 0;
  for (const [projectId, byAccount] of byProject) {
    const ledger = await loadProjectAccountReportLedger(connection, projectId, today);
    const accounts = new Map(ledger.accounts.map(account => [String(account.account_id), account]));
    const payments = groupAccountPayments(ledger.payments);
    for (const [accountId, stages] of byAccount) {
      const account = accounts.get(accountId);
      const status = stages[0].account_status;
      const cancelled = ['cancelled', 'deletion_pending'].includes(status);
      const cutoff = cancelled ? plainDate(account?.cancellation_date || account?.cancelled_at, null) : today;
      const progress = account && cutoff ? getAccountPaymentProgress(account, payments.get(accountId) || [], cutoff) : null;
      const recordedCash = Number(account?.cash_collected_at_cancellation);
      if (!progress?.tcp || (cancelled && (!Number(account.soa_selected_tcp) || progress.verifiedCash !== recordedCash))) {
        skipped += 1;
        console.log(JSON.stringify({ projectId, accountId, skipped: 'Original contract or cutoff payments are missing or do not reconcile' }));
        continue;
      }
      const differences = new Map();
      for (const stage of stages) {
        const id = stage.lot_project_commission_id;
        if (!differences.has(id)) differences.set(id, { commissionId: id, storedPercent: Number(stage.payment_percent), stages: [] });
        if (!stage.lot_project_commission_release_id) continue;
        const change = proposeStage(stage, progress, cancelled);
        if (change.proposed !== stage.release_status || change.review) differences.get(id).stages.push({
          releaseId: stage.lot_project_commission_release_id, stage: stage.release_stage,
          trigger: Number(stage.release_trigger_percent), stored: stage.release_status, ...change,
        });
      }
      const saved = stages[0].frozen_percent;
      const changes = [...differences.values()].filter(row => row.storedPercent !== progress.paymentPercent || row.stages.length);
      if (changes.length || (cancelled && (saved == null || Number(saved) !== progress.paymentPercent))) {
        affected += 1;
        console.log(JSON.stringify({ projectId, accountId, cutoff, status, storedCancellationPercent: saved,
          proposedPercent: progress.paymentPercent, principalPaid: progress.principalPaid, verifiedCash: progress.verifiedCash, changes }));
      }
    }
  }
  console.log(JSON.stringify({ readOnly: true, accountsReviewed: [...byProject.values()].reduce((count, rows) => count + rows.size, 0), affected, skipped }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (connection) {
    try { await connection.rollback(); } finally { connection.release(); }
  }
  await db.end();
}
