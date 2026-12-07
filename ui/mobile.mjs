// Phone view (Fred, 2026-12-06: 「我想係電話都開到，連到上workstation, 唔洗3D, 最主要功能想睇到心水牆同持倉」), m.html.
// Read only: it reads the shared state from the data repo with the same Sync settings as the desk (localStorage asd_sync)
// and never runs a cycle, so it never trades, never writes and never takes the desk from the cloud or a computer
// (invariant 4). Live prices are Aster mark prices (premiumIndex, every 15 s); the state is re-read every 60 s.
// Positions use the east wall's live cards (ui/live.mjs); the Picks wall chart is the desk's own Chart (ui/chart.mjs) with
// the traders' drawings (traderLayer), Fred's marks and the 15m / 1h / 4h H·L, view only (drag = pan, buttons = zoom).
import { store } from '../core/github.mjs';
import { normalize } from '../core/desk.mjs';
import { asterGet } from '../core/aster.mjs';
import { fredStatus, fredSummary, isClosed } from '../core/fred.mjs';
import { Chart, LS, TFS, esc, htfLegend, short } from './chart.mjs';
import { WHY, traderLayer } from './wall.mjs';
import { held, liveItems } from './live.mjs';
import { ago, fmt, hhmm, money, pct, statusColor } from './charts.mjs';
import * as zh from './zh.mjs';

const $ = s => document.querySelector(s);
const STATE_EVERY = 60_000, PRICE_EVERY = 15_000, CHART_EVERY = 30_000;
const TABS = ['pos', 'wall', 'sync'];
const WHO = { PMR: 'pmr', SMC: 'smc', '我': 'me' };

let sync = { repo: 'fredyu1996/aster-desk-data', branch: 'stocks-state', token: '', name: '', ...LS.get('asd_sync', {}) };
let state = null, loadErr = '', loadedAt = 0, busy = false;
let prices = {}, pricesAt = 0;
let tab = TABS.includes(LS.get('asd_m_tab', 'pos')) ? LS.get('asd_m_tab', 'pos') : 'pos';
let sel = LS.get('asd_m_sym', null), tfs = LS.get('asd_m_tf', {}), htfOn = LS.get('asd_htf', true) !== false;
let chart = null, draft = {};

const explain = m => m + ({ 401: '：token 錯咗或者過咗期。', 403: '：token 要有 data repo 嘅 Contents: Read。',
  404: '：睇下 repo 同 branch 個名啱唔啱，同埋 token 睇唔睇到個 data repo。' }[m.match(/HTTP (\d+)/)?.[1]] ?? '');
