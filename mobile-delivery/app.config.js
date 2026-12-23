// Expo app config — delivery partner app. Public values come from .env (EXPO_PUBLIC_*). Secrets never go here.
const fs = require("fs");
const path = require("path");

const googleMapsApiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || "";
// FCM needs a google-services.json that contains this package. Until it exists the app builds without push.
const gsPath = path.join(__dirname, "google-services.json");
const hasGoogleServices = fs.existsSync(gsPath) && fs.readFileSync(gsPath, "utf8").includes("com.jharkhandrasoi.delivery");

// EAS Update (OTA JS updates without a new AAB). Project on the ratnesh_01 Expo account.
// Local Gradle builds don't get the channel from `eas build`, so it is sent as a request header.
// runtimeVersion = app `version`: bump `version` whenever native code changes — updates only reach builds with the same runtime.
const EAS_PROJECT_ID = "bc7de9b0-7f3d-4334-b582-c0c765564f65";
const UPDATES_CHANNEL = "production";
// OTA updates come from our own server (Backend /api/v1/ota), published with `node scripts/ota.mjs push delivery`.
// OTA_PROVIDER=eas points back at Expo — used only by `ota.mjs push --also-eas` for phones on older Play builds.
// Changing this URL needs a new Play build: it is baked into the native app.
const UPDATES_URL =
  process.env.OTA_PROVIDER === "eas" ? `https://u.expo.dev/${EAS_PROJECT_ID}` : "https://jharkhandrasoi.com/api/v1/ota/delivery/manifest";

module.exports = {
  expo: {
    name: "Jharkhand Rasoi Delivery",
    slug: "jharkhand-rasoi-delivery",
    version: "1.0.1",
    runtimeVersion: { policy: "appVersion" },
    updates: EAS_PROJECT_ID
      ? { url: UPDATES_URL, requestHeaders: { "expo-channel-name": UPDATES_CHANNEL }, checkAutomatically: "ON_LOAD", fallbackToCacheTimeout: 0 }
      : { enabled: false },
    orientation: "portrait",
    icon: "./assets/icon.png",
    scheme: "jharkhandrasoidelivery",
    userInterfaceStyle: "light",
    newArchEnabled: true,
    splash: {
      image: "./assets/splash-blank.png",
      resizeMode: "contain",
      backgroundColor: "#ffffff",
    },
    android: {
      package: "com.jharkhandrasoi.delivery",
      versionCode: 5,
      ...(hasGoogleServices ? { googleServicesFile: "./google-services.json" } : {}),
      adaptiveIcon: {
        foregroundImage: "./assets/android-icon-foreground.png",
        backgroundColor: "#ffffff",
      },
      softwareKeyboardLayoutMode: "resize",
      permissions: [
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_BACKGROUND_LOCATION",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_LOCATION",
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.VIBRATE",
        "android.permission.CAMERA",
        "android.permission.INTERNET",
        "android.permission.WAKE_LOCK",
      ],
      // Play policy: no photo/media/storage access. Image picker is only used for the camera (FileProvider, no storage perms).
      blockedPermissions: ["android.permission.RECORD_AUDIO", "android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_VISUAL_USER_SELECTED", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK", "android.permission.FOREGROUND_SERVICE_MICROPHONE", "android.permission.SYSTEM_ALERT_WINDOW"],
      config: {
        googleMaps: { apiKey: googleMapsApiKey },
      },
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      [
        "expo-location",
        {
          locationAlwaysAndWhenInUsePermission: "Jharkhand Rasoi Delivery shares your live location with the customer and restaurant while you are delivering an order.",
          locationWhenInUsePermission: "Jharkhand Rasoi Delivery uses your location to find orders near you and guide you to the restaurant and customer.",
          isAndroidBackgroundLocationEnabled: true,
          isAndroidForegroundServiceEnabled: true,
        },
      ],
      [
        "expo-notifications",
        {
          icon: "./assets/notification-icon.png",
          color: "#FEC600",
          sounds: ["./assets/audio/alert.mp3"],
        },
      ],
      [
        "expo-image-picker",
        {
          // false: no photo-library permission (Play photo/video policy) — the system photo picker needs none
          photosPermission: false,
          cameraPermission: "Jharkhand Rasoi Delivery needs the camera for your shift-start selfie.",
        },
      ],
      ["expo-audio", { microphonePermission: false, enableBackgroundPlayback: false, enableBackgroundRecording: false }],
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
