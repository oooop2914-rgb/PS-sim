import { getSql } from './_lib/db.js';
import { getEnv } from './_lib/env.js';
import { route, send, readJson, HttpError, ipFingerprint, safeEqual } from './_lib/http.js';
import { signSession, setSessionCookie, clearSessionCookie, authenticate, sessionKey, hashPassword, verifyPassword } from './_lib/auth.js';
import { sanitizeUsername, DEFAULT_INVENTORY, DEFAULT_INSTALLED_PS, DEFAULT_EMPLOYEES, DEFAULT_ACHIEVED } from './_lib/validate.js';
import { getPlayer, shapeProfile, shapeMail, assertActive } from './_lib/player.js';
import { loadConfigAndEvents, publicEvents } from './_lib/events.js';
import { publicCatalog } from '../shared/catalog.js';
import { randomUUID } from 'node:crypto';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS_PER_USER_IP = 5;
const MAX_FAILS_PER_IP = 30;
const MAX_REGISTER_PER_IP_HOUR = 5;
const GENERIC_LOGIN_ERROR = 'Username atau password salah!';

async function recordAttempt(sql, kind, username, ip, success, now) {
  await sql`INSERT INTO auth_attempts (kind, username, ip, success, ts) VALUES (${kind}, ${username}, ${ip}, ${success}, ${now})`;
  if (Math.random() < 0.02) await sql`DELETE FROM auth_attempts WHERE ts < ${now - 24 * 3600 * 1000}`;
}

async function fullSessionPayload(sql, row, jti, now) {
  const [mailRows, cfg] = await Promise.all([
    sql`SELECT id, receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp
        FROM mail WHERE receiver_uid = ${row.id} ORDER BY timestamp DESC LIMIT 50`,
    loadConfigAndEvents(sql, now),
  ]);
  const user = shapeProfile(row, now);
  user.mail = mailRows.map(shapeMail);
  return {
    user,
    catalog: publicCatalog(),
    globalConfig: cfg.globalConfig,
    events: publicEvents(cfg.events),
    sessionKey: sessionKey(jti), // hanya di memori client; dipakai menandatangani /api/save
    serverTime: now,
  };
}

async function register(req, res) {
  const sql = getSql();
  const now = Date.now();
  const body = await readJson(req, 4 * 1024);
  const username = sanitizeUsername(body.username);
  const password = String(body.password ?? '');
  const ip = ipFingerprint(req);

  // Role TIDAK pernah diambil dari body. Selalu 'user'.
  if (username.length < 3 || username.length > 50) throw new HttpError(400, 'Username harus 3-50 karakter.');
  if (!/^[a-z0-9_.-]+$/.test(username)) throw new HttpError(400, 'Username hanya boleh huruf, angka, _ . dan -');
  if (password.length < 6 || password.length > 200) throw new HttpError(400, 'Password harus 6-200 karakter.');

  const [{ n }] = await sql`SELECT count(*)::int AS n FROM auth_attempts WHERE kind = 'register' AND ip = ${ip} AND ts > ${now - 3600 * 1000}`;
  if (n >= MAX_REGISTER_PER_IP_HOUR) throw new HttpError(429, 'Terlalu banyak pendaftaran. Coba lagi nanti.');
  await recordAttempt(sql, 'register', username, ip, true, now);

  const id = randomUUID();
  const hashed = await hashPassword(password);
  const rows = await sql`
    INSERT INTO players (id, username, password, role, inventory, installed_ps, hired_employees, achieved, last_save_at)
    VALUES (${id}, ${username}, ${hashed}, 'user',
            ${JSON.stringify(DEFAULT_INVENTORY)}::jsonb, ${JSON.stringify(DEFAULT_INSTALLED_PS)}::jsonb,
            ${JSON.stringify(DEFAULT_EMPLOYEES)}::jsonb, ${JSON.stringify(DEFAULT_ACHIEVED)}::jsonb, ${now})
    ON CONFLICT (username) DO NOTHING
    RETURNING id`;
  if (!rows.length) throw new HttpError(400, 'Username sudah dipakai!');

  const row = await getPlayer(sql, id);
  const session = signSession(row);
  setSessionCookie(res, session.token, session.maxAge);
  send(res, 200, await fullSessionPayload(sql, row, session.jti, now));
}

