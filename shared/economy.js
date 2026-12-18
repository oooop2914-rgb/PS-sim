// Fungsi murni (tanpa I/O) yang dipakai server DAN client supaya rumusnya tidak berbeda.
import { PS, PS_TYPES, FB_MAX_PRICE, ROLE_DISCOUNT } from './catalog.js';

export const TICKS_PER_SEC = 2;          // game loop client: setInterval 500 ms
export const SPEED_SLACK = 1.3;          // toleransi jitter timer
export const FB_CAP_PER_SLOT_PER_TICK = FB_MAX_PRICE * 0.03; // ~2x ekspektasi (peluang 1.5%/tick)
export const CASHIER_BUCKET_MAX = 1000000;                   // payout maksimum 1 shift minimarket
export const CASHIER_REFILL_PER_SEC = CASHIER_BUCKET_MAX / 150; // 1 shift = 300 tick = 150 detik nyata
export const MAX_ELAPSED_SEC = 3600;

export function clampInt(v, min, max, fallback = 0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function effectiveDiscount(role, configDiscount) {
  return Math.max(Number(configDiscount) || 0, ROLE_DISCOUNT[role] || 0);
}

export function discountedPrice(price, discountPct) {
  const d = clampInt(discountPct, 0, 100);
  return Math.floor((price * (100 - d)) / 100);
}

/** Batas pemasukan maksimum per detik dari aset PS (belum termasuk bucket kasir). */
export function maxIncomePerSec({ installed = {}, employees = {}, boost = 1, fbUnlocked = false }) {
  const b = Math.max(1, Math.min(10, Number(boost) || 1));
  const kasir = employees && employees.kasir ? 1.1 : 1;
  let perTick = 0;
  for (const t of PS_TYPES) {
    const n = clampInt(installed[t], 0, 1000);
    if (!n) continue;
    const special = t === 'sultan' || t === 'vip' ? 3 : 1; // tamu spesial x3
    perTick += n * (PS[t].rentPrice / 60) * b * special * kasir;
    if (fbUnlocked) perTick += n * FB_CAP_PER_SLOT_PER_TICK;
  }
  return perTick * TICKS_PER_SEC * SPEED_SLACK;
}

/** Gabungan terbesar dua set instalasi (jaga-jaga pemain baru memasang mesin di antara dua save). */
export function maxInstalled(a = {}, b = {}) {
  const out = {};
  for (const t of PS_TYPES) out[t] = Math.max(clampInt(a[t], 0, 1000), clampInt(b[t], 0, 1000));
  return out;
}

/**
 * Evaluasi kenaikan uang. gain = uangBaru - uangDB.
 * Kenaikan di atas psCap harus "dibayar" dari bucket kasir (isi ulang tiap detik, max 1 shift).
 */
export function evaluateGain({ gain, psCap, bucket, elapsedSec }) {
  const refilled = Math.min(CASHIER_BUCKET_MAX, Math.max(0, bucket) + CASHIER_REFILL_PER_SEC * elapsedSec);
  const excess = Math.max(0, gain - psCap);
  if (excess > refilled) return { ok: false, excess, allowed: psCap + refilled, bucket: refilled };
  return { ok: true, excess, allowed: psCap + refilled, bucket: Math.floor(refilled - excess) };
}

export function totalsByClass(inventory = {}, installed = {}) {
  return {
    jadul: clampInt(inventory.jadul, 0, 1e9) + clampInt(installed.jadul, 0, 1e9),
    reguler: clampInt(inventory.reguler, 0, 1e9) + clampInt(installed.reguler, 0, 1e9),
    mantap: clampInt(inventory.mantap, 0, 1e9) + clampInt(installed.mantap, 0, 1e9),
    sultan: clampInt(inventory.sultan, 0, 1e9) + clampInt(installed.sultan, 0, 1e9) + clampInt(installed.vip, 0, 1e9),
  };
}

/** Cek instalasi dalam kapasitas gedung dan tidak melebihi kepemilikan. */
export function deriveInventory(totals, installed) {
  const inv = {
    jadul: totals.jadul - installed.jadul,
    reguler: totals.reguler - installed.reguler,
    mantap: totals.mantap - installed.mantap,
    sultan: totals.sultan - installed.sultan - installed.vip,
  };
  const ok = Object.values(inv).every((v) => v >= 0);
  return { ok, inventory: inv };
}
