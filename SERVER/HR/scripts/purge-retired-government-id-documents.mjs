import '../config/environment.js';
import { db } from '../db/connect.js';
import { removeDocument } from '../services/governmentIdStorage.service.js';
import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';

const days = Number(process.env.HR_ID_DOCUMENT_RETENTION_DAYS);
const reference = process.env.HR_ID_RETENTION_POLICY_REFERENCE?.trim();
const apply = process.argv.includes('--apply');
if (!Number.isInteger(days) || days < 1 || days > 36500 || !reference || reference.length > 180) {
  await db.end();
  throw new Error('Configure the approved retention period and policy reference before running document disposal.');
}

let completed = 0;
try {
  const [eligible] = await db.query(`SELECT id FROM employee_government_id_documents
    WHERE (document_status IN ('removed','replaced') AND retired_at <= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY))
      OR (document_status='purged' AND purged_at IS NULL)
    ORDER BY id LIMIT 100`, [days]);
  if (!apply) {
    console.log(`Eligible retired ID documents in this batch: ${eligible.length}.`);
  } else {
    for (const { id } of eligible) {
      const connection = await db.getConnection();
      let storageKey;
      try {
        await connection.beginTransaction();
        const [[row]] = await connection.query(`SELECT d.id,d.storage_key,d.document_status,d.purged_at,d.government_id,g.employee_id,
          d.retired_at <= DATE_SUB(CURRENT_TIMESTAMP, INTERVAL ? DAY) AS expired
          FROM employee_government_id_documents d JOIN employee_government_ids g ON g.id=d.government_id
          WHERE d.id=? FOR UPDATE`, [days, id]);
        if (row?.document_status === 'purged' && !row.purged_at) storageKey = row.storage_key;
        if (row?.expired && ['removed', 'replaced'].includes(row.document_status)) {
          storageKey = row.storage_key;
          await connection.query("UPDATE employee_government_id_documents SET wrapped_key=NULL,document_status='purged' WHERE id=?", [id]);
          await writeAuditLog(connection, null, {
            module: 'Employees', action: 'government_id.document_purged', title: 'Retired government ID document key destroyed',
            entityType: 'government_id_document', entityId: String(id),
            metadata: { employeeId: row.employee_id, recordId: row.government_id, previousStatus: row.document_status, policy: reference },
          });
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
      if (storageKey) {
        await removeDocument(storageKey);
        await db.query('UPDATE employee_government_id_documents SET purged_at=CURRENT_TIMESTAMP WHERE id=? AND purged_at IS NULL', [id]);
        completed++;
      }
    }
    console.log(`Completed document disposal for ${completed} retired file(s).`);
  }
} finally {
  await db.end();
}
