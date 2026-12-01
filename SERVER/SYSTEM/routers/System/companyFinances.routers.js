import express from 'express';
import { authenticateUser, requirePermission } from '../../middleware/auth.middleware.js';
import { PERMISSIONS } from '../../config/permissions.js';
import * as finance from '../../controllers/System/companyFinances.controller.js';
const router=express.Router();
router.use(authenticateUser);
router.get('/overview',requirePermission(PERMISSIONS.COMPANY_FINANCES_VIEW),finance.overview);
router.get('/transactions/export',requirePermission(PERMISSIONS.COMPANY_FINANCES_VIEW),finance.exportTransactions);
router.get('/transactions/:source/:id/unit',requirePermission(PERMISSIONS.COMPANY_FINANCES_VIEW),finance.transactionUnit);
router.get('/categories',requirePermission(PERMISSIONS.COMPANY_FINANCES_VIEW),finance.categories);
router.post('/categories',requirePermission(PERMISSIONS.COMPANY_FINANCES_CATEGORIES),finance.createCategory);
router.put('/categories/:id',requirePermission(PERMISSIONS.COMPANY_FINANCES_CATEGORIES),finance.updateCategory);
router.post('/transactions',requirePermission(PERMISSIONS.COMPANY_FINANCES_RECORD),(_req,res)=>res.status(409).json({success:false,code:'MANUAL_ENTRIES_MOVED',message:'Record new income and expenses in Finance. Existing Company Finances entries remain available for review and correction.'}));
router.put('/transactions/:id',requirePermission(PERMISSIONS.COMPANY_FINANCES_EDIT),finance.updateTransaction);
router.post('/transactions/:id/void',requirePermission(PERMISSIONS.COMPANY_FINANCES_EDIT),finance.voidTransaction);
export default router;

