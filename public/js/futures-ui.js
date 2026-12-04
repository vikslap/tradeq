// 📈 Futures replay page (Practice → Futures). The engine is in ../futures.js.
import { S, api } from './state.js';
import { $, esc, nf0, nf2 } from './util.js';
import { toast, confirmBox } from './ui.js';
import { practiceTabs } from '../practice.js';
import { listFor } from './kiteinst.js';
import { currentContract } from '../instruments.js';
import { addPriceSeries } from '../chartstyle.js';
import { emaValues } from '../exitlab.js';
import { maColor, maChips, practiceMas, setPracticeMas, MA_PERIODS } from '../mastyle.js';
import { attachDrawings, drawToolbar } from '../drawing.js';
import { rsLine, rsReadout, breadthOn, breadthValue, BREADTH_VIEWS, istDate } from '../market.js';
import { loadBreadth } from './breadth.js';
import { createChart, LineSeries, HistogramSeries, LineStyle, CrosshairMode, createSeriesMarkers } from '../vendor/lightweight-charts.mjs';
import {
  FUT_CATALOG, catalogOf, defaultMargin, randomFutStart, newAccount, stepFut, closeOut, equityAt, usedMargin, freeMargin, leverageAt,
  maxLotsByMargin, lotsForRisk, checkEntry, leverageScore, marginFor, plannedPrice, contextOf, capitalFor, gapStats, capitalNeeds,
} from '../futures.js';
import { avgEntry } from '../practice.js';

