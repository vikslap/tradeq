import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAccount, stepFut, closeOut, equityAt, checkEntry, lotsForRisk, maxLotsByMargin, leverageScore, sizedAs, chargeOf, SQUAREOFF_FEE } from '../public/futures.js';

const T0 = Date.parse('2024-01-01T03:45:00Z');
const bar = (i, o, h, l, c) => [T0 + i * 86400000, o, h, l, c, 1000];
// Nifty-like: lot 50, 10% margin, ₹5 lakh account.
const acc = () => newAccount({ capital: 500000, riskPct: 1, units: 50, marginPct: 0.1, exchange: 'NFO' });
const run = (A, bars, orders = {}) => { let ev = []; bars.forEach((b, k) => { const r = stepFut(A, b, k, orders[k] || {}); A = r.A; ev = ev.concat(r.events); }); return { A, ev }; };

test('entry at the open blocks margin; leverage = position value ÷ account', () => {
  const { A } = run(acc(), [bar(0, 20000, 20100, 19900, 20050)], { 0: { entry: { side: 'LONG', lots: 2, stop: 19800 } } });
  assert.equal(A.pos.qty, 100);
  assert.equal(A.pos.entryPrice, 20000);
  const buy = chargeOf('NFO', 'BUY', 100 * 20000);
  assert.equal(Math.round(equityAt(A, 20050)), Math.round(500000 - buy + 50 * 100));
  assert.ok(Math.abs(A.pos.peakNotional / A.pos.eq0 - 4.01) < 0.02); // ₹20 lakh on ₹5 lakh ≈ 4×
});

test('stop is hit intrabar; P&L, charges and R recorded with leverage facts', () => {
  const { A } = run(acc(), [bar(0, 20000, 20100, 19900, 20050), bar(1, 20000, 20020, 19700, 19750)], { 0: { entry: { side: 'LONG', lots: 2, stop: 19800 } } });
  assert.equal(A.pos, null);
  const t = A.trades[0];
  assert.equal(t.exitReason, 'Stop'); assert.equal(t.exitPrice, 19800);
  assert.equal(t.gross, -20000);
  assert.ok(t.charges > 0 && Math.abs(t.net - (t.gross - t.charges)) < 0.01);
  assert.ok(Math.abs(t.r - t.net / 20000) < 1e-9);
  assert.ok(t.entryLev > 3.9 && t.entryLev < 4.1);
  assert.ok(Math.abs(A.cash - (500000 + t.net)) < 0.01, 'account = capital + net');
});

test('margin call at the close; still short at the next open → squared off with the fee', () => {
  // 9 lots × 50 × 10,000 = ₹45 lakh on ₹5 lakh (9×). Margin ₹4.5 lakh. A 2% fall costs ₹90k.
  const bars = [bar(0, 10000, 10010, 9990, 10000), bar(1, 9990, 9995, 9790, 9800), bar(2, 9780, 9800, 9700, 9750)];
  const { A, ev } = run(acc(), bars, { 0: { entry: { side: 'LONG', lots: 9 } } });
  assert.ok(ev.some((e) => /Margin call/.test(e.text)));
  assert.equal(A.pos, null);
  const t = A.trades[0];
  assert.equal(t.exitReason, 'Margin square-off'); assert.equal(t.exitPrice, 9780); assert.equal(t.forced, true);
  assert.ok(t.charges >= SQUAREOFF_FEE);
  assert.equal(A.forced, 1); assert.equal(A.calls, 1);
});

test('reducing lots before the open clears the margin call', () => {
  const bars = [bar(0, 10000, 10010, 9990, 10000), bar(1, 9990, 9995, 9790, 9800), bar(2, 9800, 9820, 9790, 9810)];
  const { A } = run(acc(), bars, { 0: { entry: { side: 'LONG', lots: 9 } }, 2: { reduceLots: 5 } });
  assert.equal(A.forced, 0);
  assert.equal(A.pos.qty, 200);
});

test('rollover charges a round trip each new month while open', () => {
  const jan31 = Date.parse('2024-01-31T03:45:00Z'); const feb1 = Date.parse('2024-02-01T03:45:00Z');
  let A = acc();
  A = stepFut(A, [jan31, 100, 101, 99, 100], 0, { entry: { side: 'LONG', lots: 1, stop: 90 } }).A;
  const before = A.charges;
  const r = stepFut(A, [feb1, 100, 101, 99, 100], 1, {});
  assert.ok(r.A.charges > before); assert.equal(r.A.pos.rolls, 1);
  assert.ok(r.events.some((e) => /Rolled/.test(e.text)));
});

