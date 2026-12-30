# AMS SP PLN — Aplikasi Manajemen Surat Serikat Pekerja PT PLN (Persero)

Aplikasi web persuratan dan arsip digital untuk organisasi **Serikat Pekerja PT PLN (Persero)** (DPP / DPD / DPC) dengan autentikasi username & password, penomoran surat otomatis, disposisi pimpinan, template surat resmi, serta cetak kop surat A4.

## Fitur Utama

1. **Login & Manajemen Hak Akses (RBAC)**
   - Login berbasis `username` dan `password` dengan hashing `scrypt` dan sesi cookie `HttpOnly`.
   - Tiga peran: `admin` (Sekretaris/Administrator), `pimpinan` (Ketua Umum/Ketua Unit), dan `pengurus` (Pengurus Bidang).
   - Fitur ubah password mandiri serta manajemen pengguna oleh Admin.
2. **Surat Masuk & Disposisi**
   - Pencatatan surat masuk dengan nomor agenda otomatis (`SM-YYYY-XXXX`), sifat surat (`Biasa`, `Penting`, `Segera`, `Rahasia`), dan unggah lampiran digital (PDF/gambar/DOCX).
   - Lembar disposisi dari Pimpinan/Admin kepada Bidang & Pengurus terkait beserta pemantauan status (`Belum Diproses`, `Sedang Diproses`, `Selesai`).
3. **Surat Keluar & Cetak Kop Surat Resmi**
   - Generator nomor surat otomatis berformat organisasi SP PLN (`001/SP-PLN/DPP/UND/XII/2026`).
   - Template surat resmi bawaan (Undangan Rapat, Permohonan Audiensi/Bipartit, Surat Tugas, Surat Edaran, Advokasi Anggota).
   - Alur persetujuan surat (`Draft` -> `Menunggu Persetujuan` -> `Disetujui` -> `Terkirim` -> `Diarsipkan`).
   - Preview & cetak A4 lengkap dengan Kop Surat Serikat Pekerja PT PLN (Persero) dan blok tanda tangan ganda.
4. **Buku Agenda, Ekspor CSV & Audit Log**
   - Ekspor agenda surat masuk dan surat keluar ke format CSV yang siap dibuka di Microsoft Excel.
   - Pengaturan profil unit organisasi (DPP/DPD/DPC) serta pencatatan log aktivitas sistem.

## Menjalankan Aplikasi

Pastikan **Node.js v22.5+** (diuji pada Node.js v26.15.1) telah terpasang. Tidak diperlukan instalasi paket eksternal (`node_modules`).

```powershell
node server.js
```

Buka browser dan akses:
`http://127.0.0.1:3000`

### Akun Bawaan Awal

| Username | Password | Peran | Jabatan |
| --- | --- | --- | --- |
| `admin` | `AdminSpPln2026!` | `admin` | Sekretaris Jenderal |
| `ketua` | `KetuaSpPln2026!` | `pimpinan` | Ketua Umum DPP SP PLN |
| `pengurus` | `PengurusSpPln2026!` | `pengurus` | Ketua Bidang Hubungan Industrial & Advokasi |

> Segera ubah kata sandi bawaan setelah masuk melalui menu **Akun & Kata Sandi**.

## Menjalankan Pengujian Otomatis

```powershell
node --test tests/api.test.js
```
