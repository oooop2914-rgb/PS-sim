import { neon } from '@neondatabase/serverless';
import { getEnv } from './env.js';

let sql = null;
/** Koneksi dibuat lazy. Driver HTTP Neon tanpa state, aman dipakai ulang antar invocation. */
export function getSql() {
  if (!sql) sql = neon(getEnv().DATABASE_URL);
  return sql;
}
