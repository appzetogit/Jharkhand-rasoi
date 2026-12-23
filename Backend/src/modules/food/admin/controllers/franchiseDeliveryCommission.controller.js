import { sendResponse } from '../../../../utils/response.js';
import * as service from '../services/franchiseDeliveryCommission.service.js';

export async function list(req, res, next) {
  try { return sendResponse(res, 200, 'Franchise delivery commissions fetched', await service.getFranchiseDeliveryCommissions()); }
  catch (error) { next(error); }
}

export async function updateGlobal(req, res, next) {
  try { return sendResponse(res, 200, 'Default delivery commission updated', await service.updateGlobalFranchiseDeliveryCommission(req.body || {})); }
  catch (error) { next(error); }
}

export async function setForFranchise(req, res, next) {
  try { return sendResponse(res, 200, 'Franchise delivery commission saved', await service.setFranchiseDeliveryCommission(req.params.restaurantId, req.body || {})); }
  catch (error) { next(error); }
}

export async function resetForFranchise(req, res, next) {
  try { return sendResponse(res, 200, 'Franchise now uses the default delivery commission', await service.resetFranchiseDeliveryCommission(req.params.restaurantId)); }
  catch (error) { next(error); }
}