// ---------- helpers ----------
const inr = (v, { sign = false } = {}) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : sign && v > 0 ? '+' : ''}₹${nf0.format(Math.abs(Math.round(v)))}`);
const pct = (v, dp = 1, sign = true) => (v == null || !Number.isFinite(v) ? '—' : `${sign && v > 0 ? '+' : ''}${(v * 100).toFixed(dp)}%`);
const lev = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}×`);
const rfmt = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}R`);
const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const toTime = (ms) => new Date(ms + 19800000).toISOString().slice(0, 10);
const fmtDay = (ms) => new Date(ms).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const levTone = (x) => (x >= 6 ? 'neg' : x >= 3 ? 'gold' : 'pos');
const kite = () => S.kite || {};
const sessions = () => S.state.futures?.sessions || [];
const OPTS_KEY = 'tq-fut-setup';
const loadOpts = () => { try { return JSON.parse(localStorage.getItem(OPTS_KEY) || '{}'); } catch { return {}; } };
const saveOpts = (o) => { try { localStorage.setItem(OPTS_KEY, JSON.stringify(o)); } catch { /* private mode */ } };

let F = null; // the session being played: { s, data, A, orders, log, chart… }

// ---------- page ----------
export function pageFutures() {
  const active = F && F.s.status === 'active';
  return `<div class="page-h"><div><h1>🎮 Practice</h1><p>Trade past futures charts in lots, with real margin, daily mark-to-market and margin calls — and find out if leverage is working for you.</p></div>
    ${active ? '<button class="btn" data-fu="end">🏁 End session</button>' : ''}</div>
  ${practiceTabs('futures')}
  <div id="fu-root">${active ? gameShell() : `${setupHtml()}<div id="fu-score"></div>${historyHtml()}`}</div>`;
}

function setupHtml() {
  const o = { capital: 600000, riskPct: 1, blind: true, ...loadOpts() };
  const k = kite();
  return `<section class="card" style="margin-bottom:16px"><header class="card-h"><h3>New futures replay</h3><span class="sub">${k.mock ? 'Demo candles — connect Kite for real data' : k.connected ? "Kite's continuous futures (daily)" : 'Kite needed for real data'}</span></header>
    <form id="fu-setup" class="stack">
      <div class="grid-3">
        <div class="field" style="grid-column:span 2"><label>Underlying</label><div class="input-row"><input class="input" name="name" list="fu-names" placeholder="e.g. NIFTY, RELIANCE, GOLDM, CRUDEOILM" autocomplete="off" value="${esc(o.name || '')}"><button type="button" class="btn" data-fu="surprise">🎲 Surprise me</button></div>
          <datalist id="fu-names">${FUT_CATALOG.map((c) => `<option value="${c.name}">${esc(c.label)} · ${c.ex}</option>`).join('')}</datalist>
          <div class="hint" id="fu-inst">Index, stock or MCX future. Surprise picks one and a random date 1–8 years back.</div></div>
        <div class="field"><label>Start from</label><input class="input" type="date" name="start" max="${new Date(Date.now() - 86400000 * 40).toISOString().slice(0, 10)}"></div>
      </div>
      <div class="grid-3">
        <div class="field"><label>Lot size <span class="faint">(units per lot)</span></label><input class="input num" type="number" name="units" min="1" step="any" value="${o.units || ''}"></div>
        <div class="field"><label>Margin <span class="faint">(% of position value)</span></label><div class="input-row"><input class="input num" type="number" name="marginPct" min="1" max="99" step="0.1" value="${o.marginPct || ''}"><button type="button" class="btn sm" data-fu="margin" title="Ask Kite's margin calculator for today's NRML margin">Kite</button></div></div>
        <div class="field"><label>Exchange</label><select class="input" name="exchange"><option>NFO</option><option ${o.exchange === 'MCX' ? 'selected' : ''}>MCX</option></select></div>
      </div>
      <div class="grid-3">
        <div class="field"><label>Paper capital (₹)</label><input class="input num" type="number" name="capital" min="10000" step="1" value="${o.capital}"></div>
        <div class="field"><label>Risk per trade (% of account)</label><input class="input num" type="number" name="riskPct" min="0.1" max="10" step="0.1" value="${o.riskPct}"></div>
        <label class="row" style="gap:8px;align-self:end;padding-bottom:8px"><input type="checkbox" name="blind" ${o.blind ? 'checked' : ''}> <span><b>Blind mode</b> <span class="faint">— hide name & dates</span></span></label>
      </div>
      <div class="row wrap" style="justify-content:space-between;gap:10px"><span class="faint" style="font-size:12px;max-width:640px">Today's lot size and margin are applied to the past (exchanges change both over time). Monthly rollovers are charged as one exit + one entry. Daily candles only — Kite keeps continuous history for futures on daily data.</span><button class="btn primary" type="submit">▶ Start replay</button></div>
      <div class="err" id="fu-err"></div>
    </form>
    <details class="fu-calc" id="fu-calc"><summary>🧮 How much capital do I need to risk only ${o.riskPct}% on a trade?</summary>
      <div class="grid-3" style="margin-top:10px">
        <div class="field"><label>Price</label><input class="input num" data-calc="price" type="number" step="any" placeholder="e.g. 4100"></div>
        <div class="field"><label>Stop distance (% of price)</label><input class="input num" data-calc="stop" type="number" step="0.1" value="2"></div>
        <div class="field"><label>Gap allowance (% beyond the stop)</label><input class="input num" data-calc="gap" type="number" step="0.1" value="1"></div>
      </div>
      <div class="faint" style="font-size:12px">Uses the lot size, margin and risk % above. A bad overnight gap is often 1–2% for stocks and indices, more for crude and natural gas.</div>
      <div id="fu-calc-out" class="fu-calc-out"></div>
    </details></section>`;
}

function historyHtml() {
  const list = sessions();
  if (!list.length) return '<div class="card empty"><div class="big">📈</div><h2>No futures practice yet</h2><p>Start with <b>🎲 Surprise me</b> in blind mode. Size by your stop first, then watch what the leverage does to the account.</p></div>';
  return `<section class="card"><header class="card-h"><h3>Sessions</h3><span class="sub">${list.length}</span></header><div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>Underlying</th><th>Started</th><th class="r">Trades</th><th class="r">Return</th><th class="r">Max drawdown</th><th class="r">Margin calls</th><th></th></tr></thead><tbody>
    ${list.map((s) => { const a = s.acc || {}; const hidden = s.blind && s.status === 'active'; const ret = a.capital ? ((a.curve?.at(-1)?.[1] ?? a.cash) / a.capital - 1) : null;
      return `<tr><td data-l="Underlying"><b>${hidden ? '🙈 Mystery' : esc(s.name)}</b> <small class="muted">${hidden ? '' : esc(s.exchange)}</small></td><td data-l="Started" class="faint">${hidden ? '—' : new Date(s.start).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
        <td class="r num" data-l="Trades">${(a.trades || []).length}</td><td class="r num ${cls(ret)}" data-l="Return">${pct(ret)}</td><td class="r num ${cls(a.maxDD)}" data-l="Max DD">${pct(a.maxDD)}</td><td class="r num" data-l="Margin calls">${a.calls || 0}${a.forced ? ` <span class="neg">(${a.forced} forced)</span>` : ''}</td>
        <td class="r"><button class="btn sm" data-fu="${s.status === 'active' ? 'resume' : 'review'}" data-id="${s.id}">${s.status === 'active' ? '▶ Resume' : 'Review'}</button> <button class="btn sm ghost" data-fu="delete" data-id="${s.id}" title="Delete">🗑</button></td></tr>`; }).join('')}
    </tbody></table></div></section>`;
}

// ---------- scorecard ----------
/**
 * Trades from before context tagging (or from a session played without breadth built): load the
 * session's candles once, tag each trade with the context on its entry day, save. Runs quietly
 * when the scorecard opens; MCX trades are marked as not applicable.
 */
let backfilling = false;
async function backfillContext() {
  if (backfilling) return; backfilling = true;
  try {
    const todo = sessions().filter((s) => (s.acc?.trades || []).some((t) => !t.ctx) && (F?.s.id !== s.id));
    if (!todo.length) return;
    if (!S.breadth) await loadBreadth().catch(() => {});
    let changed = false;
    for (const s of todo) {
      let data = null;
      if (s.exchange !== 'MCX') { try { data = await loadCandles(s); } catch { continue; } }
      const acc = { ...s.acc, trades: s.acc.trades.map((t) => (t.ctx ? t : { ...t, ctx: data ? ctxAt(data, t.entryBar, s.exchange) : { na: true } })) };
      try { const out = await api(`/api/futures/sessions/${s.id}`, { method: 'PUT', body: { acc } }); const k = sessions().findIndex((x) => x.id === s.id); if (k >= 0) sessions()[k] = out; changed = true; } catch { /* try next visit */ }
    }
    const sc = document.getElementById('fu-score'); if (changed && sc) sc.innerHTML = scoreHtml();
  } finally { backfilling = false; }
}

function scoreHtml() {
  const done = sessions().filter((s) => (s.acc?.trades || []).length);
  if (!done.length) return '';
  const x = leverageScore(done);
  const tone = { good: 'pos', bad: 'neg', mixed: 'gold', wait: '' }[x.verdict.tone];
  const icon = { good: '✅', bad: '🚫', mixed: '⚠️', wait: '⏳' }[x.verdict.tone];
  const row = (label, total, worst, note) => `<tr><td style="white-space:normal"><b>${label}</b><div class="faint" style="font-size:11.5px">${note}</div></td><td class="r num ${cls(total)}" data-l="Total">${total == null ? '—' : inr(total, { sign: true })}</td><td class="r num ${cls(worst)}" data-l="Worst trade">${total == null ? '—' : pct(worst)}</td></tr>`;
  const ruleNote = x.ruleSkipped
    ? `<span class="gold">would have skipped ${x.ruleSkipped} of ${x.ruleTaken + x.ruleSkipped} trade${x.ruleTaken + x.ruleSkipped > 1 ? 's' : ''}: even 1 lot risked more than ${x.riskPct}% with those stops</span>${x.ruleTaken ? '' : ' — use closer stops, mini contracts or more capital'}`
    : 'lots set by the stop so each trade risks your % — leverage is just the result';
  return `<section class="card fu-score" style="margin-bottom:16px"><header class="card-h"><h3>Is leverage working for you?</h3><span class="sub">${x.n} futures trade${x.n === 1 ? '' : 's'} · ${done.length} session${done.length === 1 ? '' : 's'}</span></header>
    <div class="fu-verdict ${x.verdict.tone}"><b class="${tone}">${icon} ${esc(x.verdict.title)}</b><div>${esc(x.verdict.text)}</div></div>
    <div class="kpis" style="margin:14px 0">
      ${[['Edge per ₹ of position', `<span class="${cls(x.edge)}">${pct(x.edge, 2)}</span>`, 'net P&L ÷ position value, after costs'],
        ['Avg leverage', lev(x.avgLev), `winners ${lev(x.levWin)} · losers ${lev(x.levLoss)}`],
        ['Win rate', x.winRate == null ? '—' : `${Math.round(x.winRate * 100)}%`, `${x.wins} of ${x.n}`],
        ['Worst trade', `<span class="${cls(x.worstYours)}">${pct(x.worstYours)}</span>`, 'of the account, in one trade'],
        ['Risk per trade', x.riskAvg == null ? '—' : `<span class="${x.riskAvg > x.riskPct / 100 * 1.05 ? 'neg' : 'pos'}">${pct(x.riskAvg, 2, false)}</span>`, x.riskAvg == null ? 'set stops to measure it' : `avg at the stop · max ${pct(x.riskMax, 2, false)} · rule ${x.riskPct}%`],
        ['Margin calls', `${x.calls}`, x.forced ? `<span class="neg">${x.forced} squared off</span>` : 'none forced'],
        ['Max drawdown', `<span class="${cls(x.maxDD)}">${pct(x.maxDD)}</span>`, 'worst session, close to close']]
      .map(([k, v, s]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('')}
    </div>
    <div class="grid-2" style="gap:16px;align-items:start">
      <div><h4 class="fu-h">Same trades, three sizes</h4><div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>Sizing</th><th class="r">Total</th><th class="r" title="Worst single trade as % of the account at entry">Worst trade</th></tr></thead><tbody>
        ${row('Your sizing', x.yours, x.worstYours, `avg ${lev(x.avgLev)} leverage`)}
        ${row('No leverage (1×)', x.oneX, x.worstOneX, 'position value = account value')}
        ${x.rule != null ? row(`Your ${x.riskPct}% risk rule`, x.ruleTaken ? x.rule : null, x.worstRule, ruleNote) : ''}
      </tbody></table></div><div class="faint" style="font-size:12px;margin-top:6px">Same entries, exits and costs per unit; only the size changes. If your sizing earns more than 1× without a much worse worst-trade, leverage is helping.</div></div>
      <div><h4 class="fu-h">Results by leverage</h4><div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>Leverage</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Avg R</th><th class="r" title="Average P&L as % of the account at entry">Avg % of acct</th><th class="r">Net</th></tr></thead><tbody>
        ${x.buckets.map((b) => `<tr><td data-l="Leverage"><b>${b.label}</b></td><td class="r num" data-l="Trades">${b.n}</td><td class="r num" data-l="Win %">${b.winRate == null ? '—' : `${Math.round(b.winRate * 100)}%`}</td><td class="r num ${cls(b.avgR)}" data-l="Avg R">${rfmt(b.avgR)}</td><td class="r num ${cls(b.avgPct)}" data-l="Avg %">${pct(b.avgPct)}</td><td class="r num ${cls(b.net)}" data-l="Net">${inr(b.net, { sign: true })}</td></tr>`).join('')}
      </tbody></table></div><div class="faint" style="font-size:12px;margin-top:6px">Leverage = the largest position value ÷ account value during the trade. Charges paid: ${inr(x.charges)}${x.gross > 0 ? ` (${pct(x.charges / x.gross, 0, false)} of gross profit)` : ''}.${x.n < 20 ? ' <b class="gold">Small sample</b> — treat as a hint.' : ''}</div></div>
    </div>
    ${payoffHtml(x)}
    <div class="grid-2" style="gap:16px;align-items:start;margin-top:16px">${contextHtml(x)}${affordHtml(x)}</div>
    ${riskHtml(x)}
    ${capitalHtml(done)}
  </section>`;
}

const pf = (v) => (v == null ? '—' : v === Infinity ? '∞' : v.toFixed(2));
function payoffHtml(x) {
  return `<h4 class="fu-h" style="margin-top:18px">How you make money</h4><div class="kpis">
    ${[['Expectancy', `<span class="${cls(x.expR ?? x.expPct)}">${x.expR != null ? rfmt(x.expR) : pct(x.expPct, 2)}</span>`, `per trade · ${inr(x.expInr, { sign: true })} · ${pct(x.expPct, 2)} of acct`],
      ['Avg win', `<span class="pos">${rfmt(x.avgWinR)}</span>`, 'in R (risk at the stop)'],
      ['Avg loss', `<span class="neg">${rfmt(x.avgLossR)}</span>`, x.avgLossR != null && x.avgLossR < -1.1 ? '<span class="neg">losses run past your stops</span>' : 'in R'],
      ['Payoff', x.payoff == null ? '—' : `${x.payoff.toFixed(2)} : 1`, 'avg win ÷ avg loss'],
      ['Profit factor', `<span class="${x.profitFactor > 1 ? 'pos' : x.profitFactor != null ? 'neg' : ''}">${pf(x.profitFactor)}</span>`, '₹ won ÷ ₹ lost · above 1.5 is solid']]
    .map(([k, v, t]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${t}</div></div>`).join('')}</div>
    <div class="faint" style="font-size:12px;margin-top:6px">${x.payoff == null ? 'Set stops on your trades to measure R.' : x.payoff >= 2 ? 'Few big winners carry you: a lower win rate is fine, but losing streaks will be longer — size for them.' : x.payoff < 1 ? 'Your losses are bigger than your wins, so you need a high win rate; leverage makes a cold patch expensive.' : 'Balanced wins and losses: win rate and payoff both matter.'}${x.rCount < x.n ? ` R uses the ${x.rCount} trade${x.rCount === 1 ? '' : 's'} with a stop.` : ''}</div>`;
}

function contextHtml(x) {
  const c = x.context;
  const body = c.rows.length
    ? `<div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>At entry</th><th class="r">Trades</th><th class="r">Win %</th><th class="r">Avg R</th><th class="r">Avg % of acct</th><th class="r">Avg lev.</th></tr></thead><tbody>
      ${c.rows.map((r) => `<tr><td data-l="At entry"><b>${r.label}</b></td><td class="r num" data-l="Trades">${r.n}</td><td class="r num" data-l="Win %">${Math.round(r.winRate * 100)}%</td><td class="r num ${cls(r.avgR)}" data-l="Avg R">${rfmt(r.avgR)}</td><td class="r num ${cls(r.avgPct)}" data-l="Avg %">${pct(r.avgPct)}</td><td class="r num" data-l="Avg lev.">${lev(r.lev)}</td></tr>`).join('')}
    </tbody></table></div>`
    : '<div class="empty-sm">No NSE trades tagged yet.</div>';
  return `<div><h4 class="fu-h">Was the market with you?</h4>${body}
    <div class="faint" style="font-size:12px;margin-top:6px">From the day before each entry: <b>RS</b> = your future's 20-day move vs the Nifty 50; <b>breadth</b> = Nifty 500 rolling 10-day net A/D (or % above 50-DMA). For shorts, "with you" means weak RS / falling breadth. ${c.untagged ? `${c.untagged} trade${c.untagged > 1 ? 's' : ''} not tagged yet (tagging…, or MCX / no breadth built for those dates).` : ''}${!S.breadth?.dates?.length ? ' <a href="#/settings">Build breadth in Settings</a> to get the breadth rows.' : ''}</div></div>`;
}

function affordHtml(x) {
  const k = x.kelly;
  const head = k == null ? 'Need trades with stops and both wins and losses to estimate this.'
    : k <= 0 ? `<b class="neg">No leverage is safe yet.</b> With a ${Math.round(x.winRate * 100)}% win rate and ${x.payoff?.toFixed(2)} : 1 payoff the edge is not positive in R — sizing up only speeds up losses.`
      : `Your win rate (${Math.round(x.winRate * 100)}%) and payoff (${x.payoff.toFixed(2)} : 1) support risking up to <b>${pct(x.halfKelly, 1, false)}</b> per trade (half-Kelly)${x.stopPct ? `. With your usual stop ${pct(x.stopPct, 1, false)} away, that's about <b class="${x.avgLev > x.levAfford ? 'neg' : 'pos'}">${x.levAfford.toFixed(1)}×</b> leverage — you average <b>${lev(x.avgLev)}</b>` : ''}.${x.n < 20 ? ' <span class="gold">Kelly swings a lot on small samples — stay well below it.</span>' : ''}`;
  const tbl = x.streakTable.length ? `<div class="table-wrap" style="margin-top:8px"><table class="tbl fu-tbl"><thead><tr><th>Leverage</th><th class="r" title="Drawdown after ${x.streakLen} losses in a row, each the size of your average loss at that leverage">After ${x.streakLen} losses in a row</th></tr></thead><tbody>
    ${x.streakTable.map((r) => `<tr><td data-l="Leverage"><b>${lev(r.lev)}</b>${r.yours ? ' <span class="pill">yours</span>' : ''}</td><td class="r num ${r.dd > 0.2 ? 'neg' : r.dd > 0.1 ? 'gold' : ''}" data-l="Drawdown">${pct(-r.dd)}</td></tr>`).join('')}
  </tbody></table></div><div class="faint" style="font-size:12px;margin-top:6px">Longest losing streak so far: <b>${x.streak}</b>. Over 50 trades at your win rate, expect one of about <b>${x.expStreak}</b>. Each loss is your average loss scaled to that leverage.</div>` : '';
  return `<div><h4 class="fu-h">How much leverage can you afford?</h4><div style="font-size:13px;line-height:1.55">${head}</div>${tbl}</div>`;
}

function capitalHtml(done) {
  const risk = done[0]?.acc?.riskPct ?? 1;
  const c = capitalNeeds(done, { riskPct: risk });
  if (!c.rows.length) return '';
  return `<h4 class="fu-h" style="margin-top:18px">Capital needed to risk only ${risk}% per trade</h4>
    <div style="font-size:13px;line-height:1.55;margin-bottom:8px">With ${inr(c.capital)}, <b class="${c.fit === c.rows.length ? 'pos' : c.fit ? 'gold' : 'neg'}">${c.fit} of ${c.rows.length}</b> of your trades could take even 1 lot within ${risk}% at their stops. For 1 lot within ${risk}% on 9 in 10 of them (gaps you took included), you'd need about <b>${inr(c.need90)}</b>.</div>
    <div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>Underlying</th><th class="r">Lot</th><th class="r">Trades</th><th class="r">Typical stop</th><th class="r">Margin / lot</th><th class="r" title="Median capital so 1 lot loses only your % at the stop">Capital for 1 lot</th><th class="r" title="Largest, including any gap past the stop you suffered">Worst case</th></tr></thead><tbody>
    ${c.groups.map((g) => `<tr><td data-l="Underlying"><b>${esc(g.name)}</b> <small class="muted">${g.exchange}</small></td><td class="r num" data-l="Lot">${nf0.format(g.units)}</td><td class="r num" data-l="Trades">${g.n}</td><td class="r num" data-l="Typical stop">${pct(g.stopPct, 1, false)}</td><td class="r num" data-l="Margin / lot">${inr(g.margin)}</td><td class="r num ${g.need > c.capital ? 'neg' : 'pos'}" data-l="Capital for 1 lot"><b>${inr(g.need)}</b></td><td class="r num" data-l="Worst case">${inr(g.needMax)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="faint" style="font-size:12px;margin-top:6px">Capital = (stop distance × units in a lot) ÷ ${risk}%. To trade within ${risk}% with less capital: a closer stop (if the chart allows one), a mini contract (Gold Mini, Silver Mini, Crude Mini, Nat Gas Mini) or an index future instead of a stock future.</div>`;
}

function riskHtml(x) {
  const cover = x.minCover == null ? '—' : `${x.minCover.toFixed(2)}×`;
  return `<h4 class="fu-h" style="margin-top:18px">Gaps and margin cushion</h4><div class="kpis">
    ${[['Gaps through your stop', `${x.gapTrades}`, x.gapTrades ? `cost ${inr(x.slipInr)} beyond the stops` : 'none yet'],
      ['Gap cost', `<span class="${x.slipPct > 0 ? 'neg' : ''}">${pct(-x.slipPct, 2)}</span>`, x.gapTrades ? `of the account · worst ${pct(-x.worstSlipPct, 2)} in one trade` : 'of the account'],
      ['Closest to a margin call', `<span class="${x.minCover != null && x.minCover < 1.25 ? 'neg' : x.minCover != null && x.minCover < 1.6 ? 'gold' : ''}">${cover}</span>`, 'account ÷ required margin at the worst price · 1× = call'],
      ['Near misses', `<span class="${x.nearCalls ? 'neg' : ''}">${x.nearCalls}</span>`, `trades within 25% of a call${x.coverTracked < x.n ? ` · tracked on ${x.coverTracked} of ${x.n}` : ''}`]]
    .map(([k, v, t]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${t}</div></div>`).join('')}</div>
    <div class="faint" style="font-size:12px;margin-top:6px">Gaps grow with leverage: a 2% gap past your stop costs 2% of the position — at 4× that's 8% of the account. Gap and cushion tracking started with this update, so older trades show as not tracked.</div>`;
}

// ---------- game ----------
function gameShell() {
  return `<div class="pa-grid">
    <section class="card" style="padding:12px" data-chart-wrap><div class="row wrap" style="justify-content:space-between;margin-bottom:8px;gap:8px">
      <div class="row wrap" style="gap:8px"><b id="fu-title"></b><span class="pill">Daily</span><span class="pill" id="fu-lot"></span>${maChips(practiceMas(), 'data-fu-ema')}${drawToolbar()}</div><span class="muted mono" id="fu-date"></span></div>
      <div id="fu-call"></div>
      <div id="fu-mkt" class="mkt-strip"></div>
      <div id="fu-chart" style="height:660px"></div>
      <div class="row wrap" style="margin-top:10px;gap:8px">
        <button class="btn" data-fu="next" title="Next day — → or Space">▶ Next day <kbd>→</kbd></button>
        <button class="btn" data-fu="skip" data-n="5" title="5 days — Shift + →. Stops early on a fill or margin call">⏭ +5 days <kbd>⇧→</kbd></button>
        <button class="btn" data-fu="skip" data-n="20" title="20 days. Stops early on a fill or margin call">⏭ +20 days</button>
        <span style="flex:1"></span><span class="faint" id="fu-left"></span>
      </div></section>
    <aside class="stack">
      <section class="card" id="fu-account"></section>
      <section class="card" id="fu-ticket"></section>
      <section class="card"><header class="card-h"><h3>Activity</h3></header><div id="fu-log" class="fu-log"></div></section>
    </aside></div>`;
}

const last = () => F.data.candles[F.cursor];
const blind = () => F.s.blind && F.s.status === 'active';

function buildChart() {
  F.draw?.destroy(); F.chart?.remove();
  const el = document.getElementById('fu-chart'); if (!el) return;
  const C = { text: css('--muted'), border: css('--border'), green: css('--green'), red: css('--red'), accent: css('--accent'), gold: css('--gold') };
  F.C = C;
  F.chart = createChart(el, {
    autoSize: true,
    layout: { background: { color: 'transparent' }, textColor: C.text, fontFamily: "'JetBrains Mono', monospace", fontSize: 11, attributionLogo: true },
    grid: { vertLines: { color: 'rgba(128,128,128,.08)' }, horzLines: { color: 'rgba(128,128,128,.08)' } },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: C.border, scaleMargins: { top: 0.08, bottom: 0.2 } },
    timeScale: { borderColor: C.border, visible: !blind(), rightOffset: 8 },
  });
  F.series = addPriceSeries(F.chart, C);
  F.vol = F.chart.addSeries(HistogramSeries, { priceScaleId: 'v', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
  F.chart.priceScale('v').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
  F.emas = practiceMas().map((n) => ({ n, v: emaValues(F.data.candles, n), s: F.chart.addSeries(LineSeries, { color: maColor(n), lineWidth: n === 200 ? 2 : 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }) }));
  // Market context panes (as in the chart replay): relative strength vs Nifty 50, then breadth.
  let pane = 1;
  F.rsAll = F.data.bench?.length ? rsLine(F.data.candles, F.data.bench) : null;
  F.rsS = F.rsAll ? F.chart.addSeries(LineSeries, { color: C.gold, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, title: 'RS', priceFormat: { type: 'price', precision: 1, minMove: 0.1 } }, pane++) : null;
  F.brAll = breadthBars();
  F.brS = !F.brAll ? null : F.brAll.kind === 'line'
    ? F.chart.addSeries(LineSeries, { color: '#22c55e', lineWidth: 2, priceLineVisible: false, lastValueVisible: true, title: F.brAll.label, priceFormat: { type: 'price', precision: 0, minMove: 1 } }, pane++)
    : F.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: true, title: F.brAll.label, priceFormat: { type: 'price', precision: 0, minMove: 1 } }, pane++);
  if (F.brS && ['pct50', 'pct200'].includes(F.brAll.view)) for (const [p, col] of [[80, C.red], [50, C.text], [20, C.green]]) F.brS.createPriceLine({ price: p, color: col, lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  if (F.brS && F.brAll.view === 'mcclellan') F.brS.createPriceLine({ price: 0, color: C.text, lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
  // Account value in its own pane: this is where leverage shows.
  F.eq = F.chart.addSeries(LineSeries, { color: C.accent, lineWidth: 2, priceLineVisible: false, lastValueVisible: true, title: 'Account', priceFormat: { type: 'price', precision: 0, minMove: 1 } }, pane);
  const panes = F.chart.panes();
  // Price gets most of the room; each context pane and the account pane a slice.
  panes[0]?.setStretchFactor?.(panes.length > 2 ? 4 : 5);
  for (let k = 1; k < panes.length; k++) panes[k].setStretchFactor?.(1);
  F.markers = createSeriesMarkers(F.series, []);
  F.lines = [];
  F.eqLine = F.eq.createPriceLine({ price: F.A.capital, color: C.text, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: 'start' });
  setChartData(true);
  // Trendlines, levels and the ruler — same tools as the chart replay, saved per session.
  F.draw = attachDrawings({ chart: F.chart, series: F.series, host: el, key: `fu:${F.s.id}`,
    times: () => F.data.candles.slice(0, F.cursor + 1).map((c) => c[0]), candles: () => F.data.candles.slice(0, F.cursor + 1) });
}

function setChartData(fit = false) {
  const cs = F.data.candles; const n = F.cursor + 1;
  const vis = cs.slice(0, n);
  F.series.setData(vis.map((c) => ({ time: toTime(c[0]), open: c[1], high: c[2], low: c[3], close: c[4] })));
  F.vol.setData(vis.map((c) => ({ time: toTime(c[0]), value: c[5] || 0, color: c[4] >= c[1] ? 'rgba(34,197,94,.35)' : 'rgba(239,68,68,.35)' })));
  for (const e of F.emas) e.s.setData(vis.map((c, i) => (e.v[i] == null ? { time: toTime(c[0]) } : { time: toTime(c[0]), value: e.v[i] })));
  if (F.rsS) F.rsS.setData(vis.map((c, i) => (F.rsAll[i] != null ? { time: toTime(c[0]), value: F.rsAll[i] } : { time: toTime(c[0]) })));
  if (F.brS) F.brS.setData(vis.map((c) => brPoint(c)));
  const curve = (F.A.curve || []).filter(([t]) => t <= cs[F.cursor][0]);
  F.eq.setData((curve.length ? curve : [[cs[F.cursor][0], F.A.capital]]).map(([t, v]) => ({ time: toTime(t), value: v })));
  overlays();
  if (fit) F.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 120), to: n + 8 });
}

function overlays() {
  for (const l of F.lines) F.series.removePriceLine(l);
  F.lines = [];
  const p = F.A.pos; const C = F.C;
  if (p) {
    const multi = (p.units?.length || 1) > 1;
    F.lines.push(F.series.createPriceLine({ price: multi ? avgEntry(p) : p.entryPrice, title: multi ? 'AVG' : 'ENTRY', color: C.accent, lineWidth: 2 }));
    if (p.stop != null) F.lines.push(F.series.createPriceLine({ price: p.stop, title: 'SL', color: C.red, lineStyle: LineStyle.Dashed }));
    if (p.target != null) F.lines.push(F.series.createPriceLine({ price: p.target, title: 'TGT', color: C.green, lineStyle: LineStyle.Dashed }));
  }
  const w = F.orders?.entry;
  if (!p && w && w.type && w.type !== 'MARKET') {
    F.lines.push(F.series.createPriceLine({ price: w.price, title: `${w.side === 'LONG' ? 'BUY' : 'SELL'} ${w.type}`, color: C.accent, lineStyle: LineStyle.Dotted, lineWidth: 2 }));
    if (w.stop != null) F.lines.push(F.series.createPriceLine({ price: w.stop, title: 'SL', color: C.red, lineStyle: LineStyle.Dotted }));
    if (w.target != null) F.lines.push(F.series.createPriceLine({ price: w.target, title: 'TGT', color: C.green, lineStyle: LineStyle.Dotted }));
  }
  const cs = F.data.candles; const marks = [];
  const add = (bar, m) => { if (cs[bar] && bar <= F.cursor) marks.push({ time: toTime(cs[bar][0]), ...m }); };
  for (const t of [...F.A.trades, ...(p ? [p] : [])]) {
    const long = t.side === 'LONG';
    (t.units || []).forEach((u, i) => add(u.bar, { position: long ? 'belowBar' : 'aboveBar', color: C.accent, shape: long ? 'arrowUp' : 'arrowDown', text: `${i ? 'Add' : long ? 'Buy' : 'Short'} ${nf0.format(u.qty / F.A.units)}L` }));
    (t.exits || []).forEach((e) => add(e.bar, { position: long ? 'aboveBar' : 'belowBar', color: /Margin/.test(e.reason) ? C.red : C.gold, shape: 'circle', text: `${e.reason} ${nf0.format(e.qty / F.A.units)}L` }));
  }
  for (const l of F.log || []) if (/Margin call/.test(l.text)) add(l.bar, { position: 'aboveBar', color: C.red, shape: 'square', text: '⚠ call' });
  marks.sort((a, b) => (a.time > b.time ? 1 : a.time < b.time ? -1 : 0));
  F.markers.setMarkers(marks);
}

function paint() {
  const c = last(); const A = F.A; const px = c[4];
  document.getElementById('fu-title').textContent = blind() ? '🙈 Mystery future' : `${F.s.name} FUT · ${F.s.exchange}`;
  document.getElementById('fu-date').textContent = blind() ? (F.cursor < F.s.startIndex ? 'Before day 1' : `Day ${F.cursor - F.s.startIndex + 1}`) : fmtDay(c[0]);
  document.getElementById('fu-lot').textContent = `1 lot = ${nf0.format(A.units)} units · margin ${(A.marginPct * 100).toFixed(1)}%`;
  paintMarket();
  document.getElementById('fu-left').textContent = `${F.data.candles.length - 1 - F.cursor} days left`;
  const eq = equityAt(A, px); const used = usedMargin(A, px); const L = leverageAt(A, px);
  const ret = eq / A.capital - 1; const dd = A.peak > 0 ? eq / A.peak - 1 : 0;
  const gauge = Math.min(100, (Math.min(L, 10) / 10) * 100);
  document.getElementById('fu-account').innerHTML = `<header class="card-h" style="margin-bottom:8px"><h3>Account</h3><b class="mono ${cls(ret)}">${pct(ret)}</b></header>
    <div class="fu-stat"><span>Account value</span><b class="mono">${inr(eq)}</b></div>
    <div class="fu-stat"><span>Margin blocked</span><b class="mono">${inr(used)}</b></div>
    <div class="fu-stat"><span>Free margin</span><b class="mono ${freeMargin(A, px) < 0 ? 'neg' : ''}">${inr(freeMargin(A, px))}</b></div>
    <div class="fu-stat"><span>Leverage now</span><b class="mono ${levTone(L)}">${A.pos ? lev(L) : '—'}</b></div>
    <div class="fu-gauge" title="Position value ÷ account value (bar fills at 10×)"><i style="width:${gauge}%" class="${levTone(L)}"></i></div>
    <div class="fu-stat"><span>From peak</span><b class="mono ${dd < 0 ? 'neg' : ''}">${pct(dd)}</b></div>
    <div class="fu-stat"><span>Charges paid</span><b class="mono">${inr(A.charges)}</b></div>`;
  document.getElementById('fu-call').innerHTML = A.marginCall ? `<div class="fu-call">⚠️ <b>Margin call</b> — short by <b>${inr(A.marginCall.short)}</b>. Reduce lots (or exit) before the next open, or the broker squares you off there and charges ₹59.</div>` : '';
  document.getElementById('fu-ticket').innerHTML = A.pos ? positionHtml(px) : ticketHtml(px);
  overlays();
  bindTicket();
  document.getElementById('fu-log').innerHTML = (F.log || []).slice(-40).reverse().map((l) => `<div class="fu-ev ${l.kind}"><span class="faint mono">${blind() ? `D${l.bar - F.s.startIndex + 1}` : new Date(F.data.candles[l.bar]?.[0] || 0).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span> ${esc(l.text)}${l.pnl != null ? ` <b class="${cls(l.pnl)} mono">${inr(l.pnl, { sign: true })}</b>` : ''}</div>`).join('') || '<div class="empty-sm">Nothing yet. Plan a trade, then step forward.</div>';
}

const pendingLine = () => {
  const o = F.orders || {}; const bits = [];
  if (o.entry) { const e = o.entry; bits.push(`${e.side === 'LONG' ? 'Buy' : 'Sell short'} ${e.lots} lot${e.lots > 1 ? 's' : ''}${e.type && e.type !== 'MARKET' ? ` · ${e.type} @ ${nf2.format(e.price)} · ${e.validity === 'GTT' ? 'GTT (until cancelled)' : 'Day'}` : ' · market'}`); }
  if (o.addLots) bits.push(`add ${o.addLots} lot${o.addLots > 1 ? 's' : ''}`);
  if (o.reduceLots) bits.push(`reduce ${o.reduceLots} lot${o.reduceLots > 1 ? 's' : ''}`);
  if (o.exitAll) bits.push('exit all');
  const when = o.entry && o.entry.type && o.entry.type !== 'MARKET' ? 'Working order' : 'At the next open';
  return bits.length ? `<div class="fu-pending">⏳ ${when}: <b>${bits.join(', ')}</b> <button type="button" class="btn sm ghost" data-fu="cancel">Cancel</button></div>` : '';
};

function ticketHtml(px) {
  const A = F.A; const o = F.draft || { side: 'LONG' };
  const type = o.type || 'MARKET';
  const sub = { MARKET: 'fills at the next open', LIMIT: 'fills at your price or better', SL: 'triggers when price trades through' }[type];
  return `<header class="card-h" style="margin-bottom:10px"><h3>New trade</h3><span class="sub">${sub}</span></header>
    ${pendingLine()}
    <form id="fu-order" class="stack" style="gap:10px">
      <div class="seg"><label><input type="radio" name="side" value="LONG" ${o.side !== 'SHORT' ? 'checked' : ''}><span>Buy</span></label><label><input type="radio" name="side" value="SHORT" ${o.side === 'SHORT' ? 'checked' : ''}><span>Sell short</span></label></div>
      <div class="seg"><label title="Fills at the next open"><input type="radio" name="type" value="MARKET" ${type === 'MARKET' ? 'checked' : ''}><span>Market</span></label><label title="Buy at this price or lower (sell: or higher)"><input type="radio" name="type" value="LIMIT" ${type === 'LIMIT' ? 'checked' : ''}><span>Limit</span></label><label title="Stop-entry: buy when price rises to the trigger (sell: falls to it) — for breakouts"><input type="radio" name="type" value="SL" ${type === 'SL' ? 'checked' : ''}><span>SL</span></label></div>
      ${type === 'MARKET' ? '' : `<div class="grid-2"><div class="field"><label>${type === 'SL' ? 'Trigger price' : 'Limit price'}</label><input class="input num" name="price" type="number" step="any" value="${o.price ?? ''}"></div><div class="field"><label>Validity</label><select class="input" name="validity"><option value="DAY">Day</option><option value="GTT" ${o.validity === 'GTT' ? 'selected' : ''}>GTT — until cancelled</option></select></div></div>`}
      <div class="grid-2"><div class="field"><label>Stop</label><input class="input num" name="stop" type="number" step="any" value="${o.stop ?? ''}" placeholder="price"></div><div class="field"><label>Target <span class="faint">(optional)</span></label><input class="input num" name="target" type="number" step="any" value="${o.target ?? ''}"></div></div>
      <div class="field"><label>Lots</label><div class="input-row"><input class="input num" name="lots" type="number" min="1" step="1" value="${o.lots ?? ''}"><button type="button" class="btn sm" data-fu="size-risk">Size to ${A.riskPct}% risk</button></div></div>
      <div id="fu-preview" class="fu-preview"></div>
      <button class="btn primary" type="submit">${type === 'MARKET' ? 'Place at next open' : `Place ${type === 'SL' ? 'SL' : 'limit'} order`}</button>
      <div class="err" id="fu-oerr"></div>
    </form>`;
}

function previewHtml(px) {
  const A = F.A; const o = F.draft || {};
  px = plannedPrice(o, px);
  const lots = Number(o.lots) || 0; const stop = Number(o.stop) || null;
  const byRisk = lotsForRisk(A, px, stop); const byMargin = maxLotsByMargin(A, px);
  const lines = [`Max by margin: <b>${byMargin}</b> lot${byMargin === 1 ? '' : 's'}${stop ? ` · by ${A.riskPct}% risk: <b>${byRisk}</b>` : ' · add a stop to size by risk'}`];
  if (lots > 0) {
    const q = lots * A.units; const val = q * px; const eq = equityAt(A, px);
    const risk = stop ? Math.abs(px - stop) * q : null;
    lines.push(`Position value <b>${inr(val)}</b> = <b class="${levTone(val / eq)}">${lev(val / eq)}</b> your account · margin ${inr(marginFor(A, q, px))}`);
    lines.push(risk != null ? `At the stop you lose about <b class="neg">${inr(risk)}</b> = <b class="${risk / eq > A.riskPct / 100 * 1.05 ? 'neg' : ''}">${pct(risk / eq, 2, false)}</b> of the account${risk / eq > (A.riskPct / 100) * 1.05 ? ` — over your ${A.riskPct}% rule` : ''}` : '<span class="gold">No stop: a gap can take far more than you planned.</span>');
    const move = A.marginPct; lines.push(`A ${(move * 100).toFixed(0)}% move against you wipes out the margin; a ${(eq / val * 100).toFixed(1)}% move wipes out the account.`);
  }
  if (stop) lines.push(capitalLine(px, stop, Math.max(1, lots)));
  return lines.map((l) => `<div>${l}</div>`).join('');
}

/** Gap and ATR stats for the bar on screen (cached per bar). */
function gs() {
  if (!F.gs || F.gs.at !== F.cursor) F.gs = { at: F.cursor, v: gapStats(F.data.candles, F.cursor) };
  return F.gs.v;
}
/** "To lose only 1% here you need ₹X" for the planned trade. */
function capitalLine(px, stop, lots) {
  const A = F.A; const g = gs(); const eq = equityAt(A, px);
  const c = capitalFor({ units: A.units, entry: px, stop, lots, riskPct: A.riskPct, gapPct: g.gap95 || 0, marginPct: A.marginPct });
  if (!c) return '';
  const ok = c.safe <= eq; const okStop = c.byRisk <= eq;
  const atr = g.atrPct ? c.stopPct / g.atrPct : null;
  return `<div class="fu-cap ${ok ? 'ok' : okStop ? 'warn' : 'bad'}">🧮 To lose only <b>${A.riskPct}%</b> on ${lots} lot${lots > 1 ? 's' : ''} with this stop you need <b>${inr(c.byRisk)}</b>${g.gap95 ? `, or <b>${inr(c.safe)}</b> allowing a bad overnight gap (${pct(g.gap95, 1, false)}, 1 day in 20 here)` : ''}${c.marginBound ? ' — margin decides, not the stop' : ''}. You have <b>${inr(eq)}</b>${ok ? ' ✓' : okStop ? ' — fine at the stop, short if it gaps' : ` — <b>${inr(c.safe - eq)}</b> short`}.${atr != null ? `<br>Stop = <b>${atr.toFixed(1)}×</b> the daily range (ATR ${pct(g.atrPct, 1, false)})${atr < 1 ? ' <span class="gold">— tighter than one normal day: noise can hit it</span>' : ''}.` : ''}</div>`;
}

function positionHtml(px) {
  const A = F.A; const p = A.pos; const d = p.side === 'SHORT' ? -1 : 1;
  const avg = avgEntry(p); const open = (px - avg) * d * p.qty;
  const lotsNow = p.qty / A.units; const eq = equityAt(A, px);
  const first = p.units?.[0] || p; const risk0 = p.initialStop != null ? Math.abs(first.price - p.initialStop) * first.qty : null;
  const booked = (p.exits || []).reduce((a, e) => a + (e.pnl || 0), 0);
  const atStop = p.stop != null ? (p.stop - avg) * d * p.qty : null;
  const room = maxLotsByMargin(A, px);
  return `<header class="card-h" style="margin-bottom:8px"><h3><span class="side ${p.side}">${p.side}</span> ${nf0.format(lotsNow)} lot${lotsNow === 1 ? '' : 's'} @ ${nf2.format(avg)}</h3><b class="mono ${cls(open + booked)}" title="Open + booked, before charges">${risk0 ? rfmt((open + booked) / risk0) : inr(open + booked, { sign: true })}</b></header>
    <div class="fu-stat"><span>Open P&L</span><b class="mono ${cls(open)}">${inr(open, { sign: true })} <small class="faint">(${pct(open / p.eq0)} of acct)</small></b></div>
    ${booked ? `<div class="fu-stat"><span>Booked</span><b class="mono ${cls(booked)}">${inr(booked, { sign: true })}</b></div>` : ''}
    <div class="fu-stat"><span>Position value</span><b class="mono">${inr(p.qty * px)} · <span class="${levTone(p.qty * px / eq)}">${lev(p.qty * px / eq)}</span></b></div>
    <div class="fu-stat"><span>If the stop is hit</span><b class="mono ${cls(atStop)}">${atStop == null ? '<span class="gold">no stop</span>' : `${inr(atStop, { sign: true })} (${pct(atStop / eq)})`}</b></div>
    ${pendingLine()}
    <form id="fu-stops" class="stack" style="gap:8px;margin-top:10px">
      <div class="grid-2"><div class="field"><label>Stop</label><input class="input num" name="stop" type="number" step="any" value="${p.stop ?? ''}"></div><div class="field"><label>Target</label><input class="input num" name="target" type="number" step="any" value="${p.target ?? ''}"></div></div>
      <div class="row wrap" style="gap:8px"><button class="btn" type="submit">Update stop / target</button><button class="btn danger" type="button" data-fu="exit">Exit all at next open</button></div>
    </form>
    <div class="stack fu-sub"><b>➖ Reduce</b><div class="input-row"><input class="input num" id="fu-red" type="number" min="1" max="${lotsNow}" step="1" placeholder="Lots"><button type="button" class="btn sm" data-fu="reduce">Reduce at next open</button></div>
      ${A.marginCall ? `<div class="faint" style="font-size:12px">To clear the call, cut at least <b>${Math.max(1, Math.ceil((A.marginCall.short / A.marginPct) / (A.units * px) * 1.02))}</b> lot(s) (estimate).</div>` : ''}</div>
    <div class="stack fu-sub"><b>➕ Add</b><div class="input-row"><input class="input num" id="fu-add" type="number" min="1" step="1" placeholder="Lots"><button type="button" class="btn sm" data-fu="add">Add at next open</button></div>
      <div class="faint" style="font-size:12px">Free margin allows up to <b>${room}</b> more. ${(px - avg) * d < 0 ? '<span class="neg">This trade is losing — adding raises leverage on a loser.</span>' : ''}</div></div>
    <div class="err" id="fu-perr"></div>`;
}

function readDraft() {
  const f = document.getElementById('fu-order'); if (!f) return;
  const n = (k) => (f[k].value === '' ? null : Number(f[k].value));
  F.draft = { side: f.side.value, type: f.type.value, price: f.price ? n('price') : (F.draft?.price ?? null), validity: f.validity ? f.validity.value : (F.draft?.validity || 'DAY'), stop: n('stop'), target: n('target'), lots: n('lots') };
}

function bindTicket() {
  const f = document.getElementById('fu-order');
  if (f) {
    const pv = () => { readDraft(); const el = document.getElementById('fu-preview'); if (el) el.innerHTML = previewHtml(last()[4]); };
    f.addEventListener('input', pv); pv();
    // Switching order type adds / removes the price fields.
    f.querySelectorAll('[name=type]').forEach((x) => x.addEventListener('change', () => { readDraft(); paint(); }));
    f.addEventListener('submit', (e) => {
      e.preventDefault(); readDraft();
      const o = F.draft; const err = checkEntry(F.A, { side: o.side, lots: o.lots, stop: o.stop, target: o.target, type: o.type, price: o.price }, last()[4]);
      if (err) { document.getElementById('fu-oerr').textContent = err; return; }
      F.orders = { entry: { side: o.side, lots: o.lots, stop: o.stop, target: o.target, type: o.type, ...(o.type !== 'MARKET' ? { price: o.price, validity: o.validity || 'DAY' } : {}) } };
      F.draft = null; paint(); save();
    });
  }
  const g = document.getElementById('fu-stops');
  if (g) g.addEventListener('submit', (e) => {
    e.preventDefault();
    const p = F.A.pos; const d = p.side === 'SHORT' ? -1 : 1; const px = last()[4];
    const stop = g.stop.value === '' ? null : Number(g.stop.value); const target = g.target.value === '' ? null : Number(g.target.value);
    const err = document.getElementById('fu-perr');
    if (stop != null && (stop - px) * d >= 0) { err.textContent = `The stop must be ${d > 0 ? 'below' : 'above'} the price (${nf2.format(px)}). To get out, use Exit.`; return; }
    if (target != null && (target - px) * d <= 0) { err.textContent = `The target must be ${d > 0 ? 'above' : 'below'} the price.`; return; }
    F.A = { ...F.A, pos: { ...p, stop, target, initialStop: p.initialStop ?? stop } };
    overlays(); paint(); save(); toast('Stop / target updated');
  });
}

// ---------- market context: relative strength + breadth ----------
const LINE_VIEWS = new Set(['pct50', 'pct200', 'adline']);
const breadthView = () => { try { const v = localStorage.getItem('tq-breadth-view'); return BREADTH_VIEWS.some(([k]) => k === v) ? v : 'pct50'; } catch { return 'pct50'; } };
const isNse = () => F.s.exchange !== 'MCX';
function breadthBars() {
  const b = S.breadth;
  if (!isNse() || !b?.dates?.length) return null;
  const view = breadthView();
  return { view, label: `N500 ${BREADTH_VIEWS.find(([k]) => k === view)[1]}`, kind: LINE_VIEWS.has(view) ? 'line' : 'hist', at: (c) => breadthValue(b, view, istDate(c[0])) };
}
function brPoint(c) {
  const t = toTime(c[0]); const v = F.brAll?.at(c);
  if (v == null) return { time: t };
  return F.brAll.kind === 'line' ? { time: t, value: v } : { time: t, value: v, color: v >= 0 ? 'rgba(34,197,94,.55)' : 'rgba(244,80,107,.55)' };
}
const pctTxt = (v) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
function paintMarket() {
  const el = document.getElementById('fu-mkt'); if (!el) return;
  const c = F.data.candles[F.cursor]; if (!c) { el.innerHTML = ''; return; }
  if (!isNse()) { el.innerHTML = '<span class="faint">💪 Relative strength and 📊 breadth are for NSE futures. For commodities, the Market page has DXY, Brent, gold and USDINR.</span>'; return; }
  const parts = [];
  if (F.s.name === 'NIFTY') parts.push('<span class="faint">💪 This is the Nifty itself — breadth below shows how many stocks are joining the move.</span>');
  else {
    const rs = F.data.bench?.length ? rsReadout(F.data.candles, F.data.bench, F.cursor, 20) : null;
    if (rs) {
      const tag = rs.atHigh ? ' · <b class="pos">RS at 50-bar high</b>' : rs.atLow ? ' · <b class="neg">RS at 50-bar low</b>' : '';
      parts.push(`<span title="Relative strength: this future's move vs the Nifty 50 over the last ${rs.bars} days">💪 RS vs Nifty 50 (${rs.bars} days): ${blind() ? 'this' : esc(F.s.name)} <b class="${rs.stockPct >= 0 ? 'pos' : 'neg'}">${pctTxt(rs.stockPct)}</b> · Nifty <b>${pctTxt(rs.benchPct)}</b> → <b class="${rs.edge >= 0 ? 'pos' : 'neg'}">${rs.edge >= 0 ? 'outperforming' : 'underperforming'}</b>${tag}</span>`);
    } else parts.push('<span class="faint">💪 RS: Nifty 50 data unavailable for this chart</span>');
  }
  const b = S.breadth;
  if (b?.dates?.length) {
    const x = breadthOn(b, istDate(c[0]));
    if (x) parts.push(`<span title="This day across the Nifty 500">📊 Nifty 500${blind() ? '' : ` ${new Date(Date.parse(x.date)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}`}: <b class="pos">${x.adv}↑</b> / <b class="neg">${x.dec}↓</b>${x.pct50 != null ? ` · ${Math.round(x.pct50 * 100)}% > 50-DMA` : ''}${x.pct200 != null ? ` · ${Math.round(x.pct200 * 100)}% > 200-DMA` : ''}</span>`);
    else parts.push('<span class="faint">📊 No Nifty 500 breadth for this date — build more years in Settings</span>');
    const view = breadthView(); const v = breadthValue(b, view, istDate(c[0]));
    const hint = { pct50: v == null ? '' : v >= 80 ? ' (stretched)' : v <= 20 ? ' (washed out)' : '', pct200: v == null ? '' : v >= 60 ? ' (healthy)' : v <= 40 ? ' (weak)' : '', mcclellan: v == null ? '' : v >= 0 ? ' (breadth momentum up)' : ' (breadth momentum down)' }[view] || '';
    parts.push(`<label class="row" style="gap:6px">Pane: <select class="input sm-select" data-fu-breadth>${BREADTH_VIEWS.map(([k, l]) => `<option value="${k}" ${k === view ? 'selected' : ''}>${l}</option>`).join('')}</select>${v != null && view !== 'adline' ? `<b>${view.startsWith('pct') ? `${Math.round(v)}%` : Math.round(v)}${hint}</b>` : ''}</label>`);
  } else parts.push('<span class="faint">📊 Breadth: build it once in <a href="#/settings">Settings → Market breadth</a></span>');
  el.innerHTML = parts.join('');
}

/**
 * What you could see before an entry at bar i: the day before's RS vs Nifty (20 days) and Nifty 500
 * breadth (% above 50 / 200-DMA, rolling 10-day net A/D, McClellan). Stored on the trade.
 */
function ctxAt(data, i, exchange) {
  const k = Math.max(0, i - 1); const c = data.candles[k]; if (!c || exchange === 'MCX') return { na: true };
  const rs = data.bench?.length ? rsReadout(data.candles, data.bench, k, 20) : null;
  const b = S.breadth; const date = istDate(c[0]);
  const x = b?.dates?.length ? breadthOn(b, date) : null;
  const val = (v) => (x ? breadthValue(b, v, date) : null);
  return { date, rs: rs ? Math.round(rs.edge * 10000) / 10000 : null, rsHigh: !!rs?.atHigh, pct50: val('pct50'), pct200: val('pct200'), net10: val('net10'), mcc: val('mcclellan') };
}

// ---------- stepping ----------
function stepOnce() {
  if (F.cursor + 1 >= F.data.candles.length) { finish(); return false; }
  const i = F.cursor + 1;
  const r = stepFut(F.A, F.data.candles[i], i, F.orders || {});
  F.A = r.A; F.orders = r.left || {}; F.cursor = i;
  if (F.A.pos && !F.A.pos.ctx) F.A.pos = { ...F.A.pos, ctx: ctxAt(F.data, F.A.pos.entryBar ?? i, F.s.exchange) };
  for (const e of r.events) F.log.push({ bar: i, ...e });
  F.log = F.log.slice(-300);
  for (const e of r.events) if (e.kind === 'bad' || e.kind === 'exit') toast(`<div class="t-h">${esc(e.text)}</div>${e.pnl != null ? `<div class="mono ${cls(e.pnl)}">${inr(e.pnl, { sign: true })}</div>` : ''}`, e.kind === 'bad' ? 'err' : '');
  return r.events.some((e) => e.kind === 'bad' || e.kind === 'exit' || /Bought|Sold short/.test(e.text));
}

function step(n = 1) {
  if (!F || F.s.status !== 'active') return;
  for (let k = 0; k < n; k++) { const stop = stepOnce(); if (!F || F.s.status !== 'active') return; if (stop) break; }
  setChartData(); paint(); save();
}

let saveT = null;
const body = () => ({ acc: F.A, cursor: F.cursor, orders: F.orders, log: F.log, ...(F.s.status === 'done' ? { status: 'done' } : {}) });
// Leaving or hiding the page: send the unsaved step now (keepalive survives the page closing).
function flush() {
  if (!saveT || !F) return;
  clearTimeout(saveT); saveT = null;
  try { fetch(`/api/futures/sessions/${F.s.id}`, { method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body(), log: (F.log || []).slice(-80) }) }); } catch { /* best effort (keepalive bodies are capped at 64 KB) */ }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('hashchange', flush);
}
function save(now = false) {
  clearTimeout(saveT); saveT = null;
  const go = async () => {
    if (!F) return;
    try {
      saveT = null;
      const s = await api(`/api/futures/sessions/${F.s.id}`, { method: 'PUT', body: body() });
      const list = sessions(); const k = list.findIndex((x) => x.id === s.id); if (k >= 0) list[k] = s;
    } catch (e) { toast(esc(e.message), 'err'); }
  };
  if (now) return go();
  saveT = setTimeout(go, 600);
}

async function finish() {
  if (!F) return;
  const c = last();
  F.A = closeOut(F.A, c, F.cursor);
  F.s.status = 'done';
  await save(true);
  const s = sessions().find((x) => x.id === F.s.id);
  const data = F.data; F.draw?.destroy(); F.chart?.remove(); F = null;
  rerender();
  if (s) openReview(s, data);
}

function rerender() {
  const main = document.getElementById('main'); if (!main || !document.getElementById('fu-root')) return;
  main.innerHTML = pageFutures();
  mountFutures();
}

// ---------- loading ----------
async function tokenFor(exchange, name) {
  // Hosted: the browser has Kite's instrument list. Local server / demo: the server resolves it.
  if (!kite().clientSearch || kite().mock) return { token: null, contract: null };
  const list = await listFor(exchange);
  const c = currentContract(list, name, new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10));
  if (!c) throw new Error(`No ${exchange} future for ${name} in Kite's list today`);
  return { token: c.k, contract: c };
}
async function loadCandles(s) {
  const { token } = await tokenFor(s.exchange, s.name);
  const qs = new URLSearchParams({ exchange: s.exchange, name: s.name, start: s.start, fwd: s.fwd || 400 });
  if (token) qs.set('token', token);
  return api(`/api/futures/candles?${qs}`);
}

async function startSession(b) {
  const data = await loadCandles({ ...b, fwd: 400 });
  if (data.startIndex < 30) throw new Error('Not enough history before that date. Try a later date.');
  if (data.candles.length - data.startIndex < 20) throw new Error('Not enough data after that date. Pick an earlier start.');
  const A = newAccount({ capital: b.capital, riskPct: b.riskPct, units: b.units, marginPct: b.marginPct, exchange: b.exchange });
  const s = await api('/api/futures/sessions', { method: 'POST', body: { ...b, fwd: data.fwd, startIndex: data.startIndex, cursor: data.startIndex - 1, acc: A } });
  S.state.futures = S.state.futures || { sessions: [] };
  S.state.futures.sessions.unshift(s);
  F = { s, data, A, cursor: s.cursor, orders: {}, log: [] };
  rerender();
}

async function resume(id, review = false) {
  const s = sessions().find((x) => x.id === id); if (!s) return;
  try {
    const data = await loadCandles(s);
    if (review) return openReview(s, data);
    F = { s, data, A: s.acc, cursor: s.cursor ?? s.startIndex - 1, orders: s.orders || {}, log: s.log || [] };
    rerender();
  } catch (e) { toast(esc(e.message), 'err'); }
}

// ---------- review ----------
function ctxCell(t) {
  if (!t.ctx || t.ctx.na) return '<span class="faint">—</span>';
  const c = contextOf(t); const x = t.ctx;
  const tag = (ok, label, title) => (ok == null ? '' : `<span class="pill ${ok === 'with' ? 'pos' : 'neg'}" title="${title}">${ok === 'with' ? '✓' : '✗'} ${label}</span> `);
  return tag(c.rs, 'RS', x.rs != null ? `${pctTxt(x.rs)} vs Nifty over 20 days${x.rsHigh ? ' · RS at 50-bar high' : ''}` : '')
    + tag(c.br, 'Breadth', `${x.net10 != null ? `10-day net A/D ${Math.round(x.net10)}` : ''}${x.pct50 != null ? ` · ${Math.round(x.pct50)}% > 50-DMA` : ''}`) || '<span class="faint">—</span>';
}
let REV = null; // the review on screen, so EMA / chart-style changes can redraw it
function openReview(s, data, { scroll = true } = {}) {
  const A = s.acc; const cs = data.candles;
  const endEq = A.curve?.at(-1)?.[1] ?? A.cash; const ret = endEq / A.capital - 1;
  const a = cs[s.startIndex]; const z = cs[Math.min(cs.length - 1, s.cursor ?? cs.length - 1)];
  const hold = a && z ? z[4] / a[1] - 1 : null;
  const root = document.getElementById('fu-root'); if (!root) return;
  root.innerHTML = `<section class="card" style="margin-bottom:16px"><header class="card-h"><h3>Review: ${esc(s.name)} FUT · ${esc(s.exchange)}</h3><span class="sub">${a ? fmtDay(a[0]) : ''} → ${z ? fmtDay(z[0]) : ''}</span><button class="btn sm" data-fu="back">← Back</button></header>
    <div class="kpis" style="margin-bottom:14px">${[['Return on capital', `<span class="${cls(ret)}">${pct(ret)}</span>`, `${inr(A.capital)} → ${inr(endEq)}`], ['Max drawdown', `<span class="${cls(A.maxDD)}">${pct(A.maxDD)}</span>`, 'close to close'],
      ['Underlying', `<span class="${cls(hold)}">${pct(hold)}</span>`, 'buy & hold, no leverage'], ['Trades', (A.trades || []).length, `${A.calls || 0} margin call${A.calls === 1 ? '' : 's'}${A.forced ? `, ${A.forced} forced` : ''}`], ['Charges', inr(A.charges), 'incl. rollovers']]
      .map(([k, v, x]) => `<div class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${x}</div></div>`).join('')}</div>
    <div data-chart-wrap><div class="row wrap" style="margin-bottom:6px;gap:8px">${maChips(practiceMas(), 'data-fu-ema')}${drawToolbar()}<span class="faint" style="font-size:12px">Shift+click to measure</span></div><div id="fu-rchart" style="height:520px;position:relative"></div></div>
    ${(A.trades || []).length ? `<div class="table-wrap" style="margin-top:12px"><table class="tbl fu-tbl"><thead><tr><th>Side</th><th>Lots</th><th>Entry → exit</th><th>Exit</th><th class="r">Leverage</th><th class="r">Underlying</th><th class="r">Net</th><th class="r">% of acct</th><th class="r">R</th><th class="r" title="Worst open loss while you held, as % of the account at entry">Worst open</th><th title="RS vs Nifty and Nifty 500 breadth on the day before entry">Market at entry</th><th class="r" title="Lowest account ÷ required margin while held (1× = margin call)">Cushion</th></tr></thead><tbody>
      ${A.trades.map((t) => `<tr><td data-l="Side"><span class="side ${t.side}">${t.side}</span></td><td class="num" data-l="Lots">${nf0.format(t.lots)}${t.units?.length > 1 ? ` <small class="faint">(${t.units.length - 1} add${t.units.length > 2 ? 's' : ''})</small>` : ''}</td><td class="num" data-l="Prices">${nf2.format(t.entryPrice)} → ${nf2.format(t.exitPrice)}</td><td class="faint" data-l="Exit">${esc(t.exitReason)}${t.calls ? ` · ⚠${t.calls}` : ''}${t.rolls ? ` · 🔁${t.rolls}` : ''}</td>
        <td class="r num ${levTone(t.peakLev)}" data-l="Leverage">${lev(t.peakLev)}</td><td class="r num ${cls(t.move)}" data-l="Underlying">${pct(t.move, 2)}</td><td class="r num ${cls(t.net)}" data-l="Net">${inr(t.net, { sign: true })}</td><td class="r num ${cls(t.net)}" data-l="% of acct">${pct(t.net / t.eq0)}</td><td class="r num ${cls(t.r)}" data-l="R">${rfmt(t.r)}</td><td class="r num ${cls(t.worstPct)}" data-l="Worst open">${pct(t.worstPct)}${t.slip > 0 ? `<div class="neg" style="font-size:11px">gap ${inr(-t.slip)}</div>` : ''}</td><td data-l="Market at entry">${ctxCell(t)}</td><td class="r num ${t.minCover != null && t.minCover < 1.25 ? 'neg' : ''}" data-l="Cushion">${t.minCover == null ? '—' : `${t.minCover.toFixed(2)}×`}</td></tr>`).join('')}
    </tbody></table></div><div class="faint" style="font-size:12px;margin-top:6px">Underlying = the price move you caught on the first lot; % of acct = what leverage made of it.</div>` : '<div class="empty-sm" style="margin-top:12px">No trades taken.</div>'}
  </section>`;
  const C = { text: css('--muted'), border: css('--border'), green: css('--green'), red: css('--red'), accent: css('--accent'), gold: css('--gold') };
  const ch = createChart(document.getElementById('fu-rchart'), { autoSize: true, layout: { background: { color: 'transparent' }, textColor: C.text, fontSize: 11, attributionLogo: true }, grid: { vertLines: { visible: false }, horzLines: { color: 'rgba(128,128,128,.08)' } }, timeScale: { borderColor: C.border }, rightPriceScale: { borderColor: C.border } });
  const ser = addPriceSeries(ch, C);
  ser.setData(cs.map((c) => ({ time: toTime(c[0]), open: c[1], high: c[2], low: c[3], close: c[4] })));
  for (const n of practiceMas()) {
    const v = emaValues(cs, n);
    ch.addSeries(LineSeries, { color: maColor(n), lineWidth: n === 200 ? 2 : 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false })
      .setData(cs.map((c, i) => (v[i] == null ? { time: toTime(c[0]) } : { time: toTime(c[0]), value: v[i] })));
  }
  const eqS = ch.addSeries(LineSeries, { color: C.accent, lineWidth: 2, priceLineVisible: false, title: 'Account', priceFormat: { type: 'price', precision: 0, minMove: 1 } }, 1);
  eqS.setData((A.curve || []).map(([t, v]) => ({ time: toTime(t), value: v })));
  const panes = ch.panes(); if (panes[1]) panes[1].setHeight(130);
  const marks = [];
  for (const t of A.trades || []) {
    const long = t.side === 'LONG';
    (t.units || []).forEach((u, i) => cs[u.bar] && marks.push({ time: toTime(cs[u.bar][0]), position: long ? 'belowBar' : 'aboveBar', color: C.accent, shape: long ? 'arrowUp' : 'arrowDown', text: `${i ? 'Add' : long ? 'Buy' : 'Short'} ${nf0.format(u.qty / A.units)}L` }));
    (t.exits || []).forEach((e) => cs[e.bar] && marks.push({ time: toTime(cs[e.bar][0]), position: long ? 'aboveBar' : 'belowBar', color: /Margin/.test(e.reason) ? C.red : C.gold, shape: 'circle', text: e.reason }));
  }
  marks.sort((p, q) => (p.time > q.time ? 1 : p.time < q.time ? -1 : 0));
  createSeriesMarkers(ser, marks);
  ch.timeScale().setVisibleLogicalRange({ from: Math.max(0, s.startIndex - 40), to: Math.min(cs.length, (s.cursor ?? cs.length) + 20) });
  REV = { s, data };
  attachDrawings({ chart: ch, series: ser, host: document.getElementById('fu-rchart'), key: `fu:${s.id}`, times: () => cs.map((c) => c[0]), candles: () => cs });
  if (scroll) root.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------- setup ----------
let names = null;
async function loadNames() {
  if (names || !kite().connected || kite().mock || !kite().clientSearch) return;
  try {
    const out = new Map();
    for (const ex of ['NFO', 'MCX']) for (const i of await listFor(ex)) if (i.t === 'FUT' && i.n && !out.has(`${ex}:${i.n}`)) out.set(`${ex}:${i.n}`, { name: i.n, ex });
    names = [...out.values()];
    const dl = document.getElementById('fu-names');
    if (dl) dl.innerHTML += names.filter((x) => !catalogOf(x.name, x.ex)).map((x) => `<option value="${esc(x.name)}">${x.ex}</option>`).join('');
  } catch { /* the catalogue still works */ }
}

async function fillInstrument(form, { quiet = false } = {}) {
  const name = form.name.value.trim().toUpperCase(); if (!name) return;
  const cat = catalogOf(name) || null;
  const ex = cat?.ex || names?.find((x) => x.name === name)?.ex || form.exchange.value;
  form.exchange.value = ex;
  let units = cat?.units ?? null; let symbol = null;
  const hint = document.getElementById('fu-inst');
  try {
    const { contract } = await tokenFor(ex, name);
    if (contract) { symbol = contract.s; if (ex !== 'MCX' && contract.l > 0) units = contract.l; }
  } catch (e) { if (!quiet && hint) hint.textContent = e.message; }
  if (units) form.units.value = units;
  if (!form.marginPct.value || !quiet) form.marginPct.value = (defaultMargin(name, ex) * 100).toFixed(1);
  if (hint) hint.innerHTML = `${esc(cat?.label || name)} · ${ex}${cat?.quote ? ` · priced ${cat.quote}` : ''}${symbol ? ` · current contract <b>${esc(symbol)}</b>` : ''}${ex === 'MCX' && !cat ? ' · <span class="gold">enter the units per lot (MCX quotes per 10 g / kg / barrel)</span>' : ''}`;
  if (symbol && kite().connected && !kite().mock) kiteMargin(form, symbol, ex);
}

async function kiteMargin(form, symbol, ex) {
  const units = Number(form.units.value) || 1;
  try {
    const m = await api(`/api/futures/margin?${new URLSearchParams({ exchange: ex, symbol, units })}`);
    form.marginPct.value = (m.pct * 100).toFixed(1);
    const hint = document.getElementById('fu-inst'); if (hint) hint.innerHTML += ` · Kite margin today <b>${inr(m.margin)}</b> per lot (${(m.pct * 100).toFixed(1)}%)`;
  } catch { /* keep the estimate */ }
}

function paintCalc(form) {
  const out = document.getElementById('fu-calc-out'); if (!out) return;
  const v = (k) => Number(document.querySelector(`[data-calc="${k}"]`)?.value);
  const price = v('price'); const stopPct = v('stop') / 100; const gap = (v('gap') || 0) / 100;
  const units = Number(form.units.value); const m = Number(form.marginPct.value) / 100; const risk = Number(form.riskPct.value) || 1; const cap = Number(form.capital.value) || 0;
  if (!(price > 0 && stopPct > 0 && units > 0)) { out.innerHTML = '<span class="faint">Enter the price (and pick an underlying above for its lot size).</span>'; return; }
  const rows = [1, 2, 3, 5].map((lots) => ({ lots, c: capitalFor({ units, entry: price, stop: price * (1 - stopPct), lots, riskPct: risk, gapPct: gap, marginPct: m || null }) }));
  const c1 = rows[0].c;
  out.innerHTML = `<div style="margin:8px 0">1 lot = ${nf0.format(units)} units × ₹${nf2.format(price)} = <b>${inr(units * price)}</b> of position${m ? ` · margin about <b>${inr(c1.margin)}</b>` : ''}. A ${pct(stopPct, 1, false)} stop risks <b>${inr(c1.stopRisk)}</b> per lot${gap ? `, <b>${inr(c1.stopRisk + c1.gapRisk)}</b> with a ${pct(gap, 1, false)} gap` : ''}.</div>
    <div class="table-wrap"><table class="tbl fu-tbl"><thead><tr><th>Lots</th><th class="r">Capital to risk ${risk}% at the stop</th><th class="r">Safe (with the gap${m ? ', margin ×1.5' : ''})</th><th class="r">Leverage at safe capital</th><th class="r">Your ${inr(cap)}</th></tr></thead><tbody>
    ${rows.map(({ lots, c }) => `<tr><td data-l="Lots"><b>${lots}</b></td><td class="r num" data-l="At the stop">${inr(c.byRisk)}</td><td class="r num" data-l="Safe"><b>${inr(c.safe)}</b>${c.marginBound ? ' <small class="faint">margin</small>' : ''}</td><td class="r num" data-l="Leverage">${lev(c.leverage)}</td><td class="r" data-l="Yours">${cap >= c.safe ? '<span class="pos">✓ enough</span>' : cap >= c.byRisk ? '<span class="gold">only without a gap</span>' : `<span class="neg">${inr(c.safe - cap)} short</span>`}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="faint" style="font-size:12px;margin-top:6px">With ${inr(cap)}, the widest stop that keeps 1 lot within ${risk}% (gap included) is <b>${pct(Math.max(0, (cap * risk / 100) / (units * price) - gap), 2, false)}</b> of the price.</div>`;
}

function bindSetup(form) {
  const calc = document.getElementById('fu-calc');
  if (calc) { calc.addEventListener('input', () => paintCalc(form)); form.addEventListener('input', () => paintCalc(form)); calc.addEventListener('toggle', () => paintCalc(form)); }
  let t = null;
  form.name.addEventListener('change', () => { clearTimeout(t); t = setTimeout(() => fillInstrument(form), 50); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('fu-err'); err.textContent = '';
    const fd = new FormData(form);
    const name = String(fd.get('name') || '').trim().toUpperCase();
    const b = { name, exchange: fd.get('exchange'), label: catalogOf(name)?.label || name, units: Number(fd.get('units')), marginPct: Number(fd.get('marginPct')) / 100, capital: Number(fd.get('capital')) || 600000, riskPct: Number(fd.get('riskPct')) || 1, blind: fd.get('blind') === 'on' };
    b.start = fd.get('start') ? new Date(`${fd.get('start')}T09:15:00+05:30`).toISOString() : randomFutStart();
    if (!name) { err.textContent = 'Pick an underlying (or 🎲 Surprise me).'; return; }
    if (!(b.units > 0)) { err.textContent = 'Enter the lot size (units per lot).'; return; }
    if (!(b.marginPct > 0 && b.marginPct < 1)) { err.textContent = 'Margin should be between 1% and 99%.'; return; }
    saveOpts({ name, exchange: b.exchange, units: b.units, marginPct: (b.marginPct * 100).toFixed(1), capital: b.capital, riskPct: b.riskPct, blind: b.blind });
    const btn = form.querySelector('[type=submit]'); btn.disabled = true; btn.textContent = 'Loading…';
    try { await startSession(b); } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = '▶ Start replay'; }
  });
}

// ---------- mount & actions ----------
// EMA toggles and the candles/bars + EMA colour switches redraw whichever futures chart is open.
function redrawCharts() {
  if (F && F.s.status === 'active' && document.getElementById('fu-chart')) { buildChart(); paint(); return; }
  const host = document.getElementById('fu-rchart');
  if (REV && host) openReview(REV.s, REV.data, { scroll: false });
}
function onChange(e) {
  if (e.target.matches?.('[data-fu-breadth]')) {
    try { localStorage.setItem('tq-breadth-view', e.target.value); } catch { /* private mode */ }
    return redrawCharts();
  }
  const n = +e.target.dataset?.fuEma; if (!n || !document.getElementById('fu-root')) return;
  const on = practiceMas();
  setPracticeMas(MA_PERIODS.filter((x) => (x === n ? e.target.checked : on.includes(x))));
  redrawCharts();
}
let bound = false;
export function mountFutures() {
  const root = document.getElementById('fu-root'); if (!root) return;
  if (!bound) {
    bound = true;
    document.addEventListener('click', onClick); document.addEventListener('keydown', onKey); document.addEventListener('change', onChange);
    window.addEventListener('tq:chartstyle', () => { if (document.getElementById('fu-root')) redrawCharts(); });
  }
  REV = null;
  const form = document.getElementById('fu-setup');
  if (form) { bindSetup(form); loadNames(); if (form.name.value && !form.units.value) fillInstrument(form, { quiet: true }); }
  const sc = document.getElementById('fu-score'); if (sc) { sc.innerHTML = scoreHtml(); backfillContext(); }
  if (F && F.s.status === 'active' && document.getElementById('fu-chart')) {
    buildChart(); paint();
    if (!S.breadth && isNse()) import('./breadth.js').then((m) => m.loadBreadth()).then(() => { if (F && document.getElementById('fu-chart') && S.breadth) { buildChart(); paint(); } }).catch(() => {});
  }
}

async function onClick(e) {
  const el = e.target.closest('[data-fu]'); if (!el || !document.getElementById('fu-root')) return;
  e.preventDefault();
  const act = el.dataset.fu; const form = document.getElementById('fu-setup');
  switch (act) {
    case 'surprise': {
      const pool = FUT_CATALOG.filter((c) => c.ex === 'NFO' || !kite().mock);
      const c = pool[Math.floor(Math.random() * pool.length)];
      form.name.value = c.name; form.exchange.value = c.ex; form.start.value = ''; form.blind.checked = true; form.marginPct.value = '';
      await fillInstrument(form, { quiet: true });
      form.requestSubmit(); return;
    }
    case 'margin': { const n = form.name.value.trim().toUpperCase(); if (!n) return; form.marginPct.value = ''; await fillInstrument(form); return; }
    case 'next': return step(1);
    case 'skip': return step(Number(el.dataset.n) || 5);
    case 'end': if (F && await confirmBox('End this session?', 'Any open position is closed at the last close and the session moves to review.', 'End session')) finish(); return;
    case 'resume': return resume(el.dataset.id);
    case 'review': return resume(el.dataset.id, true);
    case 'back': return rerender();
    case 'delete': {
      if (!await confirmBox('Delete this session?', 'Its trades leave the leverage scorecard too.', 'Delete')) return;
      await api(`/api/futures/sessions/${el.dataset.id}`, { method: 'DELETE' });
      S.state.futures.sessions = sessions().filter((x) => x.id !== el.dataset.id);
      if (F?.s.id === el.dataset.id) F = null;
      return rerender();
    }
    case 'size-risk': {
      readDraft(); const o = F.draft; const px = plannedPrice(o, last()[4]);
      if (!(o.stop > 0)) { document.getElementById('fu-oerr').textContent = 'Set a stop first — the stop decides the lots.'; return; }
      const n = lotsForRisk(F.A, px, o.stop);
      F.draft = { ...o, lots: Math.min(n, maxLotsByMargin(F.A, px)) || null };
      paint();
      if (!n) document.getElementById('fu-oerr').textContent = `Even 1 lot risks more than ${F.A.riskPct}% with that stop. Use a closer stop, a mini contract, or skip the trade.`;
      return;
    }
    case 'cancel': F.orders = {}; paint(); save(); return;
    case 'exit': F.orders = { exitAll: true }; paint(); save(); return;
    case 'reduce': case 'add': {
      const v = Math.floor(Number(document.getElementById(act === 'reduce' ? 'fu-red' : 'fu-add')?.value));
      const lotsNow = F.A.pos.qty / F.A.units; const err = document.getElementById('fu-perr');
      if (!(v > 0)) { err.textContent = 'How many lots?'; return; }
      if (act === 'reduce' && v > lotsNow) { err.textContent = `You hold ${lotsNow} lot${lotsNow === 1 ? '' : 's'}.`; return; }
      if (act === 'add' && v > maxLotsByMargin(F.A, last()[4])) { err.textContent = `Free margin allows ${maxLotsByMargin(F.A, last()[4])} more.`; return; }
      F.orders = act === 'reduce' ? { ...F.orders, reduceLots: v, addLots: 0 } : { ...F.orders, addLots: v, reduceLots: 0 };
      paint(); save(); return;
    }
    default:
  }
}

function onKey(e) {
  if (!F || F.s.status !== 'active' || !document.getElementById('fu-chart')) return;
  if (e.target.closest('input, textarea, select') || document.getElementById('modal-root')?.innerHTML) return;
  if (e.key === 'ArrowRight' || e.key === ' ') { e.preventDefault(); step(e.shiftKey ? 5 : 1); }
}
