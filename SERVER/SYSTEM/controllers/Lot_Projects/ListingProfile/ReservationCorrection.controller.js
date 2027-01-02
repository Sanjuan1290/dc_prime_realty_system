import { beginHeadReviewTransaction, commitHeadReviewTransaction } from '../../../services/headReviewEdit.service.js';
import { isOwnerAdministrator } from '../../../config/permissions.js';
import bcrypt from 'bcrypt';
import { combinationAvailable, loadActiveCombination, loadProjectCombinations, packageListing, syncCombinationMemberStatus } from '../_shared/listingCombinations.js';
import {
  db,
  getErrorMessage,
  tableExists,
  columnExists,
  getProjectBySlug,
  getListingLookupWhere,
  getComputedSoaTerms,
  getUserFullName,
  rebuildListingPaymentAllocationsChronologically,
  todayDateOnly,
} from '../_shared/lotProject.shared.js'
import { getListingPricingForMode } from '../_shared/listingPricing.js'
import {
  insertReservationDocuments,
  getCombinationDocumentRequirements,
  replaceReservationSchedules,
} from './ReserveListing.controller.js'
import { replaceReservationCommissions } from '../Commissions/commissionHierarchy.service.js'
import { writeAuditLog } from '../../System/auditLogs.controller.js'
import { sendEmail } from '../../../services/email.service.js'
import { syncCommissionProgressForListing } from '../../../services/commissionProgress.service.js'
import {
  reconcileAccountProtectedStorage,
  retargetAccountProtectedFileMetadata,
} from '../../../services/accountProtectedStorage.service.js'
import {
  createSensitiveActionVerification,
  getSensitiveActionRequestIp,
  maskSensitiveActionEmail,
  SENSITIVE_ACTION_CODE_EXPIRY_MINUTES,
  verifyAndConsumeSensitiveAction,
} from '../../../services/sensitiveActionVerification.service.js'
import { createProtectedChangeRequest, consumeProtectedChange } from '../../../services/protectedChange.service.js'
import { assertEntityNotReviewLocked, createOperationalReview, getReturnedOperationalReviewForActor, resubmitReturnedOperationalReview } from '../../../services/operationalReview.service.js'
import { getPendingAuditCorrectionCase, advanceAuditCaseToRecheck } from '../../../services/auditCaseAuthorization.service.js'

