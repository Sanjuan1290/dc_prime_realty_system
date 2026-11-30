import { writeAuditLog } from '../controllers/System/auditLogs.controller.js';
import { governmentIdError, readDocument, removeDocument, seal, storeDocument, unseal } from './governmentIdStorage.service.js';

const ID_TYPES = ['sss', 'philhealth', 'pagibig', 'tin', 'national_id', 'passport', 'drivers_license', 'other'];
const REVIEW_STATUSES = ['pending_hr_review', 'hr_reviewed', 'needs_update', 'rejected'];
const error = (message, code = 'HR_ID_INVALID_RECORD') => governmentIdError(400, code, message);
const missing = () => governmentIdError(404, 'HR_ID_NOT_FOUND', 'Government ID record or document was not found.');
const conflict = message => governmentIdError(409, 'HR_ID_STATE_CHANGED', message);
const text = (value, max) => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw error('Check the length and format of the identification details.');
  return value.trim() || null;
};
const optionalDate = value => {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw error('Enter a valid identification date.');
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value || value < '1000-01-01') throw error('Enter a valid identification date.');
  return value;
};
const idScope = (employeeId, idType) => `employee:${employeeId}:${idType}`;

const metadata = `id, id_type, number_last_four, (number_encrypted IS NOT NULL) AS has_number, registered_name, issued_on, expires_on, remarks,
  review_status, reviewed_at, reviewed_by, review_remarks, created_at, updated_at`;
const documentMetadata = `id, government_id, download_name, mime_type, file_size, uploaded_by,
  uploaded_at, version, replaces_id, document_status, retired_by, retired_at, retirement_reason, purged_at`;

async function audit(connection, req, action, title, employeeId, recordId, documentId = null, details = {}) {
  await writeAuditLog(connection, req, {
    action: `government_id.${action}`, module: 'Employees', title,
    entityType: documentId ? 'government_id_document' : 'government_id',
    entityId: String(documentId || recordId),
    metadata: { employeeId, recordId, documentId, ...details },
  });
}

export async function listGovernmentIds(connection, employeeId) {
  const [[employee]] = await connection.query('SELECT employee_id FROM employees WHERE employee_id=?', [employeeId]);
  if (!employee) throw missing();
  const [ids] = await connection.query(`SELECT ${metadata} FROM employee_government_ids WHERE employee_id=? ORDER BY id_type`, [employeeId]);
  const [documents] = await connection.query(`SELECT ${documentMetadata.split(',').map(field => `d.${field.trim()}`).join(', ')}
    FROM employee_government_id_documents d JOIN employee_government_ids g ON g.id=d.government_id
    WHERE g.employee_id=? ORDER BY d.uploaded_at DESC,d.id DESC`, [employeeId]);
  return ids.map(({ number_last_four, ...record }) => ({
    ...record,
    number_masked: number_last_four ? `•••• ${number_last_four}` : record.has_number ? '••••' : null,
    documents: documents.filter(document => document.government_id === record.id),
  }));
}

async function findRecord(connection, employeeId, id, lock = false) {
  const [[record]] = await connection.query(`SELECT id,id_type,number_encrypted,review_status FROM employee_government_ids
    WHERE employee_id=? AND id=?${lock ? ' FOR UPDATE' : ''}`, [employeeId, id]);
  if (!record) throw missing();
  return record;
}

async function findDocument(connection, recordId, documentId, lock = false) {
  const [[document]] = await connection.query(`SELECT * FROM employee_government_id_documents
    WHERE government_id=? AND id=?${lock ? ' FOR UPDATE' : ''}`, [recordId, documentId]);
  if (!document || document.document_status === 'purged') throw missing();
  return document;
}

async function lockGovernmentIdType(connection, employeeId, idType) {
  if (!ID_TYPES.includes(idType)) throw error('Select a supported identification category.');
  const [[employee]] = await connection.query('SELECT employee_id FROM employees WHERE employee_id=? FOR UPDATE', [employeeId]);
  if (!employee) throw missing();
  const [[record]] = await connection.query('SELECT * FROM employee_government_ids WHERE employee_id=? AND id_type=? FOR UPDATE', [employeeId, idType]);
  return record;
}