test('entry checks: margin, stop side, whole lots; sizing helpers', () => {
  const A = acc();
  assert.match(checkEntry(A, { side: 'LONG', lots: 11, stop: 19000 }, 20000), /Not enough margin/); // 11 lots need ₹11 lakh
  assert.match(checkEntry(A, { side: 'LONG', lots: 1, stop: 20100 }, 20000), /below/);
  assert.match(checkEntry(A, { side: 'LONG', lots: 1.5 }, 20000), /whole/);
  assert.equal(checkEntry(A, { side: 'SHORT', lots: 2, stop: 20200 }, 20000), null);
  assert.equal(maxLotsByMargin(A, 20000), 5);
  assert.equal(lotsForRisk(A, 20000, 19800), 0); // 1% = ₹5,000; one lot risks ₹10,000
  assert.equal(lotsForRisk(A, 20000, 19950), 2);
});

test('an entry whose open gaps past the stop is cancelled', () => {
  const { A, ev } = run(acc(), [bar(0, 19700, 19800, 19600, 19750)], { 0: { entry: { side: 'LONG', lots: 1, stop: 19800 } } });
  assert.equal(A.pos, null); assert.ok(ev.some((e) => /cancelled/.test(e.text)));
});

test('session end closes the position at the last close', () => {
  let { A } = run(acc(), [bar(0, 20000, 20100, 19900, 20050)], { 0: { entry: { side: 'SHORT', lots: 1, stop: 20300 } } });
  A = closeOut(A, bar(0, 20000, 20100, 19900, 20050), 0);
  assert.equal(A.trades[0].exitReason, 'Session end'); assert.equal(A.trades[0].gross, -2500);
});

test('scorecard: same trades at 1× and at the risk rule; verdict follows the edge', () => {
  // Winners at 4× and losers at 8× → "leaking" note; overall edge positive.
  const mk = (net, lev, i) => ({ side: 'LONG', qty: 50, lots: 1, entryPrice: 100, initialStop: 95, exits: [{ qty: 50, price: 100 + net / 50, pnl: net }], charges: 0, net, gross: net, eq0: 100 * 50 / lev, peakLev: lev, entryLev: lev, r: net / 250, forced: false });
  const trades = [mk(500, 4), mk(600, 4), mk(-250, 8), mk(400, 4), mk(-250, 8), mk(300, 4)];
  const sc = leverageScore([{ acc: { trades, calls: 0, maxDD: -0.03, riskPct: 1 } }]);
  assert.ok(sc.edge > 0);
  assert.equal(sc.verdict.tone, 'mixed'); assert.match(sc.verdict.text, /more leverage on losers/);
  const s = sizedAs(trades[0], 50, 1);
  assert.equal(Math.round(s.oneX), Math.round(500 * (trades[0].eq0 / 100) / 50)); // 1× = account ÷ price units
  assert.equal(sc.buckets.length, 2);
});

test('scorecard says hurting when the trades lose on the underlying', () => {
  const mk = (net) => ({ side: 'LONG', qty: 50, lots: 1, entryPrice: 100, initialStop: 95, exits: [{ qty: 50, price: 100 + net / 50, pnl: net }], charges: 0, net, gross: net, eq0: 1000, peakLev: 5, entryLev: 5, r: net / 250, forced: false });
  const sc = leverageScore([{ acc: { trades: [mk(-100), mk(-100), mk(50), mk(-100), mk(60)], calls: 0, maxDD: 0, riskPct: 1 } }]);
  assert.equal(sc.verdict.tone, 'bad');
});

test('limit entry: fills at the open if better, at the limit if the low reaches it, else expires or carries (GTT)', () => {
  const e = (extra) => ({ entry: { side: 'LONG', lots: 1, stop: 19500, type: 'LIMIT', price: 19900, ...extra } });
  let r = stepFut(acc(), bar(0, 20000, 20100, 19850, 20050), 0, e());
  assert.equal(r.A.pos.entryPrice, 19900);
  r = stepFut(acc(), bar(0, 19800, 19900, 19700, 19850), 0, e());
  assert.equal(r.A.pos.entryPrice, 19800); // opened below the limit: filled at the open
  r = stepFut(acc(), bar(0, 20000, 20100, 19950, 20050), 0, e());
  assert.equal(r.A.pos, null); assert.ok(r.events.some((x) => /expired/.test(x.text))); assert.equal(r.left.entry, undefined);
  r = stepFut(acc(), bar(0, 20000, 20100, 19950, 20050), 0, e({ validity: 'GTT' }));
  assert.equal(r.A.pos, null); assert.equal(r.left.entry.price, 19900);
});

