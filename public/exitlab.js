import { tokenParam } from './js/kiteinst.js';
import { practiceTabs, tradeResult, fwdOf } from './practice.js';
// 🧪 Exit Lab — same practice entries, different exits.
// Every practice trade keeps its entry bar, entry price and initial stop, so we can replay
// it under other exit rules and see what the stock did after you got out. Everything is
// measured in R (per share, against the initial stop), so trades you sized down count the
// same as full-size ones.

// ---------------------------------------------------------------------------
// Pure engine (also used by tests)
// ---------------------------------------------------------------------------
const dirOf = (side) => (side === 'SHORT' ? -1 : 1);

/** Risk per share of a trade, or null when it had no initial stop. */
export function riskPerShare(t) {
  return t?.initialStop != null && t.entryPrice != null && t.entryPrice !== t.initialStop ? Math.abs(t.entryPrice - t.initialStop) : null;
}
const rAt = (t, price) => ((price - t.entryPrice) * dirOf(t.side)) / riskPerShare(t);
// Your real result, including adds and partial sales (R against the original entry's risk).
export const actualR = (t) => (t.exits?.length ? tradeResult(t).r : rAt(t, t.exitPrice));
/**
 * Your exits applied to the first buy only: each sale's price, weighted by the share of the
 * position it sold. The other rules replay the first buy only, so this is the fair yardstick —
 * adds would otherwise give "your exits" a head start. Same as actualR when there were no adds.
 */
export function unitR(t) {
  const rps = riskPerShare(t); if (rps == null) return null;
  if (!t.exits?.length) return t.exitPrice != null ? rAt(t, t.exitPrice) : null;
  const sold = t.exits.reduce((a, e) => a + e.qty, 0); if (!sold) return null;
  return t.exits.reduce((a, e) => a + (e.qty / sold) * rAt(t, e.price), 0);
}
const hasAdds = (t) => (t.units?.length || 1) > 1;
// Where you finally got out: the last sale for scaled trades.
const lastExit = (t) => t.exits?.at(-1)?.price ?? t.exitPrice;

/** EMA of closes, aligned to the candles (null until there are n bars). */
export function emaValues(cs, n) {
  const k = 2 / (n + 1); let prev = null;
  return cs.map((c, i) => {
    if (i < n - 1) return null;
    prev = prev == null ? cs.slice(0, n).reduce((a, x) => a + x[4], 0) / n : c[4] * k + prev * (1 - k);
    return prev;
  });
}

/** Best and worst open profit (in R) while the trade was on, and how much of the best you kept. */
export function excursion(t, cs) {
  const rps = riskPerShare(t); if (rps == null || t.entryBar == null || t.exitBar == null) return null;
  const d = dirOf(t.side); let best = 0; let worst = 0;
  for (let i = t.entryBar; i <= Math.min(t.exitBar, cs.length - 1); i++) {
    const [, , h, l] = cs[i];
    best = Math.max(best, ((d > 0 ? h : l) - t.entryPrice) * d / rps);
    worst = Math.min(worst, ((d > 0 ? l : h) - t.entryPrice) * d / rps);
  }
  // Best open profit is per share of the first buy, so compare it with your exits on that buy.
  const actual = unitR(t); const real = actualR(t);
  // Capture only means something when you didn't lose: blank for losing trades.
  return { best, worst, actual, real, capture: best > 0.25 && actual >= 0 ? Math.min(1, actual / best) : null };
}

/**
 * What the stock did after you got out, in R from your exit price (positive = it kept going
 * your way). `at[h]` is the close h bars after the exit; `run` is the best move within the
 * longest horizon. Null where the data runs out.
 */
