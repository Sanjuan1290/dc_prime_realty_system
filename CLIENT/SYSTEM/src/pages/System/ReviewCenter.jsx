import { useAvailablePoll } from '../../../../shared/useApiAvailability.js'
import { systemAvailability } from '../../utils/apiClient.js'
import ConfirmActionModal from '../../components/Shared/ConfirmActionModal'
import {ReviewHistoryDialog,ReviewInformationDialog} from '../../components/Shared/ReviewDetailsDialogs'
import { AuditSeveritySelect, PriorityBadge, ReviewPriorityDialog, ReviewQueueFilters, priorityLabel, severityLabel } from '../../components/Shared/ReviewQueueControls'
import BulkListingReviewPanel from '../../components/Shared/BulkListingReviewPanel'
import ProtectedApprovalDialog from '../../components/Shared/ProtectedApprovalDialog'
import Pagination from '../../../../shared/Pagination'
import { DEFAULT_NAIVE_TIME_ZONE, formatPhilippineDateTime } from '../../utils/formatDateTime'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Navigate, useNavigate } from 'react-router-dom'
import {
  FiAlertTriangle,
  FiArrowLeft,
  FiCheckCircle,
  FiCheck,
  FiClock,
  FiInfo,
  FiExternalLink,
  FiRefreshCw,
  FiUserCheck,
  FiX,
} from 'react-icons/fi'
import StatusAlert from '../../components/Shared/StatusAlert'
import ReviewFormComparison from '../../components/Shared/ReviewFormComparison'
import SoaRestructuringComparison, { SoaRestructuringEvidence, SoaRestructuringSchedule } from '../../components/Shared/SoaRestructuringComparison'
import ReviewVersionedSpecial from '../../components/Shared/ReviewVersionedSpecial'
import ReviewSensitiveActionSummary from '../../components/Shared/ReviewSensitiveActionSummary'
import PaymentProofReviewFiles from '../../components/Shared/PaymentProofReviewFiles'
import ReviewSignedReceiptFile from '../../components/Shared/ReviewSignedReceiptFile'
import ReviewExtraRecordModal from '../../components/Shared/ReviewExtraRecordModal'
import NetworkImportReviewSummary from '../../components/Shared/NetworkImportReviewSummary'
import { formatSnapshotValue, isTechnicalReviewField as isTechnicalSnapshotField, matchSnapshotRecords, RECORD_STATE_STYLES, sameValue, snapshotFieldLabel } from '../../utils/reviewSnapshotFormat'
import { getReviewRecordLink } from '../../utils/reviewRecordLinks'
import useCurrentUser from '../../utils/useCurrentUser'
import { getDoubleCheckNotice, useFetch, useFetchPost } from '../../utils/useFetch'
import { DEPARTMENT_HEAD_ROLE, DEPARTMENT_STAFF_ROLES, PERMISSIONS, ROLE_LABELS, roleHasPermission } from '../../config/permissions'

const REVIEW_CENTER_ROLES = new Set(['super_admin','system_admin','auditor','marketing_head','sales_head','accounting_head','operations_head', ...DEPARTMENT_STAFF_ROLES])

const parseJson = (value) => {
  if (!value) return null
  if (typeof value === 'object') return value
  try { return JSON.parse(value) } catch { return null }
}

const titleCase = (value = '') => String(value || '').replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const reviewUser = (name, id) => name || (id ? `User #${id}` : '')
const fmtDate = (value) => formatPhilippineDateTime(value, { fallback: '—', timeZoneLabel: true })
const statusClass = (status = '') => {
  if (['closed', 'auditor_verified'].includes(status)) return 'bg-emerald-50 text-emerald-700 border-emerald-200'
  if (['audit_case_open', 'correction_required'].includes(status)) return 'bg-red-50 text-red-700 border-red-200'
  if (status === 'returned_for_correction') return 'bg-amber-50 text-amber-800 border-amber-200'
  if (['pending_auditor_review', 'pending_auditor_recheck'].includes(status)) return 'bg-amber-50 text-amber-800 border-amber-200'
  return 'bg-amber-50 text-amber-700 border-amber-200'
}

const REVIEW_STATUS_LABELS = Object.freeze({
  pending_head_review: 'Awaiting Department Head Review',
  returned_for_correction: 'Returned for Correction',
  pending_auditor_review: 'Awaiting Auditor Review',
  audit_case_open: 'Audit Case Open',
  correction_required: 'Correction Required',
  pending_auditor_recheck: 'Awaiting Verification',
  closed: 'Audit Complete',
  auditor_verified: 'Audit Complete',
})

// System Admin and Super Admin share the owner-level direct-entry path (stored
// as emergency_super_admin), so the label must name whoever actually entered it.
const auditCaseStatusLabel = (auditCase) => auditCase?.final_verified_at ? 'Verified & Closed' : auditCase?.status==='pending_auditor_recheck' ? 'Awaiting Verification' : auditCase?.resolved_at
  ? (auditCase.resolved_by_role ? `Resolved by ${ROLE_LABELS[auditCase.resolved_by_role] || titleCase(auditCase.resolved_by_role)}` : 'Resolution Recorded')
  : auditCase?.status === 'pending_system_admin_correction' ? 'Awaiting Correction / Resolution' : titleCase(auditCase?.status)

const directEntryRoleLabel = (review = {}) => (review?.initiated_by_role === 'system_admin' ? 'System Admin' : 'Super Admin')
const approvalTypeLabel = (review = {}) => (review?.approval_type === 'emergency_super_admin'
  ? `${directEntryRoleLabel(review)} direct entry`
  : APPROVAL_TYPE_LABELS[review?.approval_type] || titleCase(review?.approval_type))

// Review Center vocabulary: what reviewers see instead of saved field names.
const SNAPSHOT_LABELS = Object.freeze({
  name: 'Name',
  arrangement: 'Listing arrangement',
  combinationReference: 'Combination reference',
  unitIds: 'Unit IDs',
  description: 'Description',
  status: 'Status',
  groupType: 'Network Type',
  headUserId: 'Hierarchy Head',
  broker: 'Broker Details',
  broker_name: 'Broker Name',
  broker_license_number: 'Broker License Number',
  realty_name: 'Realty Name',
  broker_prc_number: 'PRC Number',
  rates: 'Project Rates',
  projectId: 'Project',
  lot_project_id: 'Project',
  poolRate: 'Pool Rate',
  seller_group_pool_rate: 'Pool Rate',
  companyProfitRate: 'Company Profit Rate',
  company_profit_rate: 'Company Profit Rate',
  divisionManagerRate: 'Division Manager Share',
  division_manager_rate: 'Division Manager Share',
  salesDirectorRate: 'Sales Director Share',
  sales_director_rate: 'Sales Director Share',
  unitManagerRate: 'Unit Manager Share',
  unit_manager_rate: 'Unit Manager Share',
  salesAgentRate: 'Sales Agent Share',
  sales_agent_rate: 'Sales Agent Share',
  externalAccount: 'External Representative',
  memberCountBefore: 'Members Before Import',
  importedCount: 'Members Imported',
  networkName: 'Network Name',
  processed: 'Imported Members',
  accredited_seller_id: 'Seller',
  row: 'Spreadsheet Row',
  listingId: 'Unit',
  listingIds: 'Units',
  unitCode: 'Unit Code',
  lotType: 'Lot Type',
  classification: 'Classification',
  lotAreaSqm: 'Lot Area (sqm)',
  installmentPricePerSqm: 'Installment Price / sqm',
  cashPricePerSqm: 'Cash Price / sqm',
  netSellingPrice: 'Net Selling Price',
  legalMiscRate: 'Legal / Misc Rate',
  legalMiscAmount: 'Legal / Misc Amount',
  reservationFee: 'Reservation Fee',
  annualInterestRate: 'Annual Interest Rate',
  cadastralLots: 'Cadastral Lot Numbers',
  documentRequirements: 'Document Requirements',
  documentCount: 'Document Requirements Count',
  listings: 'Imported Units and Prices',
  removedUnits: 'Removed Units and Prices',
  documentId: 'Document',
  isRequired: 'Required',
  responsibleParty: 'Responsible Party',
  oldUnitIds: 'Previous Unit Codes',
  soldSubstatus: 'Sold Status',
  importedRows: 'Imported Rows',
  batchReference: 'Import Reference',
  filename: 'File Name',
  paymentType: 'Payment Type',
  referenceId: 'Payment Reference',
  unitId: 'Unit',
  groupId: 'Network',
  sellerGroupId: 'Network',
  userId: 'Person',
  tcp: 'TCP',
  lmf: 'Legal / Misc Fee',
  dp: 'Down Payment',
})

