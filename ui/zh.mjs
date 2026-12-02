// 中文 labels for the desk (Fred, 2026-11-26: 成個板面變做中文). Core state keeps its English codes; the UI translates
// them here at display time. Trading terms (OB, FVG, MSS, POI, R, long / short, stop, target) stay in English.

export const STATUS = {
  WAIT: '等緊', PATTERN_CONFIRMED: '1H 形態確認', WAIT_POI: '搵緊 15m POI', WAIT_RETEST: '等回測', POI_TOUCHED: '回測咗 POI',
  LTF_CONFIRMED: '5m MSS 確認', QUALIFIED: '有 proposal', SKIPPED: '跳過', EXPIRED: '過期', CANCELLED: '取消',
};
export const st = s => STATUS[s] ?? String(s ?? '').replaceAll('_', ' ');

export const PATTERN = { FLAG: 'Flag 旗形', TRIANGLE: '三角形', DOUBLE_TOP: '雙頂', DOUBLE_BOTTOM: '雙底', HNS: '頭肩頂', INVERSE_HNS: '倒頭肩' };
export const pat = p => PATTERN[p] ?? String(p ?? '').replaceAll('_', ' ');

const REASON = {
  ENTRY_WINDOW_PASSED: '入場時間窗已過', '1H_CLOSE_BACK_INSIDE': '1H 收返入 boundary', PARENT_POI_INVALIDATED: '15m POI 被打穿',
  CONFIRMED_1H_BREAKOUT: '1H 突破確認', SEARCH_CAUSAL_15M_ZONE: '搵緊突破帶出嘅 15m zone', NO_FRESH_CAUSAL_POI: '時限內冇新鮮 15m POI',
  EXPIRED_NO_TOUCH: '時限內冇回測', FIRST_PARENT_RETEST: '第一次回測 POI', NO_LTF_CONFIRMATION: '時限內冇 5m MSS',
  NO_ASSOCIATED_FVG: 'displacement 冇留低 FVG', FRESH_CAUSAL_15M_POI: '新鮮 15m POI', '5M_MSS_DISPLACEMENT': '5m MSS + displacement',
  INVALID_PERPETUAL_PLAN: 'entry / stop / target 唔成立', PROPOSAL: 'Proposal', TRADING_OFF: '交易已關', NOT_IN_PICKS: '唔喺 picks',
  ALREADY_IN_SYMBOL: '呢隻已經有倉', MAX_OPEN_POSITIONS: '到咗持倉上限', SIZE_BELOW_EXCHANGE_MINIMUM: 'size 低過交易所下限', APPROVED: '批准',
  NO_DATA: '冇數據', FRED_REJECT: '你喺心水牆拒絕咗', FRED_OVERRIDE: '你推翻咗 Reviewer，照做', COLLECT: '收集模式：照做',
};
// A decline / scanner reason: exact codes first, then the coded prefixes core writes (NET_RR, SPREAD, RULE, MARK).
export function rsn(r) {
  const s = String(r ?? '');
  if (REASON[s]) return REASON[s];
  if (s.startsWith('SPREAD')) return s.replace('SPREAD', '點差');
  if (s.startsWith('NET_RR')) return s.replace('NET_RR', 'Net R:R');
  if (s.startsWith('RULE · ')) return `規則 · ${s.slice(7)}`;
  if (s.startsWith('MARK · your')) return `你嘅標記 · ${s.slice(12).replace(/ is against this (long|short)/, ' 同呢單 $1 對頭')}`;
  if (s.startsWith('MARK · entry')) return `你嘅標記 · entry ${s.slice(13).replace(/ is inside your /, ' 喺你嘅 ').replace(/$/, ' 入面')}`;
  return s.replaceAll('_', ' ');
}

// A decision with what collection mode waived or what Fred overrode.
export const why = d => `${rsn(d.reason)}${d.waived?.length ? `（略過：${d.waived.map(rsn).join("、")}）` : d.overrode ? `（原本：${rsn(d.overrode)}）` : ""}`;

