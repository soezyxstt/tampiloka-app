# Tampiloka Android (Capacitor)

1. Build frontend web bundle: `pnpm build` (menghasilkan `dist/`).
2. Inisialisasi project Android (membutuhkan Android SDK / JDK):
   ```bash
   pnpm add -D @capacitor/cli @capacitor/core @capacitor/android
   npx cap add android
   npx cap sync android
   ```
3. Tambahkan intent filter dari `deep-link-manifest-snippet.xml` ke `android/app/src/main/AndroidManifest.xml` untuk mendukung callback OAuth 2.1 PKCE `tampiloka://auth/callback`.
