import { db } from '../../../db/connect.js';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { calculateContractPricing, getListingPricingForMode } from './listingPricing.js';
import { normalizeDocumentResponsibleParty } from '../../../utils/documentRequirement.js';
import { hydrateUserPermissions } from '../../../services/accessControl.service.js';
import { getUserProjectAccess } from '../../../services/projectAccess.service.js';
import { buildLatestScheduleAllocationTiming } from '../../../services/paymentTiming.service.js';
import { calculateFullPaymentSettlement, readFullPaymentSettlement } from '../../../services/fullPaymentSettlement.service.js';
import { EXTRA_PRINCIPAL, EXTRA_PRINCIPAL_LABEL, principalPaymentSummary, readPrincipalPayment } from '../../../utils/principalPayment.js';
import { cleanAcknowledgementName } from '../../../../../CLIENT/shared/paymentAcknowledgement.js';

export { db, jwt, bcrypt };

export const getErrorMessage = (error) => {
  if (error?.statusCode && error?.message) return error.message;
  if (error?.code === 'ER_DUP_ENTRY') return 'Duplicate project name, slug, location code, or unit ID.';
  if (String(error?.code || '').startsWith('ER_') || error?.sqlMessage || error?.sql) {
    return 'Database operation failed. Please check the saved data and try again.';
  }
  return error?.message || 'Something went wrong.';
};

export const slugify = (value = '') =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

export const toNullable = (value) => {
  const clean = String(value || '').trim();
  return clean || null;
};

export const toNullableNumber = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const numberValue = Number(value);
  return Number.isNaN(numberValue) ? null : numberValue;
};

export const toActiveStatus = (value) => (value === 'inactive' ? 'inactive' : 'active');

export const tableExists = async (connection, tableName) => {
  const [rows] = await connection.query(
    `
      SELECT COUNT(*) AS total
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
    `,
    [tableName]
  );

  return Number(rows[0]?.total || 0) > 0;
};


export const columnExists = async (connection, tableName, columnName) => {
  const [rows] = await connection.query(
    `
      SELECT COUNT(*) AS total
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?
    `,
    [tableName, columnName]
  );

  return Number(rows[0]?.total || 0) > 0;
};

export const money = (value) =>
  new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
  }).format(Number(value || 0));

export const todayDateOnly = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

export const plainDate = (value, fallback = '-') => {
  if (!value) return fallback;
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : value.slice(0, 10);
  }
  return new Date(value).toISOString().slice(0, 10);
};

export const getSchedulePaymentTiming = (row = {}) => {
  const explicitTiming = String(
    row.paymentTiming || row.payment_timing || row.allocationTiming || row.allocation_timing || ''
  ).trim().toLowerCase();
  if (['early', 'late', 'on_time', 'advance'].includes(explicitTiming)) return explicitTiming;

  const rawStatus = String(row.status || row.schedule_status || '').trim().toLowerCase();
  if (!['paid', 'partial', 'advance'].includes(rawStatus)) return null;

  const dueDate = plainDate(row.dueDate ?? row.due_date, null);
  const datePaid = plainDate(row.datePaid ?? row.date_paid, null);
  if (!dueDate || !datePaid) return null;

  if (datePaid < dueDate) return 'early';
  if (datePaid > dueDate) return 'late';
  return 'on_time';
};

export const getScheduleDisplayStatus = (row = {}) => {
  const rawStatus = String(row.status || row.schedule_status || 'Unpaid').trim() || 'Unpaid';
  const normalized = rawStatus.toLowerCase();
  const timing = getSchedulePaymentTiming(row);

  // Legacy `Advance` rows represent a future obligation paid ahead of the
  // nearest upcoming obligation. Keep the legacy database value readable,
  // but expose the clearer SOA label.
  if (normalized === 'advance') return 'Advance Payment';
  if (normalized === 'partial' && timing === 'advance') return 'Partial Advance';
  if (normalized !== 'paid') return rawStatus;

  if (timing === 'advance') return 'Advance Payment';
  if (timing === 'early') return 'Paid Early';
  if (timing === 'late') return 'Paid Late';
  return 'Paid';
};

export const formatDateTime = (value) => {
  if (!value) return '-';
  if (typeof value === 'string') return value.replace('T', ' ').slice(0, 16);
  return new Date(value).toISOString().replace('T', ' ').slice(0, 16);
};

export const toDisplayValue = (value, fallback = '-') => {
  const clean = String(value ?? '').trim();
  return clean || fallback;
};

export const safeDeleteByProjectId = async (connection, tableName, lotProjectId) => {
  const allowedTables = new Set([
    'lot_project_settings',
    'lot_project_cadastral_lot_numbers',
    'lot_project_default_documents',
    'seller_group_lot_project_rates',
    'accredited_seller_lot_project_rates',
  ]);

  if (!allowedTables.has(tableName)) {
    throw new Error('Unsafe project delete operation blocked.');
  }

  const exists = await tableExists(connection, tableName);
  if (!exists) return;

  await connection.query(`DELETE FROM ${tableName} WHERE lot_project_id = ?`, [lotProjectId]);
};

export const normalizeProjectPayload = (body = {}) => {
  const name = String(body.lot_project_name || body.project_bailen_name || body.name || '').trim();

  return {
    name,
    slug: slugify(body.lot_project_slug || body.slug || name),
    location: String(body.lot_project_location || body.project_bailen_location || body.location || '').trim(),
    locationCode: String(body.lot_project_location_code || body.project_bailen_location_code || body.locationCode || '').trim().toUpperCase(),
    administrator: toNullable(body.lot_project_administrator_name || body.project_bailen_administrator_name || body.administrator),
    taxDeclarationNo: toNullable(body.lot_project_tax_declaration_no || body.project_bailen_tax_declaration_no || body.taxDeclarationNo),
    titleNumber: toNullable(body.lot_project_title_number || body.project_bailen_title_number || body.titleNumber),
    pin: toNullable(body.lot_project_pin || body.project_bailen_pin || body.pin),
    status: toActiveStatus(body.lot_project_status || body.project_bailen_status || body.status),
    cadastralLots: Array.isArray(body.cadastralLots)
      ? body.cadastralLots.map((item) => String(item).trim()).filter(Boolean)
      : Array.isArray(body.cadastral_lots)
        ? body.cadastral_lots.map((item) => String(item?.lotNumber || item?.lot_project_cadastral_lot_number || item).trim()).filter(Boolean)
        : [],
    defaultDocuments: Array.isArray(body.defaultDocuments)
      ? body.defaultDocuments
      : Array.isArray(body.default_documents)
        ? body.default_documents
        : Array.isArray(body.documents)
          ? body.documents
          : Array.isArray(body.selectedDocuments)
            ? body.selectedDocuments
            : [],
  };
};

export const getListingStatusLabel = (status = '', soldSubstatus = null) => {
  if (status === 'sold' && soldSubstatus === 'fully_paid') return 'Fully Paid';

  const map = {
    available: 'Available',
    hold: 'Hold',
    sold: 'Sold / Active',
    pending_for_cancellation: 'Pending Cancellation',
    cancelled: 'Cancelled',
  };

  return map[status] || status || 'Available';
};

export const normalizeLotType = (value = '') => {
  const clean = String(value || '').trim().toLowerCase();
  if (clean === 'corner') return 'Corner';
  if (clean === 'end') return 'End';
  return 'Inner';
};

export const lotTypeLabel = (value = '') => normalizeLotType(value);

export const normalizeListingStatusPayload = (value = '') => {
  const clean = String(value || 'available').trim().toLowerCase();

  if (clean === 'fully_paid') {
    return { status: 'sold', soldSubstatus: 'fully_paid' };
  }

  if (clean === 'sold_active' || clean === 'sold / active') {
    return { status: 'sold', soldSubstatus: 'active' };
  }

  const allowed = new Set([
    'available',
    'hold',
    'sold',
    'pending_for_cancellation',
    'cancelled',
  ]);

  return {
    status: allowed.has(clean) ? clean : 'available',
    soldSubstatus: clean === 'sold' ? 'active' : null,
  };
};

export const formatDocumentsLabel = (row = {}) => {
  const listingDocs = Number(row.listing_document_count || 0);
  const projectDocs = Number(row.project_default_document_count || 0);
  const requiredDocs = Number(row.project_required_document_count || 0);

  if (listingDocs > 0) return `${listingDocs} custom`;
  if (projectDocs > 0) return `${projectDocs} project default`;
  if (requiredDocs > 0) return `${requiredDocs} required`;
  return 'No checklist';
};

export const mapListingRow = (row = {}) => {
  const installmentPricing = getListingPricingForMode(row, 'installment', 0);
  const cashPricing = getListingPricingForMode(row, 'cash', 0);

  return {
    ...row,
    id: row.lot_project_listing_id,
    storageCode: row.lot_project_listing_storage_code || null,
    unitCode: row.lot_project_listing_unit_id,
    oldUnitIds: row.lot_project_listing_old_unit_ids || '-',
    lotType: lotTypeLabel(row.lot_project_listing_unit_type),
    classification: row.lot_project_listing_classification ?? '',
    cadastralLots: row.cadastral_lots
      ? String(row.cadastral_lots).split(',').map((item) => item.trim()).filter(Boolean)
      : [],
    area: Number(row.lot_project_listing_area_sqm || 0),
    pricePerSqm: installmentPricing.pricePerSqm,
    installmentPricePerSqm: installmentPricing.pricePerSqm,
    cashPricePerSqm: cashPricing.pricePerSqm,
    netSellingPrice: Number(row.lot_project_listing_net_selling_price || installmentPricing.netSellingPrice),
    installmentNetSellingPrice: installmentPricing.netSellingPrice,
    cashNetSellingPrice: cashPricing.netSellingPrice,
    lmfRate: Number(row.lot_project_listing_lmf_rate || 0),
    lmfAmount: Number(row.lot_project_listing_lmf_amount || installmentPricing.lmfAmount),
    installmentLmfAmount: installmentPricing.lmfAmount,
    cashLmfAmount: cashPricing.lmfAmount,
    tcp: Number(row.lot_project_listing_tcp || installmentPricing.tcp),
    installmentTcp: installmentPricing.tcp,
    cashTcp: cashPricing.tcp,
    reservationFee: Number(row.lot_project_listing_reservation_fee || 0),
    annualInterestRate: Number(row.annual_interest_rate || 0),
    soaAnnualInterestRate: getEffectiveSoaInterestRate(row),
    soaInterestRateSource: Number(row.soa_interest_rate_overridden || 0) === 1 ? 'custom' : 'listing',
    buyer: row.buyer_full_name || row.buyer_name || 'No buyer yet',
    documentStatus: row.document_status || formatDocumentsLabel(row),
    status: getListingStatusLabel(row.lot_project_listing_status, row.lot_project_listing_sold_substatus),
    heldForName: row.hold_client_name || '',
    holdNote: row.hold_note || '',
    holdCreatedAt: row.hold_created_at ? plainDate(row.hold_created_at) : '',
    rawStatus: row.lot_project_listing_status,
    soldSubstatus: row.lot_project_listing_sold_substatus,
    routeId: row.lot_project_listing_id || row.lot_project_listing_unit_id,
  };
};

export const mapProjectRows = (projects = [], cadastralRows = []) => {
  const cadastralMap = new Map();
  const cadastralDetailMap = new Map();

  cadastralRows.forEach((row) => {
    if (!cadastralMap.has(row.lot_project_id)) {
      cadastralMap.set(row.lot_project_id, []);
      cadastralDetailMap.set(row.lot_project_id, []);
    }

    const lotNumber = row.lot_project_cadastral_lot_number || row.lotNumber || '';
    cadastralMap.get(row.lot_project_id).push(lotNumber);
    cadastralDetailMap.get(row.lot_project_id).push({
      ...row,
      id: row.lot_project_cadastral_lot_number_id || row.id || null,
      lotNumber,
      usedCount: Number(row.usedCount ?? row.used_count ?? 0),
      status: 'active',
    });
  });

  return projects.map((project) => ({
    ...project,
    id: project.lot_project_id,
    storageCode: project.lot_project_storage_code || null,
    type: 'lot',
    name: project.lot_project_name,
    slug: project.lot_project_slug,
    location: project.lot_project_location,
    locationCode: project.lot_project_location_code,
    administrator: project.lot_project_administrator_name,
    taxDeclarationNo: project.lot_project_tax_declaration_no,
    titleNumber: project.lot_project_title_number,
    pin: project.lot_project_pin,
    status: project.lot_project_status,
    routePath: `/portal/lot-projects/${project.lot_project_slug}`,
    cadastralLots: cadastralMap.get(project.lot_project_id) || [],
    cadastralLotDetails: cadastralDetailMap.get(project.lot_project_id) || [],
    listingCount: Number(project.listing_count || 0),
    listing_count: Number(project.listing_count || 0),
    defaultDocs: Number(project.default_documents_count || 0),
    requiredDocs: Number(project.required_documents_count || 0),
  }));
};

export const getProjectBySlug = async (slug, connection = db) => {
  const [projectRows] = await connection.query(
    `
      SELECT *
      FROM lot_projects
      WHERE lot_project_slug = ?
      LIMIT 1
    `,
    [slug]
  );

  return projectRows[0] || null;
};

export const getProjectDefaultDocuments = async (lotProjectId, connection = db) => {
  const [defaultDocuments] = await connection.query(
    `
      SELECT
        lpdd.lot_project_default_document_id,
        lpdd.lot_project_id,
        lpdd.document_id,
        lpdd.lot_project_default_document_is_required,
        lpdd.lot_project_default_document_responsible_party,
        lpdd.lot_project_default_document_status,
        d.document_name,
        d.document_code,
        d.document_description,
        d.document_status
      FROM lot_project_default_documents lpdd
      INNER JOIN documents d ON d.document_id = lpdd.document_id
      WHERE lpdd.lot_project_id = ?
      ORDER BY d.document_name ASC
    `,
    [lotProjectId]
  );

  return defaultDocuments.map((document) => ({
    ...document,
    id: document.document_id,
    name: document.document_name,
    code: document.document_code || null,
    description: document.document_description || 'Project Default',
    source: 'Project Default',
    requirement: document.lot_project_default_document_is_required ? 'required' : 'optional',
    responsibleParty: normalizeDocumentResponsibleParty(document.lot_project_default_document_responsible_party, 'client'),
    responsible_party: normalizeDocumentResponsibleParty(document.lot_project_default_document_responsible_party, 'client'),
    status: document.lot_project_default_document_status || document.document_status || 'active',
  }));
};

export const getProjectCadastralLots = async (lotProjectId, existingConnection) => {
  const connection = existingConnection ?? await db.getConnection();

  try {
    const hasListingCadastralLinks = await tableExists(connection, 'lot_project_listing_cadastral_lots');

    if (!hasListingCadastralLinks) {
      const [rows] = await connection.query(
        `
          SELECT
            lot_project_cadastral_lot_number_id,
            lot_project_id,
            lot_project_cadastral_lot_number
          FROM lot_project_cadastral_lot_numbers
          WHERE lot_project_id = ?
          ORDER BY lot_project_cadastral_lot_number ASC
        `,
        [lotProjectId]
      );

      return rows.map((lot) => ({
        ...lot,
        id: lot.lot_project_cadastral_lot_number_id,
        lotNumber: lot.lot_project_cadastral_lot_number,
        status: 'active',
        usedCount: 0,
      }));
    }

    const [cadastralLots] = await connection.query(
      `
        SELECT
          c.lot_project_cadastral_lot_number_id,
          c.lot_project_id,
          c.lot_project_cadastral_lot_number,
          COALESCE(COUNT(DISTINCT l.lot_project_listing_id), 0) AS usedCount
        FROM lot_project_cadastral_lot_numbers c
        LEFT JOIN lot_project_listing_cadastral_lots lcl
          ON lcl.lot_project_cadastral_lot_number_id = c.lot_project_cadastral_lot_number_id
        LEFT JOIN lot_project_listings l
          ON l.lot_project_listing_id = lcl.lot_project_listing_id
        WHERE c.lot_project_id = ?
        GROUP BY c.lot_project_cadastral_lot_number_id, c.lot_project_id, c.lot_project_cadastral_lot_number
        ORDER BY c.lot_project_cadastral_lot_number ASC
      `,
      [lotProjectId]
    );

    return cadastralLots.map((lot) => ({
      ...lot,
      id: lot.lot_project_cadastral_lot_number_id,
      lotNumber: lot.lot_project_cadastral_lot_number,
      status: 'active',
      usedCount: Number(lot.usedCount || 0),
    }));
  } finally {
    if (!existingConnection) connection.release();
  }
};


export const getListingLookupWhere = (value, alias = 'l') => {
  const clean = String(value || '').trim();
  const requestedAlias = String(alias || '').trim();
  const safeAlias = /^[A-Za-z_][A-Za-z0-9_]*$/.test(requestedAlias) ? requestedAlias : '';
  const column = (columnName) => (safeAlias ? `${safeAlias}.${columnName}` : columnName);

  if (/^\d+$/.test(clean)) {
    return {
      sql: `${column('lot_project_listing_id')} = ?`,
      params: [Number(clean)],
    };
  }

  return {
    sql: `${column('lot_project_listing_unit_id')} = ?`,
    params: [clean.toUpperCase()],
  };
};

export const computeAgeFromDate = (birthDate) => {
  if (!birthDate) return '-';

  const birth = new Date(birthDate);
  const today = new Date();

  if (Number.isNaN(birth.getTime())) return '-';

  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();

  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age -= 1;
  }

  return age >= 0 ? String(age) : '-';
};

export const getClientCompletionStatus = (profile = {}) => {
  const buyerType = profile.buyer_type || 'single';
  const hasSecondBuyer = buyerType === 'spouses' || buyerType === 'and_account';

  const required = [
    profile.buyer_full_name,
    profile.buyer_contact_number,
    profile.buyer_email,
    profile.buyer_present_address,
  ];

  if (hasSecondBuyer) {
    required.push(
      profile.second_buyer_full_name,
      profile.second_buyer_contact_number,
      profile.second_buyer_email
    );
  }

  return required.some((value) => !String(value || '').trim()) ? 'incomplete' : 'complete';
};

const legacyNameSuffixes = new Set(['jr', 'jr.', 'sr', 'sr.', 'ii', 'iii', 'iv', 'v']);
const legacyCompoundSurnamePrefixes = new Set(['san', 'santa', 'de', 'del', 'dela', 'da', 'dos', 'das', 'la', 'las', 'los', 'van', 'von']);

const parseLegacyBuyerName = (value = '') => {
  const clean = String(value || '').replace(/\s+/g, ' ').trim();
  if (!clean) return { firstName: '', middleName: '', lastName: '', suffix: '' };

  if (clean.includes(',')) {
    const [lastPart, ...remainingParts] = clean.split(',');
    const remaining = remainingParts.join(' ').trim().split(/\s+/).filter(Boolean);
    let suffix = '';

    if (remaining.length && legacyNameSuffixes.has(remaining[remaining.length - 1].toLowerCase())) {
      suffix = remaining.pop();
    }

    return {
      lastName: lastPart.trim(),
      firstName: remaining.shift() || '',
      middleName: remaining.join(' '),
      suffix,
    };
  }

  const parts = clean.split(' ').filter(Boolean);
  let suffix = '';

  if (parts.length && legacyNameSuffixes.has(parts[parts.length - 1].toLowerCase())) {
    suffix = parts.pop();
  }

  if (parts.length === 1) {
    return { firstName: parts[0], middleName: '', lastName: '', suffix };
  }

  const firstName = parts.shift() || '';
  let surnameTokenCount = 1;
  const lowerParts = parts.map((part) => part.toLowerCase());

  if (
    lowerParts.length >= 3 &&
    lowerParts[lowerParts.length - 3] === 'de' &&
    ['la', 'las', 'los'].includes(lowerParts[lowerParts.length - 2])
  ) {
    surnameTokenCount = 3;
  } else if (
    lowerParts.length >= 2 &&
    legacyCompoundSurnamePrefixes.has(lowerParts[lowerParts.length - 2])
  ) {
    surnameTokenCount = 2;
  }

  const lastName = parts.splice(-surnameTokenCount).join(' ');

  return {
    firstName,
    lastName,
    middleName: parts.join(' '),
    suffix,
  };
};

export const mapClientProfile = (profile = {}, sellerName = '-') => {
  const buyerNameParts = parseLegacyBuyerName(profile.buyer_full_name);
  const secondBuyerNameParts = parseLegacyBuyerName(profile.second_buyer_full_name);
  const buyerFirstName = profile.buyer_first_name || buyerNameParts.firstName;
  const buyerMiddleName = profile.buyer_middle_name || buyerNameParts.middleName;
  const buyerLastName = profile.buyer_last_name || buyerNameParts.lastName;
  const buyerSuffix = profile.buyer_suffix || buyerNameParts.suffix;
  const secondBuyerFirstName = profile.second_buyer_first_name || secondBuyerNameParts.firstName;
  const secondBuyerMiddleName = profile.second_buyer_middle_name || secondBuyerNameParts.middleName;
  const secondBuyerLastName = profile.second_buyer_last_name || secondBuyerNameParts.lastName;
  const secondBuyerSuffix = profile.second_buyer_suffix || secondBuyerNameParts.suffix;
  const hasStructuredSecondBuyerName = profile.second_buyer_first_name || profile.second_buyer_last_name;

  return {
    id: profile.lot_project_client_profile_id || null,
    lot_project_client_profile_id: profile.lot_project_client_profile_id || null,
    profileStatus: getClientCompletionStatus(profile),
    accountStatus: profile.lot_project_client_profile_status || 'active',
    buyerType: profile.buyer_type || 'single',
    buyerRole: 'Principal Buyer',
    buyerFirstName,
    buyerMiddleName,
    buyerLastName,
    buyerSuffix,
    buyerName: profile.buyer_full_name || [buyerFirstName, buyerMiddleName, buyerLastName, buyerSuffix].filter(Boolean).join(' '),
    birthDate: plainDate(profile.buyer_birth_date) === '-' ? '' : plainDate(profile.buyer_birth_date),
    placeOfBirth: profile.buyer_place_of_birth || '',
    computedAge: computeAgeFromDate(profile.buyer_birth_date),
    citizenship: profile.buyer_citizenship || '',
    gender: profile.buyer_gender || '',
    civilStatus: profile.buyer_civil_status || '',
    contactNo: profile.buyer_contact_number || '',
    residencePhoneNumber: profile.buyer_residence_phone_number || '',
    email: profile.buyer_email || '',
    tin: profile.buyer_tin || '',
    structuredAddresses: typeof profile.structured_addresses === 'string'
      ? JSON.parse(profile.structured_addresses) : profile.structured_addresses || null,
    presentAddress: profile.buyer_present_address || '',
    presentZipCode: profile.buyer_present_zip_code || '',
    permanentAddress: profile.buyer_permanent_address || '',
    permanentZipCode: profile.buyer_permanent_zip_code || '',
    employmentStatus: profile.buyer_employment_status || '',
    employerBusinessName: profile.buyer_employer_business_name || '',
    employerZipCode: profile.buyer_employer_zip_code || '',
    natureOfWorkBusiness: profile.buyer_nature_of_work_business || '',
    occupationPositionTitle: profile.buyer_occupation_position || '',
    monthlyIncome: profile.buyer_monthly_income !== undefined && profile.buyer_monthly_income !== null ? String(profile.buyer_monthly_income) : '',
    employerBusinessAddress: profile.buyer_employer_business_address || '',
    secondBuyerRole: profile.second_buyer_role || (profile.buyer_type === 'spouses' ? 'spouse' : 'co_owner'),
    secondBuyerFirstName,
    secondBuyerMiddleName,
    secondBuyerLastName,
    secondBuyerSuffix,
    secondBuyerName: profile.second_buyer_full_name || [secondBuyerFirstName, secondBuyerMiddleName, secondBuyerLastName, secondBuyerSuffix].filter(Boolean).join(' '),
    secondBuyerNameComplete: Boolean(hasStructuredSecondBuyerName
      ? cleanAcknowledgementName(profile.second_buyer_first_name) && cleanAcknowledgementName(profile.second_buyer_last_name)
      : cleanAcknowledgementName(secondBuyerNameParts.firstName) && cleanAcknowledgementName(secondBuyerNameParts.lastName)),
    secondBuyerBirthDate: plainDate(profile.second_buyer_birth_date) === '-' ? '' : plainDate(profile.second_buyer_birth_date),
    secondBuyerPlaceOfBirth: profile.second_buyer_place_of_birth || '',
    secondBuyerComputedAge: computeAgeFromDate(profile.second_buyer_birth_date),
    secondBuyerCitizenship: profile.second_buyer_citizenship || '',
    secondBuyerGender: profile.second_buyer_gender || '',
    secondBuyerCivilStatus: profile.second_buyer_civil_status || '',
    secondBuyerContactNo: profile.second_buyer_contact_number || '',
    secondBuyerResidencePhoneNumber: profile.second_buyer_residence_phone_number || '',
    secondBuyerEmail: profile.second_buyer_email || '',
    secondBuyerTin: profile.second_buyer_tin || '',
    secondBuyerPresentAddress: profile.second_buyer_present_address || '',
    secondBuyerPresentZipCode: profile.second_buyer_present_zip_code || '',
    secondBuyerPermanentAddress: profile.second_buyer_permanent_address || '',
    secondBuyerPermanentZipCode: profile.second_buyer_permanent_zip_code || '',
    secondBuyerEmploymentStatus: profile.second_buyer_employment_status || '',
    secondBuyerEmployerBusinessName: profile.second_buyer_employer_business_name || '',
    secondBuyerEmployerZipCode: profile.second_buyer_employer_zip_code || '',
    secondBuyerNatureOfWorkBusiness: profile.second_buyer_nature_of_work_business || '',
    secondBuyerOccupationPositionTitle: profile.second_buyer_occupation_position || '',
    secondBuyerMonthlyIncome: profile.second_buyer_monthly_income !== undefined && profile.second_buyer_monthly_income !== null ? String(profile.second_buyer_monthly_income) : '',
    secondBuyerEmployerBusinessAddress: profile.second_buyer_employer_business_address || '',
    seller: sellerName || '-',
  };
};

