# SECURITY.md — PS Simulator / Juragan PS

## Daftar env (hanya di Vercel > Settings > Environment Variables)
| Variabel | Isi | Catatan |
|---|---|---|
| `DATABASE_URL` | Neon **pooled** string (host `-pooler`) untuk role `ps_app`, `?sslmode=require` | Bukan role owner. Tandai **Sensitive**. |
| `JWT_SECRET` | 32+ byte acak | Tolak otomatis bila pendek/lemah (500 generik). Sensitive. |
| `JWT_EXPIRES_IN` | `1d` (maks 1 hari) | Nilai lebih besar dipaksa ke 1 hari. |
| `ADMIN_SECRET` | 32+ byte acak, **beda** dari JWT_SECRET | Hanya untuk membuat admin pertama. Sensitive. |

Aturan: jangan pernah memakai awalan `VITE_` untuk secret (semua `VITE_*` masuk bundle browser). Tidak ada secret di repo, `vercel.json`, atau folder `src/`/`shared/` (kedua folder ini ikut ke browser).

## Membuat secret
```bash
openssl rand -hex 32   # JWT_SECRET
openssl rand -hex 32   # ADMIN_SECRET (nilai berbeda)
openssl rand -hex 24   # password role Postgres ps_app
```
Vercel menandai variabel **Sensitive** tidak tersedia untuk environment Development; untuk lokal pakai `.env.local` (di-ignore git) dengan branch Neon `dev`.

## Rotasi
1. **JWT_SECRET**: ganti di Vercel, redeploy. Efek: semua sesi berakhir (pemain login ulang). Ini juga satu-satunya cara "mencabut" token curian sebelum 1 hari, karena JWT stateless.
2. **Password ps_app**: `ALTER ROLE ps_app PASSWORD '...';` di Neon (sebagai owner), update `DATABASE_URL`, redeploy.
3. **ADMIN_SECRET**: ganti di Vercel, redeploy. Endpoint hanya berfungsi bila belum ada admin.
4. Setelah rotasi, hapus nilai lama dari riwayat chat/terminal Anda.

## Yang HARUS dirotasi dari proyek lama (sudah bocor)
- Password admin **ryo / binz / ftrbl** pernah tertulis di `src/app.jsx` (terkirim ke setiap browser). Anggap bocor; di sistem baru password admin tidak ada di kode, ganti password akun-akun itu dan gunakan password baru.
- **Kunci Firebase** di `src/firebase.js` (AIza…): hapus/regenerasi di Firebase Console, dan bersihkan riwayat git bila repo pernah publik/dibagikan.
- **IP VPS** di `vercel.json` lama: tutup port 5000 di VPS / matikan server lama.

## Checklist sebelum deploy
- [ ] `001_schema.sql` dan `002_app_role.sql` dijalankan sebagai owner; `DATABASE_URL` memakai role `ps_app` (cek: `SELECT current_user;`).
- [ ] Env diisi untuk Production dan Preview, dengan branch/database Neon berbeda; Sensitive aktif.
- [ ] `.env`/`.env.*` tidak ter-commit (`git ls-files | grep env`).
- [ ] `git grep -nE "AIza|postgres(ql)?://|VITE_"` bersih (selain `.env.example`).
- [ ] `npm install` dijalankan, `package-lock.json` baru di-commit, `npm test` lulus, `npm run build` sukses.
- [ ] Header keamanan terlihat di respons (`curl -I`), game tetap tampil (CSP ketat).
- [ ] Admin pertama dibuat, lalu `ADMIN_SECRET` tidak dibagikan.
- [ ] Password akun admin lama diganti; Firebase key dicabut.
- [ ] Log Vercel tidak berisi token/password/body (server hanya mencatat jenis error).

## Model ancaman singkat
- Token sesi: cookie `HttpOnly; Secure; SameSite=Strict` (JS tidak bisa membaca). Tambahan: tolak `Sec-Fetch-Site` lintas-origin dan `Origin` berbeda.
- Rate limit login/register di tabel `auth_attempts` (5 gagal/15 menit per username+IP, 30 per IP; 5 register/jam per IP). IP disimpan sebagai HMAC, bukan mentah.
- Role dicek dari JWT **dan** DB di aksi admin; ban dicek dari DB di setiap request.
- Role Postgres `ps_app`: tanpa DDL, `money_log` hanya SELECT+INSERT (riwayat tidak bisa diubah aplikasi).
