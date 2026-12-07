// ui/live.mjs: the live cards shared by the east wall (交易直播) and the phone view (m.html).
import test from 'node:test';
import assert from 'node:assert/strict';
import { held, liveItems } from '../ui/live.mjs';

const base = () => ({ positions: [], orders: [], smc: { acct: { pos: {} } }, fred: { plans: [], past: [] }, marks: {}, cfg: {} });

test('liveItems: PMR open R from the planned risk per unit, SMC from the first stop, open before pending', () => {
  const s = base();
  s.positions.push({ symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 98, target: 103, qty: 2, riskUSDT: 5, entryAt: 0 });
  s.orders.push({ symbol: 'MUUSDT', direction: -1, entry: 50, stop: 51, target: 48.5, qty: 1, riskUSDT: 1.1, plan: { expiresAt: 1 } });
  s.smc.acct.pos.ANTUSDT = { side: 'S', entry: 125, stop: 126, stop0: 128, target: 116, qty: 3, t: 0, tf: '1h', zoneKind: 'FVG' };
  const items = liveItems({ state: s, scanMap: { NVDAUSDT: { price: 102.5 }, ANTUSDT: { price: 122 } } });
  assert.deepEqual(items.map(x => `${x.who} ${x.symbol} ${x.kind}`), ['PMR NVDAUSDT OPEN', 'SMC ANTUSDT OPEN', 'PMR MUUSDT PENDING']);
  assert.equal(items[0].r, 1); // (102.5 − 100) / (5 / 2)
  assert.equal(items[1].r, 1); // short: (125 − 122) / |125 − 128|
  assert.equal(items[2].r, null);
  assert.equal(items[2].now, 50); // no price: falls back to the entry
});

test('liveItems: Fred filled plan gets R, a pending one the distance to entry', () => {
  const s = base();
  s.fred.plans.push({ id: 'a-b-c', symbol: 'CRCLUSDT', direction: -1, entry: 50, stop: 52, target: 45, riskUnit: 2, rr: 2.5, netRR: 2.4, status: 'filled', fill: 50, fillAt: 0 });
  const [me] = liveItems({ state: s, scanMap: { CRCLUSDT: { price: 48 } } });
  assert.equal(me.who, '我'); assert.equal(me.kind, 'OPEN'); assert.equal(me.r, 1);
});

test('held: minutes, then hours and minutes', () => {
  assert.equal(held(Date.now() - 5 * 60_000), '5 分鐘');
  assert.equal(held(Date.now() - 125 * 60_000), '2 粒鐘 5 分');
});