const signR = r => Number.isFinite(r) ? `${r >= 0 ? '+' : '−'}${Math.abs(r).toFixed(2)}R` : '—';
const tone = r => !Number.isFinite(r) ? '' : r >= 0 ? 'up' : 'down';
const sideZh = d => (d === 1 || d === 'L' ? 'Long' : 'Short');
const since = t => Date.now() - t < 60_000 ? '啱啱' : `${ago(t)}前`;
const when = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(t)}`; };

// Prices: the latest mark price, else the last cycle's price for watched symbols.
function scanMap() {
  const m = {};
  for (const [k, v] of Object.entries(prices)) m[k] = { price: v };
  for (const s of state?.scan ?? []) m[s.symbol] = { ...s, price: prices[s.symbol] ?? s.price };
  return m;
}
const view = () => ({ state, scanMap: scanMap(), fredMap: {} });

// Host for the shared Chart: view only (cursor tool, no marks added or erased).
const wall = {
  api: { state: () => state, scan: () => scanMap() },
  tool: () => 'cursor', dir: () => 'bull', layerOn: () => true, htfOn: () => htfOn,
  marksOf: sym => state?.marks?.[sym] ?? [],
  overlay: ch => traderLayer(wall, ch.sym),
  pastOf: sym => (state?.fred?.past ?? []).filter(q => q.symbol === sym).slice(-3),
  tfOf: sym => tfs[sym] ?? '15m',
  setActive() {}, addMark() {}, removeMark() {},
};

// ---------------- data ----------------
async function loadState() {
  if (!sync.token) return render();
  if (busy) return;
  busy = true; renderTop();
  try {
    const { state: s } = await store({ token: sync.token, repo: sync.repo, branch: sync.branch }).read();
    state = normalize(s); loadErr = ''; loadedAt = Date.now();
  } catch (e) { loadErr = explain(e.message); }
  finally { busy = false; }
  render();
}
async function loadPrices() {
  try {
    const rows = await asterGet('/fapi/v1/premiumIndex');
    for (const r of rows) if (Number.isFinite(+r.markPrice) && +r.markPrice > 0) prices[r.symbol] = +r.markPrice;
    pricesAt = Date.now();
  } catch { /* keep the last prices */ }
  if (state && tab === 'pos') renderPos();
  if (state && tab === 'wall') { renderInfo(); chart?.draw(); }
}

// ---------------- top bar ----------------
function lockText(L) {
  if (!L) return '未有人 trade 過';
  const who = L.by === 'browser' ? (L.name ?? '電腦') : L.by === 'handback' ? '雲端（交返緊）' : '雲端';
  return `${who}交易緊 · 上個 cycle ${since(L.t)}`;
}
function renderTop() {
  const el = $('#m-status');
  if (!sync.token) { el.className = 'm-status muted'; el.innerHTML = '<i></i>未連接'; return; }
  if (loadErr) { el.className = 'm-status down'; el.innerHTML = '<i></i>讀唔到共用戶口'; return; }
  if (!state) { el.className = 'm-status muted'; el.innerHTML = '<i></i>載入緊…'; return; }
  const L = state.lastCycle, stale = L && Date.now() - L.t > 20 * 60_000;
  el.className = `m-status ${stale ? 'warn' : 'up'}`;
  el.innerHTML = `<i></i>${esc(lockText(L))}`;
  $('#m-refresh').classList.toggle('spin', busy);
}

// ---------------- 持倉 ----------------
function recentClosed(s) {
  const pmr = s.trades.map(t => ({ who: 'PMR', symbol: t.symbol, direction: t.direction, r: t.r, exitAt: t.exitAt, why: zh.ex(t.reason) }));
  const smc = (s.smc?.trades ?? []).map(t => ({ who: 'SMC', symbol: t.symbol, direction: t.direction, r: t.r, exitAt: t.exitAt, why: t.reason ?? '' }));
  const me = (s.fred?.plans ?? []).filter(isClosed).map(p => ({ who: '我', symbol: p.symbol, direction: p.direction, r: p.r, exitAt: p.exitAt, why: zh.FRED_STATUS[p.status] ?? '' }));
  return [...pmr, ...smc, ...me].filter(t => Number.isFinite(t.exitAt)).sort((a, b) => b.exitAt - a.exitAt).slice(0, 8);
}
function itemRow(p) {
  const open = p.kind === 'OPEN', me = p.who === '我';
  const status = me ? (p.draft ? '等入場（等緊 cycle）' : zh.fredSt(p)) : open ? '持倉中' : '掛緊 limit';
  const right = open ? `<b class="m-r ${tone(p.r)}">${signR(p.r)}</b>`
    : me && Number.isFinite(p.gap) ? `<b class="m-r wait">差 ${Math.abs(p.gap).toFixed(2)}%</b>` : '<b class="m-r wait">等成交</b>';
  const meta = open ? `而家 ${fmt(p.now)} · 揸咗 ${held(p.entryAt)}`
    : me ? `而家 ${Number.isFinite(p.now) ? fmt(p.now) : '—'}` : `而家 ${fmt(p.now)}${p.plan?.expiresAt ? ` · ${hhmm(p.plan.expiresAt)} 前有效` : ''}`;
  return `<button class="m-item" data-sym="${esc(p.symbol)}">
    <span class="m-who ${WHO[p.who]}">${esc(p.who)}</span>
    <span class="m-name"><b>${esc(short(p.symbol))}</b> ${sideZh(p.direction)} · ${esc(status)}</span>${right}
    <span class="m-lv">入 ${fmt(p.fill ?? p.entry)} · SL ${fmt(p.stop)} · TP ${fmt(p.target)}</span>
    <span class="m-meta">${esc(meta)}${p.setup ? ` · ${esc(p.setup)}` : ''}</span></button>`;
}
function renderPos() {
  const el = $('#tab-pos');
  if (!state) return void (el.innerHTML = emptyState());
  const s = state, items = liveItems(view()), a = s.acct, m = s.smc, f = fredSummary(s.fred?.plans ?? []);
  const smcStart = m?.acct?.start ?? 1000, bots = items.filter(x => x.who !== '我'), mine = items.length - bots.length;
  $('#m-count').textContent = items.length || '';
  el.innerHTML = `
    <dl class="m-ledger">
      <div><dt>PMR</dt><dd>${money(a.equity)}</dd><dd class="${tone(a.equity - a.start)}">${pct((a.equity / a.start - 1) * 100)}</dd></div>
      <div><dt>SMC</dt><dd>${m?.equity != null ? money(m.equity) : '—'}</dd><dd class="${m?.equity != null ? tone(m.equity - smcStart) : ''}">${m?.equity != null ? pct((m.equity / smcStart - 1) * 100) : ''}</dd></div>
      <div><dt>我嘅 plan</dt><dd>${f.closed} 單收咗</dd><dd class="${tone(f.totalR)}">${f.closed ? signR(f.totalR) : '—'}</dd></div>
    </dl>
    <h2>而家 <span>${bots.filter(x => x.kind === 'OPEN').length} 持倉 · ${bots.filter(x => x.kind !== 'OPEN').length} 掛單${mine ? ` · 我 ${mine}` : ''}</span></h2>
    ${items.length ? `<div class="m-list">${items.map(itemRow).join('')}</div>`
      : '<p class="m-empty">兩個 Trader 而家都冇倉，亦冇掛單。去<button class="m-link" data-tab="wall">心水牆</button>睇下佢哋等緊邊幾隻。</p>'}
    <h2>最近平倉</h2>
    ${(() => { const rows = recentClosed(s); return rows.length ? `<ol class="m-closed">${rows.map(t => `<li data-sym="${esc(t.symbol)}">
      <span class="m-who ${WHO[t.who]}">${esc(t.who)}</span><span class="m-name"><b>${esc(short(t.symbol))}</b> ${sideZh(t.direction)}</span>
      <b class="m-r ${tone(t.r)}">${signR(t.r)}</b><span class="m-meta">${when(t.exitAt)}${t.why ? ` · ${esc(t.why)}` : ''}</span></li>`).join('')}</ol>`
      : '<p class="m-empty">未有平倉紀錄。</p>'; })()}
    <p class="m-foot">價錢係 Aster mark price，${pricesAt ? `${since(pricesAt)}更新` : '載入緊'}；R 未計手續費。戶口 ${loadedAt ? `${since(loadedAt)}讀` : ''}。</p>`;
}

// ---------------- 心水牆 ----------------
function pickList() {
  const picks = [...(state?.picks ?? [])];
  // a held symbol or one opened from 持倉 that is not on the wall still gets a chip
  if (sel && !picks.some(p => p.symbol === sel)) picks.push({ symbol: sel, why: 'other' });
  return picks;
}
function renderWall() {
  const el = $('#tab-wall');
  if (!state) { chart?.ro.disconnect(); chart = null; return void (el.innerHTML = emptyState()); }
  const picks = pickList();
  if (!sel || !picks.some(p => p.symbol === sel)) sel = picks[0]?.symbol ?? null;
  if (!el.querySelector('.m-chips')) {
    el.innerHTML = `<div class="m-chips" role="tablist" aria-label="心水牆嘅股"></div><div class="m-chart-slot"></div><div class="m-info"></div>`;
  }
  el.querySelector('.m-chips').innerHTML = picks.map(p => {
    const on = p.symbol === sel, c = p.status ? statusColor(p.status) : null;
    return `<button role="tab" aria-selected="${on}" class="m-chip${on ? ' on' : ''}" data-pick="${esc(p.symbol)}">
      <b>${esc(short(p.symbol))}</b><small>${esc(WHY[p.why] ?? (p.why === 'other' ? '其他' : p.why ?? ''))}</small>${c ? `<i style="background:${c}"></i>` : ''}</button>`;
  }).join('');
  if (!sel) { el.querySelector('.m-chart-slot').innerHTML = '<p class="m-empty">心水牆未有股。等下一個 cycle。</p>'; return; }
  if (!chart || chart.sym !== sel) buildChart();
  renderInfo();
  chart?.draw();
}
function buildChart() {
  chart?.ro.disconnect();
  const slot = $('#tab-wall .m-chart-slot');
  slot.innerHTML = `<article class="m-chart" data-sym="${esc(sel)}">
    <div class="m-chart-head"><b class="m-chart-sym">${esc(short(sel))}</b><span class="m-chart-st"></span></div>
    <div class="cw-tfs" role="group" aria-label="時框">${TFS.map(t => `<button data-tf="${t}">${t}</button>`).join('')}</div>
    <div class="cw-fig"><canvas aria-label="${esc(short(sel))} K 線圖"></canvas><div class="cw-hud"></div></div>
    <div class="m-tools">
      <button data-z="out" aria-label="縮細">−</button><button data-z="in" aria-label="放大">＋</button><button data-z="reset">最新</button>
      <button data-z="htf" aria-pressed="${htfOn}">H·L</button>
    </div>
    <div class="m-legend">${htfOn ? htfLegend() : ''}</div></article>`;
  chart = new Chart(wall, slot.querySelector('.m-chart'), sel);
}
function renderInfo() {
  const el = $('#tab-wall .m-info');
  if (!el || !state || !sel) return;
  const s = state, sc = scanMap()[sel], pick = s.picks.find(p => p.symbol === sel), rows = [];
  const st = sc?.status ?? pick?.status;
  const head = $('#tab-wall .m-chart-st');
  if (head) head.innerHTML = `${Number.isFinite(sc?.price) ? `<span class="m-px">${fmt(sc.price)}</span>` : ''}${st ? `<span style="color:${statusColor(st)}">${esc(zh.st(st))}</span>` : ''}`;
  if (pick) rows.push(['點解喺度', WHY[pick.why] ?? pick.why]);
  if (sc?.status) rows.push(['PMR', `${zh.st(sc.status)}${sc.reason ? ` · ${zh.rsn(sc.reason)}` : ''}`]);
  if (sc?.anchor) rows.push(['1H 形態', `${zh.pat(sc.anchor.type)} ${sc.anchor.direction === 1 ? '↑' : '↓'} · 突破位 ${fmt(sc.anchor.boundary)} · 1H target ${fmt(sc.anchor.target)}`]);
  if (sc?.poi) rows.push(['15m POI', `${sc.poi.type} ${fmt(sc.poi.lo)} – ${fmt(sc.poi.hi)}`]);
  for (const p of liveItems(view()).filter(x => x.symbol === sel)) {
    const what = p.who === '我' ? zh.fredSt(p) : p.kind === 'OPEN' ? '持倉中' : '掛緊 limit';
    rows.push([p.who === '我' ? '我嘅 plan' : `${p.who} Trader`, `${sideZh(p.direction)} ${what} · 入 ${fmt(p.fill ?? p.entry)} · SL ${fmt(p.stop)} · TP ${fmt(p.target)}${p.kind === 'OPEN' ? ` · ${signR(p.r)}` : ''}`]);
  }
  const cand = (s.smc?.scan?.cands ?? []).find(c => `${c.b}USDT` === sel);
  if (cand && !s.smc?.acct?.pos?.[sel]) rows.push(['SMC 見到', `${sideZh(cand.side)} · ${cand.tf} ${cand.zone} · 質素 ${cand.q ?? '—'}${cand.skip ? ` · 冇入：${cand.skip}` : ''}`]);
  const f = fredStatus(s, sel);
  if (f.coming !== 'none' || f.past) rows.push(['你嘅標記', `Coming · ${zh.COMING[f.coming] ?? f.coming}${f.past ? ` · Past ×${f.past}` : ''}`]);
  el.innerHTML = `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <p class="m-foot">撳住 chart 左右拖 = 睇返之前；上下掃 = 碌頁。畫標記、pin 同 skip 要喺電腦版做。</p>`;
}

// ---------------- 同步 ----------------
function renderSync() {
  const el = $('#tab-sync'), f = (k, label, extra = '') => `<label>${label}<input data-f="${k}" ${extra} value="${esc(draft[k] ?? (k === 'token' ? '' : sync[k] ?? ''))}"></label>`;
  const L = state?.lastCycle, C = state?.cloud;
  el.innerHTML = `
    <h2>共用戶口</h2>
    ${sync.token ? `<dl class="m-kv">
      <div><dt>Data repo</dt><dd>${esc(sync.repo)} · ${esc(sync.branch)}</dd></div>
      <div><dt>狀態</dt><dd class="${loadErr ? 'down' : ''}">${esc(loadErr || (loadedAt ? `${since(loadedAt)}讀咗` : '載入緊…'))}</dd></div>
      ${L ? `<div><dt>邊個 trade</dt><dd>${esc(lockText(L))}</dd></div>` : ''}
      ${C ? `<div><dt>雲端</dt><dd>run ${esc(C.run ?? '—')} · ${since(C.t)} · PMR ${C.open} 持倉 ${C.pending} 掛單 · SMC ${C.smc?.open ?? 0} 持倉</dd></div>` : ''}
    </dl>` : '<p class="m-empty">未連接。填返同電腦版 ☁ 同步一樣嘅 data repo 同 token。</p>'}
    <form class="m-form" autocomplete="off">
      ${f('repo', 'Data repo（owner/name）', 'autocapitalize="off" spellcheck="false"')}
      ${f('branch', 'Branch', 'autocapitalize="off" spellcheck="false"')}
      ${f('token', 'GitHub token（只存喺呢部電話）', `type="password" autocapitalize="off" placeholder="${sync.token ? '•••••••• 已存，留空就照用' : 'github_pat_…'}"`)}
      <div class="m-acts"><button type="submit" class="m-primary">${sync.token ? '重新連接' : '連接'}</button>${sync.token ? '<button type="button" data-forget>刪走 token</button>' : ''}</div>
    </form>
    <p class="m-note">手機版只係睇：唔會行 cycle、唔會落單，亦唔會搶走雲端或者電腦嘅交易權。Token 用 fine-grained，淨係揀個 data repo，Contents: Read 就夠。唔好貼落 chat。</p>
    <p class="m-note"><a href="index.html?3d=1">開返 3D 交易室</a></p>`;
}

// ---------------- shell ----------------
function emptyState() {
  if (!sync.token) return '<div class="m-empty big"><p>未連接共用戶口。</p><button class="m-primary" data-tab="sync">去連接</button></div>';
  if (loadErr) return `<div class="m-empty big"><p>${esc(loadErr)}</p><button class="m-primary" data-tab="sync">睇下設定</button></div>`;
  return '<p class="m-empty">載入緊…</p>';
}
function setTab(t) {
  tab = TABS.includes(t) ? t : 'pos'; LS.set('asd_m_tab', tab);
  for (const k of TABS) {
    $(`#tab-${k}`).hidden = k !== tab;
    const b = $(`[data-tab-btn="${k}"]`); b.setAttribute('aria-current', k === tab ? 'page' : 'false');
  }
  render();
  scrollTo({ top: 0 });
}
function render() {
  renderTop();
  if (tab === 'pos') renderPos();
  else if (tab === 'wall') renderWall();
  else renderSync();
  if (tab !== 'pos' && state) $('#m-count').textContent = liveItems(view()).length || '';
}
function openSymbol(sym) { sel = sym; LS.set('asd_m_sym', sel); setTab('wall'); }