test('SL (stop-entry) buy triggers on the way up; a gap above fills at the open', () => {
  const e = { entry: { side: 'LONG', lots: 1, stop: 19800, type: 'SL', price: 20100 } };
  assert.equal(stepFut(acc(), bar(0, 20000, 20150, 19950, 20120), 0, e).A.pos.entryPrice, 20100);
  assert.equal(stepFut(acc(), bar(0, 20200, 20300, 20150, 20250), 0, e).A.pos.entryPrice, 20200);
  assert.equal(stepFut(acc(), bar(0, 20000, 20050, 19950, 20020), 0, e).A.pos, null);
});

test('on an intrabar fill only the stop is checked that bar', () => {
  // Limit buy at 19900 fills; the same bar's low 19700 is under the stop 19800 → stopped at 19800.
  const r = stepFut(acc(), bar(0, 20000, 20400, 19700, 20300), 0, { entry: { side: 'LONG', lots: 1, stop: 19800, target: 20300, type: 'LIMIT', price: 19900 } });
  assert.equal(r.A.pos, null); assert.equal(r.A.trades[0].exitReason, 'Stop'); assert.equal(r.A.trades[0].exitPrice, 19800);
  // Target touched the same bar but not taken (can't know the order).
  const r2 = stepFut(acc(), bar(0, 20000, 20400, 19850, 20300), 0, { entry: { side: 'LONG', lots: 1, stop: 19800, target: 20300, type: 'LIMIT', price: 19900 } });
  assert.ok(r2.A.pos);
});

test('entry checks for limit / SL', () => {
  const A = acc();
  assert.match(checkEntry(A, { side: 'LONG', lots: 1, type: 'SL', price: 19900 }, 20000), /above/);
  assert.match(checkEntry(A, { side: 'LONG', lots: 1, type: 'LIMIT' }, 20000), /limit price/);
  assert.match(checkEntry(A, { side: 'LONG', lots: 1, type: 'LIMIT', price: 19900, stop: 19950 }, 20000), /below your entry/);
  assert.equal(checkEntry(A, { side: 'SHORT', lots: 1, type: 'SL', price: 19900, stop: 20100 }, 20000), null);
});

test('scorecard: risk rule skips trades where even 1 lot risks too much; risk per trade measured', () => {
  // ₹1 lakh account, lot 50, stop ₹30 away → 1 lot risks ₹1,500 = 1.5% > 1% rule.
  const t = { side: 'LONG', qty: 50, lots: 1, entryPrice: 1000, initialStop: 970, risk: 1500, exits: [{ qty: 50, price: 1040, pnl: 2000 }], charges: 0, net: 2000, gross: 2000, eq0: 100000, peakLev: 0.5, entryLev: 0.5, r: 1.33, forced: false };
  const sc = leverageScore([{ acc: { trades: [t, t, t, t, t], calls: 0, maxDD: 0, riskPct: 1 } }]);
  assert.equal(sc.ruleSkipped, 5); assert.equal(sc.ruleTaken, 0);
  assert.ok(Math.abs(sc.riskAvg - 0.015) < 1e-9);
  assert.equal(sc.verdict.tone, 'mixed'); assert.match(sc.verdict.text, /risked 1\.5%/);
});

test('gap through the stop records the extra loss beyond it; margin cushion tracked', async () => {
  const { stepFut: step } = await import('../public/futures.js');
  let A = acc();
  A = step(A, bar(0, 20000, 20100, 19950, 20050), 0, { entry: { side: 'LONG', lots: 2, stop: 19800 } }).A;
  const r = step(A, bar(1, 19700, 19750, 19600, 19650), 1, {});
  const t = r.A.trades[0];
  assert.equal(t.exitReason, 'Stop (gap)');
  assert.equal(t.slip, 100 * 100); // opened 100 below the stop × 100 units
  assert.ok(t.minCover > 1 && t.minCover < 3);
});

