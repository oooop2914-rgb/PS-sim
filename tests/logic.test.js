import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { importSessionKey, newNonce, signSave } from '../src/lib/signing.js';
import { maxIncomePerSec, evaluateGain, discountedPrice, effectiveDiscount, totalsByClass, deriveInventory, CASHIER_BUCKET_MAX } from '../shared/economy.js';
import { buildGlobalConfig } from '../api/_lib/events.js';
import { sanitizeText, isValidRole } from '../api/_lib/validate.js';
import { sanitizeEmployees } from '../api/_lib/game.js';

test('HMAC client (WebCrypto) cocok dengan verifikasi server (node:crypto)', async () => {
  const keyStr = 'a'.repeat(64);
  const key = await importSessionKey(keyStr);
  const nonce = newNonce();
  const payload = JSON.stringify({ money: 123, version: 4 });
  const sig = await signSave(key, 7, nonce, payload);
  const expected = createHmac('sha256', keyStr).update(`7.${nonce}.${payload}`).digest();
  assert.ok(timingSafeEqual(expected, Buffer.from(sig, 'hex')));
  const tampered = createHmac('sha256', keyStr).update(`7.${nonce}.${payload}x`).digest();
  assert.ok(!timingSafeEqual(tampered, Buffer.from(sig, 'hex')));
});

test('batas pemasukan: wajar lolos, lonjakan ditolak', () => {
  const rate = maxIncomePerSec({ installed: { jadul: 4 }, employees: {}, boost: 1, fbUnlocked: false });
  assert.ok(rate > 0 && rate < 2000, `rate=${rate}`);
  const psCap = rate * 10;
  // pemasukan sah 10 detik (2 tick/s) lolos
  const legit = (4 * (5000 / 60)) * 2 * 10;
  assert.ok(evaluateGain({ gain: legit, psCap, bucket: 0, elapsedSec: 10 }).ok);
  // +10 juta dalam 10 detik dengan 4 PS jadul ditolak
  assert.ok(!evaluateGain({ gain: 10_000_000, psCap, bucket: CASHIER_BUCKET_MAX, elapsedSec: 10 }).ok);
  // payout kasir 1 juta sekali (bucket penuh) lolos, tapi kedua kali langsung berikutnya ditolak
  const first = evaluateGain({ gain: 1_000_000 + psCap, psCap, bucket: CASHIER_BUCKET_MAX, elapsedSec: 10 });
  assert.ok(first.ok);
  const second = evaluateGain({ gain: 1_000_000 + psCap, psCap, bucket: first.bucket, elapsedSec: 10 });
  assert.ok(!second.ok);
});

test('diskon & harga', () => {
  assert.equal(discountedPrice(15000000, 60), 6000000);
  assert.equal(effectiveDiscount('ceo', 10), 60);
  assert.equal(effectiveDiscount('user', 25), 25);
});

test('inventori diturunkan server; mesin terpasang melebihi kepemilikan ditolak', () => {
  const totals = totalsByClass({ jadul: 1, reguler: 0, mantap: 0, sultan: 1 }, { jadul: 2, vip: 1 });
  assert.deepEqual(totals, { jadul: 3, reguler: 0, mantap: 0, sultan: 2 });
  assert.ok(deriveInventory(totals, { jadul: 3, reguler: 0, mantap: 0, sultan: 1, vip: 1 }).ok);
  assert.ok(!deriveInventory(totals, { jadul: 4, reguler: 0, mantap: 0, sultan: 0, vip: 0 }).ok);
  assert.ok(!deriveInventory(totals, { jadul: 0, reguler: 0, mantap: 0, sultan: 2, vip: 1 }).ok);
});

test('event aktif menimpa config dasar', () => {
  const cfg = { boost: 1, discount: 0, maintenance: false, broadcast: '', pinjol_interest: 20 };
  const g = buildGlobalConfig(cfg, [
    { type: 'boost', payload: { value: 3 } },
    { type: 'discount', payload: { value: 50 } },
    { type: 'broadcast', payload: { text: 'Halo' } },
  ]);
  assert.equal(g.boost, 3); assert.equal(g.discount, 50); assert.equal(g.broadcast, 'Halo');
});

test('validasi', () => {
  assert.equal(sanitizeText('a\u0000b', 10), 'ab');
  assert.ok(isValidRole('admin')); assert.ok(!isValidRole('superuser'));
  const e = sanitizeEmployees({ kasir: { salary: 1 }, hacker: { salary: 1 } });
  assert.equal(e.kasir.salary, 45000); assert.equal(e.hacker, undefined);
});