document.addEventListener('click', e => {
  const t = e.target.closest('[data-tab-btn],[data-tab]');
  if (t) return setTab(t.dataset.tabBtn ?? t.dataset.tab);
  const row = e.target.closest('#tab-pos [data-sym]');
  if (row) return openSymbol(row.dataset.sym);
  const pick = e.target.closest('[data-pick]');
  if (pick) { sel = pick.dataset.pick; LS.set('asd_m_sym', sel); renderWall(); pick.scrollIntoView({ inline: 'nearest', block: 'nearest' }); return; }
  const tf = e.target.closest('#tab-wall .cw-tfs [data-tf]');
  if (tf && chart) { tfs[chart.sym] = tf.dataset.tf; LS.set('asd_m_tf', tfs); chart.setTf(tf.dataset.tf); return; }
  const z = e.target.closest('[data-z]');
  if (z && chart) {
    const k = z.dataset.z;
    if (k === 'in') chart.zoom(1.35); else if (k === 'out') chart.zoom(1 / 1.35); else if (k === 'reset') chart.reset();
    else if (k === 'htf') { htfOn = !htfOn; LS.set('asd_htf', htfOn); z.setAttribute('aria-pressed', htfOn); $('#tab-wall .m-legend').innerHTML = htfOn ? htfLegend() : ''; chart.draw(); }
    return;
  }
  if (e.target.closest('#m-refresh')) { loadState(); loadPrices(); return; }
  if (e.target.closest('[data-forget]')) {
    sync = { ...sync, token: '' }; LS.set('asd_sync', sync); state = null; loadErr = ''; draft = {}; chart?.ro.disconnect(); chart = null; render();
  }
});
document.addEventListener('input', e => { const k = e.target.dataset?.f; if (k) draft[k] = e.target.value; });
document.addEventListener('submit', e => {
  e.preventDefault();
  const repo = String(draft.repo ?? sync.repo).trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  const token = String(draft.token ?? '').trim() || sync.token;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { loadErr = 'Repo 要似 owner/name 咁寫。'; return renderSync(); }
  if (!token) { loadErr = '未貼 token。'; return renderSync(); }
  sync = { ...sync, repo, token, branch: String(draft.branch ?? sync.branch).trim() || 'stocks-state', name: sync.name || 'Phone' };
  if (typeof sync.on !== 'boolean') sync.on = true; // the 3D desk on this browser reads the same settings
  LS.set('asd_sync', sync); draft = {}; loadErr = ''; state = null;
  document.activeElement?.blur?.();
  setTab('pos'); loadState(); loadPrices();
});

let timers = [];
function startTimers() {
  stopTimers();
  timers = [setInterval(loadState, STATE_EVERY), setInterval(loadPrices, PRICE_EVERY), setInterval(() => { if (tab === 'wall') chart?.load(); }, CHART_EVERY)];
}
function stopTimers() { for (const t of timers) clearInterval(t); timers = []; }
// A phone suspends background tabs: stop polling while hidden, catch up at once when it comes back.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return stopTimers();
  startTimers();
  if (Date.now() - loadedAt > 20_000) loadState();
  loadPrices(); if (tab === 'wall') chart?.load();
});

setTab(tab);
loadState(); loadPrices(); startTimers();
window.__mobile = { get state() { return state; }, get chart() { return chart; } };