export async function saveGovernmentId(connection, req, employeeId, idType, body = {}) {
  const previous = await lockGovernmentIdType(connection, employeeId, idType);
  const registeredName = text(body.registered_name, 180);
  const issued = optionalDate(body.issued_on);
  const expires = optionalDate(body.expires_on);
  if (issued && expires && expires < issued) throw error('Expiration cannot be before the issue date.');
  const remarks = text(body.remarks, 1000);
  const updateNumber = Object.hasOwn(body, 'id_number');
  const number = updateNumber ? text(body.id_number, 80) : null;
  if (number && !/^[A-Za-z0-9][A-Za-z0-9 .-]*$/.test(number)) throw error('Check the identification number format.');
  const encrypted = updateNumber ? (number ? seal(Buffer.from(number), idScope(employeeId, idType)) : null) : previous?.number_encrypted ?? null;
  const compact = number?.replace(/[^\da-z]/gi, '') || '';
  const lastFour = updateNumber ? (compact.length > 4 ? compact.slice(-4) : null) : previous?.number_last_four ?? null;
  const [active] = previous ? await connection.query(
    "SELECT id FROM employee_government_id_documents WHERE government_id=? AND document_status='active' LIMIT 1", [previous.id]
  ) : [[]];
  const status = active.length ? 'pending_hr_review' : encrypted || registeredName || issued || expires || remarks ? 'details_added' : 'not_provided';
  const values = [encrypted, lastFour, registeredName, issued, expires, remarks, status];
  let id = previous?.id;
  if (previous) {
    await connection.query(`UPDATE employee_government_ids SET number_encrypted=?,number_last_four=?,registered_name=?,
      issued_on=?,expires_on=?,remarks=?,review_status=?,reviewed_at=NULL,reviewed_by=NULL,review_remarks=NULL WHERE id=?`, [...values, id]);
  } else {
    const [result] = await connection.query(`INSERT INTO employee_government_ids
      (number_encrypted,number_last_four,registered_name,issued_on,expires_on,remarks,review_status,employee_id,id_type)
      VALUES (?,?,?,?,?,?,?,?,?)`, [...values, employeeId, idType]);
    id = result.insertId;
  }
  await audit(connection, req, previous ? 'updated' : 'created', previous ? 'Government ID updated' : 'Government ID created', employeeId, id, null, {
    idType, numberChanged: updateNumber, previousStatus: previous?.review_status || null, newStatus: status,
  });
  return { id };
}

export async function saveGovernmentIdDocumentByType(connection, req, employeeId, idType, upload, onRollback) {
  const existing = await lockGovernmentIdType(connection, employeeId, idType);
  let recordId = existing?.id;
  if (!recordId) {
    const [result] = await connection.query('INSERT INTO employee_government_ids (employee_id,id_type) VALUES (?,?)', [employeeId, idType]);
    recordId = result.insertId;
    await audit(connection, req, 'created', 'Government ID created for document upload', employeeId, recordId, null, { idType });
  }
  const document = await saveGovernmentIdDocument(connection, req, employeeId, recordId, upload, onRollback);
  return { ...document, record_id: recordId };
}

export async function revealGovernmentId(connection, req, employeeId, id) {
  const record = await findRecord(connection, employeeId, id);
  if (!record.number_encrypted) return { id_number: null };
  const number = unseal(record.number_encrypted, idScope(employeeId, record.id_type)).toString('utf8');
  await audit(connection, req, 'number_revealed', 'Full government ID number revealed', employeeId, id);
  return { id_number: number };
}

