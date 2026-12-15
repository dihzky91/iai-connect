# IAI Connect — PoC Hostinger

PoC ini menguji startup Fastify, koneksi database, persistensi antrean simulasi, dan pemicu batch. Pemrosesan simulasi hanya menandai baris selesai. Uji ini belum mencakup Baileys, pairing, pengiriman WhatsApp, atau pemulihan setelah efek samping di provider.

## Persiapan

1. Siapkan aplikasi web, hostname HTTPS, dan database PoC khusus pada paket Hostinger yang sudah aktif. Jalankan `sql/001-poc.sql` hanya pada database PoC.
2. Isi `DB_USER`, `DB_PASSWORD`, `DB_NAME`, dan `POC_TOKEN` melalui pengaturan environment. Gunakan token acak minimal 32 karakter. Default `DB_HOST` adalah `127.0.0.1`. Gunakan `PORT` dari platform.
3. Instal dari lockfile dengan `npm ci`, build dengan `npm run build`, dan gunakan `dist/server.js` sebagai entry point.

## Prototipe dashboard lokal

Untuk membuka prototipe dashboard, nyalakan database PoC di Docker dan jalankan `npm run dev` dari folder proyek. Buka [dashboard IAI Connect](http://127.0.0.1:3101/). Gunakan **Tambah ke antrean** untuk membuat tugas simulasi dan **Proses antrean** untuk menjalankan tugas yang sudah siap. Fastify menyajikan HTML, CSS, dan JavaScript langsung melalui mode `--local-dashboard` di alamat loopback komputer. Mode startup standar untuk PoC Hostinger, `node dist/server.js`, tidak mendaftarkan halaman prototipe.

Menu **Perangkat** menyimulasikan status pairing Baileys di browser. Status kembali ke awal saat halaman dimuat ulang. Uji Baileys live mengikuti PoC 72 jam di Hostinger, konfirmasi dukungan koneksi dan siklus hidup proses dari Hostinger, serta penilaian ketentuan WhatsApp. [Roadmap PoC](https://app.notion.com/p/43721dc38ef78148b929f50349de63a1)

## Rencana admin panel produk

Setelah Phase 0 dan persetujuan Product Owner untuk fase produk, Fastify akan menyajikan admin panel di `/admin` dan REST API dari aplikasi Node.js yang sama di Hostinger Cloud Professional. Halaman admin dan endpoint admin akan menggunakan autentikasi dan RBAC IAI Connect. Aplikasi eksternal akan memakai API key pada REST API. Pilihan teknologi antarmuka bisa ditetapkan pada fase produk, dengan hasil build frontend disajikan oleh Fastify jika menggunakan React dan Vite.

## Pengujian API PoC

| Request | Hasil yang diharapkan |
| --- | --- |
| `GET /health` | HTTP 200 ketika proses web dapat melayani request. |
| `GET /poc/metrics` | Identitas boot, uptime, RSS, dan HTTP 200 jika tabel PoC bisa diakses. |
| `PUT /poc/jobs/<uuid>` dengan JSON `{"delaySeconds":0}` | HTTP 202. UUID yang sama dipakai untuk menguji idempotensi. |
| `POST /poc/drain` | Jumlah job eligible yang ditandai selesai, maksimal 10. |

Pada startup standar, semua route `/poc/*` memerlukan header `Authorization: Bearer <POC_TOKEN>`. Prototipe dashboard hanya diaktifkan melalui mode lokal di komputer pengembang. Untuk cron, gunakan penyimpanan token yang terlindungi dan pemicu HTTPS. Matikan cron dan probe HTTP saat jendela idle. Periksa log Hostinger setelahnya untuk melihat identitas boot dan jeda antar sampel. Saat redeploy, bandingkan identitas boot dan status job di database. Catat interval cron aktual, keterlambatan job, dan penggunaan paket selama uji. Simpan token di konfigurasi runtime atau penyimpanan rahasia operator.
