// Tanda tangan HMAC-SHA256 untuk /api/save (WebCrypto).
// Kunci sesi hanya ada di memori. Ini hanya menaikkan tingkat kesulitan, BUKAN pengaman mutlak:
// siapa pun yang mengendalikan tab ini tetap bisa menandatangani data apa pun.
const enc = new TextEncoder();

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function importSessionKey(keyString) {
  // Server memakai string kunci (hex) apa adanya sebagai bytes UTF-8.
  return crypto.subtle.importKey('raw', enc.encode(keyString), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export function newNonce() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return toHex(a);
}

export async function signSave(key, seq, nonce, payloadStr) {
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${seq}.${nonce}.${payloadStr}`));
  return toHex(sig);
}
