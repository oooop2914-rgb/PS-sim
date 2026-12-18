import { EMPLOYEES, ACHIEVEMENTS, BUILDINGS } from '../../shared/catalog.js';
import { invalidateConfigCache } from './events.js';

/** Karyawan: hanya role yang dikenal; gaji/nama selalu dari katalog server, bukan dari client. */
export function sanitizeEmployees(obj) {
  const out = {};
  for (const role of Object.keys(EMPLOYEES)) out[role] = obj && obj[role] ? { ...EMPLOYEES[role] } : null;
  return out;
}

export function slotsFor(buildingLvl) {
  return BUILDINGS[Math.min(BUILDINGS.length - 1, Math.max(0, buildingLvl))].slots;
}

/** Achievement kekayaan dihitung SERVER. Admin tidak mendapat achievement (sama seperti client lama). */
export function checkAchievements(row, money) {
  const achieved = { ...row.achieved };
  const messages = [];
  if (row.role === 'admin') return { achieved, messages };
  if (money >= ACHIEVEMENTS.m5 && !achieved.m5) { achieved.m5 = true; messages.push(`🎉 LUAR BIASA! ${row.username} mencapai Rp 5 Juta!`); }
  if (money >= ACHIEVEMENTS.m10 && !achieved.m10) { achieved.m10 = true; messages.push(`🔥 GILA! ${row.username} menyentuh Rp 10 Juta!`); }
  if (money >= ACHIEVEMENTS.m100 && !achieved.m100) { achieved.m100 = true; messages.push(`👑 SULTAN SERVER! ${row.username} menembus Rp 100 JUTA!`); }
  return { achieved, messages };
}

export async function announce(sql, messages, now) {
  if (!messages.length) return;
  await sql`UPDATE global_config SET sys_broadcast_msg = ${messages[messages.length - 1]}, sys_broadcast_time = ${now} WHERE id = 1`;
  invalidateConfigCache();
}
