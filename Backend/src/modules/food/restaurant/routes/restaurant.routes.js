import {
    getDedicatedRidersController,
    addDedicatedRiderController,
    removeDedicatedRiderController,
    updateDeliveryDispatchToggleController,
    assignOwnRiderController,
    unassignOwnRiderController,
} from '../controllers/dedicatedDelivery.controller.js';
import {
    getMyFranchiseStockController,
    submitMyFranchiseDailyReportController,
    getMyFranchiseDailyReportsController,
} from '../controllers/franchise.controller.js';
import express from 'express';
import { moneyRateLimiter } from '../../../../middleware/rateLimit.js';
import { upload } from '../../../../middleware/upload.js';
import {
    registerRestaurantController,
    listApprovedRestaurantsController,
    listPublicApprovedFoodsController,
    getApprovedRestaurantController,
    listPublicOffersController,
    getCurrentRestaurantController,
    updateRestaurantProfileController,
    updateRestaurantAcceptingOrdersController,
    updateCurrentRestaurantDiningSettingsController,
    uploadRestaurantProfileImageController,
    uploadRestaurantMenuImageController,
    uploadRestaurantCoverImagesController,
    uploadRestaurantMenuImagesController,
    getRestaurantComplaintsController,
    createDiningRequestController,
    getPendingDiningRequestController
} from '../controllers/restaurant.controller.js';
import {
    createRestaurantSupportTicketController,
    listRestaurantSupportTicketsController
} from '../controllers/supportTicket.controller.js';
import {
    createWithdrawalRequestController,
    listMyWithdrawalsController
} from '../controllers/withdrawal.controller.js';
import {
    listCategoriesController,
    createCategoryController,
    updateCategoryController,
    deleteCategoryController
} from '../controllers/restaurantCategory.controller.js';
import { getMenuController, updateMenuController, getPublicRestaurantMenuController } from '../controllers/restaurantMenu.controller.js';
import { getPublicRestaurantAddonsController } from '../controllers/publicAddons.controller.js';
import { getPublicRestaurantCombosController } from '../controllers/publicCombos.controller.js';
import {
    listCombosController,
    createComboController,
    updateComboController,
    deleteComboController
} from '../controllers/restaurantCombo.controller.js';
import * as feedbackExperienceController from '../../admin/controllers/feedbackExperience.controller.js';
import {
    getOutletTimingsByRestaurantIdController,
    getCurrentRestaurantOutletTimingsController,
    upsertCurrentRestaurantOutletTimingsController
} from '../controllers/outletTimings.controller.js';
import {
    createRestaurantFoodController,
    bulkCreateRestaurantFoodController,
    updateRestaurantFoodController,
    deleteRestaurantFoodController
} from '../controllers/restaurantFood.controller.js';
import {
    listAddonsController,
    createAddonController,
    updateAddonController,
    deleteAddonController
} from '../controllers/restaurantAddon.controller.js';
import * as orderController from '../../orders/controllers/order.controller.js';
import { downloadRestaurantMenuPdf } from '../../admin/controllers/admin.controller.js';
import { authMiddleware } from '../../../../core/auth/auth.middleware.js';
import { sendError } from '../../../../utils/response.js';
import { getRestaurantFinanceController } from '../controllers/restaurantFinance.controller.js';
import { getRestaurantDashboardStatsController } from '../controllers/restaurantDashboard.controller.js';
import { deleteRestaurantAccountController } from '../controllers/deleteAccount.controller.js';

import { cacheResponse, invalidateCache } from '../../../../middleware/cache.js';

const router = express.Router();

const requireRestaurant = (req, res, next) => {
    if (req.user?.role !== 'RESTAURANT') {
        return sendError(res, 403, 'Restaurant access required');
    }
    next();
};

const uploadFields = upload.fields([
    { name: 'profileImage', maxCount: 1 },
    { name: 'panImage', maxCount: 1 },
    { name: 'gstImage', maxCount: 1 },
    { name: 'fssaiImage', maxCount: 1 },
    { name: 'menuImages', maxCount: 10 },
    { name: 'menuPdf', maxCount: 1 }
]);

router.post('/register', uploadFields, registerRestaurantController);

// Public: approved restaurants list (for user app)
router.get('/restaurants', cacheResponse(300, 'restaurants'), listApprovedRestaurantsController);
router.get('/restaurants/:id', cacheResponse(600, 'restaurant_detail'), getApprovedRestaurantController);
router.get('/restaurants/:id/menu', cacheResponse(600, 'restaurant_menu'), getPublicRestaurantMenuController);
router.get('/restaurants/:id/outlet-timings', getOutletTimingsByRestaurantIdController);
router.get('/offers', cacheResponse(300, 'offers'), listPublicOffersController);
// Public: categories list (zone-aware; returns zone categories + global)
router.get('/categories/public', cacheResponse(600, 'categories'), listCategoriesController);
router.get('/foods/public', cacheResponse(300, 'foods'), listPublicApprovedFoodsController);

