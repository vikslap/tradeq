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