const CORRECTION_TABLE = 'lot_project_reservation_corrections'
const clean = (value = '') => String(value ?? '').trim()
const readJson = value => typeof value === 'string' ? JSON.parse(value) : value;
const packageEvidence = (listing) => listing.combination ? {
  packageReference: listing.combination.reference,
  packageUnitIds: listing.combination.members.map(member => member.unitId),
  packageVersion: listing.combination.memberVersion,
} : {};
const number = (value, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
const bool = (value) => value === true || Number(value || 0) === 1 || String(value || '').toLowerCase() === 'true'
const dateOnly = (value) => {
  if (!value) return null
  const text = String(value)
  return text.length >= 10 ? text.slice(0, 10) : text
}
const money = (value) => Math.round((number(value) + Number.EPSILON) * 100) / 100


const CONTROLLED_CORRECTION_ACTION = 'lot_project_controlled_unit_correction'
const CONTROLLED_CORRECTION_ENTITY = 'lot_project_account'
const escapeHtml = (value = '') => clean(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

const buildControlledCorrectionPayload = ({ actor, source, bundle, destination, computation, reason }) => ({
  action: CONTROLLED_CORRECTION_ACTION,
  actorId: Number(actor?.id || 0),
  accountId: Number(bundle?.lot_project_account_id || 0),
  clientProfileId: Number(bundle?.lot_project_client_profile_id || 0),
  sourceListingId: Number(source?.lot_project_listing_id || 0),
  sourceUnitId: clean(source?.lot_project_listing_unit_id),
  destinationListingId: Number(destination?.lot_project_listing_id || 0),
  destinationUnitId: clean(destination?.lot_project_listing_unit_id),
  ...(source.combination ? { sourcePackage: packageEvidence(source), destinationPackage: packageEvidence(destination) } : {}),
  reason: clean(reason),
  terms: {
    modeOfPayment: clean(computation?.terms?.modeOfPayment),
    saleDiscountPercentage: number(computation?.terms?.saleDiscountPercentage),
    reservationFee: number(computation?.terms?.reservationFee),
    reservationFeeAppliedToDownpayment: Boolean(computation?.terms?.reservationFeeAppliedToDownpayment),
    legalMiscFeeMode: clean(computation?.terms?.legalMiscFeeMode),
    startingDate: dateOnly(computation?.terms?.startingDate),
    firstDueDate: dateOnly(computation?.terms?.firstDueDate),
    downpaymentPercentage: number(computation?.terms?.downpaymentPercentage),
    downpaymentInputMode: clean(computation?.terms?.downpaymentInputMode),
    downpaymentAmount: computation?.terms?.downpaymentAmount == null ? null : number(computation.terms.downpaymentAmount),
    downpaymentTerms: number(computation?.terms?.downpaymentTerms),
    monthlyTerms: number(computation?.terms?.monthlyTerms),
    annualInterestRate: number(computation?.terms?.annualInterestRate),
    interestRateOverridden: Boolean(computation?.terms?.interestRateOverridden),
    dpDiscountPercentage: number(computation?.terms?.dpDiscountPercentage),
    ...(computation?.terms?.dpDiscountAmount == null ? {} : { dpDiscountAmount: computation.terms.dpDiscountAmount }),
    dailyPenaltyRate: number(computation?.terms?.dailyPenaltyRate),
    penaltyGraceDays: number(computation?.terms?.penaltyGraceDays),
    penaltyEffectiveFrom: dateOnly(computation?.terms?.penaltyEffectiveFrom),
    sellerId: Number(computation?.terms?.sellerId || 0),
    saleChannel: clean(computation?.terms?.saleChannel),
  },
  pricing: {
    baseSellingPrice: money(computation?.pricing?.baseSellingPrice),
    netSellingPrice: money(computation?.pricing?.netSellingPrice),
    lmfAmount: money(computation?.pricing?.lmfAmount),
    tcp: money(computation?.pricing?.tcp),
  },
})

const sendControlledCorrectionCodeEmail = async ({ actor, code, source, destination, bundle, reason }) => {
  const companyName = clean(process.env.COMPANY_NAME) || 'D&C Prime Realty'
  const actorName = getUserFullName(actor) || 'Super Admin'
  const buyerName = bundle?.buyer_full_name || bundle?.buyer_name_snapshot || 'Buyer'
  await sendEmail({
    to: actor.email,
    subject: `Controlled unit correction code - ${source.lot_project_listing_unit_id} to ${destination.lot_project_listing_unit_id}`,
    text: [
      `Hello ${actorName},`, '',
      `Your verification code is ${code}.`,
      `Buyer: ${buyerName}`,
      `Account: ${bundle?.account_reference || '-'}`,
      `Wrong unit: ${source.lot_project_listing_unit_id}`,
      `Correct unit: ${destination.lot_project_listing_unit_id}`,
      `Reason: ${reason}`,
      `This code expires in ${SENSITIVE_ACTION_CODE_EXPIRY_MINUTES} minutes.`, '',
      'This correction moves an account with verified financial activity. Do not share this code.', '', companyName,
    ].join('\n'),
    html: `<div style="font-family:Arial,sans-serif;max-width:620px;margin:auto;color:#0f172a"><h2>${escapeHtml(companyName)}</h2><p>Hello ${escapeHtml(actorName)},</p><p>Use this code to authorize a controlled reservation correction for <strong>${escapeHtml(buyerName)}</strong>.</p><div style="font-size:30px;font-weight:800;letter-spacing:8px;padding:18px;background:#fffbeb;border:1px solid #fcd34d;border-radius:12px;text-align:center">${code}</div><p><strong>Account:</strong> ${escapeHtml(bundle?.account_reference || '-')}<br/><strong>Wrong unit:</strong> ${escapeHtml(source.lot_project_listing_unit_id)}<br/><strong>Correct unit:</strong> ${escapeHtml(destination.lot_project_listing_unit_id)}<br/><strong>Reason:</strong> ${escapeHtml(reason)}</p><p>This code expires in ${SENSITIVE_ACTION_CODE_EXPIRY_MINUTES} minutes.</p><p style="color:#92400e"><strong>This account already has verified payment activity. Confirm the buyer and both units before using the code.</strong></p></div>`,
  })
}

const ensureCorrectionSchema = async (connection) => {
  if (!(await tableExists(connection, CORRECTION_TABLE))) {
    const error = new Error('Reservation correction database migration is incomplete. Run server/migrations/20260908_reservation_corrections.sql.')
    error.statusCode = 500
    throw error
  }
}

const listingSelectSql = (hasAnnualInterest = true) => `
  SELECT
    l.lot_project_listing_id,
    l.lot_project_id,
    l.lot_project_listing_unit_id,
    l.lot_project_listing_status,
    l.lot_project_listing_sold_substatus,
    l.lot_project_listing_area_sqm,
    l.lot_project_listing_price_per_sqm,
    l.lot_project_listing_installment_price_per_sqm,
    l.lot_project_listing_cash_price_per_sqm,
    l.lot_project_listing_lmf_rate,
    l.lot_project_listing_reservation_fee,
    l.lot_project_listing_net_selling_price,
    l.lot_project_listing_lmf_amount,
    l.lot_project_listing_tcp,
    ${hasAnnualInterest ? 'l.annual_interest_rate' : '0 AS annual_interest_rate'},
    l.current_account_id
  FROM lot_project_listings l
`

const getSourceListing = async (connection, projectId, listingLookup, { forUpdate = false } = {}) => {
  const lookup = getListingLookupWhere(listingLookup, 'l')
  const hasAnnualInterest = await columnExists(connection, 'lot_project_listings', 'annual_interest_rate')
  const [rows] = await connection.query(
    `${listingSelectSql(hasAnnualInterest)}
     WHERE l.lot_project_id = ? AND ${lookup.sql}
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    [projectId, ...lookup.params]
  )
  return rows[0] || null
}

const getListingById = async (connection, projectId, listingId, { forUpdate = false } = {}) => {
  const hasAnnualInterest = await columnExists(connection, 'lot_project_listings', 'annual_interest_rate')
  const [rows] = await connection.query(
    `${listingSelectSql(hasAnnualInterest)}
     WHERE l.lot_project_id = ? AND l.lot_project_listing_id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    [projectId, listingId]
  )
  return rows[0] || null
}

const getCurrentAccountBundle = async (connection, sourceListing, { forUpdate = false } = {}) => {
  const accountId = Number(sourceListing?.current_account_id || 0)
  if (!accountId) return null

  const [rows] = await connection.query(
    `SELECT
       account.*,
       profile.*,
       history.reservation_status,
       history.reserved_at AS history_reserved_at,
       history.unit_id_snapshot AS history_unit_id_snapshot,
       history.tcp_snapshot,
       history.price_per_sqm_snapshot,
       history.base_selling_price_snapshot,
       history.net_selling_price_snapshot,
       history.lmf_amount_snapshot,
       history.sale_discount_percentage_snapshot,
       history.sale_discount_amount_snapshot,
       history.dp_discount_percentage_snapshot,
       history.dp_discount_amount_snapshot
     FROM lot_project_accounts account
     INNER JOIN lot_project_client_profiles profile
       ON profile.lot_project_client_profile_id = account.lot_project_client_profile_id
     LEFT JOIN lot_project_reservation_history history
       ON history.lot_project_reservation_history_id = account.lot_project_reservation_history_id
     WHERE account.lot_project_account_id = ?
       AND account.lot_project_listing_id = ?
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    [accountId, sourceListing.lot_project_listing_id]
  )
  return rows[0] || null
}

const getCorrectionSafety = async (connection, bundle, { packageCorrection = false } = {}) => {
  const hardReasons = []
  if (!bundle) {
    hardReasons.push('No current buyer account is linked to this listing.')
    return { eligible: false, controlledEligible: false, reasons: hardReasons, hardReasons, paymentCount: 0, cancelledPaymentCount: 0, uploadedFileCount: 0, releasedCommissionCount: 0 }
  }

  if (String(bundle.account_status || '') !== 'active') {
    hardReasons.push('Only an active buyer account can use Administrative Reservation Correction.')
  }
  if (String(bundle.lot_project_client_profile_status || '') !== 'active') {
    hardReasons.push('The current buyer profile is not active.')
  }
  if (bundle.reservation_status && String(bundle.reservation_status) !== 'active') {
    hardReasons.push('The reservation is already in a cancellation workflow.')
  }

  const profileId = Number(bundle.lot_project_client_profile_id || 0)
  const accountId = Number(bundle.lot_project_account_id || 0)

  let paymentCount = 0
  let cancelledPaymentCount = 0
  if (await tableExists(connection, 'lot_project_payments')) {
    const hasAccountId = await columnExists(connection, 'lot_project_payments', 'lot_project_account_id')
    const [rows] = await connection.query(
      `SELECT
         COALESCE(SUM(CASE WHEN lot_project_payment_status = 'Verified' THEN 1 ELSE 0 END), 0) AS verified_total,
         COALESCE(SUM(CASE WHEN lot_project_payment_status = 'Cancelled' THEN 1 ELSE 0 END), 0) AS cancelled_total
       FROM lot_project_payments
       WHERE ${hasAccountId ? 'lot_project_account_id = ?' : 'lot_project_client_profile_id = ?'}`,
      [hasAccountId ? accountId : profileId]
    )
    paymentCount = Number(rows[0]?.verified_total || 0)
    cancelledPaymentCount = Number(rows[0]?.cancelled_total || 0)
  }

  // Buyer documents and payment proofs are account-owned protected files. They no
  // longer block a unit correction: their immutable file/payment IDs remain the
  // same and V4 Cloudinary storage is reconciled to PRJ/.../accounts/ACC-... .
  let uploadedFileCount = 0
  let buyerDocumentFileCount = 0
  let paymentProofFileCount = 0
  if (await tableExists(connection, 'lot_project_client_document_files')) {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM lot_project_client_document_files
       WHERE lot_project_account_id = ? AND file_status <> 'removed'`,
      [accountId]
    )
    buyerDocumentFileCount = Number(rows[0]?.total || 0)
    uploadedFileCount += buyerDocumentFileCount
  }
  if (await tableExists(connection, 'lot_project_payment_proofs')) {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM lot_project_payment_proofs proof
       INNER JOIN lot_project_payments payment
         ON payment.lot_project_payment_id = proof.lot_project_payment_id
       WHERE payment.lot_project_account_id = ? AND proof.proof_status = 'active'`,
      [accountId]
    )
    paymentProofFileCount = Number(rows[0]?.total || 0)
    uploadedFileCount += paymentProofFileCount
  }

  let legacyDocumentReferenceCount = 0
  if (await tableExists(connection, 'lot_project_client_documents')) {
    const hasCanonicalFiles = await tableExists(connection, 'lot_project_client_document_files')
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM lot_project_client_documents client_document
       WHERE client_document.lot_project_client_profile_id = ?
         AND NULLIF(TRIM(COALESCE(client_document.lot_project_client_document_file_url, '')), '') IS NOT NULL
         ${hasCanonicalFiles ? `AND NOT EXISTS (
           SELECT 1
           FROM lot_project_client_document_files file_row
           WHERE file_row.lot_project_client_document_id = client_document.lot_project_client_document_id
             AND file_row.file_status <> 'removed'
         )` : ''}`,
      [profileId]
    )
    legacyDocumentReferenceCount = Number(rows[0]?.total || 0)
    if (legacyDocumentReferenceCount > 0) hardReasons.push('Legacy buyer document files must be migrated to protected account storage before correcting the unit.')
  }

  // Signed acknowledgement copies can visibly contain the old Unit ID. They are
  // official signed artifacts and must be superseded/reissued rather than silently
  // retargeted by Administrative Reservation Correction.
  let signedAcknowledgementCount = 0
  if (await tableExists(connection, 'lot_project_payment_acknowledgement_files')) {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM lot_project_payment_acknowledgement_files
       WHERE lot_project_account_id = ? AND file_status = 'active'`,
      [accountId]
    )
    signedAcknowledgementCount = Number(rows[0]?.total || 0)
    if (signedAcknowledgementCount > 0) hardReasons.push('A signed payment acknowledgement already exists. Supersede or remove the active signed copy before correcting the unit.')
  }

  let releasedCommissionCount = 0
  if ((await tableExists(connection, 'lot_project_commission_releases')) && (await tableExists(connection, 'lot_project_commissions'))) {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total
       FROM lot_project_commission_releases release_row
       INNER JOIN lot_project_commissions commission
         ON commission.lot_project_commission_id = release_row.lot_project_commission_id
       WHERE commission.lot_project_client_profile_id = ?
         AND release_row.release_status = 'Released'`,
      [profileId]
    )
    releasedCommissionCount = Number(rows[0]?.total || 0)
    if (releasedCommissionCount > 0) hardReasons.push('Commission has already been released for this buyer account.')
  }

  if (packageCorrection && await tableExists(connection, 'lot_project_network_profit_accounts')
    && await tableExists(connection, 'lot_project_network_profit_releases')) {
    const [paidProfit] = await connection.query(`SELECT 1 FROM lot_project_network_profit_accounts p
      JOIN lot_project_network_profit_releases r ON r.profit_account_id = p.id
      WHERE p.lot_project_account_id = ? AND r.release_status = 'Released' LIMIT 1`, [accountId]);
    if (paidProfit.length) hardReasons.push('Company Profit has already been released for this package account.');
  }

  if (await tableExists(connection, 'lot_project_commission_receipts')) {
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total FROM lot_project_commission_receipts WHERE lot_project_client_profile_id = ?`,
      [profileId]
    )
    if (Number(rows[0]?.total || 0) > 0) hardReasons.push('Commission receipt records already exist for this buyer account.')
  }

  if (await tableExists(connection, 'lot_project_soa_statements')) {
    const hasAccountId = await columnExists(connection, 'lot_project_soa_statements', 'lot_project_account_id')
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total FROM lot_project_soa_statements
       WHERE ${hasAccountId ? 'lot_project_account_id = ?' : 'lot_project_client_profile_id = ?'}
         AND COALESCE(sent_count, 0) > 0`,
      [hasAccountId ? accountId : profileId]
    )
    if (Number(rows[0]?.total || 0) > 0) hardReasons.push('An SOA statement has already been sent for this buyer account.')
  }

  if (await tableExists(connection, 'lot_project_penalty_reliefs')) {
    const hasAccountId = await columnExists(connection, 'lot_project_penalty_reliefs', 'lot_project_account_id')
    const [rows] = await connection.query(
      `SELECT COUNT(*) AS total FROM lot_project_penalty_reliefs
       WHERE ${hasAccountId ? 'lot_project_account_id = ?' : 'lot_project_client_profile_id = ?'}`,
      [hasAccountId ? accountId : profileId]
    )
    if (Number(rows[0]?.total || 0) > 0) hardReasons.push('Penalty adjustment history already exists for this buyer account.')
  }

  const simplePaymentReason = paymentCount > 0
    ? 'This buyer account has a verified payment. Use the governed Controlled Unit Correction workflow (Sales Head approval, Auditor review, or Super Admin emergency fallback).'
    : null
  const reasons = [...(simplePaymentReason ? [simplePaymentReason] : []), ...hardReasons]
  return {
    eligible: hardReasons.length === 0 && paymentCount === 0,
    controlledEligible: hardReasons.length === 0 && paymentCount > 0,
    reasons,
    hardReasons,
    paymentCount,
    cancelledPaymentCount,
    uploadedFileCount,
    buyerDocumentFileCount,
    paymentProofFileCount,
    legacyDocumentReferenceCount,
    signedAcknowledgementCount,
    releasedCommissionCount,
  }
}

