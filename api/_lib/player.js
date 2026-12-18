import { clampInt, totalsByClass } from '../../shared/economy.js';
import { INV_TYPES } from '../../shared/catalog.js';
import { DEFAULT_INVENTORY, DEFAULT_INSTALLED_PS, DEFAULT_EMPLOYEES, DEFAULT_ACHIEVED, parseJsonField } from './validate.js';
import { HttpError } from './http.js';

export const DAY_MS = 86400000;
const WIB_OFFSET = 7 * 3600000;
export function dayStartWIB(now) {
  return Math.floor((now + WIB_OFFSET) / DAY_MS) * DAY_MS - WIB_OFFSET;
}

/** Query pemain (belum dieksekusi, bisa dipakai di sql.transaction). Tanpa kolom password. */
export function playerQuery(sql, id) {
  return sql`
    SELECT id, username, role, is_banned, money, reputation, debt, building_lvl, shop_name,
           fb_unlocked, fan_unlocked, ac_unlocked, inventory, installed_ps, hired_employees, achieved,
           last_daily_claim, version, save_seq, last_save_at, income_bucket, valid_money,
           last_checkpoint_at, cheat_score, shadow_limited
    FROM players WHERE id = ${id} LIMIT 1`;
}

export async function getPlayer(sql, id) {
  const rows = await playerQuery(sql, id);
  return rows.length ? normalizeRow(rows[0]) : null;
}

export function normalizeRow(r) {
  return {
    id: r.id,
    username: r.username,
    role: r.role,
    is_banned: !!r.is_banned,
    money: Number(r.money) || 0,
    reputation: Number(r.reputation) || 0,
    debt: Number(r.debt) || 0,
    building_lvl: Number(r.building_lvl) || 0,
    shop_name: r.shop_name || 'Juragan PS',
    fb_unlocked: !!r.fb_unlocked,
    fan_unlocked: !!r.fan_unlocked,
    ac_unlocked: !!r.ac_unlocked,
    inventory: { ...DEFAULT_INVENTORY, ...parseJsonField(r.inventory, {}) },
    installed_ps: { ...DEFAULT_INSTALLED_PS, ...parseJsonField(r.installed_ps, {}) },
    hired_employees: { ...DEFAULT_EMPLOYEES, ...parseJsonField(r.hired_employees, {}) },
    achieved: { ...DEFAULT_ACHIEVED, ...parseJsonField(r.achieved, {}) },
    last_daily_claim: Number(r.last_daily_claim) || 0,
    version: Number(r.version) || 0,
    save_seq: Number(r.save_seq) || 0,
    last_save_at: Number(r.last_save_at) || 0,
    income_bucket: Number(r.income_bucket) || 0,
    valid_money: Number(r.valid_money) || 0,
    last_checkpoint_at: Number(r.last_checkpoint_at) || 0,
    cheat_score: Number(r.cheat_score) || 0,
    shadow_limited: !!r.shadow_limited,
  };
}

/** Bentuk profil yang dikirim ke client. Tidak ada hash password dan tidak ada kolom internal anti-cheat. */
export function shapeProfile(row, now) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    money: row.money,
    reputation: row.reputation,
    debt: row.debt,
    building_lvl: row.building_lvl,
    shopName: row.shop_name,
    fb_unlocked: row.fb_unlocked,
    fan_unlocked: row.fan_unlocked,
    ac_unlocked: row.ac_unlocked,
    inventory: row.inventory,
    installed_ps: row.installed_ps,
    hired_employees: row.hired_employees,
    achieved: row.achieved,
    last_daily_claim: row.last_daily_claim,
    daily_start: dayStartWIB(now),
    version: row.version,
    save_seq: row.save_seq,
    shadow_limited: row.shadow_limited,
    is_banned: row.is_banned,
  };
}

export function assertActive(row) {
  if (!row) throw new HttpError(401, 'Sesi berakhir. Silakan login lagi.');
  if (row.is_banned) throw new HttpError(403, 'Akun Anda telah dibanned.', { banned: true });
}

