import { randomInt } from 'node:crypto';
import { getSql } from './_lib/db.js';
import { route, send, readJson, HttpError } from './_lib/http.js';
import { authenticate, assertRoles } from './_lib/auth.js';
import { getPlayer, commitPlayer, shapeProfile, assertActive, assertNotLimited, dayStartWIB } from './_lib/player.js';
import { loadConfigAndEvents, invalidateConfigCache } from './_lib/events.js';
import { sanitizeText, isValidRole, STAFF_ROLES, CONFIG_KEY_MAP, CHAT_MAX_LEN, REPORT_MAX_LEN, MAX_STR } from './_lib/validate.js';
import { checkAchievements, announce } from './_lib/game.js';
import { INV_TYPES, PS, BUILDINGS, UNLOCKS, ROLE_DAILY_BONUS, SELL_RATIO, PINJOL_MAX, GACHA_TABLE } from '../shared/catalog.js';
import { clampInt, discountedPrice, effectiveDiscount } from '../shared/economy.js';

const ITEM_LABEL = { jadul: 'PS Jadul', reguler: 'PS Reguler', mantap: 'PS Mantap', sultan: 'PS Sultan' };
const MAX_MONEY_TRANSFER = 1e12;
const MAX_ITEM_TRANSFER = 1000;
const MAX_STOCK = 10000;
const EVENT_DEFAULT_MIN = 60;

const bad = (msg = 'Input tidak valid.') => new HttpError(400, msg);
function int(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) throw bad();
  return n;
}
const isAdmin = (row) => row.role === 'admin'; // admin main tanpa biaya (sama seperti client lama)

/** Commit aksi pemain + achievement server-side. Konflik versi -> 409 (client mengambil ulang profil). */
async function commitAction(ctx, next, reason, logMode = true) {
  const money = next.money ?? ctx.row.money;
  const { achieved, messages } = checkAchievements(ctx.row, money);
  const saved = await commitPlayer(ctx.sql, ctx.row, { ...next, achieved }, { reason, now: ctx.now, log: logMode });
  if (!saved) {
    const fresh = await getPlayer(ctx.sql, ctx.row.id);
    throw new HttpError(409, 'Data berubah di server. Coba lagi.', { stale: true, profile: shapeProfile(fresh, ctx.now) });
  }
  await announce(ctx.sql, messages, ctx.now);
  return saved;
}
const reply = (ctx, saved, extra = {}) => ({ ok: true, profile: shapeProfile(saved, ctx.now), ...extra });

async function loadTarget(ctx, id) {
  if (typeof id !== 'string' || id.length < 1 || id.length > 100) throw bad();
  const t = await getPlayer(ctx.sql, id);
  if (!t) throw new HttpError(404, 'Player tidak ditemukan!');
  return t;
}

// ---------------------------------------------------------------- aksi ringan (tanpa flush save)
async function sendChat(ctx) {
  const text = sanitizeText(ctx.payload.text, CHAT_MAX_LEN);
  if (!text) throw bad('Pesan kosong.');
  const { sql, row, now } = ctx;
  // Anti-spam di DB: tolak jika chat terakhir user < 1 detik lalu.
  const r = await sql`
    INSERT INTO global_chat (uid, sender, role, text, timestamp)
    SELECT ${row.id}::varchar, ${row.username}::varchar, ${row.role}::varchar, ${text}::text, ${now}::bigint
    WHERE NOT EXISTS (SELECT 1 FROM global_chat WHERE uid = ${row.id} AND timestamp > ${now - 1000})
    RETURNING id`;
  if (!r.length) throw new HttpError(429, 'Terlalu cepat, tunggu sebentar.');
  if (Math.random() < 0.01) await sql`DELETE FROM global_chat WHERE timestamp < ${now - 7 * 86400000}`;
  return { ok: true };
}