const normalizeTerms = (bundle, destinationListing, overrides = {}) => {
  const modeOfPayment = clean(overrides.modeOfPayment || bundle.soa_mode_of_payment).toLowerCase() === 'cash' ? 'cash' : 'installment'
  const interestRateOverridden = overrides.interestRateOverridden !== undefined
    ? bool(overrides.interestRateOverridden)
    : bool(bundle.soa_interest_rate_overridden)
  const annualInterestRate = interestRateOverridden
    ? number(overrides.annualInterestRate ?? bundle.soa_annual_interest_rate)
    : number(destinationListing.annual_interest_rate)
  const downpaymentInputMode = clean(overrides.downpaymentInputMode || bundle.soa_downpayment_input_mode) === 'amount' ? 'amount' : 'percentage'
  const legalMiscFeeMode = clean(overrides.legalMiscFeeMode || bundle.soa_legal_misc_fee_mode) === 'separate_soa_row'
    ? 'separate_soa_row'
    : 'include_in_monthly'
  const saleDiscountPercentage = number(overrides.saleDiscountPercentage ?? bundle.soa_sale_discount_percentage)
  const dpDiscountPercentage = number(overrides.dpDiscountPercentage ?? bundle.soa_dp_discount_percentage)
  const rawDpDiscountAmount = Object.hasOwn(overrides, 'dpDiscountAmount') ? overrides.dpDiscountAmount : bundle.soa_dp_discount_amount
  const dpDiscountAmount = modeOfPayment === 'cash' || rawDpDiscountAmount == null ? null : Number(rawDpDiscountAmount)
  const downpaymentPercentage = number(overrides.downpaymentPercentage ?? bundle.soa_downpayment_percentage, 30)
  const downpaymentAmount = downpaymentInputMode === 'amount'
    ? number(overrides.downpaymentAmount ?? bundle.soa_downpayment_amount)
    : null

  const terms = {
    buyerName: bundle.buyer_full_name || bundle.buyer_name_snapshot || '',
    sellerId: Number(overrides.sellerId || bundle.assigned_accredited_seller_id || 0),
    saleChannel: bundle.sale_channel || 'distributed',
    modeOfPayment,
    saleDiscountPercentage,
    reservationFee: number(overrides.reservationFee ?? destinationListing.lot_project_listing_reservation_fee),
    reservationFeeAppliedToDownpayment: overrides.reservationFeeAppliedToDownpayment !== undefined
      ? bool(overrides.reservationFeeAppliedToDownpayment)
      : bool(bundle.soa_reservation_fee_applied_to_downpayment),
    legalMiscFeeMode,
    startingDate: dateOnly(overrides.startingDate || bundle.soa_starting_date || bundle.reservation_date),
    firstDueDate: dateOnly(overrides.firstDueDate || bundle.soa_first_due_date || bundle.soa_starting_date || bundle.reservation_date),
    downpaymentPercentage,
    downpaymentInputMode,
    downpaymentAmount,
    downpaymentTerms: Math.max(0, Math.round(number(overrides.downpaymentTerms ?? bundle.soa_downpayment_terms, 3))),
    monthlyTerms: Math.max(1, Math.round(number(overrides.monthlyTerms ?? bundle.soa_monthly_terms, 36))),
    annualInterestRate,
    interestRateOverridden,
    dpDiscountPercentage,
    dpDiscountAmount,
    dailyPenaltyRate: number(overrides.dailyPenaltyRate ?? bundle.soa_penalty_rate_percent, 0.05),
    penaltyGraceDays: Math.max(0, Math.round(number(overrides.penaltyGraceDays ?? bundle.soa_penalty_grace_days, 0))),
    penaltyEffectiveFrom: dateOnly(overrides.penaltyEffectiveFrom ?? bundle.soa_penalty_effective_from),
  }

  if (!terms.sellerId) throw Object.assign(new Error('The current reservation does not have a valid assigned seller.'), { statusCode: 409 })
  if (terms.dailyPenaltyRate !== number(bundle.soa_penalty_rate_percent, 0.05)
    || terms.penaltyGraceDays !== Math.max(0, Math.round(number(bundle.soa_penalty_grace_days, 0)))
    || terms.penaltyEffectiveFrom !== dateOnly(bundle.soa_penalty_effective_from)) {
    throw Object.assign(new Error('Request changes to penalty settings through Payments / SOA.'), { statusCode: 409 })
  }
  if (terms.saleDiscountPercentage < 0 || terms.saleDiscountPercentage > 100) throw Object.assign(new Error('Sale discount percentage must be between 0 and 100.'), { statusCode: 400 })
  if (terms.dpDiscountPercentage < 0 || terms.dpDiscountPercentage > 100) throw Object.assign(new Error('Downpayment discount percentage must be between 0 and 100.'), { statusCode: 400 })
  if (dpDiscountAmount != null && (!Number.isFinite(dpDiscountAmount) || dpDiscountAmount < 0 || money(dpDiscountAmount) !== dpDiscountAmount)) throw Object.assign(new Error('Enter a non-negative peso discount with up to two decimal places.'), { statusCode: 400 })
  if (terms.downpaymentPercentage < 0 || terms.downpaymentPercentage > 100) throw Object.assign(new Error('Downpayment percentage must be between 0 and 100.'), { statusCode: 400 })
  if (terms.annualInterestRate < 0 || terms.annualInterestRate > 100) throw Object.assign(new Error('Annual interest rate must be between 0 and 100.'), { statusCode: 400 })
  if (terms.reservationFee < 0) throw Object.assign(new Error('Reservation fee cannot be negative.'), { statusCode: 400 })
  return terms
}

const buildDestinationComputation = (bundle, destinationListing, overrides = {}) => {
  const forPackage = Boolean(destinationListing.combination);
  if (forPackage && Object.keys(overrides).length) {
    throw Object.assign(new Error('Package correction carries the saved contract terms. Change terms through the existing account correction process.'), { statusCode: 409 });
  }
  const terms = normalizeTerms(bundle, destinationListing, forPackage ? { reservationFee: bundle.soa_reservation_fee } : overrides)
  const pricing = getListingPricingForMode(
    destinationListing,
    terms.modeOfPayment,
    terms.saleDiscountPercentage,
    destinationListing.lot_project_listing_lmf_rate
  )
  if (pricing.pricePerSqm <= 0 || pricing.baseSellingPrice <= 0) {
    throw Object.assign(new Error(`The destination listing does not have a valid ${terms.modeOfPayment} price per SQM.`), { statusCode: 409 })
  }
  if (forPackage && [
    [pricing.baseSellingPrice, bundle.soa_selected_base_selling_price ?? bundle.base_selling_price_snapshot],
    [pricing.netSellingPrice, bundle.soa_selected_net_selling_price ?? bundle.net_selling_price_snapshot],
    [pricing.lmfAmount, bundle.soa_selected_lmf_amount ?? bundle.lmf_amount_snapshot],
    [pricing.tcp, bundle.soa_selected_tcp ?? bundle.tcp_snapshot],
  ].some(([destination, saved]) => saved == null || money(destination) !== money(saved))) {
    throw Object.assign(new Error('Choose a package with the same saved selling price, legal / miscellaneous fees, and contract price.'), { statusCode: 409 });
  }

  const scheduleListing = {
    ...destinationListing,
    lot_project_listing_price_per_sqm: pricing.pricePerSqm,
    commissionBase: pricing.baseSellingPrice,
    soa_selected_price_per_sqm: pricing.pricePerSqm,
    soa_selected_base_selling_price: pricing.baseSellingPrice,
    soa_selected_net_selling_price: pricing.netSellingPrice,
    soa_selected_lmf_amount: pricing.lmfAmount,
    soa_selected_tcp: pricing.tcp,
    lot_project_listing_lmf_rate: pricing.legalMiscRate,
    lot_project_listing_net_selling_price: pricing.netSellingPrice,
    lot_project_listing_lmf_amount: pricing.lmfAmount,
    lot_project_listing_tcp: pricing.tcp,
    annual_interest_rate: number(destinationListing.annual_interest_rate),
  }
  terms.legalMiscFeeAmount = pricing.lmfAmount

  const computedTerms = getComputedSoaTerms({
    ...scheduleListing,
    buyer_full_name: terms.buyerName,
    soa_mode_of_payment: terms.modeOfPayment,
    soa_reservation_fee: terms.reservationFee,
    soa_reservation_fee_applied_to_downpayment: terms.reservationFeeAppliedToDownpayment ? 1 : 0,
    soa_starting_date: terms.startingDate,
    soa_first_due_date: terms.firstDueDate,
    soa_downpayment_percentage: terms.downpaymentPercentage,
    soa_downpayment_input_mode: terms.downpaymentInputMode,
    soa_downpayment_amount: terms.downpaymentAmount,
    soa_downpayment_terms: terms.downpaymentTerms,
    soa_monthly_terms: terms.monthlyTerms,
    soa_annual_interest_rate: terms.annualInterestRate,
    soa_interest_rate_overridden: terms.interestRateOverridden ? 1 : 0,
    soa_dp_discount_percentage: terms.dpDiscountPercentage,
    soa_dp_discount_amount: terms.dpDiscountAmount,
    soa_legal_misc_fee_mode: terms.legalMiscFeeMode,
    soa_legal_misc_fee_amount: pricing.lmfAmount,
  }, [])

  if (terms.downpaymentInputMode === 'amount' && number(terms.downpaymentAmount) > number(computedTerms.principalTcp)) {
    throw Object.assign(new Error('The carried downpayment amount is larger than the corrected unit contract principal. Adjust the downpayment amount before confirming.'), { statusCode: 400 })
  }
  if (terms.dpDiscountAmount != null && terms.dpDiscountAmount > computedTerms.downpaymentTargetTotal) {
    throw Object.assign(new Error('The peso discount cannot exceed the required downpayment on the destination unit.'), { statusCode: 400 })
  }

  return { terms, pricing, computedTerms, scheduleListing }
}