export const EXIT = { Stop: '止蝕', Target: '止賺', 'Time exit': '時間離場', 'No fill': '冇成交' };
export const ex = r => EXIT[r] ?? r ?? '';
export const DECISION = { Approved: '批准', Declined: '拒絕', Entered: '入咗' };
export const dec = s => DECISION[s] ?? s ?? '';
export const EVENT = { OVERRIDDEN: '你照做咗', COLLECT: '收集模式照做', REJECTED: '你拒絕咗', LEARNED: '學到規則', RETIRED: '規則退役', CLOSED: '平倉', 'NO FILL': '冇成交', FILLED: '成交', PROPOSAL: 'Proposal', DECLINED: '拒絕', APPROVED: '批准', VOLUME: '成交量', FLOW: '資金流' };
export const evt = s => EVENT[s] ?? String(s ?? '').replace(/^GRADE /, '評分 ');
// Fred's own plans (core/fred.mjs): status codes and why a pending plan was cancelled.
export const FRED_STATUS = { pending: '等入場', filled: '入咗', won: '中 target', lost: '中 stop', closed: '手動平倉', cancelled: '取消' };
export const fredSt = p => p.status === 'cancelled' && p.reason === 'past' ? '取消（存咗做 Past）'
  : `${FRED_STATUS[p.status] ?? p.status}${p.status === 'cancelled' ? (p.reason === 'replaced' ? '（你改咗）' : '（你擦咗）') : ''}${p.fillType === 'market' ? ' · 市價入' : ''}`;
// Past setups (core/miss.mjs): why each agent missed the setup. Codes of PMR_VERDICT plus the ones pmrVerdict / smcMiss add.
export const MISS = { NO_1H_BREAKOUT: '冇 1H breakout', OPPOSITE_SIDE: '1H 方向相反', WAIT_POI: '等 POI', NO_POI: '搵唔到 POI', WAIT_RETEST: '等 retest',
  RETEST_TIMEOUT: 'retest 逾時', WAIT_MSS: '等 MSS', MSS_TIMEOUT: 'MSS 逾時', NO_FVG: '冇 FVG', WAIT_ENTRY: '等入場', WINDOW_PASSED: '入場窗口過咗',
  SETUP_CANCELLED: 'Setup 取消咗', INVALID_PLAN: 'Plan 無效', WOULD_ENTER: '會入', NO_CANDIDATE: '冇候選' };
// A PMR / SMC verdict: table label, Reviewer decline (REVIEWER_<reason>), or as is (SMC skip text, raw status code).
export const missV = c => MISS[c] ?? (String(c).startsWith('REVIEWER_') ? `Reviewer 拒絕：${rsn(String(c).slice(9))}` : String(c ?? '—'));
// miss.hind → 「+1.50R」 / 「中 stop」 / 「未入到價」 / 「入咗，未有結果」 (older reports without filled: 「未有結果」);
// miss.live strings → Cantonese.
export const hindZh = h => h?.result === 'target' ? (Number.isFinite(h.r) ? `${h.r >= 0 ? '+' : ''}${h.r.toFixed(2)}R` : '中 target') : h?.result === 'stop' ? '中 stop'
  : h?.filled === false ? '未入到價' : h?.filled ? '入咗，未有結果' : '未有結果';
export const liveZh = s => { const m = /^(\w+): (.*)$/s.exec(s ?? ''); return s === 'entered' ? '入咗' : m ? `${dec(m[1][0].toUpperCase() + m[1].slice(1))}：${rsn(m[2])}` : '冇紀錄'; };
export const side = d => (d === 1 || d === 'L' ? 'Long' : 'Short');
// Coming / Past label on the Picks wall toolbar (core/fred.mjs fredStatus().coming).
export const COMING = { none: '未畫', partial: '未畫齊', pending: '等入場', filled: '入咗', closed: '已平倉', cancelled: '取消咗', invalid: 'SL / Target 同一邊' };
// Trade review (core/review.mjs) of a closed plan / resolved Past setup: null when a good review is there, else its status.
// The nightly evaluator (bot/evaluate.mjs, 22:30 UTC) reviews every closed item; one reviewed before exit + 24 h (the stop-hunt
// window) is partial and re-run the next night (tagged REVIEW_PARTIAL); an error is retried the next night.
export const REVIEW_ST = { busy: '等今晚分析', error: '分析失敗，今晚再試' };
export const REVIEW_PARTIAL = '初步（平倉未夠 24 粒鐘）';
export const reviewSt = rv => rv?.error ? REVIEW_ST.error : rv ? null : REVIEW_ST.busy;
// review.zone: object, null (entry outside his OB / FVG) or 'unknown' (no marks snapshot).
export const zoneZh = z => z && typeof z === 'object' ? `${String(z.type).toUpperCase()} ${z.tf ?? ''} · ${z.widthAtr ?? '—'} ATR 闊`
  : z === 'unknown' ? '冇標記紀錄' : '唔喺你個 zone';