async function login(req, res) {
  const sql = getSql();
  const now = Date.now();
  const body = await readJson(req, 4 * 1024);
  const username = sanitizeUsername(body.username);
  const password = String(body.password ?? '');
  const ip = ipFingerprint(req);

  if (!username || !password) throw new HttpError(400, 'Username dan password wajib diisi.');
  if (username.length > 50 || password.length > 200) throw new HttpError(400, GENERIC_LOGIN_ERROR);

  const [c] = await sql`
    SELECT count(*) FILTER (WHERE username = ${username} AND ip = ${ip})::int AS by_user,
           count(*) FILTER (WHERE ip = ${ip})::int AS by_ip
    FROM auth_attempts WHERE kind = 'login' AND success = false AND ts > ${now - WINDOW_MS}`;
  if (c.by_user >= MAX_FAILS_PER_USER_IP || c.by_ip >= MAX_FAILS_PER_IP) {
    throw new HttpError(429, 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.');
  }

  const found = await sql`SELECT id, password, is_banned FROM players WHERE username = ${username} LIMIT 1`;
  const ok = await verifyPassword(password, found[0]?.password ?? null);
  if (!found.length || !ok) {
    await recordAttempt(sql, 'login', username, ip, false, now);
    throw new HttpError(400, GENERIC_LOGIN_ERROR); // pesan sama untuk "akun tidak ada" dan "password salah"
  }
  if (found[0].is_banned) throw new HttpError(403, 'Akun Anda telah dibanned.', { banned: true });

  await sql`DELETE FROM auth_attempts WHERE kind = 'login' AND username = ${username} AND ip = ${ip} AND success = false`;
  // Awal sesi: dasar waktu untuk batas pemasukan /api/save.
  await sql`UPDATE players SET last_save_at = ${now} WHERE id = ${found[0].id}`;

  const row = await getPlayer(sql, found[0].id);
  const session = signSession(row);
  setSessionCookie(res, session.token, session.maxAge);
  send(res, 200, await fullSessionPayload(sql, row, session.jti, now));
}

/** Pulihkan sesi dari cookie (pengganti localStorage). Juga profil on-demand lengkap. */
async function me(req, res) {
  const sql = getSql();
  const now = Date.now();
  const claims = authenticate(req);
  const row = await getPlayer(sql, claims.id);
  assertActive(row);

  let jti = claims.jti;
  if (row.role !== claims.role) { // role berubah di DB -> terbitkan ulang cookie
    const s = signSession(row);
    setSessionCookie(res, s.token, s.maxAge);
    jti = s.jti;
  }
  await sql`UPDATE players SET last_save_at = ${now} WHERE id = ${row.id}`;
  send(res, 200, await fullSessionPayload(sql, row, jti, now));
}

async function logout(req, res) {
  clearSessionCookie(res);
  send(res, 200, { ok: true });
}

/** Membuat admin pertama. Hanya berhasil bila belum ada admin, dan butuh ADMIN_SECRET. */
async function bootstrap(req, res) {
  const sql = getSql();
  const now = Date.now();
  const ip = ipFingerprint(req);
  const body = await readJson(req, 2 * 1024);
  const username = sanitizeUsername(body.username);

  const [{ n }] = await sql`SELECT count(*)::int AS n FROM auth_attempts WHERE kind = 'bootstrap' AND ip = ${ip} AND success = false AND ts > ${now - 3600 * 1000}`;
  if (n >= 3) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi nanti.');

  const given = String(req.headers['x-admin-secret'] || '');
  if (!given || !safeEqual(given, getEnv().ADMIN_SECRET)) {
    await recordAttempt(sql, 'bootstrap', username || '-', ip, false, now);
    throw new HttpError(403, 'Akses ditolak.');
  }
  const rows = await sql`
    UPDATE players SET role = 'admin'
    WHERE username = ${username} AND NOT EXISTS (SELECT 1 FROM players WHERE role = 'admin')
    RETURNING id`;
  if (!rows.length) throw new HttpError(403, 'Akses ditolak.');
  send(res, 200, { ok: true });
}

const ACTIONS = { register, login, logout, me, bootstrap };

export default route(['GET', 'POST'], async (req, res) => {
  const action = new URL(req.url, 'http://x').searchParams.get('action') || '';
  const fn = Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
  if (!fn) throw new HttpError(404, 'Tidak ditemukan.');
  if ((action === 'me') !== (req.method === 'GET')) throw new HttpError(405, 'Metode tidak diizinkan.');
  await fn(req, res);
});
