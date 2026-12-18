import { getSql } from './_lib/db.js';
import { route, send, HttpError } from './_lib/http.js';
import { authenticate, signSession, setSessionCookie } from './_lib/auth.js';
import { playerQuery, normalizeRow, shapeProfile, shapeMail, assertActive, dayStartWIB } from './_lib/player.js';
import { loadConfigAndEvents, publicEvents } from './_lib/events.js';
import { STAFF_ROLES } from './_lib/validate.js';

/**
 * GET /api/sync?since=<ms>[&tier2=1][&full=1]
 *  - tier 1 (tiap 5 detik): status ban/role/versi, config+event aktif, chat baru, mail baru + jumlah unread
 *  - tier2=1 (30-60 detik / saat panel dibuka): daftar pemain (kolom minimal) dan reports (staf)
 *  - full=1: profil lengkap (dipakai client setelah versi di server berubah oleh pihak lain)
 */
export default route(['GET'], async (req, res) => {
  const sql = getSql();
  const now = Date.now();
  const q = new URL(req.url, 'http://x').searchParams;
  const claims = authenticate(req);
  const since = Math.min(now, Math.max(0, Math.trunc(Number(q.get('since')) || 0)));
  const sinceSafe = since > 0 ? Math.max(since, now - 24 * 3600 * 1000) : 0;
  const wantTier2 = q.get('tier2') === '1';
  const wantFull = q.get('full') === '1';

  // Satu round-trip ke DB: semua query tier 1 dalam satu transaksi baca.
  const [playerRows, chatRows, mailRows, unreadRows] = await sql.transaction([
    playerQuery(sql, claims.id),
    sql`SELECT id, uid, sender, role, text, timestamp FROM global_chat
        WHERE timestamp > ${sinceSafe} ORDER BY timestamp DESC, id DESC LIMIT 50`,
    sql`SELECT id, receiver_uid, title, body, type, has_attachment, attachment_type, attachment_amount, is_claimed, read_status, timestamp
        FROM mail WHERE receiver_uid = ${claims.id} AND timestamp > ${sinceSafe} ORDER BY timestamp DESC LIMIT 50`,
    sql`SELECT count(*)::int AS n FROM mail WHERE receiver_uid = ${claims.id} AND read_status = false`,
  ]);

  if (!playerRows.length) throw new HttpError(401, 'Sesi berakhir. Silakan login lagi.');
  const row = normalizeRow(playerRows[0]);
  assertActive(row); // banned -> 403 {banned:true}; client otomatis keluar

  if (row.role !== claims.role) { // role diubah staf -> terbitkan ulang cookie
    const s = signSession(row);
    setSessionCookie(res, s.token, s.maxAge);
    claims.role = row.role;
  }

  const cfg = await loadConfigAndEvents(sql, now); // cache memori ~5 detik
  const out = {
    serverTime: now,
    status: {
      role: row.role,
      is_banned: row.is_banned,
      version: row.version,
      debt: row.debt,
      last_daily_claim: row.last_daily_claim,
      daily_start: dayStartWIB(now),
      achieved: row.achieved,
      shadow_limited: row.shadow_limited,
    },
    globalConfig: cfg.globalConfig,
    events: publicEvents(cfg.events),
    globalChat: chatRows.reverse().map((c) => ({ ...c, id: String(c.id), timestamp: Number(c.timestamp) })),
    mail: { items: mailRows.map(shapeMail), unread: unreadRows[0].n },
  };
  if (wantFull) out.profile = shapeProfile(row, now);

  if (wantTier2) {
    const isStaff = STAFF_ROLES.includes(row.role) && STAFF_ROLES.includes(claims.role);
    if (isStaff) {
      const [players, reports] = await sql.transaction([
        sql`SELECT id, username, role, money, reputation, is_banned, shop_name, debt, cheat_score, shadow_limited
            FROM players ORDER BY created_at DESC LIMIT 500`,
        sql`SELECT id, uid, sender, type, text, timestamp FROM reports ORDER BY timestamp DESC LIMIT 100`,
      ]);
      out.allPlayers = players.map((p) => ({ ...p, money: Number(p.money), debt: Number(p.debt) }));
      out.reports = reports.map((r) => ({ ...r, id: String(r.id), timestamp: Number(r.timestamp) }));
    } else {
      out.allPlayers = await sql`SELECT id, username, role FROM players WHERE NOT is_banned ORDER BY created_at DESC LIMIT 300`;
    }
  }
  send(res, 200, out);
});
