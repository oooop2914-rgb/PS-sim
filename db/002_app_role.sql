-- =====================================================================
-- Role Postgres khusus aplikasi dengan hak MINIMUM. Jalankan sebagai OWNER, SETELAH 001_schema.sql.
-- 1) GANTI password di bawah dengan hasil `openssl rand -hex 24` (jangan commit file yang sudah diisi).
-- 2) Neon Console > Connection Details: pilih role ps_app + pooled connection -> itu DATABASE_URL di Vercel.
-- Role owner TIDAK dipakai di Vercel; hanya untuk migrasi manual.
-- =====================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ps_app') THEN
    CREATE ROLE ps_app WITH LOGIN PASSWORD '<<GANTI_PASSWORD_ACAK_PANJANG>>'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION;
  END IF;
END $$;

-- Tidak boleh DDL
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ps_app;
REVOKE CREATE ON SCHEMA public FROM ps_app;

-- Cabut semua lalu beri per tabel (least privilege)
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ps_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON players, global_chat, mail, reports TO ps_app;
GRANT SELECT, UPDATE                 ON global_config TO ps_app;            -- satu baris, tanpa INSERT/DELETE
GRANT SELECT, INSERT, UPDATE         ON events TO ps_app;                   -- UPDATE untuk mengakhiri event
GRANT SELECT, INSERT, DELETE         ON auth_attempts, save_nonces TO ps_app;
GRANT SELECT, INSERT                 ON money_log TO ps_app;                -- riwayat tidak bisa diubah/dihapus
GRANT SELECT, INSERT, UPDATE         ON cheat_flags TO ps_app;              -- UPDATE untuk tanda "reviewed"

-- Sequence untuk kolom IDENTITY
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ps_app;

-- Batasi query liar / koneksi
ALTER ROLE ps_app SET statement_timeout = '8s';
ALTER ROLE ps_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE ps_app CONNECTION LIMIT 50;

-- Catatan: bila nanti menambah tabel baru, beri GRANT eksplisit seperti di atas (tidak ada default privilege).
