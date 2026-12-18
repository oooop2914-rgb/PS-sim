import { clampInt } from '../../shared/economy.js';

export const VALID_ROLES = ['user', 'manajer', 'direktur', 'ceo', 'moderator', 'admin'];
export const STAFF_ROLES = ['admin', 'moderator'];

export const LIMITS = {
  money: { min: 0, max: 1e15 },
  debt: { min: 0, max: 1e15 },
  reputation: { min: 0, max: 100 }, // game selalu meng-clamp ke 100
  building_lvl: { min: 0, max: 4 },
};

// Kolom yang boleh diubah oleh /api/save (client). Sisanya HANYA lewat /api/action.
export const SAVE_COLUMNS = ['money', 'reputation', 'shop_name', 'installed_ps', 'inventory', 'hired_employees'];

// Nama field frontend -> kolom global_config
export const CONFIG_KEY_MAP = {
  boost: 'boost',
  discount: 'discount',
  maintenance: 'maintenance',
  broadcast: 'broadcast',
  dailyNews: 'daily_news',
  pinjolInterest: 'pinjol_interest',
  sysBroadcast: 'sys_broadcast_msg',
};

export const DEFAULT_INVENTORY = { jadul: 0, reguler: 0, mantap: 0, sultan: 0 };
export const DEFAULT_INSTALLED_PS = { jadul: 0, reguler: 0, mantap: 0, sultan: 0, vip: 0 };
export const DEFAULT_EMPLOYEES = { operator: null, cook: null, teknisi: null, marketing: null, kasir: null, vip_manager: null, janitor: null };
export const DEFAULT_ACHIEVED = { m5: false, m10: false, m100: false };

export const CHAT_MAX_LEN = 500;
export const REPORT_MAX_LEN = 1000;
export const MAX_STR = { title: 100, body: 500, shop: 50, news: 1000, broadcast: 300 };

export function clampField(name, value, fallback = 0) {
  const lim = LIMITS[name];
  return clampInt(value, lim.min, lim.max, fallback);
}

export function parseJsonField(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function sanitizeText(text, maxLen = CHAT_MAX_LEN) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').slice(0, maxLen).trim();
}

export function sanitizeUsername(v) {
  return String(v ?? '').trim().toLowerCase();
}

/** Ambil hanya kunci yang dikenal, nilai integer non-negatif. */
export function pickCounts(obj, keys, max = 1000) {
  const out = {};
  for (const k of keys) out[k] = clampInt(obj && obj[k], 0, max);
  return out;
}

export function isValidRole(r) {
  return typeof r === 'string' && VALID_ROLES.includes(r);
}
