import { createHmac, timingSafeEqual } from 'node:crypto';
import { getSql } from './_lib/db.js';
import { route, send, readJson, HttpError } from './_lib/http.js';
import { authenticate, sessionKey } from './_lib/auth.js';
import { getPlayer, commitPlayer, shapeProfile, assertActive, ownedTotals } from './_lib/player.js';
import { addFlag, FLAG_SCORES, CLIENT_FLAG_KINDS } from './_lib/cheat.js';
import { loadConfigAndEvents } from './_lib/events.js';
import { pickCounts, sanitizeText, MAX_STR, STAFF_ROLES } from './_lib/validate.js';
import { sanitizeEmployees, slotsFor, checkAchievements, announce } from './_lib/game.js';
import { PS_TYPES } from '../shared/catalog.js';
import { clampInt, maxIncomePerSec, maxInstalled, evaluateGain, deriveInventory, MAX_ELAPSED_SEC } from '../shared/economy.js';

const CHECKPOINT_EVERY_MS = 5 * 60 * 1000;
const NONCE_RE = /^[A-Za-z0-9_-]{8,64}$/;

function verifySignature(key, seq, nonce, payload, sig) {
  if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/.test(sig)) return false;
  const expected = createHmac('sha256', key).update(`${seq}.${nonce}.${payload}`).digest();
  return timingSafeEqual(expected, Buffer.from(sig, 'hex'));
}

/**
 * POST /api/save  body: { payload: "<json string>", seq, nonce, sig }
 * Client hanya boleh mengirim: money, reputation, installedPS, hiredEmployees, shopName (+ flags).
 * Stok mesin, level gedung, hutang, unlock, achievement TIDAK diterima dari sini.
 */
