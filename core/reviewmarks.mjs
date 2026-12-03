// Review marks (Fred, 2026-12-03: 「覆盤應該都可以比我zoom 個chart, 同埋可以比我mark OB, FVG 等等既label」): the OB / FVG /
// MSS / liquidity / HH HL LH LL / fib labels he draws on a past setup or trade in the 覆盤牆 history viewer (ui/history.mjs).
// Stored per item id in state.reviewMarks[id], never in state.marks: they never reach markCheck (the marks veto), the traders
// or Fred's plans. The evaluator copies them onto the item's evaluation / review as `reviewMarks` (his labels, record only).
export const REVIEW_MARKS_MAX = 60; // per item, newest kept
export const REVIEW_ITEMS_MAX = 300; // items, the least recently edited dropped first

const ok = m => m && typeof m === 'object' && typeof m.type === 'string' && Number.isFinite(m.p1) && Number.isFinite(m.t1);

// Replace one item's list (empty = remove the item). The edited item moves to the end, so the cap drops the stalest ones.
export function setReviewMarks(state, id, list) {
  const all = state.reviewMarks = normalizeReviewMarks(state.reviewMarks);
  delete all[id];
  const keep = (Array.isArray(list) ? list : []).filter(ok).slice(-REVIEW_MARKS_MAX);
  if (keep.length) all[id] = keep;
  for (const k of Object.keys(all).slice(0, Math.max(0, Object.keys(all).length - REVIEW_ITEMS_MAX))) delete all[k];
  return all[id] ?? [];
}
export const addReviewMark = (state, id, m) => setReviewMarks(state, id, [...(state.reviewMarks?.[id] ?? []), m]);
export const eraseReviewMark = (state, id, markId) => setReviewMarks(state, id, (state.reviewMarks?.[id] ?? []).filter(m => m.id !== markId));

// Old states have none; anything malformed is dropped, caps applied.
export function normalizeReviewMarks(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
  const out = {};
  for (const [id, list] of Object.entries(x)) {
    const keep = Array.isArray(list) ? list.filter(ok).slice(-REVIEW_MARKS_MAX) : [];
    if (keep.length) out[id] = keep;
  }
  const ids = Object.keys(out);
  for (const k of ids.slice(0, Math.max(0, ids.length - REVIEW_ITEMS_MAX))) delete out[k];
  return out;
}

// An evaluation / review result with the item's review marks attached (errors stay bare).
export function withReviewMarks(state, id, result) {
  const rm = state?.reviewMarks?.[id];
  return result && !result.error && rm?.length ? { ...result, reviewMarks: structuredClone(rm) } : result;
}
