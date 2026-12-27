import { randomUUID } from 'node:crypto';
import { mapSellerSaleUnits, sellerAccountJoin, sellerSnapshotFields } from '../../services/saleIdentitySnapshot.service.js';
import { makeCommissionCashReference } from '../../services/commissionCashReference.js';
import { validateReleaseReceiptDetails } from '../../services/releaseReceiptDetails.js';
import { db } from '../../db/connect.js';
import { writeAuditLog } from './auditLogs.controller.js';
import { getAuthenticatedUser, tableExists, todayDateOnly } from '../Lot_Projects/_shared/lotProject.shared.js';
import { getAccessibleProjectIds } from '../../services/projectAccess.service.js';
import { PERMISSIONS, roleHasPermission } from '../../config/permissions.js';

const getErrorMessage = (error) => {
  if (String(error?.code || '').startsWith('ER_') || error?.sqlMessage || error?.sql) return 'Database operation failed. Please try again.';
  return error?.message || 'Something went wrong.';
};
const fullNameSql = (alias) => `TRIM(CONCAT_WS(' ', ${alias}.first_name, ${alias}.middle_name, ${alias}.last_name))`;

const accreditedSellerDocumentsTableSql = `
  CREATE TABLE IF NOT EXISTS accredited_seller_documents (
    accredited_seller_document_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    accredited_seller_id INT UNSIGNED NOT NULL,
    document_type VARCHAR(100) NOT NULL DEFAULT 'proof_of_income',
    file_name VARCHAR(255) NULL,
    file_url LONGTEXT NOT NULL,
    file_mime_type VARCHAR(150) NULL,
    file_size_bytes INT UNSIGNED NULL,
    uploaded_by_user_id INT UNSIGNED NULL,
    uploaded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    document_status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (accredited_seller_document_id),
    KEY idx_accredited_seller_documents_seller (accredited_seller_id),
    KEY idx_accredited_seller_documents_type (document_type),
    KEY idx_accredited_seller_documents_uploader (uploaded_by_user_id),
    CONSTRAINT fk_accredited_seller_documents_seller
      FOREIGN KEY (accredited_seller_id) REFERENCES accredited_sellers (accredited_seller_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_accredited_seller_documents_uploader
      FOREIGN KEY (uploaded_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const ensureAccreditedSellerDocumentsTable = async (connection = db) => {
  await connection.query(accreditedSellerDocumentsTableSql);
};

const mapProofOfIncomeDocument = (row = {}) => ({
  id: row.accredited_seller_document_id,
  accreditedSellerId: row.accredited_seller_id,
  documentType: row.document_type,
  fileName: row.file_name,
  fileUrl: row.file_url,
  fileMimeType: row.file_mime_type,
  fileSizeBytes: row.file_size_bytes,
  uploadedAt: row.uploaded_at,
  status: row.document_status,
});

const hydrateSellerDocuments = async (sellers) => {
  const sellerIds = sellers.map((seller) => seller.accredited_seller_id).filter(Boolean);
  if (!sellerIds.length) return sellers.map((seller) => ({ ...seller, proof_of_income_document: null, proofOfIncomeDocument: null }));

  await ensureAccreditedSellerDocumentsTable();

  const [documentRows] = await db.query(
    `
      SELECT d.*
      FROM accredited_seller_documents d
      INNER JOIN (
        SELECT accredited_seller_id, MAX(accredited_seller_document_id) AS latest_document_id
        FROM accredited_seller_documents
        WHERE document_type = 'proof_of_income'
          AND document_status = 'active'
          AND accredited_seller_id IN (${sellerIds.map(() => '?').join(', ')})
        GROUP BY accredited_seller_id
      ) latest
        ON latest.latest_document_id = d.accredited_seller_document_id
      ORDER BY d.uploaded_at DESC, d.accredited_seller_document_id DESC
    `,
    sellerIds
  );

  const documentMap = new Map();
  documentRows.forEach((document) => {
    documentMap.set(document.accredited_seller_id, mapProofOfIncomeDocument(document));
  });

  return sellers.map((seller) => {
    const document = documentMap.get(seller.accredited_seller_id) || null;
    return {
      ...seller,
      proof_of_income_document: document,
      proofOfIncomeDocument: document,
    };
  });
};


const hydrateSellerRates = async (sellers) => {
  const groupIds = [...new Set(sellers.map((seller) => Number(seller.seller_group_id || 0)).filter(Boolean))];
  if (!groupIds.length) {
    return sellers.map((seller) => ({ ...seller, project_rates: [], group_project_rates: [] }));
  }

  const [groupRateRows] = await db.query(
    `
      SELECT
        rate.seller_group_id,
        rate.lot_project_id,
        project.lot_project_name,
        project.lot_project_slug,
        project.lot_project_location_code,
        rate.seller_group_pool_rate,
        rate.commission_structure_type,
        rate.division_manager_rate,
        rate.sales_director_rate,
        rate.unit_manager_rate,
        rate.sales_agent_rate,
        rate.seller_group_lot_project_rate_status
      FROM seller_group_lot_project_rates rate
      INNER JOIN lot_projects project
        ON project.lot_project_id = rate.lot_project_id
      WHERE rate.seller_group_id IN (${groupIds.map(() => '?').join(', ')})
      ORDER BY project.lot_project_name ASC
    `,
    groupIds
  );

  const groupRateMap = new Map();
  groupRateRows.forEach((rate) => {
    if (!groupRateMap.has(Number(rate.seller_group_id))) {
      groupRateMap.set(Number(rate.seller_group_id), []);
    }
    groupRateMap.get(Number(rate.seller_group_id)).push(rate);
  });

  return sellers.map((seller) => ({
    ...seller,
    // Individual rates are intentionally empty. Every seller inherits the fixed
    // commission rate for their position from the Group + Project configuration.
    project_rates: [],
    group_project_rates: groupRateMap.get(Number(seller.seller_group_id)) || [],
  }));
};

// Read-only details for External Network and unassigned sellers from the seller directory.
export const getAccreditedSellerDirectoryProfile = async (req, res) => {
  try {
    const sellerId = Number(req.params.sellerId);
    if (!Number.isSafeInteger(sellerId) || sellerId <= 0) return res.status(400).json({ message: 'Choose a valid seller.' });
    const [rows] = await db.query(`SELECT a.accredited_seller_id, a.user_id, a.seller_group_id,
      ${fullNameSql('u')} AS full_name, u.first_name, u.middle_name, u.last_name,
      u.email, u.contact_no, u.tin_no, u.prc_no, u.address, u.account_code, u.role,
      u.status AS user_status, u.can_login,
      a.accredited_seller_created_at, a.accredited_seller_accreditation_date,
      a.accredited_seller_status, a.accredited_seller_reports_under_user_id AS reports_under_user_id,
      ${fullNameSql('parent')} AS reports_under_name,
      sg.seller_group_name, sg.seller_group_type
      FROM accredited_sellers a JOIN users u ON u.id = a.user_id
      LEFT JOIN users parent ON parent.id = a.accredited_seller_reports_under_user_id
      LEFT JOIN seller_groups sg ON sg.seller_group_id = a.seller_group_id
      WHERE a.accredited_seller_id = ? AND COALESCE(a.is_system_dummy, 0) = 0 LIMIT 1`, [sellerId]);
    if (!rows.length) return res.status(404).json({ message: 'Seller record not found.' });
    res.set('Cache-Control', 'private, no-store');
    return res.json({ data: rows[0] });
  } catch (error) { return res.status(500).json({ message: getErrorMessage(error) }); }
};

// Read-only reporting view used by the Accredited Sellers directory, including Auditors.
// No commission records, password fields, access tokens, or write operations are returned.
export const getAccreditedNetworkMemberDirectory = async (req, res) => {
  try {
    const groupId = Number(req.params.groupId);
    if (!Number.isSafeInteger(groupId) || groupId <= 0) return res.status(400).json({ message: 'Choose a valid Network.' });
    const [[group]] = await db.query(`SELECT seller_group_id, seller_group_name, seller_group_type, seller_group_head_user_id
      FROM seller_groups WHERE seller_group_id = ? LIMIT 1`, [groupId]);
    if (!group || group.seller_group_type !== 'in_house') return res.status(404).json({ message: 'In-House Network not found.' });
    const [members] = await db.query(`SELECT a.accredited_seller_id, a.user_id,
        ${fullNameSql('u')} AS full_name, u.first_name, u.middle_name, u.last_name,
        u.email, u.contact_no, u.tin_no, u.prc_no, u.address, u.account_code, u.can_login,
        u.role, u.status AS user_status, a.accredited_seller_created_at,
        a.accredited_seller_accreditation_date, a.accredited_seller_status,
        a.accredited_seller_reports_under_user_id AS reports_under_user_id
      FROM accredited_sellers a INNER JOIN users u ON u.id = a.user_id
      WHERE a.seller_group_id = ? AND COALESCE(a.is_system_dummy, 0) = 0
      ORDER BY FIELD(u.role, 'division_manager', 'sales_director', 'unit_manager', 'sales_agent'), u.last_name, u.first_name, a.accredited_seller_id`, [groupId]);
    res.set('Cache-Control', 'private, no-store');
    return res.json({ data: { group, members } });
  } catch (error) { return res.status(500).json({ message: getErrorMessage(error) }); }
};

export const getAccreditedExport = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        a.accredited_seller_id,
        a.user_id,
        ${fullNameSql('u')} AS full_name,
        u.first_name,
        u.middle_name,
        u.last_name,
        u.email,
        u.contact_no,
        u.tin_no,
        u.prc_no,
        u.role,
        a.seller_group_id,
        sg.seller_group_name,
        sg.seller_group_type,
        a.accredited_seller_reports_under_user_id AS reports_under_user_id,
        ${fullNameSql('parent')} AS reports_under_name,
        parent.email AS reports_under_email,
        a.accredited_seller_accreditation_date,
        a.accredited_seller_status,
        a.accredited_seller_created_at,
        a.accredited_seller_updated_at
      FROM accredited_sellers a
      INNER JOIN users u ON u.id = a.user_id
      LEFT JOIN seller_groups sg ON sg.seller_group_id = a.seller_group_id
      LEFT JOIN users parent ON parent.id = a.accredited_seller_reports_under_user_id
      WHERE COALESCE(a.is_system_dummy, 0) = 0
      ORDER BY
        FIELD(u.role, 'division_manager', 'sales_director', 'unit_manager', 'sales_agent', 'external_group'),
        sg.seller_group_name ASC,
        u.last_name ASC,
        u.first_name ASC,
        a.accredited_seller_id ASC
    `);
    return res.json({ data: rows });
  } catch (error) {
    return res.status(500).json({ message: error?.message || 'Failed to export accredited sellers.' });
  }
};