export const canEditBuyerProfileForListing = (status) => {
  const statusKey = String(status || '').trim().toLowerCase();
  return Boolean(statusKey && !['available', 'hold'].includes(statusKey));
};


export const getCommissionStatusLabel = (status = '') => {
  const labels = {
    Pending: 'Not Eligible',
    Eligible: 'Eligible',
    'Partially Released': 'Partial',
    Released: 'Completed',
    'On Hold': 'On Hold',
    Cancelled: 'Cancelled',
  };
  return labels[status] || status || '-';
};

export const mapProfileListing = (row = {}, project = {}, documents = []) => {
  const area = Number(row.lot_project_listing_area_sqm || 0);
  const installmentPricing = getListingPricingForMode(row, 'installment', 0);
  const cashPricing = getListingPricingForMode(row, 'cash', 0);
  const contractMode = row.soa_mode_of_payment || 'installment';
  const selectedListingPricing = getListingPricingForMode(
    row,
    contractMode,
    Number(row.soa_sale_discount_percentage || 0)
  );
  const hasContractSnapshot = Number(row.soa_selected_tcp || 0) > 0;
  const pricePerSqm = hasContractSnapshot
    ? Number(row.soa_selected_price_per_sqm || selectedListingPricing.pricePerSqm)
    : installmentPricing.pricePerSqm;
  const baseSellingPrice = hasContractSnapshot
    ? Number(row.soa_selected_base_selling_price || selectedListingPricing.baseSellingPrice)
    : Number(installmentPricing.baseSellingPrice || 0);
  const netSellingPrice = hasContractSnapshot
    ? Number(row.soa_selected_net_selling_price || selectedListingPricing.netSellingPrice)
    : Number(row.lot_project_listing_net_selling_price || installmentPricing.netSellingPrice);
  const listingLmfRate = Number(row.lot_project_listing_lmf_rate || 0);
  const lmfAmount = hasContractSnapshot
    ? Number(row.soa_selected_lmf_amount ?? selectedListingPricing.lmfAmount)
    : Number(row.lot_project_listing_lmf_amount || installmentPricing.lmfAmount);
  const lmfRate = hasContractSnapshot && baseSellingPrice > 0
    ? Math.round(((lmfAmount / baseSellingPrice) * 100 + Number.EPSILON) * 100) / 100
    : listingLmfRate;
  const tcp = hasContractSnapshot
    ? Number(row.soa_selected_tcp || selectedListingPricing.tcp)
    : Number(row.lot_project_listing_tcp || installmentPricing.tcp);
  const reservationFee = Number(row.lot_project_listing_reservation_fee || 0);
  const annualInterestRate = Number(row.annual_interest_rate || 0);
  const legalMiscFeeMode = String(row.soa_legal_misc_fee_mode || 'include_in_monthly') === 'separate_soa_row'
    ? 'separate_soa_row'
    : 'include_in_monthly';
  const principalTcp = roundMoneyValue(
    legalMiscFeeMode === 'separate_soa_row' ? Math.max(tcp - lmfAmount, 0) : tcp
  );
  const soaReservationFee = Number(row.soa_reservation_fee || reservationFee || 0);
  const soaDownpaymentPercentage = Number(row.soa_downpayment_percentage || 0);
  const soaDownpaymentInputMode = String(row.soa_downpayment_input_mode || 'percentage') === 'amount'
    ? 'amount'
    : 'percentage';
  const soaDownpaymentAmount = roundMoneyValue(Number(row.soa_downpayment_amount || 0));
  const soaDownpaymentTerms = Number(row.soa_downpayment_terms || 0);
  const soaDpDiscountPercentage = Number(row.soa_dp_discount_percentage || 0);
  const soaDpTarget = soaDownpaymentInputMode === 'amount'
    ? roundMoneyValue(Math.min(Math.max(soaDownpaymentAmount, 0), principalTcp))
    : roundMoneyValue(principalTcp * (soaDownpaymentPercentage / 100));
  const soaDpDiscountAmount = getDownpaymentDiscountTotal(soaDpTarget, soaDpDiscountPercentage, row.soa_dp_discount_amount);
  const soaDpAfterDiscount = roundMoneyValue(Math.max(soaDpTarget - soaDpDiscountAmount, 0));
  const soaReservationAppliedToDp = Number(row.soa_reservation_fee_applied_to_downpayment || 0) === 1;
  const soaReservationDpCredit = soaReservationAppliedToDp
    ? roundMoneyValue(Math.min(soaReservationFee, soaDpAfterDiscount))
    : 0;
  const soaRemainingDpPayable = roundMoneyValue(Math.max(soaDpAfterDiscount - soaReservationDpCredit, 0));
  const soaDpAmountPerTerm = soaDownpaymentTerms > 0
    ? roundMoneyValue(soaRemainingDpPayable / soaDownpaymentTerms)
    : soaRemainingDpPayable;
  const totalPaid = Number(row.total_paid || 0);
  const balance = Math.max(tcp - totalPaid, 0);
  const paymentCount = Number(row.payment_count || 0);
  const submittedDocuments = documents.filter((doc) => doc.status === 'Submitted' || doc.status === 'Approved').length;
  const approvedDocuments = documents.filter((doc) => doc.status === 'Approved').length;
  const requiredDocuments = documents.filter((doc) => doc.requirement === 'Required').length;
  const missingRequired = documents.filter((doc) => doc.requirement === 'Required' && doc.status === 'Missing').length;
  const listingStatus = getListingStatusLabel(row.lot_project_listing_status, row.lot_project_listing_sold_substatus);
  const hasClientProfile = Boolean(row.lot_project_client_profile_id || row.buyer_full_name);
  const canEditBuyerProfile = canEditBuyerProfileForListing(row.lot_project_listing_status);
  const canUsePayments = hasClientProfile && canEditBuyerProfile;

  return {
    ...row,
    id: row.lot_project_listing_id,
    lot_project_listing_id: row.lot_project_listing_id,
    lot_project_client_profile_id: row.lot_project_client_profile_id || null,
    clientProfileId: row.lot_project_client_profile_id || null,
    hasClientProfile,
    canEditBuyerProfile,
    canUsePayments,
    unit_id: row.lot_project_listing_unit_id,
    unitCode: row.lot_project_listing_unit_id,
    project_name: project.lot_project_name,
    projectName: project.lot_project_name,
    project_location: project.lot_project_location,
    locationCode: project.lot_project_location_code,
    administrator: project.lot_project_administrator_name || '-',
    cadastral_lot_no: row.cadastral_lots || '-',
    old_unit_ids: row.lot_project_listing_old_unit_ids || '-',
    lot_type: normalizeLotType(row.lot_project_listing_unit_type),
    classification: row.lot_project_listing_classification ?? '',
    listing_status: listingStatus,
    heldForName: row.hold_client_name || '',
    holdNote: row.hold_note || '',
    holdCreatedAt: row.hold_created_at ? plainDate(row.hold_created_at) : '',
    rawStatus: row.lot_project_listing_status,
    soldSubstatus: row.lot_project_listing_sold_substatus,
    status: listingStatus,
    lot_area_sqm: `${area} sqm`,
    lotAreaSqm: area,
    area,
    price_per_sqm: money(pricePerSqm),
    pricePerSqm,
    installmentPricePerSqm: installmentPricing.pricePerSqm,
    cashPricePerSqm: cashPricing.pricePerSqm,
    installmentNetSellingPrice: installmentPricing.netSellingPrice,
    cashNetSellingPrice: cashPricing.netSellingPrice,
    installmentLmfAmount: installmentPricing.lmfAmount,
    cashLmfAmount: cashPricing.lmfAmount,
    installmentTcp: installmentPricing.tcp,
    cashTcp: cashPricing.tcp,
    selectedPricingMode: contractMode,
    saleDiscountPercentage: Number(row.soa_sale_discount_percentage || 0),
    saleDiscountAmount: Number(row.soa_sale_discount_amount || 0),
    baseSellingPrice,
    net_selling_price: money(netSellingPrice),
    netSellingPrice,
    lmf_rate: `${lmfRate}%`,
    lmfRate,
    legalMiscRate: lmfRate,
    listingLmfRate,
    lmf_amount: money(lmfAmount),
    lmfAmount,
    tcp: money(tcp),
    tcpAmount: tcp,
    reservationFee,
    annualInterestRate,
    interestRate: `${annualInterestRate.toFixed(2)}%`,
    soaModeOfPayment: row.soa_mode_of_payment || 'installment',
    modeOfPayment: row.soa_mode_of_payment || 'installment',
    soaReservationFee,
    soaReservationFeeAppliedToDownpayment: soaReservationAppliedToDp,
    reservationFeeTreatment: Number(row.soa_reservation_fee_applied_to_downpayment || 0) === 1
      ? 'apply_to_downpayment'
      : 'separate',
    soaStartingDate: row.soa_starting_date ? plainDate(row.soa_starting_date) : '-',
    soaFirstDueDate: row.soa_first_due_date ? plainDate(row.soa_first_due_date) : '-',
    soaIsHistoricalEntry: Number(row.soa_is_historical_entry || 0) === 1,
    soaDownpaymentPercentage,
    soaDownpaymentInputMode,
    soaDownpaymentAmount: soaDownpaymentInputMode === 'amount' ? soaDpTarget : null,
    soaDownpaymentTerms,
    soaDpTarget,
    soaDpDiscountAmount,
    soaDpAfterDiscount,
    soaReservationDpCredit,
    soaRemainingDpPayable,
    soaDpAmountPerTerm,
    soaMonthlyTerms: Number(row.soa_monthly_terms || 0),
    soaAnnualInterestRate: Number(Number(row.soa_interest_rate_overridden || 0) === 1 ? row.soa_annual_interest_rate : annualInterestRate),
    soaListingAnnualInterestRate: annualInterestRate,
    soaInterestRateSource: Number(row.soa_interest_rate_overridden || 0) === 1 ? 'custom' : 'listing',
    soaInterestRateOverridden: Number(row.soa_interest_rate_overridden || 0) === 1,
    soaDpDiscountPercentage,
    soaDpDiscountFixedAmount: row.soa_dp_discount_amount == null ? null : Number(row.soa_dp_discount_amount),
    soaLegalMiscFeeMode: legalMiscFeeMode,
    soaLmfWaivedAmount: Number(row.soa_lmf_waived_amount || 0),
    soaLmfWaiverReason: row.soa_lmf_waiver_reason || '',
    soaLmfWaiverReference: row.soa_lmf_waiver_reference || '',
    soaLmfWaivedAt: row.soa_lmf_waived_at ? formatDateTime(row.soa_lmf_waived_at) : '-',
    soaPenaltyRatePercent: Number(row.soa_penalty_rate_percent || 0),
    soaPenaltyGraceDays: Number(row.soa_penalty_grace_days || 0),
    soaPenaltyEffectiveFrom: row.soa_penalty_effective_from ? plainDate(row.soa_penalty_effective_from) : '',
    soaPenaltyCalculationMethod: row.soa_penalty_calculation_method || (Number(row.soa_penalty_rate_percent || 0) > 0 ? 'monthly_started' : 'none'),
    buyer_name: row.buyer_full_name || '-',
    spouse_co_owner: row.second_buyer_full_name || '-',
    email: row.buyer_email || '-',
    contact_no: row.buyer_contact_number || '-',
    address: row.buyer_present_address || '-',
    assigned_user: row.assigned_user_name || row.seller_name || '-',
    due_day: row.first_due_date ? plainDate(row.first_due_date) : row.soa_first_due_date ? plainDate(row.soa_first_due_date) : '-',
    first_due_date: row.first_due_date ? plainDate(row.first_due_date) : row.soa_first_due_date ? plainDate(row.soa_first_due_date) : '-',
    total_paid: money(totalPaid),
    totalPaid,
    balance: money(balance),
    balanceAmount: balance,
    payment_status: paymentCount === 0 ? 'Unpaid' : balance <= 0 ? 'Paid' : 'Partial',
    payment_count: String(paymentCount),
    latest_payment_date: row.latest_payment_date ? plainDate(row.latest_payment_date) : '-',
    latest_payment_amount: money(row.latest_payment_amount || 0),
    cancellationRefundType: row.cancellation_refund_type || null,
    cancellationReason: row.cancellation_reason || null,
    cancellationCashCollected: Number(row.cash_collected_at_cancellation || 0),
    cancellationCashCollectedLabel: money(row.cash_collected_at_cancellation || 0),
    refundAmount: Number(row.refund_amount || 0),
    refundAmountLabel: money(row.refund_amount || 0),
    discontinuedAmount: Number(row.discontinued_amount || 0),
    discontinuedAmountLabel: money(row.discontinued_amount || 0),
    refundDate: row.refund_date ? plainDate(row.refund_date) : '-',
    refundReference: row.refund_reference || '-',
    cancellationSettlementNotes: row.cancellation_settlement_notes || '-',
    releasedCommissionAtCancellation: Number(row.released_commission_amount_at_cancellation || 0),
    releasedCommissionAtCancellationLabel: money(row.released_commission_amount_at_cancellation || 0),
    cancelledAt: row.cancelled_at ? formatDateTime(row.cancelled_at) : '-',
    saleDataArchivedAt: row.sale_data_archived_at ? formatDateTime(row.sale_data_archived_at) : '-',
    hasCancellationSettlement: Boolean(row.cancelled_at),
    seller: row.seller_name || '-',
    seller_role: row.seller_role || '-',
    seller_email: row.seller_email || '-',
    seller_contact_no: row.seller_contact_no || '-',
    seller_tin_no: row.seller_tin_no || '-',
    sellerTinNo: row.seller_tin_no || '-',
    sellerFirstName: row.seller_first_name || '',
    sellerMiddleName: row.seller_middle_name || '',
    sellerLastName: row.seller_last_name || '',
    sellerPrcNo: row.seller_prc_no || '',
    sellerAddress: row.seller_address || '',
    seller_group: row.seller_group_name || '-',
    seller_status: row.seller_status || '-',
    seller_accreditation_date: row.seller_accreditation_date ? plainDate(row.seller_accreditation_date) : '-',
    reports_under: row.reports_under || '-',
    sale_channel_raw: row.sale_channel || '-',
    sale_channel: row.sale_channel === 'external_group'
      ? 'External Network'
      : row.sale_channel === 'distributed'
        ? 'In-House Network'
        : row.sale_channel === 'direct_to_developer'
          ? 'Direct to Developer'
          : row.sale_channel || '-',
    commission_rate: row.commission_rate !== null && row.commission_rate !== undefined ? `${Number(row.commission_rate).toFixed(4)}%` : '-',
    commission_amount: money(row.gross_commission_amount || 0),
    released_amount: money(row.released_amount || 0),
    remaining_commission: money(Math.max(Number(row.gross_commission_amount || 0) - Number(row.released_amount || 0), 0)),
    commission_status: getCommissionStatusLabel(row.commission_status),
    commission_status_raw: row.commission_status || '-',
    total_documents: String(documents.length),
    required_documents: String(requiredDocuments),
    submitted_documents: String(submittedDocuments),
    approved_documents: String(approvedDocuments),
    missing_required: String(missingRequired),
    document_status: missingRequired > 0 ? 'Incomplete' : documents.length ? 'Complete' : 'No checklist',
    created_at: formatDateTime(row.lot_project_listing_created_at),
    updated_at: formatDateTime(row.lot_project_listing_updated_at),
    client_unit_created: formatDateTime(row.lot_project_client_profile_created_at),
    client_unit_updated: formatDateTime(row.lot_project_client_profile_updated_at),
  };
};


const normalizeClientDocumentImageEntries = (fileUrlValue, fileNameValue = '', projectSlug = '') => {
  const fallbackFileName = String(fileNameValue || '').trim();
  const safeProjectSlug = String(projectSlug || '').trim();
  const raw = String(fileUrlValue || '').trim();
  if (!raw) return [];

  const toEntry = (item, index = 0) => {
    if (!item) return null;

    if (typeof item === 'string') {
      const url = item.trim();
      if (!url) return null;
      return {
        url,
        fileName: fallbackFileName || `Document Image ${index + 1}`,
      };
    }

    if (typeof item === 'object') {
      const url = String(item.url || item.secure_url || item.fileUrl || item.file_url || '').trim();
      const fileId = Number(item.fileId || item.file_id || 0) || null;
      const cloudinaryPublicId = String(item.cloudinaryPublicId || item.cloudinary_public_id || '').trim();
      const accessPath = String(
        item.accessPath ||
        item.access_path ||
        (fileId && safeProjectSlug
          ? `/projects/lot-projects/${safeProjectSlug}/document-files/${fileId}/access-url`
          : '')
      ).trim();
      const protectedFile = Boolean(
        item.protected ||
        accessPath ||
        fileId ||
        cloudinaryPublicId ||
        String(item.cloudinaryDeliveryType || item.cloudinary_delivery_type || '').toLowerCase() === 'authenticated'
      );

      // Authenticated Cloudinary files deliberately store no permanent public URL.
      // Keep their file id/status route so the client can request authenticated content without exposing Cloudinary URLs.
      if (!url && !accessPath && !fileId && !cloudinaryPublicId) return null;

      const contentPath = String(
        item.contentPath ||
        item.content_path ||
        (accessPath.endsWith('/access-url') ? accessPath.replace(/\/access-url$/, '/content') : '')
      ).trim();

      return {
        ...item,
        url,
        fileId,
        accessPath,
        contentPath,
        protected: protectedFile,
        cloudinaryPublicId: cloudinaryPublicId || item.cloudinaryPublicId || item.cloudinary_public_id || null,
        fileName: item.fileName || item.file_name || item.originalFilename || item.original_filename || fallbackFileName || `Document Image ${index + 1}`,
      };
    }

    return null;
  };

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(toEntry).filter(Boolean);
    const single = toEntry(parsed, 0);
    return single ? [single] : [];
  } catch {
    return [{ url: raw, fileName: fallbackFileName || 'Document Image 1' }];
  }
};

export const parseClientDocumentImages = (fileUrlValue, fileNameValue = '', projectSlug = '') =>
  normalizeClientDocumentImageEntries(fileUrlValue, fileNameValue, projectSlug);

export const getListingDocuments = async (
  connection,
  lotProjectId,
  listingId,
  clientProfileId,
  projectSlug = '',
  accountId = 0,
  { accountDocumentIds = false } = {}
) => {
  const hasListingDocuments = await tableExists(connection, 'lot_project_listing_documents');
  const hasClientDocuments = await tableExists(connection, 'lot_project_client_documents');
  const selectedAccountId = Number(accountId || 0);
  const selectedProfileId = Number(clientProfileId || 0);

  if (!hasListingDocuments && !hasClientDocuments) return [];

  let rows = [];

  // Buyer documents are account-owned records. When an account is selected,
  // never fall back to another buyer on the same listing.
  if (hasClientDocuments && (selectedAccountId || selectedProfileId)) {
    const hasAccountColumn = await columnExists(connection, 'lot_project_client_documents', 'lot_project_account_id');
    if (selectedAccountId && !hasAccountColumn) {
      throw Object.assign(new Error('Buyer-account document migration is incomplete.'), { statusCode: 500 });
    }

    const accountPredicate = selectedAccountId
      ? 'cd.lot_project_account_id = ?'
      : 'cd.lot_project_client_profile_id = ?';
    const accountValue = selectedAccountId || selectedProfileId;

    const [accountRows] = await connection.query(
      `
        SELECT
          ${accountDocumentIds ? 'cd.lot_project_client_document_id' : 'COALESCE(lpd.lot_project_listing_document_id, cd.lot_project_client_document_id)'} AS lot_project_listing_document_id,
          cd.document_id,
          COALESCE(lpd.lot_project_listing_document_is_required, 1) AS lot_project_listing_document_is_required,
          COALESCE(lpd.lot_project_listing_document_responsible_party, d.document_responsible_party, 'client') AS lot_project_listing_document_responsible_party,
          d.document_name,
          d.document_code,
          d.document_description,
          d.document_status AS library_document_status,
          cd.lot_project_client_document_file_name,
          cd.lot_project_client_document_file_url,
          cd.lot_project_client_document_status
        FROM lot_project_client_documents cd
        INNER JOIN documents d
          ON d.document_id = cd.document_id
        LEFT JOIN lot_project_listing_documents lpd
          ON lpd.lot_project_id = cd.lot_project_id
         AND lpd.lot_project_listing_id = cd.lot_project_listing_id
         AND lpd.document_id = cd.document_id
        WHERE cd.lot_project_id = ?
          AND cd.lot_project_listing_id = ?
          AND ${accountPredicate}
        ORDER BY COALESCE(lpd.lot_project_listing_document_is_required, 1) DESC, d.document_name ASC
      `,
      [lotProjectId, listingId, accountValue]
    );
    rows = accountRows;
  } else if (hasListingDocuments) {
    const [listingRows] = await connection.query(
      `
        SELECT
          lpd.lot_project_listing_document_id,
          lpd.document_id,
          lpd.lot_project_listing_document_is_required,
          lpd.lot_project_listing_document_responsible_party,
          d.document_name,
          d.document_code,
          d.document_description,
          d.document_status AS library_document_status,
          NULL AS lot_project_client_document_file_name,
          NULL AS lot_project_client_document_file_url,
          'Missing' AS lot_project_client_document_status
        FROM lot_project_listing_documents lpd
        INNER JOIN documents d ON d.document_id = lpd.document_id
        WHERE lpd.lot_project_id = ?
          AND lpd.lot_project_listing_id = ?
          AND lpd.lot_project_listing_document_status = 'active'
        ORDER BY lpd.lot_project_listing_document_is_required DESC, d.document_name ASC
      `,
      [lotProjectId, listingId]
    );
    rows = listingRows;
  }

  return rows.map((document) => {
    const imageEntries = parseClientDocumentImages(
      document.lot_project_client_document_file_url,
      document.lot_project_client_document_file_name,
      projectSlug
    );
    const imageUrls = imageEntries.map((image) => image.url).filter(Boolean);

    return {
      id: document.lot_project_listing_document_id,
      document_id: document.document_id,
      name: document.document_name,
      code: document.document_code || null,
      description: document.document_description || 'Document requirement',
      requirement: document.lot_project_listing_document_is_required ? 'Required' : 'Optional',
      responsibleParty: normalizeDocumentResponsibleParty(document.lot_project_listing_document_responsible_party, 'client'),
      responsible_party: normalizeDocumentResponsibleParty(document.lot_project_listing_document_responsible_party, 'client'),
      libraryStatus: document.library_document_status || 'active',
      status: document.lot_project_client_document_status || 'Missing',
      fileName: document.lot_project_client_document_file_name || (imageEntries.length ? `${imageEntries.length} file(s)` : '-'),
      fileUrl: imageUrls[0] || '',
      images: imageUrls,
      imageEntries,
      imageCount: imageEntries.length,
    };
  });
};

export const roundMoneyValue = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
export const getDownpaymentDiscountTotal = (downpaymentTarget, percentage, exactAmount) => (
  exactAmount == null
    ? roundMoneyValue(downpaymentTarget * (percentage / 100))
    : roundMoneyValue(Math.min(Math.max(Number(exactAmount), 0), downpaymentTarget))
);

