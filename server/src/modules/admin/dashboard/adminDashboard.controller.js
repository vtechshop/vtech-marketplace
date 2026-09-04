import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import adminDashboardService from '../../../services/adminDashboard.service.js';

/**
 * GET /admin/dashboard
 *
 * One request, one response, every figure counted in the database. The console
 * does not fire twelve requests on load and it does not total anything itself —
 * see the header of `adminDashboard.service.js` for why both matter.
 */
export const getDashboard = asyncHandler(async (_req, res) => {
  const summary = await adminDashboardService.getSummary();
  return sendSuccess(res, { message: 'Dashboard fetched', data: { summary } });
});
