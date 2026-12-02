import assert from 'node:assert/strict';
import test from 'node:test';
import { freshState } from '../core/desk.mjs';
import { pmrId } from '../core/setups.mjs';
import { historyItems } from '../ui/history.mjs';

const H = 3600e3, T = Date.parse('2026-12-01T14:00:00Z');

test('historyItems: setups joined with their trades, trade-only rows, outcome, newest first', () => {
  const s = freshState();
  const id = pmrId('CRCLUSDT', T - 2 * H, T - H);
  s.setups = [
    { id, source: 'pmr', symbol: 'CRCLUSDT', direction: 1, zone: { type: 'FVG', lo: 99, hi: 100, tf: '15m' }, entry: 99.5, stop: 98.99, target: 104, poiAt: T - H, seenAt: T,
      eval: { at: T + 30 * H, start: T - H, filled: true, fillAt: T, fill: 99.5, outcome: 'sl', exitAt: T + 2 * H, r: -1, codes: ['STOP_IN_LIQUIDITY'], notes: ['x'], partial: false } },
    { id: 'smc|MUUSDT|1', source: 'smc', symbol: 'MUUSDT', direction: -1, zone: null, entry: 10, stop: 11, target: 8, seenAt: T + 5 * H,
      eval: { at: T + 30 * H, start: T + 5 * H, filled: false, outcome: 'sl', codes: [], notes: [], partial: true } },
  ];
  // The PMR trade of that setup (5m entry) joins its row; a PMR trade without a setup and a Fred closed plan get their own rows.
  s.trades = [
    { id: 'pmr-a', symbol: 'CRCLUSDT', direction: 1, entry: 99.6, stop: 98.99, target: 104, entryAt: T + 10 * 60e3, exit: 98.9, exitAt: T + 2 * H, reason: 'Stop', r: -1.02,
      plan: { pattern: { t: T - 2 * H }, poi: { type: 'FVG', lo: 99, hi: 100, knownAt: T - H } } },
    { id: 'pmr-b', symbol: 'NVDAUSDT', direction: 1, entry: 180, stop: 179, target: 182, entryAt: T + 8 * H, exit: 180.5, exitAt: T + 9 * H, reason: 'Time exit', r: 0.4, plan: {} },
  ];
  s.fred.plans = [{ id: 'f1', symbol: 'NVDAUSDT', direction: -1, entry: 181, stop: 183, target: 175, status: 'won', activeAfter: T + 3 * H, fill: 181, fillAt: T + 4 * H, exit: 175, exitAt: T + 6 * H, r: 2.9 }];
  const items = historyItems(s);
  assert.deepEqual(items.map(x => x.id), ['pmr-b', 'smc|MUUSDT|1', 'f1', id]);
  const crcl = items.find(x => x.id === id);
  assert.deepEqual(crcl.keys, [id, 'pmr-a']);
  assert.equal(crcl.out, 'sl'); // the final evaluation
  assert.equal(crcl.fillAt, T + 10 * 60e3); // the real trade's fill
  assert.equal(items.find(x => x.id === 'smc|MUUSDT|1').out, 'waiting'); // partial
  assert.equal(items.find(x => x.id === 'pmr-b').out, 'closed'); // time exit, no evaluation
  const f = items.find(x => x.id === 'f1');
  assert.equal(f.out, 'tp');
  assert.equal(f.source, 'fred');
});