export const normalizeDateInput = (value) => {
  if (!value || value === '-') return todayDateOnly();

  if (typeof value === 'string') {
    const clean = value.trim();
    const isoMatch = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

    const slashMatch = clean.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (slashMatch) {
      const [, dd, mm, yyyy] = slashMatch;
      return `${yyyy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
  }

  return new Date(value).toISOString().slice(0, 10);
};

export const addMonthsToDate = (value, months = 0) => {
  const [y, m, d] = normalizeDateInput(value).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const originalDay = date.getUTCDate();

  date.setUTCMonth(date.getUTCMonth() + Number(months || 0));

  if (date.getUTCDate() !== originalDay) {
    date.setUTCDate(0);
  }

  return date.toISOString().slice(0, 10);
};

export const getOrdinalLabel = (number) => {
  const value = Number(number || 0);
  const lastTwo = value % 100;

  if (lastTwo >= 11 && lastTwo <= 13) return `${value}th`;

  const last = value % 10;
  if (last === 1) return `${value}st`;
  if (last === 2) return `${value}nd`;
  if (last === 3) return `${value}rd`;
  return `${value}th`;
};

export const getScheduleTotalDue = (row = {}) => {
  const penalty = Number(row.penalty ?? row.penaltyAmount ?? row.penalty_amount ?? 0);
  const dueAmount = Number(row.dueAmount ?? row.due_amount ?? 0);
  const discountAmount = Number(row.discountAmount ?? row.discount_amount ?? 0);
  const interest = Number(row.interest ?? row.interestAmount ?? row.interest_amount ?? 0);
  const hasPrincipalBreakdown =
    row.scheduleType === 'monthly' &&
    (
      row.principalAmount !== undefined ||
      row.principal_amount !== undefined ||
      row.monthlyAmortizationAmount !== undefined ||
      row.monthly_amortization_amount !== undefined
    );

  return roundMoneyValue(Math.max(dueAmount - discountAmount, 0) + (hasPrincipalBreakdown ? 0 : interest) + penalty);
};

const isStoredDownpaymentRow = (row = {}) => {
  const description = String(row.description || '').toLowerCase();
  return description.includes('downpayment') || description.includes('down payment');
};

const getDownpaymentDiscountRate = (clientProfile = {}) => Number(clientProfile.soa_dp_discount_percentage || 0);

const getDownpaymentRowOrdinal = (row = {}) => {
  const match = String(row.description || '').trim().match(/^(\d+)/);
  return match ? Number(match[1]) : 1;
};

const getExpectedDownpaymentRowAmounts = (row = {}, clientProfile = {}) => {
  const tcp = Number(
    clientProfile.soa_selected_tcp ||
      clientProfile.selectedTcp ||
      clientProfile.lot_project_listing_tcp ||
      clientProfile.tcp ||
      clientProfile.total_contract_price ||
      0
  );
  const legalMiscFeeMode = String(
    clientProfile.soa_legal_misc_fee_mode || clientProfile.legalMiscFeeMode || 'include_in_monthly'
  ) === 'separate_soa_row'
    ? 'separate_soa_row'
    : 'include_in_monthly';
  const legalMiscFeeAmount = Number(
    clientProfile.soa_selected_lmf_amount ??
      clientProfile.soa_legal_misc_fee_amount ??
      clientProfile.lot_project_listing_lmf_amount ??
      0
  );
  const principalTcp = roundMoneyValue(
    legalMiscFeeMode === 'separate_soa_row'
      ? Math.max(tcp - legalMiscFeeAmount, 0)
      : tcp
  );
  const downpaymentPercentage = Number(clientProfile.soa_downpayment_percentage || 0);
  const downpaymentInputMode = String(clientProfile.soa_downpayment_input_mode || 'percentage') === 'amount'
    ? 'amount'
    : 'percentage';
  const savedDownpaymentAmount = roundMoneyValue(Number(clientProfile.soa_downpayment_amount || 0));
  const dpDiscountPercentage = Number(clientProfile.soa_dp_discount_percentage || 0);
  const downpaymentTerms = Math.max(Number(clientProfile.soa_downpayment_terms || 0), 1);

  if (
    principalTcp <= 0 ||
    (downpaymentInputMode === 'amount' ? savedDownpaymentAmount <= 0 : downpaymentPercentage <= 0)
  ) {
    return { grossAmount: 0, discountAmount: 0, cashAmount: 0 };
  }

  const targetTotal = downpaymentInputMode === 'amount'
    ? roundMoneyValue(Math.min(savedDownpaymentAmount, principalTcp))
    : roundMoneyValue(principalTcp * (downpaymentPercentage / 100));
  const discountTotal = getDownpaymentDiscountTotal(targetTotal, dpDiscountPercentage, clientProfile.soa_dp_discount_amount);
  const discountedTarget = roundMoneyValue(Math.max(targetTotal - discountTotal, 0));
  const reservationFee = roundMoneyValue(
    clientProfile.soa_reservation_fee ?? clientProfile.reservationFee ?? clientProfile.lot_project_listing_reservation_fee ?? 0
  );
  const reservationApplied = Number(
    clientProfile.soa_reservation_fee_applied_to_downpayment ??
      clientProfile.reservationFeeAppliedToDownpayment ??
      0
  ) === 1;
  const reservationCredit = reservationApplied
    ? roundMoneyValue(Math.min(reservationFee, discountedTarget))
    : 0;
  const grossTotal = roundMoneyValue(Math.max(targetTotal - reservationCredit, 0));
  const cashTotal = roundMoneyValue(Math.max(discountedTarget - reservationCredit, 0));
  const baseGross = roundMoneyValue(grossTotal / downpaymentTerms);
  const baseDiscount = roundMoneyValue(discountTotal / downpaymentTerms);
  const baseCash = roundMoneyValue(cashTotal / downpaymentTerms);
  const rowIndex = Math.min(Math.max(getDownpaymentRowOrdinal(row), 1), downpaymentTerms);
  const isLast = downpaymentTerms === 1 || rowIndex === downpaymentTerms;

  return {
    grossAmount: isLast
      ? roundMoneyValue(grossTotal - (baseGross * (downpaymentTerms - 1)))
      : baseGross,
    discountAmount: isLast
      ? roundMoneyValue(discountTotal - (baseDiscount * (downpaymentTerms - 1)))
      : baseDiscount,
    cashAmount: isLast
      ? roundMoneyValue(cashTotal - (baseCash * (downpaymentTerms - 1)))
      : baseCash,
  };
};

export const getStoredRowDiscountInfo = (row = {}, clientProfile = {}) => {
  if (!isStoredDownpaymentRow(row)) {
    return {
      discountAmount: 0,
      discountAlreadyAppliedToDueAmount: false,
      cashDueAmount: roundMoneyValue(Number(row.due_amount || 0) + Number(row.penalty_amount || 0)),
    };
  }

  const dueAmount = roundMoneyValue(Number(row.due_amount || 0));
  const penaltyAmount = roundMoneyValue(Number(row.penalty_amount || 0));
  const rate = getDownpaymentDiscountRate(clientProfile);
  const fixedDiscount = clientProfile.soa_dp_discount_amount != null;

  if (dueAmount <= 0 || (!fixedDiscount && rate <= 0)) {
    return {
      discountAmount: 0,
      discountAlreadyAppliedToDueAmount: false,
      cashDueAmount: roundMoneyValue(dueAmount + penaltyAmount),
    };
  }

  const explicitDiscount = Number(row.discount_amount ?? row.discountAmount ?? 0);
  if (explicitDiscount > 0) {
    return {
      discountAmount: roundMoneyValue(explicitDiscount),
      discountAlreadyAppliedToDueAmount: false,
      cashDueAmount: roundMoneyValue(Math.max(dueAmount - explicitDiscount, 0) + penaltyAmount),
    };
  }

  const expectedAmounts = getExpectedDownpaymentRowAmounts(row, clientProfile);
  const expectedGross = expectedAmounts.grossAmount;
  const expectedDiscount = expectedAmounts.discountAmount;
  const expectedNet = expectedAmounts.cashAmount;
  const looksStoredNet = expectedNet > 0 && Math.abs(dueAmount - expectedNet) <= 0.05;

  if (looksStoredNet) {
    return {
      discountAmount: expectedDiscount,
      discountAlreadyAppliedToDueAmount: true,
      cashDueAmount: roundMoneyValue(dueAmount + penaltyAmount),
    };
  }

  const fallbackDiscount = fixedDiscount || expectedDiscount > 0
    ? expectedDiscount
    : roundMoneyValue(dueAmount * (rate / 100));

  return {
    discountAmount: fallbackDiscount,
    discountAlreadyAppliedToDueAmount: false,
    cashDueAmount: roundMoneyValue(Math.max(dueAmount - fallbackDiscount, 0) + penaltyAmount),
  };
};

export const getStoredRowDiscountAmount = (row = {}, clientProfile = {}) =>
  getStoredRowDiscountInfo(row, clientProfile).discountAmount;

export const getStoredRowTotalDue = (row = {}, clientProfile = {}) =>
  getStoredRowDiscountInfo(row, clientProfile).cashDueAmount;

// Full Payment must clear every unpaid SOA row after the penalty cache has
// been refreshed for the selected payment date.
export const getRemainingUnpaidScheduleBalance = (rows = [], clientProfile = {}) =>
  roundMoneyValue(
    rows.reduce((sum, row) => {
      if (String(row.schedule_status || row.status || '').toLowerCase() === 'cancelled') return sum;
      const totalDue = getStoredRowTotalDue(row, clientProfile);
      const amountPaid = Number(row.amount_paid ?? row.amountPaid ?? 0);
      return sum + Math.max(totalDue - amountPaid, 0);
    }, 0)
  );


const dateOnlyToUtcMs = (value) => {
  const clean = plainDate(value);
  if (!clean || clean === '-') return null;
  const [year, month, day] = clean.split('-').map(Number);
  if (!year || !month || !day) return null;
  return Date.UTC(year, month - 1, day);
};

const addCalendarDays = (value, days = 0) => {
  const utcMs = dateOnlyToUtcMs(value);
  if (utcMs === null) return null;
  return new Date(utcMs + (Number(days || 0) * 86400000)).toISOString().slice(0, 10);
};

const calendarDayDiff = (fromValue, toValue) => {
  const fromMs = dateOnlyToUtcMs(fromValue);
  const toMs = dateOnlyToUtcMs(toValue);
  if (fromMs === null || toMs === null) return 0;
  return Math.max(Math.round((toMs - fromMs) / 86400000), 0);
};

const isPenaltyReliefActive = (relief = {}) =>
  !['cancelled'].includes(String(relief.status || '').toLowerCase());

const getPenaltyBaseDueAmount = (row = {}, clientProfile = {}) => {
  const storedPenalty = Number(row.penalty_amount || 0);
  const cashDue = Number(getStoredRowDiscountInfo(row, clientProfile).cashDueAmount || 0);
  return roundMoneyValue(Math.max(cashDue - storedPenalty, 0));
};

const getPenaltyEligibleSchedule = (row = {}) => {
  const type = getStoredScheduleType(row);
  if (['reservation', 'legal_misc', 'balloon'].includes(type)) return false;
  return String(row.schedule_status || '').toLowerCase() !== 'cancelled';
};

const mapPenaltyReliefRow = (row = {}) => ({
  id: Number(row.penalty_relief_id || 0),
  penaltyReliefId: Number(row.penalty_relief_id || 0),
  scheduleId: Number(row.lot_project_payment_schedule_id || 0),
  paymentId: row.lot_project_payment_id ? Number(row.lot_project_payment_id) : null,
  reliefType: row.relief_type,
  promisedPaymentDate: plainDate(row.promised_payment_date),
  effectiveDate: plainDate(row.effective_date || row.created_at),
  reliefAmount: roundMoneyValue(row.relief_amount || 0),
  restoresPenaltyReliefId: row.restores_penalty_relief_id ? Number(row.restores_penalty_relief_id) : null,
  status: row.status || 'active',
  reason: row.reason || '',
  internalNotes: row.internal_notes || '',
  approvedByUserId: row.approved_by_user_id ? Number(row.approved_by_user_id) : null,
  approvedByName: row.approved_by_name || '-',
  createdAt: formatDateTime(row.created_at),
  rawCreatedAt: row.created_at,
});

const getEffectiveExtensionState = ({ reliefs = [], allocations = [], baseDue = 0, asOfDate }) => {
  const extensions = reliefs
    .filter((relief) => relief.relief_type === 'penalty_free_extension' && isPenaltyReliefActive(relief))
    .sort((a, b) => Number(b.penalty_relief_id || 0) - Number(a.penalty_relief_id || 0));
  const extension = extensions[0];
  if (!extension?.promised_payment_date) return null;

  const promisedDate = plainDate(extension.promised_payment_date);
  const grantedAt = plainDate(extension.created_at || asOfDate);
  const paidByPromise = roundMoneyValue(
    allocations
      .filter((allocation) => plainDate(allocation.payment_date) <= promisedDate)
      .reduce((sum, allocation) => sum + Number(allocation.applied_amount || 0), 0)
  );
  const honored = paidByPromise + 0.009 >= baseDue;
  const currentDate = plainDate(asOfDate);
  const status = honored
    ? 'honored'
    : currentDate <= promisedDate
      ? 'active'
      : paidByPromise > 0
        ? 'partially_honored'
        : 'broken';

  return {
    id: Number(extension.penalty_relief_id),
    penaltyReliefId: Number(extension.penalty_relief_id),
    promisedPaymentDate: promisedDate,
    grantedAt,
    status,
    reason: extension.reason || '',
    internalNotes: extension.internal_notes || '',
    approvedByName: extension.approved_by_name || '-',
    paidByPromise,
    suppressPenalty: status === 'active' || status === 'honored',
  };
};

export const calculateScheduleDailyPenalty = ({
  row = {},
  clientProfile = {},
  allocations = [],
  reliefs = [],
  asOfDate = todayDateOnly(),
  onPaymentAllocation = null,
} = {}) => {
  const method = String(clientProfile.soa_penalty_calculation_method || 'none').toLowerCase();
  const ratePercent = Number(clientProfile.soa_penalty_rate_percent || 0);
  const graceDays = Math.max(Number(clientProfile.soa_penalty_grace_days || 0), 0);
  const baseDue = getPenaltyBaseDueAmount(row, clientProfile);
  const cleanAsOfDate = plainDate(asOfDate);
  const dueBasedPenaltyStartDate = row.due_date ? addCalendarDays(row.due_date, graceDays + 1) : null;
  const penaltyEffectiveFrom = plainDate(clientProfile.soa_penalty_effective_from, null);
  const penaltyStartDate = dueBasedPenaltyStartDate && penaltyEffectiveFrom
    ? [dueBasedPenaltyStartDate, penaltyEffectiveFrom].sort().at(-1)
    : dueBasedPenaltyStartDate || penaltyEffectiveFrom;
  const sortedAllocations = [...allocations]
    .filter((allocation) =>
      allocation.payment_date &&
      Number(allocation.applied_amount || 0) > 0 &&
      plainDate(allocation.payment_date) <= cleanAsOfDate
    )
    .sort((a, b) => {
      const dateCompare = plainDate(a.payment_date).localeCompare(plainDate(b.payment_date));
      if (dateCompare !== 0) return dateCompare;
      return Number(a.lot_project_payment_id || 0) - Number(b.lot_project_payment_id || 0);
    });
  const effectiveReliefs = [...reliefs].filter((relief) => {
    const reliefDate = plainDate(relief.effective_date || relief.created_at, null);
    return !reliefDate || reliefDate <= cleanAsOfDate;
  });
  const activeExtension = getEffectiveExtensionState({
    reliefs: effectiveReliefs,
    allocations: sortedAllocations,
    baseDue,
    asOfDate: cleanAsOfDate,
  });
  const mappedReliefs = effectiveReliefs.map((relief) => {
    const mapped = mapPenaltyReliefRow(relief);
    if (relief.relief_type === 'penalty_free_extension') {
      const extensionState = getEffectiveExtensionState({
        reliefs: [relief],
        allocations: sortedAllocations,
        baseDue,
        asOfDate: cleanAsOfDate,
      });
      if (extensionState) {
        return {
          ...mapped,
          status: extensionState.status,
          grantedAt: extensionState.grantedAt,
        };
      }
    }
    return mapped;
  });

  const totalApplied = roundMoneyValue(
    sortedAllocations.reduce((sum, item) => sum + Number(item.applied_amount || 0), 0)
  );

  if (!getPenaltyEligibleSchedule(row) || baseDue <= 0 || method === 'none' || ratePercent <= 0) {
    if (onPaymentAllocation) sortedAllocations.forEach(allocation => onPaymentAllocation(allocation, 0));
    return {
      scheduleId: Number(row.lot_project_payment_schedule_id || 0),
      method,
      ratePercent,
      graceDays,
      penaltyEffectiveFrom,
      baseDueAmount: baseDue,
      unpaidBaseAmount: roundMoneyValue(Math.max(baseDue - totalApplied, 0)),
      calculatedPenaltyAmount: 0,
      waivedPenaltyAmount: 0,
      penaltyAmount: 0,
      paidPenaltyAmount: 0,
      outstandingPenaltyAmount: 0,
      penaltyStartDate,
      penaltyCalculatedThrough: cleanAsOfDate,
      penaltyDays: 0,
      reliefs: mappedReliefs,
      activeExtension,
      canGrantExtension: false,
      canWaivePenalty: false,
    };
  }

  if (method !== 'daily') {
    const correctionIdsRestored = new Set(
      effectiveReliefs
        .filter((relief) => relief.relief_type === 'restoration' && isPenaltyReliefActive(relief))
        .map((relief) => Number(relief.restores_penalty_relief_id || 0))
        .filter(Boolean)
    );
    const hasActiveCorrection = effectiveReliefs.some(
      (relief) => relief.relief_type === 'penalty_correction' &&
        isPenaltyReliefActive(relief) &&
        !correctionIdsRestored.has(Number(relief.penalty_relief_id || 0))
    );
    const calculated = hasActiveCorrection
      ? 0
      : roundMoneyValue(row.calculated_penalty_amount ?? row.penalty_amount ?? 0);
    const waiverIds = new Set(
      effectiveReliefs
        .filter((relief) => ['full_waiver', 'partial_waiver'].includes(relief.relief_type))
        .map((relief) => Number(relief.penalty_relief_id || 0))
    );
    const waiverTotal = roundMoneyValue(
      effectiveReliefs
        .filter((relief) => ['full_waiver', 'partial_waiver'].includes(relief.relief_type) && isPenaltyReliefActive(relief))
        .reduce((sum, relief) => sum + Number(relief.relief_amount || 0), 0)
    );
    const restoredTotal = roundMoneyValue(
      effectiveReliefs
        .filter((relief) => relief.relief_type === 'restoration' &&
          isPenaltyReliefActive(relief) &&
          waiverIds.has(Number(relief.restores_penalty_relief_id || 0)))
        .reduce((sum, relief) => sum + Number(relief.relief_amount || 0), 0)
    );
    const waived = roundMoneyValue(Math.min(Math.max(waiverTotal - restoredTotal, 0), calculated));
    const penaltyAmount = roundMoneyValue(Math.max(calculated - waived, 0));
    const paidPenalty = roundMoneyValue(Math.min(Number(row.paid_penalty_amount || 0), penaltyAmount));
    if (onPaymentAllocation) {
      let remainingPenalty = paidPenalty;
      for (const allocation of sortedAllocations) {
        const paid = Math.min(remainingPenalty, Number(allocation.applied_amount));
        remainingPenalty = roundMoneyValue(remainingPenalty - paid);
        onPaymentAllocation(allocation, paid);
      }
    }

    return {
      scheduleId: Number(row.lot_project_payment_schedule_id || 0),
      method,
      ratePercent,
      graceDays,
      penaltyEffectiveFrom,
      baseDueAmount: baseDue,
      unpaidBaseAmount: roundMoneyValue(Math.max(baseDue - Math.max(totalApplied - paidPenalty, 0), 0)),
      calculatedPenaltyAmount: calculated,
      waivedPenaltyAmount: waived,
      penaltyAmount,
      paidPenaltyAmount: paidPenalty,
      outstandingPenaltyAmount: roundMoneyValue(Math.max(penaltyAmount - paidPenalty, 0)),
      penaltyStartDate,
      penaltyCalculatedThrough: cleanAsOfDate,
      penaltyDays: 0,
      reliefs: mappedReliefs,
      activeExtension,
      canGrantExtension: false,
      canWaivePenalty: penaltyAmount - paidPenalty > 0.009,
    };
  }

  if (!penaltyStartDate) {
    if (onPaymentAllocation) sortedAllocations.forEach(allocation => onPaymentAllocation(allocation, 0));
    return {
      scheduleId: Number(row.lot_project_payment_schedule_id || 0),
      method,
      ratePercent,
      graceDays,
      penaltyEffectiveFrom,
      baseDueAmount: baseDue,
      unpaidBaseAmount: roundMoneyValue(Math.max(baseDue - totalApplied, 0)),
      calculatedPenaltyAmount: 0,
      waivedPenaltyAmount: 0,
      penaltyAmount: 0,
      paidPenaltyAmount: 0,
      outstandingPenaltyAmount: 0,
      penaltyStartDate,
      penaltyCalculatedThrough: cleanAsOfDate,
      penaltyDays: 0,
      reliefs: mappedReliefs,
      activeExtension,
      canGrantExtension: false,
      canWaivePenalty: false,
    };
  }

  const reliefById = new Map(
    effectiveReliefs.map((relief) => [Number(relief.penalty_relief_id || 0), relief])
  );
  const restoredCorrectionIds = new Set(
    effectiveReliefs
      .filter((relief) => relief.relief_type === 'restoration' && isPenaltyReliefActive(relief))
      .filter((relief) => reliefById.get(Number(relief.restores_penalty_relief_id || 0))?.relief_type === 'penalty_correction')
      .map((relief) => Number(relief.restores_penalty_relief_id || 0))
  );

  const reliefEvents = effectiveReliefs
    .filter(isPenaltyReliefActive)
    .filter((relief) => {
      if (['full_waiver', 'partial_waiver'].includes(relief.relief_type)) return true;
      if (relief.relief_type === 'penalty_correction') {
        return !restoredCorrectionIds.has(Number(relief.penalty_relief_id || 0));
      }
      if (relief.relief_type === 'restoration') {
        const target = reliefById.get(Number(relief.restores_penalty_relief_id || 0));
        return ['full_waiver', 'partial_waiver'].includes(target?.relief_type);
      }
      return false;
    })
    .map((relief) => ({
      kind: 'relief',
      date: plainDate(relief.effective_date || relief.created_at || cleanAsOfDate),
      relief,
    }));
  const paymentEvents = sortedAllocations.map((allocation) => ({
    kind: 'payment',
    date: plainDate(allocation.payment_date),
    allocation,
  }));
  const events = [...reliefEvents, ...paymentEvents]
    .filter((event) => event.date && event.date !== '-')
    .sort((a, b) => {
      const dateCompare = a.date.localeCompare(b.date);
      if (dateCompare !== 0) return dateCompare;
      if (a.kind !== b.kind) return a.kind === 'relief' ? -1 : 1;
      return Number(a.relief?.penalty_relief_id || a.allocation?.lot_project_payment_id || 0) -
        Number(b.relief?.penalty_relief_id || b.allocation?.lot_project_payment_id || 0);
    });

  let currentBase = baseDue;
  let calculatedPenalty = 0;
  let chargeablePenaltyDays = 0;
  let waiverBalance = 0;
  let paidPenalty = 0;
  let cursorDate = penaltyStartDate;
  const dailyRate = ratePercent / 100;
  const suppressionStart = activeExtension?.suppressPenalty
    ? [penaltyStartDate, activeExtension.grantedAt].sort().at(-1)
    : null;
  const suppressionEndExclusive = activeExtension?.suppressPenalty
    ? addCalendarDays(activeExtension.promisedPaymentDate, 1)
    : null;

  const countChargeableDays = (fromDate, toDateExclusive) => {
    const totalDays = calendarDayDiff(fromDate, toDateExclusive);
    if (!suppressionStart || !suppressionEndExclusive || totalDays <= 0) return totalDays;

    const overlapStart = fromDate > suppressionStart ? fromDate : suppressionStart;
    const overlapEnd = toDateExclusive < suppressionEndExclusive ? toDateExclusive : suppressionEndExclusive;
    const suppressedDays = overlapEnd > overlapStart
      ? calendarDayDiff(overlapStart, overlapEnd)
      : 0;
    return Math.max(totalDays - suppressedDays, 0);
  };

  const accrueUntilExclusive = (eventDate) => {
    if (!cursorDate || currentBase <= 0 || eventDate <= cursorDate) return;
    const days = countChargeableDays(cursorDate, eventDate);
    if (days > 0) {
      chargeablePenaltyDays += days;
      calculatedPenalty = roundMoneyValue(calculatedPenalty + (currentBase * dailyRate * days));
    }
    cursorDate = eventDate;
  };

  for (const event of events) {
    if (event.date > cleanAsOfDate) break;

    if (event.date >= penaltyStartDate) {
      // The due-day penalty must remain part of the row even when the buyer
      // pays on that date. Accrue through the payment day, then allocate the
      // payment between penalty and principal/interest.
      const accrualEnd = event.kind === 'payment'
        ? addCalendarDays(event.date, 1)
        : event.date;
      accrueUntilExclusive(accrualEnd);
    }

    if (event.kind === 'relief') {
      const amount = Number(event.relief.relief_amount || 0);
      if (event.relief.relief_type === 'restoration') {
        waiverBalance = roundMoneyValue(Math.max(waiverBalance - amount, 0));
      } else if (event.relief.relief_type === 'penalty_correction') {
        currentBase = roundMoneyValue(Math.max(currentBase - paidPenalty, 0));
        calculatedPenalty = 0;
        waiverBalance = 0;
        paidPenalty = 0;
        cursorDate = addCalendarDays(event.date, 1);
      } else {
        waiverBalance = roundMoneyValue(waiverBalance + amount);
      }
      continue;
    }

    let paymentAmount = roundMoneyValue(event.allocation.applied_amount || 0);
    const outstandingPenalty = roundMoneyValue(
      Math.max(calculatedPenalty - waiverBalance - paidPenalty, 0)
    );
    const penaltyPayment = roundMoneyValue(Math.min(paymentAmount, outstandingPenalty));
    onPaymentAllocation?.(event.allocation, penaltyPayment);
    paidPenalty = roundMoneyValue(paidPenalty + penaltyPayment);
    paymentAmount = roundMoneyValue(Math.max(paymentAmount - penaltyPayment, 0));
    currentBase = roundMoneyValue(Math.max(currentBase - paymentAmount, 0));

    if (event.date < penaltyStartDate) {
      cursorDate = penaltyStartDate;
    } else if (!cursorDate || event.date > cursorDate) {
      cursorDate = event.date;
    }
  }

  if (cleanAsOfDate >= penaltyStartDate && currentBase > 0) {
    accrueUntilExclusive(addCalendarDays(cleanAsOfDate, 1));
  }

  const waivedPenalty = roundMoneyValue(Math.min(waiverBalance, calculatedPenalty));
  const penaltyAmount = roundMoneyValue(Math.max(calculatedPenalty - waivedPenalty, 0));
  paidPenalty = roundMoneyValue(Math.min(paidPenalty, penaltyAmount));
  const outstandingPenalty = roundMoneyValue(Math.max(penaltyAmount - paidPenalty, 0));
  const hasCurrentActiveExtension = activeExtension?.status === 'active';

  return {
    scheduleId: Number(row.lot_project_payment_schedule_id || 0),
    method,
    ratePercent,
    graceDays,
    penaltyEffectiveFrom,
    baseDueAmount: baseDue,
    unpaidBaseAmount: currentBase,
    calculatedPenaltyAmount: calculatedPenalty,
    waivedPenaltyAmount: waivedPenalty,
    penaltyAmount,
    paidPenaltyAmount: paidPenalty,
    outstandingPenaltyAmount: outstandingPenalty,
    penaltyStartDate,
    penaltyCalculatedThrough: cleanAsOfDate,
    penaltyDays: chargeablePenaltyDays,
    reliefs: mappedReliefs,
    activeExtension,
    canGrantExtension:
      currentBase > 0.009 &&
      !hasCurrentActiveExtension &&
      Boolean(row.due_date) &&
      cleanAsOfDate >= plainDate(row.due_date),
    canWaivePenalty: outstandingPenalty > 0.009,
  };
};

export const getListingPenaltySnapshots = async (
  connection,
  lotProjectId,
  listingId,
  clientProfile = {},
  scheduleRows = [],
  asOfDate = todayDateOnly(),
  { excludePaymentId = 0, excludePenaltyReliefId = 0, clientProfilesBySchedule = null, onPaymentAllocation = null } = {}
) => {
  if (!scheduleRows.length) return new Map();

  const scheduleIds = scheduleRows
    .map((row) => Number(row.lot_project_payment_schedule_id || 0))
    .filter(Boolean);
  if (!scheduleIds.length) return new Map();

  const placeholders = scheduleIds.map(() => '?').join(', ');
  let allocations = [];
  if (await tableExists(connection, 'lot_project_payment_allocations')) {
    const [allocationRows] = await connection.query(
      `
        SELECT
          pa.lot_project_payment_schedule_id,
          pa.applied_amount,
          p.lot_project_payment_id,
          p.lot_project_payment_type,
          p.lot_project_payment_date AS payment_date
        FROM lot_project_payment_allocations pa
        INNER JOIN lot_project_payments p
          ON p.lot_project_payment_id = pa.lot_project_payment_id
        WHERE pa.lot_project_payment_schedule_id IN (${placeholders})
          AND p.lot_project_payment_status = 'Verified'
          AND (? = 0 OR p.lot_project_payment_id <> ?)
        ORDER BY p.lot_project_payment_date ASC, p.lot_project_payment_id ASC
      `,
      [...scheduleIds, Number(excludePaymentId || 0), Number(excludePaymentId || 0)]
    );
    allocations = allocationRows;
  }

  let reliefRows = [];
  if (await tableExists(connection, 'lot_project_penalty_reliefs')) {
    const [rows] = await connection.query(
      `
        SELECT
          pr.*,
          TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)) AS approved_by_name
        FROM lot_project_penalty_reliefs pr
        LEFT JOIN users u ON u.id = pr.approved_by_user_id
        WHERE pr.lot_project_id = ?
          AND (? IS NULL OR pr.lot_project_listing_id = ?)
          AND pr.lot_project_payment_schedule_id IN (${placeholders})
          AND (? = 0 OR pr.penalty_relief_id <> ?)
        ORDER BY pr.created_at ASC, pr.penalty_relief_id ASC
      `,
      [lotProjectId, listingId, listingId, ...scheduleIds, Number(excludePenaltyReliefId || 0), Number(excludePenaltyReliefId || 0)]
    );
    reliefRows = rows;
  }

  // Settlement penalty adjustments are dated reliefs, never cash. Keeping them
  // with the payment makes editing or voiding the receipt reverse them too.
  if (await columnExists(connection, 'lot_project_payments', 'lot_project_payment_settlement_json')) {
    const [settlements] = await connection.query(
      `SELECT lot_project_payment_id, lot_project_payment_date, lot_project_payment_settlement_json
       FROM lot_project_payments WHERE lot_project_id = ? AND (? IS NULL OR lot_project_listing_id = ?)
         AND (? IS NULL OR lot_project_client_profile_id = ?) AND lot_project_payment_status = 'Verified'
         AND lot_project_payment_settlement_json IS NOT NULL
         AND (? = 0 OR lot_project_payment_id <> ?)`,
      [lotProjectId, listingId, listingId, clientProfile.lot_project_client_profile_id ?? null,
        clientProfile.lot_project_client_profile_id ?? null, Number(excludePaymentId || 0), Number(excludePaymentId || 0)]
    );
    for (const payment of settlements) {
      const settlement = readFullPaymentSettlement(payment.lot_project_payment_settlement_json);
      for (const row of settlement.rows) {
        if (row.penaltyAdjustment <= 0) continue;
        reliefRows.push({
          penalty_relief_id: -Number(payment.lot_project_payment_id),
          lot_project_payment_schedule_id: row.scheduleId, relief_type: 'partial_waiver',
          relief_amount: row.penaltyAdjustment, effective_date: payment.lot_project_payment_date,
          created_at: payment.lot_project_payment_date, status: 'active', reason: settlement.review.reason,
        });
      }
    }
  }

  const allocationsBySchedule = new Map();
  allocations.forEach((allocation) => {
    const key = Number(allocation.lot_project_payment_schedule_id);
    if (!allocationsBySchedule.has(key)) allocationsBySchedule.set(key, []);
    allocationsBySchedule.get(key).push(allocation);
  });

  const reliefsBySchedule = new Map();
  reliefRows.forEach((relief) => {
    const key = Number(relief.lot_project_payment_schedule_id);
    if (!reliefsBySchedule.has(key)) reliefsBySchedule.set(key, []);
    reliefsBySchedule.get(key).push(relief);
  });

  const snapshots = new Map();
  scheduleRows.forEach((row) => {
    const scheduleId = Number(row.lot_project_payment_schedule_id || 0);
    snapshots.set(scheduleId, calculateScheduleDailyPenalty({
      row,
      clientProfile: clientProfilesBySchedule?.get(scheduleId) ?? clientProfile,
      allocations: allocationsBySchedule.get(scheduleId) || [],
      reliefs: reliefsBySchedule.get(scheduleId) || [],
      asOfDate,
      onPaymentAllocation: onPaymentAllocation ? (allocation, penalty) => onPaymentAllocation(row, allocation, penalty) : null,
    }));
  });

  return snapshots;
};

export const refreshListingPenaltyCache = async (
  connection,
  listing,
  asOfDate = todayDateOnly()
) => {
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return new Map();

  const [profileRows] = await connection.query(
    `SELECT * FROM lot_project_client_profiles
      WHERE lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
      ORDER BY (lot_project_client_profile_status = 'active') DESC, lot_project_client_profile_id DESC
      LIMIT 1`,
    [listing.lot_project_listing_id, Number(listing.lot_project_client_profile_id || 0), Number(listing.lot_project_client_profile_id || 0)]
  );
  const clientProfile = { ...(listing || {}), ...(profileRows[0] || {}) };
  const scheduleRows = await getExistingSoaScheduleRows(
    connection,
    listing.lot_project_id,
    listing.lot_project_listing_id,
    Number(clientProfile.lot_project_client_profile_id || 0)
  );
  const snapshots = await getListingPenaltySnapshots(
    connection,
    listing.lot_project_id,
    listing.lot_project_listing_id,
    clientProfile,
    scheduleRows,
    asOfDate
  );

  const hasCalculatedColumn = await columnExists(connection, 'lot_project_payment_schedules', 'calculated_penalty_amount');
  const hasWaivedColumn = await columnExists(connection, 'lot_project_payment_schedules', 'waived_penalty_amount');
  const hasThroughColumn = await columnExists(connection, 'lot_project_payment_schedules', 'penalty_calculated_through');

  for (const row of scheduleRows) {
    const snapshot = snapshots.get(Number(row.lot_project_payment_schedule_id));
    if (!snapshot) continue;

    const setColumns = ['penalty_amount = ?', 'paid_penalty_amount = ?'];
    const params = [snapshot.penaltyAmount, snapshot.paidPenaltyAmount];
    if (hasCalculatedColumn) {
      setColumns.push('calculated_penalty_amount = ?');
      params.push(snapshot.calculatedPenaltyAmount);
    }
    if (hasWaivedColumn) {
      setColumns.push('waived_penalty_amount = ?');
      params.push(snapshot.waivedPenaltyAmount);
    }
    if (hasThroughColumn) {
      setColumns.push('penalty_calculated_through = ?');
      params.push(snapshot.penaltyCalculatedThrough);
    }

    await connection.query(
      `UPDATE lot_project_payment_schedules SET ${setColumns.join(', ')} WHERE lot_project_payment_schedule_id = ?`,
      [...params, row.lot_project_payment_schedule_id]
    );

    if (snapshot.activeExtension && await tableExists(connection, 'lot_project_penalty_reliefs')) {
      await connection.query(
        `
          UPDATE lot_project_penalty_reliefs
          SET status = ?,
              honored_at = CASE WHEN ? = 'honored' THEN COALESCE(honored_at, NOW()) ELSE honored_at END
          WHERE penalty_relief_id = ?
            AND status <> 'cancelled'
        `,
        [snapshot.activeExtension.status, snapshot.activeExtension.status, snapshot.activeExtension.penaltyReliefId]
      );
    }
  }

  return snapshots;
};

/**
 * Refreshes only current sold buyer accounts whose overdue daily-penalty cache
 * has not been calculated through the requested date. This keeps read-heavy
 * screens fast while still making the canonical penalty engine the source of
 * truth whenever a cached schedule is stale.
 */
export const refreshStaleDailyPenaltyCaches = async (
  connection,
  { lotProjectId = 0, asOfDate = todayDateOnly() } = {}
) => {
  const cleanAsOfDate = plainDate(asOfDate, todayDateOnly());

  if (!(await tableExists(connection, 'lot_project_listings'))) {
    return { refreshed: 0, asOfDate: cleanAsOfDate, skipped: 'listings_missing' };
  }
  if (!(await tableExists(connection, 'lot_project_client_profiles'))) {
    return { refreshed: 0, asOfDate: cleanAsOfDate, skipped: 'profiles_missing' };
  }
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) {
    return { refreshed: 0, asOfDate: cleanAsOfDate, skipped: 'schedules_missing' };
  }
  if (!(await columnExists(connection, 'lot_project_client_profiles', 'soa_penalty_calculation_method'))) {
    return { refreshed: 0, asOfDate: cleanAsOfDate, skipped: 'penalty_method_missing' };
  }
  if (!(await columnExists(connection, 'lot_project_payment_schedules', 'penalty_calculated_through'))) {
    return { refreshed: 0, asOfDate: cleanAsOfDate, skipped: 'penalty_cache_column_missing' };
  }

  const hasAccounts = await tableExists(connection, 'lot_project_accounts');
  const hasListingCurrentAccountId = await columnExists(connection, 'lot_project_listings', 'current_account_id');
  const hasScheduleAccountId = await columnExists(connection, 'lot_project_payment_schedules', 'lot_project_account_id');
  const useCurrentAccountScope = hasAccounts && hasListingCurrentAccountId;

  const profileJoin = useCurrentAccountScope
    ? `INNER JOIN lot_project_accounts current_account
        ON current_account.lot_project_account_id = l.current_account_id
      INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = current_account.lot_project_client_profile_id`
    : `INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_listing_id = l.lot_project_listing_id
       AND cp.lot_project_client_profile_status = 'active'`;

  const scheduleAccountScope = useCurrentAccountScope && hasScheduleAccountId
    ? 'AND s.lot_project_account_id = l.current_account_id'
    : 'AND s.lot_project_client_profile_id = cp.lot_project_client_profile_id';

  const projectId = Number(lotProjectId || 0);
  const projectScope = projectId ? 'AND l.lot_project_id = ?' : '';
  const params = [cleanAsOfDate, cleanAsOfDate];
  if (projectId) params.push(projectId);

  const staleListingsSql = `
      SELECT DISTINCT
        l.lot_project_id,
        l.lot_project_listing_id,
        l.lot_project_listing_tcp,
        cp.lot_project_client_profile_id,
        ${useCurrentAccountScope ? 'l.current_account_id' : 'NULL'} AS lot_project_account_id
      FROM lot_project_listings l
      ${profileJoin}
      INNER JOIN lot_project_payment_schedules s
        ON s.lot_project_id = l.lot_project_id
       AND s.lot_project_listing_id = l.lot_project_listing_id
       AND s.lot_project_client_profile_id = cp.lot_project_client_profile_id
      WHERE cp.soa_penalty_calculation_method = 'daily'
        AND cp.soa_penalty_rate_percent > 0
        AND cp.lot_project_client_profile_status = 'active'
        AND l.lot_project_listing_status = 'sold'
        AND s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')
        AND s.due_date IS NOT NULL
        AND s.due_date < ?
        AND (s.penalty_calculated_through IS NULL OR s.penalty_calculated_through < ?)
        ${scheduleAccountScope}
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
        ${projectScope}
    `;
  const [listings] = await connection.query(staleListingsSql, params);

  let refreshed = 0;
  for (const listing of listings) {
    await connection.beginTransaction();
    try {
      const listingId = listing.lot_project_listing_id;
      // Check eligibility again after taking the same listing lock used by payment mutations.
      await connection.query(
        'SELECT lot_project_listing_id FROM lot_project_listings WHERE lot_project_listing_id = ? FOR UPDATE',
        [listingId]
      );
      const [[staleListing]] = await connection.query(
        `${staleListingsSql} AND l.lot_project_listing_id = ?`, [...params, listingId]
      );
      if (staleListing) {
        await refreshListingPenaltyCache(connection, staleListing, cleanAsOfDate);
        await recomputeListingScheduleBalances(connection, staleListing, { asOfDate: cleanAsOfDate });
      }
      await connection.commit();
      if (staleListing) refreshed += 1;
    } catch (error) {
      try { await connection.rollback(); } catch {}
      throw error;
    }
  }

  return { refreshed, asOfDate: cleanAsOfDate };
};

export const getStoredScheduleType = (row = {}) => {
  const text = String(row.description || '').toLowerCase();
  if (text.includes('reservation')) return 'reservation';
  if (text.includes('legal') || text.includes('misc') || text.includes('lmf')) return 'legal_misc';
  if (text.includes('downpayment') || text.includes('down payment')) return 'downpayment';
  if (text.includes('monthly')) return 'monthly';
  if (text.includes('full payment')) return 'full_payment';
  if (text.includes('balloon')) return 'balloon';
  return 'other';
};

export const paymentTypeToStoredScheduleType = (paymentType) => {
  const cleanType = String(paymentType || '').toLowerCase();
  if (cleanType === 'reservation') return 'reservation';
  if (cleanType === 'downpayment') return 'downpayment';
  if (cleanType === 'legal_misc') return 'legal_misc';
  if (['monthly_amortization', 'advance_payment'].includes(cleanType)) return 'monthly';
  if (cleanType === 'balloon') return null;
  return null;
};

const isSameScheduleId = (row = {}, scheduleId) =>
  Number(row.lot_project_payment_schedule_id || 0) === Number(scheduleId || 0);

export const appendPaymentReference = (row, payment) => {
  const reference = payment.referenceId || payment.lot_project_payment_reference_id || '-';
  const paidDate = payment.paymentDate || payment.lot_project_payment_date || '-';

  row.datePaid = paidDate && paidDate !== '-' ? normalizeDateInput(paidDate) : '-';

  if (!row.referenceId || row.referenceId === '-') {
    row.referenceId = reference;
  } else if (reference && reference !== '-' && !String(row.referenceId).split(', ').includes(reference)) {
    row.referenceId = `${row.referenceId}, ${reference}`;
  }
};

export const getPaymentAmountValue = (payment = {}) =>
  roundMoneyValue(payment.amount ?? payment.lot_project_payment_amount ?? 0);

export const createBalloonPrincipalRow = (payment = {}, index = 1) => {
  const paymentId = payment.paymentId || payment.id || payment.lot_project_payment_id || index;
  const paidDate = payment.paymentDate || payment.lot_project_payment_date || new Date();
  const amountPaid = getPaymentAmountValue(payment);
  const referenceId = payment.referenceId || payment.lot_project_payment_reference_id || '-';

  return {
    id: `balloon-${paymentId}`,
    paymentId: Number(paymentId),
    scheduleType: 'balloon',
    sequence: 100000 + Number(index || 0),
    dueDate: normalizeDateInput(paidDate),
    description: 'Balloon Principal Reduction',
    beginningBalance: 0,
    dueAmount: amountPaid,
    monthlyAmortizationAmount: amountPaid,
    principalAmount: amountPaid,
    interest: 0,
    penalty: 0,
    datePaid: normalizeDateInput(paidDate),
    amountPaid,
    referenceId,
    status: amountPaid > 0 ? 'Paid' : 'Unpaid',
    endingBalance: 0,
  };
};

export const getRowSortOrder = (row = {}) => {
  const order = {
    reservation: 1,
    downpayment: 2,
    monthly: 3,
    full_payment: 4,
    balloon: 5,
    legal_misc: 6,
  };

  return order[row.scheduleType] || 9;
};

const isReservationRow = (row = {}) => row.scheduleType === 'reservation';
const isLegalMiscRow = (row = {}) => row.scheduleType === 'legal_misc';

export const sortComputedRows = (rows = []) =>
  [...rows].sort((a, b) => {
    // Reservation Fee is always first, and Legal/Misc Fee is always last
    // because it has no scheduled due date.
    if (isReservationRow(a) && !isReservationRow(b)) return -1;
    if (!isReservationRow(a) && isReservationRow(b)) return 1;

    if (isLegalMiscRow(a) && !isLegalMiscRow(b)) return 1;
    if (!isLegalMiscRow(a) && isLegalMiscRow(b)) return -1;

    const dateCompare = String(a.dueDate || '').localeCompare(String(b.dueDate || ''));
    if (dateCompare !== 0) return dateCompare;

    const orderCompare = getRowSortOrder(a) - getRowSortOrder(b);
    if (orderCompare !== 0) return orderCompare;

    return Number(a.sequence || 0) - Number(b.sequence || 0);
  });

export const createExtraPrincipalRows = (payments, asOfDate = todayDateOnly()) => {
  const rows = new Map();
  for (const payment of payments) {
    const paymentId = Number(payment.paymentId || payment.id);
    const datePaid = plainDate(payment.paymentDate, null);
    const split = payment.principalPayment;
    const amountPaid = roundMoneyValue(split?.appliedToPrincipal);
    if (!paymentId || !datePaid || datePaid > asOfDate || payment.status !== 'Verified'
      || payment.paymentTypeValue !== EXTRA_PRINCIPAL || !(amountPaid > 0)) continue;
    rows.set(paymentId, {
      id: `extra-principal-${paymentId}`,
      scheduleId: null,
      scheduleType: EXTRA_PRINCIPAL,
      paymentId,
      datePaid,
      dueDate: null,
      description: EXTRA_PRINCIPAL_LABEL,
      referenceId: payment.referenceId,
      principalBefore: split.principalBefore,
      amountPaid,
      principalAmount: amountPaid,
      paidPrincipalAmount: amountPaid,
      appliedToDues: Number(split.appliedToDues || 0),
      dueAmount: 0,
      totalDue: 0,
      status: 'Paid',
      displayStatus: 'Paid',
    });
  }
  return [...rows.values()];
};

// Present received money first, by actual payment date and receipt, then the
// outstanding schedule by due date. An allocation precedes the principal
// portion of its own receipt even if that allocation paid a future bill.
const orderPrincipalStatementRows = (rows) => {
  const paid = [];
  const unpaid = [];
  for (const row of sortComputedRows(rows)) {
    (Number(row.amountPaid) > 0 ? paid : unpaid).push(row);
  }
  paid.sort((left, right) => {
    const dateOrder = String(plainDate(left.datePaid || left.dueDate, '') || '')
      .localeCompare(String(plainDate(right.datePaid || right.dueDate, '') || ''));
    return dateOrder || Number(left.paymentId || 0) - Number(right.paymentId || 0)
      || Number(left.scheduleType === EXTRA_PRINCIPAL) - Number(right.scheduleType === EXTRA_PRINCIPAL)
      || Number(left.allocationId || 0) - Number(right.allocationId || 0);
  });
  return [...paid, ...unpaid];
};


export const getReserveSellerOptions = async (
  connection,
  lotProjectId,
  { search = '', limit = 100, showUnavailable = false } = {}
) => {
  if (!(await tableExists(connection, 'accredited_sellers'))) return [];

  const requiredColumns = [
    'commission_structure_type',
    'company_profit_rate',
    'division_manager_rate',
    'sales_director_rate',
    'unit_manager_rate',
    'sales_agent_rate',
  ];
  for (const columnName of requiredColumns) {
    if (!(await columnExists(connection, 'seller_group_lot_project_rates', columnName))) {
      throw new Error('Run the In-House and External Networks migration before loading reservation seller options.');
    }
  }

  const hasDummyColumns = await columnExists(connection, 'accredited_sellers', 'is_system_dummy');
  const keyword = String(search || '').trim();
  const searchSql = keyword
    ? `AND (
         TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)) LIKE ?
         OR IFNULL(sg.seller_group_name, '') LIKE ?
         OR TRIM(CONCAT_WS(' ', parent_user.first_name, parent_user.middle_name, parent_user.last_name)) LIKE ?
       )`
    : '';
  const params = [lotProjectId];
  if (keyword) {
    const like = `%${keyword}%`;
    params.push(like, like, like);
  }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 200));

  const [rows] = await connection.query(
    `
      SELECT
        acs.accredited_seller_id AS id,
        acs.accredited_seller_id,
        acs.user_id,
        TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)) AS representative_name,
        CASE
          WHEN sg.seller_group_type = 'external' THEN sg.seller_group_name
          ELSE TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name))
        END AS name,
        u.role,
        u.status AS user_status,
        acs.accredited_seller_status,
        sg.seller_group_type,
        CASE
          WHEN sg.seller_group_type = 'external' THEN group_rate.seller_group_pool_rate
          ELSE group_rate.sales_agent_rate
        END AS rate,
        group_rate.seller_group_pool_rate AS pool_rate,
        group_rate.company_profit_rate AS company_profit_rate,
        CASE
          WHEN sg.seller_group_type = 'in_house' THEN group_rate.seller_group_pool_rate - group_rate.company_profit_rate
          ELSE group_rate.seller_group_pool_rate
        END AS distribution_pool_rate,
        sg.seller_group_id,
        sg.seller_group_name,
        parent_acs.accredited_seller_id AS reports_under_accredited_seller_id,
        parent_user.id AS reports_under_user_id,
        TRIM(CONCAT_WS(' ', parent_user.first_name, parent_user.middle_name, parent_user.last_name)) AS reports_under_name,
        ${hasDummyColumns ? 'acs.is_system_dummy' : '0'} AS is_system_dummy
      FROM accredited_sellers acs
      INNER JOIN users u ON u.id = acs.user_id
      INNER JOIN seller_groups sg
        ON sg.seller_group_id = acs.seller_group_id
       AND sg.seller_group_status = 'active'
      INNER JOIN seller_group_lot_project_rates group_rate
        ON group_rate.seller_group_id = sg.seller_group_id
       AND group_rate.lot_project_id = ?
       AND group_rate.seller_group_lot_project_rate_status = 'active'
       AND group_rate.commission_structure_type = sg.seller_group_type
      LEFT JOIN accredited_sellers parent_acs
        ON parent_acs.user_id = acs.accredited_seller_reports_under_user_id
      LEFT JOIN users parent_user ON parent_user.id = parent_acs.user_id
      WHERE 1=1
        ${showUnavailable ? '' : "AND acs.accredited_seller_status = 'active' AND u.status = 'active'"}
        ${hasDummyColumns ? 'AND COALESCE(acs.is_system_dummy, 0) = 0' : ''}
        AND (
          (
            sg.seller_group_type = 'in_house'
            AND u.role = 'sales_agent'
            AND group_rate.sales_agent_rate > 0
            AND ROUND(
              group_rate.division_manager_rate
              + group_rate.sales_director_rate
              + group_rate.unit_manager_rate
              + group_rate.sales_agent_rate,
              4
            ) = ROUND(group_rate.seller_group_pool_rate - group_rate.company_profit_rate, 4)
          )
          OR
          (
            sg.seller_group_type = 'external'
            AND u.role = 'external_group'
            AND u.id = sg.seller_group_external_account_user_id
            AND group_rate.seller_group_pool_rate > 0
            AND group_rate.division_manager_rate = 0
            AND group_rate.sales_director_rate = 0
            AND group_rate.unit_manager_rate = 0
            AND group_rate.sales_agent_rate = 0
          )
        )
        ${searchSql}
      ORDER BY sg.seller_group_type ASC, name ASC
      LIMIT ?
    `,
    params
  );

  const { loadCurrentSellerChain, buildGroupFixedRateDistribution } = await import('../Commissions/commissionHierarchy.service.js');
  const { loadGroupFixedCommissionRates } = await import('../../System/groupFixedCommissionRates.service.js');
  return Promise.all(rows.map(async (row) => {
    let unavailableReason = '';
    if (row.seller_group_type === 'in_house') {
      if (row.user_status === 'inactive' || row.accredited_seller_status === 'inactive') unavailableReason='Seller is inactive.';
      if (!unavailableReason) try {
        const chain=await loadCurrentSellerChain(connection,row.accredited_seller_id);
        const fixedRates=await loadGroupFixedCommissionRates(connection,row.seller_group_id,lotProjectId);
        buildGroupFixedRateDistribution({chain,fixedRates,requireGroupHead:true});
      } catch(error) { unavailableReason=error.message || 'Seller setup is incomplete.'; }
    }
    if (row.seller_group_type === 'external' && (row.user_status !== 'active' || row.accredited_seller_status !== 'active')) unavailableReason='External Network account is inactive.';
    const isExternalGroup = row.seller_group_type === 'external';
    const rateValue = Number(row.rate || 0);
    return {
      ready: !unavailableReason,
      unavailableReason,
      id: Number(row.id),
      accredited_seller_id: Number(row.accredited_seller_id),
      user_id: Number(row.user_id),
      name: row.name || (isExternalGroup ? 'External Network' : 'Unnamed Sales Agent'),
      representativeName: row.representative_name || null,
      role: isExternalGroup ? 'External Network' : 'Sales Agent',
      roleValue: row.role,
      groupType: row.seller_group_type,
      isExternalGroup,
      rate: `${rateValue.toFixed(4)}%`,
      rateValue,
      directRate: rateValue,
      poolRate: Number(row.pool_rate || 0),
      companyProfitRate: Number(row.company_profit_rate || 0),
      distributionPoolRate: Number(row.distribution_pool_rate || 0),
      rateSource: isExternalGroup ? 'external_group_pool' : 'in_house_group_project',
      groupId: Number(row.seller_group_id),
      groupName: row.seller_group_name || '-',
      reportsUnderId: row.reports_under_accredited_seller_id
        ? Number(row.reports_under_accredited_seller_id)
        : null,
      reportsUnderName: isExternalGroup ? 'Direct to Developer' : row.reports_under_name || '-',
      isSystemDummy: false,
      ownerId: null,
      ownerName: null,
      ownerRole: null,
      allocation: isExternalGroup
        ? 'Full project Pool Rate paid to the External Network'
        : row.reports_under_name
          ? `Fixed In-House Network rate · Sales Agent under ${row.reports_under_name}`
          : 'Fixed In-House Network project rate',
    };
  }));
};


const normalizeInterestCalculationType = () => 'amortized';

const getEffectiveSoaInterestRate = (listingRow = {}) => {
  const isOverridden = Number(listingRow.soa_interest_rate_overridden || 0) === 1;
  if (isOverridden) return Number(listingRow.soa_annual_interest_rate || 0);

  return Number(
    listingRow.annual_interest_rate ??
    listingRow.lot_project_listing_annual_interest_rate ??
    listingRow.soa_annual_interest_rate ??
    0
  );
};

const getMonthlyAmortizationAmount = (financedBalance, annualInterestRate, monthlyTerms) => {
  const principal = roundMoneyValue(financedBalance || 0);
  const terms = Number(monthlyTerms || 0);

  if (principal <= 0 || terms <= 0) return 0;

  const monthlyRate = Number(annualInterestRate || 0) / 100 / 12;
  if (monthlyRate <= 0) return roundMoneyValue(principal / terms);

  const factor = Math.pow(1 + monthlyRate, terms);
  return roundMoneyValue(principal * ((monthlyRate * factor) / (factor - 1)));
};

export const getComputedSoaTerms = (listingRow = {}, existingScheduleRows = []) => {
  const tcp = roundMoneyValue(
    listingRow.soa_selected_tcp ||
      listingRow.selectedTcp ||
      listingRow.lot_project_listing_tcp ||
      listingRow.tcp ||
      0
  );
  const legalMiscFeeMode = String(
    listingRow.soa_legal_misc_fee_mode || listingRow.legalMiscFeeMode || listingRow.legalMiscFee || 'include_in_monthly'
  ) === 'separate_soa_row'
    ? 'separate_soa_row'
    : 'include_in_monthly';
  const legalMiscFeeAmount = roundMoneyValue(
    listingRow.soa_selected_lmf_amount ??
      listingRow.selectedLmfAmount ??
      listingRow.soa_legal_misc_fee_amount ??
      listingRow.legalMiscFeeAmount ??
      listingRow.lot_project_listing_lmf_amount ??
      0
  );
  const principalTcp = roundMoneyValue(
    legalMiscFeeMode === 'separate_soa_row'
      ? Math.max(tcp - legalMiscFeeAmount, 0)
      : tcp
  );

  const firstExistingRow = existingScheduleRows[0] || {};
  const existingReservationRow = existingScheduleRows.find((row) =>
    String(row.description || '').toLowerCase().includes('reservation')
  );
  const existingLegalMiscRow = existingScheduleRows.find((row) => {
    const text = String(row.description || '').toLowerCase();
    return text.includes('legal') || text.includes('misc') || text.includes('lmf');
  });
  const existingDownpaymentRows = existingScheduleRows.filter((row) =>
    String(row.description || '').toLowerCase().includes('downpayment')
  );
  const existingMonthlyRows = existingScheduleRows.filter((row) =>
    String(row.description || '').toLowerCase().includes('monthly')
  );

  const reservationFee = roundMoneyValue(
    listingRow.reservation_fee ||
      listingRow.soa_reservation_fee ||
      existingReservationRow?.due_amount ||
      listingRow.lot_project_listing_reservation_fee ||
      0
  );

  const downpaymentPercentage = Number(
    listingRow.downpayment_percentage ?? listingRow.soa_downpayment_percentage ?? 30
  );
  const downpaymentInputMode = String(
    listingRow.downpayment_input_mode || listingRow.soa_downpayment_input_mode || 'percentage'
  ) === 'amount'
    ? 'amount'
    : 'percentage';
  const savedDownpaymentAmount = roundMoneyValue(Number(
    listingRow.downpayment_amount || listingRow.soa_downpayment_amount || 0
  ));
  const dpDiscountPercentage = Number(
    listingRow.dp_discount_percentage || listingRow.soa_dp_discount_percentage || 0
  );

  const inferredDownpaymentGrossTotal = existingDownpaymentRows.reduce(
    (sum, row) => sum + Number(row.due_amount || 0),
    0
  );
  const hasSavedDownpaymentTerms =
    listingRow.soa_downpayment_percentage !== undefined &&
    listingRow.soa_downpayment_percentage !== null;
  const downpaymentTargetTotal = downpaymentInputMode === 'amount'
    ? roundMoneyValue(Math.min(Math.max(savedDownpaymentAmount, 0), principalTcp))
    : roundMoneyValue(principalTcp * (downpaymentPercentage / 100));
  const downpaymentDiscountTotal = getDownpaymentDiscountTotal(
    downpaymentTargetTotal, dpDiscountPercentage, listingRow.soa_dp_discount_amount
  );
  const discountedDownpaymentTarget = roundMoneyValue(
    Math.max(downpaymentTargetTotal - downpaymentDiscountTotal, 0)
  );
  const reservationFeeAppliedToDownpayment = Number(
    listingRow.soa_reservation_fee_applied_to_downpayment ??
      listingRow.reservationFeeAppliedToDownpayment ??
      (listingRow.reservationFeeTreatment === 'apply_to_downpayment' ? 1 : 0)
  ) === 1;
  const reservationFeeDownpaymentCredit = reservationFeeAppliedToDownpayment
    ? roundMoneyValue(Math.min(reservationFee, discountedDownpaymentTarget))
    : 0;
  const computedDownpaymentGrossTotal = roundMoneyValue(
    Math.max(downpaymentTargetTotal - reservationFeeDownpaymentCredit, 0)
  );
  const downpaymentGrossTotal = roundMoneyValue(
    hasSavedDownpaymentTerms || !existingDownpaymentRows.length
      ? computedDownpaymentGrossTotal
      : inferredDownpaymentGrossTotal
  );
  const downpaymentTotal = roundMoneyValue(
    Math.max(discountedDownpaymentTarget - reservationFeeDownpaymentCredit, 0)
  );

  const downpaymentTerms = Math.max(
    Number(
      listingRow.downpayment_terms ??
        listingRow.soa_downpayment_terms ??
        (existingDownpaymentRows.length || 3)
    ),
    0
  );

  const monthlyTerms = Math.max(
    Number(
      listingRow.monthly_terms ??
        listingRow.soa_monthly_terms ??
        (existingMonthlyRows.length || 36)
    ),
    1
  );

  const startingDate = normalizeDateInput(
    listingRow.soa_starting_date ||
      listingRow.starting_date ||
      existingReservationRow?.due_date ||
      firstExistingRow.due_date ||
      new Date()
  );
  const firstDueDate = normalizeDateInput(
    listingRow.soa_first_due_date ||
      listingRow.first_due_date ||
      existingDownpaymentRows[0]?.due_date ||
      firstExistingRow.due_date ||
      startingDate
  );

  const annualInterestRate = getEffectiveSoaInterestRate(listingRow);
  const interestRateSource = Number(listingRow.soa_interest_rate_overridden || 0) === 1 ? 'custom' : 'listing';
  const modeOfPayment = String(listingRow.soa_mode_of_payment || listingRow.mode_of_payment || 'installment').toLowerCase();
  // The reservation fee is part of the price and is counted exactly once, so
  // Reservation + DP rows + monthly principal always add up to the principal TCP:
  //   applied to DP:  DP rows = DP target - fee, monthly = TCP - DP target
  //   separate:       DP rows = DP target,       monthly = TCP - DP target - fee
  // Both cases are TCP - fee - downpaymentGrossTotal. Cash accounts: TCP - fee.
  const financedBalance = roundMoneyValue(Math.max(
    modeOfPayment === 'cash'
      ? principalTcp - reservationFee
      : principalTcp - reservationFee - downpaymentGrossTotal,
    0
  ));
  const monthlyPrincipal = roundMoneyValue(monthlyTerms > 0 ? financedBalance / monthlyTerms : financedBalance);
  const monthlyAmortization = getMonthlyAmortizationAmount(financedBalance, annualInterestRate, monthlyTerms);

  return {
    tcp,
    principalTcp,
    legalMiscFeeMode,
    legalMiscFeeAmount: existingLegalMiscRow?.due_amount ? Number(existingLegalMiscRow.due_amount) : legalMiscFeeAmount,
    reservationFee,
    downpaymentPercentage,
    downpaymentInputMode,
    downpaymentAmount: downpaymentInputMode === 'amount' ? downpaymentTargetTotal : null,
    dpDiscountPercentage,
    downpaymentTargetTotal,
    reservationFeeAppliedToDownpayment,
    reservationFeeDownpaymentCredit,
    downpaymentGrossTotal,
    downpaymentDiscountTotal,
    discountedDownpaymentTarget,
    downpaymentTotal,
    downpaymentTerms,
    monthlyTerms,
    monthlyPrincipal,
    monthlyAmortization,
    annualInterestRate,
    listingAnnualInterestRate: Number(listingRow.annual_interest_rate || 0),
    interestRateSource,
    financedBalance,
    startingDate,
    firstDueDate,
    modeOfPayment,
  };
};

export const getSoaContractBreakdown = (row, scheduleRows = []) => {
  if (!row?.soa_mode_of_payment || row.soa_selected_tcp == null) return null;
  const original = getComputedSoaTerms(row, scheduleRows.map(item => ({
    description: item.description, due_amount: item.dueAmount, due_date: item.dueDate,
  })));
  return {
    modeOfPayment: original.modeOfPayment,
    baseSellingPrice: row.soa_selected_base_selling_price,
    saleDiscount: row.soa_sale_discount_amount,
    netSellingPrice: row.soa_selected_net_selling_price,
    tcp: original.tcp,
    legalMiscFee: original.legalMiscFeeAmount,
    legalMiscFeeMode: original.legalMiscFeeMode,
    reservationFee: original.reservationFee,
    reservationFeeAppliedToDownpayment: original.reservationFeeAppliedToDownpayment,
    downpaymentRequired: original.downpaymentTargetTotal,
    downpaymentDiscount: original.downpaymentDiscountTotal,
    reservationCredit: original.reservationFeeDownpaymentCredit,
    additionalDownpayment: original.downpaymentTotal,
    originalFinancedBalance: original.financedBalance,
    annualInterestRate: original.annualInterestRate,
    monthlyInterestRate: original.annualInterestRate / 12,
    monthlyTerms: original.monthlyTerms,
    monthlyAmortization: original.monthlyAmortization,
  };
};

export const createComputedSoaRows = (terms = {}) => {
  const rows = [];
  let sequence = 1;

  if (terms.reservationFee > 0) {
    rows.push({
      id: `computed-${sequence}`,
      scheduleType: 'reservation',
      sequence,
      dueDate: terms.startingDate,
      description: 'Reservation Fee',
      beginningBalance: terms.tcp,
      dueAmount: terms.reservationFee,
      // The reservation fee is principal paid toward the lot (cash and installment).
      principalAmount: terms.reservationFee,
      interest: 0,
      penalty: 0,
      datePaid: '-',
      amountPaid: 0,
      referenceId: '-',
      status: 'Unpaid',
      endingBalance: terms.tcp,
    });
    sequence += 1;
  }

  if (terms.legalMiscFeeMode === 'separate_soa_row' && Number(terms.legalMiscFeeAmount || 0) > 0) {
    rows.push({
      id: `computed-${sequence}`,
      scheduleType: 'legal_misc',
      sequence,
      dueDate: null,
      description: 'Legal / Misc Fee',
      beginningBalance: terms.tcp,
      dueAmount: roundMoneyValue(terms.legalMiscFeeAmount),
      principalAmount: 0,
      interest: 0,
      penalty: 0,
      datePaid: '-',
      amountPaid: 0,
      referenceId: '-',
      status: 'Unpaid',
      endingBalance: terms.tcp,
    });
    sequence += 1;
  }

  if (String(terms.modeOfPayment || '').toLowerCase() === 'cash') {
    const cashBalance = Math.max((terms.principalTcp || terms.tcp) - terms.reservationFee, 0);

    if (cashBalance > 0) {
      rows.push({
        id: `computed-${sequence}`,
        scheduleType: 'full_payment',
        sequence,
        dueDate: terms.firstDueDate,
        description: 'Full Payment',
        beginningBalance: terms.tcp,
        dueAmount: roundMoneyValue(cashBalance),
        principalAmount: roundMoneyValue(cashBalance),
        interest: 0,
        penalty: 0,
        datePaid: '-',
        amountPaid: 0,
        referenceId: '-',
        status: 'Unpaid',
        endingBalance: terms.tcp,
      });
    }

    return rows;
  }

  const dpTerms = terms.downpaymentTerms <= 0 ? 1 : terms.downpaymentTerms;
  const baseDownpaymentGross = dpTerms > 0 ? roundMoneyValue((terms.downpaymentGrossTotal || terms.downpaymentTotal || 0) / dpTerms) : 0;
  const baseDownpaymentDiscount = dpTerms > 0 ? roundMoneyValue((terms.downpaymentDiscountTotal || 0) / dpTerms) : 0;
  let downpaymentGrossRemainder = roundMoneyValue(terms.downpaymentGrossTotal || terms.downpaymentTotal || 0);
  let downpaymentDiscountRemainder = roundMoneyValue(terms.downpaymentDiscountTotal || 0);

  for (let index = 1; index <= dpTerms; index += 1) {
    if (downpaymentGrossRemainder <= 0) break;

    const isLast = index === dpTerms;
    const dueAmount = roundMoneyValue(isLast ? downpaymentGrossRemainder : baseDownpaymentGross);
    const discountAmount = roundMoneyValue(isLast ? downpaymentDiscountRemainder : baseDownpaymentDiscount);
    const principalAmount = dueAmount;
    downpaymentGrossRemainder = roundMoneyValue(downpaymentGrossRemainder - dueAmount);
    downpaymentDiscountRemainder = roundMoneyValue(downpaymentDiscountRemainder - discountAmount);

    rows.push({
      id: `computed-${sequence}`,
      scheduleType: 'downpayment',
      sequence,
      dueDate: addMonthsToDate(terms.firstDueDate, index - 1),
      description: dpTerms === 1 ? 'Downpayment' : `${getOrdinalLabel(index)} Downpayment`,
      beginningBalance: terms.tcp,
      dueAmount,
      discountAmount,
      principalAmount,
      interest: 0,
      penalty: 0,
      datePaid: '-',
      amountPaid: 0,
      referenceId: '-',
      status: 'Unpaid',
      endingBalance: terms.tcp,
    });
    sequence += 1;
  }

  for (let index = 1; index <= terms.monthlyTerms; index += 1) {
    const dueDate = addMonthsToDate(terms.firstDueDate, dpTerms + index - 1);
    rows.push({
      id: `computed-${sequence}`,
      scheduleType: 'monthly',
      sequence,
      dueDate,
      description: `${getOrdinalLabel(index)} Monthly Payment`,
      beginningBalance: terms.tcp,
      dueAmount: terms.monthlyAmortization || terms.monthlyPrincipal,
      monthlyAmortizationAmount: terms.monthlyAmortization || terms.monthlyPrincipal,
      principalAmount: 0,
      interest: 0,
      penalty: 0,
      datePaid: '-',
      amountPaid: 0,
      referenceId: '-',
      status: 'Unpaid',
      endingBalance: terms.tcp,
    });
    sequence += 1;
  }

  return rows;
};

export const getPaymentTargetRows = (rows, paymentType) => {
  const cleanType = String(paymentType || '').toLowerCase();

  if (cleanType === 'reservation') return rows.filter((row) => row.scheduleType === 'reservation');
  if (cleanType === 'downpayment') return rows.filter((row) => row.scheduleType === 'downpayment');
  if (cleanType === 'monthly_amortization') return rows.filter((row) => row.scheduleType === 'monthly');
  if (cleanType === 'legal_misc') return rows.filter((row) => row.scheduleType === 'legal_misc');
  if (cleanType === 'advance_payment') return rows.filter((row) => row.scheduleType === 'monthly');
  if (cleanType === 'balloon') return rows.filter((row) => row.scheduleType === 'monthly');
  if (cleanType === 'full_payment') return rows;

  return rows;
};

export const allocatePaymentsToComputedRows = (rows = [], payments = []) => {
  const sortedPayments = [...payments].sort((a, b) => {
    const dateA = String(a.paymentDate || a.lot_project_payment_date || '');
    const dateB = String(b.paymentDate || b.lot_project_payment_date || '');
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return Number(a.paymentId || a.id || a.lot_project_payment_id || 0) - Number(b.paymentId || b.id || b.lot_project_payment_id || 0);
  });

  let balloonCounter = 0;

  for (const payment of sortedPayments) {
    const type = payment.paymentTypeValue || normalizePaymentType(payment.paymentType || payment.type);
    let remaining = getPaymentAmountValue(payment);

    if (type === 'balloon') {
      balloonCounter += 1;
      rows.push(createBalloonPrincipalRow(payment, balloonCounter));
      continue;
    }

    const targetRows = getPaymentTargetRows(rows, type);

    for (const row of targetRows) {
      if (remaining <= 0) break;

      const unpaid = Math.max(getScheduleTotalDue(row) - Number(row.amountPaid || 0), 0);
      if (unpaid <= 0) continue;

      const appliedAmount = roundMoneyValue(Math.min(remaining, unpaid));
      row.amountPaid = roundMoneyValue(Number(row.amountPaid || 0) + appliedAmount);
      appendPaymentReference(row, payment);
      remaining = roundMoneyValue(remaining - appliedAmount);
    }
  }

  return sortComputedRows(rows);
};


const getPaymentBreakdownForRow = (row = {}, amountPaid = 0) => {
  let remaining = roundMoneyValue(amountPaid);
  const penaltyDue = Number(row.penalty || 0);
  const interestDue = Number(row.interest || 0);
  const principalDue = Number(row.principalAmount ?? row.principal_amount ?? row.dueAmount ?? 0);
  const discountDue = Number(row.discountAmount ?? row.discount_amount ?? 0);
  const principalCashDue = roundMoneyValue(Math.max(principalDue - discountDue, 0));

  const penaltyPaid = roundMoneyValue(Math.min(remaining, penaltyDue));
  remaining = roundMoneyValue(Math.max(remaining - penaltyPaid, 0));

  const interestPaid = roundMoneyValue(Math.min(remaining, interestDue));
  remaining = roundMoneyValue(Math.max(remaining - interestPaid, 0));

  const principalPaid = roundMoneyValue(Math.min(remaining, principalCashDue));

  return { penaltyPaid, interestPaid, principalPaid };
};

export const recomputeComputedSoaBalances = (rows = [], terms = {}, { preserveScheduledAmounts = false, preserveStatuses = false } = {}) => {
  const today = todayDateOnly();
  let runningBalance = roundMoneyValue(terms.principalTcp ?? terms.tcp ?? 0);
  let projectedMonthlyBalance = roundMoneyValue(terms.financedBalance || 0);
  const monthlyRate = Number(terms.annualInterestRate || 0) / 100 / 12;
  const hasExtraPrincipal = rows.some(row => row.scheduleType === EXTRA_PRINCIPAL);
  const sortedRows = hasExtraPrincipal ? orderPrincipalStatementRows(rows) : sortComputedRows(rows);
  const monthlyRows = sortedRows.filter((row) => row.scheduleType === 'monthly');
  const visibleRows = [];
  let monthlyIndex = 0;

  for (const row of sortedRows) {
    const scheduleType = row.scheduleType;
    let amountPaid = roundMoneyValue(Number(row.amountPaid || 0));

    if (!hasExtraPrincipal && runningBalance <= 0 && amountPaid <= 0 && scheduleType !== 'legal_misc') break;

    row.beginningBalance = runningBalance;

    if (scheduleType === EXTRA_PRINCIPAL) {
      // Posting locked this opening principal after the receipt's scheduled
      // allocations. Continue from it if older rows lack allocation details.
      const principalBefore = row.principalBefore ?? runningBalance;
      row.beginningBalance = roundMoneyValue(principalBefore);
      runningBalance = roundMoneyValue(Math.max(principalBefore - row.paidPrincipalAmount, 0));
      visibleRows.push({ ...row, endingBalance: runningBalance });
      continue;
    }

    if (scheduleType === 'balloon') {
      row.interest = 0;
      row.penalty = 0;
      row.monthlyAmortizationAmount = amountPaid;
      row.dueAmount = amountPaid;
      row.principalAmount = amountPaid;

      const principalPaid = roundMoneyValue(Math.min(amountPaid, runningBalance));
      runningBalance = roundMoneyValue(Math.max(runningBalance - principalPaid, 0));
      projectedMonthlyBalance = roundMoneyValue(Math.max(projectedMonthlyBalance - principalPaid, 0));

      row.amountPaid = principalPaid;
      row.endingBalance = runningBalance;
      row.status = principalPaid > 0 ? 'Paid' : 'Unpaid';

      visibleRows.push({
        id: row.id,
        scheduleId: row.scheduleId || row.id,
        scheduleType: 'balloon',
        dueDate: row.dueDate,
        description: row.description,
        beginningBalance: row.beginningBalance,
        dueAmount: principalPaid,
        monthlyAmortizationAmount: principalPaid,
        principalAmount: principalPaid,
        interest: 0,
        discountAmount: 0,
        penalty: 0,
        calculatedPenaltyAmount: 0,
        waivedPenaltyAmount: 0,
        outstandingPenaltyAmount: 0,
        penaltyRatePercent: 0,
        penaltyGraceDays: 0,
        penaltyStartDate: null,
        penaltyCalculatedThrough: null,
        penaltyReliefs: [],
        activePenaltyExtension: null,
        canGrantPenaltyExtension: false,
        canWaivePenalty: false,
        datePaid: row.datePaid || row.dueDate || '-',
        amountPaid: principalPaid,
        paidPrincipalAmount: principalPaid,
        paidInterestAmount: 0,
        paidPenaltyAmount: 0,
        referenceId: row.referenceId || '-',
        status: row.status,
        endingBalance: row.endingBalance,
        totalDue: principalPaid,
      });

      if (!hasExtraPrincipal && runningBalance <= 0) break;
      continue;
    }

    if (scheduleType === 'monthly' && !preserveScheduledAmounts) {
      const remainingMonthlyRows = Math.max(monthlyRows.length - monthlyIndex, 1);
      const amortizedPayment = roundMoneyValue(Number(terms.monthlyAmortization || row.monthlyAmortizationAmount || row.dueAmount || 0));
      const scheduledBalance = roundMoneyValue(Math.max(projectedMonthlyBalance, 0));

      if (scheduledBalance <= 0 && amountPaid <= 0) break;

      row.interest = roundMoneyValue(scheduledBalance * monthlyRate);
      const normalPrincipal = roundMoneyValue(Math.max(amortizedPayment - row.interest, 0));
      const isFinalPayoff = remainingMonthlyRows === 1 || normalPrincipal >= scheduledBalance;

      if (isFinalPayoff) {
        row.principalAmount = scheduledBalance;
        row.dueAmount = roundMoneyValue(row.principalAmount + row.interest);
      } else {
        row.dueAmount = amortizedPayment;
        row.principalAmount = roundMoneyValue(Math.min(normalPrincipal, scheduledBalance));
      }

      row.monthlyAmortizationAmount = row.dueAmount;
      projectedMonthlyBalance = roundMoneyValue(Math.max(projectedMonthlyBalance - row.principalAmount, 0));
      monthlyIndex += 1;
    }

    if (scheduleType === 'full_payment' && !preserveScheduledAmounts) {
      row.dueAmount = roundMoneyValue(Math.min(Number(row.dueAmount || 0), runningBalance));
      row.principalAmount = row.dueAmount;
      row.monthlyAmortizationAmount = row.dueAmount;
    }

    if (scheduleType === 'reservation') {
      // Older schedules stored 0 principal on installment reservation rows.
      row.principalAmount = Number(row.dueAmount ?? 0);
    }

    if (scheduleType !== 'monthly') {
      row.principalAmount = Number(row.principalAmount ?? row.dueAmount ?? 0);
      row.monthlyAmortizationAmount = Number(row.monthlyAmortizationAmount ?? row.dueAmount ?? 0);
    }

    const totalDue = getScheduleTotalDue(row);
    amountPaid = roundMoneyValue(Number(row.amountPaid || 0));
    const computedBreakdown = getPaymentBreakdownForRow(row, amountPaid);
    const hasExplicitBreakdown =
      row.paidPenaltyAmount !== undefined ||
      row.paid_penalty_amount !== undefined ||
      row.paidInterestAmount !== undefined ||
      row.paid_interest_amount !== undefined ||
      row.paidPrincipalAmount !== undefined ||
      row.paid_principal_amount !== undefined;
    const penaltyPaid = hasExplicitBreakdown
      ? roundMoneyValue(row.paidPenaltyAmount ?? row.paid_penalty_amount ?? computedBreakdown.penaltyPaid)
      : computedBreakdown.penaltyPaid;
    const interestPaid = hasExplicitBreakdown
      ? roundMoneyValue(row.paidInterestAmount ?? row.paid_interest_amount ?? computedBreakdown.interestPaid)
      : computedBreakdown.interestPaid;
    const isLegalMiscFee = scheduleType === 'legal_misc';
    const principalPaid = isLegalMiscFee
      ? 0
      : hasExplicitBreakdown
        ? roundMoneyValue(row.paidPrincipalAmount ?? row.paid_principal_amount ?? computedBreakdown.principalPaid)
        : computedBreakdown.principalPaid;
    const discountAmount = roundMoneyValue(Number(row.discountAmount || row.discount_amount || 0));
    const principalDue = isLegalMiscFee
      ? 0
      : roundMoneyValue(Number(row.principalAmount ?? row.principal_amount ?? row.dueAmount ?? 0));
    const principalCashDue = roundMoneyValue(Math.max(principalDue - discountAmount, 0));
    const discountCredit = !isLegalMiscFee && discountAmount > 0 && (principalPaid > 0 || principalCashDue <= 0.009)
      ? roundMoneyValue(
          principalCashDue <= 0.009
            ? discountAmount
            : Math.min(discountAmount, discountAmount * (principalPaid / principalCashDue))
        )
      : 0;
    const actualPrincipalReduction = isLegalMiscFee
      ? 0
      : roundMoneyValue(principalPaid + discountCredit);

    runningBalance = roundMoneyValue(Math.max(runningBalance - actualPrincipalReduction, 0));
    row.endingBalance = runningBalance;

    const hasDueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(row.dueDate || ''));
    const hasPaidDate = /^\d{4}-\d{2}-\d{2}$/.test(String(row.datePaid || ''));

    if (!preserveStatuses) {
      if (amountPaid <= 0) {
        row.status = hasDueDate && row.dueDate < today ? 'Overdue' : 'Unpaid';
      } else if (amountPaid + 0.009 < totalDue) {
        row.status = 'Partial';
      } else {
        row.status = 'Paid';
      }
    }

    visibleRows.push({
      id: row.id,
      scheduleId: row.scheduleId || row.lot_project_payment_schedule_id || row.id,
      scheduleType,
      dueDate: row.dueDate,
      description: row.description,
      beginningBalance: row.beginningBalance,
      dueAmount: row.dueAmount,
      monthlyAmortizationAmount: row.monthlyAmortizationAmount || row.dueAmount,
      principalAmount: row.principalAmount || 0,
      interest: row.interest || 0,
      discountAmount: row.discountAmount || row.discount_amount || 0,
      penalty: row.penalty || 0,
      calculatedPenaltyAmount: row.calculatedPenaltyAmount ?? row.calculated_penalty_amount ?? row.penalty ?? 0,
      waivedPenaltyAmount: row.waivedPenaltyAmount ?? row.waived_penalty_amount ?? 0,
      outstandingPenaltyAmount: row.outstandingPenaltyAmount ?? Math.max(Number(row.penalty || 0) - penaltyPaid, 0),
      penaltyRatePercent: row.penaltyRatePercent ?? row.ratePercent ?? 0,
      penaltyGraceDays: row.penaltyGraceDays ?? row.graceDays ?? 0,
      penaltyStartDate: row.penaltyStartDate || null,
      penaltyCalculatedThrough: row.penaltyCalculatedThrough || null,
      penaltyReliefs: row.penaltyReliefs || row.reliefs || [],
      activePenaltyExtension: row.activePenaltyExtension || row.activeExtension || null,
      canGrantPenaltyExtension: Boolean(row.canGrantPenaltyExtension ?? row.canGrantExtension),
      canWaivePenalty: Boolean(row.canWaivePenalty),
      datePaid: row.datePaid || '-',
      amountPaid: row.amountPaid || 0,
      paidPrincipalAmount: principalPaid,
      paidInterestAmount: interestPaid,
      paidPenaltyAmount: penaltyPaid,
      referenceId: row.referenceId || '-',
      status: row.status,
      paymentTiming: row.paymentTiming || getSchedulePaymentTiming(row),
      displayStatus: getScheduleDisplayStatus(row),
      endingBalance: row.endingBalance,
      totalDue,
    });

    if (!hasExtraPrincipal && runningBalance <= 0 && amountPaid > 0) break;
  }

  return visibleRows;
};

export const getLatestActiveScheduleGenerationPredicate = (alias = 's') => {
  const safeAlias = /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(alias || '')) ? alias : 's';
  return `
    ${safeAlias}.schedule_status <> 'Cancelled'
    AND ${safeAlias}.created_at = (
      SELECT MAX(latest_schedule.created_at)
      FROM lot_project_payment_schedules latest_schedule
      WHERE latest_schedule.lot_project_id = ${safeAlias}.lot_project_id
        AND latest_schedule.lot_project_listing_id = ${safeAlias}.lot_project_listing_id
        AND latest_schedule.lot_project_client_profile_id = ${safeAlias}.lot_project_client_profile_id
        AND latest_schedule.lot_project_account_id <=> ${safeAlias}.lot_project_account_id
        AND latest_schedule.schedule_status <> 'Cancelled'
    )
  `;
};

export const getExistingSoaScheduleRows = async (
  connection,
  lotProjectId,
  listingId,
  clientProfileId = 0,
  accountId = 0,
  { includeCancelled = false } = {}
) => {
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return [];

  const selectedAccountId = Number(accountId || 0);
  if (selectedAccountId && !(await columnExists(connection, 'lot_project_payment_schedules', 'lot_project_account_id'))) {
    throw Object.assign(new Error('Buyer-account SOA migration is incomplete.'), { statusCode: 500 });
  }

  const scheduleGenerationPredicate = includeCancelled
    ? `s.created_at = (
        SELECT MAX(latest_schedule.created_at)
        FROM lot_project_payment_schedules latest_schedule
        WHERE latest_schedule.lot_project_id = s.lot_project_id
          AND latest_schedule.lot_project_listing_id = s.lot_project_listing_id
          AND latest_schedule.lot_project_client_profile_id = s.lot_project_client_profile_id
          AND latest_schedule.lot_project_account_id <=> s.lot_project_account_id
      )`
    : getLatestActiveScheduleGenerationPredicate('s');

  const [rows] = await connection.query(
    `
      SELECT s.*
      FROM lot_project_payment_schedules s
      WHERE s.lot_project_id = ?
        AND s.lot_project_listing_id = ?
        AND (? = 0 OR s.lot_project_client_profile_id = ?)
        AND (? = 0 OR s.lot_project_account_id = ?)
        AND ${scheduleGenerationPredicate}
      ORDER BY
        CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
        due_date ASC,
        lot_project_payment_schedule_id ASC
    `,
    [
      lotProjectId,
      listingId,
      Number(clientProfileId || 0),
      Number(clientProfileId || 0),
      selectedAccountId,
      selectedAccountId,
    ]
  );

  return rows;
};

export const getScheduleAllocationTimingMap = async (
  connection,
  lotProjectId,
  listingId,
  clientProfileId = 0,
  accountId = 0,
  contractScheduleRows = []
) => {
  if (!(await tableExists(connection, 'lot_project_payment_allocations'))) return new Map();
  if (!(await tableExists(connection, 'lot_project_payments'))) return new Map();
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return new Map();

  const [rows] = await connection.query(
    `
      SELECT
        allocation.lot_project_payment_allocation_id AS allocationId,
        allocation.lot_project_payment_id AS paymentId,
        allocation.lot_project_payment_schedule_id AS scheduleId,
        payment.lot_project_payment_date AS paymentDate,
        schedule.due_date AS dueDate
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payments payment
        ON payment.lot_project_payment_id = allocation.lot_project_payment_id
      INNER JOIN lot_project_payment_schedules schedule
        ON schedule.lot_project_payment_schedule_id = allocation.lot_project_payment_schedule_id
      WHERE payment.lot_project_id = ?
        AND payment.lot_project_listing_id = ?
        AND (? = 0 OR payment.lot_project_client_profile_id = ?)
        AND (? = 0 OR payment.lot_project_account_id = ?)
        AND payment.lot_project_payment_status = 'Verified'
        AND schedule.schedule_status <> 'Cancelled'
      ORDER BY
        payment.lot_project_payment_date ASC,
        payment.lot_project_payment_id ASC,
        allocation.lot_project_payment_allocation_id ASC
    `,
    [
      lotProjectId,
      listingId,
      Number(clientProfileId || 0),
      Number(clientProfileId || 0),
      Number(accountId || 0),
      Number(accountId || 0),
    ]
  );

  return buildLatestScheduleAllocationTiming(rows, contractScheduleRows);
};

export const canGenerateListingSoa = (listingRow = {}) => {
  const rawStatus = String(
    listingRow.lot_project_listing_status ||
      listingRow.rawStatus ||
      listingRow.status ||
      ''
  )
    .trim()
    .toLowerCase();

  const hasBuyerProfile = Boolean(
    listingRow.lot_project_client_profile_id ||
      String(listingRow.buyer_full_name || '').trim()
  );

  if (!hasBuyerProfile) return false;
  if (rawStatus === 'available' || rawStatus === 'hold') return false;

  return true;
};

export const getListingSoaRows = async (
  connection,
  lotProjectId,
  listingId,
  listingRow = {},
  payments = [],
  { accountId = 0, readOnly = false } = {}
) => {
  const selectedAccountId = Number(accountId || listingRow.lot_project_account_id || 0);
  if (!canGenerateListingSoa(listingRow) && !selectedAccountId) return [];

  const clientProfileId = Number(listingRow.lot_project_client_profile_id || listingRow.clientProfileId || 0);
  let existingScheduleRows = await getExistingSoaScheduleRows(
    connection,
    lotProjectId,
    listingId,
    clientProfileId,
    selectedAccountId,
    { includeCancelled: readOnly }
  );

  const hasLegacyLegalMiscPrincipalReduction = existingScheduleRows.some((row) => {
    if (getStoredScheduleType(row) !== 'legal_misc') return false;

    const paidPrincipal = Number(row.paid_principal_amount || 0);
    const beginningBalance = Number(row.beginning_balance || 0);
    const endingBalance = Number(row.ending_balance || 0);

    return paidPrincipal > 0.009 || endingBalance + 0.009 < beginningBalance;
  });
  // Schedules saved before the reservation fee counted as principal stored 0 on
  // the installment reservation row. Recompute once so balances heal in place.
  const hasLegacyReservationPrincipal = existingScheduleRows.some((row) => (
    getStoredScheduleType(row) === 'reservation'
      && String(row.schedule_status || '').toLowerCase() !== 'cancelled'
      && row.principal_amount !== undefined
      && Number(row.principal_amount || 0) + 0.009 < Number(row.due_amount || 0)
  ));
  const hasLegacyBalloonAllocation = existingScheduleRows.length
    ? await hasLegacyBalloonAllocations(connection, {
        lot_project_id: lotProjectId,
        lot_project_listing_id: listingId,
        lot_project_client_profile_id: clientProfileId,
        lot_project_account_id: selectedAccountId,
      })
    : false;

  const extraPrincipalRows = createExtraPrincipalRows(payments, todayDateOnly());
  if (!readOnly && !extraPrincipalRows.length && existingScheduleRows.length && (hasLegacyBalloonAllocation || hasLegacyLegalMiscPrincipalReduction || hasLegacyReservationPrincipal)) {
    await recomputeListingScheduleBalances(connection, {
      ...(listingRow || {}),
      lot_project_id: lotProjectId,
      lot_project_listing_id: listingId,
      lot_project_client_profile_id: clientProfileId,
      lot_project_account_id: selectedAccountId,
    });
    existingScheduleRows = await getExistingSoaScheduleRows(
      connection,
      lotProjectId,
      listingId,
      clientProfileId,
      selectedAccountId
    );
  }

  const terms = getComputedSoaTerms(listingRow, existingScheduleRows);

  if (existingScheduleRows.length) {
    const clientProfile = { ...(listingRow || {}) };
    const snapshots = await getListingPenaltySnapshots(
      connection,
      lotProjectId,
      listingId,
      clientProfile,
      existingScheduleRows,
      todayDateOnly()
    );

    const currentVersionRows = existingScheduleRows.filter(row => !Number(row.principal_prepayment_retired));
    const visibleScheduleRows = readOnly
      ? currentVersionRows
      : currentVersionRows.filter(
          (row) => String(row.schedule_status || '').toLowerCase() !== 'cancelled'
        );
    const allocationTimingMap = await getScheduleAllocationTimingMap(
      connection,
      lotProjectId,
      listingId,
      clientProfileId,
      selectedAccountId,
      visibleScheduleRows
    );
    const storedRows = visibleScheduleRows.map((row, index) => {
      const scheduleId = Number(row.lot_project_payment_schedule_id || 0);
      const snapshot = snapshots.get(scheduleId) || {};
      const allocation = allocationTimingMap.get(scheduleId);
      const allocationTiming = allocation?.timing || null;
      return {
        id: scheduleId,
        scheduleId,
        lot_project_payment_schedule_id: scheduleId,
        scheduleType: getStoredScheduleType(row),
        paymentId: allocation?.paymentId,
        allocationId: allocation?.allocationId,
        sequence: index + 1,
        dueDate: plainDate(row.due_date, null),
        description: row.description,
        beginningBalance: Number(row.beginning_balance || 0),
        dueAmount: Number(row.due_amount || 0),
        monthlyAmortizationAmount: Number(row.monthly_amortization_amount || row.due_amount || 0),
        principalAmount: Number(row.principal_amount ?? row.due_amount ?? 0),
        interest: Number(row.interest_amount || 0),
        discountAmount: getStoredRowDiscountAmount(row, clientProfile),
        penalty: Number(snapshot.penaltyAmount ?? row.penalty_amount ?? 0),
        calculatedPenaltyAmount: Number(snapshot.calculatedPenaltyAmount ?? row.calculated_penalty_amount ?? row.penalty_amount ?? 0),
        waivedPenaltyAmount: Number(snapshot.waivedPenaltyAmount ?? row.waived_penalty_amount ?? 0),
        outstandingPenaltyAmount: Number(snapshot.outstandingPenaltyAmount ?? 0),
        penaltyRatePercent: Number(snapshot.ratePercent ?? clientProfile.soa_penalty_rate_percent ?? 0),
        penaltyGraceDays: Number(snapshot.graceDays ?? clientProfile.soa_penalty_grace_days ?? 0),
        penaltyStartDate: snapshot.penaltyStartDate || null,
        penaltyCalculatedThrough: snapshot.penaltyCalculatedThrough || null,
        penaltyDays: Number(snapshot.penaltyDays || 0),
        penaltyReliefs: snapshot.reliefs || [],
        activePenaltyExtension: snapshot.activeExtension || null,
        canGrantPenaltyExtension: Boolean(snapshot.canGrantExtension),
        canWaivePenalty: Boolean(snapshot.canWaivePenalty),
        datePaid: allocation?.paymentDate || plainDate(row.date_paid),
        amountPaid: Number(row.amount_paid || 0),
        paidPrincipalAmount: Number(row.paid_principal_amount || 0),
        paidInterestAmount: Number(row.paid_interest_amount || 0),
        paidPenaltyAmount: Number(snapshot.paidPenaltyAmount ?? row.paid_penalty_amount ?? 0),
        referenceId: row.reference_id || '-',
        status: String(row.schedule_status || '').toLowerCase() === 'advance' ? 'Paid' : (row.schedule_status || 'Unpaid'),
        paymentTiming: allocationTiming || getSchedulePaymentTiming(row),
        displayStatus: getScheduleDisplayStatus({ ...row, paymentTiming: allocationTiming }),
        endingBalance: Number(row.ending_balance || 0),
      };
    });

    const balloonPayments = await getVerifiedBalloonPayments(connection, {
      lot_project_id: lotProjectId,
      lot_project_listing_id: listingId,
      lot_project_client_profile_id: clientProfileId,
      lot_project_account_id: selectedAccountId,
    });
    const balloonRows = balloonPayments.map((payment, index) =>
      createBalloonPrincipalRow(payment, index + 1)
    );

    const sortedRows = sortComputedRows([...storedRows, ...balloonRows]);
    if (readOnly && !extraPrincipalRows.length) {
      return sortedRows.map((row) => ({
        ...row,
        totalDue: getScheduleTotalDue(row),
        remainingDue: installmentRemainingDue({totalDue:getScheduleTotalDue(row),amountPaid:row.amountPaid,status:row.status}),
      }));
    }

    // Stored schedules already include balloon repricing and settlement
    // adjustments. Rebuilding their interest here would undo those adjustments
    // in the UI even though the persisted cash and allocations are correct.
    return recomputeComputedSoaBalances([...sortedRows, ...extraPrincipalRows], terms,
      { preserveScheduledAmounts: true, preserveStatuses: readOnly }).map(row => ({ ...row, remainingDue: installmentRemainingDue(row) }));
  }

  const computedRows = createComputedSoaRows(terms);
  const rowsWithPayments = allocatePaymentsToComputedRows(computedRows, payments);
  return recomputeComputedSoaBalances(rowsWithPayments, terms).map(row => ({...row, remainingDue: installmentRemainingDue(row)}));
};


export const getRequestToken = (req) => {
  const authorization = String(req.headers?.authorization || '').trim();

  if (authorization.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim();
  }

  return (
    req.cookies?.token ||
    req.cookies?.authToken ||
    req.cookies?.auth_token ||
    req.cookies?.access_token ||
    null
  );
};

export const getAuthenticatedUser = async (req) => {
  const token = getRequestToken(req);
  if (!token || !process.env.JWT_SECRET) return null;

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const userId = decoded.id || decoded.user_id || decoded.userId;

    if (!userId) return null;

    const [rows] = await db.query(
      `
        SELECT id, account_code, account_category, person_key, role_sequence, first_name, middle_name, last_name, email, role, admin_type,
          COALESCE(all_projects_access, admin_all_projects, 0) AS all_projects_access,
          COALESCE(admin_all_projects, 0) AS admin_all_projects, password_hash, status,
          COALESCE(auth_version, 0) AS auth_version
        FROM users
        WHERE id = ?
        LIMIT 1
      `,
      [userId]
    );

    const user = rows[0];
    if (!user || user.status !== 'active') return null;
    if (Number(decoded.authVersion ?? 0) !== Number(user.auth_version || 0)) return null;
    const hydrated = await hydrateUserPermissions(user);
    const projectAccess = await getUserProjectAccess(hydrated);
    return {
      ...hydrated,
      all_projects_access: projectAccess.allProjects,
      project_ids: projectAccess.projectIds,
      admin_all_projects: projectAccess.allProjects,
    };
  } catch {
    return null;
  }
};

export const getUserFullName = (user = {}) => {
  const safeUser = user || {};
  const name = [safeUser.first_name, safeUser.middle_name, safeUser.last_name]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');

  return name || safeUser.email || '-';
};

export const getListingForPayment = async (connection, project, listingLookup, { forUpdate = false } = {}) => {
  const lookup = getListingLookupWhere(listingLookup);
  const [rows] = await connection.query(
    `
      SELECT
        l.lot_project_listing_id,
        l.lot_project_id,
        l.lot_project_listing_unit_id,
        l.lot_project_listing_tcp,
        l.annual_interest_rate,
        l.lot_project_listing_sold_substatus,
        account.lot_project_account_id,
        account.account_reference,
        account.account_status,
        cp.lot_project_client_profile_id,
        cp.buyer_full_name
      FROM lot_project_listings l
      LEFT JOIN lot_project_accounts account
        ON account.lot_project_account_id = l.current_account_id
      LEFT JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = account.lot_project_client_profile_id
      WHERE l.lot_project_id = ?
        AND ${lookup.sql}
      LIMIT 1
      ${forUpdate ? 'FOR UPDATE' : ''}
    `,
    [project.lot_project_id, ...lookup.params]
  );

  return rows[0] || null;
};


export const lockPaymentAccountForListing = async (connection, listing) => {
  const accountId = Number(listing?.lot_project_account_id || 0);
  if (!accountId) return null;

  const [rows] = await connection.query(
    `
      SELECT lot_project_account_id, account_status
      FROM lot_project_accounts
      WHERE lot_project_account_id = ?
        AND lot_project_id = ?
        AND lot_project_listing_id = ?
      LIMIT 1
      FOR UPDATE
    `,
    [accountId, listing.lot_project_id, listing.lot_project_listing_id]
  );

  if (!rows[0]) {
    throw Object.assign(new Error('The current buyer account changed before the payment could be processed.'), { statusCode: 409 });
  }

  return rows[0];
};

export const lockPaymentSchedulesForListing = async (connection, listing) => {
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return [];

  const [rows] = await connection.query(
    `
      SELECT s.lot_project_payment_schedule_id
      FROM lot_project_payment_schedules s
      WHERE s.lot_project_id = ?
        AND s.lot_project_listing_id = ?
        AND (? = 0 OR s.lot_project_client_profile_id = ?)
        AND (? = 0 OR s.lot_project_account_id = ?)
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
      ORDER BY s.lot_project_payment_schedule_id ASC
      FOR UPDATE
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  return rows;
};

