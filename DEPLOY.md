# DEPLOY.md

## Struktur folder
```
ps-simulator/
├─ api/                     # Vercel Functions (4 function, di bawah batas Hobby)
│  ├─ auth.js               # register, login, logout, me, bootstrap  (/api/auth/:action via rewrite)
│  ├─ sync.js               # polling tier 1/2, profil penuh (?full=1)
│  ├─ save.js               # autosave bertanda tangan HMAC
│  ├─ action.js             # semua aksi server-authoritative + staf
│  └─ _lib/                 # env, db, http, auth, player, events, cheat, game, validate (bukan function)
├─ shared/                  # catalog.js + economy.js (dipakai server DAN client; tanpa secret)
├─ db/                      # 001_schema.sql, 002_app_role.sql, 003_first_admin.sql
├─ src/                     # app.jsx, CheatPanel.jsx, index.jsx, lib/{net,antiCheat,signing,guard}.js
├─ tests/logic.test.js
├─ vercel.json  vite.config.js  tailwind.config.js  postcss.config.js
├─ package.json  .gitignore  .env.example  SECURITY.md  DEPLOY.md
```
Dihapus: `backend/`, `src/firebase.js`, `public/index.html` (duplikat), `package-lock.json` lama, dependency firebase/express/cors, IP VPS, kredensial hardcoded.