// Import-only vocabulary applies equally for Auditor, Staff, Head, and Admin
// because they all use the same ReviewDetails component.
const IMPORT_SNAPSHOT_LABELS = Object.freeze({
  ...SNAPSHOT_LABELS,
  summary: 'Import Summary',
  total: 'Total Spreadsheet Rows',
  ready: 'Valid Rows Ready for Import',
  create: 'New Accounts Created',
  update: 'Existing Accounts Updated',
  existingUpdates: 'Existing Records Affected',
  transfer: 'Members Transferred',
  errors: 'Rows With Errors',
  warnings: 'Import Warnings',
  processed: 'Imported Members',
})

// Reading order for the common fields; everything else keeps its saved order.
const SNAPSHOT_FIELD_ORDER = ['name', 'groupType', 'status', 'broker', 'broker_name', 'broker_license_number', 'realty_name', 'broker_prc_number', 'headUserId', 'description', 'rates']

// Network project rates get one card per project, rates in a fixed order.
const PROJECT_RATE_FIELDS = Object.freeze([
  ['poolRate', 'seller_group_pool_rate', 'Pool Rate'],
  ['companyProfitRate', 'company_profit_rate', 'Company Profit'],
  ['divisionManagerRate', 'division_manager_rate', 'Division Manager Share'],
  ['salesDirectorRate', 'sales_director_rate', 'Sales Director Share'],
  ['unitManagerRate', 'unit_manager_rate', 'Unit Manager Share'],
  ['salesAgentRate', 'sales_agent_rate', 'Sales Agent Share'],
  ['status', 'seller_group_lot_project_rate_status', 'Status'],
])
const rateFieldValue = (record, [camel, snake]) => (record ? (record[camel] ?? record[snake]) : undefined)
const rateText = (value, isStatus) => {
  if (value === undefined) return 'Not recorded'
  if (value === null || value === '') return 'Not set'
  if (isStatus) return titleCase(value)
  return `${Number(value).toLocaleString('en-PH', { maximumFractionDigits: 4 })}%`
}

