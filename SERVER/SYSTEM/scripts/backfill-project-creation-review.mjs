// Preview with --slug=bailen-project. Add --apply to create the missing review.
import { db } from '../db/connect.js';
import { createOperationalReview } from '../services/operationalReview.service.js';

const slug = process.argv.find((arg) => arg.startsWith('--slug='))?.slice('--slug='.length);
const apply = process.argv.includes('--apply');

async function backfill() {
  if (!slug || process.argv.slice(2).some((arg) => arg !== `--slug=${slug}` && arg !== '--apply')) {
    throw new Error('Usage: node scripts/backfill-project-creation-review.mjs --slug=bailen-project [--apply]');
  }
  const connection = await db.getConnection();
  try {
    if (apply) await connection.beginTransaction();
    const [[project]] = await connection.query(
      `SELECT lot_project_id, lot_project_name FROM lot_projects WHERE lot_project_slug = ?${apply ? ' FOR UPDATE' : ''}`, [slug]
    );
    if (!project) throw new Error(`Project ${slug} was not found.`);
    const projectId = project.lot_project_id;
    const entityId = String(projectId);
    const [existing] = await connection.query(
      `SELECT review_number, status FROM operational_reviews
       WHERE action_key = 'project.create' AND entity_type = 'lot_project' AND entity_id = ?
       ORDER BY operational_review_id LIMIT 1${apply ? ' FOR UPDATE' : ''}`, [entityId]
    );
    if (existing.length) {
      if (apply) await connection.commit();
      return { projectId, result: 'already_queued', ...existing[0] };
    }

    const findAudit = async (table, idColumn) => {
      const [[audit]] = await connection.query(
        `SELECT ${idColumn} AS originalAuditLogId, actor_user_id, actor_role, entity_label, metadata_json, audit_log_created_at
         FROM ${table} WHERE action = 'create' AND module = 'Projects' AND entity_type = 'lot_project'
           AND entity_id = ? AND title = 'Created lot project'
         ORDER BY audit_log_created_at, ${idColumn} LIMIT 1`, [entityId]
      );
      return audit;
    };
    const audit = await findAudit('audit_logs', 'audit_log_id')
      || await findAudit('audit_logs_archive', 'original_audit_log_id').catch((error) => {
        if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
        return null;
      });
    if (!audit || !audit.actor_user_id || !audit.actor_role) {
      throw new Error(`The original creation Audit Log and creator could not be verified for project ${projectId}.`);
    }
    const metadata = typeof audit.metadata_json === 'string' ? JSON.parse(audit.metadata_json) : audit.metadata_json;
    const confirmed = { projectId, project: audit.entity_label || project.lot_project_name, originalAuditLogId: audit.originalAuditLogId, originalActionAt: audit.audit_log_created_at };
    if (!apply) return { ...confirmed, result: 'missing_review' };

    const review = await createOperationalReview(connection, {
      actor: { id: audit.actor_user_id, role: audit.actor_role },
      actionKey: 'project.create',
      department: 'operations',
      projectId,
      entityType: 'lot_project',
      entityId,
      entityLabel: confirmed.project,
      afterSnapshot: {
        projectId,
        name: audit.entity_label,
        slug: metadata?.slug,
        locationCode: metadata?.locationCode,
        storageCode: metadata?.storageCode,
        status: metadata?.status,
        originalAuditLogId: String(audit.originalAuditLogId),
        originalActionAt: audit.audit_log_created_at,
      },
    });
    await connection.commit();
    return { ...confirmed, result: 'queued', reviewNumber: review.reviewNumber, status: review.status };
  } catch (error) {
    if (apply) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

try {
  console.log(JSON.stringify(await backfill(), null, 2));
} catch (error) {
  console.error('Project creation review backfill failed:', error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
