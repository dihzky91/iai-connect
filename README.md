# IAI Connect — PoC Hostinger

## Uji webhook status lokal

1. Terapkan `sql/006-webhooks.sql` pada database pengembangan yang sudah memuat migrasi 001–005.
2. Buat secret acak dengan `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Di terminal penerima, isi `$env:WEBHOOK_SECRET` dengan secret itu, lalu jalankan `node scripts/webhook-receiver.cjs`. Tambahkan `--fail-first` untuk membalas HTTP 500 pada percobaan pertama setiap event.
3. Jalankan `npm run dev`. Di **Aplikasi**, pilih aplikasi, isi URL seperti `http://127.0.0.1:3102/webhooks/simulasi` dan masukkan secret yang sama.
4. Gunakan API key aplikasi untuk membuat tugas melalui `PUT /api/v1/jobs/:id` dengan `{"delaySeconds":0}`. Tambahkan `"failOnce":true` untuk mensimulasikan tugas gagal dalam mode lokal. Klik **Proses antrean** dan muat ulang pengiriman di tab **Aplikasi**.
5. Untuk menguji retry setelah HTTP 500, tunggu 10 detik, lalu klik **Proses antrean** lagi. Jika percobaan kedua juga gagal karena koneksi atau HTTP 5xx, percobaan terakhir siap 60 detik kemudian.

Penerima memverifikasi header `X-IAI-Signature: sha256=<hex>` terhadap HMAC-SHA256 dari body mentah. Gunakan `id` dalam body untuk mengenali pengiriman ulang. Mengubah atau menonaktifkan konfigurasi membatalkan event yang masih menunggu pada konfigurasi sebelumnya.

## Panel admin

Untuk memakai TiDB Cloud Starter sebagai database pengembangan, pilih **MySQL-compatible** dan salin nilai dari dialog **Connect** ke `.env.local` di root proyek.

```dotenv
DB_HOST=hostname-dari-tidb
DB_PORT=4000
DB_TLS=true
DB_USER=username-lengkap-dari-tidb
DB_PASSWORD='password-database'
DB_NAME=connect-dev-db
POC_TOKEN=token-acak-minimal-32-karakter
```

Gunakan database pengembangan `connect-dev-db`. `npm run dev` membaca `.env.local` setelah `.env` dan memerlukan Node.js 22.9 atau lebih baru. Deployment Hostinger tetap memakai nilai database dari hPanel.

Jalankan `sql/002-admin.sql` pada database pengembangan yang sudah memuat `sql/001-poc.sql`. Buat hash untuk akun pertama dari PowerShell. Prompt menyembunyikan karakter yang diketik.

```powershell
$inputPassword = Read-Host 'Kata sandi admin baru' -AsSecureString
try {
    [System.Net.NetworkCredential]::new('', $inputPassword).Password | node scripts/admin-password.cjs
} finally {
    $inputPassword.Dispose()
    Remove-Variable inputPassword
}
```

Untuk akun uji di database pengembangan, tambahkan `--test-only` setelah `node scripts/admin-password.cjs` agar skrip menerima minimal 6 karakter.

Salin hasil hash ke perintah berikut, lalu jalankan melalui klien database pengembangan.

```sql
INSERT INTO admin_users (username, password_hash, role)
VALUES ('admin', 'SALIN_HASH_DI_SINI', 'admin');
```

Jalankan `npm run dev` dan buka `http://127.0.0.1:3101/admin`. Peran `admin` dapat membuat dan memproses tugas simulasi. Peran `viewer` dapat membaca antrean. Untuk menghentikan akses akun, ubah `enabled` menjadi `FALSE` dan hapus sesinya dari `admin_sessions`. Pada hosting, akses panel melalui HTTPS di `/admin`.

PoC ini menguji startup Fastify, koneksi database, persistensi antrean simulasi, dan pemicu batch. Pemrosesan simulasi hanya menandai baris selesai. Uji ini belum mencakup Baileys, pairing, pengiriman WhatsApp, atau pemulihan setelah efek samping di provider.