export const normalizePaymentType = (value = '') => {
  const clean = String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ');

  if (clean === 'reservation') return 'reservation';
  if (clean === 'downpayment' || clean === 'down payment') return 'downpayment';
  if (clean === 'monthly' || clean === 'monthly amortization') return 'monthly_amortization';
  if (clean === 'advance payment' || clean === 'advance') return 'advance_payment';
  if (clean === 'balloon' || clean === 'balloon payment') return 'balloon';
  if (clean === 'extra principal' || clean === 'extra payment to principal') return EXTRA_PRINCIPAL;
  if (clean === 'full payment' || clean === 'full') return 'full_payment';
  if (clean === 'legal misc' || clean === 'legal/misc' || clean === 'legal misc fee' || clean === 'legal / misc fee' || clean === 'lmf') return 'legal_misc';
  return 'other';
};

export const getPaymentTypeLabel = (value = '') => {
  const labels = {
    reservation: 'Reservation',
    downpayment: 'Downpayment',
    monthly_amortization: 'Monthly',
    advance_payment: 'Advance Payment',
    balloon: 'Balloon',
    [EXTRA_PRINCIPAL]: EXTRA_PRINCIPAL_LABEL,
    full_payment: 'Full Payment',
    legal_misc: 'Other',
    other: 'Other',
  };

  return labels[String(value || '').toLowerCase()] || 'Other';
};

