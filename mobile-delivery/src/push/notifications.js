/**
 * Native push — replaces web firebaseMessaging.js (web push) and the Flutter-bridge FCM path.
 * - Registers the FCM device token with the backend using the same contract the WebView wrapper used:
 *   POST /fcm-tokens/device/save { fcmToken, pushPlatform:"mobile", devicePlatform:"android" } (after login)
 * - Foreground: toast + inbox refresh; tapped (background/killed): deep-link to the order/notifications screen.
 */
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import { AppState, Platform } from "react-native";
import { deliveryAPI as userAPI } from "../api";
import { getModuleFcmToken, getModuleToken, setModuleFcmToken } from "../auth/session";
import { toast } from "../utils/toast";
import { dispatchNotificationInboxRefresh } from "../hooks/useNotificationInbox";
import { dispatchAppEvent } from "../utils/events";
import { useDeliveryStore } from "../delivery/store";

const isNewOrderPush = (data) => String(data?.type || "").toLowerCase() === "new_order";

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    // App open: the in-app ring + popup announce a new order. Android's own copy of the ring (a 28 s sound that
    // Accept cannot stop) must not play on top of it.
    const inApp = isNewOrderPush(notification?.request?.content?.data) && AppState.currentState === "active" && useDeliveryStore.getState().isOnline;
    return { shouldShowBanner: !inApp, shouldShowList: !inApp, shouldPlaySound: !inApp, shouldSetBadge: false };
  },
});

/** Clear our notifications from the tray. This also stops a new-order notification that is still ringing. */
export function clearRingingNotifications() {
  Notifications.dismissAllNotificationsAsync().catch(() => {});
}

let cachedDeviceToken = null;

/** Android channel for new-order pushes. The backend sends `new_order` pushes on this channel id; its sound
 * (alert.mp3, bundled by the expo-notifications plugin into res/raw) rings even when the app is closed or in background. */
export const NEW_ORDER_CHANNEL_ID = "new_orders";

let channelsReady = null;
export function ensureAndroidChannel() {
  if (Platform.OS !== "android") return Promise.resolve();
  if (!channelsReady) {
    channelsReady = Promise.all([
      Notifications.setNotificationChannelAsync("default", {
        name: "Order updates",
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: "#FEC600",
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      }),
      Notifications.setNotificationChannelAsync(NEW_ORDER_CHANNEL_ID, {
        name: "New order alerts",
        description: "Rings for every new order request",
        importance: Notifications.AndroidImportance.MAX,
        sound: "alert.mp3",
        vibrationPattern: [0, 600, 300, 600, 300, 600],
        enableVibrate: true,
        lightColor: "#FEC600",
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE, contentType: Notifications.AndroidAudioContentType.SONIFICATION },
      }),
    ]).catch(() => {
      channelsReady = null;
    });
  }
  return channelsReady;
}

/** Ask permission (only when called — i.e. after login, like web's first registration) and get FCM token. */
export async function getFcmDeviceToken({ ask = true } = {}) {
  if (!Device.isDevice) return null;
  try {
    let { status } = await Notifications.getPermissionsAsync();
    if (status !== "granted" && ask) {
      const req = await Notifications.requestPermissionsAsync();
      status = req.status;
    }
    if (status !== "granted") return null;
    await ensureAndroidChannel();
    const tokenData = await Notifications.getDevicePushTokenAsync();
    const token = String(tokenData?.data || "").trim();
    if (token.length >= 20) cachedDeviceToken = token;
    return cachedDeviceToken;
  } catch {
    return null;
  }
}

/** Register (or re-register when changed) with the backend. Safe to call often. */
export async function registerPushDevice({ ask = true } = {}) {
  if (!getModuleToken()) return null;
  const token = await getFcmDeviceToken({ ask });
  if (!token) return null;
  try {
    await userAPI.savePushDevice({ fcmToken: token, pushPlatform: "mobile", devicePlatform: Platform.OS });
    setModuleFcmToken(token);
    return token;
  } catch {
    return null;
  }
}

export async function unregisterPushDevice() {
  const token = getModuleFcmToken() || cachedDeviceToken;
  if (!token) return;
  try {
    await userAPI.removePushDevice({ fcmToken: token, pushPlatform: "mobile", devicePlatform: Platform.OS });
  } catch {}
}

function extractData(notification) {
  const content = notification?.request?.content || {};
  const data = content.data || {};
  return { title: content.title || data.title || "Notification", body: content.body || data.message || data.body || "", data };
}

/* Offer opened from a push tap. On a cold start (app was closed) the home feed is not mounted yet when the tap is
 * handled, so the request is kept here and consumed by the home tab on mount (the event alone would be lost). */
let pendingOfferOpen = null;
export function consumePendingOfferOpen() {
  const p = pendingOfferOpen;
  pendingOfferOpen = null;
  return p && Date.now() - p.at < 5 * 60 * 1000 ? p : null;
}

export function routeForNotificationData(data = {}) {
  const orderId = data.orderMongoId || data.orderId || data.order_id;
  const type = String(data.type || data.category || "").toLowerCase();
  if (orderId && (!type || /order|delivery/.test(type))) {
    // web: delivery-open-order-modal → home feed shows that offer
    pendingOfferOpen = { orderId, orderMongoId: data.orderMongoId, at: Date.now() };
    setTimeout(() => {
      if (!pendingOfferOpen) return; // home tab already consumed it
      pendingOfferOpen = null;
      dispatchAppEvent("delivery-open-order-modal", { orderId, orderMongoId: data.orderMongoId });
    }, 300);
    return "/(tabs)";
  }
  if (data.link && typeof data.link === "string" && data.link.startsWith("/")) return data.link.replace(/^\/food\/delivery/, "").replace(/^\/delivery/, "") || "/";
  return "/notifications";
}

/** Attach listeners; returns cleanup. `navigate(path)` is supplied by the root layout. */
export function attachNotificationListeners(navigate) {
  const received = Notifications.addNotificationReceivedListener((notification) => {
    const { title, body, data } = extractData(notification);
    toast.message(title, { description: body, duration: 6000 });
    dispatchNotificationInboxRefresh();
    dispatchAppEvent("pushNotificationReceived", { title, body, data });
    // Shown silently while the app is open, so make sure the offer rings even if the socket missed it
    if (isNewOrderPush(data)) dispatchAppEvent("newOrderPush", data);
    if (data?.orderId || data?.orderMongoId) {
      dispatchAppEvent("orderStatusNotification", {
        orderMongoId: data.orderMongoId,
        orderId: data.orderId,
        status: data.orderStatus || data.status,
        orderStatus: data.orderStatus || data.status,
        title,
        message: body,
        timestamp: new Date().toISOString(),
      });
    }
  });
  const responded = Notifications.addNotificationResponseReceivedListener((response) => {
    const { data } = extractData(response?.notification);
    navigate(routeForNotificationData(data));
  });
  // App opened from killed state by tapping a notification
  Notifications.getLastNotificationResponseAsync()
    .then((response) => {
      if (response) {
        const { data } = extractData(response.notification);
        setTimeout(() => navigate(routeForNotificationData(data)), 400);
      }
    })
    .catch(() => {});
  return () => {
    received.remove();
    responded.remove();
  };
}

/** Token refresh (FCM rotates tokens) → re-save. */
export function attachTokenRefreshListener() {
  try {
    const sub = Notifications.addPushTokenListener((tokenData) => {
      const token = String(tokenData?.data || "").trim();
      if (token && token !== getModuleFcmToken()) registerPushDevice({ ask: false });
    });
    return () => sub.remove();
  } catch {
    return () => {};
  }
}