## Persiapan

1. Siapkan aplikasi web, hostname HTTPS, dan database PoC khusus pada paket Hostinger yang sudah aktif. Jalankan `sql/001-poc.sql` hanya pada database PoC.
2. Isi `DB_USER`, `DB_PASSWORD`, `DB_NAME`, dan `POC_TOKEN` melalui pengaturan environment. Gunakan token acak minimal 32 karakter. Default `DB_HOST` adalah `127.0.0.1`. Gunakan `PORT` dari platform.
3. Instal dari lockfile dengan `npm ci`, build dengan `npm run build`, dan gunakan `dist/server.js` sebagai entry point.

## Prototipe dashboard lokal

Setelah masuk sebagai admin, gunakan **Tambah ke antrean** untuk membuat tugas simulasi dan **Proses antrean** untuk menjalankan tugas yang sudah siap.

### Aplikasi dan API key

Setelah migrasi admin, jalankan `sql/003-applications.sql` di schema pengembangan yang sama. Buka **Aplikasi** sebagai admin, daftarkan aplikasi, lalu buat API key. Salin key saat diterbitkan. Gunakan **Cabut** untuk menghentikan akses key tersebut.

Gunakan header `Authorization: Bearer <API_KEY>` pada kedua endpoint. Untuk request PUT, tambahkan `Content-Type: application/json`.

| Request | Hasil |
| --- | --- |
| `PUT /api/v1/jobs/<uuid>` dengan body `{"delaySeconds":0}` | HTTP 202 dengan `id` dari klien dan `jobId` yang tampil di dashboard Antrean. Mengirim UUID yang sama untuk aplikasi yang sama mengembalikan job yang sama. |
| `GET /api/v1/jobs/<uuid>` | Status `pending`, `processing`, `completed`, atau `failed`. Pakai UUID yang dikirim saat PUT. |

Untuk uji lokal gunakan origin `http://127.0.0.1:3101`. Setelah job masuk, proses lewat dashboard untuk menguji status `completed`.

### Histori dan retry

Jalankan `sql/004-queue-history.sql` setelah migrasi Aplikasi. Di panel **Antrean**, centang **Simulasikan kegagalan pada percobaan pertama**, buat satu tugas, lalu pilih **Proses antrean**. Tugas akan berstatus **Gagal** dengan satu percobaan tercatat. Pilih **Ulangi** untuk mengembalikannya ke antrean, lalu pilih **Proses antrean** lagi. Tugas selesai dengan dua percobaan tercatat.

Histori mempertahankan tugas dari migrasi lama. Jumlah percobaan hanya mencakup eksekusi yang tercatat sejak migrasi histori diterapkan.

### Template dan jadwal simulasi

Jalankan `sql/005-message-templates.sql` setelah migrasi histori. Sebagai admin, buka **Template**, simpan teks dengan variabel seperti `{{nama}}`, lalu isi variabel dan gunakan **Pratinjau pesan**. Kosongkan tanggal untuk memasukkan job langsung, atau isi jadwal dalam WIB. Antrean menyimpan salinan hasil render sehingga pengeditan template berikutnya berlaku untuk job baru.

Dengan `npm run dev`, gunakan **Proses antrean** setelah jadwal tiba. Untuk uji otomatis, jalankan `npm run dev:auto`. Server lokal memeriksa antrean dan retry webhook setiap lima detik setelah siklus sebelumnya selesai. Panel **Antrean** ikut memperbarui status saat tab terlihat, dan tombol **Proses antrean** tetap bisa digunakan.

Saat memakai database pengembangan bersama, jalankan mode otomatis pada satu perangkat agar webhook simulasi diproses oleh penerima lokal perangkat tersebut. Jalankan penerima webhook sebelum memulai uji pengiriman otomatis.

Di panel **Antrean**, buka **Detail tugas** untuk melihat riwayat webhook dan, sebagai admin, isi pesan yang tersimpan saat tugas dibuat.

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
