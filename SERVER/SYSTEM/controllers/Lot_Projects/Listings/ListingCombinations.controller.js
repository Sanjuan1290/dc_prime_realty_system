import { createHash } from 'node:crypto';
import { db, getProjectBySlug, tableExists } from '../_shared/lotProject.shared.js';
import {
  assertIndividualListing, combinationAvailable, combinationConflict, combinationMemberDetails, describeCombination, loadActiveCombination,
} from '../_shared/listingCombinations.js';
import { normalizeListingClassification } from '../_shared/listingClassification.js';
import { getListingPricingForMode } from '../_shared/listingPricing.js';
import { writeAuditLog } from '../../System/auditLogs.controller.js';
import { assertEntityNotReviewLocked, createOperationalReview } from '../../../services/operationalReview.service.js';
import { getAccessibleProjectIds } from '../../../services/projectAccess.service.js';
import { DEPARTMENT_STAFF_ROLES } from '../../../config/permissions.js';

async function withCombinationProject(req, res, work) {
  const connection = await db.getConnection();
  try {
    const project = await getProjectBySlug(req.params.projectSlug);
    if (!project) return res.status(404).json({ message: 'Lot project not found.' });
    if (!(await combinationAvailable(connection))) {
      return res.status(503).json({ message: 'The Combined Listings database migration is required.' });
    }
    return await work(connection, project);
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (!error.statusCode) console.error('Combined listings operation failed:', error);
    return res.status(error.statusCode || 500).json({ message: error.statusCode ? error.message : 'Combined listings operation failed.' });
  } finally {
    connection.release();
  }
}

