import { beginHeadReviewTransaction, commitHeadReviewTransaction } from '../../../services/headReviewEdit.service.js';
import { applyStructuredBuyerAddresses } from '../../../services/buyerAddress.service.js';
import { isOwnerAdministrator } from '../../../config/permissions.js';
import {
  db,
  getErrorMessage,
  slugify,
  toNullable,
  toNullableNumber,
  toActiveStatus,
  tableExists,
  columnExists,
  money,
  plainDate,
  formatDateTime,
  toDisplayValue,
  safeDeleteByProjectId,
  normalizeProjectPayload,
  getListingStatusLabel,
  normalizeLotType,
  lotTypeLabel,
  normalizeListingStatusPayload,
  formatDocumentsLabel,
  mapListingRow,
  mapProjectRows,
  getProjectBySlug,
  getProjectDefaultDocuments,
  getProjectCadastralLots,
  getListingLookupWhere,
  computeAgeFromDate,
  getClientCompletionStatus,
  mapClientProfile,
  canEditBuyerProfileForListing,
  mapProfileListing,
  getListingDocuments,
  roundMoneyValue,
  normalizeDateInput,
  addMonthsToDate,
  getOrdinalLabel,
  getScheduleTotalDue,
  appendPaymentReference,
  getPaymentAmountValue,
  createBalloonPrincipalRow,
  getRowSortOrder,
  sortComputedRows,
  getComputedSoaTerms,
  createComputedSoaRows,
  getPaymentTargetRows,
  allocatePaymentsToComputedRows,
  recomputeComputedSoaBalances,
  getExistingSoaScheduleRows,
  canGenerateListingSoa,
  getListingSoaRows,
  getRequestToken,
  getAuthenticatedUser,
  getUserFullName,
  getListingForPayment,
  normalizePaymentType,
  getPaymentTypeLabel,
  normalizePaymentMethod,
  getNextCashReference,
  mapPaymentRow,
  getListingPayments,
  recomputeListingScheduleBalances,
  applyPaymentToSchedules,
  reversePaymentAllocations,
  getPaymentById,
  dateOrNull,
  parseMoneyValue,
  cleanBuyerType,
  cleanSecondBuyerRole,
  addIfColumnExists,
} from '../_shared/lotProject.shared.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';
import { toFormalTitleCase } from '../_shared/buyerProfileText.js';
import {
  assertEntityNotReviewLocked,
  createOperationalReview,
  getReturnedOperationalReviewForActor,
  resubmitReturnedOperationalReview,
} from '../../../services/operationalReview.service.js';
import { getPendingAuditCorrectionCase, advanceAuditCaseToRecheck } from '../../../services/auditCaseAuthorization.service.js';

const cleanNamePart = (value) => toFormalTitleCase(value, 255);

const firstMissingRequiredField = (fields = []) =>
  fields.find((field) => !String(field.value ?? '').trim());
const buildBuyerFullName = ({ firstName, middleName, lastName, suffix, fallback = '' } = {}) => {
  const generated = [firstName, middleName, lastName, suffix]
    .map(cleanNamePart)
    .filter(Boolean)
    .join(' ');
  return generated || cleanNamePart(fallback);
};

