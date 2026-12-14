import { useEffect, useMemo, useRef, useState } from 'react'
import {
  FiBriefcase,
  FiCheckCircle,
  FiCreditCard,
  FiDollarSign,
  FiEdit3,
  FiFileText,
  FiHome,
  FiRefreshCw,
  FiRotateCcw,
  FiSettings,
  FiUser,
  FiUserCheck,
  FiChevronRight,
  FiX,
  FiPercent,
} from 'react-icons/fi'
import StatusAlert from '../../../Shared/StatusAlert'
import { getListingPricingForMode } from '../../../../utils/listingPricing.js'
import EditUnitStatusModal from './EditUnitStatusModal'
import RecalculateCommissionModal from './RecalculateCommissionModal'
import ChangeAssignedSellerModal from './ChangeAssignedSellerModal'
import UnitCompanyProfitModal from './UnitCompanyProfitModal'
import CommissionDistribution from './CommissionDistribution'
import CancellationSettlementModal from './CancellationSettlementModal'
import ConfirmActionModal from '../../../Shared/ConfirmActionModal'
import CancellationAuthorizationModal from './CancellationAuthorizationModal'

const fallbackListing = {
  unit_id: '-',
  project_name: 'Lot Project',
  project_location: '-',
  administrator: '-',
  cadastral_lot_no: '-',
  old_unit_ids: '-',
  lot_type: '-',
  listing_status: '-',
  lot_area_sqm: '0 sqm',
  price_per_sqm: '₱0.00',
  net_selling_price: '₱0.00',
  lmf_rate: '0%',
  lmf_amount: '₱0.00',
  tcp: '₱0.00',
  soaDpDiscountPercentage: 0,
  soaDpDiscountAmount: 0,
  soaDpTarget: 0,
  soaDpAfterDiscount: 0,
  soaReservationDpCredit: 0,
  soaRemainingDpPayable: 0,
  soaDpAmountPerTerm: 0,
  soaLmfWaivedAmount: 0,
  buyer_name: '-',
  spouse_co_owner: '-',
  email: '-',
  contact_no: '-',
  address: '-',
  assigned_user: '-',
  due_day: '-',
  total_paid: '₱0.00',
  balance: '₱0.00',
  payment_status: '-',
  payment_count: '0',
  latest_payment_date: '-',
  latest_payment_amount: '₱0.00',
  seller: '-',
  seller_role: '-',
  seller_email: '-',
  seller_contact_no: '-',
  seller_group: '-',
  seller_status: '-',
  seller_accreditation_date: '-',
  reports_under: '-',
  sale_channel: '-',
  commission_rate: '-',
  commission_amount: '₱0.00',
  released_amount: '₱0.00',
  remaining_commission: '₱0.00',
  commission_status: '-',
  total_documents: '0',
  required_documents: '0',
  submitted_documents: '0',
  approved_documents: '0',
  missing_required: '0',
  document_status: '-',
  created_at: '-',
  updated_at: '-',
  client_unit_created: '-',
  client_unit_updated: '-',
}

const money = (value) => new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  minimumFractionDigits: 2,
}).format(Number(value || 0))

const statusStyles = {
  Available: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  Hold: 'border-amber-200 bg-amber-50 text-amber-700',
  'Sold / Active': 'border-blue-200 bg-blue-50 text-blue-700',
  'Fully Paid': 'border-blue-200 bg-blue-50 text-blue-700',
  'Pending Cancellation': 'border-orange-200 bg-orange-50 text-orange-700',
  'Pending for Cancellation': 'border-orange-200 bg-orange-50 text-orange-700',
  Cancelled: 'border-red-200 bg-red-50 text-red-700',
  Incomplete: 'border-red-200 bg-red-50 text-red-700',
  Complete: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  Unpaid: 'border-red-200 bg-red-50 text-red-700',
  Partial: 'border-amber-200 bg-amber-50 text-amber-700',
  Paid: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  Eligible: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  'On Hold': 'border-amber-200 bg-amber-50 text-amber-700',
}

const DetailBox = ({ label, value, highlight = false, long = false }) => (
  <div
    className={`min-h-[70px] rounded-xl border p-3 ${
      highlight ? 'border-blue-200 bg-blue-50' : 'border-slate-200 bg-slate-50'
    } ${long ? 'sm:col-span-2 xl:col-span-2' : ''}`}
  >
    <p className="text-[10px] font-black uppercase tracking-wide text-slate-500">{label}</p>
    <p className={`mt-1 break-words text-sm font-black ${highlight ? 'text-blue-700' : 'text-slate-950'}`}>
      {value || '-'}
    </p>
  </div>
)

const StatusPill = ({ status }) => (
  <span
    className={`inline-flex w-fit rounded-full border px-3 py-1 text-xs font-black ${
      statusStyles[status] || 'border-slate-200 bg-slate-50 text-slate-700'
    }`}
  >
    {status || '-'}
  </span>
)

