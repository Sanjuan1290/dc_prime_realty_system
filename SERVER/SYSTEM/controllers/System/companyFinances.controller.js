import {buildSignedFinanceCsv} from '../../services/financeTransferCsv.js';
import { db } from '../../db/connect.js';
import { writeAuditLog } from './auditLogs.controller.js';
import { loadFinanceSummary, loadFinanceTransactionUnit, validateFinanceEntry, dateOnly } from '../../services/companyFinances.service.js';
import { parseFinanceExportFilters, selectFinanceExportRows, buildFinanceExportSnapshot } from '../../services/companyFinanceExport.service.js';
const respondError=(res,e,fallback='Unable to save company finances.')=>res.status(e.statusCode||500).json({success:false,code:e.code||'FINANCE_ERROR',message:e.statusCode?e.message:fallback});
const bad=(msg,code='FINANCE_INVALID',statusCode=400)=>Object.assign(new Error(msg),{code,statusCode});
// Each live export must pass the actual source consistency checks.
const transferApproved=report=>report?.balance_verified===true;
const id=(value)=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<1)throw bad('Invalid record.');return n};
const withTransaction=async(req,res,run)=>{
  const connection=await db.getConnection();
  try {await connection.beginTransaction();const data=await run(connection);await connection.commit();return res.json({success:true,data});}
  catch(e){try{await connection.rollback()}catch{}return respondError(res,e)}finally{connection.release()}
};
const audit=async(connection,req,title,entityId,metadata)=>writeAuditLog(connection,req,{
  actor:req.authUser,action:'update',module:'Company Finances',entityType:'company_finance',
  entityId:String(entityId),entityLabel:title,title,description:title,metadata,
});

export const overview=async(req,res)=>{
  try{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const to=dateOnly(req.query.to||today);
    const from=dateOnly(req.query.from||`${to.slice(0,7)}-01`);
    const data=await loadFinanceSummary(db,{from,to,page:req.query.page ?? 1});
    return res.json({success:true,data:{...data,transfer_export_ready:transferApproved(data,to)}});
  }catch(e){return respondError(res,e)}
};

export const transactionUnit = async (req, res) => {
  try {
    const data = await loadFinanceTransactionUnit(db, req.params.source, req.params.id);
    return res.json({ success: true, data });
  } catch (error) {
    return respondError(res, error, 'Unable to load the property unit.');
  }
};

/** Export the complete filtered set as one signed Finance CSV. */
export const exportTransactions = async(req,res)=>{
  try {
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const requestedTo=dateOnly(req.query.to||today),to=requestedTo>today?today:requestedTo;
    const from=dateOnly(req.query.from||`${to.slice(0,7)}-01`);
    if(from>to)throw bad('From date cannot be after To date.');
    if(String(req.query.format||'csv')!=='csv'||String(req.query.profile||'transfer')!=='transfer')throw bad('Only Export to Finance CSV is available.');
    const filters=parseFinanceExportFilters(req.query),data=await loadFinanceSummary(db,{from,to,allTransactions:true});
    if(!transferApproved(data))throw bad('Resolve the Company Finances balance warnings before exporting payments for Finance.','FINANCE_EXPORT_NOT_RECONCILED',409);
    const selected=selectFinanceExportRows(data.transactions,filters);
    if(selected.length>500)throw bad('Choose a smaller date range: at most 500 payments per file.','FINANCE_EXPORT_TOO_LARGE',413);
    const snapshot=buildFinanceExportSnapshot({transactions:data.transactions,from,to,filters,overview:data});
    if(!snapshot.manifest.reconciled)throw bad('Finance warnings or incomplete HR reconciliation prevent an export.','FINANCE_EXPORT_NOT_RECONCILED',409);
    const bytes=buildSignedFinanceCsv(snapshot);
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename="DCP-Company-Finances-${from}-to-${to}-finance.csv"`);
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    return res.send(bytes);
  }catch(e){return respondError(res,e)}
};

export const categories=async(_req,res)=>{
  try {const [rows]=await db.query('SELECT id,kind,name,protected,is_active FROM company_finance_categories ORDER BY kind,name');return res.json({success:true,data:rows})}catch(e){return respondError(res,e)}
};
const validateCategory=async(connection,entry,originalCategoryId)=>{
  const [rows]=await connection.query('SELECT kind,is_active FROM company_finance_categories WHERE id=?',[entry.categoryId]);
  if(!rows.length||rows[0].kind!==entry.kind||(!Number(rows[0].is_active)&&entry.categoryId!==Number(originalCategoryId)))throw bad('Choose an active category matching Income or Expense.');
};
export const updateTransaction=(req,res)=>withTransaction(req,res,async connection=>{
  const txid=id(req.params.id);const [rows]=await connection.query('SELECT * FROM company_finance_transactions WHERE id=? FOR UPDATE',[txid]);
  if(!rows.length||rows[0].status!=='posted')throw bad('Only active manual transactions can be edited.','NOT_EDITABLE',409);
  const prev=rows[0]; const entry=validateFinanceEntry(req.body||{});
  if(entry.kind!==prev.kind)throw bad('Income and Expense types cannot be changed while editing.','FINANCE_TYPE_LOCKED',409);
  await validateCategory(connection,entry,prev.category_id);
  await connection.query(`UPDATE company_finance_transactions SET category_id=?,kind=?,amount=?,transaction_date=?,description=?,notes=?,updated_by_user_id=? WHERE id=?`,
    [entry.categoryId,entry.kind,entry.amount,entry.transactionDate,entry.description,entry.notes,req.authUser.id,txid]);
  await audit(connection,req,'Manual Transaction Corrected',txid,{before:{kind:prev.kind,amount:prev.amount,transaction_date:prev.transaction_date,category_id:prev.category_id},after:entry});
  return {id:txid,...entry};
});
export const voidTransaction=(req,res)=>withTransaction(req,res,async connection=>{
  const txid=id(req.params.id);const reason=String(req.body?.reason||'').trim();
  if(reason.length<5||reason.length>500)throw bad('Enter a reason for removing this transaction (5–500 characters).');
  const [result]=await connection.query(`UPDATE company_finance_transactions SET status='void',void_reason=?,voided_at=CURRENT_TIMESTAMP,voided_by_user_id=? WHERE id=? AND status='posted'`,[reason,req.authUser.id,txid]);
  if(result.affectedRows!==1)throw bad('This manual transaction is no longer active.','NOT_EDITABLE',409);
  await audit(connection,req,'Manual Transaction Voided',txid,{reason});return {id:txid,status:'void'};
});