const buildBeforeSnapshot = (sourceListing, bundle) => {
  const currentComputedTerms = getComputedSoaTerms({
    ...sourceListing,
    ...bundle,
    lot_project_listing_tcp: number(bundle.soa_selected_tcp || bundle.tcp_snapshot || sourceListing.lot_project_listing_tcp),
    lot_project_listing_lmf_amount: number(bundle.soa_selected_lmf_amount || bundle.lmf_amount_snapshot || sourceListing.lot_project_listing_lmf_amount),
    lot_project_listing_reservation_fee: number(bundle.soa_reservation_fee || sourceListing.lot_project_listing_reservation_fee),
  }, [])
  return ({
  listingId: Number(sourceListing.lot_project_listing_id),
  unitId: sourceListing.unitLabel || sourceListing.lot_project_listing_unit_id,
  ...packageEvidence(sourceListing),
  ...(sourceListing.packageAccount ? { originalPackageReservation: readJson(sourceListing.packageAccount.reservation_snapshot) } : {}),
  accountId: Number(bundle.lot_project_account_id),
  accountReference: bundle.account_reference,
  buyerProfileId: Number(bundle.lot_project_client_profile_id),
  buyerName: bundle.buyer_full_name || bundle.buyer_name_snapshot,
  reservationHistoryId: Number(bundle.lot_project_reservation_history_id || 0) || null,
  reservedAt: bundle.history_reserved_at || bundle.reservation_date,
  modeOfPayment: bundle.soa_mode_of_payment,
  sellerId: Number(bundle.assigned_accredited_seller_id || 0) || null,
  saleChannel: bundle.sale_channel,
  pricePerSqm: number(bundle.soa_selected_price_per_sqm || bundle.price_per_sqm_snapshot),
  baseSellingPrice: number(bundle.soa_selected_base_selling_price || bundle.base_selling_price_snapshot),
  saleDiscountPercentage: number(bundle.soa_sale_discount_percentage || bundle.sale_discount_percentage_snapshot),
  saleDiscountAmount: number(bundle.soa_sale_discount_amount || bundle.sale_discount_amount_snapshot),
  netSellingPrice: number(bundle.soa_selected_net_selling_price || bundle.net_selling_price_snapshot),
  lmfAmount: number(bundle.soa_selected_lmf_amount || bundle.lmf_amount_snapshot),
  tcp: number(bundle.soa_selected_tcp || bundle.tcp_snapshot),
  reservationFee: number(bundle.soa_reservation_fee),
  dpDiscountPercentage: number(bundle.soa_dp_discount_percentage),
  dpDiscountAmount: number(bundle.dp_discount_amount_snapshot),
  downpaymentPercentage: number(bundle.soa_downpayment_percentage),
  downpaymentInputMode: bundle.soa_downpayment_input_mode,
  downpaymentAmount: number(bundle.soa_downpayment_amount),
  downpaymentTerms: number(bundle.soa_downpayment_terms),
  monthlyTerms: number(bundle.soa_monthly_terms),
  annualInterestRate: number(bundle.soa_annual_interest_rate),
  estimatedMonthlyAmortization: number(currentComputedTerms.monthlyAmortization),
})
}

const buildAfterSnapshot = (destinationListing, bundle, computation) => ({
  listingId: Number(destinationListing.lot_project_listing_id),
  unitId: destinationListing.unitLabel || destinationListing.lot_project_listing_unit_id,
  ...packageEvidence(destinationListing),
  accountId: Number(bundle.lot_project_account_id),
  accountReference: bundle.account_reference,
  buyerProfileId: Number(bundle.lot_project_client_profile_id),
  buyerName: bundle.buyer_full_name || bundle.buyer_name_snapshot,
  reservationHistoryId: Number(bundle.lot_project_reservation_history_id || 0) || null,
  reservedAt: bundle.history_reserved_at || bundle.reservation_date,
  modeOfPayment: computation.terms.modeOfPayment,
  sellerId: computation.terms.sellerId,
  saleChannel: computation.terms.saleChannel,
  areaSqm: number(destinationListing.lot_project_listing_area_sqm),
  pricePerSqm: computation.pricing.pricePerSqm,
  baseSellingPrice: computation.pricing.baseSellingPrice,
  saleDiscountPercentage: computation.pricing.saleDiscountPercentage,
  saleDiscountAmount: computation.pricing.saleDiscountAmount,
  netSellingPrice: computation.pricing.netSellingPrice,
  lmfAmount: computation.pricing.lmfAmount,
  tcp: computation.pricing.tcp,
  reservationFee: computation.terms.reservationFee,
  dpDiscountPercentage: computation.terms.dpDiscountPercentage,
  dpDiscountAmount: computation.computedTerms.downpaymentDiscountTotal,
  downpaymentPercentage: computation.terms.downpaymentPercentage,
  downpaymentInputMode: computation.terms.downpaymentInputMode,
  downpaymentAmount: computation.terms.downpaymentAmount,
  downpaymentTerms: computation.terms.downpaymentTerms,
  monthlyTerms: computation.terms.monthlyTerms,
  annualInterestRate: computation.terms.annualInterestRate,
  estimatedMonthlyAmortization: computation.computedTerms.monthlyAmortization,
})

const mapDestination = (row) => ({
  id: Number(row.lot_project_listing_id),
  unitId: row.unitLabel || row.lot_project_listing_unit_id,
  ...packageEvidence(row),
  status: row.lot_project_listing_status,
  soldSubstatus: row.lot_project_listing_sold_substatus,
  areaSqm: number(row.lot_project_listing_area_sqm),
  installmentPricePerSqm: number(row.installmentPricePerSqm ?? row.lot_project_listing_installment_price_per_sqm ?? row.lot_project_listing_price_per_sqm),
  cashPricePerSqm: number(row.cashPricePerSqm ?? row.lot_project_listing_cash_price_per_sqm ?? row.lot_project_listing_price_per_sqm),
  legalMiscRate: number(row.lot_project_listing_lmf_rate),
  reservationFee: number(row.lot_project_listing_reservation_fee),
  annualInterestRate: number(row.annual_interest_rate),
})

const getAvailableDestinations = async (connection, project, source) => {
  const projectId = project.lot_project_id;
  const hasAnnualInterest = await columnExists(connection, 'lot_project_listings', 'annual_interest_rate')
  const [rows] = await connection.query(
    `${listingSelectSql(hasAnnualInterest)}
     WHERE l.lot_project_id = ?
       AND l.lot_project_listing_id <> ?
       AND l.lot_project_listing_status = 'available'
       AND l.current_account_id IS NULL
     ORDER BY l.lot_project_listing_unit_id ASC`,
    [projectId, source.lot_project_listing_id]
  )
  const packages = await combinationAvailable(connection) ? await loadProjectCombinations(connection, projectId) : [];
  const byMember = new Map(packages.flatMap(group => group.members.map(member => [Number(member.id), group])));
  return rows.flatMap(row => {
    const group = byMember.get(Number(row.lot_project_listing_id));
    if (!source.combination) return group ? [] : [mapDestination(row)];
    return group?.primaryListingId === Number(row.lot_project_listing_id) && group.members.length === source.combination.members.length
      ? [mapDestination(packageListing(row, group, project.lot_project_location_code))] : [];
  });
}

const loadCorrectionContext = async (connection, project, listingLookup, { forUpdate = false } = {}) => {
  const row = await getSourceListing(connection, project.lot_project_id, listingLookup, { forUpdate })
  const group = row ? await loadActiveCombination(connection, row.lot_project_listing_id, { lock: forUpdate }) : null;
  if (group && group.primaryListingId !== Number(row.lot_project_listing_id)) {
    throw Object.assign(new Error('Open the combined package to correct its reservation.'), { statusCode: 409 });
  }
  const source = group ? packageListing(row, group, project.lot_project_location_code) : row;
  if (!source) throw Object.assign(new Error('Source listing not found.'), { statusCode: 404 })
  if (String(source.lot_project_listing_status) !== 'sold' || String(source.lot_project_listing_sold_substatus || 'active') !== 'active') {
    throw Object.assign(new Error('Only a Sold / Active reservation can use Administrative Reservation Correction.'), { statusCode: 409 })
  }
  const bundle = await getCurrentAccountBundle(connection, source, { forUpdate })
  if (group && (Number(bundle?.lot_project_account_id || 0) !== group.accountId || group.members.length < 2)) {
    throw Object.assign(new Error('The shared package account could not be verified.'), { statusCode: 409 });
  }
  if (group) {
    const [[link]] = await connection.query(`SELECT * FROM lot_project_combination_accounts
      WHERE account_id = ? AND combination_id = ?${forUpdate ? ' FOR UPDATE' : ''}`, [group.accountId, group.id]);
    if (!link) throw Object.assign(new Error('The saved package membership could not be verified.'), { statusCode: 409 });
    source.packageAccount = link;
    source.annual_interest_rate = bundle.soa_annual_interest_rate ?? source.annual_interest_rate;
  }
  const safety = await getCorrectionSafety(connection, bundle, { packageCorrection: Boolean(group) })
  return { source, bundle, safety }
}

