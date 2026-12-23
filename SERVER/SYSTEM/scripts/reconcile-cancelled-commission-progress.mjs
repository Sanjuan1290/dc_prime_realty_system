import { db } from '../db/connect.js';
import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { reconcilePreviouslyCancelledAccount } from '../services/lotProjectAccount.service.js';

const dryRun = !process.argv.includes('--apply');
let lastId = '0';
let reconciled = 0;
let skipped = 0;
let restoredStages = 0;

try {
  for (;;) {
    const [accounts] = await db.query(
      `SELECT CAST(lot_project_account_id AS CHAR) AS id
       FROM lot_project_accounts
       WHERE account_status = 'cancelled' AND commission_payment_percent_at_cancellation IS NULL
         AND lot_project_account_id > CAST(? AS UNSIGNED)
       ORDER BY lot_project_account_id LIMIT 100`,
      [lastId]
    );
    if (!accounts.length) break;
    for (const { id } of accounts) {
      const connection = await db.getConnection();
      try {
        await connection.beginTransaction();
        const result = await reconcilePreviouslyCancelledAccount(connection, id, { dryRun });
        if (result.skipped) {
          skipped += 1;
          console.log(`Account ${id}: ${result.skipped}`);
        } else {
          reconciled += 1;
          restoredStages += result.restoredStages;
          if (!dryRun) await writeAuditLog(connection, null, {
            action: 'system',
            module: 'Commissions',
            entityType: 'lot_project_account',
            entityId: id,
            title: 'Reconciled pre-refund commission progress',
            description: 'Restored reached milestones to review on the original buyer account.',
            metadata: result,
          });
        }
        if (dryRun || result.skipped) await connection.rollback();
        else await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      lastId = id;
    }
  }
  console.log(JSON.stringify({ dryRun, reconciled, restoredStages, skipped }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