async function sendReport(ctx) {
  const type = ctx.payload.type === 'appeal' ? 'appeal' : 'bug';
  const text = sanitizeText(ctx.payload.text, REPORT_MAX_LEN);
  if (!text) throw bad('Laporan kosong.');
  const { sql, row, now } = ctx;
  const r = await sql`
    INSERT INTO reports (uid, sender, type, text, timestamp)
    SELECT ${row.id}::varchar, ${row.username}::varchar, ${type}::varchar, ${text}::text, ${now}::bigint
    WHERE NOT EXISTS (SELECT 1 FROM reports WHERE uid = ${row.id} AND timestamp > ${now - 10000})
    RETURNING id`;
  if (!r.length) throw new HttpError(429, 'Terlalu cepat, tunggu sebentar.');
  return { ok: true };
}

async function readMail(ctx) {
  // uid dari JWT/DB, bukan dari body.
  await ctx.sql`UPDATE mail SET read_status = true WHERE receiver_uid = ${ctx.row.id} AND read_status = false`;
  return { ok: true };
}

// ---------------------------------------------------------------- mail & klaim
async function claimMail(ctx) {
  const mailId = String(ctx.payload.mailId ?? '');
  if (!/^\d{1,18}$/.test(mailId)) throw bad();
  const { sql, row, now } = ctx;
  // Atomik: klaim mail + tambah aset + log, satu statement. Klaim ganda dicegah WHERE is_claimed = false.
  const r = await sql`
    WITH c AS (
      UPDATE mail SET is_claimed = true, read_status = true
      WHERE id = ${mailId}::bigint AND receiver_uid = ${row.id} AND has_attachment AND is_claimed = false
        AND EXISTS (SELECT 1 FROM players WHERE id = ${row.id} AND NOT is_banned)
      RETURNING attachment_type AS t, attachment_amount AS a
    ), u AS (
      UPDATE players p SET
        money = CASE WHEN c.t = 'money' THEN LEAST(p.money + c.a, 1000000000000000) ELSE p.money END,
        inventory = CASE WHEN c.t IN ('jadul','reguler','mantap','sultan')
                         THEN jsonb_set(p.inventory, ARRAY[c.t::text], to_jsonb(COALESCE((p.inventory->>(c.t::text))::bigint, 0) + c.a))
                         ELSE p.inventory END,
        version = p.version + 1
      FROM c WHERE p.id = ${row.id}
      RETURNING c.t AS t, c.a AS a, p.money AS money, (p.inventory->>(c.t::text))::bigint AS inv_after
    ), lg AS (
      INSERT INTO money_log (uid, asset, delta, reason, balance_before, balance_after, ts)
      SELECT ${row.id}::varchar, u.t, u.a, 'mail_claim',
             CASE WHEN u.t = 'money' THEN u.money - u.a ELSE COALESCE(u.inv_after, u.a) - u.a END,
             CASE WHEN u.t = 'money' THEN u.money ELSE COALESCE(u.inv_after, u.a) END,
             ${now}::bigint
      FROM u
    )
    SELECT t, a FROM u`;
  if (!r.length) throw new HttpError(400, 'Hadiah tidak ditemukan atau sudah diklaim.');
  const fresh = await getPlayer(sql, row.id);
  const { achieved, messages } = checkAchievements(fresh, fresh.money);
  if (messages.length) {
    await sql`UPDATE players SET achieved = ${JSON.stringify(achieved)}::jsonb WHERE id = ${row.id}`;
    await announce(sql, messages, now);
    fresh.achieved = achieved;
  }
  return { ok: true, profile: shapeProfile(fresh, now), claimed: { type: r[0].t, amount: Number(r[0].a) } };
}

async function claimDaily(ctx) {
  const bonus = ROLE_DAILY_BONUS[ctx.row.role] || 0;
  if (!bonus) throw bad('Pangkat Anda tidak mendapat gaji harian.');
  if (ctx.row.last_daily_claim >= dayStartWIB(ctx.now)) throw bad('Sudah klaim hari ini!');
  const saved = await commitAction(ctx, { money: ctx.row.money + bonus, last_daily_claim: ctx.now }, 'daily_claim');
  return reply(ctx, saved, { bonus });
}