const loadCorrectionDestination = async (connection, project, source, destinationId, { lock = false } = {}) => {
  const row = await getListingById(connection, project.lot_project_id, destinationId, { forUpdate: lock });
  if (!row || row.lot_project_listing_status !== 'available' || Number(row.current_account_id || 0)) {
    throw Object.assign(new Error('The selected destination is no longer available.'), { statusCode: 409 });
  }
  const group = await loadActiveCombination(connection, destinationId, { lock });
  if (Boolean(source.combination) !== Boolean(group) || (group &&
    (group.primaryListingId !== destinationId || group.members.length !== source.combination.members.length))) {
    throw Object.assign(new Error('Choose an available package with the same number of units, or an individual unit for an individual reservation.'), { statusCode: 409 });
  }
  if (!group) return row;
  const memberIds = [...source.combination.members, ...group.members].map(member => Number(member.id)).sort((a, b) => a - b);
  const [members] = await connection.query(`SELECT lot_project_listing_id, lot_project_listing_status, current_account_id
    FROM lot_project_listings WHERE lot_project_id = ? AND lot_project_listing_id IN (?)
    ORDER BY lot_project_listing_id${lock ? ' FOR UPDATE' : ''}`, [project.lot_project_id, memberIds]);
  const sourceIds = new Set(source.combination.members.map(member => Number(member.id)));
  if (members.length !== memberIds.length || members.some(member => sourceIds.has(Number(member.lot_project_listing_id))
    ? member.lot_project_listing_status !== 'sold' || (member.current_account_id && Number(member.current_account_id) !== source.combination.accountId)
    : member.lot_project_listing_status !== 'available' || Boolean(member.current_account_id))) {
    throw Object.assign(new Error('Package members changed or a destination unit is no longer available. Reopen the correction.'), { statusCode: 409 });
  }
  return packageListing({ ...row, annual_interest_rate: source.annual_interest_rate }, group, project.lot_project_location_code);
};

const verifyPackagePreview = (source, destination, versions) => {
  if (source.combination && (versions?.source !== source.combination.memberVersion || versions?.destination !== destination.combination.memberVersion)) {
    throw Object.assign(new Error('Preview the current source and destination packages before approving or applying this correction.'), { statusCode: 409 });
  }
};

const movePackageAccount = async (connection, { project, source, destination, accountId }) => {
  const sourceGroup = source.combination;
  const destinationGroup = destination.combination;
  const formerDocuments = readJson(source.packageAccount.documents);
  const formerSnapshot = readJson(source.packageAccount.reservation_snapshot);
  const required = await getCombinationDocumentRequirements(connection, project.lot_project_id, destinationGroup);
  const documents = new Map((formerDocuments || []).map(document => [Number(document.document_id || document.id), { ...document, unitIds: [] }]));
  for (const requirement of required) {
    const existing = documents.get(Number(requirement.document_id));
    documents.set(Number(requirement.document_id), {
      ...requirement, ...existing, unitIds: requirement.unitIds, is_required: Boolean(requirement.is_required || existing?.is_required),
    });
  }
  const savedDocuments = [...documents.values()];
  const snapshot = {
    ...formerSnapshot, combinationReference: destinationGroup.reference,
    primaryListingId: destinationGroup.primaryListingId, members: destinationGroup.members,
  };
  const [updated] = await connection.query(`UPDATE lot_project_combination_accounts SET combination_id = ?, documents = ?, reservation_snapshot = ?
    WHERE account_id = ? AND combination_id = ?`, [destinationGroup.id, JSON.stringify(savedDocuments), JSON.stringify(snapshot), accountId, sourceGroup.id]);
  if (updated.affectedRows !== 1) throw Object.assign(new Error('The original package account link changed. Reopen the correction.'), { statusCode: 409 });
  await connection.query('UPDATE lot_project_listings SET current_account_id = NULL WHERE lot_project_listing_id IN (?) AND current_account_id = ?',
    [sourceGroup.members.map(member => member.id), accountId]);
  await syncCombinationMemberStatus(connection, sourceGroup);
  await syncCombinationMemberStatus(connection, destinationGroup);

  for (const table of ['lot_project_payment_schedules', 'lot_project_commissions', 'lot_project_network_profit_accounts', 'lot_project_soa_statements']) {
    if (await tableExists(connection, table) && await columnExists(connection, table, 'lot_project_account_id')
      && await columnExists(connection, table, 'lot_project_listing_id')) {
      await connection.query(`UPDATE ${table} SET lot_project_listing_id = ? WHERE lot_project_account_id = ?`, [destinationGroup.primaryListingId, accountId]);
    }
  }
  return savedDocuments;
};

export const getReservationCorrectionOptions = async (req, res) => {
  const connection = await db.getConnection()
  try {
    const project = await getProjectBySlug(clean(req.params.projectSlug))
    if (!project) return res.status(404).json({ message: 'Lot project not found.' })
    await ensureCorrectionSchema(connection)
    const { source, bundle, safety } = await loadCorrectionContext(connection, project, clean(req.params.listingId))
    const destinations = (safety.eligible || safety.controlledEligible)
      ? await getAvailableDestinations(connection, project, source)
      : []

    return res.json({
      success: true,
      data: {
        eligible: safety.eligible,
        controlledEligible: safety.controlledEligible,
        correctionMode: safety.controlledEligible ? 'controlled' : safety.eligible ? 'simple' : 'blocked',
        paymentCount: safety.paymentCount,
        cancelledPaymentCount: safety.cancelledPaymentCount,
        protectedFileCount: safety.uploadedFileCount,
        buyerDocumentFileCount: safety.buyerDocumentFileCount,
        paymentProofFileCount: safety.paymentProofFileCount,
        blockers: safety.reasons,
        hardBlockers: safety.hardReasons,
        source: {
          id: Number(source.lot_project_listing_id),
          unitId: source.unitLabel || source.lot_project_listing_unit_id,
          ...packageEvidence(source),
          buyerName: bundle?.buyer_full_name || bundle?.buyer_name_snapshot || '-',
          accountReference: bundle?.account_reference || '-',
          reservedAt: bundle?.history_reserved_at || bundle?.reservation_date || null,
          areaSqm: number(source.lot_project_listing_area_sqm),
          tcp: number(bundle?.soa_selected_tcp || bundle?.tcp_snapshot || source.lot_project_listing_tcp),
        },
        terms: bundle ? normalizeTerms(bundle, source, {}) : null,
        destinations,
      },
    })
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: getErrorMessage(error) })
  } finally {
    connection.release()
  }
}

export const previewReservationCorrection = async (req, res) => {
  const connection = await db.getConnection()
  try {
    const project = await getProjectBySlug(clean(req.params.projectSlug))
    if (!project) return res.status(404).json({ message: 'Lot project not found.' })
    await ensureCorrectionSchema(connection)
    const { source, bundle, safety } = await loadCorrectionContext(connection, project, clean(req.params.listingId))
    if (!safety.eligible && !safety.controlledEligible) return res.status(409).json({ message: safety.reasons.join(' '), blockers: safety.reasons })

    const destinationId = Number(req.body.destinationListingId || 0)
    if (!destinationId) return res.status(400).json({ message: 'Correct destination unit is required.' })
    const destination = await loadCorrectionDestination(connection, project, source, destinationId);

    const computation = buildDestinationComputation(bundle, destination, req.body.terms || {})
    return res.json({
      success: true,
      data: {
        before: buildBeforeSnapshot(source, bundle),
        after: buildAfterSnapshot(destination, bundle, computation),
        carriedTerms: computation.terms,
        correctionMode: safety.controlledEligible ? 'controlled' : 'simple',
        verifiedPaymentCount: safety.paymentCount,
      },
    })
  } catch (error) {
    return res.status(error.statusCode || 500).json({ message: getErrorMessage(error) })
  } finally {
    connection.release()
  }
}

