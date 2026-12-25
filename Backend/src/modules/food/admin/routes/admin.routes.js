import * as adController from '../controllers/advertisement.controller.js';
import {
    getAdminFranchiseStockController,
    allocateAdminFranchiseStockController,
    removeAdminFranchiseStockController,
    getAdminFranchiseReportsController,
    getAllFranchiseOverviewController,
} from '../../restaurant/controllers/franchise.controller.js';
import express from 'express';
import { AuthError } from '../../../../core/auth/errors.js';
import * as adminController from '../controllers/admin.controller.js';
import * as foodApprovalController from '../controllers/foodApproval.controller.js';
import * as addonsApprovalController from '../controllers/addonsApproval.controller.js';
import * as combosApprovalController from '../controllers/combosApproval.controller.js';
import * as businessSettingsController from '../controllers/businessSettings.controller.js';
import * as feedbackExperienceController from '../controllers/feedbackExperience.controller.js';
import * as notificationBroadcastController from '../controllers/notificationBroadcast.controller.js';
import * as diningAdminController from '../../dining/controllers/diningAdmin.controller.js';
import * as orderController from '../../orders/controllers/order.controller.js';
import { getAdminPageController, upsertAdminPageController } from '../controllers/pageContent.controller.js';
import * as liveMonitorController from '../controllers/liveMonitor.controller.js';
import * as appIntroAdController from '../controllers/appIntroAd.controller.js';
import * as restaurantDelayAlertController from '../controllers/restaurantDelayAlert.controller.js';
import * as payoutsController from '../controllers/payouts.controller.js';
import * as franchiseDeliveryCommissionController from '../controllers/franchiseDeliveryCommission.controller.js';
import * as dailySalesController from '../controllers/dailySales.controller.js';
import { upload } from '../../../../middleware/upload.js';
import menuBulkRoutes from './menuBulk.routes.js';
import { getUploadSettings, updateUploadSettings } from '../../../../controllers/admin/uploadSettingController.js';
import { getWalletReconciliation, getOrderReconciliation, repairOrderFinance, getLatestReconciliationReport, listReconciliationReports, runReconciliationNow } from '../../../../controllers/admin/paymentReconciliationController.js';
import { operationalCounts, clearOperationalData } from '../../../../controllers/admin/operationalDataController.js';

const router = express.Router();

router.use('/menu', menuBulkRoutes);

// ----- Public Business Settings (No Admin Required) -----
router.get('/business-settings/public', businessSettingsController.getBusinessSettings);

// ----- Public Fee Settings (No Admin Required) -----
router.get('/fee-settings/public', adminController.getFeeSettings);

import { requireAdmin, requireSuperAdmin } from '../../../../core/auth/auth.middleware.js';

router.use(requireAdmin);

// ----- Upload provider (local / cloudinary) -----
router.get('/upload-settings', getUploadSettings);
router.put('/upload-settings', updateUploadSettings);

// ----- Operational data reset (super admin only) -----
router.get('/operational-data', requireSuperAdmin, operationalCounts);
router.post('/operational-data/clear', requireSuperAdmin, clearOperationalData);

// ----- Payments: wallet vs ledger reconciliation (super admin only) -----
router.get('/payments/reconciliation', requireSuperAdmin, getWalletReconciliation);
router.get('/payments/reconciliation/orders', requireSuperAdmin, getOrderReconciliation);
router.post('/payments/reconciliation/orders/:orderId/repair', requireSuperAdmin, repairOrderFinance);
router.get('/payments/reconciliation/report/latest', requireSuperAdmin, getLatestReconciliationReport);
router.get('/payments/reconciliation/reports', requireSuperAdmin, listReconciliationReports);
router.post('/payments/reconciliation/run', requireSuperAdmin, runReconciliationNow);

// ----- Sub Admins -----
router.get('/sub-admins', requireSuperAdmin, adminController.getSubAdmins);
router.post('/sub-admins', requireSuperAdmin, adminController.createSubAdmin);
router.put('/sub-admins/:id', requireSuperAdmin, adminController.updateSubAdmin);
router.delete('/sub-admins/:id', requireSuperAdmin, adminController.deleteSubAdmin);

// ----- Broadcast Notifications -----
router.post('/notifications/broadcast', notificationBroadcastController.createBroadcastNotificationController);
router.get('/notifications/broadcast', notificationBroadcastController.getBroadcastNotificationsController);
router.delete('/notifications/broadcast/:id', notificationBroadcastController.deleteBroadcastNotificationController);