// ---------------------------------------------------------------- ekonomi pemain
function priceFor(ctx, basePrice) {
  return discountedPrice(basePrice, effectiveDiscount(ctx.row.role, ctx.cfg.discount));
}

async function buyPS(ctx) {
  const type = ctx.payload.type;
  if (!INV_TYPES.includes(type)) throw bad();
  const price = isAdmin(ctx.row) ? 0 : priceFor(ctx, PS[type].price);
  if (ctx.row.money < price) throw bad('Uang kurang!');
  if (ctx.row.inventory[type] >= MAX_STOCK) throw bad('Gudang penuh.');
  const saved = await commitAction(ctx, {
    money: ctx.row.money - price,
    inventory: { ...ctx.row.inventory, [type]: ctx.row.inventory[type] + 1 },
  }, 'buy_ps');
  return reply(ctx, saved);
}

async function sellPS(ctx) {
  const type = ctx.payload.type;
  if (!INV_TYPES.includes(type)) throw bad();
  if (ctx.row.inventory[type] <= 0) throw bad('Stok kosong.');
  // Refund dihitung dari harga setelah diskon yang berlaku sekarang. Mencegah beli murah (diskon pangkat)
  // lalu jual 70% harga penuh. Admin tidak menerima uang (seperti sebelumnya).
  const refund = isAdmin(ctx.row) ? 0 : Math.floor(priceFor(ctx, PS[type].price) * SELL_RATIO);
  const saved = await commitAction(ctx, {
    money: ctx.row.money + refund,
    inventory: { ...ctx.row.inventory, [type]: ctx.row.inventory[type] - 1 },
  }, 'sell_ps');
  return reply(ctx, saved, { refund });
}

async function upgradeBuilding(ctx) {
  const { row } = ctx;
  const next = BUILDINGS[row.building_lvl + 1];
  if (!next) throw bad('Gedung sudah level maksimum.');
  const price = isAdmin(row) ? 0 : next.price;
  if (row.money < price) throw bad('Uang tidak cukup untuk Upgrade!');
  const inventory = { ...row.inventory };
  for (const t of Object.keys(row.installed_ps)) inventory[t === 'vip' ? 'sultan' : t] += row.installed_ps[t];
  const saved = await commitAction(ctx, {
    money: row.money - price,
    building_lvl: row.building_lvl + 1,
    installed_ps: { jadul: 0, reguler: 0, mantap: 0, sultan: 0, vip: 0 },
    inventory,
  }, 'upgrade_building');
  return reply(ctx, saved);
}

async function buyUnlock(ctx) {
  const kind = ctx.payload.kind;
  if (!Object.prototype.hasOwnProperty.call(UNLOCKS, kind)) throw bad();
  const col = UNLOCKS[kind].column;
  if (ctx.row[col]) throw bad('Sudah dibeli.');
  const price = isAdmin(ctx.row) ? 0 : priceFor(ctx, UNLOCKS[kind].price);
  if (ctx.row.money < price) throw bad('Uang kurang');
  const saved = await commitAction(ctx, { money: ctx.row.money - price, [col]: true }, `buy_unlock_${kind}`);
  return reply(ctx, saved);
}

async function gacha(ctx) {
  const { sql, row, now } = ctx;
  const bet = int(ctx.payload.bet, 1, 1e12);
  if (!isAdmin(row) && row.money < bet) throw bad('Uang tidak cukup.');
  const recent = await sql`SELECT 1 FROM money_log WHERE uid = ${row.id} AND reason = 'gacha' AND ts > ${now - 1000} LIMIT 1`;
  if (recent.length) throw new HttpError(429, 'Terlalu cepat, tunggu sebentar.');
  // RNG dan hasil di SERVER (CSPRNG).
  const roll = randomInt(0, 1000000) / 1000000;
  const multiplier = GACHA_TABLE.find(([limit]) => roll < limit)[1];
  const win = Math.floor(bet * multiplier);
  const money = isAdmin(row) ? row.money : row.money - bet + win;
  const saved = await commitAction(ctx, { money }, 'gacha');
  return reply(ctx, saved, { result: { multiplier, win, bet } });
}