export const normalizePaymentMethod = (value = '') => {
  const clean = String(value || 'Cash').trim().toLowerCase();

  if (clean === 'cash') return 'Cash';
  if (clean === 'bank transfer' || clean === 'bank') return 'Bank Transfer';
  if (clean === 'online transfer' || clean === 'online payment' || clean === 'gcash') return 'Online Payment';
  if (clean === 'check' || clean === 'cheque') return 'Check';
  return 'Other';
};

export const getNextCashReference = async (_connection, unitCode, paymentId, { packageReference } = {}) => {
  const numericPaymentId = Number(paymentId || 0);
  if (!numericPaymentId) {
    throw new Error('Payment ID is required before a cash reference can be generated.');
  }

  const dateKey = todayDateOnly().replaceAll('-', '');
  const subject = packageReference || String(unitCode || 'UNIT').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  return `CASH-${dateKey}-${subject}-P${String(numericPaymentId).padStart(4, '0')}`;
};

export const mapPaymentRow = (row = {}) => ({
  settlement: readFullPaymentSettlement(row.lot_project_payment_settlement_json),
  principalPayment: principalPaymentSummary(row.lot_project_payment_principal_json),
  id: row.lot_project_payment_id,
  paymentId: row.lot_project_payment_id,
  storageCode: row.lot_project_payment_storage_code || null,
  soaRowId: row.effective_schedule_id ?? row.lot_project_payment_schedule_id,
  paymentType: getPaymentTypeLabel(row.lot_project_payment_type),
  paymentTypeValue: row.lot_project_payment_type,
  scheduleDescription: row.schedule_description || '-',
  type: getPaymentTypeLabel(row.lot_project_payment_type),
  method: row.lot_project_payment_method || '-',
  bankName: row.lot_project_payment_bank_name || '',
  accountNumber: row.lot_project_payment_account_number || '',
  receivedFrom: row.lot_project_payment_received_from ?? null,
  amount: Number(row.lot_project_payment_amount || 0),
  paymentDate: plainDate(row.lot_project_payment_date),
  referenceId: row.lot_project_payment_reference_id || '-',
  verifiedBy: row.verified_by_name || '-',
  verifiedAt: formatDateTime(row.lot_project_payment_verified_at),
  status: row.lot_project_payment_status || 'Verified',
  paymentProofCount: Number(row.payment_proof_count || 0),
  penaltyWaiver: row.payment_penalty_relief_id ? {
    id: Number(row.payment_penalty_relief_id),
    penaltyReliefId: Number(row.payment_penalty_relief_id),
    reliefType: row.payment_penalty_relief_type || 'full_waiver',
    reliefAmount: Number(row.payment_penalty_relief_amount || 0),
    effectiveDate: plainDate(row.payment_penalty_effective_date || row.lot_project_payment_date),
    reason: row.payment_penalty_reason || '',
    internalNotes: row.payment_penalty_internal_notes || '',
    status: row.payment_penalty_status || 'active',
  } : null,
  acknowledgementSignedCopy: row.ack_signed_copy_id ? {
    id: Number(row.ack_signed_copy_id),
    signedCopyId: Number(row.ack_signed_copy_id),
    fileName: row.ack_signed_copy_file_name || 'Signed acknowledgement receipt',
    fileType: row.ack_signed_copy_file_type || '',
    fileSize: Number(row.ack_signed_copy_file_size || 0),
    version: Number(row.ack_signed_copy_version || 1),
    malwareScanStatus: String(row.ack_signed_copy_scan_status || 'not_scanned').toLowerCase(),
    uploadedAt: formatDateTime(row.ack_signed_copy_uploaded_at),
  } : null,
  createdAt: formatDateTime(row.lot_project_payment_created_at),
  updatedAt: formatDateTime(row.lot_project_payment_updated_at),
});

