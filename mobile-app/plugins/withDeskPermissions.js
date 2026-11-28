/**
 * Desk Companion Android permissions.
 *
 * `react-native-ble-plx` adds the base BLE permissions, but its manifest mod
 * leaves the legacy Bluetooth permissions without `maxSdkVersion` and does not
 * know about notification-policy access. This plugin runs after it and
 * normalizes the final manifest:
 *
 *   - API 31+: BLUETOOTH_SCAN (neverForLocation) + BLUETOOTH_CONNECT
 *   - API <= 30: BLUETOOTH / BLUETOOTH_ADMIN / ACCESS_FINE_LOCATION
 *   - ACCESS_NOTIFICATION_POLICY for the Priority-only DND toggle
 *   - RECORD_AUDIO is always removed
 *
 * It never touches `usesCleartextTraffic`; app.config.ts keeps that gated on
 * EXPO_PUBLIC_ALLOW_CLEARTEXT.
 */
const { AndroidConfig, withAndroidManifest } = require("@expo/config-plugins");

const DESK_PERMISSIONS = [
  {
    name: "android.permission.BLUETOOTH_SCAN",
    attrs: {
      "android:usesPermissionFlags": "neverForLocation",
      "tools:targetApi": "31",
    },
  },
  { name: "android.permission.BLUETOOTH_CONNECT", attrs: {} },
  {
    name: "android.permission.BLUETOOTH",
    attrs: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.BLUETOOTH_ADMIN",
    attrs: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.ACCESS_FINE_LOCATION",
    attrs: { "android:maxSdkVersion": "30" },
  },
  {
    name: "android.permission.ACCESS_COARSE_LOCATION",
    attrs: { "android:maxSdkVersion": "30" },
  },
  { name: "android.permission.ACCESS_NOTIFICATION_POLICY", attrs: {} },
];

const DESK_NAMES = new Set(DESK_PERMISSIONS.map((permission) => permission.name));

function withoutDeskPermissions(list) {
  return Array.isArray(list)
    ? list.filter((entry) => !DESK_NAMES.has(entry?.$?.["android:name"]))
    : [];
}

module.exports = function withDeskPermissions(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults;
    AndroidConfig.Manifest.ensureToolsAvailable(manifest);

    // Image-picker's microphone block is authoritative; keep the final
    // manifest free of recording even if a dependency adds it back.
    manifest.manifest["uses-permission"] = withoutDeskPermissions(
      manifest.manifest["uses-permission"],
    ).filter((entry) => entry?.$?.["android:name"] !== "android.permission.RECORD_AUDIO");
    manifest.manifest["uses-permission-sdk-23"] = withoutDeskPermissions(
      manifest.manifest["uses-permission-sdk-23"],
    ).filter((entry) => entry?.$?.["android:name"] !== "android.permission.RECORD_AUDIO");

    const permissions = manifest.manifest["uses-permission"] ?? [];
    for (const permission of DESK_PERMISSIONS) {
      permissions.push({
        $: {
          "android:name": permission.name,
          ...permission.attrs,
        },
      });
    }
    manifest.manifest["uses-permission"] = permissions;
    return modConfig;
  });
};