async function pinjolBorrow(ctx) {
  const amt = int(ctx.payload.amount, 1, PINJOL_MAX);
  if (ctx.row.debt > 0) throw bad('Lunasi hutang Anda sebelumnya terlebih dahulu!');
  const rate = clampInt(ctx.cfg.pinjol_interest, 0, 100, 20); // bunga dari config SERVER
  const debt = amt + Math.floor((amt * rate) / 100);
  const saved = await commitAction(ctx, { money: ctx.row.money + amt, debt }, 'pinjol_borrow');
  return reply(ctx, saved, { amount: amt, debt });
}

async function pinjolPay(ctx) {
  const amt = int(ctx.payload.amount, 1, 1e15);
  if (amt > ctx.row.debt) throw bad('Nominal yang dimasukkan melebihi total hutang Anda!');
  if (ctx.row.money < amt) throw bad('Saldo Anda tidak cukup untuk membayar nominal ini!');
  const saved = await commitAction(ctx, { money: ctx.row.money - amt, debt: ctx.row.debt - amt }, 'pinjol_pay');
  return reply(ctx, saved);
}

async function trade(ctx) {
  const { sql, row, now, payload } = ctx;
  const type = payload.type;
  const isMoney = type === 'money';
  if (!isMoney && !INV_TYPES.includes(type)) throw bad();
  const amt = int(payload.amount, 1, isMoney ? MAX_MONEY_TRANSFER : MAX_ITEM_TRANSFER);
  const target = await loadTarget(ctx, payload.targetId);
  if (target.id === row.id) throw bad('Tidak bisa trade ke diri sendiri!');
  if (target.is_banned) throw bad('Player tidak ditemukan!');
  const recent = await sql`SELECT 1 FROM money_log WHERE uid = ${row.id} AND reason = 'trade' AND ts > ${now - 1000} LIMIT 1`;
  if (recent.length) throw new HttpError(429, 'Terlalu cepat, tunggu sebentar.');

  const title = 'Trade Diterima!';
  const body = `${row.username} mengirimkan Anda ${amt} ${isMoney ? 'Saldo' : 'Unit Mesin ' + ITEM_LABEL[type]}.`;

  if (isAdmin(row)) { // admin trade gratis, seperti perilaku lama
    await sql`INSERT INTO mail (receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp)
              VALUES (${target.id}, ${title}, ${body}, 'trade', true, ${type}, ${amt}, false, false, ${now})`;
    return { ok: true, profile: shapeProfile(row, now) };
  }

  // Atomik: debit pengirim + mail penerima + log dalam SATU statement.
  let r;
  if (isMoney) {
    r = await sql`
      WITH d AS (
        UPDATE players SET money = money - ${amt}, version = version + 1
        WHERE id = ${row.id} AND version = ${row.version} AND money >= ${amt} AND NOT is_banned
          AND EXISTS (SELECT 1 FROM players WHERE id = ${target.id} AND NOT is_banned)
        RETURNING money
      ), m AS (
        INSERT INTO mail (receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp)
        SELECT ${target.id}::varchar, ${title}::varchar, ${body}::text, 'trade', true, 'money', ${amt}::bigint, false, false, ${now}::bigint FROM d
      ), lg AS (
        INSERT INTO money_log (uid, asset, delta, reason, balance_before, balance_after, ts)
        SELECT ${row.id}::varchar, 'money', -${amt}::bigint, 'trade', d.money + ${amt}::bigint, d.money, ${now}::bigint FROM d
      )
      SELECT money FROM d`;
  } else {
    r = await sql`
      WITH d AS (
        UPDATE players SET inventory = jsonb_set(inventory, ARRAY[${type}::text], to_jsonb((inventory->>(${type}::text))::bigint - ${amt})), version = version + 1
        WHERE id = ${row.id} AND version = ${row.version} AND NOT is_banned
          AND COALESCE((inventory->>(${type}::text))::bigint, 0) >= ${amt}
          AND EXISTS (SELECT 1 FROM players WHERE id = ${target.id} AND NOT is_banned)
        RETURNING (inventory->>(${type}::text))::bigint AS inv_after
      ), m AS (
        INSERT INTO mail (receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp)
        SELECT ${target.id}::varchar, ${title}::varchar, ${body}::text, 'trade', true, ${type}::varchar, ${amt}::bigint, false, false, ${now}::bigint FROM d
      ), lg AS (
        INSERT INTO money_log (uid, asset, delta, reason, balance_before, balance_after, ts)
        SELECT ${row.id}::varchar, ${type}::text, -${amt}::bigint, 'trade', d.inv_after + ${amt}::bigint, d.inv_after, ${now}::bigint FROM d
      )
      SELECT inv_after FROM d`;
  }
  if (!r.length) throw new HttpError(400, isMoney ? 'Saldo tidak cukup!' : `Gudang ${ITEM_LABEL[type]} tidak cukup!`);
  const fresh = await getPlayer(sql, row.id);
  return { ok: true, profile: shapeProfile(fresh, now) };
}

