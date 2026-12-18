import { importSessionKey, newNonce, signSave } from './signing.js';

export const API_URL = '/api';

/** fetch same-origin dengan cookie HttpOnly. Tidak ada token di JS / localStorage. */
export async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch { /* body kosong */ }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Penghubung client <-> server untuk data yang bisa berubah uang/stok.
 * - Semua save & aksi berat berjalan SERIAL lewat satu antrean (tidak ada request bertumpuk).
 * - Sebelum aksi yang mengubah uang/stok, state client di-flush lewat /api/save supaya server memvalidasi
 *   dengan saldo terbaru.
 * - Jawaban server (profil) selalu menang: onServerState() menimpa state lokal.
 */
export function createServerLink({ getSnapshot, onServerState, onSessionEnded }) {
  let key = null;
  let seq = 0;
  let version = 0;
  let chain = Promise.resolve();
  let flags = [];
  const lastFlagAt = {};

  const enqueue = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  function adopt(profile) {
    if (!profile) return;
    version = profile.version;
    seq = profile.save_seq;
    onServerState(profile);
  }

  function handleAuthFailure(res) {
    if (res.status === 401 || (res.status === 403 && res.data.banned)) { onSessionEnded(res.data); return true; }
    return false;
  }

  async function saveNow() {
    if (!key) return null;
    const snap = getSnapshot();
    const payload = JSON.stringify({ ...snap, version, flags: flags.splice(0, 5) });
    seq += 1;
    const nonce = newNonce();
    const sig = await signSave(key, seq, nonce, payload);
    const res = await request('/save', { method: 'POST', body: { payload, seq, nonce, sig } });
    if (res.ok) { version = res.data.version; seq = res.data.save_seq; return res; }
    if (handleAuthFailure(res)) return res;
    if (res.status === 409 && res.data.profile) adopt(res.data.profile); // basi / ditolak -> pakai data server
    return res;
  }

  return {
    async init(sessionKey, profile) {
      key = await importSessionKey(sessionKey);
      version = profile.version;
      seq = profile.save_seq;
    },
    getVersion: () => version,
    /** Server melaporkan versi lebih baru (pihak lain mengubah profil) -> ambil profil lengkap. */
    refreshIfBehind(serverVersion) {
      if (serverVersion <= version) return Promise.resolve();
      return enqueue(async () => {
        if (serverVersion <= version) return;
        const res = await request('/sync?full=1');
        if (res.ok && res.data.profile) adopt(res.data.profile);
        else handleAuthFailure(res);
      });
    },
    save: () => enqueue(saveNow),
    /** Aksi server-authoritative: flush save dulu, lalu kirim niat. */
    action: (action, payload = {}) =>
      enqueue(async () => {
        await saveNow();
        const res = await request('/action', { method: 'POST', body: { action, payload } });
        if (handleAuthFailure(res)) return res;
        if (res.data.profile) adopt(res.data.profile);
        else if (res.status === 409 && res.data.stale) { /* adopt sudah dilakukan server di profile */ }
        return res;
      }),
    /** Aksi ringan (chat, laporan, tandai mail): tidak mengubah uang, tanpa flush. */
    light: async (action, payload = {}) => {
      const res = await request('/action', { method: 'POST', body: { action, payload } });
      handleAuthFailure(res);
      return res;
    },
    flag(kind, detail = {}) {
      const now = Date.now();
      if (now - (lastFlagAt[kind] || 0) < 30000 || flags.length >= 20) return; // hindari banjir flag
      lastFlagAt[kind] = now;
      flags.push({ kind, detail });
    },
  };
}

/** Polling adaptif: jeda saat tab tersembunyi, 5 detik saat aktif, 20 detik saat idle, tanpa request bertumpuk. */
export function createPoller(tick, { active = 5000, idle = 20000, idleAfter = 60000 } = {}) {
  let timer = null;
  let running = false;
  let inflight = false;
  let lastActivity = Date.now();
  const bump = () => { lastActivity = Date.now(); };
  const events = ['pointerdown', 'keydown', 'touchstart'];

  const delay = () => (Date.now() - lastActivity > idleAfter ? idle : active);
  const schedule = () => {
    clearTimeout(timer);
    if (running && !document.hidden) timer = setTimeout(run, delay());
  };
  async function run() {
    if (inflight) { schedule(); return; }
    inflight = true;
    try { await tick(); } catch { /* jaringan putus: coba lagi di siklus berikutnya */ }
    finally { inflight = false; schedule(); }
  }
  const onVisibility = () => { if (document.hidden) clearTimeout(timer); else run(); };

  return {
    start() {
      running = true;
      events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
      document.addEventListener('visibilitychange', onVisibility);
      run();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, bump));
      document.removeEventListener('visibilitychange', onVisibility);
    },
    now: run,
  };
}
