// Fred's discretionary 1h order-block setup (read from his chart marks, 2026-11-29). REPORT ONLY: no live trader uses this.
//  · Swings: 1h fractals of FREDOB.width bars each side, known only once the right-side bars have closed.
//  · BOS: a 1h close beyond the most recent confirmed swing (each swing breaks once). OB = the last opposite-colour 1h candle
//    before it (searched back at most FREDOB.legMax bars). Entry = limit at the OB midpoint.
//  · Stop: 1 tick past the protective swing = the most recent confirmed, still untaken swing low at/below the OB low (long) or
//    swing high at/above the OB high (short). Target: the nearest untaken confirmed swing high above the entry (long) / low
//    below it (short) at the BOS close (opposing liquidity).
//  · `sweep`: the SKHY-style context: inside the leg window a 1h bar took an untaken swing on the stop side and closed back.
// The setup is known at the BOS candle's close; its order is live from the next 1m bar (simulate).
import { aggregate, MIN } from './pmr.mjs';

export const H1 = 60 * MIN;
export const FREDOB = Object.freeze({ width: 2, legMax: 12 });

const toTick = (v, tick, dir) => Number((((dir > 0 ? Math.ceil : Math.floor)(v / tick - dir * 1e-7)) * tick).toPrecision(12));
export const hourBars = bars1m => [...aggregate(bars1m, 60).values()];

// events: one per BOS, status SETUP or the stage that failed (NO_OB, NO_STOP, NO_TARGET). Causal: a prefix of the bars gives
// exactly the prefix of the events.
export function detect(bars1m, { tick = 0.01, width = FREDOB.width, legMax = FREDOB.legMax } = {}) {
  const h = hourBars(bars1m), events = [];
  const highs = [], lows = []; // confirmed swings, in order; { price, i, t, taken, broken }
  for (let i = 0; i < h.length; i++) {
    const b = h[i];
    // liquidity taken by this bar's range (swings confirmed before this bar)
    for (const s of highs) if (!s.taken && b.h > s.price) s.taken = i;
    for (const s of lows) if (!s.taken && b.l < s.price) s.taken = i;
    for (const d of [1, -1]) {
      const list = d === 1 ? highs : lows, last = list.at(-1);
      if (!last || last.broken || d * (b.c - last.price) <= 0) continue;
      last.broken = true;
      const ev = { id: `${d === 1 ? 'L' : 'S'}${b.t}`, side: d === 1 ? 'long' : 'short', knownAt: b.t, bos: last.price, bosAt: last.t };
      events.push(ev);
      let k = i - 1;
      while (k >= Math.max(0, i - legMax) && d * (h[k].c - h[k].o) >= 0) k--;
      if (k < Math.max(0, i - legMax)) { ev.status = 'NO_OB'; continue; }
      const ob = h[k];
      ev.ob = { t: ob.t, hi: ob.h, lo: ob.l };
      const entry = toTick((ob.h + ob.l) / 2, tick, -d);
      // protective swing on the stop side, untaken through this bar
      const guard = (d === 1 ? lows : highs).filter(s => s.taken === undefined && d * ((d === 1 ? ob.l : ob.h) - s.price) >= 0).at(-1);
      if (!guard) { ev.status = 'NO_STOP'; continue; }
      const stop = toTick(guard.price - d * tick, tick, -d);
      const pool = list.filter(s => s.taken === undefined && d * (s.price - entry) > 0);
      if (!pool.length) { ev.status = 'NO_TARGET'; Object.assign(ev, { entry, stop, guard: guard.price }); continue; }
      const tgt = pool.reduce((a, s) => (d * (s.price - a.price) < 0 ? s : a));
      const target = toTick(tgt.price, tick, -d);
      // SKHY-style: a sweep of an untaken stop-side swing inside the leg window that closed back
      const other = d === 1 ? lows : highs, from = Math.max(0, i - legMax);
      const sweep = other.some(s => s.taken !== undefined && s.taken >= from && s.taken <= i &&
        d * (h[s.taken].c - s.price) > 0);
      Object.assign(ev, { status: 'SETUP', entry, stop, target, guard: guard.price, guardAt: guard.t, targetAt: tgt.t, sweep });
    }
    // swing confirmed at this bar's close (needs `width` closed bars on its right)
    const j = i - width;
    if (j >= width) {
      let hi = true, lo = true;
      for (let m = j - width; m <= i; m++) if (m !== j) { hi &&= h[m].h < h[j].h; lo &&= h[m].l > h[j].l; }
      if (hi) highs.push({ price: h[j].h, i: j, t: h[j].t });
      if (lo) lows.push({ price: h[j].l, i: j, t: h[j].t });
    }
  }
  return events;
}