// Restaurant dashboard/profile (Bearer token + RESTAURANT role)
router.get('/current', authMiddleware, requireRestaurant, getCurrentRestaurantController);
router.patch('/profile', authMiddleware, requireRestaurant, async (req, res, next) => {
    // Invalidate caches when profile is updated
    await invalidateCache('restaurants:*');
    await invalidateCache('restaurant_detail:*');
    next();
}, updateRestaurantProfileController);
router.patch('/availability', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurants:*');
    next();
}, updateRestaurantAcceptingOrdersController);
router.patch('/dining-settings', authMiddleware, requireRestaurant, updateCurrentRestaurantDiningSettingsController);
router.post('/dining-settings/request', authMiddleware, requireRestaurant, createDiningRequestController);
router.get('/dining-settings/pending', authMiddleware, requireRestaurant, getPendingDiningRequestController);
router.get('/outlet-timings', authMiddleware, requireRestaurant, getCurrentRestaurantOutletTimingsController);
router.put('/outlet-timings', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_timings:*');
    await invalidateCache('restaurants:*');
    await invalidateCache('restaurant_detail:*');
    await invalidateCache('restaurant_menu:*');
    await invalidateCache('foods:*');
    next();
}, upsertCurrentRestaurantOutletTimingsController);
router.get('/finance', authMiddleware, requireRestaurant, getRestaurantFinanceController);
router.get('/dashboard-stats', authMiddleware, requireRestaurant, getRestaurantDashboardStatsController);
router.post('/withdraw', authMiddleware, requireRestaurant, moneyRateLimiter, createWithdrawalRequestController);
router.get('/withdrawals', authMiddleware, requireRestaurant, listMyWithdrawalsController);
router.post(
    '/profile/profile-image',
    authMiddleware,
    requireRestaurant,
    upload.single('file'),
    async (req, res, next) => {
        await invalidateCache('restaurants:*');
        await invalidateCache('restaurant_detail:*');
        next();
    },
    uploadRestaurantProfileImageController
);
router.post(
    '/profile/menu-image',
    authMiddleware,
    requireRestaurant,
    upload.single('file'),
    async (req, res, next) => {
        await invalidateCache('restaurant_menu:*');
        next();
    },
    uploadRestaurantMenuImageController
);
router.post(
    '/profile/cover-images',
    authMiddleware,
    requireRestaurant,
    upload.array('files', 20),
    async (req, res, next) => {
        await invalidateCache('restaurant_detail:*');
        next();
    },
    uploadRestaurantCoverImagesController
);
router.post(
    '/profile/menu-images',
    authMiddleware,
    requireRestaurant,
    upload.array('files', 20),
    async (req, res, next) => {
        await invalidateCache('restaurant_menu:*');
        next();
    },
    uploadRestaurantMenuImagesController
);

// Categories (restaurant dashboard). Read-only for item creation, CRUD for Menu Categories page.
router.get('/categories', authMiddleware, requireRestaurant, listCategoriesController);
router.post('/categories', authMiddleware, requireRestaurant, createCategoryController);
router.patch('/categories/:id', authMiddleware, requireRestaurant, updateCategoryController);
router.delete('/categories/:id', authMiddleware, requireRestaurant, deleteCategoryController);

// Menu (restaurant dashboard) - only fields needed by UI
router.get('/menu', authMiddleware, requireRestaurant, getMenuController);
router.patch('/menu', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_menu:*');
    next();
}, updateMenuController);

// Feedback (restaurant dashboard)
router.post('/feedback-experience', authMiddleware, requireRestaurant, feedbackExperienceController.createFeedbackExperience);

// Public: restaurant add-ons (user app)
router.get('/restaurants/:id/addons', cacheResponse(600, 'restaurant_addons'), getPublicRestaurantAddonsController);
// Public: restaurant combo offers (user app)
router.get('/restaurants/:id/combos', cacheResponse(300, 'restaurant_combos'), getPublicRestaurantCombosController);

// Foods (restaurant creates/updates items -> stored in food_items collection)
router.post('/foods', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_menu:*');
    next();
}, createRestaurantFoodController);
router.post('/foods/bulk', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_menu:*');
    next();
}, bulkCreateRestaurantFoodController);
router.patch('/foods/:id', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_menu:*');
    next();
}, updateRestaurantFoodController);
router.delete('/foods/:id', authMiddleware, requireRestaurant, async (req, res, next) => {
    await invalidateCache('restaurant_menu:*');
    next();
}, deleteRestaurantFoodController);