export const getAccredited = async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 100);
    const offset = (page - 1) * limit;
    const search = String(req.query.search || '').trim();
    const role = String(req.query.role || 'all');
    const status = String(req.query.status || 'all');

    // System direct-sales agents stay inside In-House Group configuration and
    // are hidden from the normal accreditation directory.
    const where = ['COALESCE(a.is_system_dummy, 0) = 0'];
    const params = [];

    if (search) {
      where.push(`(
        ${fullNameSql('u')} LIKE ? OR
        u.email LIKE ? OR
        IFNULL(u.contact_no, '') LIKE ? OR
        IFNULL(sg.seller_group_name, '') LIKE ? OR
        IFNULL(${fullNameSql('parent')}, '') LIKE ?
      )`);
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword, keyword);
    }

    if (role !== 'all') {
      where.push('u.role = ?');
      params.push(role);
    }

    if (status !== 'all') {
      where.push("IF(u.status = 'active' AND a.accredited_seller_status = 'active', 'active', 'inactive') = ?");
      params.push(status);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const [countRows] = await db.query(
      `
        SELECT COUNT(*) AS total
        FROM accredited_sellers a
        INNER JOIN users u ON u.id = a.user_id
        LEFT JOIN seller_groups sg ON sg.seller_group_id = a.seller_group_id
        LEFT JOIN users parent ON parent.id = a.accredited_seller_reports_under_user_id
        ${whereSql}
      `,
      params
    );

    const total = Number(countRows[0]?.total || 0);
    const totalPages = Math.max(Math.ceil(total / limit), 1);

    const [rows] = await db.query(
      `
        SELECT
          a.accredited_seller_id,
          a.user_id,
          ${fullNameSql('u')} AS full_name,
          u.first_name,
          u.middle_name,
          u.last_name,
          u.email,
          u.contact_no,
          u.tin_no,
          u.prc_no,
          u.address,
          u.role,
          a.accredited_seller_reports_under_user_id AS reports_under_user_id,
          ${fullNameSql('parent')} AS reports_under_name,
          a.seller_group_id,
          sg.seller_group_name,
          sg.seller_group_type,
          a.accredited_seller_accreditation_date,
          a.accredited_seller_status,
          u.status AS user_status,
          a.accredited_seller_updated_at
        FROM accredited_sellers a
        INNER JOIN users u ON u.id = a.user_id
        LEFT JOIN seller_groups sg ON sg.seller_group_id = a.seller_group_id
        LEFT JOIN users parent ON parent.id = a.accredited_seller_reports_under_user_id
        ${whereSql}
        ORDER BY a.accredited_seller_updated_at DESC, a.accredited_seller_id DESC
        LIMIT ? OFFSET ?
      `,
      [...params, limit, offset]
    );

    const ratedRows = await hydrateSellerRates(rows);
    const hydratedRows = await getAccessibleProjectIds(req.authUser) === null ? await hydrateSellerDocuments(ratedRows) : ratedRows;

    const [summaryRows] = await db.query(`
      SELECT
        COUNT(*) AS total,
        SUM(a.accredited_seller_status = 'active' AND u.status = 'active') AS active,
        SUM(a.accredited_seller_status <> 'active' OR u.status <> 'active') AS inactive,
        SUM(u.role = 'division_manager') AS division_manager,
        SUM(u.role = 'sales_director') AS sales_director,
        SUM(u.role = 'unit_manager') AS unit_manager,
        SUM(u.role = 'sales_agent') AS sales_agent,
        SUM(u.role = 'external_group') AS external_group
      FROM accredited_sellers a
      INNER JOIN users u ON u.id = a.user_id
      WHERE COALESCE(a.is_system_dummy, 0) = 0
    `);

    return res.json({
      data: hydratedRows,
      summary: {
        total: Number(summaryRows[0]?.total || 0),
        active: Number(summaryRows[0]?.active || 0),
        inactive: Number(summaryRows[0]?.inactive || 0),
        roleBreakdown: {
          division_manager: Number(summaryRows[0]?.division_manager || 0),
          sales_director: Number(summaryRows[0]?.sales_director || 0),
          unit_manager: Number(summaryRows[0]?.unit_manager || 0),
          sales_agent: Number(summaryRows[0]?.sales_agent || 0),
          external_group: Number(summaryRows[0]?.external_group || 0),
        },
      },
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  }
};

export const getParentSellers = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT
        u.id AS user_id,
        a.accredited_seller_id,
        ${fullNameSql('u')} AS full_name,
        u.role,
        a.seller_group_id
      FROM accredited_sellers a
      INNER JOIN users u ON u.id = a.user_id
      WHERE u.status = 'active'
        AND a.accredited_seller_status = 'active'
        AND COALESCE(a.is_system_dummy, 0) = 0
        AND u.role IN ('division_manager', 'sales_director', 'unit_manager')
      ORDER BY FIELD(u.role, 'division_manager', 'sales_director', 'unit_manager'), full_name ASC
    `);

    return res.json({ data: rows });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  }
};




export const uploadAccreditedSellerProofOfIncome = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before uploading proof of income.' });
    if (await getAccessibleProjectIds(user, connection) !== null) {
      return res.status(403).json({ message: 'Use a project receipt to upload signed Proof of Income.' });
    }

    const sellerId = Number(req.params.sellerId || 0);
    const fileName = String(req.body.fileName || '').trim();
    const fileUrl = String(req.body.fileUrl || '').trim();
    const fileMimeType = String(req.body.fileType || req.body.fileMimeType || '').trim() || 'application/octet-stream';
    const fileSizeBytes = Math.max(Number(req.body.fileSize || req.body.fileSizeBytes || 0), 0);

    if (!sellerId) return res.status(400).json({ message: 'Seller id is required.' });
    if (!fileUrl) return res.status(400).json({ message: 'Proof of income file is required.' });

    await ensureAccreditedSellerDocumentsTable(connection);
    await connection.beginTransaction();

    const [sellerRows] = await connection.query(
      `
        SELECT
          acs.accredited_seller_id,
          ${fullNameSql('u')} AS seller_name
        FROM accredited_sellers acs
        INNER JOIN users u ON u.id = acs.user_id
        WHERE acs.accredited_seller_id = ?
        LIMIT 1
      `,
      [sellerId]
    );

    if (!sellerRows[0]) {
      await connection.rollback();
      return res.status(404).json({ message: 'Accredited seller not found.' });
    }

    const [result] = await connection.query(
      `
        INSERT INTO accredited_seller_documents (
          accredited_seller_id,
          document_type,
          file_name,
          file_url,
          file_mime_type,
          file_size_bytes,
          uploaded_by_user_id,
          uploaded_at,
          document_status
        ) VALUES (?, 'proof_of_income', ?, ?, ?, ?, ?, NOW(), 'active')
      `,
      [sellerId, fileName || 'proof-of-income', fileUrl, fileMimeType, fileSizeBytes, user.id]
    );

    const [documentRows] = await connection.query(
      `
        SELECT *
        FROM accredited_seller_documents
        WHERE accredited_seller_document_id = ?
        LIMIT 1
      `,
      [result.insertId]
    );

    await writeAuditLog(connection, req, {
      action: 'create',
      module: 'Accreditation',
      entityType: 'accredited_seller',
      entityId: String(sellerId),
      entityLabel: sellerRows[0]?.seller_name || `Seller #${sellerId}`,
      title: 'Uploaded proof of income',
      description: `Uploaded proof of income for ${sellerRows[0]?.seller_name || `seller #${sellerId}`}.`,
      metadata: {
        documentId: result.insertId,
        fileName: fileName || 'proof-of-income',
        fileMimeType,
        fileSizeBytes,
      },
    });

    await connection.commit();

    return res.json({
      success: true,
      message: 'Proof of income uploaded successfully.',
      document: mapProofOfIncomeDocument(documentRows[0]),
    });
  } catch (error) {
    await connection.rollback();
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

const commissionReceiptTableSql = `
  CREATE TABLE IF NOT EXISTS lot_project_commission_receipts (
    lot_project_commission_receipt_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    lot_project_id INT UNSIGNED NOT NULL,
    lot_project_listing_id INT UNSIGNED NOT NULL,
    lot_project_client_profile_id INT UNSIGNED NOT NULL,
    lot_project_account_id BIGINT UNSIGNED NULL,
    lot_project_commission_id INT UNSIGNED NOT NULL,
    accredited_seller_id INT UNSIGNED NOT NULL,
    bank_name VARCHAR(150) NOT NULL,
    account_number VARCHAR(100) NOT NULL,
    receipt_date DATE NOT NULL,
    reference_number VARCHAR(150) NOT NULL,
    witness_name VARCHAR(255) NOT NULL,
    total_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    receipt_status ENUM('active', 'void') NOT NULL DEFAULT 'active',
    created_by_user_id INT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (lot_project_commission_receipt_id),
    KEY idx_commission_receipt_seller (accredited_seller_id),
    KEY idx_commission_receipt_commission (lot_project_commission_id),
    KEY idx_commission_receipt_listing (lot_project_listing_id),
    KEY idx_commission_receipt_account (lot_project_account_id),
    KEY idx_commission_receipt_date (receipt_date),
    KEY idx_commission_receipt_creator (created_by_user_id),
    CONSTRAINT fk_commission_receipt_project
      FOREIGN KEY (lot_project_id) REFERENCES lot_projects (lot_project_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_listing
      FOREIGN KEY (lot_project_listing_id) REFERENCES lot_project_listings (lot_project_listing_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_client
      FOREIGN KEY (lot_project_client_profile_id) REFERENCES lot_project_client_profiles (lot_project_client_profile_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_account
      FOREIGN KEY (lot_project_account_id) REFERENCES lot_project_accounts (lot_project_account_id)
      ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_commission
      FOREIGN KEY (lot_project_commission_id) REFERENCES lot_project_commissions (lot_project_commission_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_seller
      FOREIGN KEY (accredited_seller_id) REFERENCES accredited_sellers (accredited_seller_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_creator
      FOREIGN KEY (created_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const commissionReceiptItemTableSql = `
  CREATE TABLE IF NOT EXISTS lot_project_commission_receipt_items (
    lot_project_commission_receipt_item_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    lot_project_commission_receipt_id INT UNSIGNED NOT NULL,
    lot_project_commission_release_id INT UNSIGNED NOT NULL,
    release_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (lot_project_commission_receipt_item_id),
    UNIQUE KEY uq_commission_receipt_release (lot_project_commission_release_id),
    KEY idx_commission_receipt_item_receipt (lot_project_commission_receipt_id),
    CONSTRAINT fk_commission_receipt_item_receipt
      FOREIGN KEY (lot_project_commission_receipt_id) REFERENCES lot_project_commission_receipts (lot_project_commission_receipt_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_commission_receipt_item_release
      FOREIGN KEY (lot_project_commission_release_id) REFERENCES lot_project_commission_releases (lot_project_commission_release_id)
      ON DELETE RESTRICT ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const ensureCommissionReceiptTables = async (connection = db) => {
  await connection.query(commissionReceiptTableSql);
  await connection.query(commissionReceiptItemTableSql);
};

const requireReceiptPermission = async (req, res, permission) => {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    res.status(401).json({ message: 'Please login before accessing proof of income.' });
    return null;
  }

  if (!roleHasPermission(user, permission)) {
    res.status(403).json({ message: 'You do not have permission for this Proof of Income action.' });
    return null;
  }

  return user;
};

const projectFilter = (column, projectIds) => projectIds === null ? '' : projectIds.length ? `AND ${column} IN (?)` : 'AND 1 = 0';
const projectParams = (projectIds) => projectIds?.length ? [projectIds] : [];

const roundMoney = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_INCOME_RANGE_DAYS = 3660;

const parseIsoDateOnly = (value) => {
  const text = String(value || '').trim();
  if (!ISO_DATE_PATTERN.test(text)) return null;

  const [year, month, day] = text.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }

  return date;
};

// Income reports use the commission stage's actual release date because that is
// the date the seller received the income, not the reservation or receipt date.
export const normalizeSellerIncomeRange = (startDateValue, endDateValue) => {
  const startDate = String(startDateValue || '').trim();
  const endDate = String(endDateValue || '').trim();
  const start = parseIsoDateOnly(startDate);
  const end = parseIsoDateOnly(endDate);

  if (!start || !end) {
    throw Object.assign(new Error('Enter valid start and end dates.'), { statusCode: 400 });
  }

  if (start.getTime() > end.getTime()) {
    throw Object.assign(new Error('Start date cannot be after end date.'), { statusCode: 400 });
  }

  const dayCount = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
  if (dayCount > MAX_INCOME_RANGE_DAYS) {
    throw Object.assign(new Error('Income report date range cannot exceed 10 years.'), { statusCode: 400 });
  }

  return { startDate, endDate, dayCount };
};

export const mapSellerIncomeRangeRow = (row = {}) => ({
  releaseId: Number(row.lot_project_commission_release_id || 0),
  commissionId: Number(row.lot_project_commission_id || 0),
  recipientAccreditedSellerId: Number(row.accredited_seller_id || 0),
  saleOwnerAccreditedSellerId: Number(row.sale_owner_accredited_seller_id || row.accredited_seller_id || 0),
  projectId: Number(row.lot_project_id || 0),
  projectSlug: row.lot_project_slug || null,
  listingId: Number(row.lot_project_listing_id || 0),
  accountId: Number(row.resolved_account_id || row.lot_project_account_id || 0) || null,
  ...mapSellerSaleUnits(row),
  clientProfileId: Number(row.lot_project_client_profile_id || 0),
  projectName: row.lot_project_name,
  projectLocation: row.lot_project_location,
  buyerName: row.buyer_full_name,
  commissionRole: row.commission_role,
  commissionRateType: row.commission_rate_type || (row.commission_seller_type === 'selling_agent' ? 'direct' : 'override'),
  commissionRate: Number(row.commission_rate || 0),
  grossCommission: roundMoney(row.gross_commission_amount),
  releaseStage: row.release_stage,
  triggerPercent: Number(row.release_trigger_percent || 0),
  releasePercent: Number(row.release_percent || 0),
  cumulativeGrossTarget: roundMoney(
    Number(row.gross_commission_amount || 0) *
      (Number(row.release_trigger_percent || 0) / 100)
  ),
  releaseDate: row.actual_release_date,
  releaseEntryMode: row.release_entry_mode || 'live',
  releaseRecordedAt: row.release_recorded_at || null,
  historicalReleaseNote: row.historical_release_note || '',
  grossAmount: roundMoney(row.gross_release_amount),
  deductionAmount: roundMoney(row.deduction_amount),
  netAmount: roundMoney(row.net_release_amount),
  receiptId: row.lot_project_commission_receipt_id ? Number(row.lot_project_commission_receipt_id) : null,
  receiptDate: row.receipt_date || null,
  receiptReference: row.reference_number || null,
  isArchived: Number(row.is_archived || 0) === 1,
});

export const summarizeSellerIncomeRangeRows = (entries = []) => {
  const commissionIds = new Set();
  const listingIds = new Set();
  const monthMap = new Map();

  const summary = entries.reduce((totals, entry) => {
    commissionIds.add(Number(entry.commissionId || 0));
    for (const { listingId } of entry.units || [entry]) {
      if (listingId > 0) listingIds.add(Number(listingId));
    }

    totals.grossIncome = roundMoney(totals.grossIncome + Number(entry.grossAmount || 0));
    totals.deductions = roundMoney(totals.deductions + Number(entry.deductionAmount || 0));
    totals.netIncome = roundMoney(totals.netIncome + Number(entry.netAmount || 0));

    if (entry.commissionRateType === 'direct') {
      totals.directIncome = roundMoney(totals.directIncome + Number(entry.netAmount || 0));
    } else {
      totals.overrideIncome = roundMoney(totals.overrideIncome + Number(entry.netAmount || 0));
    }

    if (entry.receiptId) totals.receiptedReleaseCount += 1;

    const month = String(entry.releaseDate || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(month)) {
      const current = monthMap.get(month) || { month, releaseCount: 0, grossIncome: 0, deductions: 0, netIncome: 0 };
      current.releaseCount += 1;
      current.grossIncome = roundMoney(current.grossIncome + Number(entry.grossAmount || 0));
      current.deductions = roundMoney(current.deductions + Number(entry.deductionAmount || 0));
      current.netIncome = roundMoney(current.netIncome + Number(entry.netAmount || 0));
      monthMap.set(month, current);
    }

    return totals;
  }, {
    releaseCount: entries.length,
    commissionCount: 0,
    propertyCount: 0,
    receiptedReleaseCount: 0,
    grossIncome: 0,
    deductions: 0,
    netIncome: 0,
    directIncome: 0,
    overrideIncome: 0,
    monthlyTotals: [],
  });

  summary.commissionCount = [...commissionIds].filter(Boolean).length;
  summary.propertyCount = listingIds.size;
  summary.monthlyTotals = [...monthMap.values()].sort((a, b) => a.month.localeCompare(b.month));
  return summary;
};

export const buildSellerIncomeRangeQuery = (hasTransferredPayees = false, hasCombinations = false, projectIds = null) => `
  SELECT income_rows.*, project.lot_project_slug, ${sellerSnapshotFields(hasCombinations)}
  FROM (
    SELECT
      r.lot_project_commission_release_id,
      c.lot_project_commission_id,
      c.lot_project_id,
      c.lot_project_listing_id,
      c.lot_project_account_id,
      c.lot_project_client_profile_id,
      c.accredited_seller_id,
      c.sale_owner_accredited_seller_id,
      c.commission_role,
      c.commission_seller_type,
      c.commission_rate_type,
      c.commission_rate,
      c.gross_commission_amount,
      lp.lot_project_name,
      lp.lot_project_location,
      NULL AS archived_unit_snapshot,
      cp.buyer_full_name,
      r.release_stage,
      r.release_trigger_percent,
      r.release_percent,
      r.gross_release_amount,
      r.deduction_amount,
      r.net_release_amount,
      r.actual_release_date,
      r.release_entry_mode,
      r.release_recorded_at,
      r.historical_release_note,
      COALESCE(receipt.lot_project_commission_receipt_id, archived_receipt.source_commission_receipt_id) AS lot_project_commission_receipt_id,
      COALESCE(receipt.receipt_date, archived_receipt.receipt_date) AS receipt_date,
      COALESCE(receipt.reference_number, archived_receipt.receipt_reference_number) AS reference_number,
      0 AS is_archived
    FROM lot_project_commission_releases r
    INNER JOIN lot_project_commissions c
      ON c.lot_project_commission_id = r.lot_project_commission_id
    INNER JOIN lot_projects lp
      ON lp.lot_project_id = c.lot_project_id
    INNER JOIN lot_project_client_profiles cp
      ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
    LEFT JOIN lot_project_commission_receipt_items receipt_item
      ON receipt_item.lot_project_commission_release_id = r.lot_project_commission_release_id
    LEFT JOIN lot_project_commission_receipts receipt
      ON receipt.lot_project_commission_receipt_id = receipt_item.lot_project_commission_receipt_id
     AND receipt.receipt_status = 'active'
    LEFT JOIN lot_project_archived_commission_releases archived_receipt
      ON archived_receipt.source_commission_release_id = r.lot_project_commission_release_id
      AND archived_receipt.source_commission_id = c.lot_project_commission_id
      AND archived_receipt.lot_project_id = c.lot_project_id
      AND archived_receipt.source_commission_receipt_id IS NOT NULL
      AND COALESCE(archived_receipt.receipt_status, 'active') = 'active'
      AND receipt_item.lot_project_commission_receipt_item_id IS NULL
    ${hasTransferredPayees ? 'LEFT JOIN lot_project_transferred_release_payees original ON original.release_id=r.lot_project_commission_release_id' : ''}
    WHERE (
        COALESCE(receipt.accredited_seller_id, archived_receipt.accredited_seller_id, ${hasTransferredPayees ? 'original.original_payee_id,' : ''} c.accredited_seller_id) = ?
        OR (
          receipt.accredited_seller_id IS NULL AND archived_receipt.accredited_seller_id IS NULL ${hasTransferredPayees ? 'AND original.original_payee_id IS NULL' : ''}
          AND c.commission_rate_type = 'direct'
          AND c.sale_owner_accredited_seller_id = ?
        )
      )
      AND r.release_status = 'Released'
      AND r.actual_release_date BETWEEN ? AND ?

    UNION ALL

    SELECT
      archived.source_commission_release_id AS lot_project_commission_release_id,
      archived.source_commission_id AS lot_project_commission_id,
      archived.lot_project_id,
      archived.lot_project_listing_id,
      archived.lot_project_account_id,
      archived.lot_project_client_profile_id,
      archived.accredited_seller_id,
      archived.sale_owner_accredited_seller_id,
      archived.commission_role,
      archived.commission_seller_type,
      archived.commission_rate_type,
      archived.commission_rate,
      archived.gross_commission_amount,
      archived.project_name_snapshot AS lot_project_name,
      archived.project_location_snapshot AS lot_project_location,
      archived.unit_id_snapshot AS archived_unit_snapshot,
      archived.buyer_name_snapshot AS buyer_full_name,
      archived.release_stage,
      archived.release_trigger_percent,
      archived.release_percent,
      archived.gross_release_amount,
      archived.deduction_amount,
      archived.net_release_amount,
      archived.actual_release_date,
      archived.release_entry_mode,
      archived.release_recorded_at,
      archived.historical_release_note,
      archived.source_commission_receipt_id AS lot_project_commission_receipt_id,
      archived.receipt_date,
      archived.receipt_reference_number AS reference_number,
      1 AS is_archived
    FROM lot_project_archived_commission_releases archived
    WHERE (
        archived.accredited_seller_id = ?
        OR (
          archived.commission_rate_type = 'direct'
          AND archived.sale_owner_accredited_seller_id = ?
        )
      )
      AND archived.actual_release_date BETWEEN ? AND ?
      AND NOT EXISTS (
        SELECT 1 FROM lot_project_commission_releases live
        WHERE live.lot_project_commission_release_id=archived.source_commission_release_id
          AND live.release_status='Released'
      )
  ) income_rows
  LEFT JOIN lot_projects project ON project.lot_project_id = income_rows.lot_project_id
  ${sellerAccountJoin('income_rows', hasCombinations)}
  WHERE 1 = 1 ${projectFilter('income_rows.lot_project_id', projectIds)}
  ORDER BY income_rows.actual_release_date ASC,
    income_rows.lot_project_name ASC,
    COALESCE(sale_account.unit_id_snapshot, income_rows.archived_unit_snapshot) ASC,
    FIELD(income_rows.release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention') ASC,
    income_rows.lot_project_commission_release_id ASC
`;

const mapReleaseForReceipt = (row = {}) => {
  const triggerPercent = Number(row.release_trigger_percent || 0);
  const grossCommission = roundMoney(
    row.commission_gross_amount ?? row.gross_commission_amount ?? 0
  );

  return {
    releaseId: Number(row.lot_project_commission_release_id || row.release_id || 0),
    stage: row.release_stage,
    triggerPercent,
    releasePercent: Number(row.release_percent || 0),
    grossAmount: roundMoney(row.gross_release_amount),
    cumulativeGrossTarget: roundMoney(
      grossCommission * (triggerPercent / 100)
    ),
    deductionAmount: roundMoney(row.deduction_amount),
    amount: roundMoney(row.net_release_amount ?? row.release_amount),
    actualReleaseDate: row.actual_release_date,
    releaseEntryMode: row.release_entry_mode || 'live',
    releaseRecordedAt: row.release_recorded_at || null,
    historicalReleaseNote: row.historical_release_note || '',
  };
};

// The caller supplies live records first. Source IDs are shared by live rows and their archives.
export const mapReceiptRows = (receiptRows = [], itemRows = []) => {
  const receiptMap = new Map();
  for (const row of receiptRows) {
    const id = String(row.lot_project_commission_receipt_id);
    if (!receiptMap.has(id)) receiptMap.set(id, row);
  }
  const itemMap = new Map();
  const seenReleases = new Set();
  for (const row of itemRows) {
    const receiptId = String(row.lot_project_commission_receipt_id);
    const releaseId = String(row.lot_project_commission_release_id);
    if (!receiptMap.has(receiptId) || seenReleases.has(releaseId)) continue;
    seenReleases.add(releaseId);
    if (!itemMap.has(receiptId)) itemMap.set(receiptId, []);
    itemMap.get(receiptId).push(mapReleaseForReceipt(row));
  }

  return [...receiptMap.entries()].map(([id, row]) => {
    const releases = itemMap.get(id) || [];
    const grossCommission = roundMoney(row.commission_gross_amount);
    const releasePercent = releases.reduce(
      (sum, release) => sum + Number(release.releasePercent || 0),
      0
    );
    const cumulativeTargetPercent = Math.max(
      0,
      ...releases.map((release) => Number(release.triggerPercent || 0))
    );

    return {
      receiptId: Number(row.lot_project_commission_receipt_id),
      commissionId: Number(row.lot_project_commission_id),
      projectId: Number(row.lot_project_id),
      listingId: Number(row.lot_project_listing_id),
      clientProfileId: Number(row.lot_project_client_profile_id),
      accreditedSellerId: Number(row.accredited_seller_id),
      projectName: row.lot_project_name,
      projectLocation: row.lot_project_location,
      ...mapSellerSaleUnits(row),
      buyerName: row.buyer_full_name,
      commissionRole: row.commission_role,
      commissionRate: Number(row.commission_rate || 0),
      grossCommission,
      releasePercent,
      cumulativeTargetPercent,
      cumulativeGrossTarget: roundMoney(
        grossCommission * (cumulativeTargetPercent / 100)
      ),
      bankName: row.bank_name,
      accountNumber: row.account_number,
      receiptDate: row.receipt_date,
      referenceNumber: row.reference_number,
      witnessName: row.witness_name,
      totalAmount: roundMoney(row.total_amount),
      status: row.receipt_status,
      createdAt: row.created_at,
      createdByName: row.created_by_name,
      isArchived: Number(row.is_archived || 0) === 1,
      signedCopy: row.signed_copy_id ? {
        id: Number(row.signed_copy_id),
        signedCopyId: Number(row.signed_copy_id),
        fileName: row.signed_copy_file_name || 'Signed Proof of Income',
        fileType: row.signed_copy_file_type || '',
        fileSize: Number(row.signed_copy_file_size || 0),
        version: Number(row.signed_copy_version || 1),
        malwareScanStatus: String(row.signed_copy_scan_status || 'not_scanned').toLowerCase(),
        uploadedAt: row.signed_copy_uploaded_at || null,
      } : null,
      releases,
    };
  });
};

const getSellerReceiptIdentity = async (connection, sellerId) => {
  const [rows] = await connection.query(
    `
      SELECT
        a.accredited_seller_id,
        a.user_id,
        ${fullNameSql('u')} AS full_name,
        u.first_name,
        u.middle_name,
        u.last_name,
        u.email,
        u.contact_no,
        u.tin_no,
        u.prc_no,
        u.address,
        u.role,
        a.seller_group_id,
        sg.seller_group_name,
        sg.seller_group_type,
        a.accredited_seller_status
      FROM accredited_sellers a
      INNER JOIN users u ON u.id = a.user_id
      LEFT JOIN seller_groups sg ON sg.seller_group_id = a.seller_group_id
      WHERE a.accredited_seller_id = ?
      LIMIT 1
    `,
    [sellerId]
  );
  return rows[0] || null;
};

const activeArchivedReceiptExists = `EXISTS (
  SELECT 1 FROM lot_project_archived_commission_releases archived_receipt
  WHERE archived_receipt.source_commission_release_id = r.lot_project_commission_release_id
    AND archived_receipt.source_commission_id = c.lot_project_commission_id
    AND archived_receipt.lot_project_id = c.lot_project_id
    AND archived_receipt.source_commission_receipt_id IS NOT NULL
    AND COALESCE(archived_receipt.receipt_status, 'active') = 'active'
)`;

const loadSellerReceiptData = async (connection, sellerId, projectIds) => {
  const seller = await getSellerReceiptIdentity(connection, sellerId);
  if (!seller) return null;

  const hasTransferredPayees = await tableExists(connection, 'lot_project_transferred_release_payees');
  const hasCombinations = await tableExists(connection, 'lot_project_combination_accounts');
  const hasArchives = await tableExists(connection, 'lot_project_archived_commission_releases');
  const [availableRows] = await connection.query(
    `
      SELECT
        c.lot_project_commission_id,
        c.lot_project_id,
        c.lot_project_listing_id,
        c.lot_project_client_profile_id,
        c.accredited_seller_id,
        c.sale_owner_accredited_seller_id,
        c.commission_rate_type,
        c.commission_role,
        c.commission_rate,
        c.gross_commission_amount AS commission_gross_amount,
        lp.lot_project_name,
        lp.lot_project_location,
        ${sellerSnapshotFields(hasCombinations)},
        cp.buyer_full_name,
        r.lot_project_commission_release_id,
        r.release_stage,
        r.release_trigger_percent,
        r.release_percent,
        r.gross_release_amount,
        r.deduction_amount,
        r.net_release_amount,
        r.actual_release_date,
        r.release_entry_mode,
        r.release_recorded_at,
        r.historical_release_note
      FROM lot_project_commission_releases r
      INNER JOIN lot_project_commissions c
        ON c.lot_project_commission_id = r.lot_project_commission_id
      INNER JOIN lot_projects lp
        ON lp.lot_project_id = c.lot_project_id
      ${sellerAccountJoin('c', hasCombinations)}
      INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
      LEFT JOIN lot_project_commission_receipt_items receipt_item
        ON receipt_item.lot_project_commission_release_id = r.lot_project_commission_release_id
      ${hasTransferredPayees ? 'LEFT JOIN lot_project_transferred_release_payees original ON original.release_id=r.lot_project_commission_release_id' : ''}
      WHERE (
          ${hasTransferredPayees ? 'COALESCE(original.original_payee_id,c.accredited_seller_id)' : 'c.accredited_seller_id'} = ?
          OR (
            ${hasTransferredPayees ? 'original.original_payee_id IS NULL AND' : ''} c.commission_rate_type = 'direct'
            AND c.sale_owner_accredited_seller_id = ?
          )
        )
        AND r.release_status = 'Released'
        AND receipt_item.lot_project_commission_receipt_item_id IS NULL
        ${hasArchives ? `AND NOT ${activeArchivedReceiptExists}` : ''}
        ${projectFilter('c.lot_project_id', projectIds)}
      ORDER BY r.actual_release_date ASC,
        FIELD(r.release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention') ASC,
        r.lot_project_commission_release_id ASC
    `,
    [sellerId, sellerId, ...projectParams(projectIds)]
  );

  const groupMap = new Map();
  availableRows.forEach((row) => {
    const commissionId = Number(row.lot_project_commission_id);
    if (!groupMap.has(commissionId)) {
      groupMap.set(commissionId, {
        commissionId,
        projectId: Number(row.lot_project_id),
        listingId: Number(row.lot_project_listing_id),
        clientProfileId: Number(row.lot_project_client_profile_id),
        accreditedSellerId: sellerId,
        recipientAccreditedSellerId: Number(row.accredited_seller_id),
        saleOwnerAccreditedSellerId: Number(row.sale_owner_accredited_seller_id || row.accredited_seller_id),
        commissionRateType: row.commission_rate_type,
        commissionRole: row.commission_role,
        commissionRate: Number(row.commission_rate || 0),
        grossCommission: roundMoney(row.commission_gross_amount),
        projectName: row.lot_project_name,
        projectLocation: row.lot_project_location,
        ...mapSellerSaleUnits(row),
        buyerName: row.buyer_full_name,
        releases: [],
        totalAmount: 0,
      });
    }

    const group = groupMap.get(commissionId);
    const release = mapReleaseForReceipt(row);
    group.releases.push(release);
    group.totalAmount = roundMoney(group.totalAmount + release.amount);
  });

  const hasSignedReceiptFiles = await tableExists(connection, 'lot_project_commission_receipt_files');
  const signedReceiptSelect = hasSignedReceiptFiles
    ? `signed_file.lot_project_commission_receipt_file_id AS signed_copy_id,
       signed_file.file_name AS signed_copy_file_name,
       signed_file.file_mime_type AS signed_copy_file_type,
       signed_file.file_size_bytes AS signed_copy_file_size,
       signed_file.file_version AS signed_copy_version,
       signed_file.malware_scan_status AS signed_copy_scan_status,
       signed_file.created_at AS signed_copy_uploaded_at,`
    : `NULL AS signed_copy_id,
       NULL AS signed_copy_file_name,
       NULL AS signed_copy_file_type,
       0 AS signed_copy_file_size,
       NULL AS signed_copy_version,
       NULL AS signed_copy_scan_status,
       NULL AS signed_copy_uploaded_at,`;
  // Keep this TiDB-safe: pre-aggregate the latest active file per receipt, then
  // join the concrete signed-file row by primary key. Avoid an outer-reference
  // scalar subquery inside the JOIN condition.
  const signedReceiptJoin = hasSignedReceiptFiles
    ? `LEFT JOIN (
         SELECT
           lot_project_commission_receipt_id,
           MAX(lot_project_commission_receipt_file_id) AS latest_file_id
         FROM lot_project_commission_receipt_files
         WHERE file_status = 'active'
         GROUP BY lot_project_commission_receipt_id
       ) latest_signed_file
         ON latest_signed_file.lot_project_commission_receipt_id = receipt.lot_project_commission_receipt_id
       LEFT JOIN lot_project_commission_receipt_files signed_file
         ON signed_file.lot_project_commission_receipt_file_id = latest_signed_file.latest_file_id`
    : '';

  const [receiptRows] = await connection.query(
    `
      SELECT
        receipt.*,
        ${signedReceiptSelect}
        lp.lot_project_name,
        lp.lot_project_location,
        ${sellerSnapshotFields(hasCombinations)},
        cp.buyer_full_name,
        c.commission_role,
        c.commission_rate,
        c.gross_commission_amount AS commission_gross_amount,
        ${fullNameSql('creator')} AS created_by_name
      FROM lot_project_commission_receipts receipt
      INNER JOIN lot_projects lp ON lp.lot_project_id = receipt.lot_project_id
      ${sellerAccountJoin('receipt', hasCombinations)}
      INNER JOIN lot_project_client_profiles cp ON cp.lot_project_client_profile_id = receipt.lot_project_client_profile_id
      INNER JOIN lot_project_commissions c ON c.lot_project_commission_id = receipt.lot_project_commission_id
      ${signedReceiptJoin}
      LEFT JOIN users creator ON creator.id = receipt.created_by_user_id
      WHERE receipt.accredited_seller_id = ?
        ${projectFilter('receipt.lot_project_id', projectIds)}
      ORDER BY receipt.receipt_date DESC, receipt.lot_project_commission_receipt_id DESC
    `,
    [sellerId, ...projectParams(projectIds)]
  );

  let itemRows = [];
  if (receiptRows.length) {
    const receiptIds = receiptRows.map((row) => row.lot_project_commission_receipt_id);
    [itemRows] = await connection.query(
      `
        SELECT
          item.lot_project_commission_receipt_id,
          item.release_amount,
          r.lot_project_commission_release_id,
          r.release_stage,
          r.release_trigger_percent,
          r.release_percent,
          r.gross_release_amount,
          c.gross_commission_amount AS commission_gross_amount,
          r.deduction_amount,
          r.net_release_amount,
          r.actual_release_date,
          r.release_entry_mode,
          r.release_recorded_at,
          r.historical_release_note
        FROM lot_project_commission_receipt_items item
        INNER JOIN lot_project_commission_releases r
          ON r.lot_project_commission_release_id = item.lot_project_commission_release_id
        INNER JOIN lot_project_commissions c
          ON c.lot_project_commission_id = r.lot_project_commission_id
        INNER JOIN lot_project_commission_receipts receipt
          ON receipt.lot_project_commission_receipt_id = item.lot_project_commission_receipt_id
          AND receipt.lot_project_commission_id = c.lot_project_commission_id
          AND receipt.lot_project_id = c.lot_project_id
        WHERE item.lot_project_commission_receipt_id IN (${receiptIds.map(() => '?').join(', ')})
        ORDER BY item.lot_project_commission_receipt_id DESC,
          FIELD(r.release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention') ASC
      `,
      receiptIds
    );
  }

  let archivedReceiptRows = [];
  let archivedItemRows = [];
  if (hasArchives) {
    [archivedReceiptRows] = await connection.query(
      `
        SELECT
          archived.source_commission_receipt_id AS lot_project_commission_receipt_id,
          archived.source_commission_id AS lot_project_commission_id,
          archived.lot_project_id,
          archived.lot_project_listing_id,
          archived.lot_project_client_profile_id,
          archived.accredited_seller_id,
          archived.project_name_snapshot AS lot_project_name,
          archived.project_location_snapshot AS lot_project_location,
          archived.unit_id_snapshot AS archived_unit_snapshot,
          MAX(sale_account.unit_id_snapshot) AS account_unit_snapshot,
          ${hasCombinations ? 'MAX(sale_package.combination_id) AS combination_id, MAX(CAST(sale_package.reservation_snapshot AS CHAR)) AS reservation_snapshot,' : ''}
          archived.buyer_name_snapshot AS buyer_full_name,
          archived.commission_role,
          archived.commission_rate,
          archived.gross_commission_amount AS commission_gross_amount,
          MAX(archived.receipt_bank_name) AS bank_name,
          MAX(archived.receipt_account_number) AS account_number,
          MAX(archived.receipt_date) AS receipt_date,
          MAX(archived.receipt_reference_number) AS reference_number,
          MAX(archived.receipt_witness_name) AS witness_name,
          MAX(archived.receipt_total_amount) AS total_amount,
          MAX(COALESCE(archived.receipt_status, 'active')) AS receipt_status,
          MAX(archived.archived_at) AS created_at,
          MAX(archived.receipt_created_by_name) AS created_by_name,
          NULL AS signed_copy_id,
          NULL AS signed_copy_file_name,
          NULL AS signed_copy_file_type,
          0 AS signed_copy_file_size,
          NULL AS signed_copy_version,
          NULL AS signed_copy_scan_status,
          NULL AS signed_copy_uploaded_at,
          1 AS is_archived
        FROM lot_project_archived_commission_releases archived
        ${sellerAccountJoin('archived', hasCombinations)}
        WHERE archived.accredited_seller_id = ?
          AND archived.source_commission_receipt_id IS NOT NULL
          ${projectFilter('archived.lot_project_id', projectIds)}
        GROUP BY
          archived.source_commission_receipt_id,
          archived.source_commission_id,
          archived.lot_project_id,
          archived.lot_project_listing_id,
          archived.lot_project_client_profile_id,
          archived.accredited_seller_id,
          archived.project_name_snapshot,
          archived.project_location_snapshot,
          archived.unit_id_snapshot,
          archived.buyer_name_snapshot,
          archived.commission_role,
          archived.commission_rate,
          archived.gross_commission_amount
        ORDER BY receipt_date DESC, lot_project_commission_receipt_id DESC
      `,
      [sellerId, ...projectParams(projectIds)]
    );

    [archivedItemRows] = await connection.query(
      `
        SELECT
          archived.source_commission_receipt_id AS lot_project_commission_receipt_id,
          archived.net_release_amount AS release_amount,
          archived.source_commission_release_id AS lot_project_commission_release_id,
          archived.release_stage,
          archived.release_trigger_percent,
          archived.release_percent,
          archived.gross_release_amount,
          archived.gross_commission_amount AS commission_gross_amount,
          archived.deduction_amount,
          archived.net_release_amount,
          archived.actual_release_date,
          archived.release_entry_mode,
          archived.release_recorded_at,
          archived.historical_release_note
        FROM lot_project_archived_commission_releases archived
        WHERE archived.accredited_seller_id = ?
          AND archived.source_commission_receipt_id IS NOT NULL
          ${projectFilter('archived.lot_project_id', projectIds)}
        ORDER BY archived.source_commission_receipt_id DESC,
          FIELD(archived.release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention') ASC
      `,
      [sellerId, ...projectParams(projectIds)]
    );
  }

  const receipts = mapReceiptRows(
    [...receiptRows.map((row) => ({ ...row, is_archived: 0 })), ...archivedReceiptRows],
    [...itemRows, ...archivedItemRows]
  ).sort((a, b) => {
    const dateCompare = String(b.receiptDate || '').localeCompare(String(a.receiptDate || ''));
    if (dateCompare !== 0) return dateCompare;
    return Number(b.receiptId || 0) - Number(a.receiptId || 0);
  });

  return {
    seller,
    availableGroups: [...groupMap.values()],
    receipts,
  };
};

export const getAccreditedSellerProofOfIncomeData = async (req, res) => {
  const connection = await db.getConnection();
  try {
    const user = await requireReceiptPermission(req, res, PERMISSIONS.SYSTEM_ACCREDITED_VIEW);
    if (!user) return;
    if (req.query?.purpose === 'print' && !roleHasPermission(user, PERMISSIONS.SYSTEM_ACCREDITED_PRINT)) {
      return res.status(403).json({ message: 'You do not have permission to print Proof of Income.' });
    }

    const sellerId = Number(req.params.sellerId || 0);
    if (!sellerId) return res.status(400).json({ message: 'Seller id is required.' });

    await ensureCommissionReceiptTables(connection);
    const data = await loadSellerReceiptData(connection, sellerId, await getAccessibleProjectIds(user, connection));
    if (!data) return res.status(404).json({ message: 'Accredited seller not found.' });

    res.set?.('Cache-Control', 'private, no-store');
    return res.json({ success: true, data });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

export const getAccreditedSellerIncomeRangeReport = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await requireReceiptPermission(req, res, PERMISSIONS.SYSTEM_ACCREDITED_VIEW);
    if (!user) return;

    const sellerId = Number(req.params.sellerId || 0);
    if (!sellerId) return res.status(400).json({ message: 'Seller id is required.' });

    const range = normalizeSellerIncomeRange(req.query.startDate, req.query.endDate);

    await ensureCommissionReceiptTables(connection);
    const seller = await getSellerReceiptIdentity(connection, sellerId);
    if (!seller) return res.status(404).json({ message: 'Accredited seller not found.' });

    const hasTransferredPayees = await tableExists(connection, 'lot_project_transferred_release_payees');
    const hasCombinations = await tableExists(connection, 'lot_project_combination_accounts')
      && await tableExists(connection, 'lot_project_listing_combinations');
    const projectIds = await getAccessibleProjectIds(user, connection);
    const [rows] = await connection.query(
      buildSellerIncomeRangeQuery(hasTransferredPayees, hasCombinations, projectIds),
      [
        sellerId,
        sellerId,
        range.startDate,
        range.endDate,
        sellerId,
        sellerId,
        range.startDate,
        range.endDate,
        ...projectParams(projectIds),
      ]
    );

    const entries = rows.map(mapSellerIncomeRangeRow);
    const summary = summarizeSellerIncomeRangeRows(entries);

    res.set?.('Cache-Control', 'private, no-store');
    return res.json({
      success: true,
      data: {
        seller,
        range,
        summary,
        entries,
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    return res.status(error?.statusCode || 500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

export const createAccreditedSellerProofOfIncomeReceipt = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await requireReceiptPermission(req, res, PERMISSIONS.SYSTEM_ACCREDITED_UPLOAD_PROOF);
    if (!user) return;

    const sellerId = Number(req.params.sellerId || 0);
    const commissionId = Number(req.body.commissionId || 0);
    const releaseIds = [...new Set((Array.isArray(req.body.releaseIds) ? req.body.releaseIds : []).map(Number).filter(Boolean))];
    const paymentMethod = String(req.body.paymentMethod || 'bank_transfer').trim().toLowerCase();
    if (!['cash','bank_transfer','check','other'].includes(paymentMethod)) return res.status(400).json({ message: 'Select a valid payment method.' });
    const bankName = paymentMethod === 'cash' ? 'Not applicable (Cash)' : String(req.body.bankName || '').trim();
    const accountNumber = paymentMethod === 'cash' ? 'Not applicable' : String(req.body.accountNumber || '').trim();
    const receiptDate = String(req.body.receiptDate || '').trim();
    let referenceNumber = paymentMethod === 'cash' ? `PENDING-CASH-${randomUUID()}` : String(req.body.referenceNumber || '').trim();
    const witnessName = String(req.body.witnessName || '').trim();

    if (!sellerId) return res.status(400).json({ message: 'Seller id is required.' });
    if (!commissionId) return res.status(400).json({ message: 'Select a commission release group.' });
    if (!releaseIds.length) return res.status(400).json({ message: 'Select at least one released commission stage.' });
    if (!bankName) return res.status(400).json({ message: 'Bank is required.' });
    if (!accountNumber) return res.status(400).json({ message: 'Account number is required.' });
    if (!parseIsoDateOnly(receiptDate)) return res.status(400).json({ message: 'Enter a valid receipt date.' });
    if (receiptDate > todayDateOnly()) return res.status(400).json({ message: 'Receipt date cannot be in the future.' });
    if (!referenceNumber) return res.status(400).json({ message: 'Reference number is required.' });
    if (!witnessName) return res.status(400).json({ message: 'Witness name is required.' });
    try { validateReleaseReceiptDetails({bankName, accountNumber, receiptDate, referenceNumber, witnessName}, null, todayDateOnly(), paymentMethod); }
    catch (error) { return res.status(400).json({ message: error.message }); }

    await ensureCommissionReceiptTables(connection);
    await connection.beginTransaction();

    const seller = await getSellerReceiptIdentity(connection, sellerId);
    if (!seller) throw Object.assign(new Error('Accredited seller not found.'), { statusCode: 404 });

    const placeholders = releaseIds.map(() => '?').join(', ');
    const hasTransferredPayees = await tableExists(connection,'lot_project_transferred_release_payees');
    const hasArchives = await tableExists(connection, 'lot_project_archived_commission_releases');
    const [releaseRows] = await connection.query(
      `
        SELECT
          c.lot_project_commission_id,
          c.lot_project_id,
          c.lot_project_listing_id,
          c.lot_project_client_profile_id,
          c.lot_project_account_id,
          c.accredited_seller_id,
          c.sale_owner_accredited_seller_id,
          c.commission_rate_type,
          c.commission_role,
          lp.lot_project_name,
          lp.lot_project_location,
          l.lot_project_listing_unit_id,
          cp.buyer_full_name,
          r.lot_project_commission_release_id,
          r.release_stage,
          r.release_percent,
          r.gross_release_amount,
          r.deduction_amount,
          r.net_release_amount,
          r.release_status,
          r.actual_release_date,
          receipt_item.lot_project_commission_receipt_item_id,
          ${hasArchives ? activeArchivedReceiptExists : '0'} AS has_archived_receipt,
          ${hasTransferredPayees ? 'original.original_payee_id' : 'NULL AS original_payee_id'}
        FROM lot_project_commission_releases r
        INNER JOIN lot_project_commissions c
          ON c.lot_project_commission_id = r.lot_project_commission_id
        INNER JOIN lot_projects lp
          ON lp.lot_project_id = c.lot_project_id
        INNER JOIN lot_project_listings l
          ON l.lot_project_listing_id = c.lot_project_listing_id
        INNER JOIN lot_project_client_profiles cp
          ON cp.lot_project_client_profile_id = c.lot_project_client_profile_id
        LEFT JOIN lot_project_commission_receipt_items receipt_item
          ON receipt_item.lot_project_commission_release_id = r.lot_project_commission_release_id
        ${hasTransferredPayees ? 'LEFT JOIN lot_project_transferred_release_payees original ON original.release_id=r.lot_project_commission_release_id' : ''}
        WHERE r.lot_project_commission_release_id IN (${placeholders})
        FOR UPDATE
      `,
      releaseIds
    );

    if (releaseRows.length !== releaseIds.length) {
      throw Object.assign(new Error('One or more selected commission releases no longer exist.'), { statusCode: 400 });
    }

    const projectIds = await getAccessibleProjectIds(user, connection);
    if (projectIds !== null && releaseRows.some(row => !projectIds.includes(Number(row.lot_project_id)))) {
      throw Object.assign(new Error('You do not have access to this project.'), { statusCode: 403 });
    }

    const actualReleaseDates = releaseRows
      .map((row) => String(row.actual_release_date || '').slice(0, 10))
      .filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));
    if (actualReleaseDates.length !== releaseRows.length) {
      throw Object.assign(new Error('Every selected commission stage must have a valid actual release date before generating Proof of Income.'), { statusCode: 409 });
    }
    const latestActualReleaseDate = actualReleaseDates.sort().at(-1);
    if (receiptDate < latestActualReleaseDate) {
      throw Object.assign(new Error(`Receipt date cannot be before the latest selected commission release date (${latestActualReleaseDate}).`), { statusCode: 400 });
    }

    const invalidRow = releaseRows.find((row) => {
      const belongsToSeller = row.original_payee_id ? Number(row.original_payee_id) === sellerId :
        Number(row.accredited_seller_id) === sellerId ||
        (
          row.commission_rate_type === 'direct' &&
          Number(row.sale_owner_accredited_seller_id) === sellerId
        );

      return (
        !belongsToSeller ||
        Number(row.lot_project_commission_id) !== commissionId ||
        row.release_status !== 'Released' ||
        row.lot_project_commission_receipt_item_id || Number(row.has_archived_receipt)
      );
    });

    if (invalidRow) {
      throw Object.assign(new Error('Selected releases must be released, belong to the same seller and listing, and not be included in another receipt.'), { statusCode: 409 });
    }

    const first = releaseRows[0];
    const totalAmount = roundMoney(releaseRows.reduce((sum, row) => sum + Number(row.net_release_amount || 0), 0));
    if (totalAmount <= 0) throw Object.assign(new Error('Selected releases have no payable amount.'), { statusCode: 400 });

    const [receiptResult] = await connection.query(
      `
        INSERT INTO lot_project_commission_receipts (
          lot_project_id,
          lot_project_listing_id,
          lot_project_client_profile_id,
          lot_project_account_id,
          lot_project_commission_id,
          accredited_seller_id,
          bank_name,
          account_number,
          receipt_date,
          reference_number,
          witness_name,
          total_amount,
          receipt_status,
          created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
      `,
      [
        first.lot_project_id,
        first.lot_project_listing_id,
        first.lot_project_client_profile_id,
        first.lot_project_account_id || null,
        commissionId,
        sellerId,
        bankName,
        accountNumber,
        receiptDate,
        referenceNumber,
        witnessName,
        totalAmount,
        user.id,
      ]
    );

    if (paymentMethod === 'cash') {
      referenceNumber = makeCommissionCashReference({date: todayDateOnly(), unitCode: first.lot_project_listing_unit_id, id: receiptResult.insertId, kind: 'proof'});
      await connection.query('UPDATE lot_project_commission_receipts SET reference_number=? WHERE lot_project_commission_receipt_id=?', [referenceNumber, receiptResult.insertId]);
    }

    const itemValues = releaseRows.map((row) => [
      receiptResult.insertId,
      row.lot_project_commission_release_id,
      roundMoney(row.net_release_amount),
    ]);

    await connection.query(
      `
        INSERT INTO lot_project_commission_receipt_items (
          lot_project_commission_receipt_id,
          lot_project_commission_release_id,
          release_amount
        ) VALUES ?
      `,
      [itemValues]
    );

    await writeAuditLog(connection, req, {
      action: 'create',
      module: 'Commissions',
      entityType: 'lot_project_commission_receipt',
      entityId: String(receiptResult.insertId),
      entityLabel: `${seller.full_name} — ${first.lot_project_listing_unit_id}`,
      title: 'Generated seller proof of income receipt',
      description: `Generated a ${totalAmount.toFixed(2)} proof of income receipt from ${releaseRows.length} released commission stage(s).`,
      metadata: {
        sellerId,
        commissionId,
        releaseIds,
        referenceNumber,
        totalAmount,
      },
    });

    await connection.commit();

    const data = await loadSellerReceiptData(connection, sellerId, projectIds);
    const receipt = data?.receipts?.find((item) => Number(item.receiptId) === Number(receiptResult.insertId));

    return res.status(201).json({
      success: true,
      message: `Proof of income receipt generated from ${releaseRows.length} released commission stage(s).`,
      receipt,
      data,
    });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return res.status(error?.statusCode || 500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};





