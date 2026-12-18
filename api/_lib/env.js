// Validasi env LAZY (dipanggil di dalam handler, bukan saat import).
// Pesan ke client selalu generik. Nama variabel hanya muncul di log server, tidak pernah nilainya.
export class EnvError extends Error {}

const PLACEHOLDER = /(ganti|changeme|example|secret|password|xxxx|placeholder)/i;

function strongSecret(v) {
  if (typeof v !== 'string' || v.length < 32) return false; // openssl rand -hex 32 => 64 karakter
  if (new Set(v).size < 10) return false;                    // tolak "aaaa...", "1234..."
  if (PLACEHOLDER.test(v)) return false;
  return true;
}

function parseExpiry(v) {
  const m = /^(\d+)(m|h|d)$/.exec(String(v || '1d').trim());
  if (!m) return 86400;
  const secs = Number(m[1]) * { m: 60, h: 3600, d: 86400 }[m[2]];
  return Math.min(86400, Math.max(300, secs)); // 5 menit .. 1 hari
}

let cached = null;
export function getEnv() {
  if (cached) return cached;
  const bad = [];
  const DATABASE_URL = process.env.DATABASE_URL || '';
  const JWT_SECRET = process.env.JWT_SECRET || '';
  const ADMIN_SECRET = process.env.ADMIN_SECRET || '';

  if (!/^postgres(ql)?:\/\//.test(DATABASE_URL) || !/sslmode=require/.test(DATABASE_URL)) bad.push('DATABASE_URL');
  if (!strongSecret(JWT_SECRET)) bad.push('JWT_SECRET');
  if (!strongSecret(ADMIN_SECRET) || ADMIN_SECRET === JWT_SECRET) bad.push('ADMIN_SECRET');

  if (bad.length) {
    console.error('[env] konfigurasi tidak valid:', bad.join(', ')); // hanya nama, bukan nilai
    throw new EnvError('env');
  }
  cached = { DATABASE_URL, JWT_SECRET, ADMIN_SECRET, JWT_EXPIRES_SEC: parseExpiry(process.env.JWT_EXPIRES_IN) };
  return cached;
}
