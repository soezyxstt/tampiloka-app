import { version } from "./package.json";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ command, mode }) => {
  if (command === "build" && mode === "staging") {
    const env = loadEnv(mode, process.cwd(), "VITE_");
    if (
      env.VITE_IDENTITY_BASE_URL !== "https://auth-staging.tampiloka.site" ||
      env.VITE_OAUTH_REDIRECT_URI !== "https://app-staging.tampiloka.site/auth/callback" ||
      (env.VITE_OAUTH_CLIENT_ID ?? "tampiloka-app") !== "tampiloka-app"
    ) {
      throw new Error("Set the staging Identity origin and portal callback before building.");
    }
  }

  return {
    define: { __APP_VERSION__: JSON.stringify(version) },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes("node_modules")) return;
            if (
              id.includes("/node_modules/react/") ||
              id.includes("/node_modules/react-dom/") ||
              id.includes("/node_modules/scheduler/")
            ) {
              return "react-vendor";
            }
            if (id.includes("/node_modules/lucide-react/")) {
              return "lucide-vendor";
            }
            if (
              id.includes("/node_modules/@capacitor/") ||
              id.includes("/node_modules/capacitor-") ||
              id.includes("/node_modules/@aparajita/capacitor-")
            ) {
              return "capacitor-vendor";
            }
          },
        },
      },
    },
    clearScreen: false,
    server: {
      port: 5175,
      strictPort: true,
    },
  };
});
