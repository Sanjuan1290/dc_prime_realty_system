import {
  db,
  getAuthenticatedUser,
  getErrorMessage,
  tableExists,
  columnExists,
  getLatestActiveScheduleGenerationPredicate,
  refreshStaleDailyPenaltyCaches,
} from '../Lot_Projects/_shared/lotProject.shared.js';
import {
  buildMissingDocumentsPdfBuffer,
  buildSoaPdfBuffer,
  formatSoaReference,
  getManilaDateOnly,
  sanitizeAttachmentFileName,
} from '../../services/paymentSoaPdf.service.js';
import { writeAuditLog } from './auditLogs.controller.js';
import { PERMISSIONS, roleHasPermission } from '../../config/permissions.js';
import { getCompanyContactEmail, sendEmail } from '../../services/email.service.js';
import { canAccessProject, getAccessibleProjectIds } from '../../services/projectAccess.service.js';

const toDateOnly = (value) => {
  if (!value) return '-';
  if (typeof value === 'string') return value.slice(0, 10);
  return new Date(value).toISOString().slice(0, 10);
};

const toMoneyNumber = (value) => Number(Number(value || 0).toFixed(2));

const money = (value) =>
  new Intl.NumberFormat('en-PH', {
    style: 'currency',
    currency: 'PHP',
    minimumFractionDigits: 2,
  }).format(Number(value || 0));

const amountOnly = (value) =>
  new Intl.NumberFormat('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));

const longDate = (value) => {
  if (!value || value === '-') return '-';
  const clean = toDateOnly(value);
  const [year, month, day] = clean.split('-').map(Number);
  if (!year || !month || !day) return clean;
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'Asia/Manila',
  }).format(new Date(Date.UTC(year, month - 1, day)));
};

const escapeHtml = (value = '') =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const fullName = (row = {}) => {
  const name = [row.buyer_first_name, row.buyer_middle_name, row.buyer_last_name]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');

  return row.buyer_full_name || name || 'No buyer name';
};

const canViewNotifications = (user = {}) => roleHasPermission(user, PERMISSIONS.SYSTEM_NOTIFICATIONS_VIEW);
const canManageNotifications = (user = {}) => roleHasPermission(user, PERMISSIONS.SYSTEM_NOTIFICATIONS_MANAGE);

const appendProjectAccessFilter = async ({ connection, user, where, params, alias = 'p' }) => {
  const accessibleProjectIds = await getAccessibleProjectIds(user, connection);
  if (accessibleProjectIds === null) return;
  if (!accessibleProjectIds.length) {
    where.push('1 = 0');
    return;
  }
  where.push(`${alias}.lot_project_id IN (${accessibleProjectIds.map(() => '?').join(', ')})`);
  params.push(...accessibleProjectIds);
};

const DEFAULT_EMAIL_LOGO_URL = 'https://res.cloudinary.com/dvazrmgq9/image/upload/v1784705909/logo-mobile_2_i0damo.png';

const getEmailLogoUrl = () => String(process.env.EMAIL_LOGO_URL || DEFAULT_EMAIL_LOGO_URL).trim();

const pdfLogoCache = {
  url: '',
  expiresAt: 0,
  image: null,
};

const getCloudinaryJpegUrl = (url = '') => {
  const value = String(url || '').trim();
  if (!value.includes('/image/upload/')) return value;
  return value.replace('/image/upload/', '/image/upload/f_jpg,q_auto:good/');
};

const getPdfLogoImage = async () => {
  const sourceUrl = getEmailLogoUrl();
  if (!sourceUrl) return null;

  if (pdfLogoCache.url === sourceUrl && pdfLogoCache.image && pdfLogoCache.expiresAt > Date.now()) {
    return pdfLogoCache.image;
  }

  const candidates = [...new Set([getCloudinaryJpegUrl(sourceUrl), sourceUrl])];
  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        headers: { Accept: 'image/jpeg,image/jpg;q=0.9' },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) continue;

      const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!['image/jpeg', 'image/jpg'].includes(contentType)) continue;

      const content = Buffer.from(await response.arrayBuffer());
      if (content.length < 12 || content[0] !== 0xff || content[1] !== 0xd8) continue;

      const image = { content, contentType: 'image/jpeg' };
      pdfLogoCache.url = sourceUrl;
      pdfLogoCache.image = image;
      pdfLogoCache.expiresAt = Date.now() + (60 * 60 * 1000);
      return image;
    } catch {
      // Try the next candidate. The PDF falls back to the built-in mark when the remote logo is unavailable.
    }
  }

  return null;
};

const buildBrandedEmailHtml = ({
  companyName = 'D&C Prime Realty',
  title,
  bodyHtml,
  detailsHtml = '',
}) => `
  <div style="margin:0;background:#f1f5f9;padding:28px 14px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.6">
    <div style="max-width:640px;margin:0 auto;overflow:hidden;border:1px solid #dbe3ee;border-radius:16px;background:#ffffff">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:16px;border-bottom:1px solid #e2e8f0;padding:20px 24px">
        ${getEmailLogoUrl() ? `<img src="${escapeHtml(getEmailLogoUrl())}" alt="${escapeHtml(companyName)}" width="92" style="display:block;width:92px;max-width:92px;height:auto;border:0">` : '<div></div>'}
        <div style="font-size:13px;font-weight:700;color:#64748b;text-align:right">${escapeHtml(companyName)}</div>
      </div>
      <div style="padding:26px 24px">
        <h1 style="margin:0 0 18px;font-size:22px;line-height:1.25;color:#0f172a">${escapeHtml(title)}</h1>
        ${bodyHtml}
        ${detailsHtml}
        <div style="margin-top:24px;border-top:1px solid #e2e8f0;padding-top:16px;font-size:12px;font-weight:700;color:#64748b;text-align:center">
          This is an auto-generated email. Please do not reply to this message.
        </div>
      </div>
    </div>
  </div>
`;

