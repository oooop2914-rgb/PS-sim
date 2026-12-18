// Lapis anti-cheat di client. Ini PENGHALANG, bukan pengaman: keputusan akhir ada di server.
import { maxIncomePerSec, TICKS_PER_SEC } from '../../shared/economy.js';
import { FB_MAX_PRICE } from '../../shared/catalog.js';

/** Batas kenaikan uang yang masuk akal untuk SATU pemanggilan setMoney (satu tick atau satu aksi manual). */
export function maxGainPerCall({ installed, employees, boost, fbUnlocked, extra = 0 }) {
  const perTick = maxIncomePerSec({ installed, employees, boost, fbUnlocked }) / TICKS_PER_SEC;
  return perTick * 4 + FB_MAX_PRICE + extra;
}

export function totalOwned(inventory, installed) {
  const i = inventory || {}, s = installed || {};
  return (i.jadul | 0) + (i.reguler | 0) + (i.mantap | 0) + (i.sultan | 0) +
    (s.jadul | 0) + (s.reguler | 0) + (s.mantap | 0) + (s.sultan | 0) + (s.vip | 0);
}

/**
 * Anti-speedhack: bandingkan jumlah tick dengan waktu monotonic performance.now().
 * Return true bila tick ini boleh diproses. Tick berlebih diabaikan dan di-flag.
 */
export function createTickMeter(flag, tickMs = 500) {
  let start = performance.now();
  let ticks = 0;
  return {
    reset() { start = performance.now(); ticks = 0; },
    allow() {
      ticks += 1;
      const expected = (performance.now() - start) / tickMs;
      if (ticks > expected * 1.15 + 3) { ticks -= 1; flag('client_speed', { ticks, expected: Math.floor(expected) }); return false; }
      return true;
    },
  };
}

/** Deteksi lonjakan selisih jam perangkat vs jam server antar polling. Hanya flag. */
export function createClockWatch(flag) {
  let skew = null;
  return {
    update(serverTime, sentAt, receivedAt) {
      const s = serverTime - (sentAt + receivedAt) / 2;
      if (skew !== null && Math.abs(s - skew) > 5000) flag('client_clock', { jump: Math.round(s - skew) });
      skew = s;
    },
    serverNow: () => Date.now() + (skew || 0),
  };
}

/** Heuristik DevTools terbuka: HANYA dicatat (skor 0), tidak pernah memblokir pemain. */
export function watchDevtools(flag) {
  const id = setInterval(() => {
    const open = window.outerWidth - window.innerWidth > 200 || window.outerHeight - window.innerHeight > 260;
    if (open) flag('client_devtools', {});
  }, 5000);
  return () => clearInterval(id);
}

export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o)) deepFreeze(o[k]);
  }
  return o;
}