export const requestControlledReservationCorrectionCode = async (req, res) => {
  const connection = await db.getConnection()
  try {
    const actor = req.authUser
    if (!actor?.id) return res.status(401).json({ message: 'Authentication is required.' })
    const project = await getProjectBySlug(clean(req.params.projectSlug))
    if (!project) return res.status(404).json({ message: 'Lot project not found.' })
    const destinationId = Number(req.body.destinationListingId || 0)
    const reason = clean(req.body.reason)
    if (!destinationId) return res.status(400).json({ message: 'Correct destination unit is required.' })
    if (reason.length < 5) return res.status(400).json({ message: 'A clear correction reason is required.' })

    await ensureCorrectionSchema(connection)
    await connection.beginTransaction()
    const { source, bundle, safety } = await loadCorrectionContext(connection, project, clean(req.params.listingId), { forUpdate: true })
    if (!safety.controlledEligible) {
      throw Object.assign(new Error(safety.hardReasons.length ? safety.hardReasons.join(' ') : 'Controlled correction is only required when verified payments exist.'), { statusCode: 409 })
    }
    const destination = await loadCorrectionDestination(connection, project, source, destinationId, { lock: true });
    verifyPackagePreview(source, destination, req.body.packageVersions);
    const computation = buildDestinationComputation(bundle, destination, req.body.terms || {})
    const payload = buildControlledCorrectionPayload({ actor, source, bundle, destination, computation, reason })
    const entityId = Number(bundle.lot_project_account_id)

    if ((isOwnerAdministrator(actor) && Number(req.body?.auditCaseId || req.body?.audit_case_id || 0) > 0)) {
      const auditCase = await getPendingAuditCorrectionCase(connection, {
        correctionReason:req.body?.reason || req.body?.correctionReason || req.body?.correctionSummary || req.body?.adjustmentReason,
        actor: req.authUser,
        auditCaseId: req.body.auditCaseId || req.body.audit_case_id,
        entityType: 'lot_project_reservation',
        entityId,
      })
      if (!auditCase) throw Object.assign(new Error('A valid Auditor-approved case is required for this controlled reservation correction.'), { statusCode: 409, code: 'AUDIT_CASE_REQUIRED' })
      await assertEntityNotReviewLocked(connection, {
        actor: req.authUser,
        entityType: 'lot_project_reservation',
        entityId,
        allowReviewId: auditCase.operational_review_id,
      })
      await connection.commit()
      return res.json({ success: true, message: `${auditCase.case_number} authorizes this controlled reservation correction.`, data: { status: 'approved', directCorrection: true, authorizationType: 'audit_case', auditCaseId: auditCase.audit_case_id, caseNumber: auditCase.case_number } })
    }

    await assertEntityNotReviewLocked(connection, { actor: req.authUser, entityType: 'lot_project_reservation', entityId })

    if (actor.role === 'sales_head') {
      await connection.commit()
      return res.json({ success: true, message: 'Sales Head may apply this controlled correction directly. It will be sent to the Auditor after saving.', data: { status: 'approved', directHeadApproval: true, authorizationType: 'department_head' } })
    }

    if (isOwnerAdministrator(actor)) {
      if (!(await tableExists(connection, 'destructive_action_verifications'))) {
        throw Object.assign(new Error('Sensitive-action verification table is missing. Apply the latest database schema first.'), { statusCode: 500 })
      }
      const password = String(req.body.password || '')
      if (!password) throw Object.assign(new Error('Your password is required for emergency verification.'), { statusCode: 400 })
      if (!actor.password_hash || !(await bcrypt.compare(password, actor.password_hash))) throw Object.assign(new Error('Your password is incorrect.'), { statusCode: 401 })
      if (!actor.email) throw Object.assign(new Error('The Super Admin account must have an email address.'), { statusCode: 400 })
      const { verificationId, code } = await createSensitiveActionVerification(connection, {
        userId: actor.id,
        actionType: CONTROLLED_CORRECTION_ACTION,
        entityType: CONTROLLED_CORRECTION_ENTITY,
        entityId,
        payload,
        reason,
        requestIp: getSensitiveActionRequestIp(req),
      })
      await sendControlledCorrectionCodeEmail({ actor, code, source, destination, bundle, reason })
      await connection.commit()
      return res.json({ success: true, message: `Emergency verification code sent to ${maskSensitiveActionEmail(actor.email)}.`, data: { verificationId, maskedEmail: maskSensitiveActionEmail(actor.email), expiresInMinutes: SENSITIVE_ACTION_CODE_EXPIRY_MINUTES, emergency: true } })
    }

    const approval = await createProtectedChangeRequest(connection, {
      actor,
      actionKey: 'reservation.controlled_correction',
      department: 'sales',
      projectId: project.lot_project_id,
      entityType: 'lot_project_reservation',
      entityId,
      entityLabel: `${source.lot_project_listing_unit_id} → ${destination.lot_project_listing_unit_id}`,
      payload,
      reason,
    })
    await writeAuditLog(connection, req, {
      action: 'create', module: 'Review Center', entityType: 'protected_change_request', entityId: String(approval.requestId || entityId),
      entityLabel: approval.requestNumber || bundle.account_reference || String(entityId), title: 'Requested Sales Head approval',
      description: `Requested Head approval for a controlled reservation correction from ${source.lot_project_listing_unit_id} to ${destination.lot_project_listing_unit_id}.`,
      metadata: { approval, accountId: entityId, sourceListingId: source.lot_project_listing_id, destinationListingId: destination.lot_project_listing_id },
    })
    await connection.commit()
    return res.json({
      success: true,
      message: approval.status === 'approved' ? 'Sales Head approval is already available.' : 'Approval request sent to the Sales Head. Apply the exact correction after it is approved.',
      data: { status: approval.status, approvalRequestId: approval.requestId, requestNumber: approval.requestNumber, expiresAt: approval.expiresAt },
    })
  } catch (error) {
    try { await connection.rollback() } catch {}
    return res.status(error.statusCode || 500).json({ code: error.code, message: getErrorMessage(error) })
  } finally {
    connection.release()
  }
}

const updateOptionalColumns = async (connection, tableName, idColumn, idValue, values) => {
  const assignments = []
  const params = []
  for (const [column, value] of Object.entries(values)) {
    if (!(await columnExists(connection, tableName, column))) continue
    assignments.push(`${column} = ?`)
    params.push(value)
  }
  if (!assignments.length) return
  params.push(idValue)
  await connection.query(`UPDATE ${tableName} SET ${assignments.join(', ')} WHERE ${idColumn} = ?`, params)
}

