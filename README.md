# tampiloka-app

Portal ruang kerja Tampiloka untuk web, mobile, dan desktop.

## Struktur Target

- `src/` — React + Vite shell/client.
- `android/` — Capacitor Android project.
- `ios/` — Capacitor iOS project (opsional).
- `src-tauri/` — Tauri Desktop wrapper.

## Masuk ke portal

Portal memulai OAuth PKCE. Halaman masuk pemasaran melanjutkan permintaan yang
ditandatangani Identity melalui email atau Google. Callback web adalah
`/auth/callback` pada origin portal. Aplikasi terpasang memakai klien publik
terpisah dengan callback `tampiloka://auth/callback`.
Tautan `tampiloka://auth/start` membuka kembali aplikasi untuk memulai percobaan
masuk baru jika permintaan sebelumnya sudah kedaluwarsa. Pengiriman ulang
tautan selama jendela masuk yang sama tidak membuka browser kedua. Tombol
`Masuk` tetap dapat memulai percobaan baru.

Daftarkan URI callback yang tepat pada klien Identity di environment terkait.
Untuk aplikasi terpasang, daftarkan juga origin WebView aktual pada kebijakan
CORS Identity. Build web dan native memakai `VITE_IDENTITY_BASE_URL` untuk memilih
Identity. Build native memakai `VITE_NATIVE_OAUTH_CLIENT_ID`.

## Deploy portal web

Build paket yang ditautkan dari repo sejajar `tampiloka-core` dan
`tampiloka-cafe` terlebih dahulu. Gunakan `pnpm build` di core dan
`pnpm build:workspace-ui` di cafe setelah instalasi.
Workflow build mematok commit Core yang kompatibel. Input `core_ref` dapat
memilih revisi Core untuk verifikasi gabungan berikutnya.

| Mode | Portal | Identity |
| --- | --- | --- |
| `staging` | `https://app-staging.tampiloka.site` | `https://auth-staging.tampiloka.site` |
| `production` | `https://app.tampiloka.site` | `https://auth.tampiloka.site` |

Jalankan build dan deploy di bawah `infisical run` pada project, environment,
dan folder Tampiloka yang telah dikonfirmasi. Untuk staging, sediakan
`VITE_IDENTITY_BASE_URL` dan `VITE_OAUTH_REDIRECT_URI` sesuai pasangan origin
di atas. Cloudflare CLI menggunakan `CLOUDFLARE_ACCOUNT_ID` dan
`CLOUDFLARE_API_TOKEN` saat deploy.

```sh
pnpm install --frozen-lockfile
pnpm build --mode staging
pnpm dlx cf@1.0.0-beta.29 deploy ./dist --mode staging --dry-run
pnpm dlx cf@1.0.0-beta.29 deploy ./dist --mode staging --no-provision
```

Worker staging dan production memiliki nama serta custom domain masing-masing.
Pastikan build staging melayani permintaan dokumen ke `/auth/start` dan
`/auth/callback` sebelum mencoba alur masuk di browser.

## Ruang kerja dan fitur perangkat

Pilih bisnis, layanan, dan outlet yang tercakup oleh role aktif akun. Cafe
menyediakan antrean pesanan, kasir, dapur, menu, dan permintaan bantuan meja
dengan API tenant `/api/v1/snapshot`. Pemindaian QR memakai kamera langsung
di layar dan hanya memilih meja pada outlet aktif. Nomor meja juga dapat
dipilih dari daftar. Untuk desktop yang memakai custom domain tenant, izinkan
origin HTTPS persis pada `VITE_TRUSTED_SERVICE_ORIGINS` dan pada
`connect-src` konfigurasi bundle Tauri.

- **Notifikasi.** Aktifkan `VITE_NATIVE_PUSH_ENABLED=true` ketika build seluler
  memiliki konfigurasi FCM/APNs dan backend Core telah memiliki dispatcher.
  Pengguna ikut serta per perangkat. Notifikasi desktop menggunakan antrean
  outlet aktif selama aplikasi berjalan. Haptics seluler berjalan setelah
  operasi Cafe dikonfirmasi dan saat notifikasi diterima di foreground.
- **Biometrik.** Gunakan biometrik kuat yang telah didaftarkan pada perangkat
  untuk membuka sesi lokal yang tersimpan di secure storage. App mengunci
  sesi yang telah ikut serta saat dibuka ulang atau saat pengguna menekan
  tombol kunci. Akses tenant tetap ditentukan oleh Identity dan backend.
- **Masukan.** Masukan terikat pada bisnis aktif melalui endpoint Identity.
  Pengguna dapat melampirkan satu screenshot PNG/JPEG maksimal 256 KiB.
- **Presensi.** Aplikasi seluler membuka kamera depan jika API tenant
  mengonfirmasi kemampuan capture pada outlet aktif. Foto diambil di layar
  tanpa input berkas. API menerima foto dan koordinat beserta akurasi
  perangkat, lalu memvalidasi geofence dan menentukan waktu presensi. Akun
  dengan akses review dapat membuka rekap dan foto melalui tautan terbatas
  yang diperbarui dari API.
- **Versi seluler.** `VITE_MOBILE_UPDATE_MANIFEST` menunjuk ke dokumen JSON HTTPS
  pada subdomain Tampiloka dengan entri `android` dan `ios` serta
  `version` tiga angka dan `url` toko resmi untuk masing-masing. Siapkan CORS
  untuk origin WebView. Pengguna memasang rilis melalui toko aplikasi.
- **Desktop bertanda tangan.** Jalankan `pnpm build:desktop:signed` melalui
  Infisical dengan `TAMPILOKA_UPDATER_ENDPOINT`,
  `TAMPILOKA_UPDATER_PUBLIC_KEY`, dan kredensial penandatangan Tauri.
  Publikasikan manifest rilis dan arsip/signature Tauri untuk platform
  yang ditawarkan. Build debug/CI biasa tidak mengaktifkan kanal updater.

Uji perangkat fisik Android/iOS untuk link OAuth saat cold start,
biometrik, izin lokasi dan kamera, serta notifikasi foreground dan
background. Di desktop uji installer, notifikasi sistem, serta penerimaan
paket resmi dan penolakan paket yang tanda tangannya tidak cocok. Pengujian
web/build CI saja tidak memverifikasi fitur perangkat tersebut.

## Regresi lokal

Jalankan `pnpm test` untuk skenario refresh bersamaan dengan penguncian,
keluar, dan masuk ulang. Untuk menguji struk di Chrome, jalankan
`CAFE_E2E_BROWSER=/path/to/chrome node scripts/verify-browser-receipt.mjs`
dengan dependensi Cafe sibling terpasang. `RECEIPT_SCREENSHOT` dapat menunjuk
ke berkas PNG untuk merekam hasil.

Setelah membangun `@tampiloka/contracts`, `@tampiloka/auth-sdk`, dan
`@tampiloka/identity` dari Core yang memuat feedback dan notifikasi, jalankan
`node --experimental-strip-types scripts/verify-local-tenant-integration.mjs <core> <cafe-phase-5>`.
Skrip memakai dua server loopback dan penyimpanan sementara untuk memeriksa
PKCE, feedback beserta lampiran, registrasi push tanpa cookie, serta
presensi dan bukti foto yang dibatasi per outlet.
