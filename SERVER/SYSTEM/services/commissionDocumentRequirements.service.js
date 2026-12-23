import { tableExists } from '../controllers/Lot_Projects/_shared/lotProject.shared.js';

// Packages use the checklist saved on the buyer account, even after a resale.
export async function applyCombinedCommissionDocumentCounts(connection, rows) {
  const accountIds = [...new Set(rows.map(row => row.buyer_account_id || row.lot_project_account_id).filter(Boolean))];
  if (!accountIds.length || !(await tableExists(connection, 'lot_project_combination_accounts'))) return;
  const [checklists] = await connection.query(
    `SELECT link.account_id, link.documents, doc.document_id, doc.lot_project_client_document_status AS status
     FROM lot_project_combination_accounts link
     JOIN lot_project_accounts a ON a.lot_project_account_id = link.account_id
     LEFT JOIN lot_project_client_documents doc
       ON doc.lot_project_id = a.lot_project_id AND doc.lot_project_client_profile_id = a.lot_project_client_profile_id
       AND (doc.lot_project_account_id = a.lot_project_account_id OR doc.lot_project_account_id IS NULL)
     WHERE link.account_id IN (?)`, [accountIds]
  );
  const byAccount = new Map();
  for (const record of checklists) {
    const key = String(record.account_id);
    if (!byAccount.has(key)) {
      const documents = typeof record.documents === 'string' ? JSON.parse(record.documents) : record.documents;
      const required = new Set(documents.filter(doc => Number(doc.is_required) === 1).map(doc => Number(doc.document_id || doc.id)));
      byAccount.set(key, { required, completed: new Set() });
    }
    if (['Submitted', 'Approved'].includes(record.status)) byAccount.get(key).completed.add(Number(record.document_id));
  }
  for (const row of rows) {
    const checklist = byAccount.get(String(row.buyer_account_id || row.lot_project_account_id));
    if (!checklist) continue;
    row.required_document_count = checklist.required.size;
    row.completed_required_document_count = [...checklist.required].filter(id => checklist.completed.has(id)).length;
  }
}