export const getListingPayments = async (
  connection,
  lotProjectId,
  listingId,
  clientProfileId = 0,
  accountId = 0
) => {
  if (!(await tableExists(connection, 'lot_project_payments'))) return [];

  const selectedAccountId = Number(accountId || 0);
  if (selectedAccountId && !(await columnExists(connection, 'lot_project_payments', 'lot_project_account_id'))) {
    throw Object.assign(new Error('Buyer-account payment migration is incomplete.'), { statusCode: 500 });
  }

  const hasPaymentProofs = await tableExists(connection, 'lot_project_payment_proofs');
  const hasPaymentAllocations = await tableExists(connection, 'lot_project_payment_allocations');
  const hasAcknowledgementSignedCopies = await tableExists(connection, 'lot_project_payment_acknowledgement_files');
  const hasPenaltyReliefs = await tableExists(connection, 'lot_project_penalty_reliefs');
  const hasPaymentLinkedPenaltyReliefs = hasPenaltyReliefs &&
    await columnExists(connection, 'lot_project_penalty_reliefs', 'lot_project_payment_id') &&
    await columnExists(connection, 'lot_project_penalty_reliefs', 'effective_date');
  const proofCountSelect = hasPaymentProofs
    ? `(SELECT COUNT(*) FROM lot_project_payment_proofs proof WHERE proof.lot_project_payment_id = p.lot_project_payment_id AND proof.proof_status = 'active') AS payment_proof_count,`
    : `0 AS payment_proof_count,`;
  const penaltyWaiverSelect = hasPaymentLinkedPenaltyReliefs
    ? `payment_relief.penalty_relief_id AS payment_penalty_relief_id,
       payment_relief.relief_type AS payment_penalty_relief_type,
       payment_relief.relief_amount AS payment_penalty_relief_amount,
       payment_relief.effective_date AS payment_penalty_effective_date,
       payment_relief.reason AS payment_penalty_reason,
       payment_relief.internal_notes AS payment_penalty_internal_notes,
       payment_relief.status AS payment_penalty_status,`
    : `NULL AS payment_penalty_relief_id,
       NULL AS payment_penalty_relief_type,
       0 AS payment_penalty_relief_amount,
       NULL AS payment_penalty_effective_date,
       NULL AS payment_penalty_reason,
       NULL AS payment_penalty_internal_notes,
       NULL AS payment_penalty_status,`;
  const acknowledgementSignedSelect = hasAcknowledgementSignedCopies
    ? `ack_file.lot_project_payment_acknowledgement_file_id AS ack_signed_copy_id,
       ack_file.file_name AS ack_signed_copy_file_name,
       ack_file.file_mime_type AS ack_signed_copy_file_type,
       ack_file.file_size_bytes AS ack_signed_copy_file_size,
       ack_file.file_version AS ack_signed_copy_version,
       ack_file.malware_scan_status AS ack_signed_copy_scan_status,
       ack_file.created_at AS ack_signed_copy_uploaded_at,`
    : `NULL AS ack_signed_copy_id,
       NULL AS ack_signed_copy_file_name,
       NULL AS ack_signed_copy_file_type,
       0 AS ack_signed_copy_file_size,
       NULL AS ack_signed_copy_version,
       NULL AS ack_signed_copy_scan_status,
       NULL AS ack_signed_copy_uploaded_at,`;
  const penaltyWaiverJoin = hasPaymentLinkedPenaltyReliefs
    ? `LEFT JOIN (
         SELECT lot_project_payment_id, MAX(penalty_relief_id) AS latest_relief_id
         FROM lot_project_penalty_reliefs
         WHERE relief_type IN ('full_waiver', 'partial_waiver')
           AND lot_project_payment_id IS NOT NULL
         GROUP BY lot_project_payment_id
       ) latest_payment_relief
         ON latest_payment_relief.lot_project_payment_id = p.lot_project_payment_id
       LEFT JOIN lot_project_penalty_reliefs payment_relief
         ON payment_relief.penalty_relief_id = latest_payment_relief.latest_relief_id`
    : '';
  // Keep this TiDB-safe: do not use an outer-reference scalar subquery inside
  // the JOIN condition. Pre-aggregate the latest active file per payment, then
  // join the concrete file row by its primary key.
  const acknowledgementSignedJoin = hasAcknowledgementSignedCopies
    ? `LEFT JOIN (
         SELECT
           lot_project_payment_id,
           MAX(lot_project_payment_acknowledgement_file_id) AS latest_file_id
         FROM lot_project_payment_acknowledgement_files
         WHERE file_status = 'active'
         GROUP BY lot_project_payment_id
       ) latest_ack_file
         ON latest_ack_file.lot_project_payment_id = p.lot_project_payment_id
       LEFT JOIN lot_project_payment_acknowledgement_files ack_file
         ON ack_file.lot_project_payment_acknowledgement_file_id = latest_ack_file.latest_file_id`
    : '';
  const primaryAllocationSelect = hasPaymentAllocations
    ? `COALESCE(primary_allocation.lot_project_payment_schedule_id, p.lot_project_payment_schedule_id) AS effective_schedule_id,`
    : `p.lot_project_payment_schedule_id AS effective_schedule_id,`;
  const primaryAllocationJoin = hasPaymentAllocations
    ? `LEFT JOIN (
         SELECT lot_project_payment_id, MIN(lot_project_payment_allocation_id) AS primary_allocation_id
         FROM lot_project_payment_allocations
         GROUP BY lot_project_payment_id
       ) first_payment_allocation
         ON first_payment_allocation.lot_project_payment_id = p.lot_project_payment_id
       LEFT JOIN lot_project_payment_allocations primary_allocation
         ON primary_allocation.lot_project_payment_allocation_id = first_payment_allocation.primary_allocation_id`
    : '';
  const effectiveScheduleJoinId = hasPaymentAllocations
    ? 'COALESCE(primary_allocation.lot_project_payment_schedule_id, p.lot_project_payment_schedule_id)'
    : 'p.lot_project_payment_schedule_id';


  const [rows] = await connection.query(
    `
      SELECT
        p.*,
        ${primaryAllocationSelect}
        ps.description AS schedule_description,
        ${proofCountSelect}
        ${penaltyWaiverSelect}
        ${acknowledgementSignedSelect}
        TRIM(CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name)) AS verified_by_name
      FROM lot_project_payments p
      ${primaryAllocationJoin}
      LEFT JOIN lot_project_payment_schedules ps
        ON ps.lot_project_payment_schedule_id = ${effectiveScheduleJoinId}
       AND (? = 0 OR ps.lot_project_account_id = ?)
      ${penaltyWaiverJoin}
      ${acknowledgementSignedJoin}
      LEFT JOIN users u
        ON u.id = p.lot_project_payment_verified_by_user_id
      WHERE p.lot_project_id = ?
        AND p.lot_project_listing_id = ?
        AND (? = 0 OR p.lot_project_client_profile_id = ?)
        AND (? = 0 OR p.lot_project_account_id = ?)
        AND p.lot_project_payment_status = 'Verified'
      ORDER BY p.lot_project_payment_date DESC, p.lot_project_payment_id DESC
    `,
    [
      selectedAccountId,
      selectedAccountId,
      lotProjectId,
      listingId,
      Number(clientProfileId || 0),
      Number(clientProfileId || 0),
      selectedAccountId,
      selectedAccountId,
    ]
  );

  return rows.map(mapPaymentRow);
};


