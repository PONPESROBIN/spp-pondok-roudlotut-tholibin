# SPP Pondok Pesantren Roudlotul Tholibin — V6 Final

Aplikasi administrasi pembayaran pondok dengan tampilan Islamic modern, aksen batik, hak akses bertingkat, struk thermal, backup/restore, dan **offline-ready PWA**.

## Hak akses
- **Admin Super** — semua akses, identitas/logo, patokan pembayaran, pengguna.
- **Bendahara 1 & 2** — input pembayaran, konfirmasi, kas masuk/keluar, laporan.
- **Pengurus** — monitoring, rekap, status pelunasan dan tunggakan.

## Login demo
- `superadmin` / `admin123`
- `bendahara1` / `bendahara123`
- `bendahara2` / `bendahara123`
- `pengurus` / `pengurus123`

Segera ganti password dari menu profil setelah login.

## Offline
V6 memasang service worker dan dapat berjalan **offline setelah aplikasi pernah dibuka/asset tersimpan di browser**. Data operasional disimpan lokal pada perangkat menggunakan localStorage. Antar-tab pada perangkat yang sama dibantu BroadcastChannel agar perubahan lebih cepat terlihat.

> **Catatan produksi:** V6 ini belum menyediakan database server multi-perangkat. Untuk sinkronisasi lintas laptop/HP secara otomatis diperlukan backend/database online dan autentikasi server. Jangan menganggap localStorage sebagai database bersama.

## Struk thermal
Cetak hanya area struk, bukan seluruh halaman. Pilihan 58 mm dan 80 mm tersedia. Kompatibilitas bergantung pada printer thermal dan driver yang terpasang di Windows/browser.

## Jalankan lokal
```bash
npm install
npm run dev
```

## Build Vercel
```bash
npm run build
```

Vercel: Framework **Vite**, build command `npm run build`, output directory `dist`.
