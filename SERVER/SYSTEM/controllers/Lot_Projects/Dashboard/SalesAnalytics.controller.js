import { db, getProjectBySlug } from '../_shared/lotProject.shared.js';
import { respondToReportError } from '../../../utils/requestErrors.js';
import { getAccessibleProjectIds } from '../../../services/projectAccess.service.js';
import { resolveDashboardDateRange } from './Dashboard.controller.js';
import { loadSalesAnalytics } from './salesAnalytics.service.js';

export async function getSalesAnalytics(req, res) {
  let connection;
  try {
    connection = await db.getConnection();
    const { from, to } = resolveDashboardDateRange(req.query, req.authUser);
    let projectIds = await getAccessibleProjectIds(req.authUser, connection);
    if (req.params.projectSlug) {
      const project = await getProjectBySlug(req.params.projectSlug, connection);
      if (!project) return res.status(404).json({ message: 'Lot project not found.' });
      const projectId = Number(project.lot_project_id);
      if (projectIds !== null && !projectIds.includes(projectId)) {
        return res.status(403).json({ message: 'You do not have access to this lot project.' });
      }
      projectIds = [projectId];
    }
    return res.json({ data: await loadSalesAnalytics(connection, { projectIds, from, to }) });
  } catch (error) {
    return respondToReportError(req, res, error, 'salesAnalytics');
  } finally {
    connection?.release();
  }
}