// Add-ons (restaurant dashboard) - approval handled by admin
router.get('/addons', authMiddleware, requireRestaurant, listAddonsController);
router.post('/addons', authMiddleware, requireRestaurant, createAddonController);
router.patch('/addons/:id', authMiddleware, requireRestaurant, updateAddonController);
router.delete('/addons/:id', authMiddleware, requireRestaurant, deleteAddonController);

// Combo offers (restaurant dashboard) - approval handled by admin
router.get('/combos', authMiddleware, requireRestaurant, listCombosController);
router.post('/combos', authMiddleware, requireRestaurant, createComboController);
router.patch('/combos/:id', authMiddleware, requireRestaurant, updateComboController);
router.delete('/combos/:id', authMiddleware, requireRestaurant, deleteComboController);

// Outside orders: phone / walk-in orders the restaurant types in itself
router.get('/outside-orders/menu', authMiddleware, requireRestaurant, orderController.getOutsideOrderMenuController);
router.get('/outside-orders/customer', authMiddleware, requireRestaurant, orderController.lookupOutsideOrderCustomerController);
router.post('/outside-orders/calculate', authMiddleware, requireRestaurant, orderController.calculateOutsideOrderController);
router.post('/outside-orders', authMiddleware, requireRestaurant, orderController.createOutsideOrderController);
router.get('/outside-orders/:orderId/payment', authMiddleware, requireRestaurant, orderController.getOutsideOrderPaymentController);
router.post('/outside-orders/:orderId/payment/cancel', authMiddleware, requireRestaurant, orderController.cancelOutsideOrderPaymentController);

// Orders (restaurant dashboard)
router.get('/orders', authMiddleware, requireRestaurant, orderController.listOrdersRestaurantController);
router.get('/orders/:orderId', authMiddleware, requireRestaurant, orderController.getOrderByIdRestaurantController);
router.patch('/orders/:orderId/status', authMiddleware, requireRestaurant, orderController.updateOrderStatusRestaurantController);
router.post('/orders/:orderId/resend-notification', authMiddleware, requireRestaurant, orderController.resendDeliveryNotificationRestaurantController);
// Franchise own delivery: hand an order to / take it back from the franchise's own rider
router.post('/orders/:orderId/assign-rider', authMiddleware, requireRestaurant, assignOwnRiderController);
router.post('/orders/:orderId/unassign-rider', authMiddleware, requireRestaurant, unassignOwnRiderController);

// Complaints (restaurant dashboard)
router.get('/complaints', authMiddleware, requireRestaurant, getRestaurantComplaintsController);
router.post('/support/tickets', authMiddleware, requireRestaurant, createRestaurantSupportTicketController);
router.get('/support/tickets', authMiddleware, requireRestaurant, listRestaurantSupportTicketsController);

// Download menu PDF (restaurant can download their own, admin can download any)
router.get('/download-menu-pdf/:id', authMiddleware, (req, res, next) => {
    // Allow ADMIN users to download any restaurant's PDF, or RESTAURANT users to download their own
    const isAdmin = req.user?.role === 'ADMIN';
    const isOwner = req.user?.userId === req.params.id;
    
    if (!isAdmin && !isOwner) {
        return sendError(res, 403, 'You can only download your own restaurant menu PDF');
    }
    
    // Call the download function
    downloadRestaurantMenuPdf(req, res, next);
});



// Dedicated / Personal Delivery Partners (Bearer token + RESTAURANT role)
router.get('/dedicated-riders', authMiddleware, requireRestaurant, getDedicatedRidersController);
router.post('/dedicated-riders', authMiddleware, requireRestaurant, addDedicatedRiderController);
router.delete('/dedicated-riders/:id', authMiddleware, requireRestaurant, removeDedicatedRiderController);
router.patch('/delivery-dispatch-settings', authMiddleware, requireRestaurant, updateDeliveryDispatchToggleController);

// Franchise Holder Operations (Bearer token + RESTAURANT role)
router.get('/franchise/stock', authMiddleware, requireRestaurant, getMyFranchiseStockController);
router.post('/franchise/daily-report', authMiddleware, requireRestaurant, submitMyFranchiseDailyReportController);
router.get('/franchise/daily-reports', authMiddleware, requireRestaurant, getMyFranchiseDailyReportsController);

// Delete account (Bearer RESTAURANT)
router.delete('/account', authMiddleware, requireRestaurant, deleteRestaurantAccountController);

export default router;