export function afterExit(t, cs, horizons = [21, 42, 63]) {
  const rps = riskPerShare(t); if (rps == null || t.exitBar == null) return null;
  const d = dirOf(t.side); const x = t.exitBar; const H = Math.max(...horizons);
  const at = {};
  const px = lastExit(t);
  for (const h of horizons) at[h] = cs[x + h] ? ((cs[x + h][4] - px) * d) / rps : null;
  let run = null; let dip = null;
  if (cs[x + 1]) {
    run = 0; dip = 0;
    for (let i = x + 1; i <= Math.min(x + H, cs.length - 1); i++) {
      const [, , h, l] = cs[i];
      run = Math.max(run, ((d > 0 ? h : l) - px) * d / rps);
      dip = Math.min(dip, ((d > 0 ? l : h) - px) * d / rps);
    }
  }
  return { at, run, dip, barsAfter: Math.max(0, cs.length - 1 - x) };
}

/** The exit rules the lab compares. `n` = time limit, `p` = no-progress check (both in bars). */
export function exitRules({ n = 21, p = 15, iv = 'day' } = {}) {
  const b = iv === 'day' ? 'day' : 'bar';
  return [
    { id: 'actual', label: 'Your actual exits', note: 'What you really did, on the first buy (adds left out so every rule starts equal)' },
    { id: 'noprog', label: `Your exits + time stop (out if not +1R by ${b} ${p})`, note: 'Frees capital from trades that go nowhere', p },
    { id: 'cap', label: `Your exits, but out by ${b} ${n} at the latest`, note: 'Answers "what if I always exit after a month?"', n },
    { id: 'ema20', label: 'Initial stop, then exit on a close below the 20 EMA', note: 'Faster trail', ema: 20 },
    { id: 'ema50', label: 'Initial stop, then exit on a close below the 50 EMA', note: 'Slower trail — holds big trends longer', ema: 50 },
    { id: 'half2', label: 'Book half at +2R, stop to breakeven, trail the rest on the 20 EMA', note: 'Partial profits', ema: 20 },
    { id: 'tgt3', label: 'Initial stop, fixed target at +3R', note: 'No trailing' },
    { id: 'tgt2', label: 'Initial stop, fixed target at +2R', note: 'No trailing' },
  ];
}

/**
 * Replay one trade under an exit rule. Returns { r, bars, exitBar, reason, open }.
 * `open` means the data ran out before the rule exited (closed at the last close).
 * Fills follow the replay engine: gaps through a stop/target fill at the open, a bar that
 * touches both is assumed to hit the stop first, and on the entry bar only the stop counts.
 */
export function simulate(t, cs, rule, emaCache = {}) {
  const rps = riskPerShare(t); if (rps == null || t.entryBar == null || !cs[t.entryBar]) return null;
  const d = dirOf(t.side); const e = t.entryBar; const E = t.entryPrice;
  const R = (px) => ((px - E) * d) / rps;
  const out = (r, i, reason, open = false) => ({ r, bars: Math.max(1, i - e), exitBar: i, reason, open });
  const actual = () => (t.exitBar != null && t.exitPrice != null ? out(unitR(t), t.exitBar, t.exitReason || 'Exit') : null);
  const last = cs.length - 1;

  if (rule.id === 'actual') return actual();

  if (rule.id === 'cap' || rule.id === 'noprog') {
    const a = actual(); if (!a) return null;
    const lim = e + (rule.id === 'cap' ? rule.n : rule.p);
    if (t.exitBar <= lim || !cs[lim]) return a; // you were out before the limit (or no data to say otherwise)
    if (rule.id === 'noprog') {
      let bestClose = -Infinity;
      for (let i = e; i <= lim; i++) bestClose = Math.max(bestClose, R(cs[i][4]));
      if (bestClose >= 1) return a; // it made progress — keep your own exit
    }
    // Part sales you made before the limit stand; the rest goes at the limit bar's close.
    const sold = (t.exits || []).reduce((s, x) => s + x.qty, 0);
    let banked = 0; let left = 1;
    if (sold) for (const x of t.exits) if (x.bar != null && x.bar <= lim) { const f = x.qty / sold; banked += f * R(x.price); left -= f; }
    return out(banked + Math.max(0, left) * R(cs[lim][4]), lim, rule.id === 'cap' ? 'Time limit' : 'No progress');
  }

  const ema = rule.ema ? (emaCache[rule.ema] ||= emaValues(cs, rule.ema)) : null;
  const tgtR = rule.id === 'tgt3' ? 3 : rule.id === 'tgt2' ? 2 : rule.id === 'half2' ? 2 : null;
  let stop = t.initialStop; let size = 1; let banked = 0; let exitNext = false;
  for (let i = e; i <= last; i++) {
    const [, o, h, l, c] = cs[i];
    if (exitNext) return out(banked + size * R(o), i, 'Trail');
    // Stop
    if (d > 0 ? o <= stop : o >= stop) { if (i > e) return out(banked + size * R(o), i, 'Stop (gap)'); }
    if (d > 0 ? l <= stop : h >= stop) return out(banked + size * R(stop), i, size < 1 ? 'Breakeven stop' : 'Stop');
    // Target (not on the entry bar: we can't know it came after the fill)
    if (tgtR != null && size === 1 && i > e) {
      const tp = E + d * tgtR * rps;
      const gap = d > 0 ? o >= tp : o <= tp; const hit = d > 0 ? h >= tp : l <= tp;
      if (gap || hit) {
        const fill = gap ? o : tp;
        if (rule.id !== 'half2') return out(R(fill), i, gap ? 'Target (gap)' : 'Target');
        banked = 0.5 * R(fill); size = 0.5; stop = E; // half booked, rest at breakeven
      }
    }
    // Trailing exit on a close through the EMA → out at the next open
    if (ema && i > e && ema[i] != null && (d > 0 ? c < ema[i] : c > ema[i])) {
      if (rule.id !== 'half2' || size < 1) exitNext = true;
    }
  }
  return out(banked + size * R(cs[last][4]), last, 'Data end', true);
}

