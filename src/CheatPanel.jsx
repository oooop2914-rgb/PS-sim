import React, { useState } from 'react';
import { request } from './lib/net.js';

const fmt = (n) => new Intl.NumberFormat('id-ID').format(Number(n) || 0);
const when = (t) => new Date(Number(t)).toLocaleString('id-ID');

/** Panel staf: daftar flag/skor kecurigaan, riwayat money_log per pemain, reset saldo ke nilai valid terakhir. */
export default function CheatPanel({ link, showToast, isAdmin }) {
  const [data, setData] = useState(null);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (uid = target) => {
    setBusy(true);
    const res = await link.light('cheatOverview', uid ? { targetId: uid } : {});
    setBusy(false);
    if (res.ok) setData(res.data); else showToast(res.data.error || 'Gagal memuat', 'error');
  };
  const act = async (type, uid) => {
    setBusy(true);
    const res = await link.light('adminAction', { type, targetId: uid });
    setBusy(false);
    showToast(res.ok ? 'Berhasil' : (res.data.error || 'Gagal'), res.ok ? 'success' : 'error');
    if (res.ok) load(uid);
  };

  return (
    <div className="bg-[#0b1829]/80 border border-rose-500/20 rounded-2xl p-4 mt-6">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-bold text-rose-300">Anti-Cheat: Flag & Riwayat Saldo</h3>
        <button onClick={() => load('')} disabled={busy} className="text-xs bg-slate-700 hover:bg-slate-600 px-3 py-1 rounded-lg">Muat</button>
      </div>
      {data && (
        <>
          <div className="text-[11px] text-slate-400 mb-1">Pemain mencurigakan (skor ≥ 1)</div>
          <div className="space-y-1 max-h-48 overflow-y-auto custom-scrollbar mb-3">
            {data.suspects.length === 0 && <div className="text-xs text-slate-500">Tidak ada.</div>}
            {data.suspects.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2 text-xs bg-black/20 rounded-lg px-3 py-2">
                <button className="text-left text-cyan-300 font-bold" onClick={() => { setTarget(s.id); load(s.id); }}>
                  {s.username} <span className="text-slate-500">({s.role})</span>
                </button>
                <span className="text-amber-300">skor {s.cheat_score}{s.shadow_limited ? ' · LIMIT' : ''}{s.is_banned ? ' · BAN' : ''}</span>
              </div>
            ))}
          </div>
          {target && (
            <div className="flex flex-wrap gap-2 mb-3">
              <button onClick={() => act('resetBalance', target)} disabled={busy} className="text-xs bg-amber-600 hover:bg-amber-500 px-3 py-1.5 rounded-lg font-bold">
                Reset saldo ke nilai valid terakhir
              </button>
              <button onClick={() => act('clearFlags', target)} disabled={busy} className="text-xs bg-emerald-700 hover:bg-emerald-600 px-3 py-1.5 rounded-lg font-bold">
                Tandai ditinjau & cabut limit
              </button>
              {isAdmin && <span className="text-[10px] text-slate-500 self-center">UID: {target}</span>}
            </div>
          )}
          <div className="text-[11px] text-slate-400 mb-1">Flag terbaru</div>
          <div className="space-y-1 max-h-40 overflow-y-auto custom-scrollbar mb-3">
            {data.flags.map((f) => (
              <div key={f.id} className="text-[11px] bg-black/20 rounded px-2 py-1">
                <b className="text-rose-300">{f.kind}</b> +{f.score} · {when(f.ts)} {f.reviewed ? '· ditinjau' : ''}
              </div>
            ))}
          </div>
          {target && (
            <>
              <div className="text-[11px] text-slate-400 mb-1">Riwayat money_log</div>
              <div className="space-y-1 max-h-56 overflow-y-auto custom-scrollbar">
                {data.moneyLog.map((l) => (
                  <div key={l.id} className="text-[11px] bg-black/20 rounded px-2 py-1 flex justify-between gap-2">
                    <span>{when(l.ts)} · {l.reason} · {l.asset}</span>
                    <span className={l.delta >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{l.delta >= 0 ? '+' : ''}{fmt(l.delta)} → {fmt(l.balance_after)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
