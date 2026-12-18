-- =====================================================================
-- Skema PS Simulator untuk NeonDB (PostgreSQL). IDEMPOTENT: aman dijalankan berulang.
-- Jalankan sebagai role OWNER di Neon Console > SQL Editor (BUKAN role aplikasi).
-- Setelah itu jalankan 002_app_role.sql.
-- =====================================================================

CREATE TABLE IF NOT EXISTS players (
  id               VARCHAR(100) PRIMARY KEY,
  username         VARCHAR(50)  UNIQUE NOT NULL,
  password         VARCHAR(255) NOT NULL,
  role             VARCHAR(20)  NOT NULL DEFAULT 'user',
  money            BIGINT       NOT NULL DEFAULT 1800000,
  reputation       INT          NOT NULL DEFAULT 100,
  debt             BIGINT       NOT NULL DEFAULT 0,
  inventory        JSONB,
  installed_ps     JSONB,
  hired_employees  JSONB,
  building_lvl     INT          NOT NULL DEFAULT 0,
  shop_name        VARCHAR(50)  NOT NULL DEFAULT 'Juragan PS',
  fb_unlocked      BOOLEAN      NOT NULL DEFAULT false,
  fan_unlocked     BOOLEAN      NOT NULL DEFAULT false,
  ac_unlocked      BOOLEAN      NOT NULL DEFAULT false,
  is_banned        BOOLEAN      NOT NULL DEFAULT false,
  last_daily_claim BIGINT       NOT NULL DEFAULT 0,
  achieved         JSONB,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Kolom baru (optimistic concurrency + anti-cheat). Aman bila tabel lama sudah ada.
ALTER TABLE players ADD COLUMN IF NOT EXISTS version            INT     NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS save_seq           BIGINT  NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS last_save_at       BIGINT  NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS income_bucket      BIGINT  NOT NULL DEFAULT 1000000;
ALTER TABLE players ADD COLUMN IF NOT EXISTS valid_money        BIGINT  NOT NULL DEFAULT 1800000;
ALTER TABLE players ADD COLUMN IF NOT EXISTS last_checkpoint_at BIGINT  NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS cheat_score        INT     NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS shadow_limited     BOOLEAN NOT NULL DEFAULT false;

-- JSON -> JSONB bila tabel lama masih JSON.
DO $$
DECLARE c text;
BEGIN
  FOREACH c IN ARRAY ARRAY['inventory','installed_ps','hired_employees','achieved'] LOOP
    IF (SELECT data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'players' AND column_name = c) = 'json' THEN
      EXECUTE format('ALTER TABLE players ALTER COLUMN %I TYPE jsonb USING %I::jsonb', c, c);
    END IF;
  END LOOP;
END $$;

-- Batas nilai di level DB (lapis terakhir bila ada bug aplikasi).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'players_limits_chk') THEN
    ALTER TABLE players ADD CONSTRAINT players_limits_chk CHECK (
      money BETWEEN 0 AND 1000000000000000 AND debt BETWEEN 0 AND 1000000000000000
      AND reputation BETWEEN 0 AND 100 AND building_lvl BETWEEN 0 AND 4
      AND role IN ('user','manajer','direktur','ceo','moderator','admin'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS global_chat (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uid       VARCHAR(100),
  sender    VARCHAR(50),
  role      VARCHAR(20),
  text      TEXT,
  timestamp BIGINT
);

CREATE TABLE IF NOT EXISTS global_config (
  id                 INT PRIMARY KEY DEFAULT 1,
  boost              INT DEFAULT 1,
  discount           INT DEFAULT 0,
  maintenance        BOOLEAN DEFAULT false,
  broadcast          TEXT,
  daily_news         TEXT,
  pinjol_interest    INT DEFAULT 20,
  sys_broadcast_msg  TEXT,
  sys_broadcast_time BIGINT,
  CONSTRAINT global_config_single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS reports (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uid       VARCHAR(100),
  sender    VARCHAR(50),
  type      VARCHAR(20),
  text      TEXT,
  timestamp BIGINT
);

CREATE TABLE IF NOT EXISTS mail (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receiver_uid      VARCHAR(100) NOT NULL,
  title             VARCHAR(100),
  body              TEXT,
  type              VARCHAR(50),
  has_attachment    BOOLEAN DEFAULT false,
  attachment_type   VARCHAR(50),
  attachment_amount BIGINT DEFAULT 0,
  is_claimed        BOOLEAN DEFAULT false,
  read_status       BOOLEAN DEFAULT false,
  timestamp         BIGINT
);

-- Event (boost, diskon, siaran). Event aktif dihitung server dari waktu sekarang, tanpa cron.
CREATE TABLE IF NOT EXISTS events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type       VARCHAR(30) NOT NULL,
  title      VARCHAR(100),
  payload    JSONB NOT NULL DEFAULT '{}'::jsonb,
  start_at   BIGINT NOT NULL,
  end_at     BIGINT NOT NULL,
  created_by VARCHAR(100),
  created_at BIGINT NOT NULL
);

-- Percobaan login/register/bootstrap untuk rate limit. Kolom ip berisi HMAC, bukan IP mentah.
CREATE TABLE IF NOT EXISTS auth_attempts (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind     VARCHAR(20) NOT NULL,
  username VARCHAR(50),
  ip       VARCHAR(64),
  success  BOOLEAN NOT NULL DEFAULT false,
  ts       BIGINT NOT NULL
);

-- Audit perubahan uang/stok. Role aplikasi hanya boleh SELECT + INSERT (tidak bisa ubah/hapus riwayat).
CREATE TABLE IF NOT EXISTS money_log (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uid            VARCHAR(100) NOT NULL,
  asset          VARCHAR(20)  NOT NULL DEFAULT 'money',
  delta          BIGINT NOT NULL,
  reason         VARCHAR(60) NOT NULL,
  balance_before BIGINT NOT NULL,
  balance_after  BIGINT NOT NULL,
  ts             BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS cheat_flags (
  id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  uid      VARCHAR(100) NOT NULL,
  kind     VARCHAR(40) NOT NULL,
  detail   JSONB NOT NULL DEFAULT '{}'::jsonb,
  score    INT NOT NULL DEFAULT 0,
  ts       BIGINT NOT NULL,
  reviewed BOOLEAN NOT NULL DEFAULT false
);

-- Nonce /api/save (cegah replay). Dibersihkan berkala oleh aplikasi.
CREATE TABLE IF NOT EXISTS save_nonces (
  uid   VARCHAR(100) NOT NULL,
  nonce VARCHAR(64)  NOT NULL,
  ts    BIGINT NOT NULL,
  PRIMARY KEY (uid, nonce)
);

INSERT INTO global_config (id, boost, discount, pinjol_interest) VALUES (1, 1, 0, 20) ON CONFLICT (id) DO NOTHING;

-- Index untuk query polling & anti-cheat
CREATE INDEX IF NOT EXISTS idx_players_role        ON players (role);
CREATE INDEX IF NOT EXISTS idx_players_created     ON players (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_players_suspect     ON players (cheat_score DESC) WHERE cheat_score > 0 OR shadow_limited;
CREATE INDEX IF NOT EXISTS idx_chat_timestamp      ON global_chat (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_chat_uid_ts         ON global_chat (uid, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_mail_receiver_ts    ON mail (receiver_uid, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_mail_unread         ON mail (receiver_uid) WHERE read_status = false;
CREATE INDEX IF NOT EXISTS idx_reports_ts          ON reports (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_reports_uid_ts      ON reports (uid, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_window       ON events (start_at, end_at);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_user  ON auth_attempts (kind, username, ip, ts DESC);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ip    ON auth_attempts (kind, ip, ts DESC);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_ts    ON auth_attempts (ts);
CREATE INDEX IF NOT EXISTS idx_money_log_uid_ts    ON money_log (uid, ts DESC);
CREATE INDEX IF NOT EXISTS idx_money_log_reason    ON money_log (uid, reason, ts DESC);
CREATE INDEX IF NOT EXISTS idx_cheat_flags_uid_ts  ON cheat_flags (uid, ts DESC);
CREATE INDEX IF NOT EXISTS idx_cheat_flags_ts      ON cheat_flags (ts DESC);
CREATE INDEX IF NOT EXISTS idx_save_nonces_ts      ON save_nonces (ts);