/** Totals for a list of simulated results, in the order the trades were taken. */
export function ruleStats(results, barsPerMonth = 21) {
  const rs = results.filter(Boolean);
  if (!rs.length) return null;
  const total = rs.reduce((a, x) => a + x.r, 0);
  const bars = rs.reduce((a, x) => a + x.bars, 0);
  let streak = 0; let worstStreak = 0; let eq = 0; let peak = 0; let dd = 0;
  for (const x of rs) {
    streak = x.r < 0 ? streak + 1 : 0; worstStreak = Math.max(worstStreak, streak);
    eq += x.r; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak);
  }
  return {
    n: rs.length, total, avg: total / rs.length, winRate: rs.filter((x) => x.r > 0).length / rs.length,
    avgBars: bars / rs.length, perMonth: bars ? total / (bars / barsPerMonth) : null,
    worstStreak, maxDD: dd, open: rs.filter((x) => x.open).length,
  };
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------
let ctx;
export function initExitLab(c) { ctx = c; }

const CANDLES = new Map(); // session id → extended candles (null = load failed, retried next visit)
let loading = null;
const nf0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const rfmt = (v, dp = 2) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(dp)}R`);
const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const IV_LABEL = { day: 'Daily', '60minute': 'Hourly', '15minute': '15-min', '5minute': '5-min' };
const unit = (iv) => (iv === 'day' ? 'trading days' : 'bars');
const median = (a) => { const s = a.filter((v) => v != null).sort((x, y) => x - y); if (!s.length) return null; const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function opts() {
  try { return { n: 21, p: 15, iv: 'day', ...JSON.parse(localStorage.getItem('tq-exitlab') || '{}') }; } catch { return { n: 21, p: 15, iv: 'day' }; }
}
function setOpts(o) { try { localStorage.setItem('tq-exitlab', JSON.stringify(o)); } catch { /* private mode */ } }

const labSessions = (iv) => (ctx.state().practice?.sessions || [])
  .filter((s) => s.status === 'done' && s.interval === iv && (s.trades || []).some((t) => riskPerShare(t) != null))
  .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

export function pageExitLab() {
  return `<div class="page-h"><div><h1>🎮 Practice</h1><p>Same entries, different exits — find the exit style that suits your setup, and see what stocks did after you got out.</p></div></div>
  ${practiceTabs('exitlab')}
  <div id="el-root"><div class="card"><div class="chart-loading" style="height:200px">Loading…</div></div></div>`;
}

export async function mountExitLab() {
  const root = document.getElementById('el-root'); if (!root) return;
  const o = opts();
  const all = (ctx.state().practice?.sessions || []).filter((s) => s.status === 'done' && (s.trades || []).length);
  const ivs = [...new Set(all.map((s) => s.interval))];
  if (!all.length) { root.innerHTML = '<div class="card empty"><div class="big">🧪</div><h2>No practice trades yet</h2><p>Play a few replays first — Exit Lab re-runs your practice trades under different exit rules.</p></div>'; return; }
  if (!ivs.includes(o.iv)) o.iv = ivs[0];
  const k = ctx.kite();
  if (!k.connected && !k.mock) { root.innerHTML = '<div class="card empty"><div class="big">🔌</div><h2>Kite needed</h2><p>Exit Lab reloads the candles for each practice trade. Connect Kite in <a href="#/settings">Settings</a>.</p></div>'; return; }
  const sessions = labSessions(o.iv);
  const need = sessions.filter((s) => CANDLES.get(s.id) == null);
  if (need.length) {
    if (!loading) loading = loadAll(need).finally(() => { loading = null; });
    root.innerHTML = `<div class="card"><div class="chart-loading" style="height:200px" id="el-prog">Loading candles for ${need.length} sessions…</div></div>`;
    await loading;
    if (!document.getElementById('el-root')) return;
  }
  render(ivs);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadAll(list) {
  let done = 0;
  for (const s of list) {
    const qs = new URLSearchParams({ exchange: s.exchange, symbol: s.symbol, interval: s.interval, start: s.start, extend: '1' });
    if (fwdOf(s)) qs.set('fwd', fwdOf(s));
    // Kite allows ~3 history calls a second: on an error (usually 429), wait and try again.
    for (let n = 0; n < 3; n++) {
      try {
        const data = await ctx.api(`/api/practice/candles?${qs}${await tokenParam(s.exchange, s.symbol)}`);
        CANDLES.set(s.id, data.candles || []); break;
      } catch { CANDLES.set(s.id, null); if (n < 2) await sleep(1500 * 2 ** n); }
    }
    done++;
    const p = document.getElementById('el-prog'); if (p) p.textContent = `Loading candles… ${done}/${list.length}`;
  }
}

/** Every trade with its candles, simulated under each rule. */
export function analyse(sessions, candlesOf, o) {
  const rules = exitRules(o);
  const rows = []; let skipped = 0; let noData = 0;
  for (const s of sessions) {
    const cs = candlesOf(s); const cache = {};
    for (const t of s.trades || []) {
      if (riskPerShare(t) == null || t.entryBar == null) { skipped++; continue; }
      if (!cs || !cs[t.entryBar]) { noData++; continue; }
      rows.push({ s, t, ex: excursion(t, cs), after: afterExit(t, cs, [o.n, o.n * 2, o.n * 3]), sims: Object.fromEntries(rules.map((r) => [r.id, simulate(t, cs, r, cache)])) });
    }
  }
  const stats = rules.map((r) => ({ rule: r, st: ruleStats(rows.map((x) => x.sims[r.id])) }));
  return { rules, rows, stats, skipped, noData };
}

function render(ivs) {
  const root = document.getElementById('el-root'); if (!root) return;
  const o = opts();
  if (!ivs.includes(o.iv)) o.iv = ivs[0];
  const { rows, stats, skipped, noData } = analyse(labSessions(o.iv), (s) => CANDLES.get(s.id), o);
  const u = unit(o.iv);
  const valid = stats.filter((x) => x.st);
  const bestPM = Math.max(...valid.map((x) => x.st.perMonth ?? -Infinity));
  const bestTot = Math.max(...valid.map((x) => x.st.total));
  const H = [o.n, o.n * 2, o.n * 3];
  const afterLong = rows.map((x) => x.after?.at[H[2]]).filter((v) => v != null);
  const leftBig = rows.filter((x) => x.after?.run != null && x.after.run >= 2).length;
  const caps = rows.map((x) => x.ex?.capture).filter((v) => v != null);
  const dataEnd = rows.filter((x) => x.t.exitReason === 'Session end').length;
  const mock = ctx.kite().mock;

  root.innerHTML = `
  <section class="card" style="margin-bottom:16px"><form id="el-form" class="row wrap" style="gap:16px;align-items:flex-end">
    <div class="field"><label>Candles</label><select class="input" name="iv">${ivs.map((v) => `<option value="${v}" ${v === o.iv ? 'selected' : ''}>${IV_LABEL[v]}</option>`).join('')}</select></div>
    <div class="field"><label>Time limit (${u})</label><input class="input num" type="number" min="2" max="250" name="n" value="${o.n}" style="width:110px"></div>
    <div class="field"><label>No-progress check (${u})</label><input class="input num" type="number" min="2" max="250" name="p" value="${o.p}" style="width:110px"></div>
    <div class="faint" style="font-size:12px;max-width:420px;padding-bottom:6px">${o.iv === 'day' ? '21 trading days ≈ 1 month. ' : ''}All results are in R against each trade's initial stop, so trades you sized down count the same as full-size ones.</div>
  </form></section>
  ${mock ? '<div class="card" style="margin-bottom:16px"><b class="gold">Demo candles</b> — these are random, so the numbers below are meaningless until you connect Kite.</div>' : ''}

  <div class="kpis" style="margin-bottom:16px">
    ${[['Trades tested', rows.length, [skipped ? `${skipped} skipped (no stop)` : '', noData ? `<span class="neg">${noData} couldn't load</span> <button type="button" class="btn sm ghost" id="el-retry">Retry</button>` : ''].filter(Boolean).join(' · ') || `${IV_LABEL[o.iv]} replays`],
      ['Kept of best open profit', pct(median(caps)), 'median, winning & breakeven trades'],
      [`${H[2]} ${u} after exit`, `<span class="${cls(median(afterLong))}">${rfmt(median(afterLong))}</span>`, 'median move after you got out'],
      ['Ran +2R or more after exit', `${leftBig}/${rows.filter((x) => x.after?.run != null).length}`, `within ${H[2]} ${u}`],
      ['Ended by data running out', dataEnd, 'replay window ended, not your exit'],
      ['Sample size', rows.length < 50 ? '<span class="gold">Small</span>' : 'OK', rows.length < 50 ? 'treat as a hint, not proof' : `${rows.length} trades`]]
    .map(([k, v, s]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('')}
  </div>

  <section class="card" style="margin-bottom:16px"><header class="card-h"><h3>Exit rules compared</h3><span class="sub">same ${rows.length} entries</span></header>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Exit rule</th><th class="r">Total R</th><th class="r">Avg R</th><th class="r">Win %</th><th class="r">Avg held</th><th class="r" title="Total R ÷ months spent in trades — how fast the rule makes money">R / month held</th><th class="r" title="Longest run of losing trades">Worst losing run</th><th class="r" title="Deepest fall from a peak, taking the trades one after another">Max drawdown</th></tr></thead><tbody>
    ${stats.map(({ rule, st }) => !st ? '' : `<tr${rule.id === 'actual' ? ' style="background:var(--bg-2)"' : ''}><td style="white-space:normal"><b>${rule.label}</b><div class="faint" style="font-size:11.5px">${rule.note}${st.open ? ` · ${st.open} still open when data ended (closed at last price)` : ''}</div></td>
      <td class="r num ${cls(st.total)}">${rfmt(st.total, 1)}${st.total === bestTot ? ' 🏆' : ''}</td><td class="r num ${cls(st.avg)}">${rfmt(st.avg)}</td><td class="r num">${pct(st.winRate)}</td>
      <td class="r num">${nf0.format(st.avgBars)} ${o.iv === 'day' ? 'd' : 'bars'}</td><td class="r num ${cls(st.perMonth)}"><b>${rfmt(st.perMonth)}</b>${st.perMonth === bestPM ? ' ⚡' : ''}</td>
      <td class="r num">${st.worstStreak}</td><td class="r num neg">${rfmt(st.maxDD, 1)}</td></tr>`).join('')}
    </tbody></table></div>
    ${(() => { const add = rows.filter((x) => hasAdds(x.t)); if (!add.length) return ''; const real = add.reduce((a, x) => a + (x.ex?.real ?? 0), 0); const unit = add.reduce((a, x) => a + (x.ex?.actual ?? 0), 0);
      return `<div class="faint" style="font-size:12px;margin-top:10px">➕ ${add.length} trade${add.length > 1 ? 's' : ''} had adds. With the adds you made <b class="${cls(real)}">${rfmt(real, 1)}</b> on them, vs <b class="${cls(unit)}">${rfmt(unit, 1)}</b> on the first buy alone — that difference is what pyramiding earned (or cost), separate from your exits.</div>`; })()}
    <div class="faint" style="font-size:12px;margin-top:10px">🏆 most total R · ⚡ fastest (most R per month in trades). Pick a rule now and test it on your next 30 trades before switching — the best rule on a small sample often just fits those trades.</div>
  </section>

  <section class="card"><header class="card-h"><h3>Trade by trade: did you leave money on the table?</h3><span class="sub">R from your exit price · + means the stock kept going your way</span></header>
    <div class="table-wrap"><table class="tbl"><thead><tr><th>Instrument</th><th>Exit</th><th class="r">Held</th><th class="r" title="Your exits on the first buy">Your R</th><th class="r" title="Best open profit while you held">Best open</th><th class="r" title="Share of the best open profit you kept">Kept</th>
      ${H.map((h) => `<th class="r">+${h} ${o.iv === 'day' ? 'd' : 'bars'}</th>`).join('')}<th class="r" title="Best move after exit within ${H[2]} ${u}">Best run after</th><th></th></tr></thead><tbody>
    ${[...rows].reverse().map((x) => {
      const a = x.after; const run = a?.run; const tag = x.t.exitReason === 'Session end' ? '<span class="pill" title="The replay window ended — not your decision">⏹ data end</span>'
        : run != null && run >= 3 ? '<span class="pill neg">left a lot</span>' : run != null && run < 1 && (a.at[H[2]] ?? 0) < 0 ? '<span class="pill pos">good exit</span>' : '';
      return `<tr><td><span class="sym">${ctx.esc(x.s.symbol)}</span> <span class="faint">${new Date(x.s.start).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })}</span></td>
        <td class="faint">${ctx.esc(x.t.exitReason || '')}</td><td class="r num">${x.sims.actual?.bars ?? '—'}</td>
        <td class="r num ${cls(x.ex?.actual)}">${rfmt(x.ex?.actual)}${hasAdds(x.t) ? `<div class="faint" style="font-size:11px" title="Including your adds">with adds ${rfmt(x.ex?.real)}</div>` : ''}</td><td class="r num">${rfmt(x.ex?.best)}</td><td class="r num">${pct(x.ex?.capture)}</td>
        ${H.map((h) => `<td class="r num ${cls(a?.at[h])}">${rfmt(a?.at[h])}</td>`).join('')}
        <td class="r num ${cls(run)}">${rfmt(run)}</td><td>${tag}</td></tr>`;
    }).join('')}
    </tbody></table></div></section>`;

  document.getElementById('el-retry')?.addEventListener('click', () => mountExitLab());
  const f = document.getElementById('el-form');
  f.addEventListener('change', () => {
    const n = Math.max(2, Math.min(250, Math.round(Number(f.n.value) || 21)));
    const p = Math.max(2, Math.min(250, Math.round(Number(f.p.value) || 15)));
    const iv = f.iv.value;
    setOpts({ n, p, iv });
    if (iv !== o.iv) mountExitLab(); else render(ivs);
  });
}