// ---------------------------------------------------------------- staf / admin
async function sendMail(ctx) { // kiriman admin
  const { sql, now, payload } = ctx;
  const type = payload.type;
  const isMoney = type === 'money';
  if (!isMoney && !INV_TYPES.includes(type)) throw bad();
  const amt = int(payload.amount, 1, isMoney ? MAX_MONEY_TRANSFER : MAX_ITEM_TRANSFER);
  const target = await loadTarget(ctx, payload.targetId);
  const msg = sanitizeText(payload.message, 200);
  await sql`INSERT INTO mail (receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp)
            VALUES (${target.id}, 'Hadiah dari Admin', ${('Admin Server mengirimkan hadiah. ' + msg).slice(0, MAX_STR.body)}, 'admin_gift', true, ${type}, ${amt}, false, false, ${now})`;
  return { ok: true };
}

async function setPlayerMoney(ctx, targetId, money, reason) {
  const { sql, now } = ctx;
  const r = await sql`
    WITH old AS (SELECT money FROM players WHERE id = ${targetId} FOR UPDATE),
    upd AS (UPDATE players SET money = ${money}, valid_money = ${money}, version = version + 1 WHERE id = ${targetId} RETURNING id),
    lg AS (
      INSERT INTO money_log (uid, asset, delta, reason, balance_before, balance_after, ts)
      SELECT ${targetId}::varchar, 'money', ${money}::bigint - old.money, ${reason}::text, old.money, ${money}::bigint, ${now}::bigint FROM old, upd
    )
    SELECT id FROM upd`;
  if (!r.length) throw new HttpError(404, 'Player tidak ditemukan!');
}