export function assertNotLimited(row) {
  if (row.shadow_limited && !['admin', 'moderator'].includes(row.role)) {
    throw new HttpError(403, 'Aksi ini ditahan sementara. Hubungi staf jika menurut Anda ini keliru.');
  }
}

/**
 * Tulis perubahan pemain dengan optimistic concurrency (kolom version) dalam SATU statement.
 * Log money_log ikut atomik. Return versi baru, atau null jika row berubah / dibanned (konflik).
 * `next` hanya berisi kolom yang berubah; sisanya diambil dari row.
 */
export async function commitPlayer(sql, row, next, { reason, now, log = true }) {
  // log: true = uang + hutang + stok mesin, 'money' = hanya uang, false = tidak ada
  const n = { ...row, ...next };
  n.money = clampInt(n.money, 0, 1e15);
  n.debt = clampInt(n.debt, 0, 1e15);
  n.reputation = clampInt(n.reputation, 0, 100);
  n.building_lvl = clampInt(n.building_lvl, 0, 4);

  const logs = [];
  if (log) {
    if (n.money !== row.money) logs.push({ asset: 'money', delta: n.money - row.money, reason, bal_before: row.money, bal_after: n.money });
  }
  if (log === true) {
    if (n.debt !== row.debt) logs.push({ asset: 'debt', delta: n.debt - row.debt, reason, bal_before: row.debt, bal_after: n.debt });
    for (const t of INV_TYPES) {
      const a = row.inventory[t] || 0, b = n.inventory[t] || 0;
      if (a !== b) logs.push({ asset: t, delta: b - a, reason, bal_before: a, bal_after: b });
    }
  }

  const rows = await sql`
    WITH upd AS (
      UPDATE players SET
        money = ${n.money}, reputation = ${n.reputation}, debt = ${n.debt}, building_lvl = ${n.building_lvl},
        shop_name = ${n.shop_name},
        fb_unlocked = ${n.fb_unlocked}, fan_unlocked = ${n.fan_unlocked}, ac_unlocked = ${n.ac_unlocked},
        inventory = ${JSON.stringify(n.inventory)}::jsonb,
        installed_ps = ${JSON.stringify(n.installed_ps)}::jsonb,
        hired_employees = ${JSON.stringify(n.hired_employees)}::jsonb,
        achieved = ${JSON.stringify(n.achieved)}::jsonb,
        last_daily_claim = ${n.last_daily_claim},
        save_seq = ${n.save_seq}, last_save_at = ${n.last_save_at}, income_bucket = ${n.income_bucket},
        valid_money = ${n.valid_money}, last_checkpoint_at = ${n.last_checkpoint_at},
        version = version + 1
      WHERE id = ${row.id} AND version = ${row.version} AND NOT is_banned AND save_seq <= ${n.save_seq}
      RETURNING version
    ), lg AS (
      INSERT INTO money_log (uid, asset, delta, reason, balance_before, balance_after, ts)
      SELECT ${row.id}::varchar, x.asset, x.delta, x.reason, x.bal_before, x.bal_after, ${now}::bigint
      FROM jsonb_to_recordset(${JSON.stringify(logs)}::jsonb)
        AS x(asset text, delta bigint, reason text, bal_before bigint, bal_after bigint)
      WHERE EXISTS (SELECT 1 FROM upd)
    )
    SELECT version FROM upd`;
  if (!rows.length) return null;
  return { ...n, version: Number(rows[0].version) };
}

export function ownedTotals(row) {
  return totalsByClass(row.inventory, row.installed_ps);
}

export function shapeMail(r) {
  return {
    id: String(r.id),
    receiver_uid: r.receiver_uid,
    title: r.title,
    body: r.body,
    type: r.type,
    has_attachment: !!r.has_attachment,
    attachment_type: r.attachment_type,
    attachment_amount: Number(r.attachment_amount) || 0,
    is_claimed: !!r.is_claimed,
    read_status: !!r.read_status,
    timestamp: Number(r.timestamp) || 0,
  };
}
