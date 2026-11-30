import express from 'express';
import {
  createEmployee,
  createEmployeeEmploymentChange,
  getEmployee,
  getEmployeeEmploymentHistoryDetails,
  getEmployeeProfilePhoto,
  getEmployees,
  previewEmployeeBarcode,
  regenerateEmployeeAttendanceBarcode,
  updateEmployee,
  updateEmployeeStatus,
} from '../../controllers/System/Employees/EmployeesSimple.controller.js';
import { authenticateUser, requirePermission } from '../../middleware/auth.middleware.js';
import { PERMISSIONS } from '../../config/permissions.js';
import governmentIds from './governmentIds.router.js';
import { db } from '../../db/connect.js';
import { approveInstallment, listInstallments } from '../../services/payrollInstallment.service.js';
import { addRecurringEarning, endRecurringEarning, listRecurringEarnings } from '../../services/payrollStatutory.service.js';

const router = express.Router();
router.use(authenticateUser);
router.use('/:employeeId/government-ids', governmentIds);
const compensationRoute = (method, write = false) => async (req, res, next) => {
  let connection;
  try {
    const ids = [req.params.employeeId, req.params.advanceId || req.params.earningId].filter(value => value !== undefined);
    if (ids.some(value => !/^[1-9]\d{0,9}$/.test(value) || Number(value) > 4294967295)) {
      return res.status(400).json({ message: 'Select a valid employee and compensation record.' });
    }
    const [employeeId, recordId] = ids.map(Number);
    connection = await db.getConnection();
    if (write) await connection.beginTransaction();
    const data = await (write ? method(connection, req, employeeId, recordId) : method(connection, employeeId));
    if (write) await connection.commit();
    res.set('Cache-Control', 'no-store').json({ success: true, data });
  } catch (error) {
    if (write && connection) await connection.rollback().catch(() => {});
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ code: 'COMPENSATION_REFERENCE_EXISTS', message: 'This compensation reference is already recorded.' });
    next(error);
  } finally {
    connection?.release();
  }
};
const compensationPermissions = [requirePermission(PERMISSIONS.EMPLOYEES_VIEW), requirePermission(PERMISSIONS.EMPLOYEE_COMPENSATION_MANAGE)];
router.get('/:employeeId/installment-plans', ...compensationPermissions, compensationRoute(listInstallments));
router.post('/:employeeId/installment-plans', ...compensationPermissions, compensationRoute(approveInstallment, true));
router.post('/:employeeId/installment-plans/:advanceId/approve', ...compensationPermissions, compensationRoute(approveInstallment, true));
router.get('/:employeeId/recurring-earnings', ...compensationPermissions, compensationRoute(listRecurringEarnings));
router.post('/:employeeId/recurring-earnings', ...compensationPermissions, compensationRoute(addRecurringEarning, true));
router.patch('/:employeeId/recurring-earnings/:earningId', ...compensationPermissions, compensationRoute(endRecurringEarning, true));
router.get('/', requirePermission(PERMISSIONS.EMPLOYEES_VIEW), getEmployees);
router.post('/employee-code-preview', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), previewEmployeeBarcode);
router.post('/barcode-preview', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), previewEmployeeBarcode); // Backward-compatible alias
router.get('/:employeeId/employment-history', requirePermission(PERMISSIONS.EMPLOYMENT_HISTORY_VIEW), getEmployeeEmploymentHistoryDetails);
router.post('/:employeeId/employment-changes', requirePermission(PERMISSIONS.EMPLOYEE_COMPENSATION_MANAGE), requirePermission(PERMISSIONS.EMPLOYMENT_CHANGE_CREATE), createEmployeeEmploymentChange);
router.get('/:employeeId/photo', requirePermission(PERMISSIONS.EMPLOYEES_VIEW), getEmployeeProfilePhoto);
router.get('/:employeeId', requirePermission(PERMISSIONS.EMPLOYEES_VIEW), getEmployee);
router.post('/', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), createEmployee);
router.put('/:employeeId', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), updateEmployee);
router.post('/:employeeId/regenerate-barcode', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), regenerateEmployeeAttendanceBarcode);
router.patch('/:employeeId/status', requirePermission(PERMISSIONS.EMPLOYEES_MANAGE), updateEmployeeStatus);
export default router;



