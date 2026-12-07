// Live cards shared by the east wall 交易直播 (ui/scene.mjs) and the phone view (ui/mobile.mjs): both traders' positions and
// pending limits with live R (price from view.scanMap[sym].price), then Fred's filled / pending plans (and drafts).
// Moved out of ui/scene.mjs unchanged (2026-12-06).
import { liveFredPlans } from '../core/fred.mjs';
import { pat } from './zh.mjs';

export function liveItems(view) {
  const s = view.state, px = sym => view.scanMap[sym]?.price;
  const pmr = [...s.positions.map(p => ({ ...p, kind: 'OPEN' })), ...s.orders.map(o => ({ ...o, kind: 'PENDING' }))].map(p => {
    const now = px(p.symbol) ?? p.mark ?? p.entry, unit = p.riskUSDT && p.qty ? p.riskUSDT / p.qty : Math.abs(p.entry - p.stop);
    return { ...p, who: 'PMR', panel: 'trader', now, r: p.kind === 'OPEN' ? p.direction * (now - p.entry) / unit : null,
      setup: `${pat(p.plan?.pattern?.type)} · 15m ${p.plan?.poi?.type ?? ''} · ${p.plan?.grade ?? ''}${p.plan?.tm ? ` · 時光機 ${{ favour: '偏 target', even: '五五波', against: '偏 stop' }[p.plan.tm.tag] ?? '—'}` : ''}${p.plan?.news?.tag === 'earnings' ? ' · 有業績' : ''}` };
  });
  const smc = Object.entries(s.smc?.acct?.pos ?? {}).map(([sym, p]) => {
    const now = px(sym) ?? p.entry, d = p.side === 'L' ? 1 : -1;
    return { symbol: sym, direction: d, entry: p.entry, stop: p.stop, target: p.target, entryAt: p.t, qty: p.qty, kind: 'OPEN', who: 'SMC', panel: 'smc', now,
      r: d * (now - p.entry) / Math.abs(p.entry - (p.stop0 ?? p.stop)), setup: `${p.tf ?? ''} ${p.zoneKind ?? ''}${p.tp1 ? ' · 已平一半' : ''}` };
  });
  // 我嘅 plan (Fred 2026-11-30: 「我想可以係交易直播果到睇到我現時既trade」): his filled / pending plans after the traders'.
  // Price = live scan, else the last 1h close loaded for his plans; none → R / distance 「—」. Just-drawn Coming marks show
  // as a draft card until the next cycle adds the plan (liveFredPlans, display only).
  const mine = liveFredPlans(s).map(p => {
    const now = px(p.symbol) ?? view.fredMap?.[p.symbol]?.at(-1)?.c ?? null, ok = Number.isFinite(now), open = p.status === 'filled';
    return { ...p, entryAt: p.fillAt, kind: open ? 'OPEN' : 'PENDING', who: '我', panel: `fred:${p.symbol}`, now,
      r: open && ok ? p.direction * (now - (p.fill ?? p.entry)) / p.riskUnit : null, gap: ok ? (p.entry - now) / now * 100 : null,
      setup: `你嘅 plan · R:R ${p.rr.toFixed(1)}（net ${Number.isFinite(p.netRR) ? p.netRR.toFixed(2) : '—'}）${p.fillType === 'market' ? ' · 市價入' : ''}` };
  });
  return [...pmr.filter(x => x.kind === 'OPEN'), ...smc, ...pmr.filter(x => x.kind === 'PENDING'), ...mine];
}
export const held = t => { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m} 分鐘` : `${Math.floor(m / 60)} 粒鐘 ${m % 60} 分`; };
