// Expo app config — restaurant partner app. Public values come from .env (EXPO_PUBLIC_*). Secrets never go here.
const fs = require("fs");
const path = require("path");

// FCM needs a google-services.json registered for this package in Firebase. Until it exists,
// the app builds without it (push registration is skipped; socket + polling still deliver orders).
const googleServicesPath = path.join(__dirname, "google-services.json");
const hasGoogleServices = fs.existsSync(googleServicesPath);

// EAS Update (OTA JS updates without a new AAB). Project on the ratnesh_01 Expo account.
// Local Gradle builds don't get the channel from `eas build`, so it is sent as a request header.
// runtimeVersion = app `version`: bump `version` whenever native code changes — updates only reach builds with the same runtime.
const EAS_PROJECT_ID = "c5bc47b9-2b4e-4312-a510-c8bbaa2afd9a";
const UPDATES_CHANNEL = "production";
// OTA updates come from our own server (Backend /api/v1/ota), published with `node scripts/ota.mjs push restaurant`.
// OTA_PROVIDER=eas points back at Expo — used only by `ota.mjs push --also-eas` for phones on older Play builds.
// Changing this URL needs a new Play build: it is baked into the native app.
const UPDATES_URL =
  process.env.OTA_PROVIDER === "eas" ? `https://u.expo.dev/${EAS_PROJECT_ID}` : "https://jharkhandrasoi.com/api/v1/ota/restaurant/manifest";

module.exports = {
  expo: {
    name: "Jharkhand Rasoi Restaurant",
    slug: "jharkhand-rasoi-restaurant",
    version: "1.0.1",
    runtimeVersion: { policy: "appVersion" },
    updates: EAS_PROJECT_ID
      ? { url: UPDATES_URL, requestHeaders: { "expo-channel-name": UPDATES_CHANNEL }, checkAutomatically: "ON_LOAD", fallbackToCacheTimeout: 0 }
      : { enabled: false },
    orientation: "portrait",
    icon: "./assets/icon.png",
    scheme: "jharkhandrasoirestaurant",
    userInterfaceStyle: "light",
    newArchEnabled: true,
    splash: {
      image: "./assets/splash-blank.png",
      resizeMode: "contain",
      backgroundColor: "#ffffff",
    },
    android: {
      package: "com.jharkhandrasoi.restaurant",
      versionCode: 5,
      ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
      adaptiveIcon: {
        foregroundImage: "./assets/android-icon-foreground.png",
        backgroundColor: "#025EEF",
      },
      softwareKeyboardLayoutMode: "resize",
      permissions: [
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.VIBRATE",
        "android.permission.CAMERA",
        "android.permission.INTERNET",
        "android.permission.WAKE_LOCK",
        // Foreground-only: Zone Setup "Current Location" (asked at tap time, never in background)
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
      ],
      // Play policy: no photo/media/storage access; location is foreground-only (Zone Setup). Image picker is only used for the camera (FileProvider, no storage perms).
      blockedPermissions: ["android.permission.RECORD_AUDIO", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_VISUAL_USER_SELECTED", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK", "android.permission.FOREGROUND_SERVICE_MICROPHONE", "android.permission.SYSTEM_ALERT_WINDOW"],
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      [
        "expo-notifications",
        {
          icon: "./assets/notification-icon.png",
          color: "#FEC600",
          sounds: ["./assets/audio/restaurant_order_ring.wav"],
        },
      ],
      [
        "expo-image-picker",
        {
          // false: no photo-library permission (Play photo/video policy) — the system photo picker needs none
          photosPermission: false,
          cameraPermission: "Jharkhand Rasoi Restaurant needs the camera to take dish and restaurant photos.",
        },
      ],
      [
        "expo-audio",
        { microphonePermission: false, enableBackgroundPlayback: false, enableBackgroundRecording: false },
      ],
      [
        "expo-build-properties",
        {
          android: {
            usesCleartextTraffic: false,
            // R8 shrinking stripped androidx.work's WorkDatabase in the user app → crash on launch. Keep off.
            enableMinifyInReleaseBuilds: false,
            enableShrinkResourcesInReleaseBuilds: false,
          },
        },
      ],
      [
        // Android 12+ shows its own launch screen. Without this the system falls back to the launcher icon
        // in a circle on the (dark-mode) black theme background — the "black circle" on app start.
        "expo-splash-screen",
        {
          backgroundColor: "#ffffff",
          // Transparent image: Android's own launch screen is a plain white flash, the app's animated splash
          // (src/components/AppSplash.jsx) is the only splash the user sees.
          image: "./assets/splash-blank.png",
          imageWidth: 200,
          resizeMode: "contain",
          dark: { backgroundColor: "#ffffff", image: "./assets/splash-blank.png" },
        },
      ],
      "expo-font",
      "./plugins/withNoForceDark",
    ],
    experiments: { typedRoutes: false },
    extra: EAS_PROJECT_ID ? { eas: { projectId: EAS_PROJECT_ID } } : {},
    owner: "ratnesh_01",
  },
};