async function adminAction(ctx) {
  const { sql, row, payload, now } = ctx;
  const type = payload.type;
  const target = await loadTarget(ctx, payload.targetId);
  const actorIsAdmin = row.role === 'admin';
  if (target.id === row.id && type !== 'clearFlags') throw bad('Tidak bisa pada akun sendiri.');
  if (['admin', 'moderator'].includes(target.role) && !actorIsAdmin) throw new HttpError(403, 'Akses ditolak.');
  if (target.role === 'admin' && type !== 'clearFlags') throw new HttpError(403, 'Akses ditolak.');

  switch (type) {
    case 'setRole': {
      if (!actorIsAdmin) throw new HttpError(403, 'Akses ditolak.');
      if (!isValidRole(payload.role)) throw bad('Pangkat tidak valid.');
      await sql`UPDATE players SET role = ${payload.role}, version = version + 1 WHERE id = ${target.id}`;
      break;
    }
    case 'wipeMoney': {
      if (!actorIsAdmin) throw new HttpError(403, 'Akses ditolak.');
      await setPlayerMoney(ctx, target.id, 0, `admin_wipe:${row.username}`.slice(0, 50));
      break;
    }
    case 'toggleBan': {
      const status = payload.status === true;
      await sql`UPDATE players SET is_banned = ${status}, version = version + 1 WHERE id = ${target.id}`;
      break;
    }
    case 'resetBalance': { // kembalikan ke nilai terakhir yang valid
      await setPlayerMoney(ctx, target.id, target.valid_money, `admin_reset:${row.username}`.slice(0, 50));
      break;
    }
    case 'clearFlags': {
      await sql.transaction([
        sql`UPDATE players SET cheat_score = 0, shadow_limited = false WHERE id = ${target.id}`,
        sql`UPDATE cheat_flags SET reviewed = true WHERE uid = ${target.id}`,
      ]);
      break;
    }
    default: throw bad('Aksi tidak dikenal.');
  }
  return { ok: true };
}

async function updateConfig(ctx) {
  const { sql, row, now, payload } = ctx;
  const keys = Object.keys(payload).filter((k) => Object.prototype.hasOwnProperty.call(CONFIG_KEY_MAP, k));
  if (!keys.length) throw bad();
  const dur = now + clampInt(payload.durationMin, 1, 1440, EVENT_DEFAULT_MIN) * 60000;

  for (const key of keys) {
    const val = payload[key];
    if (key === 'boost' || key === 'discount') {
      const v = key === 'boost' ? int(val, 1, 10) : int(val, 0, 90);
      const neutral = key === 'boost' ? 1 : 0;
      await sql`UPDATE events SET end_at = ${now} WHERE type = ${key} AND end_at > ${now}`;
      if (v !== neutral) {
        await sql`INSERT INTO events (type, title, payload, start_at, end_at, created_by, created_at)
                  VALUES (${key}, ${key === 'boost' ? 'Boost Pendapatan x' + v : 'Diskon ' + v + '%'}, ${JSON.stringify({ value: v })}::jsonb, ${now}, ${dur}, ${row.id}, ${now})`;
      }
    } else if (key === 'broadcast') {
      const text = sanitizeText(val, MAX_STR.broadcast);
      await sql`UPDATE events SET end_at = ${now} WHERE type = 'broadcast' AND end_at > ${now}`;
      if (text) {
        await sql`INSERT INTO events (type, title, payload, start_at, end_at, created_by, created_at)
                  VALUES ('broadcast', 'Siaran Admin', ${JSON.stringify({ text })}::jsonb, ${now}, ${now + 30 * 60000}, ${row.id}, ${now})`;
      }
    } else if (key === 'maintenance') {
      await sql`UPDATE global_config SET maintenance = ${val === true} WHERE id = 1`;
    } else if (key === 'dailyNews') {
      await sql`UPDATE global_config SET daily_news = ${sanitizeText(val, MAX_STR.news)} WHERE id = 1`;
    } else if (key === 'pinjolInterest') {
      await sql`UPDATE global_config SET pinjol_interest = ${int(val, 0, 100)} WHERE id = 1`;
    } else if (key === 'sysBroadcast') {
      const msg = sanitizeText(val && val.message, MAX_STR.broadcast);
      await sql`UPDATE global_config SET sys_broadcast_msg = ${msg || null}, sys_broadcast_time = ${now} WHERE id = 1`;
    }
  }
  invalidateConfigCache();
  return { ok: true };
}

async function deleteReport(ctx) {
  const id = String(ctx.payload.reportId ?? '');
  if (!/^\d{1,18}$/.test(id)) throw bad();
  await ctx.sql`DELETE FROM reports WHERE id = ${id}::bigint`;
  return { ok: true };
}