const getScheduleAmountPaid = (row = {}) => roundMoneyValue(row.amount_paid ?? row.amountPaid ?? 0);

const getSchedulePaidPrincipal = (row = {}) => {
  const amountPaid = getScheduleAmountPaid(row);
  if (amountPaid <= 0.009) return 0;

  const explicit = Number(row.paid_principal_amount ?? row.paidPrincipalAmount ?? 0);
  if (explicit > 0 && explicit <= amountPaid + 0.009) return roundMoneyValue(explicit);

  const penalty = Number(row.penalty_amount ?? row.penalty ?? 0);
  const interest = Number(row.interest_amount ?? row.interest ?? 0);
  const principalDue = Number(row.principal_amount ?? row.principalAmount ?? row.due_amount ?? row.dueAmount ?? 0);
  return roundMoneyValue(Math.min(Math.max(amountPaid - penalty - interest, 0), Math.max(principalDue, 0)));
};

/**
 * Keeps the original monthly amount, applies balloon payments to the financed
 * principal, and removes unused monthly rows from the end of the schedule.
 * Rows that already have a payment remain historical and are not rewritten
 * into balloon allocations.
 */
export const buildBalloonAdjustedMonthlyRows = (
  monthlyRows = [],
  terms = {},
  balloonPrincipal = 0
) => {
  const rows = [...monthlyRows];
  const fixedMonthlyAmount = roundMoneyValue(
    terms.monthlyAmortization ||
      rows.find((row) => Number(row.monthly_amortization_amount || row.monthlyAmortizationAmount || row.due_amount || row.dueAmount || 0) > 0)
        ?.monthly_amortization_amount ||
      rows.find((row) => Number(row.due_amount || row.dueAmount || 0) > 0)?.due_amount ||
      0
  );
  const monthlyRate = Number(terms.annualInterestRate || 0) / 100 / 12;
  const lastHistoricalIndex = rows.reduce(
    (lastIndex, row, index) => (getScheduleAmountPaid(row) > 0 ? index : lastIndex),
    -1
  );

  let projectedBalance = roundMoneyValue(Math.max(Number(terms.financedBalance || 0), 0));
  let balloonApplied = false;
  let activeTerms = 0;

  const adjustedRows = rows.map((row, index) => {
    const amountPaid = getScheduleAmountPaid(row);

    if (!balloonApplied && index === lastHistoricalIndex + 1) {
      projectedBalance = roundMoneyValue(
        Math.max(projectedBalance - Number(balloonPrincipal || 0), 0)
      );
      balloonApplied = true;
    }

    if (index <= lastHistoricalIndex) {
      const interest = roundMoneyValue(Number(row.interest_amount ?? row.interest ?? 0));
      const dueAmount = roundMoneyValue(
        Number(row.due_amount ?? row.dueAmount ?? fixedMonthlyAmount ?? 0)
      );
      const storedPrincipal = Number(row.principal_amount ?? row.principalAmount);
      const principalAmount = roundMoneyValue(
        Math.min(
          Number.isFinite(storedPrincipal) && storedPrincipal > 0
            ? storedPrincipal
            : Math.max(dueAmount - interest, 0),
          projectedBalance
        )
      );

      projectedBalance = roundMoneyValue(Math.max(projectedBalance - principalAmount, 0));
      activeTerms += 1;

      return {
        ...row,
        dueAmount,
        interest,
        principalAmount,
        monthlyAmortizationAmount: dueAmount,
        cancelled: false,
      };
    }

    if (projectedBalance <= 0.009) {
      return {
        ...row,
        dueAmount: 0,
        interest: 0,
        principalAmount: 0,
        monthlyAmortizationAmount: 0,
        cancelled: true,
      };
    }

    const interest = roundMoneyValue(projectedBalance * monthlyRate);
    const normalPrincipal = roundMoneyValue(Math.max(fixedMonthlyAmount - interest, 0));
    const isFinalRow = index === rows.length - 1 || normalPrincipal + 0.009 >= projectedBalance;
    const principalAmount = roundMoneyValue(
      isFinalRow ? projectedBalance : Math.min(normalPrincipal, projectedBalance)
    );
    const dueAmount = roundMoneyValue(
      isFinalRow ? principalAmount + interest : fixedMonthlyAmount
    );

    projectedBalance = roundMoneyValue(Math.max(projectedBalance - principalAmount, 0));
    activeTerms += 1;

    return {
      ...row,
      dueAmount,
      interest,
      principalAmount,
      monthlyAmortizationAmount: dueAmount,
      cancelled: false,
    };
  });

  if (!balloonApplied) {
    projectedBalance = roundMoneyValue(
      Math.max(projectedBalance - Number(balloonPrincipal || 0), 0)
    );
  }

  return {
    rows: adjustedRows,
    activeTerms,
    cancelledTerms: Math.max(rows.length - activeTerms, 0),
    lastHistoricalIndex,
    balloonApplyIndex: Math.min(lastHistoricalIndex + 1, rows.length),
    remainingProjectedBalance: projectedBalance,
    fixedMonthlyAmount,
  };
};

