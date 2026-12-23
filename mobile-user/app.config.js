// Expo app config. Public values come from .env (EXPO_PUBLIC_*). Secrets never go here.
const googleMapsApiKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY || "";

// EAS Update (OTA JS updates without a new AAB). Local Gradle builds don't get the channel from `eas build`,
// so it is sent as a request header. runtimeVersion = app `version`: bump `version` whenever native code
// changes (new native module / plugin / permission) — updates only reach builds with the same runtime.
const EAS_PROJECT_ID = "89b38bed-1a1c-40f8-bdc8-e31aabb27e63";
const UPDATES_CHANNEL = "production";
// OTA updates come from our own server (Backend /api/v1/ota), published with `node scripts/ota.mjs push user`.
// OTA_PROVIDER=eas points back at Expo — used only by `ota.mjs push --also-eas` for phones on older Play builds.
// Changing this URL needs a new Play build: it is baked into the native app.
const UPDATES_URL =
  process.env.OTA_PROVIDER === "eas" ? `https://u.expo.dev/${EAS_PROJECT_ID}` : "https://jharkhandrasoi.com/api/v1/ota/user/manifest";

module.exports = {
  expo: {
    name: "Jharkhand Rasoi",
    slug: "jharkhand-rasoi-user",
    version: "1.0.1",
    runtimeVersion: { policy: "appVersion" },
    updates: {
      url: UPDATES_URL,
      requestHeaders: { "expo-channel-name": UPDATES_CHANNEL },
      checkAutomatically: "ON_LOAD",
      fallbackToCacheTimeout: 0,
    },
    orientation: "portrait",
    icon: "./assets/icon.png",
    scheme: "jharkhandrasoi",
    userInterfaceStyle: "light",
    newArchEnabled: true,
    splash: {
      image: "./assets/splash-blank.png",
      resizeMode: "contain",
      backgroundColor: "#ffffff",
    },
    android: {
      package: "com.jharkhandrasoi.user",
      versionCode: 5,
      googleServicesFile: "./google-services.json",
      adaptiveIcon: {
        foregroundImage: "./assets/android-icon-foreground.png",
        backgroundColor: "#ffffff",
      },
      softwareKeyboardLayoutMode: "resize",
      permissions: [
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.CAMERA",
        "android.permission.RECORD_AUDIO",
        "android.permission.INTERNET",
      ],
      // Play policy: no broad media access. expo-image-picker uses the system photo picker on Android 13+.
      blockedPermissions: [
        "android.permission.READ_EXTERNAL_STORAGE",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.READ_MEDIA_IMAGES",
        "android.permission.READ_MEDIA_VIDEO",
        "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
      ],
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
          locationWhenInUsePermission:
            "Jharkhand Rasoi uses your location to show restaurants that deliver to you.",
          isAndroidBackgroundLocationEnabled: false,
        },
      ],
      [
        "expo-notifications",
        {
          icon: "./assets/notification-icon.png",
          color: "#FEC600",
        },
      ],
      [
        "expo-image-picker",
        {
          // false: no photo-library permission at all (Play photo/video policy) — the system photo picker needs none
          photosPermission: false,
          cameraPermission: "Jharkhand Rasoi needs the camera to take your profile picture.",
        },
      ],
      [
        "expo-build-properties",
        {
          android: {
            usesCleartextTraffic: false,
            // R8 shrinking (on by default in SDK 58) stripped androidx.work's WorkDatabase → instant crash on launch.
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
      [
        "expo-speech-recognition",
        {
          microphonePermission: "Jharkhand Rasoi uses the microphone for voice search.",
          speechRecognitionPermission: "Jharkhand Rasoi uses speech recognition for voice search.",
          androidSpeechServicePackages: ["com.google.android.googlequicksearchbox"],
        },
      ],
    ],
    experiments: { typedRoutes: false },
    extra: {
      eas: { projectId: EAS_PROJECT_ID },
    },
    owner: "ratnesh_01",
  },
};
