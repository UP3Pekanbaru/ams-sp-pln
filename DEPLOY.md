# Panduan Deploy AMS SP PLN (24 Jam Online dengan Docker)

Aplikasi ini berjalan mandiri dengan Node.js (`>=22.5` / disarankan Node 24+), database SQLite, dan penyimpanan lampiran di folder `./data`.

## Prasyarat Server (VPS / Oracle Cloud Always Free Ubuntu)
1. Siapkan VM/VPS Linux (Ubuntu 22.04 / 24.04) dengan minimal RAM 512 MB.
2. Buka port firewall cloud (Security List / Firewall): **TCP 80 (HTTP)**, **TCP 443 (HTTPS)**, dan **TCP 22 (SSH)**.
3. Instal Docker & Docker Compose di server:
   ```bash
   sudo apt update
   sudo apt install -y docker.io docker-compose-v2 git
   sudo systemctl enable --now docker
   ```

## Langkah Deploy
1. Clone repository privat dari GitHub ke server:
   ```bash
   git clone https://github.com/UP3Pekanbaru/ams-sp-pln.git
   cd ams-sp-pln
   ```
2. Jalankan kontainer dengan volume persisten (`./data` menyimpan database & berkas lampiran secara permanen):
   ```bash
   sudo docker compose up -d --build
   ```
3. Cek apakah server sudah sehat:
   ```bash
   curl http://127.0.0.1:3000/api/health
   ```

## Pasang Domain & HTTPS Otomatis (Direkomendasikan untuk QR TTD Digital)
Agar QR Code TTD Digital dapat discan dari HP dengan aman (`https://`), gunakan **Caddy** sebagai reverse proxy:
```bash
sudo apt install -y caddy
```
Isi `/etc/caddy/Caddyfile` (ganti `surat.sp-pln-rkr.org` dengan domain Anda yang diarahkan ke IP server):
```caddy
surat.sp-pln-rkr.org {
    reverse_proxy 127.0.0.1:3000
}
```
Lalu muat ulang Caddy:
```bash
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

## Backup Data Harian
Seluruh database dan lampiran berada di folder `./data` (`data/ams_sp_pln.db` dan `data/uploads/`). Cukup arsipkan folder tersebut secara berkala:
```bash
tar -czf backup-ams-$(date +%F).tar.gz data/
```