export const getVerifiedBalloonPayments = async (
  connection,
  listing,
  { excludePaymentId = 0, throughDate = null } = {}
) => {
  if (!(await tableExists(connection, 'lot_project_payments'))) return [];

  const [rows] = await connection.query(
    `
      SELECT
        lot_project_payment_id,
        lot_project_payment_amount,
        lot_project_payment_date,
        lot_project_payment_reference_id
      FROM lot_project_payments
      WHERE lot_project_id = ?
        AND lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
        AND (? = 0 OR lot_project_account_id = ?)
        AND lot_project_payment_type = 'balloon'
        AND lot_project_payment_status = 'Verified'
        AND (? = 0 OR lot_project_payment_id <> ?)
        AND (? IS NULL OR lot_project_payment_date <= ?)
      ORDER BY lot_project_payment_date ASC, lot_project_payment_id ASC
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(excludePaymentId || 0),
      Number(excludePaymentId || 0),
      throughDate ? plainDate(throughDate, null) : null,
      throughDate ? plainDate(throughDate, null) : null,
    ]
  );

  return rows;
};

export const hasLegacyBalloonAllocations = async (connection, listing) => {
  if (
    !(await tableExists(connection, 'lot_project_payment_allocations')) ||
    !(await tableExists(connection, 'lot_project_payments'))
  ) {
    return false;
  }

  const [rows] = await connection.query(
    `
      SELECT 1
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payments payment
        ON payment.lot_project_payment_id = allocation.lot_project_payment_id
      WHERE payment.lot_project_id = ?
        AND payment.lot_project_listing_id = ?
        AND (? = 0 OR payment.lot_project_client_profile_id = ?)
        AND (? = 0 OR payment.lot_project_account_id = ?)
        AND payment.lot_project_payment_type = 'balloon'
      LIMIT 1
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  return rows.length > 0;
};

const removeLegacyBalloonAllocations = async (connection, listing) => {
  if (!(await hasLegacyBalloonAllocations(connection, listing))) return false;

  const [affectedRows] = await connection.query(
    `
      SELECT DISTINCT allocation.lot_project_payment_schedule_id
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payments payment
        ON payment.lot_project_payment_id = allocation.lot_project_payment_id
      WHERE payment.lot_project_id = ?
        AND payment.lot_project_listing_id = ?
        AND (? = 0 OR payment.lot_project_client_profile_id = ?)
        AND (? = 0 OR payment.lot_project_account_id = ?)
        AND payment.lot_project_payment_type = 'balloon'
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  await connection.query(
    `
      DELETE allocation
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payments payment
        ON payment.lot_project_payment_id = allocation.lot_project_payment_id
      WHERE payment.lot_project_id = ?
        AND payment.lot_project_listing_id = ?
        AND (? = 0 OR payment.lot_project_client_profile_id = ?)
        AND (? = 0 OR payment.lot_project_account_id = ?)
        AND payment.lot_project_payment_type = 'balloon'
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  for (const affected of affectedRows) {
    const scheduleId = Number(affected.lot_project_payment_schedule_id || 0);
    if (!scheduleId) continue;

    const [remainingAllocations] = await connection.query(
      `
        SELECT
          allocation.applied_amount,
          payment.lot_project_payment_date,
          payment.lot_project_payment_reference_id,
          payment.lot_project_payment_id
        FROM lot_project_payment_allocations allocation
        INNER JOIN lot_project_payments payment
          ON payment.lot_project_payment_id = allocation.lot_project_payment_id
        WHERE allocation.lot_project_payment_schedule_id = ?
          AND payment.lot_project_payment_status = 'Verified'
          AND payment.lot_project_payment_type <> 'balloon'
        ORDER BY payment.lot_project_payment_date ASC, payment.lot_project_payment_id ASC
      `,
      [scheduleId]
    );

    const restoredPaid = roundMoneyValue(
      remainingAllocations.reduce(
        (sum, allocation) => sum + Number(allocation.applied_amount || 0),
        0
      )
    );
    const latest = remainingAllocations[remainingAllocations.length - 1];

    await connection.query(
      `
        UPDATE lot_project_payment_schedules
        SET amount_paid = ?,
            date_paid = ?,
            reference_id = ?,
            schedule_status = ?
        WHERE lot_project_payment_schedule_id = ?
      `,
      [
        restoredPaid,
        restoredPaid > 0 ? latest?.lot_project_payment_date || null : null,
        restoredPaid > 0 ? latest?.lot_project_payment_reference_id || null : null,
        restoredPaid > 0 ? 'Partial' : 'Unpaid',
        scheduleId,
      ]
    );
  }

  return true;
};

export const getBalloonPrincipalCapacity = async (
  connection,
  listing,
  { excludePaymentId = 0 } = {}
) => {
  await removeLegacyBalloonAllocations(connection, listing);

  const [scheduleRows] = await connection.query(
    `
      SELECT s.*
      FROM lot_project_payment_schedules s
      WHERE s.lot_project_id = ?
        AND s.lot_project_listing_id = ?
        AND (? = 0 OR s.lot_project_client_profile_id = ?)
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
      ORDER BY s.due_date ASC, s.lot_project_payment_schedule_id ASC
    `,
    [listing.lot_project_id, listing.lot_project_listing_id, Number(listing.lot_project_client_profile_id || 0), Number(listing.lot_project_client_profile_id || 0)]
  );

  const [profileRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_client_profiles
      WHERE lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
      ORDER BY (lot_project_client_profile_status = 'active') DESC, lot_project_client_profile_id DESC
      LIMIT 1
    `,
    [listing.lot_project_listing_id, Number(listing.lot_project_client_profile_id || 0), Number(listing.lot_project_client_profile_id || 0)]
  );

  const clientProfile = { ...(listing || {}), ...(profileRows[0] || {}) };
  const terms = getComputedSoaTerms(clientProfile, scheduleRows);
  const paidMonthlyPrincipal = roundMoneyValue(
    scheduleRows
      .filter((row) => getStoredScheduleType(row) === 'monthly')
      .reduce((sum, row) => sum + getSchedulePaidPrincipal(row), 0)
  );
  const balloonRows = await getVerifiedBalloonPayments(connection, listing, {
    excludePaymentId,
  });
  const existingBalloonPrincipal = roundMoneyValue(
    balloonRows.reduce(
      (sum, payment) => sum + Number(payment.lot_project_payment_amount || 0),
      0
    )
  );

  return roundMoneyValue(
    Math.max(
      Number(terms.financedBalance || 0) - paidMonthlyPrincipal - existingBalloonPrincipal,
      0
    )
  );
};

export const getLatestPrincipalPayment = async (connection, listing, { excludePaymentId = null, throughDate = null } = {}) => {
  if (!listing.lot_project_account_id) return null;
  const [[row]] = await connection.query(
    `SELECT p.* FROM lot_project_payments p
     WHERE lot_project_account_id = ? AND lot_project_payment_type = 'extra_principal' AND lot_project_payment_status = 'Verified'
       AND (? IS NULL OR lot_project_payment_id <> ?) AND (? IS NULL OR lot_project_payment_date <= ?)
     ORDER BY lot_project_payment_date DESC, lot_project_payment_id DESC LIMIT 1`,
    [listing.lot_project_account_id, excludePaymentId, excludePaymentId, throughDate, throughDate],
  );
  const record = readPrincipalPayment(row?.lot_project_payment_principal_json);
  return record ? { ...record, paymentId: Number(row.lot_project_payment_id) } : null;
};

export const recomputeListingScheduleBalances = async (connection, listing, { asOfDate = todayDateOnly() } = {}) => {
  const cleanAsOfDate = plainDate(asOfDate, todayDateOnly());
  const checkpoint = await getLatestPrincipalPayment(connection, listing);
  if (!checkpoint) await removeLegacyBalloonAllocations(connection, listing);

  const [rows] = await connection.query(
    `
      SELECT s.*
      FROM lot_project_payment_schedules s
      WHERE s.lot_project_id = ?
        AND s.lot_project_listing_id = ?
        AND (? = 0 OR s.lot_project_client_profile_id = ?)
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
      ORDER BY
        CASE WHEN s.due_date IS NULL THEN 1 ELSE 0 END,
        s.due_date ASC,
        s.lot_project_payment_schedule_id ASC
    `,
    [listing.lot_project_id, listing.lot_project_listing_id, Number(listing.lot_project_client_profile_id || 0), Number(listing.lot_project_client_profile_id || 0)]
  );

  const [clientProfileRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_client_profiles
      WHERE lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
      ORDER BY (lot_project_client_profile_status = 'active') DESC, lot_project_client_profile_id DESC
      LIMIT 1
    `,
    [listing.lot_project_listing_id, Number(listing.lot_project_client_profile_id || 0), Number(listing.lot_project_client_profile_id || 0)]
  );

  const clientProfile = { ...(listing || {}), ...(clientProfileRows[0] || {}) };
  const terms = getComputedSoaTerms(clientProfile, rows);
  const balloonPayments = checkpoint ? [] : await getVerifiedBalloonPayments(connection, listing, { throughDate: cleanAsOfDate });
  const balloonPrincipal = roundMoneyValue(
    balloonPayments.reduce(
      (sum, payment) => sum + Number(payment.lot_project_payment_amount || 0),
      0
    )
  );
  const monthlyRows = rows.filter((row) => getStoredScheduleType(row) === 'monthly');
  const adjustedMonthly = checkpoint ? null : buildBalloonAdjustedMonthlyRows(
    monthlyRows,
    terms,
    balloonPrincipal
  );
  const monthlyAdjustments = new Map(
    (adjustedMonthly?.rows || []).map((row) => [
      Number(row.lot_project_payment_schedule_id || row.scheduleId || row.id || 0),
      row,
    ])
  );

  let runningBalance = checkpoint?.summary.principalAfter ?? roundMoneyValue(terms.principalTcp ?? terms.tcp ?? 0);
  const preservedScheduleIds = new Set(checkpoint?.preserved);
  let monthlyIndex = 0;
  let balloonApplied = false;
  const today = cleanAsOfDate;
  const hasPaidColumns = await columnExists(
    connection,
    'lot_project_payment_schedules',
    'paid_principal_amount'
  );
  const hasInterestColumn = await columnExists(
    connection,
    'lot_project_payment_schedules',
    'interest_amount'
  );
  const hasPrincipalColumn = await columnExists(
    connection,
    'lot_project_payment_schedules',
    'principal_amount'
  );
  const hasMonthlyAmountColumn = await columnExists(
    connection,
    'lot_project_payment_schedules',
    'monthly_amortization_amount'
  );
  const hasCalculatedPenaltyColumn = await columnExists(
    connection,
    'lot_project_payment_schedules',
    'calculated_penalty_amount'
  );

  for (const row of rows) {
    const scheduleType = getStoredScheduleType(row);
    const scheduleId = Number(row.lot_project_payment_schedule_id || 0);
    const isCancelled = String(row.schedule_status || '').toLowerCase() === 'cancelled';
    if (checkpoint && (!row.due_date || plainDate(row.due_date) <= checkpoint.summary.effectiveDate || preservedScheduleIds.has(scheduleId))) continue;

    // A waived separate LMF stays cancelled. Recomputing principal balances must
    // not reactivate a non-monthly row that was intentionally removed.
    if (isCancelled && scheduleType !== 'monthly') continue;

    if (
      scheduleType === 'monthly' &&
      !balloonApplied &&
      monthlyIndex === adjustedMonthly?.balloonApplyIndex
    ) {
      runningBalance = roundMoneyValue(
        Math.max(runningBalance - balloonPrincipal, 0)
      );
      balloonApplied = true;
    }

    const beginningBalance = runningBalance;
    const adjustment = scheduleType === 'monthly'
      ? monthlyAdjustments.get(scheduleId)
      : null;

    if (scheduleType === 'monthly' && adjustment?.cancelled) {
      const setColumns = [
        'beginning_balance = ?',
        'ending_balance = ?',
        'due_amount = 0',
        'penalty_amount = 0',
        'amount_paid = 0',
        'date_paid = NULL',
        'reference_id = NULL',
        "schedule_status = 'Cancelled'",
      ];
      const values = [beginningBalance, beginningBalance];

      if (hasInterestColumn) setColumns.push('interest_amount = 0');
      if (hasPrincipalColumn) setColumns.push('principal_amount = 0');
      if (hasMonthlyAmountColumn) setColumns.push('monthly_amortization_amount = 0');
      if (hasCalculatedPenaltyColumn) setColumns.push('calculated_penalty_amount = 0');
      if (hasPaidColumns) {
        setColumns.push(
          'paid_penalty_amount = 0',
          'paid_interest_amount = 0',
          'paid_principal_amount = 0'
        );
      }

      await connection.query(
        `
          UPDATE lot_project_payment_schedules
          SET ${setColumns.join(',\n              ')}
          WHERE lot_project_payment_schedule_id = ?
        `,
        [...values, scheduleId]
      );

      monthlyIndex += 1;
      continue;
    }

    const dueAmount = adjustment
      ? roundMoneyValue(adjustment.dueAmount)
      : roundMoneyValue(row.due_amount || 0);
    const interestDue = adjustment
      ? roundMoneyValue(adjustment.interest)
      : roundMoneyValue(row.interest_amount || 0);
    const isLegalMiscFee = scheduleType === 'legal_misc';
    const principalDue = isLegalMiscFee
      ? 0
        : adjustment
          ? roundMoneyValue(adjustment.principalAmount)
        : scheduleType === 'reservation'
          // Older schedules stored 0 principal on installment reservation rows.
          ? roundMoneyValue(row.due_amount || 0)
          : roundMoneyValue(row.principal_amount ?? row.due_amount ?? 0);
    const monthlyAmount = adjustment
      ? roundMoneyValue(adjustment.monthlyAmortizationAmount || dueAmount)
      : roundMoneyValue(row.monthly_amortization_amount ?? row.due_amount ?? 0);
    const paidAmount = roundMoneyValue(row.amount_paid || 0);
    const penaltyDue = roundMoneyValue(row.penalty_amount || 0);
    const calculationRow = {
      ...row,
      due_amount: dueAmount,
      interest_amount: interestDue,
      principal_amount: principalDue,
      monthly_amortization_amount: monthlyAmount,
    };
    const discountInfo = getStoredRowDiscountInfo(calculationRow, clientProfile);

    let remainingPaid = paidAmount;
    const paidPenalty = roundMoneyValue(Math.min(remainingPaid, penaltyDue));
    remainingPaid = roundMoneyValue(Math.max(remainingPaid - paidPenalty, 0));

    const paidInterest = roundMoneyValue(Math.min(remainingPaid, interestDue));
    remainingPaid = roundMoneyValue(Math.max(remainingPaid - paidInterest, 0));

    const principalCashDue = isLegalMiscFee
      ? 0
      : roundMoneyValue(
          Math.max(discountInfo.cashDueAmount - penaltyDue - interestDue, 0)
        );
    const paidPrincipal = isLegalMiscFee
      ? 0
      : roundMoneyValue(
          Math.min(remainingPaid, principalCashDue, runningBalance)
        );
    const discountCredit = !isLegalMiscFee && discountInfo.discountAmount > 0 && paidPrincipal > 0
      ? roundMoneyValue(
          Math.min(
            discountInfo.discountAmount,
            discountInfo.discountAmount *
              Math.min(paidPrincipal / Math.max(principalCashDue, 1), 1)
          )
        )
      : 0;
    const principalReduction = isLegalMiscFee
      ? 0
      : roundMoneyValue(
          Math.min(paidPrincipal + discountCredit, runningBalance)
        );
    runningBalance = roundMoneyValue(
      Math.max(runningBalance - principalReduction, 0)
    );

    const totalDue = roundMoneyValue(discountInfo.cashDueAmount);
    const dueDate = plainDate(row.due_date, null);
    const nextStatus = paidAmount <= 0.009
      ? (dueDate && dueDate < today ? 'Overdue' : 'Unpaid')
      : paidAmount + 0.009 >= totalDue
        ? 'Paid'
        : 'Partial';

    const setColumns = [
      'beginning_balance = ?',
      'ending_balance = ?',
      'due_amount = ?',
      'schedule_status = ?',
    ];
    const values = [beginningBalance, runningBalance, dueAmount, nextStatus];

    if (hasInterestColumn) {
      setColumns.push('interest_amount = ?');
      values.push(interestDue);
    }
    if (hasPrincipalColumn) {
      setColumns.push('principal_amount = ?');
      values.push(principalDue);
    }
    if (hasMonthlyAmountColumn) {
      setColumns.push('monthly_amortization_amount = ?');
      values.push(monthlyAmount);
    }
    if (hasPaidColumns) {
      setColumns.push(
        'paid_penalty_amount = ?',
        'paid_interest_amount = ?',
        'paid_principal_amount = ?'
      );
      values.push(paidPenalty, paidInterest, paidPrincipal);
    }

    await connection.query(
      `
        UPDATE lot_project_payment_schedules
        SET ${setColumns.join(',\n            ')}
        WHERE lot_project_payment_schedule_id = ?
      `,
      [...values, scheduleId]
    );

    if (scheduleType === 'monthly') monthlyIndex += 1;
  }

  return {
    balloonPrincipal,
    activeMonthlyTerms: adjustedMonthly?.activeTerms ?? monthlyRows.length,
    cancelledMonthlyTerms: adjustedMonthly?.cancelledTerms ?? 0,
  };
};

export const getFullPaymentSettlement = async (connection, listing, paymentDate, review = {}) => {
  const [profiles] = await connection.query('SELECT * FROM lot_project_client_profiles WHERE lot_project_client_profile_id = ?', [listing.lot_project_client_profile_id]);
  const profile = { ...listing, ...profiles[0] };
  const rows = await getExistingSoaScheduleRows(connection, listing.lot_project_id, listing.lot_project_listing_id, listing.lot_project_client_profile_id, listing.lot_project_account_id);
  const snapshots = await getListingPenaltySnapshots(connection, listing.lot_project_id, listing.lot_project_listing_id, profile, rows, paymentDate);
  const quote = calculateFullPaymentSettlement({ rows, snapshots, paymentDate, review, legalMiscFeeMode: getComputedSoaTerms(profile, rows).legalMiscFeeMode });
  const [laterPayments] = await connection.query(
    `SELECT lot_project_payment_id FROM lot_project_payments WHERE lot_project_id = ? AND lot_project_listing_id = ?
     AND lot_project_account_id = ? AND lot_project_payment_status = 'Verified' AND lot_project_payment_date > ? LIMIT 1`,
    [listing.lot_project_id, listing.lot_project_listing_id, listing.lot_project_account_id, paymentDate]
  );
  if (laterPayments.length) quote.reviewReasons.push('Verified payments exist after this settlement date. Review payment chronology before settling.');
  if (!(await columnExists(connection, 'lot_project_payments', 'lot_project_payment_settlement_json'))) quote.reviewReasons.push('Apply the Full Payment settlement database migration before posting.');
  quote.reviewRequired = quote.reviewReasons.length > 0;
  return quote;
};

export const restoreFullPaymentSettlement = async (connection, listing, payment) => {
  const settlement = readFullPaymentSettlement(payment?.lot_project_payment_settlement_json);
  if (!settlement) return;
  const activeRows = await getExistingSoaScheduleRows(connection, listing.lot_project_id, listing.lot_project_listing_id, listing.lot_project_client_profile_id, listing.lot_project_account_id, { includeCancelled: true });
  const activeIds = new Set(activeRows.map((row) => Number(row.lot_project_payment_schedule_id)));
  for (const row of settlement.rows) {
    if (row.interestAdjustment <= 0 || !activeIds.has(row.scheduleId)) continue;
    await connection.query(
      `UPDATE lot_project_payment_schedules s SET due_amount = ?, interest_amount = ?, principal_amount = ?, monthly_amortization_amount = ?
       WHERE lot_project_payment_schedule_id = ? AND lot_project_id = ? AND lot_project_listing_id = ?
         AND lot_project_client_profile_id = ? AND lot_project_account_id = ?`,
      [row.originalDueAmount, row.originalInterestAmount, row.originalPrincipalAmount, row.originalMonthlyAmount,
        row.scheduleId, listing.lot_project_id, listing.lot_project_listing_id, listing.lot_project_client_profile_id, listing.lot_project_account_id]
    );
  }
};

export const applyPaymentToSchedules = async (connection, listing, paymentId, preferredScheduleId, amount, paymentDate, referenceId, paymentType, { allowCrossTypeOverflow = false } = {}) => {
  if (!(await tableExists(connection, 'lot_project_payment_allocations'))) {
    throw new Error('lot_project_payment_allocations table does not exist. Run the payments SOA migration first.');
  }

  if (String(paymentType || '').toLowerCase() === 'balloon') {
    // Balloon payments are principal reductions. They must never be spread over
    // monthly SOA rows or mark future installments as paid/advance.
    await recomputeListingScheduleBalances(connection, listing, { asOfDate: paymentDate });
    return { firstAppliedScheduleId: null };
  }

  const [clientProfileRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_client_profiles
      WHERE lot_project_client_profile_id = ?
      LIMIT 1
    `,
    [listing.lot_project_client_profile_id]
  );
  const clientProfile = { ...(listing || {}), ...(clientProfileRows[0] || {}) };

  const [scheduleRows] = await connection.query(
    `
      SELECT s.*
      FROM lot_project_payment_schedules s
      WHERE s.lot_project_id = ?
        AND s.lot_project_listing_id = ?
        AND (? = 0 OR s.lot_project_client_profile_id = ?)
        AND (? = 0 OR s.lot_project_account_id = ?)
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
      ORDER BY
        CASE WHEN lot_project_payment_schedule_id = ? THEN 0 ELSE 1 END,
        CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
        due_date ASC,
        lot_project_payment_schedule_id ASC
      FOR UPDATE
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
      preferredScheduleId || 0,
    ]
  );

  if (!scheduleRows.length) {
    throw new Error('No SOA schedule row is available for this listing.');
  }

  if (paymentType === 'full_payment') {
    const [payments] = await connection.query('SELECT * FROM lot_project_payments WHERE lot_project_payment_id = ?', [paymentId]);
    const settlement = readFullPaymentSettlement(payments[0]?.lot_project_payment_settlement_json);
    // NULL means a historical receipt: preserve its original cash and schedule.
    if (settlement) {
      for (const adjustment of settlement.rows) {
        const row = scheduleRows.find((item) => Number(item.lot_project_payment_schedule_id) === adjustment.scheduleId);
        if (!row) throw Object.assign(new Error('Settlement schedule changed. Review the payment before replaying it.'), { statusCode: 409 });
        if (adjustment.interestAdjustment <= 0) continue;
        if (Math.abs(Number(row.due_amount) - adjustment.originalDueAmount) > 0.009 || Math.abs(Number(row.interest_amount) - adjustment.originalInterestAmount) > 0.009) {
          throw Object.assign(new Error('Settlement interest changed. Review the payment before replaying it.'), { statusCode: 409 });
        }
        row.due_amount = roundMoneyValue(Number(row.due_amount) - adjustment.interestAdjustment);
        row.interest_amount = roundMoneyValue(Number(row.interest_amount) - adjustment.interestAdjustment);
        row.monthly_amortization_amount = row.due_amount;
        await connection.query('UPDATE lot_project_payment_schedules SET due_amount = ?, interest_amount = ?, monthly_amortization_amount = ? WHERE lot_project_payment_schedule_id = ?',
          [row.due_amount, row.interest_amount, row.monthly_amortization_amount, adjustment.scheduleId]);
      }
      const payable = getRemainingUnpaidScheduleBalance(scheduleRows, clientProfile);
      if (Math.abs(payable - Number(amount)) > 0.009) throw Object.assign(new Error('The settlement payoff changed. Refresh and review the Full Payment quote.'), { statusCode: 409 });
    }
  }

  const restrictedType = paymentTypeToStoredScheduleType(paymentType);
  const preferredRow = preferredScheduleId
    ? scheduleRows.find((row) => isSameScheduleId(row, preferredScheduleId))
    : null;
  const typeFilteredRows = restrictedType
    ? scheduleRows.filter((row) => getStoredScheduleType(row) === restrictedType || isSameScheduleId(row, preferredScheduleId))
    : scheduleRows;
  const strictTargets = preferredRow
    ? [preferredRow, ...typeFilteredRows.filter((row) => !isSameScheduleId(row, preferredRow.lot_project_payment_schedule_id))]
    : typeFilteredRows;
  const strictTargetIds = new Set(strictTargets.map((row) => Number(row.lot_project_payment_schedule_id || 0)));
  const overflowTargets = allowCrossTypeOverflow
    ? scheduleRows.filter((row) => !strictTargetIds.has(Number(row.lot_project_payment_schedule_id || 0)))
    : [];
  const orderedTargets = [...strictTargets, ...overflowTargets];

  let remaining = roundMoneyValue(Number(amount || 0));
  let firstAppliedScheduleId = null;

  for (const row of orderedTargets) {
    if (remaining <= 0) break;

    const totalDue = getStoredRowTotalDue(row, clientProfile);
    const currentPaid = Number(row.amount_paid || 0);
    const unpaidForRow = Math.max(totalDue - currentPaid, 0);

    if (unpaidForRow <= 0) continue;

    const appliedAmount = roundMoneyValue(Math.min(remaining, unpaidForRow));
    const nextPaid = roundMoneyValue(currentPaid + appliedAmount);
    const isPaid = nextPaid + 0.009 >= totalDue;
    // Financial schedule state remains Paid/Partial. The SOA display timing is
    // derived from payment allocations so the nearest upcoming obligation can
    // be Paid Early while later future obligations become Advance Payment.
    const nextStatus = isPaid ? 'Paid' : 'Partial';

    await connection.query(
      `
        UPDATE lot_project_payment_schedules
        SET amount_paid = ?,
            date_paid = ?,
            reference_id = ?,
            schedule_status = ?
        WHERE lot_project_payment_schedule_id = ?
      `,
      [nextPaid, paymentDate, referenceId, nextStatus, row.lot_project_payment_schedule_id]
    );

    await connection.query(
      `
        INSERT INTO lot_project_payment_allocations (
          lot_project_payment_id,
          lot_project_payment_schedule_id,
          applied_amount
        ) VALUES (?, ?, ?)
      `,
      [paymentId, row.lot_project_payment_schedule_id, appliedAmount]
    );

    if (!firstAppliedScheduleId) firstAppliedScheduleId = Number(row.lot_project_payment_schedule_id || 0) || null;
    remaining = roundMoneyValue(remaining - appliedAmount);
  }

  if (remaining > 0) {
    throw new Error(allowCrossTypeOverflow
      ? "Verified payment carryover exceeds the corrected unit's total remaining SOA balance."
      : 'Payment amount exceeds the remaining unpaid SOA balance for this payment type.');
  }

  await recomputeListingScheduleBalances(connection, listing, { asOfDate: paymentDate });
  return { firstAppliedScheduleId };
};


export const hasCrossTypePaymentAllocations = async (connection, listing) => {
  if (!(await tableExists(connection, 'lot_project_payment_allocations'))) return false;
  if (!(await tableExists(connection, 'lot_project_payments'))) return false;
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return false;

  const [rows] = await connection.query(
    `
      SELECT
        payment.lot_project_payment_type,
        schedule.description
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payments payment
        ON payment.lot_project_payment_id = allocation.lot_project_payment_id
      INNER JOIN lot_project_payment_schedules schedule
        ON schedule.lot_project_payment_schedule_id = allocation.lot_project_payment_schedule_id
      WHERE payment.lot_project_id = ?
        AND payment.lot_project_listing_id = ?
        AND (? = 0 OR payment.lot_project_client_profile_id = ?)
        AND (? = 0 OR payment.lot_project_account_id = ?)
        AND payment.lot_project_payment_status = 'Verified'
    `,
    [
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  return rows.some((row) => {
    const restrictedType = paymentTypeToStoredScheduleType(row.lot_project_payment_type);
    return Boolean(restrictedType && getStoredScheduleType(row) !== restrictedType);
  });
};


/**
 * Rebuilds all derived allocations from verified payment records in effective-date order.
 * This makes historical encoding deterministic even when old payments are entered out of order.
 * Payment records are source-of-truth; allocation/schedule state is derived.
 */
export const rebuildListingPaymentAllocationsChronologically = async (
  connection,
  listing,
  { finalAsOfDate = todayDateOnly(), allowCrossTypeOverflow = false, relinkPrimarySchedule = false, strictPaymentId = null } = {}
) => {
  if (!(await tableExists(connection, 'lot_project_payment_allocations'))) return;
  if (!(await tableExists(connection, 'lot_project_payments'))) return;
  if (!(await tableExists(connection, 'lot_project_payment_schedules'))) return;

  const projectId = Number(listing.lot_project_id || 0);
  const listingId = Number(listing.lot_project_listing_id || 0);
  const profileId = Number(listing.lot_project_client_profile_id || 0);
  const accountId = Number(listing.lot_project_account_id || 0);

  const [accountPayments] = await connection.query(
    `
      SELECT *
      FROM lot_project_payments
      WHERE lot_project_id = ?
        AND lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
        AND (? = 0 OR lot_project_account_id = ?)
        AND lot_project_payment_status = 'Verified'
      ORDER BY lot_project_payment_date ASC, lot_project_payment_id ASC
      FOR UPDATE
    `,
    [projectId, listingId, profileId, profileId, accountId, accountId]
  );

  const checkpoint = accountPayments.findLast(row => row.lot_project_payment_type === EXTRA_PRINCIPAL);
  const checkpointDate = checkpoint ? plainDate(checkpoint.lot_project_payment_date) : null;
  const preservedScheduleIds = new Set(readPrincipalPayment(checkpoint?.lot_project_payment_principal_json)?.preserved);
  const isAfterCheckpoint = (row) => !checkpoint
    || plainDate(row.lot_project_payment_date) > checkpointDate
    || (plainDate(row.lot_project_payment_date) === checkpointDate
      && Number(row.lot_project_payment_id) > Number(checkpoint.lot_project_payment_id));
  const verifiedPayments = accountPayments.filter(isAfterCheckpoint);
  const paymentIds = verifiedPayments.map((row) => Number(row.lot_project_payment_id || 0)).filter(Boolean);
  // Restore adjustments from both verified and voided settlements before replay.
  // This also handles the final receipt being voided, leaving no verified rows.
  if (await columnExists(connection, 'lot_project_payments', 'lot_project_payment_settlement_json')) {
    const [settlements] = await connection.query(
      `SELECT * FROM lot_project_payments WHERE lot_project_id = ? AND lot_project_listing_id = ?
       AND lot_project_client_profile_id = ? AND lot_project_account_id = ? AND lot_project_payment_settlement_json IS NOT NULL
       ORDER BY lot_project_payment_date DESC, lot_project_payment_id DESC`, [projectId, listingId, profileId, accountId]);
    for (const payment of settlements.filter(isAfterCheckpoint)) await restoreFullPaymentSettlement(connection, listing, payment);
  }
  if (paymentIds.length) {
    const placeholders = paymentIds.map(() => '?').join(', ');
    await connection.query(
      `DELETE FROM lot_project_payment_allocations WHERE lot_project_payment_id IN (${placeholders})`,
      paymentIds
    );
  }

  const paidColumns = [];
  if (await columnExists(connection, 'lot_project_payment_schedules', 'paid_penalty_amount')) paidColumns.push('paid_penalty_amount = 0');
  if (await columnExists(connection, 'lot_project_payment_schedules', 'paid_interest_amount')) paidColumns.push('paid_interest_amount = 0');
  if (await columnExists(connection, 'lot_project_payment_schedules', 'paid_principal_amount')) paidColumns.push('paid_principal_amount = 0');

  const replayRows = await getExistingSoaScheduleRows(connection, projectId, listingId, profileId, accountId, { includeCancelled: true });
  const replayIds = replayRows.filter(row => !Number(row.principal_prepayment_retired)
    && (!checkpoint || (row.due_date && plainDate(row.due_date) > checkpointDate
      && !preservedScheduleIds.has(Number(row.lot_project_payment_schedule_id)))))
    .map(row => Number(row.lot_project_payment_schedule_id));
  if (!replayIds.length) return;
  await connection.query(
    `
      UPDATE lot_project_payment_schedules s
      SET amount_paid = 0,
          date_paid = NULL,
          reference_id = NULL,
          schedule_status = CASE
            WHEN LOWER(COALESCE(s.description, '')) LIKE '%monthly%' THEN 'Unpaid'
            WHEN s.schedule_status = 'Cancelled' THEN 'Cancelled'
            ELSE 'Unpaid'
          END
          ${paidColumns.length ? `, ${paidColumns.join(', ')}` : ''}
      WHERE s.lot_project_payment_schedule_id IN (${replayIds.map(() => '?').join(', ')})
    `,
    replayIds
  );

  if (checkpoint) {
    const [preserved] = await connection.query(
      `SELECT a.lot_project_payment_schedule_id, SUM(a.applied_amount) AS paid,
              MAX(p.lot_project_payment_date) AS paid_on,
              SUBSTRING_INDEX(GROUP_CONCAT(p.lot_project_payment_reference_id
                ORDER BY p.lot_project_payment_date DESC, p.lot_project_payment_id DESC), ',', 1) AS reference_id
       FROM lot_project_payment_allocations a
       JOIN lot_project_payments p ON p.lot_project_payment_id = a.lot_project_payment_id
       WHERE a.lot_project_payment_schedule_id IN (?) AND p.lot_project_payment_status = 'Verified'
       GROUP BY a.lot_project_payment_schedule_id`, [replayIds],
    );
    for (const row of preserved) {
      await connection.query(
        `UPDATE lot_project_payment_schedules SET amount_paid = ?, date_paid = ?, reference_id = ?
         WHERE lot_project_payment_schedule_id = ?`, [row.paid, row.paid_on, row.reference_id, row.lot_project_payment_schedule_id],
      );
    }
  }

  const firstPaymentDate = verifiedPayments[0]?.lot_project_payment_date
    ? plainDate(verifiedPayments[0].lot_project_payment_date)
    : plainDate(finalAsOfDate, todayDateOnly());

  await recomputeListingScheduleBalances(connection, listing, { asOfDate: firstPaymentDate });
  await refreshListingPenaltyCache(connection, listing, firstPaymentDate);
  await recomputeListingScheduleBalances(connection, listing, { asOfDate: firstPaymentDate });

  for (const payment of verifiedPayments) {
    const paymentDate = plainDate(payment.lot_project_payment_date, firstPaymentDate);
    const paymentType = String(payment.lot_project_payment_type || '').toLowerCase();

    await recomputeListingScheduleBalances(connection, listing, { asOfDate: paymentDate });
    await refreshListingPenaltyCache(connection, listing, paymentDate);
    await recomputeListingScheduleBalances(connection, listing, { asOfDate: paymentDate });

    if (paymentType !== 'balloon') {
      const allocationResult = await applyPaymentToSchedules(
        connection,
        listing,
        Number(payment.lot_project_payment_id),
        payment.lot_project_payment_schedule_id,
        Number(payment.lot_project_payment_amount || 0),
        paymentDate,
        payment.lot_project_payment_reference_id,
        paymentType,
        { allowCrossTypeOverflow: allowCrossTypeOverflow && Number(payment.lot_project_payment_id) !== strictPaymentId }
      );
      if (relinkPrimarySchedule && allocationResult?.firstAppliedScheduleId) {
        await connection.query(
          `UPDATE lot_project_payments
           SET lot_project_payment_schedule_id = ?
           WHERE lot_project_payment_id = ?`,
          [allocationResult.firstAppliedScheduleId, Number(payment.lot_project_payment_id)]
        );
      }
    } else {
      await recomputeListingScheduleBalances(connection, listing, { asOfDate: paymentDate });
    }
  }

  const finalDate = plainDate(finalAsOfDate, todayDateOnly());
  await refreshListingPenaltyCache(connection, listing, finalDate);
  await recomputeListingScheduleBalances(connection, listing, { asOfDate: finalDate });
};

export const reversePaymentAllocations = async (connection, listing, paymentId) => {
  if (!(await tableExists(connection, 'lot_project_payment_allocations'))) return;

  const [clientProfileRows] = await connection.query(
    `
      SELECT *
      FROM lot_project_client_profiles
      WHERE lot_project_client_profile_id = ?
      LIMIT 1
    `,
    [listing.lot_project_client_profile_id]
  );
  const clientProfile = { ...(listing || {}), ...(clientProfileRows[0] || {}) };

  const [allocations] = await connection.query(
    `
      SELECT
        allocation.lot_project_payment_schedule_id,
        allocation.applied_amount,
        schedule.*
      FROM lot_project_payment_allocations allocation
      INNER JOIN lot_project_payment_schedules schedule
        ON schedule.lot_project_payment_schedule_id = allocation.lot_project_payment_schedule_id
      WHERE allocation.lot_project_payment_id = ?
        AND schedule.lot_project_id = ?
        AND schedule.lot_project_listing_id = ?
        AND (? = 0 OR schedule.lot_project_client_profile_id = ?)
        AND (? = 0 OR schedule.lot_project_account_id = ?)
      ORDER BY allocation.lot_project_payment_schedule_id ASC
      FOR UPDATE
    `,
    [
      paymentId,
      listing.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  for (const allocation of allocations) {
    const nextPaid = roundMoneyValue(
      Math.max(Number(allocation.amount_paid || 0) - Number(allocation.applied_amount || 0), 0)
    );
    const totalDue = getStoredRowTotalDue(allocation, clientProfile);
    const nextStatus = nextPaid <= 0
      ? 'Unpaid'
      : nextPaid + 0.009 >= totalDue
        ? 'Paid'
        : 'Partial';

    await connection.query(
      `
        UPDATE lot_project_payment_schedules
        SET amount_paid = ?,
            date_paid = CASE WHEN ? <= 0 THEN NULL ELSE date_paid END,
            reference_id = CASE WHEN ? <= 0 THEN NULL ELSE reference_id END,
            schedule_status = ?
        WHERE lot_project_payment_schedule_id = ?
      `,
      [nextPaid, nextPaid, nextPaid, nextStatus, allocation.lot_project_payment_schedule_id]
    );
  }

  await connection.query(
    `DELETE FROM lot_project_payment_allocations WHERE lot_project_payment_id = ?`,
    [paymentId]
  );

  await recomputeListingScheduleBalances(connection, listing);
};

export const getPaymentById = async (
  connection,
  project,
  listing,
  paymentId,
  { forUpdate = false } = {}
) => {
  const [rows] = await connection.query(
    `
      SELECT *
      FROM lot_project_payments
      WHERE lot_project_payment_id = ?
        AND lot_project_id = ?
        AND lot_project_listing_id = ?
        AND (? = 0 OR lot_project_client_profile_id = ?)
        AND (? = 0 OR lot_project_account_id = ?)
      LIMIT 1
      ${forUpdate ? 'FOR UPDATE' : ''}
    `,
    [
      paymentId,
      project.lot_project_id,
      listing.lot_project_listing_id,
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_client_profile_id || 0),
      Number(listing.lot_project_account_id || 0),
      Number(listing.lot_project_account_id || 0),
    ]
  );

  return rows[0] || null;
};

export const dateOrNull = (value) => {
  const clean = String(value || '').trim();
  return clean ? clean.slice(0, 10) : null;
};

export const parseMoneyValue = (value) => {
  if (value === undefined || value === null || value === '') return 0;
  const numberValue = Number(String(value).replace(/[^0-9.-]/g, ''));
  return Number.isNaN(numberValue) ? 0 : numberValue;
};

export const cleanBuyerType = (value) => {
  const clean = String(value || 'single').trim();
  return ['single', 'spouses', 'and_account'].includes(clean) ? clean : 'single';
};

export const cleanSecondBuyerRole = (value, buyerType) => {
  const clean = String(value || '').trim();
  if (['spouse', 'co_owner', 'second_buyer'].includes(clean)) return clean;
  return buyerType === 'spouses' ? 'spouse' : 'co_owner';
};

export const addIfColumnExists = async (connection, tableName, columns, values, columnName, value) => {
  if (await columnExists(connection, tableName, columnName)) {
    columns.push(columnName);
    values.push(value);
  }
};

// End of lotProject.shared.js — verified complete.




import {installmentRemainingDue} from '../../../../../CLIENT/shared/financialProgress.js';