// ----- Customers -----
router.get('/customers', adminController.getCustomers);
router.get('/customers/:id', adminController.getCustomerById);
router.patch('/customers/:id/status', adminController.updateCustomerStatus);
router.patch('/customers/:id/flag', adminController.updateCustomerFlag);
router.patch('/customers/:id/cod', adminController.updateCustomerCod);
router.post('/customers/:id/wallet-topup', adminController.topupCustomerWallet);

// ----- Safety / Emergency Reports -----
router.get('/safety-emergency-reports', adminController.getSafetyEmergencyReports);
router.put('/safety-emergency-reports/:id/status', adminController.updateSafetyEmergencyStatus);
router.put('/safety-emergency-reports/:id/priority', adminController.updateSafetyEmergencyPriority);
router.delete('/safety-emergency-reports/:id', adminController.deleteSafetyEmergencyReport);

// ----- Support Tickets (users) -----
router.get('/support-tickets', adminController.getSupportTicketsController);
router.patch('/support-tickets/:id', adminController.updateSupportTicketController);
router.get('/global-search', adminController.globalSearch);
router.get('/restaurants/complaints', adminController.getRestaurantComplaints);
router.patch('/restaurants/complaints/:id', adminController.updateRestaurantComplaint);

// ----- Restaurants -----
router.get('/restaurants', adminController.getRestaurants);
router.get('/dashboard-stats', adminController.getDashboardStats);
router.get('/reports/restaurants', adminController.getRestaurantReport);
router.get('/reports/transactions', adminController.getTransactionReport);
router.get('/reports/tax', adminController.getTaxReport);
router.get('/reports/tax/:id', adminController.getTaxReportDetail);
router.get('/restaurants/pending', adminController.getPendingRestaurants);
router.get('/restaurants/reviews', adminController.getRestaurantReviews);
router.get('/restaurants/:id/menu-pdf', adminController.getRestaurantMenuPdfDownloadUrl);
router.get('/restaurants/:id/download-menu-pdf', adminController.downloadRestaurantMenuPdf);
router.get('/restaurants/:id', adminController.getRestaurantById);
router.get('/restaurants/:id/analytics', adminController.getRestaurantAnalytics);
router.get('/restaurants/:id/menu', adminController.getRestaurantMenuById);
router.get('/restaurants/:id/menu-pdf', adminController.getRestaurantMenuPdfDownloadUrl);
router.post('/restaurants', adminController.createRestaurant);
router.patch('/restaurants/:id', adminController.updateRestaurantById);
router.patch('/restaurants/:id/status', adminController.updateRestaurantStatus);
router.patch('/restaurants/:id/location', adminController.updateRestaurantLocation);
router.patch('/restaurants/:id/outlet-timings', adminController.updateRestaurantOutletTimings);
router.patch('/restaurants/:id/menu', adminController.updateRestaurantMenuById);
router.patch('/restaurants/:id/approve', adminController.approveRestaurant);
router.patch('/restaurants/:id/reject', adminController.rejectRestaurant);
router.patch('/restaurants/:id/zone-rank', adminController.updateRestaurantZoneRank);
router.delete('/restaurants/:id', adminController.deleteRestaurant);

// ----- Restaurant Commission -----
router.get('/restaurant-commissions/bootstrap', adminController.getRestaurantCommissionBootstrap);
router.post('/restaurant-commissions/global', adminController.updateGlobalRestaurantCommissionSettings);
router.get('/restaurant-commissions', adminController.getRestaurantCommissions);
router.post('/restaurant-commissions', adminController.createRestaurantCommission);
router.get('/restaurant-commissions/:id', adminController.getRestaurantCommissionById);
router.patch('/restaurant-commissions/:id', adminController.updateRestaurantCommission);
router.delete('/restaurant-commissions/:id', adminController.deleteRestaurantCommission);
router.patch('/restaurant-commissions/:id/toggle', adminController.toggleRestaurantCommissionStatus);

// ----- Categories -----
router.get('/categories', adminController.getCategories);
router.post('/categories', adminController.createCategory);
router.patch('/categories/:id', adminController.updateCategory);
router.delete('/categories/:id', adminController.deleteCategory);
router.patch('/categories/:id/toggle', adminController.toggleCategoryStatus);
router.patch('/categories/:id/approve', adminController.approveCategory);
router.patch('/categories/:id/reject', adminController.rejectCategory);
router.patch('/categories/:id/make-global', adminController.makeCategoryGlobal);