// Planned risk / reward per unit including costs (fee on both notionals; stop slipped by `slipTicks`), as core/ict.mjs.
export const net = (entry, exit, d, fee) => d * (exit - entry) - (entry + exit) * fee;
export function economics(s, { tick, fee, slipTicks }) {
  const d = s.side === 'long' ? 1 : -1, risk = -net(s.entry, s.stop - d * slipTicks * tick, d, fee), reward = net(s.entry, s.target, d, fee);
  return { d, risk, reward, netRR: risk > 0 ? reward / risk : 0 };
}

// Orders and exits on 1m bars. Every setup's limit lives until filled or cancelled. One position per symbol: a limit that
// would fill while a position is open, or on the same bar as another fill, is pulled (BUSY). Fill = trade through the limit
// by a tick. Cancelled before fill when the target is touched, the bar opens through the stop, or the wait passes. An open
// position is walked first in each bar; stop beats target in a bar; the target cannot fill on the fill bar.
export function simulate(events, bars1m, { symbol = '', tick = 0.01, fee = 0.0004, slipTicks = 0, minRR = 3, waitH = 120, sweep = false } = {}) {
  const eps = tick * 1e-7, funnel = { bos: events.length, ob: 0, stop: 0, target: 0, rr: 0, sweep: 0, order: 0, filled: 0 };
  const cancels = {}, trades = [], setups = [];
  for (const e of events) {
    if (e.ob) funnel.ob++;
    if (e.status === 'SETUP' || e.status === 'NO_TARGET') funnel.stop++;
    if (e.status !== 'SETUP') continue;
    funnel.target++;
    const x = economics(e, { tick, fee, slipTicks });
    if (x.netRR < minRR) continue;
    funnel.rr++;
    if (sweep && !e.sweep) continue;
    funnel.sweep++;
    setups.push({ ...e, ...x });
  }
  let next = 0, orders = [], pos = null;
  const count = why => { cancels[why] = (cancels[why] ?? 0) + 1; return false; };
  const close = (b, price, why) => {
    const pnl = net(pos.entry, price, pos.d, fee);
    trades.push({ s: symbol, side: pos.side, setupAt: pos.knownAt, t0: pos.fillAt, t1: b.t, entry: pos.entry, stop: pos.stop, target: pos.target,
      exit: price, why, pnl, R: pnl / pos.risk, netRR: pos.netRR, ambiguous: pos.ambiguous });
    pos = null;
  };
  for (const b of bars1m) {
    // an open position first (a limit cannot fill into a position that this bar closes)
    if (pos) {
      const { d, stop, target } = pos;
      if (d * (b.o - stop) <= 0) close(b, b.o - d * slipTicks * tick, 'Stop');
      else if (d * ((d === 1 ? b.l : b.h) - stop) <= 0) close(b, stop - d * slipTicks * tick, 'Stop');
      else if (d * ((d === 1 ? b.h : b.l) - target) >= tick - eps) close(b, target, 'Target');
    }
    // setups known by this bar's open; each order keeps its own lifetime
    while (next < setups.length && setups[next].knownAt <= b.t - MIN) {
      const s = setups[next++];
      orders.push({ ...s, expiresAt: s.knownAt + waitH * H1 });
      funnel.order++;
    }
    let filledNow = false;
    orders = orders.filter(o => {
      const { d, entry, stop, target } = o;
      if (b.t > o.expiresAt) return count('EXPIRED');
      if (d * (b.o - target) >= 0) return count('TARGET_BEFORE_FILL');
      if (d * (b.o - stop) <= 0) return count('STOP_BEFORE_FILL');
      const fill = d * ((d === 1 ? b.l : b.h) - entry) <= -tick + eps, touched = d * ((d === 1 ? b.h : b.l) - target) >= 0;
      if (!fill) return touched ? count('TARGET_BEFORE_FILL') : true;
      if (pos || filledNow) return count('BUSY'); // one position per symbol: Fred pulls the other limit
      filledNow = true;
      pos = { ...o, fillAt: b.t, ambiguous: touched }; funnel.filled++;
      if (d * ((d === 1 ? b.l : b.h) - stop) <= 0) close(b, stop - d * slipTicks * tick, 'Stop');
      return false;
    });
  }
  return { trades, funnel, cancels, open: pos ? 1 : 0, pending: orders.length };
}
