export const SHADOW_THRESHOLD = 100;
export const AUTOBAN_THRESHOLD = 500;

// Skor per jenis flag. Flag dari client bernilai kecil (client tidak dipercaya).
export const FLAG_SCORES = {
  money_spike: 40,          // server: kenaikan uang di atas batas wajar
  impossible_money: 250,    // server: kenaikan > 20x batas (jelas tidak mungkin)
  inventory_inflation: 60,  // server: mesin lebih banyak dari yang dimiliki
  hmac_invalid: 30,
  nonce_replay: 30,
  seq_regress: 10,
  client_money_guard: 8,
  client_inventory_guard: 25,
  client_rep_guard: 5,
  client_speed: 10,
  client_clock: 3,
  client_devtools: 0,       // hanya dicatat, tidak menambah skor
};
export const CLIENT_FLAG_KINDS = Object.keys(FLAG_SCORES).filter((k) => k.startsWith('client_'));

/**
 * Catat flag dan naikkan skor. Skor >= SHADOW_THRESHOLD -> shadow-limit (otomatis).
 * Ban otomatis hanya jika skor >= AUTOBAN_THRESHOLD (butuh beberapa pelanggaran berat).
 * Staf (admin/moderator) tidak pernah di-limit atau di-ban otomatis.
 */
export async function addFlag(sql, uid, kind, detail, now, score = FLAG_SCORES[kind] ?? 5) {
  const json = JSON.stringify(detail ?? {}).slice(0, 1500);
  const safeJson = json.endsWith('}') || json.endsWith(']') ? json : '{}';
  await sql`
    WITH f AS (
      INSERT INTO cheat_flags (uid, kind, detail, score, ts)
      VALUES (${uid}, ${kind}, ${safeJson}::jsonb, ${score}, ${now})
      RETURNING id
    )
    UPDATE players SET
      cheat_score = cheat_score + ${score},
      shadow_limited = CASE WHEN role IN ('admin','moderator') THEN false
                            ELSE (shadow_limited OR cheat_score + ${score} >= ${SHADOW_THRESHOLD}) END,
      is_banned = CASE WHEN role IN ('admin','moderator') THEN is_banned
                       ELSE (is_banned OR cheat_score + ${score} >= ${AUTOBAN_THRESHOLD}) END
    WHERE id = ${uid}`;
}