// ----- Restaurant Add-ons Approval -----
router.get('/addons', addonsApprovalController.getRestaurantAddons);
router.patch('/addons/:id', addonsApprovalController.updateRestaurantAddon);
router.patch('/addons/:id/approve', addonsApprovalController.approveRestaurantAddon);
router.patch('/addons/:id/reject', addonsApprovalController.rejectRestaurantAddon);

// ----- Restaurant combo offers (approval + management) -----
router.get('/combos', combosApprovalController.getRestaurantCombos);
router.patch('/combos/:id', combosApprovalController.updateRestaurantCombo);
router.patch('/combos/:id/approve', combosApprovalController.approveRestaurantCombo);
router.patch('/combos/:id/reject', combosApprovalController.rejectRestaurantCombo);

// ----- Foods -----
// Food approval queue (pending items created by restaurants)
router.get('/foods/pending-approvals', foodApprovalController.getPendingFoodApprovals);
router.patch('/foods/bulk-approve', foodApprovalController.bulkApproveFoodItemsController);
router.patch('/foods/:id/approve', foodApprovalController.approveFoodItemController);
router.patch('/foods/:id/reject', foodApprovalController.rejectFoodItemController);

router.get('/foods', adminController.getFoods);
router.post('/foods', adminController.createFood);
router.patch('/foods/:id', adminController.updateFood);
router.delete('/foods/:id', adminController.deleteFood);

// ----- Offers & Coupons -----
router.get('/offers', adminController.getAllOffers);
router.post('/offers', adminController.createAdminOffer);
router.patch('/offers/:id/cart-visibility', adminController.updateAdminOfferCartVisibility);
router.delete('/offers/:id', adminController.deleteAdminOffer);

// ----- Feedback Experience (Admin) -----
router.get('/feedback-experiences', feedbackExperienceController.getFeedbackExperiences);
router.delete('/feedback-experiences/:id', feedbackExperienceController.deleteFeedbackExperience);

// ----- Fee Settings -----
router.get('/fee-settings', adminController.getFeeSettings);
router.put('/fee-settings', adminController.createOrUpdateFeeSettings);

// ----- Referral Settings -----
router.get('/referral-settings', adminController.getReferralSettings);
router.put('/referral-settings', adminController.createOrUpdateReferralSettings);

// ----- Business Settings -----
router.get('/business-settings/public', businessSettingsController.getBusinessSettings); // Public endpoint
router.get('/business-settings', businessSettingsController.getBusinessSettings);
router.patch('/business-settings/toggles', businessSettingsController.updateBusinessToggles);
router.patch('/business-settings', upload.fields([
    { name: 'logo', maxCount: 1 },
    { name: 'userLogo', maxCount: 1 },
    { name: 'restaurantLogo', maxCount: 1 },
    { name: 'deliveryLogo', maxCount: 1 },
    { name: 'favicon', maxCount: 1 },
    { name: 'termsAndConditionsPdf', maxCount: 1 }
]), businessSettingsController.updateBusinessSettings);

// ----- Delivery Cash Limit -----
router.get('/delivery-cash-limit', adminController.getDeliveryCashLimit);
router.patch('/delivery-cash-limit', adminController.updateDeliveryCashLimit);

// ----- Delivery Multiple Orders -----
router.get('/delivery-multi-order-settings', adminController.getDeliveryMultiOrderSettingsController);
router.patch('/delivery-multi-order-settings', adminController.updateDeliveryMultiOrderSettingsController);

// ----- Restaurant Response Delay Alerts -----
router.get('/restaurant-delay-alerts', restaurantDelayAlertController.getSettings);
router.patch('/restaurant-delay-alerts', restaurantDelayAlertController.updateSettings);
router.post('/restaurant-delay-alerts/devices', restaurantDelayAlertController.registerDevice);
router.delete('/restaurant-delay-alerts/devices/:deviceId', restaurantDelayAlertController.removeDevice);
router.post('/restaurant-delay-alerts/devices/:deviceId/test', restaurantDelayAlertController.testDevice);

// ----- Delivery Emergency Help -----
router.get('/delivery-emergency-help', adminController.getEmergencyHelp);
router.put('/delivery-emergency-help', adminController.createOrUpdateEmergencyHelp);

