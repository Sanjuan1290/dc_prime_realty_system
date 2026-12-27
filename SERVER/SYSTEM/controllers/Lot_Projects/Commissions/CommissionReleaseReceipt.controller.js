import { db, getProjectBySlug, getErrorMessage, tableExists } from '../_shared/lotProject.shared.js';
import { mapSellerSaleUnits, sellerAccountJoin, sellerSnapshotFields } from '../../../services/saleIdentitySnapshot.service.js';

export const getCommissionReleaseReceipt = async (req, res) => {
  const commissionId = Number(req.params.commissionId);
  const stageId = Number(req.params.releaseId);
  if (!Number.isSafeInteger(commissionId) || commissionId < 1 || !Number.isSafeInteger(stageId) || stageId < 1) {
    return res.status(400).json({ success: false, message: 'Invalid commission or release stage.' });
  }
  const connection = await db.getConnection();
  try {
    const project = await getProjectBySlug(String(req.params.projectSlug || ''));
    if (!project) return res.status(404).json({ success: false, message: 'Project not found.' });
    const hasCombinations = await tableExists(connection, 'lot_project_combination_accounts');
    const [rows] = await connection.query(`
      SELECT receipt.lot_project_commission_receipt_id, receipt.accredited_seller_id,
        receipt.bank_name, receipt.account_number, receipt.receipt_date, receipt.reference_number,
        receipt.witness_name, receipt.total_amount,
        TRIM(CONCAT_WS(' ', payee_user.first_name, payee_user.middle_name, payee_user.last_name)) AS payee_name,
        payee_group.seller_group_type AS payee_group_type, payee_group.seller_group_name AS payee_group_name,
        receipt.lot_project_listing_id, ${sellerSnapshotFields(hasCombinations)},
        profile.buyer_full_name AS buyer_name,
        commission.commission_role, commission.commission_rate,
        commission.gross_commission_amount AS gross_commission,
        stage.release_stage, stage.release_percent, stage.release_trigger_percent,
        stage.net_release_amount
      FROM lot_project_commission_receipt_items item
      INNER JOIN lot_project_commission_receipts receipt
        ON receipt.lot_project_commission_receipt_id = item.lot_project_commission_receipt_id
      LEFT JOIN accredited_sellers payee ON payee.accredited_seller_id=receipt.accredited_seller_id
      LEFT JOIN users payee_user ON payee_user.id=payee.user_id
      LEFT JOIN seller_groups payee_group ON payee_group.seller_group_id=payee.seller_group_id
      INNER JOIN lot_project_commission_releases stage
        ON stage.lot_project_commission_release_id = item.lot_project_commission_release_id
      INNER JOIN lot_project_commissions commission
        ON commission.lot_project_commission_id = stage.lot_project_commission_id
      ${sellerAccountJoin('receipt', hasCombinations)}
      INNER JOIN lot_project_client_profiles profile
        ON profile.lot_project_client_profile_id = receipt.lot_project_client_profile_id
      WHERE commission.lot_project_id = ? AND commission.lot_project_commission_id = ?
        AND stage.lot_project_commission_release_id = ?
        AND receipt.lot_project_commission_id = commission.lot_project_commission_id
        AND receipt.lot_project_id = commission.lot_project_id
        AND (receipt.lot_project_account_id IS NULL OR receipt.lot_project_account_id = commission.lot_project_account_id)
        AND receipt.receipt_status = 'active' AND stage.release_status = 'Released'
      LIMIT 1`, [project.lot_project_id, commissionId, stageId]);
    const row = rows[0];
    if (!row) {
      // Releases predating receipt-at-payout can be paid but have no receipt item.
      // Return the actual authorized seller identity only for this exact paid stage;
      // users with receipt-upload permission may create the missing document later.
      const hasTransferredPayees = await tableExists(connection, 'lot_project_transferred_release_payees');
      const [legacyRows] = await connection.query(`
        SELECT commission.accredited_seller_id, commission.sale_owner_accredited_seller_id,
          commission.commission_rate_type, stage.actual_release_date,
          ${hasTransferredPayees ? 'original.original_payee_id' : 'NULL AS original_payee_id'}
        FROM lot_project_commission_releases stage
        INNER JOIN lot_project_commissions commission
          ON commission.lot_project_commission_id = stage.lot_project_commission_id
        ${hasTransferredPayees ? 'LEFT JOIN lot_project_transferred_release_payees original ON original.release_id=stage.lot_project_commission_release_id' : ''}
        WHERE commission.lot_project_id = ? AND commission.lot_project_commission_id = ?
          AND stage.lot_project_commission_release_id = ?
          AND stage.release_status = 'Released'
        LIMIT 1`, [project.lot_project_id, commissionId, stageId]);
      const legacy = legacyRows[0];
      if (!legacy) return res.status(404).json({ success: false, message: 'Released commission milestone not found.' });
      const sellerId = Number(legacy.original_payee_id || (String(legacy.commission_rate_type || '').toLowerCase() === 'direct'
        ? legacy.sale_owner_accredited_seller_id || legacy.accredited_seller_id
        : legacy.accredited_seller_id));
      return res.status(404).json({ success: false, code: 'RELEASE_RECEIPT_NOT_FOUND',
        message: 'This previously released milestone has no linked Proof of Income receipt. An authorized user can record its missing receipt without releasing the commission again.',
        legacyReceipt: { commissionId, releaseId: stageId, sellerId,
          actualReleaseDate: legacy.actual_release_date },
      });
    }
    // Earlier Accredited Sellers receipts may combine several paid stages.
    // The original receipt (and its signed copy) represents ALL those stages:
    // do not print the combined total as if it were only the selected tranche.
    const [receiptStageRows] = await connection.query(`
      SELECT stage.release_stage, stage.release_percent, stage.release_trigger_percent,
        item.release_amount
      FROM lot_project_commission_receipt_items item
      INNER JOIN lot_project_commission_releases stage
        ON stage.lot_project_commission_release_id = item.lot_project_commission_release_id
      INNER JOIN lot_project_commissions commission
        ON commission.lot_project_commission_id = stage.lot_project_commission_id
      WHERE item.lot_project_commission_receipt_id = ?
        AND commission.lot_project_id = ?
        AND commission.lot_project_commission_id = ?
        AND stage.release_status = 'Released'
      ORDER BY FIELD(stage.release_stage, '1st Release', '2nd Release', '3rd Release', '4th Release', 'Retention')`,
      [row.lot_project_commission_receipt_id, project.lot_project_id, commissionId]);
    const includedReleases = receiptStageRows.map((release) => ({
      stage: release.release_stage,
      releasePercent: Number(release.release_percent),
      triggerPercent: Number(release.release_trigger_percent),
      netAmount: Number(release.release_amount),
    }));
    return res.json({ success: true, data: {
      accreditedSellerId: Number(row.accredited_seller_id),
      payee: { full_name: row.payee_name, role: row.commission_role,
        seller_group_type: row.payee_group_type, seller_group_name: row.payee_group_name },
      receipt: { receiptId: Number(row.lot_project_commission_receipt_id),
        bankName: row.bank_name, accountNumber: row.account_number,
        receiptDate: row.receipt_date, referenceNumber: row.reference_number,
        witnessName: row.witness_name, totalAmount: Number(row.total_amount),
        ...mapSellerSaleUnits(row), buyerName: row.buyer_name, commissionRole: row.commission_role,
        commissionRate: Number(row.commission_rate), grossCommission: Number(row.gross_commission),
        releasePercent: includedReleases.reduce((sum, release) => sum + release.releasePercent, 0),
        cumulativeTargetPercent: Math.max(0, ...includedReleases.map((release) => release.triggerPercent)),
        releases: includedReleases },
    } });
  } catch (error) { return res.status(error.statusCode || 500).json({ success: false, message: getErrorMessage(error) }); }
  finally { connection.release(); }
};