export async function saveGovernmentIdDocument(connection, req, employeeId, recordId, { bytes, mimeType, filename, replacesId, reason }, onRollback) {
  const record = await findRecord(connection, employeeId, recordId, true);
  const previous = replacesId ? await findDocument(connection, recordId, replacesId, true) : null;
  if (previous && previous.document_status !== 'active') throw conflict('Refresh the identification record before replacing this document.');
  if (previous && !text(reason, 1000)) throw error('Enter a document replacement reason.');
  const actor = req.authUser.id;
  const { storageKey, wrappedKey } = await storeDocument(bytes);
  onRollback.push(() => removeDocument(storageKey));
  const [insert] = await connection.query(`INSERT INTO employee_government_id_documents
    (government_id,download_name,storage_key,wrapped_key,mime_type,file_size,uploaded_by,version,replaces_id)
    VALUES (?,?,?,?,?,?,?,?,?)`, [recordId, filename, storageKey, wrappedKey, mimeType, bytes.length, actor, (previous?.version || 0) + 1, replacesId || null]);
  const status = previous ? 'pending_hr_review' : 'document_uploaded';
  if (previous) await connection.query(`UPDATE employee_government_id_documents SET document_status='replaced',
    retired_at=CURRENT_TIMESTAMP,retired_by=?,retirement_reason=? WHERE id=?`, [actor, reason, previous.id]);
  await resetReview(connection, recordId, status);
  await audit(connection, req, previous ? 'document_replaced' : 'document_uploaded', previous ? 'Government ID document replaced' : 'Government ID document uploaded', employeeId, recordId, insert.insertId, {
    replacedDocumentId: previous?.id || null, previousStatus: record.review_status, newStatus: status,
  });
  return { id: insert.insertId, status };
}

const resetReview = (connection, id, status) => connection.query(`UPDATE employee_government_ids
  SET review_status=?,reviewed_at=NULL,reviewed_by=NULL,review_remarks=NULL WHERE id=?`, [status, id]);

export async function deleteGovernmentIdDocument(connection, req, employeeId, recordId, documentId, reason) {
  const record = await findRecord(connection, employeeId, recordId, true);
  const document = await findDocument(connection, recordId, documentId, true);
  if (document.document_status !== 'active') throw conflict('This document has already been retired.');
  const note = text(reason, 1000);
  if (!note) throw error('Enter a document removal reason.');
  await connection.query(`UPDATE employee_government_id_documents SET document_status='removed',
    retired_at=CURRENT_TIMESTAMP,retired_by=?,retirement_reason=? WHERE id=?`, [req.authUser.id, note, documentId]);
  const [[remaining]] = await connection.query(`SELECT EXISTS(SELECT 1 FROM employee_government_id_documents
    WHERE government_id=? AND document_status='active') AS has_documents FROM employee_government_ids WHERE id=?`, [recordId, recordId]);
  const status = remaining.has_documents ? 'pending_hr_review' : 'needs_update';
  await resetReview(connection, recordId, status);
  await audit(connection, req, 'document_deleted', 'Government ID document removed', employeeId, recordId, documentId, {
    previousStatus: record.review_status, newStatus: status,
  });
}

export async function reviewGovernmentId(connection, req, employeeId, recordId, { status, remarks } = {}) {
  const record = await findRecord(connection, employeeId, recordId, true);
  const note = text(remarks, 1000);
  if (!REVIEW_STATUSES.includes(status) || (['needs_update', 'rejected'].includes(status) && !note)) throw error('Select a review status and include a reason for a rejection or replacement request.');
  const [active] = await connection.query("SELECT id FROM employee_government_id_documents WHERE government_id=? AND document_status='active' ORDER BY id", [recordId]);
  if (['pending_hr_review', 'hr_reviewed', 'rejected'].includes(status) && !active.length) throw conflict('Upload a supporting document before reviewing this record.');
  await connection.query(`UPDATE employee_government_ids SET review_status=?,review_remarks=?,
    reviewed_by=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=?`, [status, note, req.authUser.id, recordId]);
  await audit(connection, req, status === 'rejected' ? 'document_rejected' : 'document_reviewed', 'Government ID review recorded', employeeId, recordId, null, {
    previousStatus: record.review_status, newStatus: status, activeDocumentIds: active.map(row => row.id),
  });
  return { status };
}

export async function deliverGovernmentIdDocument(connection, req, employeeId, recordId, documentId, download) {
  await findRecord(connection, employeeId, recordId);
  const row = await findDocument(connection, recordId, documentId);
  const bytes = await readDocument(row);
  await audit(connection, req, download ? 'document_downloaded' : 'document_viewed', download ? 'Government ID document downloaded' : 'Government ID document viewed', employeeId, recordId, documentId);
  return { bytes, filename: row.download_name, mimeType: row.mime_type };
}
