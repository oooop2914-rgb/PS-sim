import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { createHmac, randomUUID } from 'node:crypto';
import { getEnv } from './env.js';
import { HttpError } from './http.js';
import { isValidRole } from './validate.js';

const SECURE = process.env.VERCEL_ENV !== 'development'; // `vercel dev` berjalan di http://localhost
export const COOKIE_NAME = SECURE ? '__Host-jp_session' : 'jp_session';
export const BCRYPT_COST = 12;

export function signSession(user) {
  const { JWT_SECRET, JWT_EXPIRES_SEC } = getEnv();
  const jti = randomUUID();
  const token = jwt.sign({ u: user.username, r: user.role }, JWT_SECRET, {
    algorithm: 'HS256',
    subject: String(user.id),
    jwtid: jti,
    expiresIn: JWT_EXPIRES_SEC,
  });
  return { token, jti, maxAge: JWT_EXPIRES_SEC };
}

export function setSessionCookie(res, token, maxAge) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; Path=/; HttpOnly;${SECURE ? ' Secure;' : ''} SameSite=Strict; Max-Age=${maxAge}`);
}

export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly;${SECURE ? ' Secure;' : ''} SameSite=Strict; Max-Age=0`);
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Verifikasi JWT dari cookie. Return klaim, atau lempar 401. */
export function authenticate(req) {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) throw new HttpError(401, 'Silakan login terlebih dahulu.');
  try {
    const p = jwt.verify(token, getEnv().JWT_SECRET, { algorithms: ['HS256'] });
    if (!p.sub || !p.jti || !isValidRole(p.r)) throw new Error('klaim');
    return { id: String(p.sub), username: String(p.u || ''), role: p.r, jti: String(p.jti) };
  } catch {
    throw new HttpError(401, 'Sesi berakhir. Silakan login lagi.');
  }
}

/** Kunci HMAC /api/save, diturunkan dari jti. Server tidak perlu menyimpannya. */
export function sessionKey(jti) {
  return createHmac('sha256', getEnv().JWT_SECRET).update('save-key:' + jti).digest('hex');
}

export function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_COST);
}

let dummyHash = null;
/** Dipakai saat username tidak ada, supaya waktu respon sama dengan password salah. */
export async function verifyPassword(plain, hashOrNull) {
  if (!hashOrNull) {
    if (!dummyHash) dummyHash = await bcrypt.hash('dummy-password-for-timing', BCRYPT_COST);
    await bcrypt.compare(plain, dummyHash);
    return false;
  }
  return bcrypt.compare(plain, hashOrNull);
}

/** Role di JWT DAN di DB harus sama-sama termasuk daftar yang diizinkan. */
export function assertRoles(claims, row, allowed) {
  if (!allowed.includes(claims.role) || !allowed.includes(row.role) || !isValidRole(row.role)) {
    throw new HttpError(403, 'Akses ditolak.');
  }
}