export const correctReservationUnit = async (req, res) => {
  const connection = await db.getConnection()
  try {
    const project = await getProjectBySlug(clean(req.params.projectSlug))
    if (!project) return res.status(404).json({ message: 'Lot project not found.' })
    const listingLookup = clean(req.params.listingId)
    const destinationId = Number(req.body.destinationListingId || 0)
    const reason = clean(req.body.reason)
    if (!destinationId) return res.status(400).json({ message: 'Correct destination unit is required.' })
    if (reason.length < 5) return res.status(400).json({ message: 'A clear correction reason is required.' })

    await ensureCorrectionSchema(connection)
    if (!(await beginHeadReviewTransaction(connection, req, res))) return;

    // Resolve the source, then lock both inventory rows in stable ID order so
    // simultaneous reservation/correction requests cannot claim the same unit.
    const sourceLookup = await getSourceListing(connection, project.lot_project_id, listingLookup)
    if (!sourceLookup) throw Object.assign(new Error('Source listing not found.'), { statusCode: 404 })
    const sourceId = Number(sourceLookup.lot_project_listing_id)
    if (sourceId === destinationId) throw Object.assign(new Error('Choose a different destination unit.'), { statusCode: 400 })

    const lockIds = [sourceId, destinationId].sort((a, b) => a - b)
    const [lockedRows] = await connection.query(
      `SELECT lot_project_listing_id FROM lot_project_listings
       WHERE lot_project_id = ? AND lot_project_listing_id IN (?, ?)
       ORDER BY lot_project_listing_id FOR UPDATE`,
      [project.lot_project_id, lockIds[0], lockIds[1]]
    )
    if (lockedRows.length !== 2) throw Object.assign(new Error('One of the selected units no longer exists in this project.'), { statusCode: 409 })
    const { source, bundle, safety } = await loadCorrectionContext(connection, project, listingLookup, { forUpdate: true })
    if (!safety.eligible && !safety.controlledEligible) throw Object.assign(new Error(safety.reasons.join(' ')), { statusCode: 409 })
    const destination = await loadCorrectionDestination(connection, project, source, destinationId, { lock: true });
    verifyPackagePreview(source, destination, req.body.packageVersions);

    const computation = buildDestinationComputation(bundle, destination, req.body.terms || {})
    const reviewEntityId = Number(bundle.lot_project_account_id)
    if (computation.terms.dpDiscountAmount != null &&
        (!(await columnExists(connection, 'lot_project_client_profiles', 'soa_dp_discount_amount')) ||
         !(await columnExists(connection, 'lot_project_payment_schedules', 'discount_amount')))) {
      throw Object.assign(new Error('The database update for exact downpayment discounts is required before saving an amount.'), { statusCode: 409 })
    }
    let returnedReview = null
    if (!safety.controlledEligible) {
      returnedReview = await getReturnedOperationalReviewForActor(connection, {
        actor: req.authUser,
        actionKey: 'reservation.correct_unit',
        entityType: 'lot_project_reservation',
        entityId: reviewEntityId,
        reviewId: req.body?.reviewId || req.body?.review_id,
      })
      if ((req.body?.reviewId || req.body?.review_id) && !returnedReview) {
        throw Object.assign(new Error('This returned reservation review is no longer available for correction.'), { statusCode: 409, code: 'RETURNED_REVIEW_NOT_AVAILABLE' })
      }
      await assertEntityNotReviewLocked(connection, {
        actor: req.authUser,
        entityType: 'lot_project_reservation',
        entityId: reviewEntityId,
        allowReviewId: returnedReview?.operational_review_id || null,
      })
    }

    let correctionAuthorization = null
    if (safety.controlledEligible) {
      const actor = req.authUser
      const entityId = Number(bundle.lot_project_account_id)
      let allowReviewId = null
      let auditCase = null

      if ((isOwnerAdministrator(actor) && Number(req.body?.auditCaseId || req.body?.audit_case_id || 0) > 0)) {
        auditCase = await getPendingAuditCorrectionCase(connection, {
        correctionReason:req.body?.reason || req.body?.correctionReason || req.body?.correctionSummary || req.body?.adjustmentReason,
          actor: req.authUser,
          auditCaseId: req.body.auditCaseId || req.body.audit_case_id,
          entityType: 'lot_project_reservation',
          entityId,
        })
        if (!auditCase) throw Object.assign(new Error('A valid Auditor-approved case is required for this controlled reservation correction.'), { statusCode: 409, code: 'AUDIT_CASE_REQUIRED' })
        allowReviewId = auditCase.operational_review_id
        correctionAuthorization = { authorizationType: 'audit_case', auditCase }
      }
      await assertEntityNotReviewLocked(connection, { actor: req.authUser, entityType: 'lot_project_reservation', entityId, allowReviewId })

      if (!correctionAuthorization && actor?.role === 'sales_head' &&
          !(req.headEdit && Number(req.body.approvalRequestId || req.body.approval_request_id || 0))) {
        correctionAuthorization = { authorizationType: 'department_head', headPreApprovedByUserId: actor.id }
      }
      if (!correctionAuthorization && isOwnerAdministrator(actor)) {
        const verificationId = Number(req.body.verificationId || req.body.verification_id || 0)
        const code = clean(req.body.code || req.body.verificationCode || req.body.verification_code)
        if (!verificationId || !code) throw Object.assign(new Error('Emergency Super Admin email verification is required for this controlled correction.'), { statusCode: 400 })
        const payload = buildControlledCorrectionPayload({ actor, source, bundle, destination, computation, reason })
        const verificationResult = await verifyAndConsumeSensitiveAction(connection, {
          verificationId,
          userId: actor.id,
          actionType: CONTROLLED_CORRECTION_ACTION,
          entityType: CONTROLLED_CORRECTION_ENTITY,
          entityId,
          code,
          payload,
        })
        if (!verificationResult.ok) {
          await connection.commit()
          return res.status(verificationResult.statusCode || 400).json({ message: verificationResult.message })
        }
        correctionAuthorization = { verificationId, actorId: actor.id, authorizationType: 'emergency_super_admin', headPreApprovedByUserId: actor.id }
      }
      if (!correctionAuthorization) {
        const approvalRequestId = Number(req.body.approvalRequestId || req.body.approval_request_id || 0)
        if (!approvalRequestId) throw Object.assign(new Error('Sales Head approval is required before this controlled reservation correction can be applied.'), { statusCode: 409, code: 'HEAD_APPROVAL_REQUIRED' })
        const payload = buildControlledCorrectionPayload({ actor, source, bundle, destination, computation, reason })
        const approval = await consumeProtectedChange(connection, {
          requestId: approvalRequestId,
          actor,
          actionKey: 'reservation.controlled_correction',
          entityType: 'lot_project_reservation',
          entityId,
          payload,
        })
        correctionAuthorization = { authorizationType: 'head_approval', approvalRequestId, headPreApprovedByUserId: approval.reviewed_by_head_user_id, approvalPriority: approval.priority }
      }
    }
    const before = buildBeforeSnapshot(source, bundle)
    const after = buildAfterSnapshot(destination, bundle, computation)
    const accountId = Number(bundle.lot_project_account_id)
    const profileId = Number(bundle.lot_project_client_profile_id)
    const historyId = Number(bundle.lot_project_reservation_history_id || 0) || null

    // Pending/eligible release rows are derived values. There are no released
    // rows here because the safety gate above forbids them.
    if (!source.combination && (await tableExists(connection, 'lot_project_commission_releases')) && (await tableExists(connection, 'lot_project_commissions'))) {
      await connection.query(
        `DELETE release_row FROM lot_project_commission_releases release_row
         INNER JOIN lot_project_commissions commission
           ON commission.lot_project_commission_id = release_row.lot_project_commission_id
         WHERE commission.lot_project_client_profile_id = ?`,
        [profileId]
      )
    }

    // Generic buyer documents belong to the buyer account, not to the mistaken
    // unit. Preserve their checklist/file rows and retarget the operational listing
    // metadata. Destination requirements are merged below without deleting uploads.
    if (await tableExists(connection, 'lot_project_client_documents')) {
      await connection.query(
        `UPDATE lot_project_client_documents SET lot_project_listing_id = ? WHERE lot_project_client_profile_id = ?`,
        [destinationId, profileId]
      )
    }

    // Rehome any legacy listing-scoped protected files into the account-owned V4
    // Cloudinary tree before changing the account's listing. Public/file IDs and
    // upload history remain unchanged. This is idempotent, so a retry can repair
    // stale folder metadata if a later database step fails.
    const protectedStorage = await reconcileAccountProtectedStorage(connection, { accountId })

    // Move the canonical current account/profile/history to the correct unit.
    await connection.query(
      `UPDATE lot_project_accounts
       SET lot_project_listing_id = ?, unit_id_snapshot = ?, account_status = 'active',
           cancellation_date = NULL, closed_at = NULL,
           cash_collected_at_cancellation = 0, refund_amount = 0, discontinued_amount = 0,
           commissionable_retained_amount = 0, commissionable_retained_percent = 0,
           cancellation_reason = NULL, settlement_notes = NULL, updated_at = NOW()
       WHERE lot_project_account_id = ?`,
      [destinationId, destination.lot_project_listing_unit_id, accountId]
    )

    await updateOptionalColumns(connection, 'lot_project_client_profiles', 'lot_project_client_profile_id', profileId, source.combination ? {
      lot_project_listing_id: destinationId,
    } : {
      lot_project_listing_id: destinationId,
      assigned_accredited_seller_id: computation.terms.sellerId,
      sale_channel: computation.terms.saleChannel,
      lot_project_client_profile_status: 'active',
      soa_mode_of_payment: computation.terms.modeOfPayment,
      soa_selected_price_per_sqm: computation.pricing.pricePerSqm,
      soa_selected_base_selling_price: computation.pricing.baseSellingPrice,
      soa_sale_discount_percentage: computation.pricing.saleDiscountPercentage,
      soa_sale_discount_amount: computation.pricing.saleDiscountAmount,
      soa_selected_net_selling_price: computation.pricing.netSellingPrice,
      soa_selected_lmf_amount: computation.pricing.lmfAmount,
      soa_selected_tcp: computation.pricing.tcp,
      soa_reservation_fee: computation.terms.reservationFee,
      soa_reservation_fee_applied_to_downpayment: computation.terms.reservationFeeAppliedToDownpayment ? 1 : 0,
      soa_legal_misc_fee_mode: computation.terms.legalMiscFeeMode,
      soa_legal_misc_fee_amount: computation.pricing.lmfAmount,
      soa_starting_date: computation.terms.startingDate,
      soa_first_due_date: computation.terms.firstDueDate,
      soa_downpayment_percentage: computation.terms.downpaymentPercentage,
      soa_downpayment_input_mode: computation.terms.downpaymentInputMode,
      soa_downpayment_amount: computation.terms.downpaymentAmount,
      soa_downpayment_terms: computation.terms.downpaymentTerms,
      soa_monthly_terms: computation.terms.monthlyTerms,
      soa_annual_interest_rate: computation.terms.annualInterestRate,
      soa_interest_rate_overridden: computation.terms.interestRateOverridden ? 1 : 0,
      soa_dp_discount_percentage: computation.terms.dpDiscountPercentage,
      soa_dp_discount_amount: computation.terms.dpDiscountAmount,
      soa_penalty_rate_percent: computation.terms.dailyPenaltyRate,
      soa_penalty_grace_days: computation.terms.penaltyGraceDays,
      soa_penalty_effective_from: computation.terms.penaltyEffectiveFrom,
      needs_soa_review: 0,
    })

    if (historyId && await tableExists(connection, 'lot_project_reservation_history')) {
      await updateOptionalColumns(connection, 'lot_project_reservation_history', 'lot_project_reservation_history_id', historyId, source.combination ? {
        lot_project_listing_id: destinationId, unit_id_snapshot: destination.lot_project_listing_unit_id,
      } : {
        lot_project_listing_id: destinationId,
        unit_id_snapshot: destination.lot_project_listing_unit_id,
        reservation_status: 'active',
        pricing_mode_snapshot: computation.terms.modeOfPayment,
        price_per_sqm_snapshot: computation.pricing.pricePerSqm,
        base_selling_price_snapshot: computation.pricing.baseSellingPrice,
        net_selling_price_snapshot: computation.pricing.netSellingPrice,
        lmf_amount_snapshot: computation.pricing.lmfAmount,
        sale_discount_percentage_snapshot: computation.pricing.saleDiscountPercentage,
        sale_discount_amount_snapshot: computation.pricing.saleDiscountAmount,
        dp_discount_percentage_snapshot: computation.terms.dpDiscountPercentage,
        dp_discount_amount_snapshot: computation.computedTerms.downpaymentDiscountTotal,
        tcp_snapshot: computation.pricing.tcp,
        discount_percentage_snapshot: computation.terms.dpDiscountPercentage,
        discount_applied_snapshot: computation.computedTerms.downpaymentDiscountTotal,
        cancelled_at: null,
        cancellation_type: null,
        cancellation_refund_type: null,
        cancellation_reason: null,
        cancelled_value: 0,
        cash_collected_at_cancellation: 0,
        refund_amount: 0,
        discontinued_amount: 0,
        refund_date: null,
        refund_reference: null,
        cancellation_settlement_notes: null,
        released_commission_amount_at_cancellation: 0,
        cancelled_by_user_id: null,
      })
    }

    // Release the incorrectly selected unit. This is not a cancellation.
    await updateOptionalColumns(connection, 'lot_project_listings', 'lot_project_listing_id', sourceId, {
      current_account_id: null,
      lot_project_listing_status: 'available',
      lot_project_listing_sold_substatus: null,
      lot_project_listing_cancellation_type: null,
      hold_client_name: null,
      hold_note: null,
      hold_created_at: null,
      hold_created_by_user_id: null,
      pending_buyer_form_submission_id: null,
    })

    // Claim the intended destination unit with the same canonical buyer account.
    await updateOptionalColumns(connection, 'lot_project_listings', 'lot_project_listing_id', destinationId, {
      current_account_id: accountId,
      lot_project_listing_status: 'sold',
      lot_project_listing_sold_substatus: 'active',
      lot_project_listing_cancellation_type: null,
      hold_client_name: null,
      hold_note: null,
      hold_created_at: null,
      hold_created_by_user_id: null,
      pending_buyer_form_submission_id: null,
    })

    // Buyer-form records belong to the account. Keep them attached to the
    // corrected unit when these schemas expose a listing foreign key.
    for (const tableName of ['lot_project_buyer_form_links', 'lot_project_buyer_form_submissions']) {
      if ((await tableExists(connection, tableName)) && (await columnExists(connection, tableName, 'lot_project_account_id')) && (await columnExists(connection, tableName, 'lot_project_listing_id'))) {
        await connection.query(
          `UPDATE ${tableName} SET lot_project_listing_id = ? WHERE lot_project_account_id = ?`,
          [destinationId, accountId]
        )
      }
    }

    // Unsent SOA statements are disposable previews tied to the old unit/schedule.
    // Sent statements are a hard blocker above and are never rewritten.
    if (!source.combination && await tableExists(connection, 'lot_project_soa_statements')) {
      const hasStatementAccountId = await columnExists(connection, 'lot_project_soa_statements', 'lot_project_account_id')
      await connection.query(
        `DELETE FROM lot_project_soa_statements
         WHERE ${hasStatementAccountId ? 'lot_project_account_id = ?' : 'lot_project_client_profile_id = ?'}
           AND COALESCE(sent_count, 0) = 0`,
        [hasStatementAccountId ? accountId : profileId]
      )
    }

    // Payment records belong to the buyer account. Retarget every historical row,
    // including Cancelled rows, so the account does not keep stale references to
    // the incorrectly selected unit. Amount/date/reference values are never rewritten.
    if ((await tableExists(connection, 'lot_project_payments')) && (await columnExists(connection, 'lot_project_payments', 'lot_project_account_id'))) {
      await connection.query(
        `UPDATE lot_project_payments
         SET lot_project_listing_id = ?
         WHERE lot_project_account_id = ?`,
        [destinationId, accountId]
      )
    }
    const protectedFileMetadata = await retargetAccountProtectedFileMetadata(connection, {
      accountId,
      destinationListingId: destinationId,
    })

    // Package corrections carry their existing financial records to the new primary.
    const packageDocuments = source.combination
      ? await movePackageAccount(connection, { project, source, destination, accountId }) : null;
    await insertReservationDocuments(connection, project.lot_project_id, destinationId, profileId, packageDocuments, { persistListing: !source.combination });
    if ((await tableExists(connection, 'lot_project_client_documents')) && (await columnExists(connection, 'lot_project_client_documents', 'lot_project_account_id'))) {
      await connection.query(
        `UPDATE lot_project_client_documents SET lot_project_account_id = ? WHERE lot_project_client_profile_id = ?`,
        [accountId, profileId]
      )
    }

    if (!source.combination) {
      await replaceReservationSchedules(
        connection,
        project.lot_project_id,
        computation.scheduleListing,
        profileId,
        accountId,
        computation.terms
      )
      if (safety.paymentCount > 0) {
        await rebuildListingPaymentAllocationsChronologically(connection, {
          ...computation.scheduleListing,
          lot_project_id: project.lot_project_id,
          lot_project_listing_id: destinationId,
          lot_project_client_profile_id: profileId,
          lot_project_account_id: accountId,
        }, {
          finalAsOfDate: todayDateOnly(),
          allowCrossTypeOverflow: true,
          relinkPrimarySchedule: true,
        })
      }

      await replaceReservationCommissions(
        connection,
        project.lot_project_id,
        computation.scheduleListing,
        profileId,
        computation.terms.sellerId,
        computation.terms.saleChannel
      )
      if ((await tableExists(connection, 'lot_project_commissions')) && (await columnExists(connection, 'lot_project_commissions', 'lot_project_account_id'))) {
        await connection.query(
          `UPDATE lot_project_commissions SET lot_project_account_id = ? WHERE lot_project_client_profile_id = ?`,
          [accountId, profileId]
        )
      }

      // Reconcile progress after verified payments have been replayed on the individual SOA.
      await syncCommissionProgressForListing(connection, {
        lot_project_listing_id: destinationId,
        lot_project_account_id: accountId,
      })
    }

    const [correctionResult] = await connection.query(
      `INSERT INTO ${CORRECTION_TABLE} (
         lot_project_id, lot_project_account_id, lot_project_client_profile_id,
         lot_project_reservation_history_id, source_listing_id, source_unit_id_snapshot,
         destination_listing_id, destination_unit_id_snapshot, account_reference_snapshot,
         buyer_name_snapshot, before_snapshot, after_snapshot, correction_reason,
         corrected_by_user_id
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        project.lot_project_id,
        accountId,
        profileId,
        historyId,
        sourceId,
        source.lot_project_listing_unit_id,
        destinationId,
        destination.lot_project_listing_unit_id,
        bundle.account_reference || null,
        bundle.buyer_full_name || bundle.buyer_name_snapshot || null,
        JSON.stringify(before),
        JSON.stringify(after),
        reason,
        req.authUser?.id || null,
      ]
    )

    await writeAuditLog(connection, req, {
      action: 'correct',
      module: 'Reservations',
      entityType: 'reservation_correction',
      entityId: String(correctionResult.insertId),
      entityLabel: `${source.lot_project_listing_unit_id} → ${destination.lot_project_listing_unit_id}`,
      title: safety.controlledEligible ? 'Controlled correction of reservation unit' : 'Corrected reservation unit',
      description: `${safety.controlledEligible ? 'Controlled financial correction' : 'Administrative reservation correction'} moved ${bundle.buyer_full_name || 'the buyer'} from ${source.lot_project_listing_unit_id} to ${destination.lot_project_listing_unit_id} without creating cancellation history.`,
      metadata: {
        projectId: project.lot_project_id,
        projectName: project.lot_project_name || project.name,
        reason,
        accountId,
        accountReference: bundle.account_reference,
        buyerProfileId: profileId,
        correctionMode: safety.controlledEligible ? 'controlled' : 'simple',
        verifiedPaymentCount: safety.paymentCount,
        protectedFileCount: safety.uploadedFileCount,
        protectedStorage,
        protectedFileMetadata,
        verificationId: correctionAuthorization?.verificationId || null,
        before,
        after,
        cancellationCreated: false,
        refundCreated: false,
      },
    })

    let workflow = null
    if (safety.controlledEligible && correctionAuthorization?.authorizationType === 'audit_case') {
      workflow = await advanceAuditCaseToRecheck(connection, {
        auditCase: correctionAuthorization.auditCase,
        actor: req.authUser,
        correctionSummary: `Corrected reservation from ${source.lot_project_listing_unit_id} to ${destination.lot_project_listing_unit_id}: ${reason}`,
        beforeSnapshot: { ...before, projectSlug: clean(req.params.projectSlug), listingId: sourceId },
        afterSnapshot: { ...after, projectSlug: clean(req.params.projectSlug), listingId: destinationId, sourceListingId: sourceId, correctionId: Number(correctionResult.insertId) },
        metadata: { correctionId: Number(correctionResult.insertId), sourceListingId: sourceId, destinationListingId: destinationId },
      })
    } else if (returnedReview) {
      workflow = await resubmitReturnedOperationalReview(connection, {
        review: returnedReview,
        approvalPriority: correctionAuthorization?.approvalPriority,
        actor: req.authUser,
        department: 'sales',
        projectId: project.lot_project_id,
        entityLabel: `${source.lot_project_listing_unit_id} → ${destination.lot_project_listing_unit_id}`,
        beforeSnapshot: { ...before, projectSlug: clean(req.params.projectSlug), listingId: sourceId, correctionId: Number(correctionResult.insertId) },
        afterSnapshot: { ...after, projectSlug: clean(req.params.projectSlug), listingId: destinationId, sourceListingId: sourceId, correctionId: Number(correctionResult.insertId) },
        message: `${returnedReview.review_number} reservation correction was fixed and resubmitted for Sales Head review.`,
      })
    } else {
      workflow = await createOperationalReview(connection, {
        headEdit: req.headEdit,
        actor: req.authUser,
        actionKey: safety.controlledEligible ? 'reservation.controlled_correction' : 'reservation.correct_unit',
        department: 'sales',
        projectId: project.lot_project_id,
        entityType: 'lot_project_reservation',
        entityId: accountId,
        entityLabel: `${source.lot_project_listing_unit_id} → ${destination.lot_project_listing_unit_id}`,
        beforeSnapshot: { ...before, projectSlug: clean(req.params.projectSlug), listingId: sourceId, correctionId: Number(correctionResult.insertId) },
        afterSnapshot: { ...after, projectSlug: clean(req.params.projectSlug), listingId: destinationId, sourceListingId: sourceId, correctionId: Number(correctionResult.insertId) },
        // Any Head approval (controlled or not) goes straight to the Auditor; no second Head review.
        headPreApprovedByUserId: correctionAuthorization?.headPreApprovedByUserId || null,
        approvalPriority: correctionAuthorization?.approvalPriority,
      })
    }

    await commitHeadReviewTransaction(connection, req);
    return res.json({
      success: true,
      message: `${safety.controlledEligible ? 'Controlled reservation correction' : 'Reservation correction'} completed from ${source.lot_project_listing_unit_id} to ${destination.lot_project_listing_unit_id}. No cancellation or Buyer Account History entry was created.`,
      data: {
        correctionId: Number(correctionResult.insertId),
        sourceListingId: sourceId,
        destinationListingId: destinationId,
        destinationUnitId: destination.lot_project_listing_unit_id,
        accountId,
        accountReference: bundle.account_reference,
        before,
        after,
        workflow,
      },
    })
  } catch (error) {
    try { await connection.rollback() } catch {}
    const message = getErrorMessage(error)
    console.error('[reservation-correction] failed', {
      code: error?.code || null,
      statusCode: error?.statusCode || 500,
      message,
      fileKind: error?.fileKind || null,
      fileId: error?.fileId || null,
    })
    return res.status(error.statusCode || 500).json({
      code: error?.code || undefined,
      message,
    })
  } finally {
    connection.release()
  }
}



