// Packages DoStack for Mac as a .dmg (and a .zip, for future auto-updates). Run `pnpm dist:mac`.
//
// Signing follows what the machine has:
// - Developer ID (CSC_LINK/CSC_KEY_PASSWORD, or CSC_NAME / a "Developer ID Application" identity in the
//   keychain): hardened runtime, entitlements, and notarization when APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD +
//   APPLE_TEAM_ID (or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER) are set. This is what to ship.
// - Nothing: an ad-hoc signature, enough to run on Apple silicon. macOS then asks people to allow the app
//   once in System Settings › Privacy & Security, so use this for testing only.
const developerId = Boolean(process.env.CSC_LINK || process.env.CSC_NAME || process.env.DOSTACK_SIGN === "1");

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "app.dostack.desktop",
  productName: "DoStack",
  copyright: "Copyright © DoStack",
  directories: { output: "release", buildResources: "build" },
  files: ["dist/**/*.js", "static/**/*", "package.json", "!dist/**/*.map"],
  asar: true,
  // The voice shortcut helper (native/hotkey.swift): outside the asar, so it can run; signed with the app.
  extraResources: [{ from: "build/native/dostack-hotkey", to: "dostack-hotkey" }],
  electronLanguages: ["en", "en_GB"],
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  mac: {
    category: "public.app-category.productivity",
    icon: "build/icon.icns",
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ],
    artifactName: "DoStack-${version}-${arch}-mac.${ext}",
    minimumSystemVersion: "12.0",
    darkModeSupport: true,
    identity: developerId ? undefined : "-",
    hardenedRuntime: developerId,
    entitlements: "build/entitlements.mac.plist",
    entitlementsInherit: "build/entitlements.mac.plist",
    notarize: developerId,
    extendInfo: {
      NSMicrophoneUsageDescription:
        "DoStack listens when you press the voice shortcut, so you can tell your agents what to do.",
      LSApplicationCategoryType: "public.app-category.productivity",
    },
  },
  dmg: {
    title: "DoStack ${version}",
    artifactName: "DoStack-${version}-${arch}.dmg",
    background: "build/dmg-background.tiff",
    iconSize: 96,
    window: { width: 560, height: 380 },
    contents: [
      { x: 150, y: 190, type: "file" },
      { x: 410, y: 190, type: "link", path: "/Applications" },
    ],
  },
  publish: null,
};
