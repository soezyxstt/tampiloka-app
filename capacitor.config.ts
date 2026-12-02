/**
 * Capacitor configuration for Tampiloka Universal Mobile App.
 * Production builds bundle local static assets from `dist/` — NEVER point `server.url` to a remote host in production.
 */
const config = {
  appId: "site.tampiloka.app",
  appName: "Tampiloka",
  webDir: "dist",
  android: { path: "native/android" },
  ios: { path: "native/ios" },
  plugins: {
    PushNotifications: {
      presentationOptions: ["badge", "sound", "banner", "list"],
    },
  },
};

export default config;