async function cheatOverview(ctx) {
  const uid = typeof ctx.payload.targetId === 'string' ? ctx.payload.targetId.slice(0, 100) : null;
  const [suspects, flags, logs] = await ctx.sql.transaction([
    ctx.sql`SELECT id, username, role, money, valid_money, cheat_score, shadow_limited, is_banned
            FROM players WHERE cheat_score > 0 OR shadow_limited ORDER BY cheat_score DESC LIMIT 50`,
    ctx.sql`SELECT id, uid, kind, detail, score, ts, reviewed FROM cheat_flags
            WHERE (${uid}::text IS NULL OR uid = ${uid}) ORDER BY ts DESC LIMIT 100`,
    ctx.sql`SELECT id, uid, asset, delta, reason, balance_before, balance_after, ts FROM money_log
            WHERE ${uid}::text IS NOT NULL AND uid = ${uid} ORDER BY ts DESC LIMIT 100`,
  ]);
  const num = (o, ks) => { for (const k of ks) o[k] = Number(o[k]); return o; };
  return {
    ok: true,
    suspects: suspects.map((s) => num({ ...s }, ['money', 'valid_money'])),
    flags: flags.map((f) => num({ ...f, id: String(f.id) }, ['ts'])),
    moneyLog: logs.map((l) => num({ ...l, id: String(l.id) }, ['delta', 'balance_before', 'balance_after', 'ts'])),
  };
}

const STAFF = STAFF_ROLES;
const ADMIN = ['admin'];
// roles: JWT DAN DB harus termasuk daftar. game: ditolak saat maintenance untuk 'user'. limited: ditahan saat shadow-limit.
const HANDLERS = {
  sendChat:        { run: sendChat },
  sendReport:      { run: sendReport },
  readMail:        { run: readMail },
  claimMail:       { run: claimMail, game: true, limited: true },
  claimDaily:      { run: claimDaily, game: true },
  buyPS:           { run: buyPS, game: true },
  sellPS:          { run: sellPS, game: true },
  upgradeBuilding: { run: upgradeBuilding, game: true },
  buyUnlock:       { run: buyUnlock, game: true },
  gacha:           { run: gacha, game: true, limited: true },
  pinjolBorrow:    { run: pinjolBorrow, game: true, limited: true },
  pinjolPay:       { run: pinjolPay, game: true },
  trade:           { run: trade, game: true, limited: true },
  sendMail:        { run: sendMail, roles: ADMIN },
  updateConfig:    { run: updateConfig, roles: ADMIN },
  adminAction:     { run: adminAction, roles: STAFF },
  deleteReport:    { run: deleteReport, roles: STAFF },
  cheatOverview:   { run: cheatOverview, roles: STAFF },
};

export default route(['POST'], async (req, res) => {
  const sql = getSql();
  const now = Date.now();
  const claims = authenticate(req);
  const body = await readJson(req, 8 * 1024);
  const name = typeof body.action === 'string' ? body.action : '';
  const def = Object.prototype.hasOwnProperty.call(HANDLERS, name) ? HANDLERS[name] : null;
  if (!def) throw new HttpError(404, 'Aksi tidak dikenal.');

  const row = await getPlayer(sql, claims.id);
  assertActive(row);
  if (def.roles) assertRoles(claims, row, def.roles); // cek role dari JWT DAN dari DB
  if (def.limited) assertNotLimited(row);

  const conf = await loadConfigAndEvents(sql, now); // cache memori ~5 detik
  if (def.game && row.role === 'user' && conf.globalConfig.maintenance) throw new HttpError(503, 'Server sedang maintenance.');
  const payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {};

  // cfg.discount = diskon efektif (config dasar + event aktif); pinjol_interest dari kolom config.
  const out = await def.run({ sql, now, claims, row, payload, cfg: { ...conf.cfg, discount: conf.globalConfig.discount } });
  send(res, 200, out);
});
