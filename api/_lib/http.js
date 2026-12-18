import { createHmac, timingSafeEqual, createHash } from 'node:crypto';
import { EnvError, getEnv } from './env.js';

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

/** Baca body JSON dengan batas ukuran. Tidak memakai req.body bawaan. */
export async function readJson(req, maxBytes = 32 * 1024) {
  const type = String(req.headers['content-type'] || '');
  if (!type.toLowerCase().startsWith('application/json')) throw new HttpError(415, 'Format permintaan tidak didukung.');
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > maxBytes) throw new HttpError(413, 'Permintaan terlalu besar.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Permintaan terlalu besar.');
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bentuk');
    return parsed;
  } catch {
    throw new HttpError(400, 'Data permintaan tidak valid.');
  }
}

/** Pertahanan berlapis di atas SameSite=Strict: tolak permintaan lintas-origin. */
export function assertSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw new HttpError(403, 'Akses ditolak.');
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { throw new HttpError(403, 'Akses ditolak.'); }
    if (host !== req.headers.host) throw new HttpError(403, 'Akses ditolak.');
  }
}

export function clientIp(req) {
  const h = req.headers;
  const raw = h['x-vercel-forwarded-for'] || h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || 'unknown';
  return String(raw).trim().slice(0, 64);
}

/** IP tidak disimpan mentah: HMAC dengan JWT_SECRET, cukup untuk menghitung percobaan. */
export function ipFingerprint(req) {
  return createHmac('sha256', getEnv().JWT_SECRET).update('ip:' + clientIp(req)).digest('hex').slice(0, 32);
}

/** Perbandingan waktu-konstan; di-hash dulu supaya panjang tidak bocor dan tidak melempar error. */
export function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

/** Pembungkus handler: method, same-origin, error generik berbahasa Indonesia, tanpa stack trace. */
export function route(methods, fn) {
  return async function handler(req, res) {
    try {
      if (!methods.includes(req.method)) {
        res.setHeader('Allow', methods.join(', '));
        throw new HttpError(405, 'Metode tidak diizinkan.');
      }
      if (req.method !== 'GET') assertSameOrigin(req);
      await fn(req, res);
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.message, ...err.extra });
      if (err instanceof EnvError) return send(res, 500, { error: 'Terjadi kesalahan pada server.' });
      // Jangan log body/token/password/stack. Cukup jenis kesalahan.
      console.error('[error]', req.url?.split('?')[0], err?.name, err?.code || '');
      return send(res, 500, { error: 'Terjadi kesalahan pada server.' });
    }
  };
}
