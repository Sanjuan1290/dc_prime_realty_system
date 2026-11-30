import express from 'express';
import { db } from '../../db/connect.js';
import { PERMISSIONS } from '../../config/permissions.js';
import { requirePermission } from '../../middleware/auth.middleware.js';
import {
  deleteGovernmentIdDocument, deliverGovernmentIdDocument, listGovernmentIds, revealGovernmentId,
  reviewGovernmentId, saveGovernmentId, saveGovernmentIdDocument, saveGovernmentIdDocumentByType,
} from '../../services/governmentIds.service.js';
import { documentTypes, governmentIdError, uploadLimit, validateIdentificationDocument } from '../../services/governmentIdStorage.service.js';

const router = express.Router({ mergeParams: true });
const integerId = value => {
  const id = Number(value);
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || id > 4294967295) {
    throw governmentIdError(400, 'HR_ID_INVALID_REFERENCE', 'Select a valid employee, government ID, or document.');
  }
  return id;
};
const route = (fn, { write = false, status = 200 } = {}) => async (req, res, next) => {
  let connection;
  let committing = false;
  const cleanup = [];
  try {
    const employeeId = integerId(req.params.employeeId);
    connection = await db.getConnection();
    if (write) await connection.beginTransaction();
    const result = await fn(connection, req, res, employeeId, cleanup);
    if (write) {
      committing = true;
      await connection.commit();
    }
    if (!res.headersSent) res.status(status).json({ success: true, data: result ?? null });
  } catch (error) {
    if (connection && write) {
      await connection.rollback().catch(() => {});
      if (!committing) {
        for (const action of cleanup) await action().catch(() => console.error('[HR] HR_ID_STORAGE_CLEANUP_FAILED'));
      }
    }
    next(error);
  } finally {
    connection?.release();
  }
};
const rawUpload = (req, res, next) => {
  try {
    if (!req.is(documentTypes)) return next(governmentIdError(415, 'HR_ID_UNSUPPORTED_FILE', 'Choose a JPG, PNG, or PDF document.'));
    express.raw({ type: documentTypes, limit: uploadLimit(), inflate: false })(req, res, next);
  } catch (error) {
    next(error);
  }
};
const decode = value => {
  try {
    return decodeURIComponent(value || '');
  } catch {
    throw governmentIdError(400, 'HR_ID_INVALID_FILE_METADATA', 'The file name or replacement reason is invalid.');
  }
};
const readUpload = async (req, _res, next) => {
  try {
    const mimeType = req.get('content-type').split(';')[0].trim().toLowerCase();
    const filename = await validateIdentificationDocument(req.body, mimeType, decode(req.get('X-Document-Name')));
    req.governmentIdUpload = { bytes: req.body, mimeType, filename };
    next();
  } catch (error) {
    next(error);
  }
};
const uploadMiddleware = [requirePermission(PERMISSIONS.GOVERNMENT_IDS_MANAGE), rawUpload, readUpload];

router.use(requirePermission(PERMISSIONS.EMPLOYEES_VIEW), requirePermission(PERMISSIONS.GOVERNMENT_IDS_VIEW));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
router.get('/', route((connection, _req, _res, employeeId) => listGovernmentIds(connection, employeeId)));
router.put('/types/:type', requirePermission(PERMISSIONS.GOVERNMENT_IDS_MANAGE), route(
  (connection, req, _res, employeeId) => saveGovernmentId(connection, req, employeeId, req.params.type, req.body), { write: true }
));
router.post('/types/:type/documents', ...uploadMiddleware, route(
  (connection, req, _res, employeeId, cleanup) => saveGovernmentIdDocumentByType(
    connection, req, employeeId, req.params.type, req.governmentIdUpload, cleanup
  ), { write: true, status: 201 }
));
router.get('/:recordId/number', requirePermission(PERMISSIONS.GOVERNMENT_IDS_REVEAL), route(
  (connection, req, _res, employeeId) => revealGovernmentId(connection, req, employeeId, integerId(req.params.recordId))
));
router.patch('/:recordId/review', requirePermission(PERMISSIONS.GOVERNMENT_IDS_REVIEW), route(
  (connection, req, _res, employeeId) => reviewGovernmentId(connection, req, employeeId, integerId(req.params.recordId), req.body), { write: true }
));
router.post('/:recordId/documents', ...uploadMiddleware, route(
  (connection, req, _res, employeeId, cleanup) => saveGovernmentIdDocument(connection, req, employeeId, integerId(req.params.recordId), {
      ...req.governmentIdUpload,
      replacesId: req.get('X-Replaces-Document') ? integerId(req.get('X-Replaces-Document')) : null,
      reason: decode(req.get('X-Replacement-Reason')),
    }, cleanup), { write: true, status: 201 }
));
router.get('/:recordId/documents/:documentId', route(async (connection, req, res, employeeId) => {
  const download = req.query.download === '1';
  const { bytes, filename, mimeType } = await deliverGovernmentIdDocument(
    connection, req, employeeId, integerId(req.params.recordId), integerId(req.params.documentId), download
  );
  // File bytes are consumed by the authenticated client. Direct navigation is an attachment.
  res.attachment(filename).type(mimeType).set({
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
  }).send(bytes);
}));
router.delete('/:recordId/documents/:documentId', requirePermission(PERMISSIONS.GOVERNMENT_IDS_MANAGE), route(
  (connection, req, _res, employeeId) => deleteGovernmentIdDocument(
    connection, req, employeeId, integerId(req.params.recordId), integerId(req.params.documentId), req.body?.reason
  ), { write: true }
));

export default router;