test('payoff, Kelly-based affordable leverage and losing-streak table', async () => {
  const { leverageScore: score, maxLossStreak, expectedStreak } = await import('../public/futures.js');
  // 10 trades: 6 wins of +2R, 4 losses of −1R; stop 2% away; 2× leverage; risk ₹1,000 on ₹1 lakh.
  const mk = (r, k) => ({ side: 'LONG', qty: 100, lots: 1, entryPrice: 1000, initialStop: 980, stopPct: 0.02, risk: 2000, exits: [{ qty: 100, price: 1000 + r * 20, pnl: r * 2000 }], charges: 0, net: r * 2000, gross: r * 2000, eq0: 100000, peakLev: 1, entryLev: 1, r, forced: false, exitTime: `2024-01-${String(k + 1).padStart(2, '0')}` });
  const rs = [2, -1, -1, 2, 2, -1, 2, -1, 2, 2];
  const sc = score([{ acc: { trades: rs.map(mk), calls: 0, maxDD: 0, riskPct: 1 } }]);
  assert.equal(sc.avgWinR, 2); assert.equal(sc.avgLossR, -1); assert.equal(sc.payoff, 2);
  assert.ok(Math.abs(sc.kelly - (0.6 - 0.4 / 2)) < 1e-9); // 0.4 → half-Kelly 20% risk
  assert.ok(Math.abs(sc.levAfford - 0.2 / 0.02) < 1e-9);
  assert.equal(sc.profitFactor, 24000 / 8000);
  assert.equal(maxLossStreak(rs.map(mk)), 2);
  assert.equal(expectedStreak(0.5, 64), 6);
  const two = sc.streakTable.find((x) => x.lev === 2);
  assert.ok(two.dd > sc.streakTable.find((x) => x.lev === 1).dd);
});

test('context at entry: with / against flips for shorts', async () => {
  const { contextOf, leverageScore: score } = await import('../public/futures.js');
  assert.deepEqual(contextOf({ side: 'LONG', ctx: { rs: 0.02, net10: 40 } }), { rs: 'with', br: 'with' });
  assert.deepEqual(contextOf({ side: 'SHORT', ctx: { rs: 0.02, net10: -40 } }), { rs: 'against', br: 'with' });
  assert.deepEqual(contextOf({ side: 'LONG', ctx: { rs: null, net10: null, pct50: 40 } }), { rs: null, br: 'against' });
  const t = (net, ctx) => ({ side: 'LONG', qty: 1, lots: 1, entryPrice: 100, exits: [{ qty: 1, price: 100, pnl: net }], charges: 0, net, gross: net, eq0: 1000, peakLev: 1, r: null, ctx });
  const sc = score([{ acc: { trades: [t(50, { rs: 0.1, net10: 5 }), t(-20, { rs: -0.1, net10: 5 }), t(10, null)], calls: 0, maxDD: 0, riskPct: 1 } }]);
  assert.equal(sc.context.tagged, 2); assert.equal(sc.context.untagged, 1);
  assert.equal(sc.context.rows.find((r) => r.label === 'RS with you').net, 50);
});

test('capital for 1% risk: stop distance, gap allowance and margin floor', async () => {
  const { capitalFor, gapStats, capitalNeeds } = await import('../public/futures.js');
  // TCS-like: 175 units, ₹3,000, stop ₹60 away → 1 lot risks ₹10,500 → ₹10.5 lakh for 1%.
  const c = capitalFor({ units: 175, entry: 3000, stop: 2940, riskPct: 1 });
  assert.equal(c.byRisk, 1050000);
  const g = capitalFor({ units: 175, entry: 3000, stop: 2940, riskPct: 1, gapPct: 0.01 }); // + ₹30 gap
  assert.equal(Math.round(g.safe), 1575000);
  // Tight stop: margin (20% × ₹5.25 lakh × 1.5 cushion) decides.
  const m = capitalFor({ units: 175, entry: 3000, stop: 2995, riskPct: 1, marginPct: 0.2 });
  assert.ok(m.marginBound); assert.equal(Math.round(m.safe), 157500);
  const cs = Array.from({ length: 40 }, (_, i) => [i, 100 + (i % 5 === 0 ? 2 : 0), 102, 99, 100]);
  const s = gapStats(cs);
  assert.ok(s.gap95 >= 0.02 - 1e-9 && s.atrPct > 0);
  const t = { side: 'LONG', qty: 350, lots: 2, entryPrice: 3000, initialStop: 2940, exits: [], net: 0, eq0: 600000, slip: 0 };
  const out = capitalNeeds([{ name: 'TCS', exchange: 'NFO', acc: { capital: 600000, marginPct: 0.2, trades: [t] } }]);
  assert.equal(out.groups[0].need, 1050000); assert.equal(out.fit, 0);
});