// Nightly setup evaluator (core/evaluate.mjs): diagnosis codes, outcomes and sources (Reviewer 每晚重點, 覆盤牆 history viewer).
export const CODE = { EDGE_TAP_NO_FILL: '掂到 zone 邊冇入到', NEVER_RETURNED: '價冇返嚟 zone', ZONE_BROKEN: 'zone 被 1h 收穿',
  STOP_IN_LIQUIDITY: 'SL 擺喺流動性入面', STOP_TOO_TIGHT_HUNT: 'SL 太緊俾人掃', TARGET_TOO_FAR: 'Target 太遠', CLEAN_WIN: '乾淨贏', CLEAN_LOSS: '乾淨輸' };
export const code = c => CODE[c] ?? String(c ?? '').replaceAll('_', ' ');
// closed = a trade without an evaluation that ended on neither TP nor SL (e.g. a time exit).
export const EVAL_OUT = { tp: '中 TP', sl: '中 SL', open: '未完', nofill: '冇入到', waiting: '等緊', closed: '已平倉' };
export const evalOut = o => EVAL_OUT[o] ?? String(o ?? '');
export const SOURCE = { pmr: 'PMR', smc: 'SMC', fred: '我' };

export const REC = { NEW_ENTRY_ALLOWED: '可以開新倉', REDUCE_ONLY: '只減唔加', CASH_PRIORITY: '現金優先' };
export const rec = r => REC[r] ?? String(r ?? '—').replaceAll('_', ' ');
export const ZONE = { Strong: '強', Healthy: '健康', Neutral: '中性', Weakening: '轉弱', Critical: '危險', 'Strong Bull': '強牛', Bull: '牛', Bear: '熊', 'Strong Bear': '強熊' };
export const zone = z => ZONE[z] ?? z ?? '';
export const LEVEL = { BROAD: '廣泛', MODERATE: '一般', NARROW: '狹窄', HIGH: '高', MEDIUM: '中', LOW: '低' };
export const lvl = v => LEVEL[v] ?? v ?? '—';
export const VERDICT = { NO_TRADES: '未有交易', COOL_DOWN: '冷靜期', REVIEW_REQUIRED: '要覆盤', WARN: '留意', OK: 'OK' };
export const verdict = v => VERDICT[v] ?? String(v ?? '').replaceAll('_', ' ');
export const OUTCOME = { MISSED_OPPORTUNITY: '錯過機會', GOOD_SKIP: '避得好', NEUTRAL: '中性', NO_DATA: '冇數據', FALSE_POSITIVE: '假訊號',
  FALSE_POSITIVE_SEVERE: '假訊號（嚴重）', REGIME_MISMATCH: '市況轉咗', TRUE_POSITIVE: '真訊號' };
export const outcome = o => OUTCOME[o] ?? (o ? String(o).replaceAll('_', ' ') : '等緊');
export const SEVERITY = { critical: '嚴重', warning: '警告', info: '提示' };
export const AXIS = { risk: '風險', execution: '執行', process: '流程', regime: '市況' };
export const ROOT = { risk_sizing: '風險 / 注碼', execution: '執行', market_environment: '市況', thesis_quality: '論點質素', randomness: '隨機' };
export const FIELD = { pattern: '1H 形態', side: '方向', poi: '15m POI', grade: 'Setup 級別', session: '時段', marks: '你嘅標記' };
export const FILTER = { 'Your MSS mark': '你嘅 MSS 標記', 'Your FVG / OB mark': '你嘅 FVG / OB 標記', 'Your marks': '你嘅標記', 'Approved rule': '你批咗嘅規則',
  'Net R:R < min': 'Net R:R 唔夠', Spread: '點差', 'Not in picks': '唔喺 picks', 'Max open': '持倉上限', 'Already in symbol': '已經有倉',
  'Size minimum': 'Size 下限', 'Trading off': '交易已關', 'Fred rejected': '你拒絕咗' };
export const filt = f => FILTER[f] ?? f;

// Grade items saved on trades before 2026-11-26 are English; newer ones come from core in Chinese.
const ITEM = [[/^Liquidity sweep at the retest$/, '回測時有 liquidity sweep'], [/^15m OB\/FVG confluence$/, '15m OB / FVG 重疊'],
  [/^Net R:R ([\d.-]+) \(≥ 3 is strong\)$/, 'Net R:R $1（≥ 3 算強）'], [/^Filled within 15 min of the signal$/, '訊號後 15 分鐘內成交'],
  [/^Signal during US regular hours$/, '訊號喺美股正常交易時段'], [/^Hit one of your same-direction FVG \/ OB marks$/, '中咗你同方向嘅 FVG / OB 標記'],
  [/^Time exit at a loss: no follow-through$/, '時間離場又蝕：冇 follow-through']];
export function item(t) { for (const [re, zh] of ITEM) if (re.test(t)) return t.replace(re, zh); return t; }

export const date = t => new Date(t).toLocaleDateString('en-CA');