// ----- Withdrawals & Payouts (admin) -----
router.get('/payouts/summary', payoutsController.getPayoutSummaryController);
router.get('/payouts/orders', payoutsController.getPayoutOrdersController);
router.get('/payouts/pdf', payoutsController.getPayoutPdfDataController);
router.post('/payouts/mark-as-paid', payoutsController.markPayoutAsPaidController);

// ----- Withdrawals (admin) -----
router.get('/withdrawals', adminController.getWithdrawals);
router.patch('/withdrawals/:id', adminController.updateWithdrawalStatus);
router.get('/delivery/withdrawals', adminController.getDeliveryWithdrawals);
router.patch('/delivery/withdrawals/:id', adminController.updateDeliveryWithdrawalStatus);
router.post('/delivery/payouts/mark-as-paid', adminController.markDeliveryPayoutAsPaidController);
router.get('/delivery/cash-limit-settlements', adminController.getCashLimitSettlements);
router.post('/delivery/:id/cash-limit/settle', adminController.settleDeliveryCashLimitController);

// ----- Delivery partners & general -----
router.get('/delivery/join-requests', adminController.getDeliveryJoinRequests);
router.get('/delivery/available-partners', adminController.getAvailableDeliveryPartners);
router.get('/delivery/wallets', adminController.getDeliveryWallets);
router.put('/delivery/wallets', adminController.updateDeliveryBoyWallet);
router.patch('/delivery/wallets', adminController.updateDeliveryBoyWallet);
router.put('/delivery/wallets/:id', adminController.updateDeliveryBoyWallet);
router.patch('/delivery/wallets/:id', adminController.updateDeliveryBoyWallet);
router.get('/delivery/bonus-transactions', adminController.getDeliveryPartnerBonusTransactions);
router.get('/delivery/earnings', adminController.getDeliveryEarnings);
router.post('/delivery/bonus', adminController.addDeliveryPartnerBonus);
router.get('/delivery/commission-rules', adminController.getDeliveryCommissionRules);
router.post('/delivery/commission-rules', adminController.createDeliveryCommissionRule);
router.patch('/delivery/commission-rules/:id', adminController.updateDeliveryCommissionRule);
router.delete('/delivery/commission-rules/:id', adminController.deleteDeliveryCommissionRule);
router.patch('/delivery/commission-rules/:id/status', adminController.toggleDeliveryCommissionRuleStatus);
router.get('/delivery/reviews', adminController.getDeliverymanReviews);
router.get('/contact-messages', adminController.getContactMessages);
router.get('/delivery/earning-addons', adminController.getEarningAddons);
router.post('/delivery/earning-addons', adminController.createEarningAddon);
router.patch('/delivery/earning-addons/:id', adminController.updateEarningAddon);
router.delete('/delivery/earning-addons/:id', adminController.deleteEarningAddon);
router.patch('/delivery/earning-addons/:id/status', adminController.toggleEarningAddonStatus);
router.get('/delivery/earning-addon-history', adminController.getEarningAddonHistory);
router.post('/delivery/earning-addon-history/:id/credit', adminController.creditEarningToWallet);
router.post('/delivery/earning-addon-history/:id/cancel', adminController.cancelEarningAddonHistory);
router.post('/delivery/earning-addon-completions/check', adminController.checkEarningAddonCompletions);
router.get('/delivery/support-tickets/stats', adminController.getSupportTicketStats);
router.get('/delivery/support-tickets', adminController.getSupportTickets);
router.patch('/delivery/support-tickets/:id', adminController.updateSupportTicket);
router.get('/delivery/partners', adminController.getDeliveryPartners);
router.get('/delivery/:id', adminController.getDeliveryPartnerById);
router.patch('/delivery/:id/approve', adminController.approveDeliveryPartner);
router.patch('/delivery/:id/reject', adminController.rejectDeliveryPartner);
router.patch('/delivery/:id/availability', adminController.updateDeliveryPartnerAvailabilityAdmin);
router.delete('/delivery/:id', adminController.deleteDeliveryPartner);

// ----- Zones -----
router.get('/zones', adminController.getZones);
router.get('/zones/:id', adminController.getZoneById);
router.post('/zones', adminController.createZone);
router.patch('/zones/:id', adminController.updateZone);
router.delete('/zones/:id', adminController.deleteZone);

