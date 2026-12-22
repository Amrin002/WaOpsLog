# OpsLog GOWA Webhook Bridge

Jembatan webhook ringan (zero-dependency Node.js + Docker) untuk memantau alarm WhatsApp **Input Voltage Down (PLN OFF)** dari grup operasional menggunakan **GOWA** (`aldinokemal/go-whatsapp-web-multidevice`) di server **HomeDroid** (Linux/ARM/Docker), lalu mengirim push notification via **ntfy** dengan Deep Link `opslog://alert?...` langsung ke aplikasi Android **OpsLog**.

## Fitur Utama

- **Aman untuk HP Pribadi:** GOWA dikonfigurasi wajib dengan `WHATSAPP_AUTO_MARK_READ=false` dan `WHATSAPP_AUTO_REPLY=""` sehingga pesan masuk di HP pribadi tetap **unread** dan notifikasi WhatsApp berjalan normal.
- **Parser 3 Pola Asli NSD / NCC / Bot:**
  1. `Remind POP KLABRG Alarm Input Voltage Down sudah 22 menit`
  2. `Rekan Mapua, remind alarm input voltage down ABNPSO saat ini sudah 1 jam 13 menit`
  3. Format Bot `🚨 TIKET BARU` lengkap dengan ekstraksi `TIC-...`, `Area`, `Node`, dan konversi waktu `Dibuat: 18 Dec 2026 01:30 WIB` ke epoch ms.
- **Filter Cerdas & Anti-Duplikat:**
  - Hanya memproses pengirim dengan kata kunci (`NSD`, `NCC`, `SURVEILLANCE` — bisa diubah di dashboard) atau pesan otomatis `TIKET BARU`.
  - Mengabaikan `TIKET CLOSED`, rekap `SUPOR`, `List tiket open`, `#halonoc`, `alarm clear`, dan obrolan biasa teknisi.
  - Anti-duplikat per kode POP (default 120 menit / selama alarm belum ditandai Clear di dashboard) agar *Remind* lanjutan tidak mengirim spam notifikasi.
- **Integrasi Deep Link OpsLog & ntfy:**
  - Format Deep Link: `opslog://alert?site=<SITE>&area=<AREA>&kota=<KOTA>&downTs=<EPOCH_MS>&minutes=<MENIT>&sender=<SENDER>&msg=<RINGKASAN>`
  - Push `ntfy` dengan `Title: PLN OFF: POP <SITE>`, `Priority: high`, `Click URL` & `Action Button` langsung membuka OpsLog.
- **Web Dashboard Dark Industrial-Tech (`:3080`):**
  - Live alarm list, tombol **Buka di OpsLog**, tombol **Tandai Clear / Reset Dedup**, manajemen **Mapping POP**, filter **Hanya POP Terdaftar vs Semua POP**, pengaturan `ntfy`, **Simulator Webhook** sekali klik, dan proteksi **Login PIN / Basic Auth**.

---

## Struktur Proyek

```text
.
├── .env.example                    # Template konfigurasi environment
├── docker-compose.yml              # GOWA + OpsLog Bridge (+ profil opsional ntfy & cloudflared)
├── Dockerfile                      # Multi-arch lightweight Node 22 Alpine
├── deploy/systemd/                 # Unit systemd alternatif jika HomeDroid tidak memakai Docker
├── src/
│   ├── server.js                   # HTTP server (port 3080) & REST API
│   ├── webhook.js                  # Verifikasi HMAC-SHA256 & pipeline anti-duplikat
│   ├── parser.js                   # Normalisasi payload GOWA & parser 3 pola alarm
│   ├── deeplink.js                 # Generator opslog://alert?...
│   ├── ntfy.js                     # Client push notification ntfy
│   ├── store.js                    # Penyimpanan lokal persisten atomik (data/opslog-bridge.json)
│   └── auth.js                     # Proteksi Login PIN & Basic Auth
├── public/                         # Web Dashboard (HTML/CSS/JS dark industrial-tech)
└── test/parser.test.js             # Unit test parser, HMAC, dedup, dan HTTP server
```

---

## Panduan Setup dari Nol sampai Online di HomeDroid

### Langkah 1: Siapkan Folder Proyek & Isi `.env`

SSH ke server **HomeDroid** Anda, lalu clone atau salin folder proyek ini (misalnya ke `/opt/opslog-gowa`):

```bash
cd /opt
git clone <URL-REPO-ANDA> opslog-gowa
cd opslog-gowa
cp .env.example .env
nano .env
```

Isi minimal variabel penting berikut di `.env`:

```env
# Password dashboard GOWA (WAJIB diganti!)
GOWA_BASIC_AUTH=admin:PasswordGowaKuat123!

# Secret acak untuk validasi webhook GOWA -> Bridge
WHATSAPP_WEBHOOK_SECRET=ubah-dengan-string-acak-panjang-minimal-32-karakter

# KRITIS: Jangan ubah ke true!
WHATSAPP_AUTO_MARK_READ=false
WHATSAPP_AUTO_REPLY=

# PIN login Web Dashboard OpsLog Bridge
DASHBOARD_PIN=246810
SESSION_SECRET=ubah-dengan-session-secret-acak-lainnya

# Topic ntfy (pakai nama topic yang sulit ditebak)
NTFY_TOPIC_URL=https://ntfy.sh/opslog-pln-rahasia-tim-anda
```

> **Tip generate secret acak di Linux:**
> `openssl rand -hex 24`

---

### Langkah 2: Jalankan Service & Scan QR Linked Device GOWA

#### Opsi A: Menggunakan Docker Compose (Direkomendasikan)