## Langkah deploy
1. **Neon**: buat project. Buat branch `production` dan `dev` (dan satu untuk Preview).
2. **SQL**: di Neon SQL Editor (role owner) jalankan `db/001_schema.sql`, lalu `db/002_app_role.sql` (ganti placeholder password dulu). Ulangi per branch.
3. **Connection string**: Connection Details → pilih role `ps_app`, centang **Pooled connection** → salin (sudah `sslmode=require`).
4. **Vercel**: import repo. Settings → Environment Variables: isi `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `ADMIN_SECRET` per environment (Production dan Preview beda branch Neon), tandai Sensitive.
5. Lokal: `npm install` (membuat lockfile baru) → `npm test` → `npm run build`. Commit lockfile. Push → Vercel build otomatis.
6. Uji lokal penuh dengan `vercel dev` (bukan `vite` saja, karena API butuh Functions).
7. **Admin pertama**: daftar akun lewat game, lalu:
   ```bash
   curl -X POST https://DOMAIN-ANDA/api/auth/bootstrap \
     -H "Content-Type: application/json" -H "x-admin-secret: $ADMIN_SECRET" \
     -d '{"username":"namaanda"}'
   ```
   Hanya berhasil bila belum ada admin. Alternatif tanpa endpoint: `db/003_first_admin.sql` sebagai owner. Login ulang agar cookie membawa role baru.

## Pemetaan fitur
| Fitur | Mekanisme | Detail |
|---|---|---|
| globalChat | **Polling tier 1** (5 dtk) | `/api/sync?since=`; kirim lewat `sendChat`, cooldown 1 dtk di DB |
| config/event aktif (boost, diskon, maintenance, broadcast, news, bunga pinjol, sysBroadcast) | **Polling tier 1** | Event dihitung server dari jam sekarang, cache memori 5 dtk |
| mail baru + unread | **Polling tier 1** | delta `since`, `unread` dari indeks parsial |
| status ban / role / versi profil | **Polling tier 1** | banned → 403 → client keluar; versi baru → ambil profil ulang |
| allPlayers, reports | **Polling tier 2** (45 dtk / saat tab dibuka) | Non-staf: id,username,role (maks 300). Staf: kolom ringkas (maks 500) + reports (maks 100). Reports penuh, bukan delta, karena penghapusan tidak bisa dinyatakan lewat `since` |
| profil lengkap | **On-demand** | login, `/auth/me`, `/sync?full=1`, dan jawaban tiap aksi |
| trade, klaim mail, kiriman admin, wipe, ban, set role, klaim harian, achievement, pinjol, gacha, beli/jual PS, upgrade gedung, beli unlock | **Server-authoritative** (`/api/action`; achievement di `/api/save` & aksi) | Atomik (CTE satu statement atau `version` check), tercatat di `money_log` |
| jam game, sewa PS aktif, minigame kasir, gaji karyawan, F&B, UI | **Client-only** | Hasil lewat `/api/save` (divalidasi) |

Perubahan perilaku yang disengaja: refund jual PS = 70% dari harga **setelah diskon yang berlaku** (sebelumnya 70% harga penuh, sehingga pangkat CEO bisa beli 40% lalu jual 70% = uang tak terbatas). Sisa celah: beli saat event diskon lalu jual setelah event berakhir (untung terbatas, tercatat di log). Penguatan: simpan harga beli per unit.

## Mengatasi timpa data (poin 27): dipilih (b) `version`
Alasan: wipe/ban/set role/kiriman staf harus **menang** atas autosave client; delta tidak bisa menyatakan "set ke 0". Dengan `version`, `/api/save` yang usang ditolak (409) dan client memakai profil server. Kebocoran penghasilan dibatasi: aksi uang selalu didahului flush save, dan jawaban aksi membawa versi baru. Harga yang dibayar: bila staf mengubah profil pemain online, ≤10 detik penghasilan lokal pemain itu hilang.

## Estimasi beban (per pemain aktif)
- Tier 1: 12 req/menit (5 dtk) → idle 3 req/menit (20 dtk) → 0 saat tab tersembunyi. Tiap sync = 1 round-trip Neon berisi 4 statement ringan (+2 statement config tiap ≤5 dtk per instance, di-cache).
- Tier 2: ~1,3 req/menit. Save: 6 req/menit × 3 statement.
- Total aktif ≈ **20 request dan ≈ 70 statement per menit**; ≈ 1.200 request/jam/pemain.
- **Neon free tier**: selama ada ≥1 pemain aktif, compute tidak suspend (autosuspend 5 menit). Dengan jatah sekitar 100 CU-jam/bulan pada 0,25 CU, compute hanya bisa "terjaga" ±400 jam/bulan (±13 jam/hari). Angka ini dari pengetahuan saya dan bisa berubah: **cek neon.com/pricing**.
- **Vercel Hobby** kemungkinan jadi batas lebih dulu: 1 juta invocation/bulan ≈ 830 pemain-jam. Cek kuota terbaru. Mitigasi: interval idle lebih panjang, tier 2 hanya saat panel dibuka.

## Risiko & limitasi serverless
| Risiko | Mitigasi |
|---|---|
| Cold start (±0,3–1 dtk) | Driver HTTP Neon tanpa pool; koneksi lazy; polling tidak sensitif |
| bcrypt cost 12 di JS murni (±300–600 ms) | `maxDuration` 15 dtk; login jarang. Bila lambat, jangan turunkan cost; pertimbangkan `bcrypt` native |
| Cache config per-instance | Beda instance bisa tertinggal ≤5 dtk; `updateConfig` mengosongkan cache instance yang menangani |
| Race anti-spam chat (cek lalu insert, tidak atomik penuh) | Dampak kecil; bila perlu tambah advisory lock |
| JWT stateless: logout tidak mencabut token | Umur 1 hari + cek DB tiap request; rotasi `JWT_SECRET` untuk cabut massal |
| Neon scale-to-zero (kebangkitan ±0,5–2 dtk) | Normal; polling berikutnya pulih |
| Hasil `money_log` tumbuh | Hanya checkpoint save per 5 menit + aksi; buat job arsip manual bila perlu |
| Pemain banned tidak bisa banding (login ditolak) | Sama seperti sebelumnya. Layar BANNED lama tidak pernah muncul karena client keluar otomatis |

## Anti-cheat: batas yang jujur (poin 49)
**Berhasil dicegah** (server): menyunting uang/stok lewat satu request (HMAC + nonce + seq + batas pemasukan + stok dihitung server); replay save; lonjakan uang; mesin lebih dari kepemilikan; klaim mail ganda; gacha/pinjol/trade/beli-jual dimanipulasi (semua dihitung server, harga dari katalog server); menimpa wipe/ban; spam chat/laporan; brute force login.

**Masih bisa ditembus**: (1) Cheater yang mengendalikan tab bisa menandatangani data apa pun (kunci ada di memori) — HMAC hanya menaikkan usaha; (2) pemasukan **di bawah batas** tetap lolos: cheater bisa menaikkan penghasilan sampai batas teoretis (termasuk F&B dan bucket kasir), jadi percepatan "sehalus" ini tidak terdeteksi; (3) client-only: jam, sewa, kasir, F&B — kepercayaan ada di batas, bukan pada kebenaran; (4) bot yang memainkan game secara sah; (5) multi-akun dan trade antar akun sendiri (money laundering); (6) obfuscation hanya memperlambat; DevTools/hook dapat dilepas; (7) reputasi hanya dibatasi laju kasar.

**Penguatan berikutnya**: hitung penghasilan di server dari sesi sewa yang dimulai/selesai (event sourcing) alih-alih menerima saldo; batas harian pemasukan dan batas transfer trade (cooldown akun baru); simpan harga beli per unit; deteksi pola (penghasilan selalu tepat di batas); CAPTCHA/Turnstile di register; batasi akun per IP; alert ke staf untuk skor tinggi; lacak `device`/fingerprint ringan; audit berkala `money_log`.

## Hal yang belum saya verifikasi
Tidak ada akses jaringan di lingkungan ini, jadi `npm install`, build Vite, JSX (hanya cek jumlah kurung vs file asli), obfuscator, dan query terhadap Neon **belum dijalankan**. Yang sudah diuji: sintaks semua file `.js` (`node --check`) dan 6 uji logika murni (HMAC client↔server, batas pemasukan, inventori, event, validasi) via `npm test`. Jalankan `vercel dev` dengan Neon branch `dev` dan lakukan uji manual: register → login → beli PS → pasang → tunggu save → trade antar dua akun → klaim mail.
