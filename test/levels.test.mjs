import assert from 'node:assert/strict';
import test from 'node:test';
import { freshState, normalize } from '../core/desk.mjs';
import { evaluateSetup } from '../core/evaluate.mjs';
import { htfLevels, levelsVs } from '../core/levels.mjs';
import { MIN } from '../core/pmr.mjs';
import { REVIEW_ITEMS_MAX, REVIEW_MARKS_MAX, addReviewMark, eraseReviewMark, normalizeReviewMarks, reviewMarksOf, setReviewMarks } from '../core/reviewmarks.mjs';
import { historyItems } from '../ui/history.mjs';
import { recordSetups } from '../core/setups.mjs';

const H = 60 * MIN, T4 = Date.parse('2026-11-23T12:00:00Z'); // a 4h candle opens here (UTC-aligned)
// 1m bars (t = close time) from T4 − 8 h to T4 + 2 h; each minute's high / low = 100 ± f(open time)
function minutes(f = () => 1) {
  const out = [];
  for (let o = T4 - 8 * H; o < T4 + 2 * H; o += MIN) out.push({ t: o + MIN, o: 100, h: 100 + f(o), l: 100 - f(o), c: 100 });
  return out;
}

test('htfLevels: previous completed 15m / 1h / 4h candle from 1m bars, no look-ahead past `at`', () => {
  // spikes: one in each previous candle, and one in the still-forming candles (must not count)
  const spike = { [T4 + H + 20 * MIN]: 5, [T4 + 30 * MIN]: 4, [T4 - 2 * H]: 3, [T4 + H + 50 * MIN]: 9 };
  const at = T4 + H + 50 * MIN; // inside the 15m candle 13:45, the 1h candle 13:00, the 4h candle 12:00
  const lv = htfLevels(minutes(o => spike[o] ?? 1), at);
  assert.deepEqual(lv.m15, { h: 101, l: 99, t: T4 + H + 30 * MIN }, '13:30–13:45: the 13:20 spike and the 13:50 bar are not in it');
  assert.deepEqual(lv.h1, { h: 104, l: 96, t: T4 }, '12:00–13:00 holds the 12:30 spike');
  assert.deepEqual(lv.h4, { h: 103, l: 97, t: T4 - 4 * H }, '08:00–12:00 holds the 10:00 spike');
  // exactly at a close the just-closed candle counts; a bar closing after `at` never does
  assert.equal(htfLevels(minutes(o => spike[o] ?? 1), T4 + H + 45 * MIN).m15.t, T4 + H + 30 * MIN);
  assert.equal(htfLevels(minutes(o => (o >= T4 + H + 45 * MIN ? 50 : 1)), T4 + H + 45 * MIN).m15.h, 101);
  // a candle only partly covered by the bars given is null, not a wrong level
  const late = minutes().filter(b => b.t > T4 - 2 * H);
  assert.equal(htfLevels(late, T4 + H).h4, null);
  assert.deepEqual(htfLevels([], T4), { m15: null, h1: null, h4: null });
});

test('htfLevels: chart klines by interval (t = open time); coarser timeframes built from the finest that divides them', () => {
  const k15 = [];
  for (let o = T4 - 8 * H; o < T4 + 2 * H; o += 15 * MIN) k15.push({ t: o, o: 100, h: o === T4 - H ? 108 : 101, l: 99, c: 100 });
  const lv = htfLevels({ '15m': k15 }, T4 + 10 * MIN);
  assert.deepEqual(lv.m15, { h: 101, l: 99, t: T4 - 15 * MIN });
  assert.deepEqual(lv.h1, { h: 108, l: 99, t: T4 - H });
  assert.deepEqual(lv.h4, { h: 108, l: 99, t: T4 - 4 * H });
  // a given 4h series wins over 15m for 4h
  assert.deepEqual(htfLevels({ '15m': k15, '4h': [{ t: T4 - 4 * H, h: 120, l: 90 }] }, T4 + 10 * MIN).h4, { h: 120, l: 90, t: T4 - 4 * H });
});

test('levelsVs: level the SL sits beyond, nearest level to the TP, note when the SL sits ≤ 0.5 ATR inside a level', () => {
  const levels = { m15: { h: 101, l: 99.5 }, h1: { h: 102, l: 98.8 }, h4: { h: 104, l: 97 } };
  const v = levelsVs({ direction: 1, entry: 100, stop: 99, target: 103.8 }, levels, 1);
  assert.deepEqual(v.slVsLevels, { key: 'm15L', label: '15m Low', price: 99.5, atr: 0.5 });
  assert.deepEqual(v.tpVsLevels, { key: 'h4H', label: '4h High', price: 104, atr: 0.2 });
  assert.equal(v.note, 'SL 喺 1h Low 入面 0.2 ATR');
  const s = levelsVs({ direction: -1, entry: 100, stop: 101.5, target: 98 }, levels, 1);
  assert.equal(s.slVsLevels.key, 'm15H');
  assert.equal(s.note, 'SL 喺 1h High 入面 0.5 ATR');
  assert.equal(levelsVs({ direction: 1, entry: 100, stop: 90, target: 110 }, levels, 1).note, null);
  assert.deepEqual(levelsVs({ direction: 1, entry: 100, stop: 99, target: 103 }, null, 1), { slVsLevels: null, tpVsLevels: null, note: null });
});