const ProjectRatesValue = ({ before = [], after = [], lookups = {}, showUnchanged = false }) => {
  const { entries } = matchSnapshotRecords(before, after)
  const shown = showUnchanged ? entries : entries.filter((entry) => entry.state !== 'unchanged')
  const hiddenCount = entries.length - shown.length
  if (!shown.length && !hiddenCount) return <p className="text-sm font-semibold italic text-slate-400">No accredited projects</p>
  return <div className="grid gap-3 md:grid-cols-2">
    {shown.map((entry) => {
      const record = entry.after || entry.before || {}
      const projectId = record.projectId ?? record.lot_project_id
      const projectName = lookups?.project?.[String(projectId)] || (projectId ? `Project #${projectId}` : 'Project')
      const style = RECORD_STATE_STYLES[entry.state]
      return <div key={`${projectId}-${entry.index}`} className={`rounded-xl border bg-white ${style.border}`}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
          <p className="text-sm font-black text-slate-900">{projectName}</p>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${style.badge}`}>{style.label}</span>
        </div>
        <dl className="grid gap-1.5 px-4 py-3">
          {PROJECT_RATE_FIELDS.map((field) => {
            const isStatus = field[2] === 'Status'
            const oldValue = rateFieldValue(entry.before, field)
            const newValue = rateFieldValue(entry.after, field)
            if (entry.state === 'changed' && !showUnchanged && sameValue(oldValue, newValue)) return null
            const shownValue = entry.state === 'removed' ? oldValue : newValue
            return <div key={field[2]} className="flex items-baseline justify-between gap-3 text-sm">
              <dt className="font-semibold text-slate-500">{field[2]}</dt>
              <dd className="text-right font-bold">
                {entry.state === 'changed' && !sameValue(oldValue, newValue)
                  ? <><span className="text-red-800 line-through decoration-red-300">{rateText(oldValue, isStatus)}</span><span className="px-1.5 text-slate-400">to</span><span className="text-emerald-900">{rateText(newValue, isStatus)}</span></>
                  : <span className={entry.state === 'removed' ? 'text-red-800 line-through decoration-red-300' : 'text-slate-900'}>{rateText(shownValue, isStatus)}</span>}
              </dd>
            </div>
          })}
        </dl>
      </div>
    })}
    {hiddenCount ? <p className="text-xs font-semibold text-slate-500 md:col-span-2">{hiddenCount} other {hiddenCount === 1 ? 'project is' : 'projects are'} unchanged.</p> : null}
  </div>
}

const SNAPSHOT_LIST_RENDERERS = Object.freeze({ rates: ProjectRatesValue })

const reviewStatusLabel = (status = '') => REVIEW_STATUS_LABELS[status] || titleCase(status)
const isRoutinePostActionReview = (status = '') => ['pending_head_review', 'pending_auditor_review'].includes(status)

// Guidance must reflect the actual workflow stage and viewer; it never grants an action.
export const reviewTaskGuidance = (review, role, canAct) => {
  if (!canAct) return { title: 'For your reference', detail: 'This review is not waiting for a decision from your account. You can inspect the saved record and review history.' }
  switch (review?.status) {
    case 'pending_auditor_review':
      if (review.entity_type === 'lot_project_listing_combination') {
        return { title: 'Review the listing change', detail: 'Check the affected units and compare Before and After. Select Mark as Reviewed if the change is correct, or Report Issue to open an Audit Case.' }
      }
      return { title: 'What you need to check', detail: 'Compare the saved Before and After values. If the change is correct, select Complete Review - No Issue Found. If something is wrong, select Report an Issue to open an Audit Case.' }
    case 'pending_auditor_recheck':
      return { title: 'Recheck the correction', detail: 'Compare the correction with the original finding. Verify the correction if it resolves the issue, or explain what still needs fixing.' }
    case 'pending_head_review':
      return { title: 'Review the saved change', detail: 'Check the recorded information. Confirm it if correct, or return it with a clear explanation of what needs correction.' }
    case 'returned_for_correction':
      return { title: 'Correct and resubmit', detail: 'Read the Department Head’s reason. Correct the affected record using the permitted workflow, then resubmit this review.' }
    case 'correction_required':
      return {title:'Apply Correction',detail:'Correct the record with a reason. The saved correction returns to the Auditor for independent verification.'}
    case 'audit_case_open':
      return { title: 'Follow up on the Audit Case', detail: 'Review the recorded finding and provide the response or decision available to your role.' }
    default:
      return { title: 'Review the saved record', detail: 'Check the recorded values and audit history. Only actions available to your role will be shown.' }
  }
}


const TextActionModal = ({ title, label, placeholder, confirmLabel, helper = '', tone = 'blue', onClose, onConfirm, busy,children=null,confirmDisabled=false }) => {
  const [text, setText] = useState('')
  const classes = tone === 'red' ? 'bg-red-600 hover:bg-red-700' : tone === 'emerald' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'
  return <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/60 p-4">
    <div role="dialog" aria-modal="true" aria-label={title} className="w-full max-w-xl rounded-3xl bg-white shadow-2xl">
      <header className="flex items-start justify-between border-b border-slate-200 p-5"><div><h3 className="text-xl font-black">{title}</h3><p className="mt-1 text-sm font-semibold text-slate-500">This response becomes part of the immutable review history.</p></div><button type="button" onClick={onClose} disabled={busy} className="rounded-xl border p-2"><FiX /></button></header>
      <div className="p-5"><label className="grid gap-2 text-sm font-black text-slate-700">{label}{helper ? <span className="text-xs font-semibold leading-5 text-slate-500">{helper}</span> : null}<textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} className="rounded-xl border border-slate-300 p-3 font-semibold outline-none focus:border-blue-400" /></label>{children}</div>
      <footer className="flex justify-end gap-2 border-t p-5"><button type="button" onClick={onClose} disabled={busy} className="h-11 rounded-xl border px-5 font-black">Cancel</button><button type="button" onClick={() => onConfirm(text.trim())} disabled={busy || confirmDisabled || text.trim().length < 5} className={`h-11 rounded-xl px-5 font-black text-white disabled:opacity-50 ${classes}`}>{busy ? 'Saving...' : confirmLabel}</button></footer>
    </div>
  </div>
}

const APPROVAL_TYPE_LABELS = {
  staff_entry: 'Staff entry',
  direct_audit: 'Direct Auditor review',
  head_self: 'Entered by Head',
  head_preapproved: 'Head pre-approved',
  head_confirmed: 'Head confirmed',
  head_corrected: 'Head corrected',
  head_edited_and_confirmed: 'Head edited and submitted to Auditor',
  emergency_super_admin: 'Super Admin direct entry',
}

export const ReviewDetails = ({ reviewId, onClose, onChanged }) => {
  const scanInterval = useAvailablePoll(systemAvailability, 5_000)
  const navigate = useNavigate()
  const { data: me } = useCurrentUser()
  const actor = me?.user || {}
  const [action, setAction] = useState(null)
  const [assigneeId,setAssigneeId]=useState('')
  const [severity,setSeverity]=useState('')
  const [showPriority,setShowPriority]=useState(false)
  const [showExtraPreview,setShowExtraPreview] = useState(false)
  const [showInformation,setShowInformation]=useState(false)
  const [showHistory,setShowHistory]=useState(false)
  const [notice, setNotice] = useState(null)
  // 4xx answers (no access, not found) are final, so do not retry them; a
  // retry would keep stale action buttons on screen while it waits.
  const query = useQuery({
    queryKey: ['workflow-review', actor.id || 0, actor.role || '', reviewId],
    queryFn: () => useFetch(`/workflow/reviews/${reviewId}`),
    refetchInterval: (result) => result.state.data?.data?.proofFiles?.some((file) => file.malwareScanStatus === 'pending') ? scanInterval : false,
  })
  const review = query.data?.data || null
  const auditCase = review?.auditCase || null
  const canAct = review?.viewer ? Boolean(review.viewer.canAct) : true
  const isHead = Boolean(review && canAct && DEPARTMENT_HEAD_ROLE[review.department] === actor.role)
  const isActingAuditor = actor.role === 'auditor' && canAct
  const mutation = useMutation({
    mutationFn: async ({ type, text = '', decision = '' }) => {
      if (type === 'head-confirm') return useFetchPost(`/workflow/reviews/${reviewId}/head-confirm`, { note: text || 'Confirmed — no mistake found.' }, { confirmationHandled: 'compact' })
      if (type === 'return') return useFetchPost(`/workflow/reviews/${reviewId}/return`, { reason: text }, { confirmationHandled: 'compact' })
      if (type === 'manual-resubmit') return useFetchPost(`/workflow/reviews/${reviewId}/resubmit-manual`, { correctionSummary: text }, { confirmationHandled: 'compact' })
      if (type === 'audit-verify') return useFetchPost(`/workflow/reviews/${reviewId}/auditor-verify`, { note: text || 'Verified — no issue found.' }, { confirmationHandled: 'compact' })
      if (type === 'resolve-with-notes') return useFetchPost(`/workflow/audit-cases/${auditCase.audit_case_id}/resolve-with-notes`, { notes: text }, { confirmationHandled: 'compact' })
      if (type === 'resolve-without-edit') return useFetchPost(`/workflow/audit-cases/${auditCase.audit_case_id}/resolve-with-notes`, { notes: text, resolutionMode: 'without_edit' }, { confirmationHandled: 'compact' })
      if(type==='correction-return')return useFetchPost(`/workflow/reviews/${reviewId}/correction-return`,{comments:text},{confirmationHandled:'compact'})
      if (type === 'open-case') return useFetchPost(`/workflow/reviews/${reviewId}/audit-case`, { finding: text,assigneeId:Number(assigneeId)||undefined,severity }, { confirmationHandled: 'compact' })
      throw new Error('Unknown workflow action.')
    },
    onSuccess: async (result) => {
      setNotice({ type: 'success', message: result.message })
      setAction(null)
      await onChanged?.()
      await query.refetch()
    },
    onError: async (error) => {
      setAction(null)
      // Someone else may have already acted (409). Reload so the page shows
      // the real stage instead of buttons that no longer apply.
      const previousStatus = review?.status
      await onChanged?.()
      const latest = await query.refetch()
      const latestStatus = latest?.data?.data?.status
      if (Number(error?.status || 0) === 409 && latestStatus && latestStatus !== previousStatus) {
        setNotice({ type: 'info', message: 'This review already moved to its next workflow stage. The latest status is now shown below.' })
        return
      }
      setNotice(getDoubleCheckNotice(error, 'Workflow action failed.'))
    },
  })

  const before = parseJson(review?.before_snapshot_json) || {}
  const after = parseJson(review?.after_snapshot_json) || {}
  const recordListingId = after?.listingId || before?.listingId || null
  const recordPaymentId = after?.paymentId || before?.paymentId || null
  const reviewActionKey = String(review?.action_key || '')
  const listingWorkflowAction = reviewActionKey === 'listing.documents.update'
    ? 'listing_documents_update_review'
    : 'listing_edit_review'
  const workflowAction = review?.entity_type === 'lot_project_payment'
    ? 'payment_correction'
    : review?.entity_type === 'lot_project_reservation'
      ? 'reservation_correction'
      : review?.entity_type === 'lot_project_account'
        ? 'reservation_entry_review'
        : review?.entity_type === 'lot_project_client_profile'
          ? 'buyer_profile_edit_review'
          : review?.entity_type === 'lot_project_buyer_form'
            ? 'buyer_form_review'
            : review?.entity_type === 'lot_project_commission'
              ? 'commission_stage_review'
              : review?.entity_type === 'lot_project_payment_proof'
                ? 'payment_proof_review'
                : review?.entity_type === 'lot_project_signed_receipt'
                  ? 'signed_receipt_review'
                  : review?.entity_type === 'lot_project_commission_account'
                    ? (reviewActionKey === 'commission.assigned_seller_change' ? 'seller_change_review'
                      : reviewActionKey === 'commission.adjust_unit_company_profit' ? 'company_profit_adjustment' : 'commission_adjustment')
                    : review?.entity_type === 'lot_project_penalty_schedule'
                      ? 'penalty_adjustment'
                      : review?.entity_type === 'lot_project_lmf_schedule'
                        ? 'lmf_correction'
                        : review?.entity_type === 'lot_project_settings'
                          ? 'project_settings_correction'
                          : review?.entity_type === 'lot_project_cancellation'
                            ? 'cancellation_review'
                            : review?.entity_type === 'lot_project_listing'
                              ? listingWorkflowAction
                              : review?.entity_type === 'lot_project_listing_import'
                                ? 'listing_import_review'
                                : review?.entity_type === 'seller_group_project_rates'
                                  ? 'network_rates_review'
                                  : review?.entity_type === 'seller_group'
                                    ? (reviewActionKey === 'network.status' ? 'network_status_review' : 'network_edit_review')
                                    : review?.entity_type === 'accredited_seller'
                                      ? 'seller_edit_review'
                                      : ''
  const isExtraPreview = ['lot_project_payment','lot_project_buyer_form','lot_project_network_profit_release'].includes(review?.entity_type) || ['network.members.import','network.members.import.undo'].includes(reviewActionKey)
  const isNetworkImportReview = reviewActionKey === 'network.members.import'
  const isCombinationReview = review?.entity_type === 'lot_project_listing_combination'
  const noIssueLabel = isCombinationReview ? 'Mark as Reviewed' : 'No Issue'
  const recordLink = getReviewRecordLink({
    review, actorRole: actor.role, reviewId, auditCaseId: auditCase?.audit_case_id,
    workflowAction, mode: 'view',
  })
  const correctionLink = getReviewRecordLink({
    review, actorRole: actor.role, reviewId, auditCaseId: auditCase?.audit_case_id,
    workflowAction, mode: 'correct',
  })
  const headRecordLink = isHead && review?.headEdit && !auditCase ? getReviewRecordLink({
    review, actorRole: actor.role, reviewId, workflowAction, mode: 'correct', headEdit: review.headEdit,
  }) : null
  const snapshotLabels = isNetworkImportReview ? IMPORT_SNAPSHOT_LABELS
    : review?.entity_type === 'lot_project_network_profit_release' ? {...SNAPSHOT_LABELS,amount:'Scheduled Release Amount'}
    : SNAPSHOT_LABELS
  const reviewSnapshotHidden = (key) => isTechnicalSnapshotField(key)
    || (reviewActionKey === 'payment.create' && ['paymentId', 'listingId'].includes(key))
    || (reviewActionKey === 'payment_proof.verify' && ['paymentId', 'listingId', 'proofId', 'proofSequence', 'proofStatus', 'malwareScanStatus'].includes(key))
  const recordActionLabel = reviewActionKey === 'soa.restructure' ? 'Open Buyer SOA' : review?.entity_type === 'lot_project_payment'
    ? 'Open Payment for Controlled Correction'
    : review?.entity_type === 'lot_project_reservation'
      ? 'Open Reservation Correction'
      : review?.entity_type === 'lot_project_account'
        ? 'Open Reservation'
        : review?.entity_type === 'lot_project_client_profile'
          ? 'Open Buyer Profile Correction'
          : review?.entity_type === 'lot_project_buyer_form'
            ? 'Open Buyer Form Decision'
            : review?.entity_type === 'lot_project_commission'
              ? 'Open Commission'
              : review?.entity_type === 'lot_project_payment_proof'
                ? 'Open Payment Proof Correction'
                : review?.entity_type === 'lot_project_signed_receipt'
                  ? 'Open Signed Receipt Correction'
                  : review?.entity_type === 'lot_project_commission_account'
                    ? (reviewActionKey === 'commission.assigned_seller_change' ? 'Open Seller / Commission' : 'Open Commission Adjustment')
                    : review?.entity_type === 'lot_project_penalty_schedule'
                      ? 'Open Penalty Adjustment'
                      : review?.entity_type === 'lot_project_lmf_schedule'
                        ? 'Open LMF Correction'
                        : review?.entity_type === 'lot_project_settings'
                          ? 'Open Project Settings Correction'
                          : review?.entity_type === 'lot_project_listing_import'
                            ? 'Open Listing Import History'
                            : review?.entity_type === 'seller_group_project_rates'
                              ? 'Open Network Rates'
                              : review?.entity_type === 'seller_group'
                                ? 'Open Network'
                                : review?.entity_type === 'accredited_seller'
                                  ? 'Open Accredited Seller'
                                  : ['lot_project_cancellation', 'lot_project_listing'].includes(review?.entity_type)
                                    ? 'Open Unit'
                                    : 'Open Record'

  const nonCorrectableActionKeys = new Set([
    'reservation.create',
    'buyer_form.approve',
    'commission.release',
    'commission.hold',
    'commission.unhold',
    'listing.delete',
    'listing.import',
    'listing.import_undo',
    'network.members.import',
  ])
  const supportsRecordCorrection = !nonCorrectableActionKeys.has(reviewActionKey)
    && !['lot_project_account', 'lot_project_buyer_form', 'lot_project_commission'].includes(review?.entity_type)
  const headReviewLabel = reviewUser(review?.head_reviewed_by_name, review?.head_reviewed_by_user_id)
    || (review?.approval_type === 'emergency_super_admin'
      ? `Not required — entered by ${directEntryRoleLabel(review)}`
      : review?.status === 'pending_head_review'
        ? 'Awaiting Department Head Review'
        : 'No Head reviewer recorded')
  const auditorReviewLabel = reviewUser(review?.auditor_reviewed_by_name, review?.auditor_reviewed_by_user_id)
    || (['pending_auditor_review', 'pending_auditor_recheck'].includes(review?.status) ? 'Awaiting Auditor Review' : 'No Auditor recorded')


  const correctionRoleLabel = auditCase?.assigned_responder_role === 'super_admin' ? 'Super Admin' : auditCase?.assigned_responder_role === 'system_admin' ? 'System Admin' : 'Administrator'
  const isOriginalStaffCorrection = review?.status === 'returned_for_correction'
    && Number(review?.initiated_by_user_id || 0) === Number(actor?.id || 0)
  const canApplyAuditCorrection = canAct && review?.status === 'correction_required' && ['system_admin','super_admin'].includes(actor?.role)
  const latestCorrectionRequest = [...(review?.events || [])].reverse().find((event) => event.event_type === 'returned_for_correction') || null

  if (query.isLoading) return <main className="grid gap-4"><StatusAlert type="loading" message="Loading review..." /></main>
  if (query.isError) return <main className="grid gap-4"><button type="button" onClick={onClose} className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 font-black text-slate-700"><FiArrowLeft />Back to Review Center</button><StatusAlert type="error" message={query.error?.message || 'Could not load this review. No changes were made.'} /><button type="button" onClick={() => query.refetch()} className="inline-flex w-fit items-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-2 text-sm font-semibold text-blue-700"><FiRefreshCw />Try Again</button></main>
  if (!review) return <main className="grid gap-4"><button type="button" onClick={onClose} className="inline-flex w-fit items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 font-black text-slate-700"><FiArrowLeft />Back to Review Center</button><StatusAlert type="info" message="Review not found or no longer visible to your account." /></main>

  const priorityControls = <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-600">
    Review priority <PriorityBadge priority={review.priority}/>
    {Boolean(review.viewer?.priorityActions?.length) && <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={()=>setShowPriority(true)}>Change priority</button>}
  </div>
  const priorityDialog = showPriority && <ReviewPriorityDialog record={review} actor={actor} onClose={()=>setShowPriority(false)} onChanged={async()=>{await Promise.all([query.refetch(),onChanged?.()])}}/>
  if(review.entity_type==='lot_project_listing_bulk_batch')return <><BulkListingReviewPanel review={review} statusLabel={reviewStatusLabel(review.status)} actor={actor} canAct={canAct} busy={mutation.isPending} notice={notice} onClose={onClose} onDecision={(type,text='')=>mutation.mutate({type,text})} priorityControls={priorityControls}/>{priorityDialog}</>

  return <div className="grid gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><button type="button" onClick={onClose} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 shadow-sm hover:bg-slate-50"><FiArrowLeft />Back to Review Center</button></div>
    <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
      <header className="flex items-start justify-between gap-4 border-b border-slate-200 p-5 sm:p-6"><div><div className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm font-black text-blue-700">{review.review_number}</span><span className={`rounded-full border px-2.5 py-1 text-[11px] font-black ${statusClass(review.status)}`}>{reviewStatusLabel(review.status)}</span></div><h2 className="mt-2 text-2xl font-black">{review.entity_label || titleCase(review.entity_type)}</h2><p className="mt-1 text-sm font-semibold text-slate-500">{titleCase(review.department)} department, {review.action_label || titleCase(review.action_key)}{review.lot_project_name ? `, ${review.lot_project_name}` : ''}</p></div><button type="button" aria-label="Review information" title="Review information" onClick={()=>setShowInformation(true)} className="shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-blue-700"><FiInfo className="h-5 w-5"/></button></header>
      <div className="grid gap-5 p-5 sm:p-6">
        {priorityControls}
        {isCombinationReview && (
          <dl className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2">
            <div className="sm:col-span-2">
              <dt className="font-semibold text-slate-600">Affected Unit IDs</dt>
              <dd className="mt-1 break-words font-bold">{(after?.unitIds || before?.unitIds || []).join(', ')}</dd>
            </div>
            <div><dt className="font-semibold text-slate-600">Submitted By</dt><dd>{reviewUser(review.initiated_by_name, review.initiated_by_user_id)}</dd></div>
            <div><dt className="font-semibold text-slate-600">Submitted At</dt><dd>{fmtDate(review.created_at)}</dd></div>
          </dl>
        )}
        {notice ? <StatusAlert type={notice.type} message={notice.message} onClose={() => setNotice(null)} /> : null}
        {!canAct ? <StatusAlert type="info" title="View only" message={review.status==='pending_auditor_recheck' ? 'This case is awaiting Auditor verification. The Auditor can close it or return it if more work is needed.' : review.status === 'closed' || review.status === 'auditor_verified' ? 'This review is complete. Nothing else is needed from anyone.' : `This review is now at "${reviewStatusLabel(review.status)}". Nothing is waiting on your account, so it is shown for reference only.`} /> : null}
        {review.entityExists === false ? <StatusAlert type="info" title="Current record unavailable" message="We could not open the current record. The saved review details below are still available. This does not necessarily mean the record was deleted." /> : null}
        {review.status === 'returned_for_correction' ? <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-amber-950"><div className="flex items-start gap-3"><FiAlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" /><div className="min-w-0 flex-1"><p className="font-black">Correction required — action needed</p><p className="mt-1 text-sm font-semibold leading-6 text-amber-900">Your Department Head returned this record for correction. The record remains editable by authorized users. The original Staff member should correct the issue, then resubmit this Review to the Head. If the original operation cannot be edited in place, use a permitted follow-up action and record what you changed. Changes are tracked in Audit Logs.</p>{latestCorrectionRequest?.message ? <div className="mt-3 rounded-xl border border-amber-200 bg-white/80 p-3"><p className="text-xs font-black uppercase tracking-wide text-amber-700">What needs to be corrected</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-amber-950">{latestCorrectionRequest.message}</p><p className="mt-2 text-xs font-semibold text-amber-700">Returned by {latestCorrectionRequest.actor_name || ROLE_LABELS[latestCorrectionRequest.actor_role] || 'Department Head'} · {fmtDate(latestCorrectionRequest.created_at)}</p></div> : null}</div></div></section> : null}
        <div id="review-changes" className="scroll-mt-24">{reviewActionKey === 'soa.restructure' ? <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4">
          <h3 className="font-black">SOA Version {after.version} · {after.requestNumber}</h3>
          <SoaRestructuringComparison before={before} after={after}/>
          <SoaRestructuringEvidence proposal={after.proposal}/>
          <SoaRestructuringSchedule review={after}/>
        </section> : isNetworkImportReview && Number(review.revision || 1) <= 1 ? <ReviewVersionedSpecial beforeValue={review.before_snapshot_json} afterValue={review.after_snapshot_json} events={review.events || []} revision={review.revision} actionKey={reviewActionKey}>
          {() => <section className="rounded-2xl border border-slate-200 bg-white p-4"><h3 className="mb-3 font-black">Before &amp; After</h3><NetworkImportReviewSummary before={before} after={after}/></section>}
        </ReviewVersionedSpecial> : ['seller.manager_replace','commission.assigned_seller_change'].includes(reviewActionKey) || isNetworkImportReview ? <ReviewVersionedSpecial
          beforeValue={review.before_snapshot_json} afterValue={review.after_snapshot_json}
          events={review.events || []} revision={review.revision} actionKey={reviewActionKey}
        >{({ before: selectedBefore, after: selectedAfter }) =>
          isNetworkImportReview
            ? <section className="rounded-2xl border border-slate-200 bg-white p-4"><h3 className="mb-3 font-black">Before &amp; After</h3><NetworkImportReviewSummary before={parseJson(selectedBefore) || {}} after={parseJson(selectedAfter) || {}}/></section>
            : <ReviewSensitiveActionSummary actionKey={reviewActionKey} beforeValue={selectedBefore} afterValue={selectedAfter}/>
        }</ReviewVersionedSpecial> : <ReviewFormComparison
          beforeValue={review.before_snapshot_json}
          afterValue={review.after_snapshot_json}
          entityType={review.entity_type}
          events={review.events || []}
          revision={review.revision}
          actionKey={reviewActionKey}
          lookups={review.lookups}
          labels={snapshotLabels}
          fieldOrder={SNAPSHOT_FIELD_ORDER}
          isHiddenField={reviewSnapshotHidden}
          listRenderers={SNAPSHOT_LIST_RENDERERS}
        />}</div>
        {review.snapshotRecoveredFromAuditLog ? <p role="status" className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs font-semibold text-blue-800">Older price values were recovered from the matching Audit Log. No saved records were changed.</p> : null}
        {review.commissionReleaseAuditEvidence ? <section className="rounded-xl border border-blue-200 bg-blue-50 p-4">
          <h3 className="text-sm font-black text-blue-950">Original Release Audit Log</h3>
          <dl className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(review.commissionReleaseAuditEvidence).filter(([, value]) => value != null && value !== '').map(([key, value]) =>
              <div key={key} className="min-w-0">
                <dt className="text-xs font-semibold text-blue-800">{snapshotFieldLabel(key)}</dt>
                <dd className="break-words text-sm font-bold text-blue-950">{formatSnapshotValue(key, value)}</dd>
              </div>)}
          </dl>
        </section> : null}
        {reviewActionKey === 'payment_proof.verify' ? <PaymentProofReviewFiles reviewId={reviewId} files={review.proofFiles || []} /> : null}
        {review.entity_type === 'lot_project_signed_receipt' ? <ReviewSignedReceiptFile reviewId={reviewId} before={before} after={after}/> : null}
        {auditCase ? <section className="rounded-2xl border border-red-200 bg-red-50 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-xs font-black uppercase tracking-wide text-red-600">Audit Case</p><p className="text-lg font-black text-red-950">{auditCase.case_number}</p><p className="mt-1 text-sm font-semibold">Severity: {severityLabel(auditCase.severity)}</p></div><span className="rounded-full border border-red-200 bg-white px-3 py-1 text-xs font-black text-red-700">{auditCaseStatusLabel(auditCase)}</span></div><div className="mt-3 grid gap-3"><div><p className="text-xs font-black uppercase text-red-600">Finding</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-red-950">{auditCase.finding}</p></div>{auditCase.resolution_notes ? <div><p className="text-xs font-black uppercase text-emerald-800">{auditCase.resolved_by_role ? 'Resolved by '+(ROLE_LABELS[auditCase.resolved_by_role] || titleCase(auditCase.resolved_by_role)) : 'Resolution Notes'}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-slate-900">{auditCase.resolution_notes}</p><p className="mt-1 text-xs text-slate-600">{auditCase.resolved_by_name} / {fmtDate(auditCase.resolved_at)}</p></div> : null}{auditCase.head_response ? <div><p className="text-xs font-black uppercase text-red-600">Responder Explanation</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-red-950">{auditCase.head_response}</p></div> : null}{auditCase.auditor_resolution ? <div><p className="text-xs font-black uppercase text-red-600">Auditor Resolution</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-red-950">{auditCase.auditor_resolution}</p></div> : null}{auditCase.correction_summary ? <div><p className="text-xs font-black uppercase text-red-600">{auditCase.resolutionMode==='without_edit'?'Resolution Without Editing':correctionRoleLabel+' Response'}</p><p className="mt-1 whitespace-pre-wrap text-sm font-semibold text-red-950">{auditCase.correction_summary}</p></div> : null}</div></section> : null}

        {isHead && review.status === 'pending_head_review' && !supportsRecordCorrection ? <StatusAlert type="info" message="This action is already completed and cannot be edited in place. If it is incorrect, use Return for Correction to notify the original staff member. They can make an authorized follow-up change, describe the correction, and resubmit the Review for your check. No records are locked." /> : null}
        <section id="review-decision" aria-label="Review decision and available actions" className="scroll-mt-24 space-y-3 border-t border-slate-200 pt-4">
          <h3 className="text-base font-bold text-slate-950">Review Decision</h3>
          <div className="flex flex-wrap gap-2">
          {isOriginalStaffCorrection && supportsRecordCorrection && correctionLink ? <button type="button" onClick={() => navigate(correctionLink)} className="h-10 rounded-xl bg-amber-600 px-4 font-black text-white"><FiExternalLink className="mr-2 inline" />Correct &amp; Resubmit</button> : null}
          {isOriginalStaffCorrection && !supportsRecordCorrection ? <button type="button" onClick={() => setAction('manual-resubmit')} disabled={mutation.isPending} className="h-10 rounded-xl bg-amber-600 px-4 font-black text-white">Submit Correction Details for Recheck</button> : null}
          {isHead && review.status === 'pending_head_review' ? <><button type="button" onClick={() => setAction('head-confirm')} disabled={mutation.isPending} className="h-10 rounded-xl bg-emerald-600 px-4 font-black text-white"><FiCheckCircle className="mr-2 inline" />Confirm &amp; Submit to Auditor</button><button type="button" onClick={() => setAction('return')} disabled={mutation.isPending} className="h-10 rounded-xl bg-amber-600 px-4 font-black text-white">Return for Correction</button></> : null}
          {isActingAuditor && review.status === 'pending_auditor_review' ? <><button type="button" onClick={() => setAction('no-issue')} disabled={mutation.isPending} className="h-10 rounded-xl bg-emerald-600 px-4 font-black text-white"><FiCheckCircle className="mr-2 inline" />{noIssueLabel}</button><button type="button" onClick={() => {setAssigneeId(String(review.correctionAssignees?.[0]?.id||''));setSeverity('');setAction('open-case')}} disabled={mutation.isPending} className="h-10 rounded-xl bg-red-600 px-4 font-black text-white"><FiAlertTriangle className="mr-2 inline" />Report Issue</button></> : null}
          {isActingAuditor && review.status==='pending_auditor_recheck' ? <><button type="button" onClick={()=>setAction('verify-correction')} disabled={mutation.isPending} className="h-10 rounded-xl bg-emerald-700 px-4 font-bold text-white">Verified &amp; Closed</button><button type="button" onClick={()=>setAction('correction-return')} disabled={mutation.isPending} className="h-10 rounded-xl border border-red-300 px-4 font-bold text-red-700">Return for Correction</button></> : null}
          {canApplyAuditCorrection && supportsRecordCorrection && correctionLink ? <button type="button" onClick={() => navigate(correctionLink)} className="h-10 rounded-xl bg-violet-700 px-4 font-black text-white"><FiExternalLink className="mr-2 inline" />{recordActionLabel}</button> : null}
          {canApplyAuditCorrection && auditCase?.status==='pending_system_admin_correction' ? <button type="button" onClick={()=>setAction('resolve-without-edit')} disabled={mutation.isPending} className="h-10 rounded-xl border border-emerald-300 px-4 font-bold text-emerald-800">Resolve Without Editing</button> : null}
          {review?.recordUnavailableReason && !recordLink ? <p role="status" className="w-full rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">{review.recordUnavailableReason}</p> : null}
          {!recordLink && !isExtraPreview && !isCombinationReview && !review?.recordUnavailableReason ? <p role="status" className="w-full text-xs font-semibold text-slate-500">The current record is unavailable. Saved Before &amp; After details remain above.</p> : null}
          <button type="button" onClick={() => setShowHistory(true)} className="h-10 rounded-xl border border-slate-300 px-4 font-bold text-slate-700"><FiClock className="mr-2 inline" />View Review History</button>
          {!recordLink && !headRecordLink && isExtraPreview ? <button type="button" onClick={() => setShowExtraPreview(true)} className="h-10 rounded-xl border border-blue-300 px-4 font-black text-blue-700"><FiExternalLink className="mr-2 inline" />View Record</button> : recordLink || headRecordLink ? <button type="button" onClick={() => navigate(headRecordLink || recordLink)} className="h-10 rounded-xl border border-slate-300 px-4 font-black text-slate-700"><FiExternalLink className="mr-2 inline" />View Record</button> : null}
          </div>
          {headRecordLink && <p className="text-sm text-slate-600">Saving a change to this record also submits {review.review_number} to the Auditor.</p>}
        </section>
      </div>
    </section>
    {showInformation&&<ReviewInformationDialog onClose={()=>setShowInformation(false)} fields={[
      {label:'Review',value:review.review_number},{label:'Approval',value:approvalTypeLabel(review)},
      {label:'Automatic priority',value:priorityLabel(review.automatic_priority)},
      {label:'Submitted By',value:reviewUser(review.initiated_by_name,review.initiated_by_user_id)},
      {label:'Submitter Role',value:ROLE_LABELS[review.initiated_by_role]||titleCase(review.initiated_by_role)},
      {label:'Submitted At',value:fmtDate(review.created_at)},{label:'Action',value:review.action_label||titleCase(review.action_key)},
      {label:'Department Head',value:headReviewLabel},{label:'Head Reviewed At',value:fmtDate(review.head_reviewed_at)},
      {label:'Auditor',value:auditorReviewLabel},{label:'Auditor Reviewed At',value:fmtDate(review.auditor_reviewed_at)},
    ]}/>}
    {showHistory&&<ReviewHistoryDialog events={review.events||[]} onClose={()=>setShowHistory(false)}/>}
    {priorityDialog}
    {action==='resolve-without-edit'?<TextActionModal title="Resolve Without Editing" label="Resolution Explanation" helper="Explain why the issue is already resolved or why no record change is needed. This sends your explanation to the Auditor for verification; it does not edit the record or close the case." placeholder="Example: Verified the original receipt against the bank record; the saved payment is correct." confirmLabel="Submit for Auditor Verification" busy={mutation.isPending} onClose={()=>setAction(null)} onConfirm={text=>mutation.mutate({type:'resolve-without-edit',text})}/>:null}
    <ConfirmActionModal open={action==='no-issue'||action==='head-confirm'} title={action==='head-confirm'?'Confirm Review?':isCombinationReview?'Mark as Reviewed?':'Mark No Issue?'} message={action==='head-confirm'?'Confirm this saved change and forward it to the Auditor?':'Are you sure this change has no issues? Confirming completes the review and records your decision.'} confirmLabel={action==='head-confirm'?'Confirm & Submit to Auditor':noIssueLabel} tone="primary" isPending={mutation.isPending} onClose={()=>setAction(null)} onConfirm={()=>mutation.mutate({type:action==='head-confirm'?'head-confirm':'audit-verify'})}/>
    {showExtraPreview ? <ReviewExtraRecordModal reviewId={reviewId} onClose={() => setShowExtraPreview(false)}/> : null}
    {action === 'return' ? <TextActionModal title="Return for Correction" label="What needs to be corrected?" helper="The original staff member will receive an action-required alert. Authorized users may still edit the record while this Review waits for the original Staff member to correct and resubmit it." placeholder="Example: Reference ID does not match the deposit slip." confirmLabel="Return & Notify Staff" tone="red" busy={mutation.isPending} onClose={() => setAction(null)} onConfirm={(text) => mutation.mutate({ type: 'return', text })} /> : null}
    {action === 'manual-resubmit' ? <TextActionModal title="Submit Correction for Head Recheck" label="Describe the follow-up correction you completed" helper="Use only after correcting the record through an authorized action (for example, editing affected imported units or reversing/re-importing a batch). State what changed and any reference numbers. The original completed action and its snapshots remain in the audit trail. This does not itself modify the original record." placeholder="Example: Corrected units #2 and #4 in Listings; see audit logs for edits made today. Import reference IMP-2026-000001." confirmLabel="Resubmit to Department Head" tone="blue" busy={mutation.isPending} onClose={() => setAction(null)} onConfirm={(text) => mutation.mutate({ type: 'manual-resubmit', text })} /> : null}
    {action === 'open-case' ? <TextActionModal title="Report Issue" label="Finding" confirmLabel="Report Issue" tone="red" busy={mutation.isPending} confirmDisabled={!assigneeId||!severity} onClose={()=>setAction(null)} onConfirm={text=>mutation.mutate({type:'open-case',text})}><AuditSeveritySelect value={severity} onChange={setSeverity}/><label className="mt-3 grid gap-2 text-sm font-semibold">Assign Correction<select aria-label="Correction assignee" value={assigneeId} onChange={event=>setAssigneeId(event.target.value)} className="rounded-lg border p-2"><option value="">Select administrator</option>{(review.correctionAssignees||[]).map(user=><option key={user.id} value={user.id}>{user.name} ({user.role==='super_admin'?'Super Admin':'System Admin'})</option>)}</select></label></TextActionModal> : null}
    {action==='verify-correction'?<TextActionModal title="Verify Correction" label="Verification Notes" confirmLabel="Verified & Closed" tone="emerald" busy={mutation.isPending} onClose={()=>setAction(null)} onConfirm={text=>mutation.mutate({type:'audit-verify',text})}/>:null}
    {action==='correction-return'?<TextActionModal title="Return for Correction" label="Auditor Comments" confirmLabel="Return for Correction" tone="red" busy={mutation.isPending} onClose={()=>setAction(null)} onConfirm={text=>mutation.mutate({type:'correction-return',text})}/>:null}
  </div>
}

const ReviewCenter = () => {
 const summaryInterval = useAvailablePoll(systemAvailability, 30_000)
 const navigate=useNavigate(),{data:me}=useCurrentUser(),actor=me?.user||{}
 const owner=['system_admin','super_admin'].includes(actor.role),auditor=actor.role==='auditor',head=Object.values(DEPARTMENT_HEAD_ROLE).includes(actor.role)
 const [tab,setTab]=useState('queue'),[page,setPage]=useState(1),[limit,setLimit]=useState(20),[search,setSearch]=useState(''),[category,setCategory]=useState(''),[approvalPage,setApprovalPage]=useState(1),[opened,setOpened]=useState(null),[notice,setNotice]=useState(null)
 const [approvalStatus,setApprovalStatus]=useState('')
 const [filters,setFilters]=useState({})
 const [approvalPriority,setApprovalPriority]=useState(null)
 const enabled=REVIEW_CENTER_ROLES.has(actor.role),root='/portal/'+actor.role
 const staff=DEPARTMENT_STAFF_ROLES.includes(actor.role)
 const approvalsTab=tab==='apr'
 const defaultApprovalStatus = head ? 'pending' : ''
 const hasExternalFilters = Boolean(search || (auditor && tab === 'queue' && category) || (approvalsTab && approvalStatus !== defaultApprovalStatus))
 const showCaseSeverity=tab==='cases'||owner
 const managesApprovalPriority=actor.role==='super_admin'||(auditor&&roleHasPermission(actor,PERMISSIONS.WORKFLOW_AUDIT_REVIEW))
 const tabs=owner?[['queue','Correction Queue'],['verification','Awaiting Verification'],['history','Correction History']]:auditor?[['queue','Review Queue'],['cases','Audit Cases'],['history','Review History']]:head?[['queue','Operational Review Queue'],['apr','Pre-Approval Requests (APR)'],['history','Review History']]:[['queue','Returned Requests'],['history','Request History'],['apr','My APR Requests']]
 if(managesApprovalPriority)tabs.push(['apr','APR Priorities'])
 const setFilter=(key,value)=>{setFilters(current=>({...current,[key]:value}));setPage(1);setApprovalPage(1)}
 const clearFilters=()=>{setFilters({});setPage(1);setApprovalPage(1)}
 const resetReviewFilters = () => {
   clearFilters()
   setSearch('')
   setCategory('')
   setApprovalStatus(defaultApprovalStatus)
 }
 const params=new URLSearchParams({page,limit,search})
 if(owner){params.set('assigned','me');if(tab!=='queue'){params.set('scope','history');params.set('status',tab==='verification'?'pending_auditor_recheck':'closed')}}
 else if(auditor){if(tab==='cases')params.set('scope','cases');else if(tab==='history')params.set('scope','history');else{params.set('context',category==='progress'?'progress':'review_queue');if(category)params.set('category',category)}}
 else if(head){if(tab!=='queue'){params.set('scope','history');if(tab==='returned')params.set('status','returned_for_correction')}}
 else if(tab==='history')params.set('scope',staff?'submissions':'history')
 const hasFixedReviewStatus=params.has('status')
 for(const [key,value] of Object.entries(filters))if(value&&!params.has(key))params.set(key,value)
 if(filters.dateFrom||filters.dateTo)params.set('dateTimeSource',DEFAULT_NAIVE_TIME_ZONE)
 const reviews=useQuery({queryKey:['workflow-reviews',actor.id,actor.role,params.toString()],queryFn:()=>useFetch('/workflow/reviews?'+params),enabled:enabled&&!approvalsTab})
 const summary=useQuery({queryKey:['workflow-summary',actor.id,actor.role],queryFn:()=>useFetch('/workflow/summary'),enabled,refetchInterval:summaryInterval})
 const approvalParams=new URLSearchParams({page:approvalPage,limit,search,status:approvalStatus})
 for(const [key,value] of Object.entries(filters))if(value&&key!=='status')approvalParams.set(key,value)
 if(filters.dateFrom||filters.dateTo)approvalParams.set('dateTimeSource',DEFAULT_NAIVE_TIME_ZONE)
 const approvals=useQuery({queryKey:['workflow-protected-changes',actor.id,actor.role,approvalParams.toString()],queryFn:()=>useFetch('/workflow/protected-changes?'+approvalParams),enabled:enabled&&approvalsTab&&(head||staff||managesApprovalPriority)})
 const mutation=useMutation({mutationFn:({decision,note})=>useFetchPost(`/workflow/protected-changes/${opened.protected_change_request_id}/review`,{decision,note},{confirmationHandled:'compact'}),onSuccess:async result=>{setOpened(null);setNotice({type:'success',message:result.message});await Promise.all([approvals.refetch(),summary.refetch()])},onError:error=>setNotice({type:'error',message:error.message})})
 const counts=summary.data?.data||{},rows=reviews.data?.data||[],requests=approvals.data?.data||[]
 const activeQueue=approvalsTab?approvals.data:reviews.data
 const cards=owner?[['Assigned Corrections',counts.assignedCorrections],['Returned Corrections',counts.returnedCorrections],['Awaiting Verification',counts.awaitingVerification],['Completed Corrections',counts.completedCorrections]]:auditor?[['Pending Review Tasks',counts.pendingReviewTasks],['Affected Records',counts.affectedRecords],['Open Audit Cases',counts.openAuditCases],['Awaiting Verification',counts.awaitingVerification]]:head?[['Operational Review Queue',counts.counts?.pending_head_review],['Pending Pre-Approvals',counts.pendingProtectedChanges],['Returned Requests',counts.returnedRequests],['Awaiting Auditor',counts.departmentAwaitingAudit]]:[]
 if(actor.role&&!enabled)return <Navigate to={root} replace/>
 return <main className="grid gap-4">
  <h1 className="text-xl font-black text-slate-950">{owner?'Correction Center':auditor?'Auditor Review Center':head?'Head Review Center':'Review Center'}</h1>
  {notice&&<StatusAlert type={notice.type} message={notice.message} onClose={()=>setNotice(null)}/>}
  {summary.isError&&<StatusAlert type="error" message="Could not load review totals."/>}
  {cards.length>0&&<section className="grid grid-cols-2 gap-3 lg:grid-cols-4">{cards.map(([label,value])=><div key={label} className="rounded-xl border border-slate-200 bg-white p-3"><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-2xl font-black">{summary.isError?'—':Number(value||0)}</p></div>)}</section>}
  <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
    <nav aria-label="Review workspace" className="flex flex-wrap gap-2 border-b p-3">{tabs.map(([key,label])=><button type="button" key={key} aria-pressed={tab===key} onClick={()=>{setTab(key);clearFilters();if(key==='apr'&&tab!=='apr')setApprovalStatus(defaultApprovalStatus)}} className={`min-h-10 rounded-lg px-3 text-sm font-semibold ${tab===key?'bg-blue-700 text-white':'bg-slate-100 text-slate-600'}`}>{label}</button>)}</nav>
   <div className="flex flex-wrap gap-3 border-b p-4"><input aria-label="Search reviews" placeholder="Review, batch, Unit ID, project or person" value={search} onChange={event=>{setSearch(event.target.value);setPage(1);setApprovalPage(1)}} className="min-w-48 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"/>{auditor&&tab==='queue'&&<select aria-label="Review type" value={category} onChange={event=>{setCategory(event.target.value);setPage(1)}} className="rounded-lg border px-3 py-2 text-sm"><option value="">All Tasks</option><option value="individual">Individual Reviews</option><option value="bulk">Bulk Reviews</option><option value="progress">In Progress</option></select>}</div>
   <ReviewQueueFilters key={tab} filters={filters} onChange={setFilter} onReset={resetReviewFilters} hasExternalFilters={hasExternalFilters}
     counts={activeQueue?.priorityCounts} actionOptions={activeQueue?.actionOptions} statuses={!approvalsTab&&!hasFixedReviewStatus ? REVIEW_STATUS_LABELS : null}/>
   {approvalsTab && <div className="p-4">
     <div className="mb-3 flex flex-wrap items-center gap-3">
       <h2 className="text-sm font-bold">{head ? "Pre-Approval Requests" : staff ? "My APR Requests" : "APR Priorities"}</h2>
       <select aria-label="Approval status" value={approvalStatus} onChange={event=>{setApprovalStatus(event.target.value);setApprovalPage(1)}} className="rounded-lg border px-3 py-2 text-sm">
         <option value="">All statuses</option>
         {["pending","approved","rejected","returned","used","expired","cancelled"].map(status=><option key={status} value={status}>{titleCase(status)}</option>)}
       </select>
     </div>
     {approvals.isError ? <StatusAlert type="error" message={approvals.error.message}/> : requests.length ?
       <div className="overflow-x-auto"><table className="w-full min-w-[650px] text-left text-sm">
         <thead className="bg-slate-50 text-xs text-slate-500"><tr>{["Request","Project / Record",staff?"Decision":"Submitted By","Status","Priority","Submitted At"].map(label=><th key={label} className="p-3">{label}</th>)}<th className="p-3">Actions</th></tr></thead>
         <tbody>{requests.map(request=><tr className="border-b" key={request.protected_change_request_id}>
           <td className="p-3 font-mono text-xs text-blue-700">{request.request_number}</td>
           <td className="p-3"><p className="font-semibold">{request.entity_label||request.action_label}</p><p className="text-xs text-slate-500">{request.lot_project_name||request.action_label}</p>{request.affected_records>0&&<p className="text-xs text-slate-500">{request.affected_records} records</p>}{staff&&request.reason&&<p className="mt-1 whitespace-pre-wrap text-xs">{request.reason}</p>}</td>
           <td className="p-3">{!staff?request.requested_by_name:<><p>{request.reviewed_by_head_name||(request.reviewed_at?'Reviewer name unavailable':'No Head decision recorded')}</p>{request.reviewed_at&&<p className="text-xs text-slate-500">{fmtDate(request.reviewed_at)}</p>}{request.head_note&&<p className="mt-1 whitespace-pre-wrap text-xs">{request.head_note}</p>}</>}</td>
           <td className="p-3"><span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold">{titleCase(request.status)}</span>
             {['pending','approved'].includes(request.status)&&request.expires_at&&<p className="mt-1 text-xs text-slate-500">Expires {fmtDate(request.expires_at)}</p>}</td>
           <td className="p-3"><PriorityBadge priority={request.priority}/></td>
           <td className="p-3 text-xs">{fmtDate(request.created_at)}</td>
           <td className="p-3"><div className="flex flex-wrap gap-2">
             {head&&<button className="rounded-lg border px-3 py-2 font-semibold" onClick={()=>setOpened(request)}>Inspect</button>}
             <button className="rounded-lg border px-3 py-2 font-semibold" onClick={()=>setApprovalPriority(request)}>{request.priorityActions?.length ? 'Change priority' : 'Priority history'}</button>
           </div></td>
         </tr>)}</tbody>
       </table></div> : <p className="py-4 text-sm text-slate-500">{approvals.isLoading?"Loading…":"No approval requests."}</p>}
     <Pagination label="Approval requests pagination" page={approvalPage} pageSize={limit} total={approvals.data?.pagination?.total||0} onPageChange={setApprovalPage} onPageSizeChange={value=>{setLimit(value);setApprovalPage(1);setPage(1)}} disabled={approvals.isFetching}/>
   </div>}
   {!approvalsTab && <div className="p-4">
     {head && <h2 className="mb-3 text-sm font-bold">{tab === 'queue' ? 'Saved Changes' : 'Review History'}</h2>}
     {reviews.isError ? <StatusAlert type="error" message={reviews.error.message}/> : (
       <div className="overflow-x-auto">
         <table className="w-full min-w-[1000px] text-left text-sm">
           <thead className="bg-slate-50 text-xs text-slate-500">
             <tr>
               {['Review', 'Record / Batch', 'Action', 'Project', 'Submitted By', 'Submitted At', 'Affected Records', 'Status', 'Priority',
                 ...(showCaseSeverity ? ['Audit Case', 'Audit Case severity'] : []), 'Actions'].map(label => <th key={label} scope="col" className="p-3">{label}</th>)}
             </tr>
           </thead>
           <tbody>
             {rows.map(row => (
               <tr key={row.operational_review_id} className="border-b">
                 <td className="p-3 font-mono text-xs text-blue-700">{row.review_number}</td>
                 <td className="p-3 font-semibold">{row.entity_label || '—'}</td>
                 <td className="p-3">{row.action_label}</td>
                 <td className="p-3">{row.lot_project_name || '—'}</td>
                 <td className="p-3">{reviewUser(row.initiated_by_name, row.initiated_by_user_id) || '—'}</td>
                 <td className="whitespace-nowrap p-3 text-xs">{fmtDate(row.created_at)}</td>
                 <td className="p-3">{Number(row.affected_records ?? 1)}</td>
                 <td className="p-3"><span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold">{reviewStatusLabel(row.status)}</span></td>
                 <td className="p-3"><PriorityBadge priority={row.priority}/></td>
                 {showCaseSeverity && <>
                   <td className="p-3 font-mono text-xs">{row.case_number || '—'}</td>
                   <td className="p-3">{row.case_number ? severityLabel(row.case_severity) : '—'}</td>
                 </>}
                 <td className="p-3"><button aria-label={'View review ' + row.review_number} className="rounded-lg border px-3 py-2 font-semibold" onClick={()=>navigate(root+'/review-center/reviews/'+row.operational_review_id)}>Open</button></td>
               </tr>
             ))}
             {!rows.length && <tr><td colSpan={showCaseSeverity ? 12 : 10} className="p-8 text-center text-slate-500">{reviews.isLoading ? 'Loading…' : 'No tasks.'}</td></tr>}
           </tbody>
         </table>
       </div>
     )}
     <Pagination label="Review queue pagination" page={reviews.data?.pagination?.page || page} pageSize={limit} total={reviews.data?.pagination?.total || 0} onPageChange={setPage}
       onPageSizeChange={value => { setLimit(value); setPage(1); setApprovalPage(1) }} disabled={reviews.isFetching}/>
   </div>}
  </section>
  {approvalPriority&&<ReviewPriorityDialog record={approvalPriority} actor={actor} approval onClose={()=>setApprovalPriority(null)} onChanged={()=>approvals.refetch()}/>}
  {head&&opened&&<ProtectedApprovalDialog request={opened} lookups={approvals.data?.lookups} busy={mutation.isPending} error={notice?.type==='error'?notice.message:''} onClose={()=>setOpened(null)} onDecision={(decision,note)=>mutation.mutate({decision,note})}/>}
 </main>
}

export default ReviewCenter