export const updateLotProjectClientProfile = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const slug = String(req.params.projectSlug || '').trim();
    const listingLookup = String(req.params.listingId || '').trim();
    const project = await getProjectBySlug(slug);

    if (!project) return res.status(404).json({ message: 'Lot project not found.' });
    if (!listingLookup) return res.status(400).json({ message: 'Listing id is required.' });
    if (!(await tableExists(connection, 'lot_project_client_profiles'))) {
      return res.status(500).json({ message: 'lot_project_client_profiles table does not exist.' });
    }

    const lookup = getListingLookupWhere(listingLookup);
    const [listingRows] = await connection.query(
      `
        SELECT
          l.lot_project_listing_id,
          l.lot_project_listing_unit_id,
          l.lot_project_listing_status,
          l.current_account_id
        FROM lot_project_listings l
        WHERE l.lot_project_id = ?
          AND ${lookup.sql}
        LIMIT 1
      `,
      [project.lot_project_id, ...lookup.params]
    );

    const listing = listingRows[0];
    if (!listing) return res.status(404).json({ message: 'Listing not found.' });
    if (!canEditBuyerProfileForListing(listing.lot_project_listing_status)) {
      return res.status(400).json({
        message: 'Reserve this unit first before editing the buyer profile.',
      });
    }

    const buyerType = cleanBuyerType(req.body.buyerType || req.body.buyer_type);
    const hasSecondBuyer = buyerType === 'spouses' || buyerType === 'and_account';
    req.body = applyStructuredBuyerAddresses(req.body, hasSecondBuyer);
    const buyerFirstName = cleanNamePart(req.body.buyerFirstName || req.body.buyer_first_name);
    const buyerMiddleName = cleanNamePart(req.body.buyerMiddleName || req.body.buyer_middle_name);
    const buyerLastName = cleanNamePart(req.body.buyerLastName || req.body.buyer_last_name);
    const buyerSuffix = cleanNamePart(req.body.buyerSuffix || req.body.buyer_suffix);
    const buyerName = buildBuyerFullName({
      firstName: buyerFirstName,
      middleName: buyerMiddleName,
      lastName: buyerLastName,
      suffix: buyerSuffix,
      fallback: req.body.buyerName || req.body.buyer_full_name,
    });
    const secondBuyerFirstName = cleanNamePart(req.body.secondBuyerFirstName || req.body.second_buyer_first_name);
    const secondBuyerMiddleName = cleanNamePart(req.body.secondBuyerMiddleName || req.body.second_buyer_middle_name);
    const secondBuyerLastName = cleanNamePart(req.body.secondBuyerLastName || req.body.second_buyer_last_name);
    const secondBuyerSuffix = cleanNamePart(req.body.secondBuyerSuffix || req.body.second_buyer_suffix);
    const secondBuyerName = buildBuyerFullName({
      firstName: secondBuyerFirstName,
      middleName: secondBuyerMiddleName,
      lastName: secondBuyerLastName,
      suffix: secondBuyerSuffix,
      fallback: req.body.secondBuyerName || req.body.second_buyer_full_name,
    });

    const principalRequiredFields = [
      { label: 'Principal buyer first name', value: buyerFirstName },
      { label: 'Principal buyer last name', value: buyerLastName },
      { label: 'Principal buyer birth date', value: req.body.birthDate ?? req.body.buyer_birth_date },
      { label: 'Principal buyer place of birth', value: req.body.placeOfBirth ?? req.body.buyer_place_of_birth },
      { label: 'Principal buyer citizenship', value: req.body.citizenship ?? req.body.buyer_citizenship },
      { label: 'Principal buyer gender', value: req.body.gender ?? req.body.buyer_gender },
      { label: 'Principal buyer civil status', value: req.body.civilStatus ?? req.body.buyer_civil_status },
      { label: 'Principal buyer mobile number', value: req.body.contactNo ?? req.body.buyer_contact_number },
      { label: 'Principal buyer present address', value: req.body.presentAddress ?? req.body.buyer_present_address },
      { label: 'Principal buyer present ZIP code', value: req.body.presentZipCode ?? req.body.buyer_present_zip_code },
      { label: 'Principal buyer employment status', value: req.body.employmentStatus ?? req.body.buyer_employment_status },
      { label: 'Principal buyer monthly income', value: req.body.monthlyIncome ?? req.body.buyer_monthly_income },
    ];

    const missingPrincipalField = firstMissingRequiredField(principalRequiredFields);
    if (missingPrincipalField) {
      return res.status(400).json({ message: `${missingPrincipalField.label} is required.` });
    }

    if (hasSecondBuyer) {
      const secondBuyerRequiredFields = [
        { label: 'Spouse / second buyer role', value: req.body.secondBuyerRole ?? req.body.second_buyer_role },
        { label: 'Spouse / second buyer first name', value: secondBuyerFirstName },
        { label: 'Spouse / second buyer last name', value: secondBuyerLastName },
        { label: 'Spouse / second buyer birth date', value: req.body.secondBuyerBirthDate ?? req.body.second_buyer_birth_date },
        { label: 'Spouse / second buyer place of birth', value: req.body.secondBuyerPlaceOfBirth ?? req.body.second_buyer_place_of_birth },
        { label: 'Spouse / second buyer citizenship', value: req.body.secondBuyerCitizenship ?? req.body.second_buyer_citizenship },
        { label: 'Spouse / second buyer gender', value: req.body.secondBuyerGender ?? req.body.second_buyer_gender },
        { label: 'Spouse / second buyer civil status', value: req.body.secondBuyerCivilStatus ?? req.body.second_buyer_civil_status },
        { label: 'Spouse / second buyer mobile number', value: req.body.secondBuyerContactNo ?? req.body.second_buyer_contact_number },
        { label: 'Spouse / second buyer present address', value: req.body.secondBuyerPresentAddress ?? req.body.second_buyer_present_address },
        { label: 'Spouse / second buyer present ZIP code', value: req.body.secondBuyerPresentZipCode ?? req.body.second_buyer_present_zip_code },
        { label: 'Spouse / second buyer employment status', value: req.body.secondBuyerEmploymentStatus ?? req.body.second_buyer_employment_status },
        { label: 'Spouse / second buyer monthly income', value: req.body.secondBuyerMonthlyIncome ?? req.body.second_buyer_monthly_income },
      ];

      const missingSecondBuyerField = firstMissingRequiredField(secondBuyerRequiredFields);
      if (missingSecondBuyerField) {
        return res.status(400).json({ message: `${missingSecondBuyerField.label} is required.` });
      }
    }

    const tableName = 'lot_project_client_profiles';
    const columns = [
      'buyer_type',
      'buyer_first_name',
      'buyer_middle_name',
      'buyer_last_name',
      'buyer_suffix',
      'buyer_full_name',
      'buyer_birth_date',
      'buyer_place_of_birth',
      'buyer_citizenship',
      'buyer_gender',
      'buyer_civil_status',
      'buyer_contact_number',
      'buyer_email',
      'buyer_tin',
      'buyer_present_address',
      'buyer_permanent_address',
      'buyer_employment_status',
      'buyer_employer_business_name',
      'buyer_employer_business_address',
      'buyer_nature_of_work_business',
      'buyer_occupation_position',
      'buyer_monthly_income',
      'second_buyer_full_name',
      'second_buyer_first_name',
      'second_buyer_middle_name',
      'second_buyer_last_name',
      'second_buyer_suffix',
      'second_buyer_birth_date',
      'second_buyer_place_of_birth',
      'second_buyer_citizenship',
      'second_buyer_gender',
      'second_buyer_civil_status',
      'second_buyer_contact_number',
      'second_buyer_email',
      'second_buyer_tin',
      'second_buyer_present_address',
      'second_buyer_permanent_address',
      'second_buyer_employment_status',
      'second_buyer_employer_business_name',
      'second_buyer_employer_business_address',
      'second_buyer_nature_of_work_business',
      'second_buyer_occupation_position',
      'second_buyer_monthly_income',
    ];

    const values = [
      buyerType,
      toNullable(buyerFirstName),
      toNullable(buyerMiddleName),
      toNullable(buyerLastName),
      toNullable(buyerSuffix),
      buyerName,
      dateOrNull(req.body.birthDate || req.body.buyer_birth_date),
      toNullable(toFormalTitleCase(req.body.placeOfBirth || req.body.buyer_place_of_birth, 255)),
      toNullable(toFormalTitleCase(req.body.citizenship || req.body.buyer_citizenship, 255)),
      toNullable(toFormalTitleCase(req.body.gender || req.body.buyer_gender, 100)),
      toNullable(toFormalTitleCase(req.body.civilStatus || req.body.buyer_civil_status, 100)),
      toNullable(req.body.contactNo || req.body.buyer_contact_number),
      toNullable(req.body.email || req.body.buyer_email),
      toNullable(req.body.tin || req.body.buyer_tin),
      toNullable(toFormalTitleCase(req.body.presentAddress || req.body.buyer_present_address, 2000)),
      toNullable(toFormalTitleCase(req.body.permanentAddress || req.body.buyer_permanent_address, 2000)),
      toNullable(toFormalTitleCase(req.body.employmentStatus || req.body.buyer_employment_status, 255)),
      toNullable(toFormalTitleCase(req.body.employerBusinessName || req.body.buyer_employer_business_name, 255)),
      toNullable(toFormalTitleCase(req.body.employerBusinessAddress || req.body.buyer_employer_business_address, 2000)),
      toNullable(toFormalTitleCase(req.body.natureOfWorkBusiness || req.body.buyer_nature_of_work_business, 255)),
      toNullable(toFormalTitleCase(req.body.occupationPositionTitle || req.body.buyer_occupation_position, 255)),
      parseMoneyValue(req.body.monthlyIncome || req.body.buyer_monthly_income),
      hasSecondBuyer ? secondBuyerName : null,
      hasSecondBuyer ? toNullable(secondBuyerFirstName) : null,
      hasSecondBuyer ? toNullable(secondBuyerMiddleName) : null,
      hasSecondBuyer ? toNullable(secondBuyerLastName) : null,
      hasSecondBuyer ? toNullable(secondBuyerSuffix) : null,
      hasSecondBuyer ? dateOrNull(req.body.secondBuyerBirthDate || req.body.second_buyer_birth_date) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerPlaceOfBirth || req.body.second_buyer_place_of_birth, 255)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerCitizenship || req.body.second_buyer_citizenship, 255)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerGender || req.body.second_buyer_gender, 100)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerCivilStatus || req.body.second_buyer_civil_status, 100)) : null,
      hasSecondBuyer ? toNullable(req.body.secondBuyerContactNo || req.body.second_buyer_contact_number) : null,
      hasSecondBuyer ? toNullable(req.body.secondBuyerEmail || req.body.second_buyer_email) : null,
      hasSecondBuyer ? toNullable(req.body.secondBuyerTin || req.body.second_buyer_tin) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerPresentAddress || req.body.second_buyer_present_address, 2000)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerPermanentAddress || req.body.second_buyer_permanent_address, 2000)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerEmploymentStatus || req.body.second_buyer_employment_status, 255)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerEmployerBusinessName || req.body.second_buyer_employer_business_name, 255)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerEmployerBusinessAddress || req.body.second_buyer_employer_business_address, 2000)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerNatureOfWorkBusiness || req.body.second_buyer_nature_of_work_business, 255)) : null,
      hasSecondBuyer ? toNullable(toFormalTitleCase(req.body.secondBuyerOccupationPositionTitle || req.body.second_buyer_occupation_position, 255)) : null,
      hasSecondBuyer ? parseMoneyValue(req.body.secondBuyerMonthlyIncome || req.body.second_buyer_monthly_income) : 0,
    ];

    await addIfColumnExists(connection, tableName, columns, values, 'buyer_residence_phone_number', toNullable(req.body.residencePhoneNumber));
    await addIfColumnExists(connection, tableName, columns, values, 'buyer_present_zip_code', toNullable(req.body.presentZipCode));
    await addIfColumnExists(connection, tableName, columns, values, 'buyer_permanent_zip_code', toNullable(req.body.permanentZipCode));
    await addIfColumnExists(connection, tableName, columns, values, 'buyer_employer_zip_code', toNullable(req.body.employerZipCode));
    await addIfColumnExists(connection, tableName, columns, values, 'second_buyer_role', hasSecondBuyer ? cleanSecondBuyerRole(req.body.secondBuyerRole, buyerType) : null);
    await addIfColumnExists(connection, tableName, columns, values, 'second_buyer_residence_phone_number', hasSecondBuyer ? toNullable(req.body.secondBuyerResidencePhoneNumber) : null);
    await addIfColumnExists(connection, tableName, columns, values, 'second_buyer_present_zip_code', hasSecondBuyer ? toNullable(req.body.secondBuyerPresentZipCode) : null);
    await addIfColumnExists(connection, tableName, columns, values, 'second_buyer_permanent_zip_code', hasSecondBuyer ? toNullable(req.body.secondBuyerPermanentZipCode) : null);
    await addIfColumnExists(connection, tableName, columns, values, 'second_buyer_employer_zip_code', hasSecondBuyer ? toNullable(req.body.secondBuyerEmployerZipCode) : null);
    if (!(await beginHeadReviewTransaction(connection, req, res))) return;

    // Lock the listing first, then follow current_account_id to the one buyer
    // profile that owns the current sale. Editing a buyer profile must never
    // create a second profile row for the same reservation.
    const [lockedListingRows] = await connection.query(
      `
        SELECT
          lot_project_listing_id,
          lot_project_listing_unit_id,
          lot_project_listing_status,
          current_account_id
        FROM lot_project_listings
        WHERE lot_project_id = ?
          AND lot_project_listing_id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [project.lot_project_id, listing.lot_project_listing_id]
    );

    const lockedListing = lockedListingRows[0];
    if (!lockedListing) {
      await connection.rollback();
      return res.status(404).json({ message: 'Listing not found.' });
    }
    if (!canEditBuyerProfileForListing(lockedListing.lot_project_listing_status)) {
      await connection.rollback();
      return res.status(400).json({ message: 'Reserve this unit first before editing the buyer profile.' });
    }

    const currentAccountId = Number(lockedListing.current_account_id || 0);
    if (!currentAccountId) {
      await connection.rollback();
      return res.status(409).json({
        message: 'This reserved listing has no current buyer account. Repair the listing account link before editing the buyer profile.',
      });
    }

    if (!(await tableExists(connection, 'lot_project_accounts'))) {
      await connection.rollback();
      return res.status(500).json({ message: 'lot_project_accounts table does not exist.' });
    }

    const [accountRows] = await connection.query(
      `
        SELECT
          lot_project_account_id,
          lot_project_client_profile_id
        FROM lot_project_accounts
        WHERE lot_project_account_id = ?
          AND lot_project_id = ?
          AND lot_project_listing_id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [currentAccountId, project.lot_project_id, listing.lot_project_listing_id]
    );

    const currentAccount = accountRows[0];
    const clientProfileId = Number(currentAccount?.lot_project_client_profile_id || 0);
    if (!clientProfileId) {
      await connection.rollback();
      return res.status(409).json({
        message: 'The current buyer account is not linked to a buyer profile.',
      });
    }

    const [currentProfileRows] = await connection.query(
      `
        SELECT *
        FROM lot_project_client_profiles
        WHERE lot_project_client_profile_id = ?
          AND lot_project_id = ?
          AND lot_project_listing_id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [clientProfileId, project.lot_project_id, listing.lot_project_listing_id]
    );

    const currentProfile = currentProfileRows[0] || null;
    if (!currentProfile) {
      await connection.rollback();
      return res.status(409).json({
        message: 'The buyer profile linked to the current account could not be found.',
      });
    }
    const structuredAddresses = req.body.structuredAddresses;
    if (structuredAddresses || currentProfile.structured_addresses) {
      if (!Object.hasOwn(currentProfile, 'structured_addresses')) {
        throw Object.assign(new Error('The structured buyer address migration is required.'), { statusCode: 503 });
      }
      const saved = mapClientProfile(currentProfile).structuredAddresses;
      const merged = { ...saved, ...structuredAddresses };
      for (const [slot, column, sameKey] of [
        ['present', 'buyer_present', 'permanentSameAsPresent'],
        ['permanent', 'buyer_permanent', 'permanentSameAsPresent'],
        ['secondPresent', 'second_buyer_present', 'secondPermanentSameAsPresent'],
        ['secondPermanent', 'second_buyer_permanent', 'secondPermanentSameAsPresent'],
      ]) {
        if (slot.startsWith('second') && !hasSecondBuyer) {
          delete merged[slot];
          delete merged[sameKey];
        } else if (!Object.hasOwn(structuredAddresses || {}, slot)) {
          const changedLegacy = ['address', 'zip_code'].some(field => {
            const name = `${column}_${field}`;
            const index = columns.indexOf(name);
            return index >= 0 && String(values[index] ?? '') !== String(currentProfile[name] ?? '');
          });
          if (changedLegacy) {
            delete merged[slot];
            delete merged[sameKey];
          }
        }
      }
      columns.push('structured_addresses');
      values.push(JSON.stringify(merged));
    }
    const updateAssignments = columns.map((column) => `${column} = ?`);

    const requestedReviewId = Number(req.body.reviewId || req.body.review_id || 0) || null;
    let returnedReview = null;
    let auditCase = null;
    let allowReviewId = null;

    if ((isOwnerAdministrator(req.authUser) && Number(req.body?.auditCaseId || req.body?.audit_case_id || 0) > 0)) {
      auditCase = await getPendingAuditCorrectionCase(connection, {
        correctionReason:req.body?.reason || req.body?.correctionReason || req.body?.correctionSummary || req.body?.adjustmentReason,
        actor: req.authUser,
        auditCaseId: req.body.auditCaseId || req.body.audit_case_id,
        entityType: 'lot_project_client_profile',
        entityId: clientProfileId,
      });
      if (!auditCase) {
        throw Object.assign(new Error('A valid Auditor-approved case is required for this controlled buyer-profile correction.'), {
          statusCode: 409,
          code: 'AUDIT_CASE_REQUIRED',
        });
      }
      allowReviewId = auditCase.operational_review_id;
    } else if (req.authUser?.role === 'sales_staff') {
      returnedReview = await getReturnedOperationalReviewForActor(connection, {
        actor: req.authUser,
        actionKey: 'buyer_profile.edit',
        entityType: 'lot_project_client_profile',
        entityId: clientProfileId,
        reviewId: requestedReviewId,
      });
      if (requestedReviewId && !returnedReview) {
        throw Object.assign(new Error('This returned buyer-profile review is no longer available for correction.'), {
          statusCode: 409,
          code: 'RETURNED_REVIEW_NOT_AVAILABLE',
        });
      }
      allowReviewId = returnedReview?.operational_review_id || null;
    }

    await assertEntityNotReviewLocked(connection, {
      actor: req.authUser,
      entityType: 'lot_project_client_profile',
      entityId: clientProfileId,
      allowReviewId,
    });

    const beforeSnapshot = {
      projectSlug: slug,
      listingId: listing.lot_project_listing_id,
      unitId: listing.lot_project_listing_unit_id,
      accountId: currentAccountId,
      clientProfileId,
      profile: mapClientProfile(currentProfile),
    };

    await connection.query(
      `
        UPDATE lot_project_client_profiles
        SET ${updateAssignments.join(', ')},
            lot_project_client_profile_updated_at = NOW()
        WHERE lot_project_client_profile_id = ?
          AND lot_project_id = ?
          AND lot_project_listing_id = ?
      `,
      [...values, clientProfileId, project.lot_project_id, listing.lot_project_listing_id]
    );

    const [[updatedProfile]] = await connection.query(
      `SELECT * FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ? LIMIT 1`,
      [clientProfileId]
    );
    const afterSnapshot = {
      projectSlug: slug,
      listingId: listing.lot_project_listing_id,
      unitId: listing.lot_project_listing_unit_id,
      accountId: currentAccountId,
      clientProfileId,
      profile: mapClientProfile(updatedProfile || currentProfile),
    };

    await writeAuditLog(connection, req, {
      action: 'update',
      module: 'Client Profiles',
      entityType: 'lot_project_client_profile',
      entityId: clientProfileId ? String(clientProfileId) : String(listing.lot_project_listing_id),
      entityLabel: buyerName,
      title: 'Updated client profile',
      description: `Updated buyer profile for ${buyerName}.`,
      metadata: {
        listingId: listing.lot_project_listing_id,
        unitId: listing.lot_project_listing_unit_id || null,
        buyerType,
        hasSecondBuyer,
      },
    });

    let workflow = null;
    if (auditCase) {
      workflow = await advanceAuditCaseToRecheck(connection, {
        auditCase,
        actor: req.authUser,
        correctionSummary: `Corrected buyer profile for ${buyerName}.`,
        beforeSnapshot,
        afterSnapshot,
        metadata: { clientProfileId, listingId: listing.lot_project_listing_id },
      });
    } else if (returnedReview) {
      workflow = await resubmitReturnedOperationalReview(connection, {
        review: returnedReview,
        actor: req.authUser,
        department: 'sales',
        projectId: project.lot_project_id,
        entityLabel: `${listing.lot_project_listing_unit_id} — ${buyerName}`,
        beforeSnapshot,
        afterSnapshot,
        message: 'Buyer profile corrected and resubmitted for Sales Head review.',
      });
    } else {
      workflow = await createOperationalReview(connection, {
        headEdit: req.headEdit,
        actor: req.authUser,
        actionKey: 'buyer_profile.edit',
        department: 'sales',
        projectId: project.lot_project_id,
        entityType: 'lot_project_client_profile',
        entityId: clientProfileId,
        entityLabel: `${listing.lot_project_listing_unit_id} — ${buyerName}`,
        beforeSnapshot,
        afterSnapshot,
      });
    }

    await commitHeadReviewTransaction(connection, req);

    return res.json({
      success: true,
      message: `${buyerName} buyer profile saved successfully.`,
      listing_id: listing.lot_project_listing_id,
      review: workflow,
    });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return res.status(error?.statusCode || 500).json({ code: error?.code, message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};



