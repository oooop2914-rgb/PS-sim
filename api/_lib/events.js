import { clampInt } from '../../shared/economy.js';

const TTL_MS = 5000;
let cache = { at: 0, cfg: null, events: [] };

export function invalidateConfigCache() { cache = { at: 0, cfg: null, events: [] }; }

/** Konfigurasi global + event aktif, di-cache di memori function beberapa detik. */
export async function loadConfigAndEvents(sql, now) {
  if (!cache.cfg || now - cache.at >= TTL_MS || now < cache.at) {
    const [cfgRows, evRows] = await sql.transaction([
      sql`SELECT boost, discount, maintenance, broadcast, daily_news, pinjol_interest, sys_broadcast_msg, sys_broadcast_time
          FROM global_config WHERE id = 1 LIMIT 1`,
      sql`SELECT id, type, title, payload, start_at, end_at
          FROM events WHERE start_at <= ${now} AND end_at > ${now}
          ORDER BY start_at DESC LIMIT 20`,
    ]);
    cache = { at: now, cfg: cfgRows[0] || {}, events: evRows };
  }
  const events = cache.events.filter((e) => Number(e.start_at) <= now && Number(e.end_at) > now);
  return { cfg: cache.cfg, events, globalConfig: buildGlobalConfig(cache.cfg, events) };
}

/** Event aktif menimpa nilai dasar global_config (kolom lama tetap dipakai sebagai nilai dasar). */
export function buildGlobalConfig(cfg, events) {
  let boost = clampInt(cfg.boost, 1, 10, 1);
  let discount = clampInt(cfg.discount, 0, 90, 0);
  let broadcast = cfg.broadcast || '';
  let broadcastSet = false;
  for (const e of events) {
    const p = typeof e.payload === 'string' ? safeParse(e.payload) : e.payload || {};
    if (e.type === 'boost') boost = Math.max(boost, clampInt(p.value, 1, 10, 1));
    else if (e.type === 'discount') discount = Math.max(discount, clampInt(p.value, 0, 90, 0));
    else if (e.type === 'broadcast' && !broadcastSet && p.text) { broadcast = String(p.text); broadcastSet = true; }
  }
  return {
    boost,
    discount,
    maintenance: !!cfg.maintenance,
    broadcast,
    dailyNews: cfg.daily_news || '',
    pinjolInterest: cfg.pinjol_interest ?? 20,
    sysBroadcast: cfg.sys_broadcast_msg ? { message: cfg.sys_broadcast_msg, time: Number(cfg.sys_broadcast_time) || 0 } : null,
  };
}

function safeParse(s) { try { return JSON.parse(s); } catch { return {}; } }

export function publicEvents(events) {
  return events.map((e) => ({ id: String(e.id), type: e.type, title: e.title, end_at: Number(e.end_at) }));
}