const PricingColumn = ({ title, description, icon: Icon, tone = 'blue', children }) => {
  const theme = tone === 'emerald'
    ? { border: 'border-emerald-200', header: 'bg-emerald-50', icon: 'bg-white text-emerald-700', title: 'text-emerald-950' }
    : { border: 'border-blue-200', header: 'bg-blue-50', icon: 'bg-white text-blue-700', title: 'text-blue-950' }

  return (
    <div className={`overflow-hidden rounded-2xl border bg-white ${theme.border}`}>
      <div className={`flex items-start gap-3 border-b p-4 ${theme.border} ${theme.header}`}>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${theme.icon}`}>
          <Icon className="h-4 w-4" />
        </span>
        <div>
          <h3 className={`text-base font-black ${theme.title}`}>{title}</h3>
          <p className="mt-0.5 text-xs font-semibold text-slate-500">{description}</p>
        </div>
      </div>
      <div className="grid gap-3 p-4 sm:grid-cols-2">{children}</div>
    </div>
  )
}

const SectionBlock = ({
  title,
  description,
  icon: Icon,
  action = null,
  contentClassName = 'grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4',
  children,
}) => (
  <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
    <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
          <Icon className="h-5 w-5" />
        </span>

        <div>
          <h2 className="text-lg font-black text-slate-950">{title}</h2>
          {description ? <p className="mt-1 text-sm font-semibold text-slate-500">{description}</p> : null}
        </div>
      </div>

      {action ? <div className="shrink-0">{action}</div> : null}
    </div>

    <div className={contentClassName}>{children}</div>
  </section>
)

const UnitStatus = ({
  listing = fallbackListing,
  project = {},
  combination = null,
  fixedMemberId = null,
  listingDocuments = [],
  libraryDocuments = [],
  projectDefaultDocuments = [],
  onSave,
  canEditListing = false,
  canAdjustCommission = false,
  canChangeAssignedSeller = false,
  buyerAccountId = null,
  onLoadSellerChangeOptions,
  onPreviewSellerChange,
  onRequestSellerChange,
  onConfirmSellerChange,
  onCompanyProfitAction,
  autoOpenCompanyProfit = false,
  canManageCancellation = false,
  canSettleCancellation = false,
  canReleaseCancelledUnit = false,
  onRequestCancellationCode,
  onRequestCommissionAdjustmentCode,
  onAdjustCommission,
  canCorrectReservation = false,
  onCorrectReservation,
  isSaving = false,
  isRequestingCancellationCode = false,
  isRequestingCommissionCode = false,
  isAdjustingCommission = false,
  actorRole = '',
  workflowAuditCaseId = null,
  autoOpenEdit = false,
  autoOpenCommissionAdjustment = false,
  autoOpenSellerChange = false,
  readOnly = false,
}) => {
  const [showEditModal, setShowEditModal] = useState(false)
  const [showRecalculateModal, setShowRecalculateModal] = useState(false)
  const [showEditSellerChoice, setShowEditSellerChoice] = useState(false)
  const [showChangeSellerModal, setShowChangeSellerModal] = useState(false)
  const [showCompanyProfitModal, setShowCompanyProfitModal] = useState(false)
  const [showSettlementModal, setShowSettlementModal] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null)
  const [pendingCancellationAuthorization, setPendingCancellationAuthorization] = useState(null)
  const [alert, setAlert] = useState(null)
  const [memberSelection, setMemberSelection] = useState(null)
  const [showMemberNotice, setShowMemberNotice] = useState(false)
  const [memberEdit, setMemberEdit] = useState(null)
  const workflowEditOpened = useRef(false)

  useEffect(() => {
    if (!showMemberNotice) return
    const timeout = window.setTimeout(() => setShowMemberNotice(false), 4000)
    return () => window.clearTimeout(timeout)
  }, [memberSelection, showMemberNotice])

  useEffect(() => {
    if (autoOpenCommissionAdjustment && canAdjustCommission && !readOnly) setShowRecalculateModal(true)
  }, [autoOpenCommissionAdjustment, canAdjustCommission, readOnly])

  useEffect(() => {
    if (autoOpenSellerChange && canChangeAssignedSeller && !readOnly) setShowChangeSellerModal(true)
  }, [autoOpenSellerChange, canChangeAssignedSeller, readOnly])

  useEffect(() => {
    if (autoOpenCompanyProfit && canAdjustCommission && buyerAccountId && !readOnly) setShowCompanyProfitModal(true)
  }, [autoOpenCompanyProfit, canAdjustCommission, buyerAccountId, readOnly])

  const unitData = useMemo(() => ({ ...fallbackListing, ...listing }), [listing])
  const members = combination?.members || []
  const memberId = memberSelection?.combinationId === combination?.id
    ? memberSelection?.memberId
    : combination?.primaryListingId
  const member = members.find(item => String(item.id) === String(fixedMemberId ?? memberId)) || members[0]
  const memberNoticeVisible = showMemberNotice && member && memberSelection?.combinationId === combination?.id
  const memberInstallment = member ? getListingPricingForMode(member) : null
  const memberCash = member ? getListingPricingForMode(member, 'cash') : null
  const unitId = member?.unitId || unitData.unit_id || unitData.unitCode || '-'
  const annualInterestRate = member
    ? member.annualInterestRate
    : unitData.soaAnnualInterestRate ?? unitData.annualInterestRate ?? 0
  const commissionRows = useMemo(
    () => (Array.isArray(unitData.commissionAdjustment?.currentHierarchy)
      ? unitData.commissionAdjustment.currentHierarchy
      : []),
    [unitData.commissionAdjustment]
  )

  const openListingEditor = () => {
    setMemberEdit(member ? { member, id: combination.id, version: combination.memberVersion } : null)
    setShowEditModal(true)
  }

  useEffect(() => {
    if (!autoOpenEdit) workflowEditOpened.current = false
    if (autoOpenEdit && canEditListing && !readOnly && !workflowEditOpened.current) {
      workflowEditOpened.current = true
      setMemberEdit(member ? { member, id: combination.id, version: combination.memberVersion } : null)
      setShowEditModal(true)
    }
  }, [autoOpenEdit, canEditListing, readOnly, member, combination])

  const editedMember = memberEdit?.member
  const editListing = editedMember ? {
    id: editedMember.id,
    unit_id: editedMember.unitId,
    old_unit_ids: editedMember.oldUnitIds,
    lot_type: editedMember.lotType,
    classification: editedMember.classification,
    cadastralLots: editedMember.cadastralLots,
    cadastral_lot_no: editedMember.cadastralLots?.join(', '),
    reservationFee: editedMember.reservationFee,
    installmentPricePerSqm: editedMember.installmentPricePerSqm,
    cashPricePerSqm: editedMember.cashPricePerSqm,
    lotAreaSqm: editedMember.area,
    legalMiscRate: editedMember.lmfRate,
    annualInterestRate: editedMember.annualInterestRate,
    listing_status: unitData.listing_status,
    rawStatus: unitData.rawStatus,
  } : unitData

  const handleSave = async (payload) => {
    try {
      await onSave?.(payload)
      setShowEditModal(false)
      setAlert({ type: 'success', message: 'Listing details saved to database.' })
    } catch (error) {
      setAlert({ type: 'error', message: error?.message || 'Failed to save listing details.' })
      throw error
    }
  }

  const handleSettleCancellation = async (settlement) => {
    const voidWithoutHistory = settlement?.cancellationAccountHistoryTreatment === 'discard'
    setPendingCancellationAuthorization({
      ...unitData,
      ...settlement,
      unitCode: unitData.unit_id || unitData.unitCode,
      lotType: unitData.lot_type,
      pricePerSqm: unitData.installmentPricePerSqm ?? unitData.pricePerSqm,
      installmentPricePerSqm: unitData.installmentPricePerSqm ?? unitData.pricePerSqm,
      cashPricePerSqm: unitData.cashPricePerSqm ?? unitData.pricePerSqm,
      lotAreaSqm: unitData.lotAreaSqm,
      legalMiscRate: unitData.legalMiscRate,
      annualInterestRate: unitData.annualInterestRate,
      reservationFee: unitData.reservationFee,
      oldUnitIds: unitData.old_unit_ids === '-' ? '' : unitData.old_unit_ids,
      cadastralLots: String(unitData.cadastral_lot_no || '')
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item && item !== '-' && item !== '—'),
      status: voidWithoutHistory ? 'available' : 'cancelled',
      statusTransitionAction: voidWithoutHistory ? 'void_unpaid_cancellation' : 'settle_cancellation',
      confirmSaleDataDeletion: voidWithoutHistory,
    })
    setShowSettlementModal(false)
  }

  const submitStartCancellation = async () => {
    try {
      setAlert({ type: 'loading', message: 'Moving the buyer account to Pending for Cancellation...' })
      await handleSave({
        ...unitData,
        unitCode: unitData.unit_id || unitData.unitCode,
        lotType: unitData.lot_type,
        installmentPricePerSqm: unitData.installmentPricePerSqm ?? unitData.pricePerSqm,
        cashPricePerSqm: unitData.cashPricePerSqm ?? unitData.pricePerSqm,
        lotAreaSqm: unitData.lotAreaSqm,
        legalMiscRate: unitData.legalMiscRate,
        annualInterestRate: unitData.annualInterestRate,
        reservationFee: unitData.reservationFee,
        oldUnitIds: unitData.old_unit_ids === '-' ? '' : unitData.old_unit_ids,
        status: 'pending_for_cancellation',
        statusTransitionAction: 'start_cancellation',
      })
    } catch {}
  }

  const submitCancelCancellation = async () => {
    try {
      setAlert({ type: 'loading', message: 'Returning the buyer account to Sold / Active...' })
      await handleSave({
        ...unitData,
        unitCode: unitData.unit_id || unitData.unitCode,
        lotType: unitData.lot_type,
        installmentPricePerSqm: unitData.installmentPricePerSqm ?? unitData.pricePerSqm,
        cashPricePerSqm: unitData.cashPricePerSqm ?? unitData.pricePerSqm,
        lotAreaSqm: unitData.lotAreaSqm,
        legalMiscRate: unitData.legalMiscRate,
        annualInterestRate: unitData.annualInterestRate,
        reservationFee: unitData.reservationFee,
        oldUnitIds: unitData.old_unit_ids === '-' ? '' : unitData.old_unit_ids,
        cadastralLots: String(unitData.cadastral_lot_no || '').split(',').map((item) => item.trim()).filter(Boolean),
        status: 'sold',
        statusTransitionAction: 'cancel_cancellation',
      })
      setConfirmAction(null)
    } catch {}
  }

  const submitMakeAvailable = async () => {
    setPendingCancellationAuthorization({
      ...unitData,
      unitCode: unitData.unit_id || unitData.unitCode,
      lotType: unitData.lot_type,
      installmentPricePerSqm: unitData.installmentPricePerSqm ?? unitData.pricePerSqm,
      cashPricePerSqm: unitData.cashPricePerSqm ?? unitData.pricePerSqm,
      lotAreaSqm: unitData.lotAreaSqm,
      legalMiscRate: unitData.legalMiscRate,
      annualInterestRate: unitData.annualInterestRate,
      reservationFee: unitData.reservationFee,
      oldUnitIds: unitData.old_unit_ids === '-' ? '' : unitData.old_unit_ids,
      status: 'available',
      statusTransitionAction: 'reset_to_available',
      confirmSaleDataDeletion: true,
    })
    setConfirmAction(null)
  }

  const confirmSensitiveCancellation = async (payload) => {
    await handleSave(payload)
    setPendingCancellationAuthorization(null)
  }

  const showSettlementButton = !readOnly && (
    unitData.listing_status === 'Pending Cancellation' ||
    unitData.listing_status === 'Pending for Cancellation'
  )

  const showStartCancellationButton = !readOnly && canManageCancellation && ['Sold / Active', 'Fully Paid'].includes(unitData.listing_status)
  const showAvailableButton = !readOnly && unitData.listing_status === 'Cancelled'
  const showCorrectionButton = !readOnly && canCorrectReservation && unitData.listing_status === 'Sold / Active'

  return (
    <div className="flex flex-col gap-5">
      {alert ? (
        <StatusAlert
          type={alert.type}
          message={alert.message}
          onClose={() => setAlert(null)}
        />
      ) : null}

      {readOnly ? (
        <StatusAlert type="info" message="Historical account details are read-only. Listing changes and cancellation actions are disabled." />
      ) : null}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <p className="text-xs font-black uppercase tracking-wide text-blue-700">Unit & Status</p>
            <h2 className="mt-1 text-2xl font-black text-slate-950">
              Listing Details - {unitId}
            </h2>
            <p className="mt-1 text-sm font-semibold text-slate-500">
              {member ? `Buyer and payment details apply to the entire ${combination.unitLabel || combination.reference} package.` : 'Main listing information from the database.'}
            </p>
            {member ? (
              <label className="mt-3 flex flex-wrap items-center gap-2 text-sm font-bold text-slate-700">
                Package member
                <select
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2"
                  value={member.id}
                  disabled={Boolean(fixedMemberId)}
                  onChange={event => {
                    setMemberSelection({ combinationId: combination.id, memberId: event.target.value })
                    setShowMemberNotice(true)
                  }}
                >
                  {members.map(item => <option key={item.id} value={item.id}>{item.unitId}</option>)}
                </select>
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={unitData.listing_status} />
            <StatusPill status={unitData.document_status} />

            {showCorrectionButton ? (
              <button
                type="button"
                onClick={() => onCorrectReservation?.()}
                disabled={isSaving}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-orange-200 bg-orange-50 px-4 text-sm font-black text-orange-700 transition hover:bg-orange-100 disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
              >
                <FiRotateCcw className="h-4 w-4" />
                Correct Reservation
              </button>
            ) : null}

            {!readOnly && (!member || canEditListing) ? (
              <button
                type="button"
                onClick={() => canEditListing && openListingEditor()}
                disabled={isSaving || !canEditListing}
                title={!canEditListing ? 'Protected listing details are locked. Use the dedicated cancellation actions if permitted.' : 'Edit listing details'}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-black text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
              >
                <FiEdit3 className="h-4 w-4" />
                Edit
              </button>
            ) : null}

            {showStartCancellationButton ? (
              <button
                type="button"
                onClick={submitStartCancellation}
                disabled={isSaving}
                className="inline-flex h-10 items-center justify-center rounded-xl bg-orange-600 px-4 text-sm font-black text-white transition hover:bg-orange-700 disabled:opacity-50"
              >
                Start Cancellation
              </button>
            ) : null}

            {showSettlementButton && canSettleCancellation ? (
              <button
                type="button"
                onClick={() => setShowSettlementModal(true)}
                disabled={isSaving}
                title="Open Cancellation Settlement / Refund"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-orange-600 px-4 text-sm font-black text-white transition hover:bg-orange-700 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:hover:bg-slate-100 active:scale-[0.98]"
              >
                Settlement
              </button>
            ) : null}

            {showSettlementButton && canManageCancellation ? (
              <button
                type="button"
                onClick={() => setConfirmAction('cancel-cancellation')}
                disabled={isSaving}
                title="Return the buyer account to Sold / Active"
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-black text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
              >
                <FiRotateCcw className="h-4 w-4" />
                Cancel Cancellation
              </button>
            ) : null}

            {showAvailableButton && canReleaseCancelledUnit ? (
              <button
                type="button"
                onClick={() => setConfirmAction('make-available')}
                disabled={isSaving}
                title="Close the cancelled account and return the unit to Available"
                className="inline-flex h-10 items-center justify-center rounded-xl bg-emerald-600 px-4 text-sm font-black text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 active:scale-[0.98]"
              >
                Close Account & Make Available
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {member ? (
        <div
          role="status"
          aria-atomic="true"
          className={`pointer-events-none fixed inset-x-4 bottom-4 z-50 flex items-center gap-2 rounded-xl border border-blue-200 bg-white px-4 py-3 text-sm font-semibold text-slate-800 shadow-lg sm:left-auto motion-safe:transition motion-safe:duration-200 print:hidden ${memberNoticeVisible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'} motion-reduce:translate-y-0`}
        >
          <FiCheckCircle aria-hidden="true" className="h-5 w-5 shrink-0 text-blue-600" />
          {memberNoticeVisible ? `Viewing unit ${member.unitId}` : null}
        </div>
      ) : null}

      <SectionBlock
        title="Unit / Project Information"
        description="Project, unit ID history, cadastral lots, and current listing status."
        icon={FiHome}
      >
        <DetailBox label="Project" value={unitData.project_name} />
        <DetailBox label="Project Storage Code" value={project?.storageCode || project?.lot_project_storage_code || '-'} />
        <DetailBox label="Project Location" value={unitData.project_location} />
        <DetailBox label="Administrator" value={unitData.administrator} />
        <DetailBox label="Cadastral Lot No." value={member ? member.cadastralLots?.join(', ') : unitData.cadastral_lot_no} />
        <DetailBox label="Unit ID" value={unitId} highlight />
        <DetailBox label="Listing Storage Code" value={member ? member.storageCode : unitData.storageCode || unitData.lot_project_listing_storage_code} />
        <DetailBox
          label="Protected Account Folder"
          value={(unitData.accountReference || unitData.account_reference)
            ? `${project?.storageCode || project?.lot_project_storage_code || 'PRJ-'}/accounts/${unitData.accountReference || unitData.account_reference}`
            : '-'}
        />
        <DetailBox label="Old Unit IDs" value={member ? member.oldUnitIds : unitData.old_unit_ids} />
        <DetailBox label="Lot Type" value={member ? member.lotType : unitData.lot_type} />
        <DetailBox label="Classification" value={member ? member.classification : unitData.classification} />
        <DetailBox label="Listing Status" value={unitData.listing_status} highlight />
      </SectionBlock>

      <SectionBlock
        title="Lot Pricing"
        description="Compare the installment and cash computations side by side."
        icon={FiDollarSign}
        contentClassName="space-y-4 p-5"
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <DetailBox label="Lot Area SQM" value={member ? `${member.area} sqm` : unitData.lot_area_sqm} />
          <DetailBox label="LMF Rate" value={member ? `${member.lmfRate}%` : unitData.lmf_rate} />
          <DetailBox
            label={member ? 'Reservation Fee Default' : 'Reservation Fee'}
            value={money(member ? member.reservationFee : unitData.reservationFee)}
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <PricingColumn
            title="Installment Pricing"
            description="Price, LMF, TCP, and interest for installment payment."
            icon={FiCreditCard}
          >
            <DetailBox label="Price / SQM" value={money(memberInstallment?.pricePerSqm ?? unitData.installmentPricePerSqm ?? unitData.pricePerSqm)} />
            <DetailBox label="Net Selling Price" value={money(memberInstallment?.netSellingPrice ?? unitData.installmentNetSellingPrice ?? unitData.netSellingPrice)} />
            <DetailBox label="LMF Amount" value={money(memberInstallment?.lmfAmount ?? unitData.installmentLmfAmount ?? unitData.lmfAmount)} />
            <DetailBox label="TCP" value={money(member?.installmentPrice ?? unitData.installmentTcp ?? unitData.tcpAmount)} highlight />
            <DetailBox label="Annual Interest Rate" value={annualInterestRate == null ? '—' : `${Number(annualInterestRate).toFixed(2)}%`} long />
          </PricingColumn>

          <PricingColumn
            title="Cash Pricing"
            description="Price, LMF, and TCP for full cash payment."
            icon={FiDollarSign}
            tone="emerald"
          >
            <DetailBox label="Price / SQM" value={money(memberCash?.pricePerSqm ?? unitData.cashPricePerSqm ?? unitData.pricePerSqm)} />
            <DetailBox label="Net Selling Price" value={money(memberCash?.netSellingPrice ?? unitData.cashNetSellingPrice ?? unitData.netSellingPrice)} />
            <DetailBox label="LMF Amount" value={money(memberCash?.lmfAmount ?? unitData.cashLmfAmount ?? unitData.lmfAmount)} />
            <DetailBox label="TCP" value={money(member?.cashPrice ?? unitData.cashTcp ?? unitData.tcpAmount)} highlight />
            <DetailBox label="Interest" value="Not applicable" long />
          </PricingColumn>
        </div>

        {unitData.hasClientProfile ? (
          <div className="rounded-2xl border border-violet-200 bg-violet-50/40 p-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="text-base font-black text-violet-950">Selected Contract Computation</h3>
                <p className="mt-0.5 text-xs font-semibold text-slate-500">Saved pricing and payment terms for this buyer account.</p>
              </div>
              <span className="inline-flex w-fit rounded-full border border-violet-200 bg-white px-3 py-1 text-xs font-black text-violet-700">
                {String(unitData.selectedPricingMode || unitData.modeOfPayment || 'installment').toUpperCase()}
              </span>
            </div>

            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <DetailBox label="Sale Discount" value={`${Number(unitData.saleDiscountPercentage || 0)}% (${money(unitData.saleDiscountAmount)})`} />
              <DetailBox label="Contract Net Selling Price" value={unitData.net_selling_price} />
              <DetailBox label="Contract LMF Amount" value={unitData.lmf_amount} />
              <DetailBox label="Contract TCP" value={unitData.tcp} highlight />
              {Number(unitData.soaLmfWaivedAmount || 0) > 0 ? <DetailBox label="LMF Status" value={`Waived (${money(unitData.soaLmfWaivedAmount)})`} highlight /> : null}
            </div>

            {String(unitData.modeOfPayment || '').toLowerCase() !== 'cash' ? (
              <div className="mt-4 border-t border-violet-200 pt-4">
                <h4 className="text-sm font-black text-violet-950">Downpayment Computation</h4>
                <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  <DetailBox
                    label={unitData.soaDownpaymentInputMode === 'amount'
                      ? 'DP Target (Actual Amount)'
                      : `DP Target (${Number(unitData.soaDownpaymentPercentage || 0)}%)`}
                    value={money(unitData.soaDpTarget)}
                  />
                  <DetailBox
                    label={unitData.soaDpDiscountFixedAmount != null
                      ? 'DP Discount (Actual Amount)'
                      : `DP Discount (${Number(unitData.soaDpDiscountPercentage || 0)}%)`}
                    value={money(unitData.soaDpDiscountAmount)}
                  />
                  <DetailBox label="DP After Discount" value={money(unitData.soaDpAfterDiscount)} />
                  <DetailBox label="Reservation Applied to DP" value={money(unitData.soaReservationDpCredit)} />
                  <DetailBox label="Remaining DP Payable" value={money(unitData.soaRemainingDpPayable)} highlight />
                  <DetailBox label={`DP per Term (${Number(unitData.soaDownpaymentTerms || 0)})`} value={money(unitData.soaDpAmountPerTerm)} />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </SectionBlock>

      <SectionBlock title="Buyer Information" description="Buyer profile and assigned account details." icon={FiUser}>
        <DetailBox label="Buyer Name" value={unitData.buyer_name} />
        <DetailBox label="Spouse / Co-owner" value={unitData.spouse_co_owner} />
        <DetailBox label="Email" value={unitData.email} />
        <DetailBox label="Contact No." value={unitData.contact_no} />
        <DetailBox label="Address" value={unitData.address} long />
        <DetailBox label="Assigned Seller" value={unitData.assigned_user} />
        <DetailBox label="First Due Date" value={unitData.due_day} />
      </SectionBlock>

      <SectionBlock title="Payment Information" description="Current payment progress and balance." icon={FiCreditCard}>
        <DetailBox label="Total Paid" value={unitData.total_paid} />
        <DetailBox label="Balance" value={unitData.balance} highlight />
        <DetailBox label="Payment Status" value={unitData.payment_status} />
        <DetailBox label="Payment Count" value={unitData.payment_count} />
        <DetailBox label="Latest Payment Date" value={unitData.latest_payment_date} />
        <DetailBox label="Latest Payment Amount" value={unitData.latest_payment_amount} />
      </SectionBlock>

      {unitData.hasCancellationSettlement && ['Cancelled', 'Available'].includes(unitData.listing_status) ? (
        <SectionBlock title="Cancellation Settlement" description="Saved refund, retained amount, and commission history for the cancelled sale." icon={FiDollarSign}>
          <DetailBox label="Refund Type" value={String(unitData.cancellationRefundType || '-').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())} />
          <DetailBox label="Cash Collected at Cancellation" value={unitData.cancellationCashCollectedLabel} />
          <DetailBox label="Refunded Amount" value={unitData.refundAmountLabel} highlight />
          <DetailBox label="Discontinued Amount" value={unitData.discontinuedAmountLabel} />
          <DetailBox label="Released Commission" value={unitData.releasedCommissionAtCancellationLabel} />
          <DetailBox label="Refund Date" value={unitData.refundDate} />
          <DetailBox label="Refund Reference" value={unitData.refundReference} />
          <DetailBox label="Cancelled At" value={unitData.cancelledAt} />
          <DetailBox label="Cancellation Reason" value={unitData.cancellationReason} long />
          <DetailBox label="Settlement Notes" value={unitData.cancellationSettlementNotes} long />
          <DetailBox label="Account History" value={unitData.saleDataArchivedAt === '-' ? 'Will remain after returning the unit to Available' : `Retained since ${unitData.saleDataArchivedAt}`} long />
        </SectionBlock>
      ) : null}

      <SectionBlock
        title="Seller / Commission"
        description="Assigned seller details and the saved commission distribution for this sale."
        icon={FiBriefcase}
        action={!readOnly && (unitData.hasClientProfile || unitData.rawStatus === 'sold') ? (
          <button
            type="button"
            onClick={() => setShowEditSellerChoice(true)}
            disabled={(!canAdjustCommission && !canChangeAssignedSeller) || isAdjustingCommission}
            title={(!canAdjustCommission && !canChangeAssignedSeller) ? 'You do not have permission to edit seller or commission details.' : 'Edit seller or commission'}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-black text-blue-700 transition hover:border-blue-300 hover:bg-blue-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 sm:w-auto"
          >
            <FiEdit3 className="h-4 w-4" />
            {isAdjustingCommission ? 'Applying...' : 'Edit Seller / Commission'}
          </button>
        ) : null}
      >
        <DetailBox label="Assigned Seller" value={unitData.seller} />
        <DetailBox label="Seller Role" value={unitData.seller_role} />
        <DetailBox label="Group" value={unitData.seller_group} />
        <DetailBox label="Sale Channel" value={unitData.sale_channel} />
        <DetailBox label="Seller Email" value={unitData.seller_email} />
        <DetailBox label="Seller Contact No." value={unitData.seller_contact_no} />
        <DetailBox label="Seller Status" value={unitData.seller_status} />
        <DetailBox label="Accreditation Date" value={unitData.seller_accreditation_date} />

        <div className="sm:col-span-2 xl:col-span-4">
          <CommissionDistribution rows={commissionRows} />
        </div>
      </SectionBlock>

      <SectionBlock title="Documents" description="Document checklist progress." icon={FiFileText}>
        <DetailBox label="Total Documents" value={unitData.total_documents} />
        <DetailBox label="Required Documents" value={unitData.required_documents} />
        <DetailBox label="Submitted Documents" value={unitData.submitted_documents} />
        <DetailBox label="Approved Documents" value={unitData.approved_documents} />
        <DetailBox label="Missing Required" value={unitData.missing_required} />
        <DetailBox label="Document Status" value={unitData.document_status} highlight />
      </SectionBlock>

      <SectionBlock title="System Information" description="Created and updated timestamps." icon={FiSettings}>
        <DetailBox label="Created At" value={unitData.created_at} />
        <DetailBox label="Updated At" value={unitData.updated_at} />
        <DetailBox label="Client Unit Created" value={unitData.client_unit_created} />
        <DetailBox label="Client Unit Updated" value={unitData.client_unit_updated} />
      </SectionBlock>

      {!readOnly ? (
        <>
        <ConfirmActionModal
        open={confirmAction === 'cancel-cancellation'}
        title="Cancel Pending Cancellation?"
        message="The buyer account returns to Sold / Active. Buyer, payment, SOA, document, and commission records remain unchanged."
        confirmLabel="Return to Sold / Active"
        tone="primary"
        isPending={isSaving}
        onClose={() => setConfirmAction(null)}
        onConfirm={submitCancelCancellation}
      />

      <ConfirmActionModal
        open={confirmAction === 'make-available'}
        title="Close Account and Return Unit to Available?"
        message="The cancelled buyer account remains in Account History with its payments, logs, SOA, documents, commissions, receipts, and uploaded files. A future buyer will receive a separate account."
        confirmLabel="Close Account & Make Available"
        tone="primary"
        isPending={isSaving}
        onClose={() => setConfirmAction(null)}
        onConfirm={submitMakeAvailable}
      />

        </>
      ) : null}

      {!readOnly && canSettleCancellation && showSettlementModal ? (
        <CancellationSettlementModal
          unitId={unitData.unit_id || unitData.unitCode}
          buyerName={unitData.buyer_name}
          cashCollected={unitData.totalPaid}
          onClose={() => setShowSettlementModal(false)}
          onConfirm={handleSettleCancellation}
          isSaving={isSaving}
        />
      ) : null}

      {pendingCancellationAuthorization ? (
        <CancellationAuthorizationModal
          payload={pendingCancellationAuthorization}
          onRequestCode={onRequestCancellationCode}
          onConfirm={confirmSensitiveCancellation}
          onClose={() => !isSaving && setPendingCancellationAuthorization(null)}
          isSaving={isSaving}
          isRequestingCode={isRequestingCancellationCode}
        />
      ) : null}

      {!readOnly && canEditListing && showEditModal ? (
        <EditUnitStatusModal
          listing={editListing}
          editingPackageMember={Boolean(editedMember)}
          project={project}
          listingDocuments={listingDocuments}
          libraryDocuments={libraryDocuments}
          projectDefaultDocuments={projectDefaultDocuments}
          onClose={() => setShowEditModal(false)}
          onSave={payload => handleSave(editedMember ? {
            ...payload,
            memberListing: editListing,
            combinationMemberEdit: { id: memberEdit.id, version: memberEdit.version },
          } : payload)}
          isSaving={isSaving}
        />
      ) : null}

      {!readOnly && showEditSellerChoice ? (
        <div role="dialog" aria-modal="true" aria-label="Edit Seller or Commission" className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px] sm:p-5">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <header className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
              <div><h3 className="text-lg font-black text-slate-950">Edit Seller / Commission</h3>
                <p className="mt-1 text-xs font-semibold text-slate-500">Select what you need to update for this buyer account.</p></div>
              <button type="button" aria-label="Close options" onClick={() => setShowEditSellerChoice(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><FiX/></button>
            </header>
            <div className="space-y-3 p-5">
              <button type="button" disabled={!canChangeAssignedSeller} onClick={() => {setShowEditSellerChoice(false);setShowChangeSellerModal(true)}}
                className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-4 text-left transition hover:border-blue-300 hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-45">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-700"><FiUserCheck size={19}/></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-black text-slate-900">Change Assigned Seller</span>
                  <span className="mt-1 block text-xs leading-relaxed text-slate-500">Replace the seller or request a protected reassignment for an account with financial activity.</span></span>
                <FiChevronRight className="shrink-0 text-slate-400 group-hover:text-blue-600"/>
              </button>
              <button type="button" disabled={!canAdjustCommission} onClick={() => {setShowEditSellerChoice(false);setShowRecalculateModal(true)}}
                className="group flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-4 text-left transition hover:border-blue-300 hover:bg-blue-50/40 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-45">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-700"><FiPercent size={19}/></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-black text-slate-900">Adjust Commission</span>
                  <span className="mt-1 block text-xs leading-relaxed text-slate-500">Keep the assigned seller and adjust this buyer account's saved commission rates.</span></span>
                <FiChevronRight className="shrink-0 text-slate-400 group-hover:text-blue-600"/>
              </button>
              {canAdjustCommission && buyerAccountId ? <button type="button" onClick={() => { setShowEditSellerChoice(false); setShowCompanyProfitModal(true) }}
                className="flex w-full items-center gap-3 rounded-xl border border-slate-200 px-4 py-4 text-left hover:border-blue-300 hover:bg-blue-50">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700"><FiDollarSign size={19}/></span>
                <span className="min-w-0 flex-1"><span className="block text-sm font-black text-slate-900">Adjust Unit Company Profit</span>
                  <span className="mt-1 block text-xs text-slate-500">Set a Company Profit rate or amount for this buyer account.</span></span>
                <FiChevronRight className="shrink-0 text-slate-400"/>
              </button> : null}
            </div>
            <footer className="flex justify-end border-t border-slate-100 bg-slate-50 px-5 py-3">
              <button type="button" onClick={() => setShowEditSellerChoice(false)} className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-100">Cancel</button>
            </footer>
          </div>
        </div>
      ) : null}

      {!readOnly && canChangeAssignedSeller && showChangeSellerModal ? (
        <ChangeAssignedSellerModal listing={unitData} accountId={buyerAccountId} actorRole={actorRole}
          onClose={() => setShowChangeSellerModal(false)} onLoadOptions={onLoadSellerChangeOptions}
          onPreview={onPreviewSellerChange} onRequest={onRequestSellerChange} onConfirm={onConfirmSellerChange}/>
      ) : null}

      {!readOnly && canAdjustCommission && showRecalculateModal ? (
        <RecalculateCommissionModal
          listing={unitData}
          commissionState={unitData.commissionAdjustment || unitData.commissionRecalculation || {}}
          isRequestingCode={isRequestingCommissionCode}
          isSaving={isAdjustingCommission}
          actorRole={actorRole}
          auditCaseId={workflowAuditCaseId}
          onClose={() => setShowRecalculateModal(false)}
          onRequestCode={onRequestCommissionAdjustmentCode}
          onConfirm={onAdjustCommission}
          onOpenCompanyProfit={buyerAccountId ? () => { setShowRecalculateModal(false); setShowCompanyProfitModal(true) } : undefined}
        />
      ) : null}
      {!readOnly && canAdjustCommission && buyerAccountId && showCompanyProfitModal ? (
        <UnitCompanyProfitModal unit={combination?.unitLabel || unitId} accountId={buyerAccountId}
          records={unitData.commissionAdjustment?.companyProfit || []}
          onClose={() => setShowCompanyProfitModal(false)} onAction={onCompanyProfitAction} />
      ) : null}
    </div>
  )
}

export default UnitStatus