export default route(['POST'], async (req, res) => {
  const sql = getSql();
  const now = Date.now();
  const claims = authenticate(req);
  const body = await readJson(req, 16 * 1024);

  const row = await getPlayer(sql, claims.id);
  assertActive(row);
  const fresh = () => shapeProfile(row, now);

  const seq = Number(body.seq);
  const nonce = String(body.nonce ?? '');
  const payloadStr = typeof body.payload === 'string' ? body.payload : '';
  if (!Number.isSafeInteger(seq) || seq <= 0 || !NONCE_RE.test(nonce) || !payloadStr || payloadStr.length > 8 * 1024) {
    throw new HttpError(400, 'Data tidak valid.');
  }

  // 1) HMAC. Kunci sesi hanya menaikkan tingkat kesulitan; keputusan ada di langkah berikutnya.
  if (!verifySignature(sessionKey(claims.jti), seq, nonce, payloadStr, body.sig)) {
    await addFlag(sql, row.id, 'hmac_invalid', {}, now);
    throw new HttpError(400, 'Data tidak valid.');
  }

  // 2) Nomor urut harus naik, nonce tidak boleh dipakai ulang.
  if (seq <= row.save_seq) {
    await addFlag(sql, row.id, 'seq_regress', { seq, last: row.save_seq }, now);
    throw new HttpError(409, 'Data usang. Memuat ulang.', { stale: true, profile: fresh() });
  }
  const used = await sql`INSERT INTO save_nonces (uid, nonce, ts) VALUES (${row.id}, ${nonce}, ${now})
                         ON CONFLICT DO NOTHING RETURNING nonce`;
  if (!used.length) {
    await addFlag(sql, row.id, 'nonce_replay', {}, now);
    throw new HttpError(409, 'Data usang. Memuat ulang.', { stale: true, profile: fresh() });
  }
  if (Math.random() < 0.02) await sql`DELETE FROM save_nonces WHERE ts < ${now - 3600 * 1000}`;

  let p;
  try { p = JSON.parse(payloadStr); } catch { throw new HttpError(400, 'Data tidak valid.'); }
  if (!p || typeof p !== 'object') throw new HttpError(400, 'Data tidak valid.');

  // 3) Optimistic concurrency: versi client harus sama dengan DB. Beda = server mengubah data pemain
  //    (wipe/ban/aksi di tab lain) -> client wajib memakai profil dari server.
  if (clampInt(p.version, -1, 1e9, -1) !== row.version) {
    throw new HttpError(409, 'Data berubah di server. Memuat ulang.', { stale: true, profile: fresh() });
  }

  // 4) Flag dari client: nilai kecil, maksimal 5 per save, jenis dibatasi daftar putih.
  let flagged = false;
  const clientFlags = Array.isArray(p.flags) ? p.flags.slice(0, 5) : [];
  for (const f of clientFlags) {
    if (f && CLIENT_FLAG_KINDS.includes(f.kind)) {
      await addFlag(sql, row.id, f.kind, { c: sanitizeText(JSON.stringify(f.detail ?? {}), 300) }, now);
      if (FLAG_SCORES[f.kind] > 0) flagged = true;
    }
  }

  // 5) Validasi struktur aset. Stok dihitung server dari total kepemilikan - yang terpasang.
  const installed = pickCounts(p.installedPS, PS_TYPES, 200);
  const slots = slotsFor(row.building_lvl);
  if (PS_TYPES.some((t) => installed[t] > slots[t])) {
    throw new HttpError(409, 'Data berubah di server. Memuat ulang.', { stale: true, profile: fresh() });
  }
  const derived = deriveInventory(ownedTotals(row), installed);
  if (!derived.ok) {
    await addFlag(sql, row.id, 'inventory_inflation', { installed }, now);
    throw new HttpError(409, 'Data tidak sesuai server. Memuat ulang.', { stale: true, profile: fresh() });
  }
  const employees = sanitizeEmployees(p.hiredEmployees);
  const shopName = sanitizeText(p.shopName, MAX_STR.shop) || row.shop_name;

  // 6) Batas pemasukan dari waktu sejak save terakhir + aset di DB + boost aktif.
  const elapsed = Math.min(MAX_ELAPSED_SEC, Math.max(0, (now - row.last_save_at) / 1000));
  const { globalConfig } = await loadConfigAndEvents(sql, now);
  const psCap = maxIncomePerSec({
    installed: maxInstalled(row.installed_ps, installed),
    employees: { kasir: row.hired_employees.kasir || employees.kasir },
    boost: globalConfig.boost,
    fbUnlocked: row.fb_unlocked,
  }) * elapsed + 100;

  let money = clampInt(p.money, 0, 1e15, row.money);
  const gain = money - row.money;
  const isStaff = STAFF_ROLES.includes(row.role);
  let bucket = row.income_bucket;

  if (row.shadow_limited && !isStaff && gain > 0) {
    money = row.money; // shadow-limit: kenaikan uang diabaikan diam-diam
  } else {
    const ev = evaluateGain({ gain, psCap, bucket: row.income_bucket, elapsedSec: elapsed });
    if (!ev.ok) {
      const kind = gain > 20 * ev.allowed + 1000000 ? 'impossible_money' : 'money_spike';
      await addFlag(sql, row.id, kind, { gain, allowed: Math.floor(ev.allowed), elapsed: Math.floor(elapsed) }, now);
      throw new HttpError(409, 'Perubahan saldo tidak valid. Memuat ulang.', { rejected: true, profile: fresh() });
    }
    bucket = ev.bucket;
  }

  let reputation = clampInt(p.reputation, 0, 100, row.reputation);
  const repCap = 20 + 6 * elapsed;
  if (reputation - row.reputation > repCap) {
    await addFlag(sql, row.id, 'client_rep_guard', { from: row.reputation, to: reputation }, now, 5);
    reputation = clampInt(row.reputation + repCap, 0, 100);
    flagged = true;
  }

  const { achieved, messages } = checkAchievements(row, money);
  const checkpoint = now - row.last_checkpoint_at >= CHECKPOINT_EVERY_MS;
  const saved = await commitPlayer(sql, row, {
    money, reputation, shop_name: shopName,
    installed_ps: installed, inventory: derived.inventory, hired_employees: employees,
    achieved,
    save_seq: seq, last_save_at: now, income_bucket: bucket,
    valid_money: flagged ? row.valid_money : money, // "nilai terakhir yang valid" untuk reset staf
    last_checkpoint_at: checkpoint ? now : row.last_checkpoint_at,
  }, { reason: 'save_checkpoint', now, log: checkpoint ? 'money' : false });

  if (!saved) throw new HttpError(409, 'Data berubah di server. Memuat ulang.', { stale: true, profile: shapeProfile(await getPlayer(sql, row.id), now) });
  await announce(sql, messages, now);
  send(res, 200, { ok: true, version: saved.version, save_seq: seq, money: saved.money, reputation: saved.reputation, achieved });
});