// ----- Dining -----
router.get('/dining/categories', diningAdminController.getDiningCategories);
router.post('/dining/categories', diningAdminController.createDiningCategory);
router.patch('/dining/categories/:id', diningAdminController.updateDiningCategory);
router.delete('/dining/categories/:id', diningAdminController.deleteDiningCategory);
router.get('/dining/restaurants', diningAdminController.getDiningRestaurants);
router.patch('/dining/restaurants/:restaurantId', diningAdminController.updateDiningRestaurant);
router.get('/dining/requests', diningAdminController.listAllDiningRequests);
router.patch('/dining/requests/:id/approve', diningAdminController.approveDiningRequest);
router.patch('/dining/requests/:id/reject', diningAdminController.rejectDiningRequest);

// ----- Orders -----
router.get('/orders', orderController.listOrdersAdminController);
router.get('/orders/customer-lookup', orderController.lookupCustomerAdminController);
router.post('/orders/calculate', orderController.calculateOrderAdminController);
router.post('/orders/create-manual', orderController.createManualOrderAdminController);
router.get('/orders/manual-menu/:restaurantId', orderController.getManualOrderMenuAdminController);
router.get('/orders/:orderId/manual-payment', orderController.getManualOrderPaymentAdminController);
router.post('/orders/:orderId/manual-payment/cancel', orderController.cancelManualOrderPaymentAdminController);
router.get('/orders/:orderId', orderController.getOrderByIdAdminController);
router.patch('/orders/:orderId/status', orderController.updateOrderStatusAdminController);
router.delete('/orders/:orderId', orderController.deleteOrderAdminController);
router.post('/orders/:orderId/assign-delivery', orderController.assignDeliveryPartnerController);
router.post('/orders/:orderId/resend-notification', orderController.resendDeliveryNotificationAdminController);

// ----- Daily Sales & Cash Audit -----
router.get('/daily-sales', dailySalesController.getDailySalesController);
router.get('/global-settings/daily-sales', dailySalesController.getDailySalesController);

// ----- CMS Pages (About + legal) -----
router.get('/pages-social-media/:key', getAdminPageController);
router.put('/pages-social-media/:key', upsertAdminPageController);

router.get('/sidebar-badges', adminController.getSidebarBadges);
router.get('/notifications/fssai-expired', adminController.getExpiredFssaiNotifications);

// ----- Live Monitor -----
router.get('/live-monitor/status', liveMonitorController.getLiveMonitorStatus);

// ----- App Intro & Ads -----
router.get('/app-intro-ads', appIntroAdController.getAppIntroAds);
router.post('/app-intro-ads', upload.fields([{ name: 'media', maxCount: 1 }]), appIntroAdController.createAppIntroAd);
router.patch('/app-intro-ads/order', appIntroAdController.updateAppIntroAdsOrder);
router.patch('/app-intro-ads/:id', upload.fields([{ name: 'media', maxCount: 1 }]), appIntroAdController.updateAppIntroAd);
router.patch('/app-intro-ads/:id/toggle', appIntroAdController.toggleAppIntroAdStatus);
router.delete('/app-intro-ads/:id', appIntroAdController.deleteAppIntroAd);


// ----- Franchise Management -----
router.get('/franchise/all-records', getAllFranchiseOverviewController);
// Admin's cut of the delivery fee on franchise own-delivery orders
router.get('/franchise/delivery-commissions', franchiseDeliveryCommissionController.list);
router.put('/franchise/delivery-commissions/global', franchiseDeliveryCommissionController.updateGlobal);
router.put('/franchise/delivery-commissions/:restaurantId', franchiseDeliveryCommissionController.setForFranchise);
router.delete('/franchise/delivery-commissions/:restaurantId', franchiseDeliveryCommissionController.resetForFranchise);
router.get('/franchise/:restaurantId/stock', getAdminFranchiseStockController);
router.post('/franchise/:restaurantId/stock/allocate', allocateAdminFranchiseStockController);
router.delete('/franchise/:restaurantId/stock/:stockId', removeAdminFranchiseStockController);
router.get('/franchise/:restaurantId/reports', getAdminFranchiseReportsController);

// ----- Advertisements Management -----
router.get('/advertisements', adController.getAdminAdvertisements);
router.post('/advertisements', adController.createAdvertisement);
router.put('/advertisements/:id', adController.updateAdvertisement);
router.patch('/advertisements/:id/toggle', adController.toggleAdvertisementStatus);
router.delete('/advertisements/:id', adController.deleteAdvertisement);

export default router;
