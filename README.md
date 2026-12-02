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
