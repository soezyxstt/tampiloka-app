# Tampiloka Android (Capacitor)

1. Setelah paket sibling siap, jalankan `pnpm install --frozen-lockfile` dan
   `pnpm build` dengan origin Identity dan klien native yang sudah terdaftar.
2. Buat project Android menggunakan Android SDK dan JDK 21:
   ```bash
   pnpm exec cap add android
   node android/configure-callback.mjs
   pnpm exec cap sync android
   cd native/android
   ./gradlew assembleDebug
   ```
3. Pasang APK dan uji callback `tampiloka://auth/callback` ketika aplikasi
   sedang terbuka dan ketika aplikasi dibuka dari keadaan tertutup.

Untuk iOS, buat project dengan `pnpm exec cap add ios` pada macOS, daftarkan
URL scheme `tampiloka` pada target App di Xcode, dan jalankan
`pnpm exec cap sync ios` sebelum membangun aplikasi.
