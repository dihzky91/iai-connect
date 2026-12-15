# IAI Connect — PoC Hostinger

PoC ini menguji startup Fastify, koneksi database, persistensi antrean simulasi, dan pemicu batch. Pemrosesan simulasi hanya menandai baris selesai. Uji ini belum mencakup Baileys, pairing, pengiriman WhatsApp, atau pemulihan setelah efek samping di provider.

## Persiapan

1. Siapkan aplikasi web, hostname HTTPS, dan database PoC khusus pada paket Hostinger yang sudah aktif. Jalankan `sql/001-poc.sql` hanya pada database PoC.
2. Isi `DB_USER`, `DB_PASSWORD`, `DB_NAME`, dan `POC_TOKEN` melalui pengaturan environment. Gunakan token acak minimal 32 karakter. Default `DB_HOST` adalah `127.0.0.1`. Gunakan `PORT` dari platform.
3. Instal dari lockfile dengan `npm ci`, build dengan `npm run build`, dan gunakan `dist/server.js` sebagai entry point.

## Pengujian

| Request | Hasil yang diharapkan |
| --- | --- |
| `GET /health` | HTTP 200 ketika proses web dapat melayani request. |
| `GET /poc/metrics` | Identitas boot, uptime, RSS, dan HTTP 200 jika tabel PoC bisa diakses. |
| `PUT /poc/jobs/<uuid>` dengan JSON `{"delaySeconds":0}` | HTTP 202. UUID yang sama dipakai untuk menguji idempotensi. |
| `POST /poc/drain` | Jumlah job eligible yang ditandai selesai, maksimal 10. |

Semua route `/poc/*` memerlukan header `Authorization: Bearer <POC_TOKEN>`. Untuk cron, gunakan penyimpanan token yang terlindungi dan pemicu HTTPS. Matikan cron dan probe HTTP saat jendela idle. Periksa log Hostinger setelahnya untuk melihat identitas boot dan jeda antar sampel. Saat redeploy, bandingkan identitas boot dan status job di database. Catat interval cron aktual, keterlambatan job, dan penggunaan paket selama uji. Simpan token di konfigurasi runtime atau penyimpanan rahasia operator.
