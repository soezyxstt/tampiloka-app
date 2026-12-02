# Build seluler dengan Capacitor

Setelah paket sibling siap, jalankan `pnpm install --frozen-lockfile`
dan `pnpm build` dengan origin Identity dan klien native yang terdaftar.

## Android

Dengan Android SDK dan JDK 21, buat bundle lokal.

```sh
pnpm exec cap add android
node scripts/configure-native.mjs android
pnpm exec cap sync android
cd native/android
./gradlew assembleDebug
```

Untuk FCM, pasang konfigurasi Android Firebase untuk `site.tampiloka.app`
pada `native/android/app/google-services.json` sebelum build. Build debug
tanpa konfigurasi tersebut tetap dipakai untuk uji kompilasi. Gunakan
`TAMPILOKA_MOBILE_BUILD_NUMBER` yang meningkat untuk rilis toko.

## iOS

Di macOS dengan Xcode dan CocoaPods, jalankan perintah berikut.

```sh
pnpm exec cap add ios --packagemanager CocoaPods
node scripts/configure-native.mjs ios
pnpm exec cap sync ios
```

Generator menambahkan skema `tampiloka`, deskripsi izin, versi, dan handler
registrasi APNs. Untuk rilis APNs, aktifkan Push Notifications pada target App,
pakai signing profile dengan entitlement untuk environment APNs yang cocok,
dan uji pada iPhone fisik. Native push membutuhkan
`VITE_NATIVE_PUSH_ENABLED=true` pada build dengan provider yang sudah disiapkan.