const notificationLogTableSql = `
  CREATE TABLE IF NOT EXISTS lot_project_notification_logs (
    notification_log_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
    lot_project_id INT UNSIGNED NULL,
    lot_project_listing_id INT UNSIGNED NULL,
    lot_project_client_profile_id INT UNSIGNED NULL,
    lot_project_account_id BIGINT UNSIGNED NULL,
    lot_project_payment_schedule_id INT UNSIGNED NULL,
    notification_type ENUM('due_soon','overdue') NOT NULL,
    recipient_email VARCHAR(150) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    sent_by_user_id INT UNSIGNED NULL,
    sent_at DATETIME NULL,
    send_status ENUM('sent','failed','contacted') NOT NULL DEFAULT 'sent',
    error_message TEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (notification_log_id),
    KEY idx_notification_schedule (lot_project_payment_schedule_id),
    KEY idx_notification_project (lot_project_id),
    KEY idx_notification_listing (lot_project_listing_id),
    KEY idx_notification_client (lot_project_client_profile_id),
    KEY idx_notification_account (lot_project_account_id),
    KEY idx_notification_sender (sent_by_user_id),
    CONSTRAINT fk_notification_project
      FOREIGN KEY (lot_project_id) REFERENCES lot_projects (lot_project_id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_notification_listing
      FOREIGN KEY (lot_project_listing_id) REFERENCES lot_project_listings (lot_project_listing_id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_notification_client_profile
      FOREIGN KEY (lot_project_client_profile_id) REFERENCES lot_project_client_profiles (lot_project_client_profile_id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_notification_schedule
      FOREIGN KEY (lot_project_payment_schedule_id) REFERENCES lot_project_payment_schedules (lot_project_payment_schedule_id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_notification_sender
      FOREIGN KEY (sent_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const ensureNotificationTable = async (connection) => {
  await connection.query(notificationLogTableSql);
};

const documentNotificationLogTableSql = `
  CREATE TABLE IF NOT EXISTS lot_project_document_notification_logs (
    document_notification_log_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    lot_project_id INT UNSIGNED NULL,
    lot_project_listing_id INT UNSIGNED NOT NULL,
    lot_project_client_profile_id INT UNSIGNED NOT NULL,
    lot_project_account_id BIGINT UNSIGNED NULL,
    recipient_email VARCHAR(150) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    attachment_filename VARCHAR(255) NULL,
    sent_by_user_id INT UNSIGNED NULL,
    sent_at DATETIME NULL,
    send_status ENUM('sent','failed') NOT NULL DEFAULT 'sent',
    error_message TEXT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (document_notification_log_id),
    KEY idx_document_notification_listing_client (lot_project_listing_id, lot_project_client_profile_id),
    KEY idx_document_notification_project (lot_project_id),
    KEY idx_document_notification_account (lot_project_account_id),
    KEY idx_document_notification_sender (sent_by_user_id),
    CONSTRAINT fk_document_notification_project
      FOREIGN KEY (lot_project_id) REFERENCES lot_projects (lot_project_id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_document_notification_listing
      FOREIGN KEY (lot_project_listing_id) REFERENCES lot_project_listings (lot_project_listing_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_document_notification_client
      FOREIGN KEY (lot_project_client_profile_id) REFERENCES lot_project_client_profiles (lot_project_client_profile_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_document_notification_sender
      FOREIGN KEY (sent_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const ensureDocumentNotificationLogTable = async (connection) => {
  await connection.query(documentNotificationLogTableSql);
};

const soaStatementTableSql = `
  CREATE TABLE IF NOT EXISTS lot_project_soa_statements (
    soa_statement_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    soa_reference VARCHAR(32) NULL,
    lot_project_id INT UNSIGNED NOT NULL,
    lot_project_listing_id INT UNSIGNED NOT NULL,
    lot_project_client_profile_id INT UNSIGNED NOT NULL,
    lot_project_account_id BIGINT UNSIGNED NULL,
    lot_project_payment_schedule_id INT UNSIGNED NOT NULL,
    statement_date DATE NOT NULL,
    due_date DATE NULL,
    description VARCHAR(150) NOT NULL,
    total_contract_price DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    legal_misc_fee DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    due_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    discount_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    penalty_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    amount_paid DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    payment_due DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    recipient_email VARCHAR(150) NOT NULL,
    pdf_filename VARCHAR(255) NULL,
    snapshot_json JSON NULL,
    created_by_user_id INT UNSIGNED NULL,
    last_sent_by_user_id INT UNSIGNED NULL,
    first_sent_at DATETIME NULL,
    last_sent_at DATETIME NULL,
    sent_count INT UNSIGNED NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (soa_statement_id),
    UNIQUE KEY uq_soa_reference (soa_reference),
    UNIQUE KEY uq_soa_schedule (lot_project_payment_schedule_id),
    KEY idx_soa_project (lot_project_id),
    KEY idx_soa_listing (lot_project_listing_id),
    KEY idx_soa_client (lot_project_client_profile_id),
    KEY idx_soa_account (lot_project_account_id),
    KEY idx_soa_created_by (created_by_user_id),
    KEY idx_soa_last_sent_by (last_sent_by_user_id),
    CONSTRAINT fk_soa_project
      FOREIGN KEY (lot_project_id) REFERENCES lot_projects (lot_project_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_soa_listing
      FOREIGN KEY (lot_project_listing_id) REFERENCES lot_project_listings (lot_project_listing_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_soa_client
      FOREIGN KEY (lot_project_client_profile_id) REFERENCES lot_project_client_profiles (lot_project_client_profile_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_soa_schedule
      FOREIGN KEY (lot_project_payment_schedule_id) REFERENCES lot_project_payment_schedules (lot_project_payment_schedule_id)
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_soa_created_by
      FOREIGN KEY (created_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_soa_last_sent_by
      FOREIGN KEY (last_sent_by_user_id) REFERENCES users (id)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
`;

const ensureSoaStatementTable = async (connection) => {
  await connection.query(soaStatementTableSql);
};

const ensureNotificationTables = async (connection) => {
  await ensureNotificationTable(connection);
  await ensureDocumentNotificationLogTable(connection);
  await ensureSoaStatementTable(connection);
};

const mapNotificationRow = (row = {}) => {
  const dueAmount = toMoneyNumber(row.due_amount);
  const discountAmount = toMoneyNumber(row.discount_amount ?? row.discountAmount ?? 0);
  const penaltyAmount = toMoneyNumber(row.penalty_amount);
  const amountPaid = toMoneyNumber(row.amount_paid);
  const totalDue = toMoneyNumber(Math.max(dueAmount - discountAmount, 0) + penaltyAmount);
  const balance = toMoneyNumber(Math.max(totalDue - amountPaid, 0));
  const notificationType = row.notification_type || (row.is_overdue ? 'overdue' : 'due_soon');

  return {
    id: row.lot_project_payment_schedule_id,
    scheduleId: row.lot_project_payment_schedule_id,
    soaVersion: Number(row.soa_created_in_version || 0),
    notificationType,
    statusLabel: notificationType === 'overdue' ? 'Overdue' : 'Due Soon',
    projectId: row.lot_project_id,
    projectName: row.lot_project_name || 'Lot Project',
    projectSlug: row.lot_project_slug,
    listingId: row.lot_project_listing_id,
    unitId: row.lot_project_listing_unit_id,
    clientProfileId: row.lot_project_client_profile_id,
    accountId: row.lot_project_account_id ? Number(row.lot_project_account_id) : null,
    totalContractPrice: toMoneyNumber(row.lot_project_listing_tcp),
    legalMiscFee: toMoneyNumber(row.lot_project_listing_lmf_amount),
    companyName: row.company_name || 'D&C Prime Realty',
    companyEmail: row.company_email || getCompanyContactEmail('dcprimegold@gmail.com'),
    companyContactNumber: row.company_contact_number || row.reservation_contact_number || '(046) 866 0616',
    buyerName: fullName(row),
    buyerEmail: row.buyer_email || '',
    buyerContactNumber: row.buyer_contact_number || '',
    dueDate: toDateOnly(row.due_date),
    description: row.description || '-',
    dueAmount,
    discountAmount,
    penaltyAmount,
    amountPaid,
    paymentDue: balance,
    balance,
    totalDue,
    scheduleStatus: row.schedule_status || 'Unpaid',
    lastNotificationStatus: row.last_notification_status || null,
    lastNotificationAt: row.last_notification_at ? toDateOnly(row.last_notification_at) : null,
    lastNotificationType: row.last_notification_type || null,
    listingPath: row.lot_project_slug && row.lot_project_listing_unit_id
      ? `/portal/lot-projects/${row.lot_project_slug}/listings/${row.lot_project_listing_unit_id}`
      : '',
  };
};

const getScheduleDiscountExpression = async (connection, alias = 's', clientAlias = 'cp') => {
  const downpaymentDiscountFallback = `CASE
    WHEN LOWER(${alias}.description) LIKE '%downpayment%' OR LOWER(${alias}.description) LIKE '%down payment%'
      THEN ROUND(${alias}.due_amount * (COALESCE(${clientAlias}.soa_dp_discount_percentage, 0) / 100), 2)
    ELSE 0
  END`;

  const hasDiscountAmount = await columnExists(connection, 'lot_project_payment_schedules', 'discount_amount');
  if (!hasDiscountAmount) return downpaymentDiscountFallback;
  const legacyDiscount = `GREATEST(COALESCE(${alias}.discount_amount, 0), ${downpaymentDiscountFallback})`;
  if (!(await columnExists(connection, 'lot_project_payment_schedules', 'soa_created_in_version'))) return legacyDiscount;
  return `CASE WHEN ${alias}.soa_created_in_version IS NOT NULL THEN COALESCE(${alias}.discount_amount, 0) ELSE ${legacyDiscount} END`;
};

const getContractSnapshotExpressions = async (connection, listingAlias = 'l', clientAlias = 'cp') => {
  const hasSelectedTcp = await columnExists(connection, 'lot_project_client_profiles', 'soa_selected_tcp');
  const hasSelectedLmf = await columnExists(connection, 'lot_project_client_profiles', 'soa_selected_lmf_amount');

  return {
    tcp: hasSelectedTcp
      ? `COALESCE(${clientAlias}.soa_selected_tcp, ${listingAlias}.lot_project_listing_tcp)`
      : `${listingAlias}.lot_project_listing_tcp`,
    lmf: hasSelectedLmf
      ? `COALESCE(${clientAlias}.soa_selected_lmf_amount, ${listingAlias}.lot_project_listing_lmf_amount)`
      : `${listingAlias}.lot_project_listing_lmf_amount`,
  };
};

const getScheduleSortSql = (alias = 's') => `
  CASE
    WHEN LOWER(${alias}.description) LIKE '%reservation%' THEN 0
    WHEN LOWER(${alias}.description) LIKE '%downpayment%' OR LOWER(${alias}.description) LIKE '%down payment%' THEN 1
    WHEN LOWER(${alias}.description) LIKE '%monthly%' THEN 2
    WHEN LOWER(${alias}.description) LIKE '%legal%' OR LOWER(${alias}.description) LIKE '%misc%' OR LOWER(${alias}.description) LIKE '%lmf%' THEN 3
    ELSE 4
  END
`;

const getScheduleNotificationRow = async (connection, scheduleId) => {
  const discountExpr = await getScheduleDiscountExpression(connection, 's');
  const contractSnapshot = await getContractSnapshotExpressions(connection);

  const [rows] = await connection.query(
    `
      SELECT
        s.*,
        ${discountExpr} AS discount_amount,
        p.lot_project_name,
        p.lot_project_slug,
        l.lot_project_listing_unit_id,
        ${contractSnapshot.tcp} AS lot_project_listing_tcp,
        ${contractSnapshot.lmf} AS lot_project_listing_lmf_amount,
        st.company_name,
        st.company_email,
        st.company_contact_number,
        st.reservation_contact_number,
        cp.buyer_first_name,
        cp.buyer_middle_name,
        cp.buyer_last_name,
        cp.buyer_full_name,
        cp.buyer_email,
        cp.buyer_contact_number,
        CASE
          WHEN s.due_date < CURDATE() THEN 'overdue'
          WHEN s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY) THEN 'due_soon'
          ELSE 'not_due'
        END AS notification_type
      FROM lot_project_payment_schedules s
      INNER JOIN lot_projects p
        ON p.lot_project_id = s.lot_project_id
      INNER JOIN lot_project_listings l
        ON l.lot_project_listing_id = s.lot_project_listing_id
      INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_client_profile_id = s.lot_project_client_profile_id
      LEFT JOIN lot_project_settings st
        ON st.lot_project_id = p.lot_project_id
      WHERE s.lot_project_payment_schedule_id = ?
        AND ${getLatestActiveScheduleGenerationPredicate('s')}
      LIMIT 1
    `,
    [scheduleId]
  );

  return rows[0] || null;
};

const prepareSoaStatement = async (connection, notification, userId) => {
  const statementDate = getManilaDateOnly();
  const snapshot = {
    statementDate,
    scheduleId: notification.scheduleId,
    ...(notification.soaVersion ? { soaVersion: notification.soaVersion } : {}),
    projectId: notification.projectId,
    projectName: notification.projectName,
    listingId: notification.listingId,
    unitId: notification.unitId,
    clientProfileId: notification.clientProfileId,
    accountId: notification.accountId,
    buyerName: notification.buyerName,
    buyerEmail: notification.buyerEmail,
    dueDate: notification.dueDate,
    description: notification.description,
    totalContractPrice: notification.totalContractPrice,
    legalMiscFee: notification.legalMiscFee,
    dueAmount: notification.dueAmount,
    discountAmount: notification.discountAmount,
    penaltyAmount: notification.penaltyAmount,
    amountPaid: notification.amountPaid,
    paymentDue: notification.paymentDue,
    notificationType: notification.notificationType,
  };

  await connection.beginTransaction();
  try {
    await connection.query(
      `
        INSERT INTO lot_project_soa_statements (
          lot_project_id,
          lot_project_listing_id,
          lot_project_client_profile_id,
          lot_project_account_id,
          lot_project_payment_schedule_id,
          statement_date,
          due_date,
          description,
          total_contract_price,
          legal_misc_fee,
          due_amount,
          discount_amount,
          penalty_amount,
          amount_paid,
          payment_due,
          recipient_email,
          snapshot_json,
          created_by_user_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          lot_project_account_id = COALESCE(VALUES(lot_project_account_id), lot_project_account_id),
          statement_date = VALUES(statement_date),
          due_date = VALUES(due_date),
          description = VALUES(description),
          total_contract_price = VALUES(total_contract_price),
          legal_misc_fee = VALUES(legal_misc_fee),
          due_amount = VALUES(due_amount),
          discount_amount = VALUES(discount_amount),
          penalty_amount = VALUES(penalty_amount),
          amount_paid = VALUES(amount_paid),
          payment_due = VALUES(payment_due),
          recipient_email = VALUES(recipient_email),
          snapshot_json = VALUES(snapshot_json),
          created_by_user_id = COALESCE(created_by_user_id, VALUES(created_by_user_id))
      `,
      [
        notification.projectId,
        notification.listingId,
        notification.clientProfileId,
        notification.accountId,
        notification.scheduleId,
        statementDate,
        notification.dueDate === '-' ? null : notification.dueDate,
        notification.description,
        notification.totalContractPrice,
        notification.legalMiscFee,
        notification.dueAmount,
        notification.discountAmount,
        notification.penaltyAmount,
        notification.amountPaid,
        notification.paymentDue,
        notification.buyerEmail,
        JSON.stringify(snapshot),
        userId,
      ]
    );

    const [rows] = await connection.query(
      `
        SELECT soa_statement_id, soa_reference
        FROM lot_project_soa_statements
        WHERE lot_project_payment_schedule_id = ?
        FOR UPDATE
      `,
      [notification.scheduleId]
    );

    const statement = rows[0];
    if (!statement) throw new Error('Unable to create Statement of Account record.');

    const soaReference = statement.soa_reference || formatSoaReference(statement.soa_statement_id, statementDate);
    const pdfFilename = sanitizeAttachmentFileName(
      `${soaReference}-${notification.projectName}-${notification.unitId}`
    );
    const finalSnapshot = JSON.stringify({ ...snapshot, soaReference, pdfFilename });

    await connection.query(
      `
        UPDATE lot_project_soa_statements
        SET soa_reference = ?, pdf_filename = ?, snapshot_json = ?
        WHERE soa_statement_id = ?
      `,
      [soaReference, pdfFilename, finalSnapshot, statement.soa_statement_id]
    );

    await connection.commit();
    return {
      statementId: Number(statement.soa_statement_id),
      soaReference,
      statementDate,
      pdfFilename,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  }
};

const markSoaStatementSent = async (connection, statementId, userId, recipientEmail, pdfFilename) => {
  await connection.query(
    `
      UPDATE lot_project_soa_statements
      SET
        recipient_email = ?,
        pdf_filename = ?,
        last_sent_by_user_id = ?,
        first_sent_at = COALESCE(first_sent_at, NOW()),
        last_sent_at = NOW(),
        sent_count = sent_count + 1
      WHERE soa_statement_id = ?
    `,
    [recipientEmail, pdfFilename, userId, statementId]
  );
};

const buildNotificationMessage = (notification, statement) => {
  const isOverdue = notification.notificationType === 'overdue';
  const dueDateLabel = longDate(notification.dueDate);
  const companyName = notification.companyName || 'D&C Prime Realty';
  const companyEmail = notification.companyEmail || 'dcprimerealty@gmail.com';
  const companyContactNumber = notification.companyContactNumber || '(046) 866-0616';
  const subject = isOverdue
    ? `Statement of Account - Overdue - ${notification.projectName} ${notification.unitId} - ${statement.soaReference}`
    : `Statement of Account - Payment Reminder - ${notification.projectName} ${notification.unitId} - ${statement.soaReference}`;
  const opening = isOverdue
    ? `Our records show that your ${notification.description} amounting to ${money(notification.paymentDue)} was due on ${dueDateLabel}.`
    : `This is a reminder that your ${notification.description} amounting to ${money(notification.paymentDue)} is due on ${dueDateLabel}.`;

  const textMessage = [
    `Dear ${notification.buyerName},`,
    '',
    opening,
    '',
    `Your Statement of Account (${statement.soaReference}) is attached as a PDF.`,
    'If you have already made the payment, please disregard this message.',
    '',
    `For questions, contact ${companyName} at ${companyContactNumber} or ${companyEmail}.`,
    '',
    'Thank you,',
    companyName,
  ].join('\n');

  const detailsHtml = `
    <div style="margin:20px 0 0;overflow:hidden;border:1px solid #dbe3ee;border-radius:12px">
      <table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="width:38%;background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569">SOA Number</td><td style="padding:10px 12px;font-weight:700">${escapeHtml(statement.soaReference)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Project</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0">${escapeHtml(notification.projectName)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Unit</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0">${escapeHtml(notification.unitId)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Amount Due</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0;font-weight:800;color:#b91c1c">${escapeHtml(money(notification.paymentDue))}</td></tr>
      </table>
    </div>
  `;
  const htmlMessage = buildBrandedEmailHtml({
    companyName,
    title: isOverdue ? 'Overdue Payment Notice' : 'Payment Reminder',
    bodyHtml: `
      <p style="margin:0 0 16px">Dear ${escapeHtml(notification.buyerName)},</p>
      <p style="margin:0 0 16px">${escapeHtml(opening)}</p>
      <p style="margin:0 0 16px">Your Statement of Account is attached as a PDF for your reference.</p>
      <p style="margin:0 0 16px">If you have already made the payment, please disregard this message.</p>
      <p style="margin:0">For questions, contact ${escapeHtml(companyName)} at ${escapeHtml(companyContactNumber)} or ${escapeHtml(companyEmail)}.</p>
    `,
    detailsHtml,
  });

  return { subject, textMessage, htmlMessage };
};

export const getPaymentDueNotifications = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before viewing notifications.' });
    if (!canViewNotifications(user)) return res.status(403).json({ message: 'You do not have permission to view notifications.' });

    if (!(await tableExists(connection, 'lot_project_payment_schedules'))) {
      return res.status(500).json({ message: 'lot_project_payment_schedules table does not exist.' });
    }

    await ensureNotificationTable(connection);

    // Notifications read stored penalty_amount for summaries and email/PDF
    // payloads, so repair only stale daily-penalty caches before reading them.
    await refreshStaleDailyPenaltyCaches(connection);

    const category = String(req.query.category || 'all').toLowerCase();
    await ensureDocumentNotificationLogTable(connection);

    const search = String(req.query.search || '').trim();
    const projectSlug = String(req.query.projectSlug || '').trim();
    const discountExpr = await getScheduleDiscountExpression(connection, 's');
    const contractSnapshot = await getContractSnapshotExpressions(connection);
    const unpaidBalanceExpr = `GREATEST((s.due_amount + s.penalty_amount - ${discountExpr}) - s.amount_paid, 0)`;

    const where = [
      `s.schedule_status IN ('Unpaid', 'Partial', 'Overdue')`,
      `${unpaidBalanceExpr} > 0`,
      `s.due_date IS NOT NULL`,
      `(
        (s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY))
        OR s.due_date < CURDATE()
      )`,
    ];
    const params = [];
    await appendProjectAccessFilter({ connection, user, where, params, alias: 'p' });

    if (category === 'due_soon') {
      where.push(`s.due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)`);
    }

    if (category === 'overdue') {
      where.push(`s.due_date < CURDATE()`);
    }

    if (projectSlug) {
      where.push(`p.lot_project_slug = ?`);
      params.push(projectSlug);
    }

    if (search) {
      where.push(`(
        p.lot_project_name LIKE ?
        OR l.lot_project_listing_unit_id LIKE ?
        OR cp.buyer_full_name LIKE ?
        OR cp.buyer_email LIKE ?
        OR s.description LIKE ?
      )`);
      const like = `%${search}%`;
      params.push(like, like, like, like, like);
    }

    const [rows] = await connection.query(
      `
        SELECT
          s.*,
          ${discountExpr} AS discount_amount,
          p.lot_project_name,
          p.lot_project_slug,
          l.lot_project_listing_unit_id,
          ${contractSnapshot.tcp} AS lot_project_listing_tcp,
          ${contractSnapshot.lmf} AS lot_project_listing_lmf_amount,
          st.company_name,
          st.company_email,
          st.company_contact_number,
          st.reservation_contact_number,
          cp.buyer_first_name,
          cp.buyer_middle_name,
          cp.buyer_last_name,
          cp.buyer_full_name,
          cp.buyer_email,
          cp.buyer_contact_number,
          CASE
            WHEN s.due_date < CURDATE() THEN 'overdue'
            ELSE 'due_soon'
          END AS notification_type,
          latest_log.send_status AS last_notification_status,
          latest_log.created_at AS last_notification_at,
          latest_log.notification_type AS last_notification_type
        FROM lot_project_payment_schedules s
        INNER JOIN lot_projects p
          ON p.lot_project_id = s.lot_project_id
        INNER JOIN lot_project_listings l
          ON l.lot_project_listing_id = s.lot_project_listing_id
        INNER JOIN lot_project_client_profiles cp
          ON cp.lot_project_client_profile_id = s.lot_project_client_profile_id
        LEFT JOIN lot_project_settings st
          ON st.lot_project_id = p.lot_project_id
        LEFT JOIN (
          SELECT nl.*
          FROM lot_project_notification_logs nl
          INNER JOIN (
            SELECT lot_project_payment_schedule_id, MAX(notification_log_id) AS latest_id
            FROM lot_project_notification_logs
            GROUP BY lot_project_payment_schedule_id
          ) latest
            ON latest.latest_id = nl.notification_log_id
        ) latest_log
          ON latest_log.lot_project_payment_schedule_id = s.lot_project_payment_schedule_id
        WHERE ${where.join(' AND ')}
          AND ${getLatestActiveScheduleGenerationPredicate('s')}
        ORDER BY
          CASE WHEN s.due_date < CURDATE() THEN 0 ELSE 1 END,
          s.due_date ASC,
          ${getScheduleSortSql('s')},
          p.lot_project_name ASC,
          l.lot_project_listing_unit_id ASC
      `,
      params
    );

    const notifications = rows.map(mapNotificationRow);
    const summary = notifications.reduce(
      (acc, item) => {
        acc.total += 1;
        acc.totalPaymentDue += item.paymentDue;
        acc.totalPenalty += item.penaltyAmount;
        if (item.notificationType === 'overdue') acc.overdue += 1;
        if (item.notificationType === 'due_soon') acc.dueSoon += 1;
        return acc;
      },
      { total: 0, dueSoon: 0, overdue: 0, totalPaymentDue: 0, totalPenalty: 0 }
    );

    summary.totalPaymentDue = toMoneyNumber(summary.totalPaymentDue);
    summary.totalPenalty = toMoneyNumber(summary.totalPenalty);

    return res.json({
      success: true,
      message: 'Payment notifications loaded.',
      data: {
        summary,
        notifications,
      },
    });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

export const sendPaymentDueNotification = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before sending a notification.' });
    if (!canManageNotifications(user)) return res.status(403).json({ message: 'You do not have permission to manage notifications.' });

    await ensureNotificationTables(connection);

    const scheduleId = Number(req.params.scheduleId || 0);
    if (!scheduleId) return res.status(400).json({ message: 'Payment schedule id is required.' });

    let row = await getScheduleNotificationRow(connection, scheduleId);
    if (!row) return res.status(404).json({ message: 'Payment schedule not found.' });
    if (!(await canAccessProject(user, Number(row.lot_project_id || 0), connection))) {
      return res.status(403).json({ message: 'You do not have access to this project.' });
    }

    // A direct Send request may arrive without first opening the list page.
    // Refresh this project's stale cache and re-read the schedule so the
    // outgoing notice cannot use an old penalty amount.
    await refreshStaleDailyPenaltyCaches(connection, { lotProjectId: Number(row.lot_project_id || 0) });
    row = await getScheduleNotificationRow(connection, scheduleId);
    if (!row) return res.status(404).json({ message: 'Payment schedule not found after penalty refresh.' });

    const notification = mapNotificationRow(row);
    if (!notification.buyerEmail) {
      return res.status(400).json({ message: 'Buyer email is missing. Add buyer email before sending notification.' });
    }

    if (!['Unpaid', 'Partial', 'Overdue'].includes(notification.scheduleStatus)) {
      return res.status(400).json({ message: 'Only unpaid, partial, or overdue schedules can receive payment notifications.' });
    }

    if (notification.paymentDue <= 0) {
      return res.status(400).json({ message: 'This payment schedule has no remaining amount due.' });
    }

    if (!['due_soon', 'overdue'].includes(notification.notificationType)) {
      return res.status(400).json({ message: 'This schedule is not due within 7 days or overdue.' });
    }

    const statement = await prepareSoaStatement(connection, notification, user.id);
    const { subject, textMessage, htmlMessage } = buildNotificationMessage(notification, statement);
    const pdfLogoImage = await getPdfLogoImage();
    const pdfBuffer = buildSoaPdfBuffer({
      notification,
      soaReference: statement.soaReference,
      statementDate: statement.statementDate,
      logoImage: pdfLogoImage,
    });
    const logMessage = `${textMessage}\n\nAttachment: ${statement.pdfFilename}`;

    try {
      await sendEmail({
        to: notification.buyerEmail,
        subject,
        text: textMessage,
        html: htmlMessage,
        attachments: [
          {
            filename: statement.pdfFilename,
            content: pdfBuffer,
            contentType: 'application/pdf',
            contentDisposition: 'attachment',
          },
        ],
      });

      await markSoaStatementSent(
        connection,
        statement.statementId,
        user.id,
        notification.buyerEmail,
        statement.pdfFilename
      );

      await connection.query(
        `
          INSERT INTO lot_project_notification_logs (
            lot_project_id,
            lot_project_listing_id,
            lot_project_client_profile_id,
            lot_project_account_id,
            lot_project_payment_schedule_id,
            notification_type,
            recipient_email,
            subject,
            message,
            sent_by_user_id,
            sent_at,
            send_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'sent')
        `,
        [
          row.lot_project_id,
          row.lot_project_listing_id,
          row.lot_project_client_profile_id,
          row.lot_project_account_id || null,
          row.lot_project_payment_schedule_id,
          notification.notificationType,
          notification.buyerEmail,
          subject,
          logMessage,
          user.id,
        ]
      );

      return res.json({
        success: true,
        message: `${notification.statusLabel} email sent to ${notification.buyerEmail} with ${statement.pdfFilename} attached.`,
        data: {
          soaReference: statement.soaReference,
          attachmentFilename: statement.pdfFilename,
        },
      });
    } catch (emailError) {
      await connection.query(
        `
          INSERT INTO lot_project_notification_logs (
            lot_project_id,
            lot_project_listing_id,
            lot_project_client_profile_id,
            lot_project_account_id,
            lot_project_payment_schedule_id,
            notification_type,
            recipient_email,
            subject,
            message,
            sent_by_user_id,
            sent_at,
            send_status,
            error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'failed', ?)
        `,
        [
          row.lot_project_id,
          row.lot_project_listing_id,
          row.lot_project_client_profile_id,
          row.lot_project_account_id || null,
          row.lot_project_payment_schedule_id,
          notification.notificationType,
          notification.buyerEmail,
          subject,
          logMessage,
          user.id,
          emailError?.message || 'Failed to send email.',
        ]
      );

      return res.status(500).json({ message: emailError?.message || 'Failed to send notification email.' });
    }
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

export const markPaymentDueContacted = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before marking notification as contacted.' });
    if (!canManageNotifications(user)) return res.status(403).json({ message: 'You do not have permission to manage notifications.' });

    await ensureNotificationTable(connection);

    const scheduleId = Number(req.params.scheduleId || 0);
    if (!scheduleId) return res.status(400).json({ message: 'Payment schedule id is required.' });

    const row = await getScheduleNotificationRow(connection, scheduleId);
    if (!row) return res.status(404).json({ message: 'Payment schedule not found.' });
    if (!(await canAccessProject(user, Number(row.lot_project_id || 0), connection))) {
      return res.status(403).json({ message: 'You do not have access to this project.' });
    }

    const notification = mapNotificationRow(row);
    const subject = `${notification.statusLabel} contacted - ${notification.projectName} ${notification.unitId}`;
    const actorName = [user.first_name, user.middle_name, user.last_name].map((part) => String(part || '').trim()).filter(Boolean).join(' ') || user.email || 'User';
    const actorIdentity = user.email && actorName !== user.email ? `${actorName} (${user.email})` : actorName;
    const contactNote = String(req.body?.message || 'Marked as contacted from System Notifications.').trim();
    const message = `${contactNote} Contacted by ${actorIdentity}.`;

    const [contactLogResult] = await connection.query(
      `
        INSERT INTO lot_project_notification_logs (
          lot_project_id,
          lot_project_listing_id,
          lot_project_client_profile_id,
          lot_project_account_id,
          lot_project_payment_schedule_id,
          notification_type,
          recipient_email,
          subject,
          message,
          sent_by_user_id,
          sent_at,
          send_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'contacted')
      `,
      [
        row.lot_project_id,
        row.lot_project_listing_id,
        row.lot_project_client_profile_id,
        row.lot_project_account_id || null,
        row.lot_project_payment_schedule_id,
        notification.notificationType,
        notification.buyerEmail || 'no-email-on-file',
        subject,
        message,
        user.id,
      ]
    );

    await writeAuditLog(connection, req, {
      actor: user,
      action: 'update',
      module: 'Notifications',
      entityType: 'lot_project_notification_log',
      entityId: String(contactLogResult.insertId),
      entityLabel: `${notification.projectName} ${notification.unitId} — ${notification.buyerName}`,
      title: 'Marked payment notification as contacted',
      description: `${actorName} marked the ${String(notification.statusLabel || 'payment').toLowerCase()} notification as contacted for ${notification.buyerName} on ${notification.projectName} ${notification.unitId}.`,
      metadata: {
        notificationLogId: Number(contactLogResult.insertId),
        paymentScheduleId: scheduleId,
        projectId: row.lot_project_id,
        listingId: row.lot_project_listing_id,
        clientProfileId: row.lot_project_client_profile_id,
        accountId: row.lot_project_account_id || null,
        notificationType: notification.notificationType,
        buyerEmail: notification.buyerEmail || null,
      },
    });

    return res.json({
      success: true,
      message: `${notification.projectName} ${notification.unitId} marked as contacted by ${actorName}.`,
      data: {
        contactedBy: actorName,
        contactedByEmail: user.email || null,
        notificationLogId: Number(contactLogResult.insertId),
      },
    });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};


const getDocumentNotificationContext = async (connection, listingId, clientProfileId) => {
  const [contextRows] = await connection.query(
    `
      SELECT
        lp.lot_project_id,
        lp.lot_project_name,
        lp.lot_project_slug,
        l.lot_project_listing_id,
        l.lot_project_listing_unit_id,
        l.current_account_id AS lot_project_account_id,
        cp.lot_project_client_profile_id,
        cp.buyer_full_name,
        cp.buyer_first_name,
        cp.buyer_middle_name,
        cp.buyer_last_name,
        cp.buyer_email,
        cp.buyer_contact_number,
        st.company_name,
        st.company_email,
        st.company_contact_number,
        st.reservation_contact_number
      FROM lot_project_listings l
      INNER JOIN lot_projects lp
        ON lp.lot_project_id = l.lot_project_id
      INNER JOIN lot_project_client_profiles cp
        ON cp.lot_project_listing_id = l.lot_project_listing_id
      LEFT JOIN lot_project_settings st
        ON st.lot_project_id = lp.lot_project_id
      WHERE l.lot_project_listing_id = ?
        AND cp.lot_project_client_profile_id = ?
      LIMIT 1
    `,
    [listingId, clientProfileId]
  );

  const context = contextRows[0];
  if (!context) return null;

  const [documentRows] = await connection.query(
    `
      SELECT
        d.document_name,
        ld.lot_project_listing_document_is_required AS is_required,
        ld.lot_project_listing_document_responsible_party AS responsible_party,
        COALESCE(cd.lot_project_client_document_status, 'Missing') AS document_status
      FROM lot_project_listing_documents ld
      INNER JOIN documents d
        ON d.document_id = ld.document_id
      LEFT JOIN lot_project_client_documents cd
        ON cd.lot_project_listing_id = ld.lot_project_listing_id
       AND cd.lot_project_client_profile_id = ?
       AND cd.document_id = ld.document_id
      WHERE ld.lot_project_id = ?
        AND ld.lot_project_listing_id = ?
        AND ld.lot_project_listing_document_status = 'active'
        AND ld.lot_project_listing_document_responsible_party = 'client'
        AND COALESCE(cd.lot_project_client_document_status, 'Missing') IN ('Missing', 'Rejected')
      ORDER BY
        CASE COALESCE(cd.lot_project_client_document_status, 'Missing')
          WHEN 'Missing' THEN 0
          ELSE 1
        END,
        d.document_name ASC
    `,
    [clientProfileId, context.lot_project_id, listingId]
  );

  const buyerName = fullName(context);
  return {
    projectId: Number(context.lot_project_id),
    projectName: context.lot_project_name || 'Lot Project',
    projectSlug: context.lot_project_slug || '',
    listingId: Number(context.lot_project_listing_id),
    unitId: context.lot_project_listing_unit_id || '-',
    clientProfileId: Number(context.lot_project_client_profile_id),
    accountId: context.lot_project_account_id ? Number(context.lot_project_account_id) : null,
    buyerName,
    buyerEmail: context.buyer_email || '',
    buyerContactNumber: context.buyer_contact_number || '',
    companyName: context.company_name || 'D&C Prime Realty',
    companyEmail: context.company_email || getCompanyContactEmail('dcprimerealty@gmail.com'),
    companyContactNumber: context.company_contact_number || context.reservation_contact_number || '(046) 866-0616',
    missingDocuments: documentRows
      .filter((row) => Number(row.is_required || 0) === 1 && String(row.document_status || '').toLowerCase() === 'missing')
      .map((row) => row.document_name),
    rejectedDocuments: documentRows
      .filter((row) => Number(row.is_required || 0) === 1 && String(row.document_status || '').toLowerCase() === 'rejected')
      .map((row) => row.document_name),
    optionalMissingDocuments: documentRows
      .filter((row) => Number(row.is_required || 0) !== 1 && String(row.document_status || '').toLowerCase() === 'missing')
      .map((row) => row.document_name),
    optionalRejectedDocuments: documentRows
      .filter((row) => Number(row.is_required || 0) !== 1 && String(row.document_status || '').toLowerCase() === 'rejected')
      .map((row) => row.document_name),
  };
};

const buildDocumentNotificationMessage = (context, attachmentFilename) => {
  const missingCount = context.missingDocuments.length;
  const rejectedCount = context.rejectedDocuments.length;
  const companyName = context.companyName || 'D&C Prime Realty';
  const subject = `Documents Required From You - Unit ${context.unitId}`;
  const summaryParts = [];
  if (missingCount > 0) summaryParts.push(`${missingCount} missing`);
  if (rejectedCount > 0) summaryParts.push(`${rejectedCount} for resubmission`);
  const summaryText = summaryParts.join(' and ') || 'pending required documents';

  const textMessage = [
    `Dear ${context.buyerName},`,
    '',
    `Our records show ${summaryText} that require your action for Unit ${context.unitId}.`,
    `Your client document checklist is attached as ${attachmentFilename}.`,
    '',
    'Please submit the required client documents so we can continue processing your account. Optional client documents, when listed, do not block your checklist.',
    '',
    `For questions, contact ${companyName} at ${context.companyContactNumber} or ${context.companyEmail}.`,
    '',
    'Thank you,',
    companyName,
  ].join('\n');

  const detailsHtml = `
    <div style="margin:20px 0 0;overflow:hidden;border:1px solid #dbe3ee;border-radius:12px">
      <table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="width:38%;background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569">Client</td><td style="padding:10px 12px">${escapeHtml(context.buyerName)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Project</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0">${escapeHtml(context.projectName)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Unit No.</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0">${escapeHtml(context.unitId)}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">Missing</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0;font-weight:800;color:#b45309">${missingCount}</td></tr>
        <tr><td style="background:#f8fafc;padding:10px 12px;font-weight:700;color:#475569;border-top:1px solid #e2e8f0">For Resubmission</td><td style="padding:10px 12px;border-top:1px solid #e2e8f0;font-weight:800;color:#b91c1c">${rejectedCount}</td></tr>
      </table>
    </div>
  `;

  const htmlMessage = buildBrandedEmailHtml({
    companyName,
    title: `Documents Required From You - Unit ${context.unitId}`,
    bodyHtml: `
      <p style="margin:0 0 16px">Dear ${escapeHtml(context.buyerName)},</p>
      <p style="margin:0 0 16px">Our records show that some documents requiring your action for Unit <strong>${escapeHtml(context.unitId)}</strong> are still missing or need to be submitted again.</p>
      <p style="margin:0 0 16px">Your client document checklist is attached as a PDF. Internal/company and seller/agent documents are not included.</p>
      <p style="margin:0">Please submit the required client documents so we can continue processing your account. Optional client documents do not block completion. For questions, contact ${escapeHtml(companyName)} at ${escapeHtml(context.companyContactNumber)} or ${escapeHtml(context.companyEmail)}.</p>
    `,
    detailsHtml,
  });

  return { subject, textMessage, htmlMessage };
};

export const sendDocumentNotification = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before sending a document notification.' });
    if (!canManageNotifications(user)) return res.status(403).json({ message: 'You do not have permission to manage notifications.' });

    const listingId = Number(req.params.listingId || 0);
    const clientProfileId = Number(req.params.clientProfileId || 0);
    if (!listingId || !clientProfileId) {
      return res.status(400).json({ message: 'Listing and client profile are required.' });
    }

    const requiredTables = [
      'lot_projects',
      'lot_project_listings',
      'lot_project_listing_documents',
      'lot_project_client_profiles',
      'lot_project_client_documents',
      'documents',
    ];
    for (const tableName of requiredTables) {
      if (!(await tableExists(connection, tableName))) {
        return res.status(500).json({ message: `${tableName} table does not exist.` });
      }
    }

    await ensureDocumentNotificationLogTable(connection);
    const context = await getDocumentNotificationContext(connection, listingId, clientProfileId);
    if (!context) return res.status(404).json({ message: 'Buyer document record not found.' });
    if (!(await canAccessProject(user, Number(context.projectId || 0), connection))) {
      return res.status(403).json({ message: 'You do not have access to this project.' });
    }
    if (!context.buyerEmail) {
      return res.status(400).json({ message: 'Buyer email is missing. Add the buyer email before sending.' });
    }

    const totalPending = context.missingDocuments.length + context.rejectedDocuments.length;
    if (totalPending <= 0) {
      return res.status(400).json({ message: 'This buyer has no missing or rejected required client documents.' });
    }

    const attachmentFilename = sanitizeAttachmentFileName(
      `Client-Document-Requirements-${context.projectName}-${context.unitId}`
    );
    const pdfLogoImage = await getPdfLogoImage();
    const pdfBuffer = buildMissingDocumentsPdfBuffer({
      companyName: context.companyName,
      companyEmail: context.companyEmail,
      companyContactNumber: context.companyContactNumber,
      buyerName: context.buyerName,
      projectName: context.projectName,
      unitId: context.unitId,
      generatedDate: getManilaDateOnly(),
      missingDocuments: context.missingDocuments,
      rejectedDocuments: context.rejectedDocuments,
      optionalMissingDocuments: context.optionalMissingDocuments,
      optionalRejectedDocuments: context.optionalRejectedDocuments,
      logoImage: pdfLogoImage,
    });
    const { subject, textMessage, htmlMessage } = buildDocumentNotificationMessage(context, attachmentFilename);

    try {
      await sendEmail({
        to: context.buyerEmail,
        subject,
        text: textMessage,
        html: htmlMessage,
        attachments: [
          {
            filename: attachmentFilename,
            content: pdfBuffer,
            contentType: 'application/pdf',
            contentDisposition: 'attachment',
          },
        ],
      });

      await connection.query(
        `
          INSERT INTO lot_project_document_notification_logs (
            lot_project_id,
            lot_project_listing_id,
            lot_project_client_profile_id,
            lot_project_account_id,
            recipient_email,
            subject,
            message,
            attachment_filename,
            sent_by_user_id,
            sent_at,
            send_status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'sent')
        `,
        [
          context.projectId,
          context.listingId,
          context.clientProfileId,
          context.accountId,
          context.buyerEmail,
          subject,
          `${textMessage}\n\nAttachment: ${attachmentFilename}`,
          attachmentFilename,
          user.id,
        ]
      );

      await writeAuditLog(connection, req, {
        actor: user,
        action: 'send',
        module: 'Notifications',
        entityType: 'lot_project_client_document',
        entityId: String(context.clientProfileId),
        entityLabel: `${context.unitId} — ${context.buyerName}`,
        title: 'Sent client document requirements',
        description: `Sent the client-action document requirements PDF for ${context.unitId} to ${context.buyerEmail}.`,
        metadata: {
          projectId: context.projectId,
          listingId: context.listingId,
          clientProfileId: context.clientProfileId,
          missingCount: context.missingDocuments.length,
          rejectedCount: context.rejectedDocuments.length,
          optionalMissingCount: context.optionalMissingDocuments.length,
          optionalRejectedCount: context.optionalRejectedDocuments.length,
          attachmentFilename,
        },
      });

      return res.json({
        success: true,
        message: `Client document requirements email sent to ${context.buyerEmail} with ${attachmentFilename} attached.`,
        data: { attachmentFilename },
      });
    } catch (emailError) {
      await connection.query(
        `
          INSERT INTO lot_project_document_notification_logs (
            lot_project_id,
            lot_project_listing_id,
            lot_project_client_profile_id,
            lot_project_account_id,
            recipient_email,
            subject,
            message,
            attachment_filename,
            sent_by_user_id,
            sent_at,
            send_status,
            error_message
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), 'failed', ?)
        `,
        [
          context.projectId,
          context.listingId,
          context.clientProfileId,
          context.accountId,
          context.buyerEmail,
          subject,
          `${textMessage}\n\nAttachment: ${attachmentFilename}`,
          attachmentFilename,
          user.id,
          emailError?.message || 'Failed to send email.',
        ]
      );
      return res.status(500).json({ message: emailError?.message || 'Failed to send document requirements email.' });
    }
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};

export const getDocumentNotifications = async (req, res) => {
  const connection = await db.getConnection();

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please login before viewing document notifications.' });
    if (!canViewNotifications(user)) return res.status(403).json({ message: 'You do not have permission to view notifications.' });

    const requiredTables = [
      'lot_projects',
      'lot_project_listings',
      'lot_project_listing_documents',
      'lot_project_client_profiles',
      'lot_project_client_documents',
    ];

    for (const tableName of requiredTables) {
      if (!(await tableExists(connection, tableName))) {
        return res.json({
          success: true,
          data: {
            notifications: [],
            summary: { totalUnits: 0, pendingDocuments: 0, missingDocuments: 0, rejectedDocuments: 0, awaitingApproval: 0, clientActionDocuments: 0, clientPendingRequired: 0, clientMissingRequired: 0, clientRejectedRequired: 0 },
          },
        });
      }
    }

    const search = String(req.query.search || '').trim();
    const category = String(req.query.category || 'all').trim().toLowerCase();
    const params = [];
    const filters = [];
    await appendProjectAccessFilter({ connection, user, where: filters, params, alias: 'lp' });

    if (search) {
      const keyword = `%${search}%`;
      filters.push(`(
        lp.lot_project_name LIKE ?
        OR l.lot_project_listing_unit_id LIKE ?
        OR cp.buyer_full_name LIKE ?
        OR cp.buyer_email LIKE ?
      )`);
      params.push(keyword, keyword, keyword, keyword);
    }

    const havingClauses = {
      missing: 'missing_documents > 0',
      rejected: 'rejected_documents > 0',
      awaiting: 'awaiting_approval_documents > 0',
      pending: 'pending_documents > 0',
    };
    const havingSql = havingClauses[category] ? `HAVING ${havingClauses[category]}` : '';

    const [rows] = await connection.query(
      `
        SELECT
          lp.lot_project_id,
          lp.lot_project_name,
          lp.lot_project_slug,
          l.lot_project_listing_id,
          l.lot_project_listing_unit_id,
          l.lot_project_listing_status,
          l.lot_project_listing_sold_substatus,
          cp.lot_project_client_profile_id,
          cp.buyer_full_name,
          cp.buyer_email,
          cp.buyer_contact_number,
          latest_document_log.send_status AS last_document_notification_status,
          latest_document_log.sent_at AS last_document_notification_at,
          latest_document_log.attachment_filename AS last_document_attachment_filename,
          COUNT(ld.lot_project_listing_document_id) AS total_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') IN ('Submitted', 'Approved')), 0) AS submitted_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Approved'), 0) AS approved_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Submitted'), 0) AS awaiting_approval_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') IN ('Missing', 'Rejected')), 0) AS pending_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Missing'), 0) AS missing_documents,
          COALESCE(SUM(COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Rejected'), 0) AS rejected_documents,
          COALESCE(SUM(
            ld.lot_project_listing_document_responsible_party = 'client'
            AND COALESCE(cd.lot_project_client_document_status, 'Missing') IN ('Missing', 'Rejected')
          ), 0) AS client_action_documents,
          COALESCE(SUM(ld.lot_project_listing_document_responsible_party = 'client'), 0) AS client_total_documents,
          COALESCE(SUM(
            ld.lot_project_listing_document_is_required = 1
            AND ld.lot_project_listing_document_responsible_party = 'client'
            AND COALESCE(cd.lot_project_client_document_status, 'Missing') IN ('Missing', 'Rejected')
          ), 0) AS client_pending_required_documents,
          COALESCE(SUM(
            ld.lot_project_listing_document_is_required = 1
            AND ld.lot_project_listing_document_responsible_party = 'client'
            AND COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Missing'
          ), 0) AS client_missing_required_documents,
          COALESCE(SUM(
            ld.lot_project_listing_document_is_required = 1
            AND ld.lot_project_listing_document_responsible_party = 'client'
            AND COALESCE(cd.lot_project_client_document_status, 'Missing') = 'Rejected'
          ), 0) AS client_rejected_required_documents
        FROM lot_project_listings l
        INNER JOIN lot_projects lp
          ON lp.lot_project_id = l.lot_project_id
        INNER JOIN lot_project_client_profiles cp
          ON cp.lot_project_listing_id = l.lot_project_listing_id AND cp.lot_project_client_profile_status = 'active'
        INNER JOIN lot_project_listing_documents ld
          ON ld.lot_project_listing_id = l.lot_project_listing_id
         AND ld.lot_project_listing_document_status = 'active'
        LEFT JOIN lot_project_client_documents cd
          ON cd.lot_project_listing_id = l.lot_project_listing_id
         AND cd.lot_project_client_profile_id = cp.lot_project_client_profile_id
         AND cd.document_id = ld.document_id
        LEFT JOIN (
          SELECT document_log.*
          FROM lot_project_document_notification_logs document_log
          INNER JOIN (
            SELECT
              lot_project_listing_id,
              lot_project_client_profile_id,
              MAX(document_notification_log_id) AS latest_id
            FROM lot_project_document_notification_logs
            GROUP BY lot_project_listing_id, lot_project_client_profile_id
          ) latest
            ON latest.latest_id = document_log.document_notification_log_id
        ) latest_document_log
          ON latest_document_log.lot_project_listing_id = l.lot_project_listing_id
         AND latest_document_log.lot_project_client_profile_id = cp.lot_project_client_profile_id
        WHERE l.lot_project_listing_status IN ('sold', 'pending_for_cancellation')
          AND cp.lot_project_client_profile_status IN ('active', 'closed')
          ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
        GROUP BY
          lp.lot_project_id,
          lp.lot_project_name,
          lp.lot_project_slug,
          l.lot_project_listing_id,
          l.lot_project_listing_unit_id,
          l.lot_project_listing_status,
          l.lot_project_listing_sold_substatus,
          cp.lot_project_client_profile_id,
          cp.buyer_full_name,
          cp.buyer_email,
          cp.buyer_contact_number,
          latest_document_log.send_status,
          latest_document_log.sent_at,
          latest_document_log.attachment_filename
        ${havingSql}
        ORDER BY pending_documents DESC, awaiting_approval_documents DESC, lp.lot_project_name ASC, l.lot_project_listing_unit_id ASC
      `,
      params
    );

    const notifications = rows.map((row) => ({
      projectId: row.lot_project_id,
      projectName: row.lot_project_name,
      projectSlug: row.lot_project_slug,
      listingId: row.lot_project_listing_id,
      unitId: row.lot_project_listing_unit_id,
      listingStatus: row.lot_project_listing_status,
      soldSubstatus: row.lot_project_listing_sold_substatus,
      clientProfileId: row.lot_project_client_profile_id,
      buyerName: row.buyer_full_name || '-',
      buyerEmail: row.buyer_email || '',
      buyerContactNumber: row.buyer_contact_number || '',
      lastDocumentNotificationStatus: row.last_document_notification_status || null,
      lastDocumentNotificationAt: row.last_document_notification_at ? toDateOnly(row.last_document_notification_at) : null,
      lastDocumentAttachmentFilename: row.last_document_attachment_filename || null,
      totalDocuments: Number(row.total_documents || 0),
      submittedDocuments: Number(row.submitted_documents || 0),
      approvedDocuments: Number(row.approved_documents || 0),
      awaitingApprovalDocuments: Number(row.awaiting_approval_documents || 0),
      pendingDocuments: Number(row.pending_documents || 0),
      missingDocuments: Number(row.missing_documents || 0),
      rejectedDocuments: Number(row.rejected_documents || 0),
      clientActionDocuments: Number(row.client_action_documents || 0),
      clientTotalDocuments: Number(row.client_total_documents || 0),
      clientPendingRequiredDocuments: Number(row.client_pending_required_documents || 0),
      clientMissingRequiredDocuments: Number(row.client_missing_required_documents || 0),
      clientRejectedRequiredDocuments: Number(row.client_rejected_required_documents || 0),
      listingPath: `/portal/lot-projects/${row.lot_project_slug}/listings/${row.lot_project_listing_id}`,
    }));

    const summary = notifications.reduce((totals, item) => {
      totals.pendingDocuments += item.pendingDocuments;
      totals.missingDocuments += item.missingDocuments;
      totals.rejectedDocuments += item.rejectedDocuments;
      totals.awaitingApproval += item.awaitingApprovalDocuments;
      totals.clientActionDocuments += item.clientActionDocuments;
      totals.clientPendingRequired += item.clientPendingRequiredDocuments;
      totals.clientMissingRequired += item.clientMissingRequiredDocuments;
      totals.clientRejectedRequired += item.clientRejectedRequiredDocuments;
      return totals;
    }, {
      totalUnits: notifications.length,
      pendingDocuments: 0,
      missingDocuments: 0,
      rejectedDocuments: 0,
      awaitingApproval: 0,
      clientActionDocuments: 0,
      clientPendingRequired: 0,
      clientMissingRequired: 0,
      clientRejectedRequired: 0,
    });

    return res.json({ success: true, data: { notifications, summary } });
  } catch (error) {
    return res.status(500).json({ message: getErrorMessage(error) });
  } finally {
    connection.release();
  }
};