test('evaluator: a stored level per key wins, a stored null is recomputed from the bars', () => {
  const bars = minutes(), stored = { m15: { h: 500, l: 1, t: 0 }, h1: null, h4: null };
  const s = { id: 'p', source: 'pmr', symbol: 'XUSDT', direction: 1, entry: 100, stop: 98.9, target: 103, poiAt: T4 + H, seenAt: T4 + H, levels: stored };
  const e = evaluateSetup(s, bars, { cfg: normalize(freshState()).cfg, now: T4 + 2 * H });
  assert.deepEqual(e.levels.m15, stored.m15);
  assert.deepEqual(e.levels.h1, { h: 101, l: 99, t: T4 });
  assert.deepEqual(e.levels.h4, { h: 101, l: 99, t: T4 - 4 * H });
});

test('setups record the levels known at their start; the evaluator reports SL / TP against them', () => {
  const s = normalize(freshState()), bars = minutes();
  s.fred.past = [{ id: 'past-1', kind: 'past', symbol: 'NVDAUSDT', direction: 1, entry: 100, stop: 98.9, target: 103, t1: T4, savedAt: T4 + H }];
  recordSetups(s, { now: T4 + H, bars: { NVDAUSDT: bars } });
  const lv = s.setups[0].levels;
  assert.deepEqual(lv.h1, { h: 101, l: 99, t: T4 - H });
  const e = evaluateSetup(s.setups[0], bars, { cfg: s.cfg, now: T4 + 2 * H, plan: s.fred.past[0] });
  assert.deepEqual(e.levels, lv);
  assert.equal(e.slVsLevels.label, '15m Low');
  assert.equal(e.tpVsLevels.label, '15m High');
});

test('review marks: per item, add / erase, caps, normalize old or broken states', () => {
  const s = normalize(freshState());
  assert.deepEqual(s.reviewMarks, {});
  const m = (id, t = 1) => ({ id, type: 'ob', t1: t, p1: 100, p2: 101, dir: 'bull' });
  addReviewMark(s, 'a', m('m1'));
  addReviewMark(s, 'a', m('m2'));
  addReviewMark(s, 'b', m('m3'));
  assert.deepEqual(s.reviewMarks.a.map(x => x.id), ['m1', 'm2']);
  assert.deepEqual(s.marks, {}, 'never in state.marks');
  eraseReviewMark(s, 'a', 'm1');
  assert.deepEqual(s.reviewMarks.a.map(x => x.id), ['m2']);
  eraseReviewMark(s, 'b', 'm3');
  assert.ok(!('b' in s.reviewMarks), 'an emptied item is removed');
  setReviewMarks(s, 'c', Array.from({ length: REVIEW_MARKS_MAX + 5 }, (_, i) => m(`c${i}`)));
  assert.equal(s.reviewMarks.c.length, REVIEW_MARKS_MAX);
  assert.equal(s.reviewMarks.c[0].id, 'c5', 'newest kept');
  for (let i = 0; i < REVIEW_ITEMS_MAX + 3; i++) addReviewMark(s, `i${i}`, m('x'));
  addReviewMark(s, 'a', m('m4')); // 'a' was the stalest and dropped; edited again, it is the newest
  const ids = Object.keys(s.reviewMarks);
  assert.equal(ids.length, REVIEW_ITEMS_MAX);
  assert.ok(ids.includes('a') && !ids.includes('c') && !ids.includes('i0') && ids.includes(`i${REVIEW_ITEMS_MAX + 2}`));
  // old / broken states
  assert.deepEqual(normalize({}).reviewMarks, {});
  assert.deepEqual(normalizeReviewMarks({ a: [m('ok'), { type: 'ob' }, null], b: 'x', c: [] }), { a: [m('ok')] });
  assert.deepEqual(normalizeReviewMarks([1]), {});
  assert.deepEqual(reviewMarksOf(s, 'a').map(x => x.id), ['m4']);
  assert.deepEqual(reviewMarksOf(s, 'zz'), []);
});

test('review marks drawn after a final grade are read live by the consumer; evaluations never store a copy', () => {
  const s = normalize(freshState()), bars = minutes();
  s.setups = [{ id: 'pmr|X|1|2', source: 'pmr', symbol: 'XUSDT', direction: 1, entry: 100, stop: 98.9, target: 103, poiAt: T4, seenAt: T4 }];
  const e = evaluateSetup(s.setups[0], bars, { cfg: s.cfg, now: T4 + 2 * H });
  s.setups[0].eval = { ...e, partial: false };
  assert.ok(!('reviewMarks' in e));
  addReviewMark(s, 'pmr|X|1|2', { id: 'r1', type: 'fvg', t1: T4, p1: 100, p2: 101, dir: 'bull' }); // after the final grade
  const row = historyItems(s).find(x => x.id === 'pmr|X|1|2');
  assert.deepEqual(row.reviewMarks.map(m => m.id), ['r1']);
  assert.ok(!('reviewMarks' in row.eval));
});