```bash
docker compose up -d --build
docker compose ps
```

*(Opsional: jika ingin menjalankan server `ntfy` self-hosted di HomeDroid sendiri, jalankan `docker compose --profile ntfy up -d --build` lalu isi `NTFY_TOPIC_URL=http://ntfy:80/opslog-pln` di `.env`.)*

#### Opsi B: Non-Docker (systemd di Linux/ARM HomeDroid)

Jika HomeDroid tidak menggunakan Docker:

1. Pastikan **Node.js >= 18** terpasang (`node -v`).
2. Unduh binary release atau build **GOWA** dari `https://github.com/aldinokemal/go-whatsapp-web-multidevice` ke `/opt/opslog-gowa/gowa/whatsapp`.
3. Salin unit systemd & aktifkan:
   ```bash
   sudo cp deploy/systemd/opslog-bridge.service /etc/systemd/system/
   sudo cp deploy/systemd/gowa.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now opslog-bridge gowa
   sudo systemctl status opslog-bridge gowa
   ```

#### Scan QR & Verifikasi Chat Tetap Unread di HP Pribadi

1. Buka browser ke dashboard GOWA di jaringan lokal:
   `http://<IP-HomeDroid>:3000`
2. Login menggunakan `GOWA_BASIC_AUTH` dari `.env`.
3. Klik menu **Login / QR Code**, lalu scan dari HP WhatsApp Anda (**Perangkat Tertaut / Linked Devices**). Sesi login disimpan permanen di volume `gowa_storages`, sehingga tidak perlu scan ulang saat HomeDroid restart.
4. **Verifikasi KRITIS (Unread Check):**
   - Kirim satu pesan test dari HP lain ke nomor WhatsApp yang ditautkan (atau tunggu pesan masuk di grup).
   - Pastikan di HP pribadi Anda pesan tersebut **tetap berstatus unread (belum terbaca)** dan notifikasi WhatsApp muncul normal.
   - Cek log GOWA jika perlu: `docker compose logs -f gowa`.

---

### Langkah 3: Tes Simulasi Alarm & Integrasi OpsLog

1. Buka Web Dashboard OpsLog Bridge:
   `http://<IP-HomeDroid>:3080`
2. Login menggunakan `DASHBOARD_PIN` yang Anda atur di `.env`.
3. Buka tab **Mapping POP**, tambahkan/sesuaikan daftar **Kode POP → Area → Kota** untuk wilayah operasional Anda.
4. Buka tab **Pengaturan & Log**, pastikan `URL Topic ntfy` sudah benar, lalu klik **Tes Kirim ntfy**.
   - Pasang aplikasi **ntfy** di HP Android para teknisi dan subscribe ke topic tersebut.
   - Ketuk notifikasi yang masuk → pastikan aplikasi **OpsLog** terbuka otomatis dengan draft report Genset terisi.
5. Buka tab **Simulator Webhook** dan klik ketiga tombol preset (**Pola 1**, **Pola 2**, **Pola 3**) serta **Uji Ignore (`TIKET CLOSED`)**.
   - Kembali ke tab **Live Alarms** untuk memverifikasi alarm tampil, tombol **Buka di OpsLog** aktif, dan pesan Remind kedua untuk POP yang sama terdeteksi sebagai **DEDUPED** (tidak mengirim spam ntfy).

---

### Langkah 4: Menjadikan Online & Aman (HTTPS) di HomeDroid

Tanpa perlu port forwarding router atau IP publik statis, pilih salah satu metode aman berikut:

#### Pilihan 1: Cloudflare Tunnel (`cloudflared`) — Cocok untuk Akses Publik Terenkripsi HTTPS

1. Masuk ke [Cloudflare Zero Trust](https://one.dash.cloudflare.com/) → **Networks → Tunnels → Create a tunnel → Cloudflared**.
2. Salin **Tunnel Token** yang diberikan, lalu tempel ke `.env`:
   ```env
   CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoi...
   ```
3. Di menu **Public Hostname** pada Cloudflare Tunnel, tambahkan **HANYA** OpsLog Bridge:
   - **Subdomain/Domain:** `opslog.domainanda.com`
   - **Service Type:** `HTTP`
   - **URL:** `opslog-bridge:3080` *(jika Docker)* atau `127.0.0.1:3080` *(jika non-Docker)*
4. Jalankan container `cloudflared`:
   ```bash
   docker compose --profile tunnel up -d
   ```
5. Dashboard Anda kini online di `https://opslog.domainanda.com` dan terlindungi oleh `DASHBOARD_PIN`.

> **PERINGATAN KEAMANAN:**
> **JANGAN** mengekspos port `3000` (dashboard GOWA) ke internet publik tanpa proteksi tambahan! Biarkan GOWA hanya dapat diakses di LAN lokal (`http://<IP-HomeDroid>:3000`) atau lindungi dengan **Cloudflare Access (OTP Email)** jika terpaksa perlu akses jarak jauh untuk re-scan QR.

#### Pilihan 2: Tailscale — Paling Aman untuk Akses Internal Tim (VPN Mesh)

1. Pasang Tailscale di HomeDroid:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
2. Pasang aplikasi **Tailscale** di HP Android teknisi dengan akun/tailnet yang sama.
3. Aktifkan HTTPS lokal di Tailscale (opsional):
   ```bash
   sudo tailscale serve --bg 3080
   ```
4. Akses dashboard dari mana saja secara aman melalui `https://<nama-homedroid>.<tailnet>.ts.net` tanpa membuka satu pun port ke internet publik.

---

## Menjalankan Unit Test Lokal

```bash
npm test
# atau langsung:
node --test test/parser.test.js
```