async function buildPreview(connection, projectId, listingIds, { lock = false, actor } = {}) {
  const ids = Array.isArray(listingIds) ? [...new Set(listingIds.map(Number))].sort((a, b) => a - b) : [];
  if (ids.length < 2 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw Object.assign(new Error('Select at least two available listings.'), { statusCode: 400 });
  }
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await connection.query(
    `SELECT l.* FROM lot_project_listings l
      WHERE l.lot_project_id = ? AND l.lot_project_listing_id IN (${placeholders})
      ORDER BY l.lot_project_listing_id${lock ? ' FOR UPDATE' : ''}`, [projectId, ...ids]
  );
  if (rows.length !== ids.length) throw combinationConflict('All selected listings must belong to this project.');
  const classifications = rows.map(row => normalizeListingClassification(row.lot_project_listing_classification));
  const missingIndex = classifications.indexOf('');
  if (missingIndex !== -1) {
    throw combinationConflict(`Set a classification for ${rows[missingIndex].lot_project_listing_unit_id} before combining.`);
  }
  if (new Set(classifications.map(value => value.toLowerCase())).size > 1) {
    throw combinationConflict('Select listings with the same classification to combine them.');
  }

  const [[openAccount]] = await connection.query(
    `SELECT lot_project_account_id FROM lot_project_accounts
      WHERE lot_project_id = ? AND lot_project_listing_id IN (${placeholders}) AND closed_at IS NULL
        AND account_status IN ('active','pending_cancellation','deletion_pending') LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [projectId, ...ids]
  );
  if (openAccount) throw combinationConflict('One of the selected listings has an open buyer account.');

  if (await tableExists(connection, 'lot_project_buyer_form_links')) {
    const [[openLink]] = await connection.query(
      `SELECT lot_project_buyer_form_link_id FROM lot_project_buyer_form_links
        WHERE lot_project_listing_id IN (${placeholders}) AND link_status IN ('active','opened')
          AND expires_at > NOW() LIMIT 1${lock ? ' FOR UPDATE' : ''}`, ids
    );
    if (openLink) throw combinationConflict('Revoke the active buyer form before combining that listing.');
  }
  const hasCadastralLinks = await tableExists(connection, 'lot_project_listing_cadastral_lots');
  const cadastral = new Map();
  if (hasCadastralLinks) {
    const [links] = await connection.query(
      `SELECT lcl.lot_project_listing_id, c.lot_project_cadastral_lot_number AS number
         FROM lot_project_listing_cadastral_lots lcl
         JOIN lot_project_cadastral_lot_numbers c USING (lot_project_cadastral_lot_number_id)
        WHERE lcl.lot_project_listing_id IN (${placeholders}) ORDER BY c.lot_project_cadastral_lot_number`, ids
    );
    for (const link of links) {
      const numbers = cadastral.get(link.lot_project_listing_id) || [];
      numbers.push(link.number);
      cadastral.set(link.lot_project_listing_id, numbers);
    }
  }
  const members = [];
  for (const [index, row] of rows.entries()) {
    const id = Number(row.lot_project_listing_id);
    await assertIndividualListing(connection, id, { lock });
    if (row.lot_project_listing_status !== 'available' || row.current_account_id || row.pending_buyer_form_submission_id) {
      throw combinationConflict(`${row.lot_project_listing_unit_id} is no longer available to combine.`);
    }
    if (lock) await assertEntityNotReviewLocked(connection, { actor, entityType: 'lot_project_listing', entityId: id });
    const installment = getListingPricingForMode(row);
    const cash = getListingPricingForMode(row, 'cash');
    if (installment.baseSellingPrice <= 0 || cash.baseSellingPrice <= 0) {
      throw combinationConflict(`${row.lot_project_listing_unit_id} needs valid cash and installment pricing.`);
    }
    members.push({
      id, unitId: row.lot_project_listing_unit_id, area: installment.lotAreaSqm,
      ...combinationMemberDetails(row), classification: classifications[index],
      installmentPricePerSqm: installment.pricePerSqm, cashPricePerSqm: cash.pricePerSqm,
      installmentPrice: installment.tcp, cashPrice: cash.tcp,
      lmfRate: installment.legalMiscRate, reservationFee: Number(row.lot_project_listing_reservation_fee || 0),
      cadastralLots: cadastral.get(id) || [],
    });
  }
  const data = describeCombination({ primary_listing_id: ids[0], members });
  return { ...data, previewVersion: createHash('sha256').update(JSON.stringify(members)).digest('hex') };
}

export const previewListingCombination = (req, res) => withCombinationProject(req, res, async (connection, project) => {
  const data = await buildPreview(connection, project.lot_project_id, req.body.listingIds);
  return res.json({ success: true, data });
});

const reviewCombinationChange = (connection, req, project, group, actionKey) => {
  const unitIds = group.members.map(member => member.unitId);
  const individual = { unitIds, arrangement: 'Individual listings', status: 'available', combinationReference: null };
  const combined = { unitIds, arrangement: 'Combined listing', status: group.status, combinationReference: group.reference };
  const isCombine = actionKey === 'listing.combine';
  return createOperationalReview(connection, {
    actor: req.authUser,
    actionKey,
    department: 'operations',
    projectId: project.lot_project_id,
    entityType: 'lot_project_listing_combination',
    entityId: group.id,
    entityLabel: group.reference,
    beforeSnapshot: isCombine ? individual : combined,
    afterSnapshot: isCombine ? combined : individual,
  });
};

export const createListingCombination = (req, res) => withCombinationProject(req, res, async (connection, project) => {
  await connection.beginTransaction();
  const preview = await buildPreview(connection, project.lot_project_id, req.body.listingIds, { lock: true, actor: req.authUser });
  if (req.body.previewVersion !== preview.previewVersion) {
    throw combinationConflict('The listing details have changed. Review a fresh combination preview.');
  }
  const [result] = await connection.query(
    `INSERT INTO lot_project_listing_combinations (project_id, primary_listing_id, members, created_by) VALUES (?, ?, ?, ?)`,
    [project.lot_project_id, preview.primaryListingId, JSON.stringify(preview.members), req.authUser.id]
  );
  await connection.query(
    `INSERT INTO lot_project_active_combination_members (listing_id, combination_id) VALUES ${preview.members.map(() => '(?,?)').join(',')}`,
    preview.members.flatMap(member => [member.id, result.insertId])
  );
  const data = await loadActiveCombination(connection, preview.primaryListingId);
  await writeAuditLog(connection, req, {
    action: 'create', module: 'Listings', entityType: 'lot_project_listing_combination', entityId: String(data.id),
    entityLabel: data.reference, title: 'Listings combined', description: `Created ${data.reference} with ${data.members.length} listings.`,
    metadata: { projectId: project.lot_project_id, members: data.members, beforeStatus: 'individual_available', afterStatus: 'available' },
  });
  await reviewCombinationChange(connection, req, project, data, 'listing.combine');
  await connection.commit();
  return res.status(201).json({ success: true, data });
});

export const uncombineListings = (req, res) => withCombinationProject(req, res, async (connection, project) => {
  const id = Number(req.params.combinationId);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(404).json({ message: 'Combined listing not found.' });
  const [[record]] = await connection.query(
    'SELECT primary_listing_id FROM lot_project_listing_combinations WHERE id = ? AND project_id = ?', [id, project.lot_project_id]
  );
  if (!record) return res.status(404).json({ message: 'Combined listing not found.' });
  await connection.beginTransaction();
  const [[anchor]] = await connection.query('SELECT * FROM lot_project_listings WHERE lot_project_listing_id = ? FOR UPDATE', [record.primary_listing_id]);
  const group = await loadActiveCombination(connection, record.primary_listing_id, { lock: true });
  if (!group || group.id !== id) throw combinationConflict('This combination is no longer active.');
  if (anchor.current_account_id || anchor.pending_buyer_form_submission_id || !['available', 'hold'].includes(group.status)) {
    throw combinationConflict('Only available packages or temporary holds without a pending buyer transaction can be uncombined.');
  }
  const ids = group.members.map(member => member.id);
  const [locked] = await connection.query(
    `SELECT lot_project_listing_status, current_account_id, pending_buyer_form_submission_id
       FROM lot_project_listings WHERE lot_project_listing_id IN (${ids.map(() => '?').join(',')})
       ORDER BY lot_project_listing_id FOR UPDATE`, ids
  );
  if (locked.length !== ids.length || locked.some(row => row.current_account_id || row.pending_buyer_form_submission_id || row.lot_project_listing_status !== group.status)) {
    throw combinationConflict('Package members changed. Refresh the listing before uncombining.');
  }
  await connection.query(
    `UPDATE lot_project_listings l JOIN lot_project_active_combination_members m ON m.listing_id = l.lot_project_listing_id
        SET l.lot_project_listing_status = 'available', l.lot_project_listing_sold_substatus = NULL,
            l.hold_client_name = NULL, l.hold_note = NULL, l.hold_created_at = NULL, l.hold_created_by_user_id = NULL
      WHERE m.combination_id = ?`, [id]
  );
  if (await tableExists(connection, 'lot_project_buyer_form_links')) {
    await connection.query(
      `UPDATE lot_project_buyer_form_links SET link_status = 'superseded', updated_at = NOW()
        WHERE lot_project_listing_id = ? AND link_status IN ('active', 'opened')`, [group.primaryListingId]
    );
  }
  await connection.query('DELETE FROM lot_project_active_combination_members WHERE combination_id = ?', [id]);
  await connection.query('UPDATE lot_project_listing_combinations SET ended_at = NOW(), ended_by = ? WHERE id = ?', [req.authUser.id, id]);
  await writeAuditLog(connection, req, {
    action: 'update', module: 'Listings', entityType: 'lot_project_listing_combination', entityId: String(id),
    entityLabel: group.reference, title: 'Listings uncombined', description: `Returned ${group.reference} members to individual inventory.`,
    metadata: { projectId: project.lot_project_id, members: group.members, beforeStatus: group.status, afterStatus: 'individual_available' },
  });
  await reviewCombinationChange(connection, req, project, group, 'listing.uncombine');
  await connection.commit();
  return res.json({ success: true, message: 'Listings are individually available again.' });
});

export const listCombinationActivity = async (req, res) => {
  const connection = await db.getConnection();
  try {
    if (!(await combinationAvailable(connection))) return res.json({ success: true, data: [] });
    const projects = await getAccessibleProjectIds(req.authUser, connection);
    if (projects?.length === 0) return res.json({ success: true, data: [] });
    const ownActivityOnly = DEPARTMENT_STAFF_ROLES.includes(req.authUser.role);
    const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
    const size = 20;
    const [rows] = await connection.query(
      `SELECT g.id, g.members, p.lot_project_name AS project, al.action, al.actor_name AS actor,
              al.audit_log_created_at AS occurredAt, al.metadata_json AS metadata
         FROM audit_logs al JOIN lot_project_listing_combinations g ON al.entity_id = CAST(g.id AS CHAR)
         JOIN lot_projects p ON p.lot_project_id = g.project_id
        WHERE al.entity_type = 'lot_project_listing_combination'
          ${projects ? `AND g.project_id IN (${projects.map(() => '?').join(',')})` : ''}
          ${ownActivityOnly ? 'AND al.actor_user_id = ?' : ''}
        ORDER BY al.audit_log_created_at DESC, al.audit_log_id DESC LIMIT ? OFFSET ?`,
      [...(projects || []), ...(ownActivityOnly ? [req.authUser.id] : []), size + 1, (Math.trunc(page) - 1) * size]
    );
    const data = rows.slice(0, size).map(row => {
      const members = typeof row.members === 'string' ? JSON.parse(row.members) : row.members;
      const metadata = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
      return { reference: `COMB-${String(row.id).padStart(6, '0')}`, project: row.project, actor: row.actor,
        occurredAt: row.occurredAt, action: row.action === 'create' ? 'Combined' : 'Uncombined',
        unitIds: members.map(member => member.unitId), before: metadata?.beforeStatus, after: metadata?.afterStatus };
    });
    return res.json({ success: true, data, hasMore: rows.length > size });
  } catch (error) {
    console.error('Combined listings activity failed:', error);
    return res.status(500).json({ message: 'Could not load combined listings activity.' });
  } finally {
    connection.release();
  }
};
