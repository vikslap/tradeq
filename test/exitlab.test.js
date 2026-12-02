import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate, exitRules, excursion, afterExit, ruleStats, riskPerShare, analyse } from '../public/exitlab.js';

// Bars: [ts, open, high, low, close]; one per day.
const T0 = Date.parse('2024-01-01T03:45:00Z');
const mk = (rows) => rows.map(([o, h, l, c], i) => [T0 + i * 86400000, o, h, l, c, 1000]);
const flat = (n, px = 100) => Array.from({ length: n }, () => [px, px + 1, px - 1, px]);
const rule = (id, o) => exitRules(o).find((r) => r.id === id);
// Long at 100, stop 90 (1R = 10), entered on bar 5.
const trade = (o = {}) => ({ side: 'LONG', qty: 10, entryPrice: 100, initialStop: 90, stop: 90, entryBar: 5, ...o });

test('risk per share needs an initial stop', () => {
  assert.equal(riskPerShare(trade()), 10);
  assert.equal(riskPerShare(trade({ initialStop: null })), null);
});

test('actual rule reproduces your own exit, whatever the size', () => {
  const cs = mk(flat(40));
  const small = simulate(trade({ qty: 3, exitBar: 20, exitPrice: 120, exitReason: 'Manual' }), cs, rule('actual'));
  assert.equal(small.r, 2); assert.equal(small.bars, 15);
});

test('time cap exits at the close of the limit bar only if you held longer', () => {
  const cs = mk([...flat(10), ...Array.from({ length: 40 }, (_, i) => [100 + i, 101 + i, 99 + i, 100 + i])]);
  const long = trade({ exitBar: 45, exitPrice: 135 });
  const capped = simulate(long, cs, rule('cap', { n: 10 }));
  assert.equal(capped.exitBar, 15); assert.equal(capped.reason, 'Time limit');
  assert.equal(capped.r, (cs[15][4] - 100) / 10);
  const early = trade({ exitBar: 8, exitPrice: 95 });
  assert.equal(simulate(early, cs, rule('cap', { n: 10 })).r, -0.5);
});

test('no-progress stop only cuts trades that never closed at +1R', () => {
  const stuck = mk(flat(60)); // goes nowhere
  const t = trade({ exitBar: 50, exitPrice: 100 });
  const r1 = simulate(t, stuck, rule('noprog', { p: 10 }));
  assert.equal(r1.reason, 'No progress'); assert.equal(r1.exitBar, 15);
  const runs = mk([...flat(8), [100, 112, 99, 111], ...flat(51, 111)]); // +1.1R close on bar 8
  assert.equal(simulate(t, runs, rule('noprog', { p: 10 })).exitBar, 50); // made progress: your own exit stands
});

test('fixed target fills at the target, gap fills at the open; stop first when both touched', () => {
  const cs = mk([...flat(6), [101, 125, 100, 120], ...flat(10, 120)]);
  assert.equal(simulate(trade(), cs, rule('tgt2')).r, 2);
  const gap = mk([...flat(6), [135, 136, 134, 135], ...flat(5, 135)]);
  assert.equal(simulate(trade(), gap, rule('tgt3')).r, 3.5);
  const both = mk([...flat(6), [100, 140, 85, 120], ...flat(5, 120)]);
  assert.equal(simulate(trade(), both, rule('tgt3')).r, -1);
});

test('EMA trail exits at the next open after a close below the average', () => {
  // Rises steadily, then one close far below → out next open.
  const up = Array.from({ length: 40 }, (_, i) => [100 + i, 101 + i, 99.5 + i, 100.5 + i]);
  const cs = mk([...up, [139, 140, 120, 121], [118, 119, 117, 118], ...flat(5, 118)]);
  const t = trade({ entryBar: 25, entryPrice: 125, initialStop: 115 });
  const res = simulate(t, cs, rule('ema20'));
  assert.equal(res.exitBar, 41); assert.equal(res.reason, 'Trail');
  assert.equal(res.r, (118 - 125) / 10);
});

test('half at +2R then breakeven: worst case is +1R once the target is hit', () => {
  const cs = mk([...flat(6), [101, 121, 100, 118], [117, 118, 99, 100], ...flat(5, 100)]);
  const res = simulate(trade(), cs, rule('half2'));
  assert.equal(res.r, 1); assert.equal(res.reason, 'Breakeven stop');
});

test('rules still open when data ends are closed at the last close and flagged', () => {
  const cs = mk(flat(20, 100));
  const res = simulate(trade(), cs, rule('tgt3'));
  assert.equal(res.open, true); assert.equal(res.r, 0); assert.equal(res.reason, 'Data end');
});

test('shorts mirror', () => {
  const cs = mk([...flat(6), [99, 100, 79, 80], ...flat(5, 80)]);
  const res = simulate({ side: 'SHORT', entryPrice: 100, initialStop: 110, entryBar: 5 }, cs, rule('tgt2'));
  assert.equal(res.r, 2);
});

test('excursion: best open profit and how much was kept', () => {
  const cs = mk([...flat(5), [100, 101, 95, 100], [100, 130, 99, 125], [125, 126, 110, 112], ...flat(5, 112)]);
  const ex = excursion(trade({ exitBar: 7, exitPrice: 112 }), cs);
  assert.equal(ex.best, 3); assert.equal(ex.worst, -0.5); assert.equal(ex.actual, 1.2);
  assert.ok(Math.abs(ex.capture - 0.4) < 1e-9);
  assert.equal(excursion(trade({ exitBar: 7, exitPrice: 95 }), cs).capture, null); // losers: no capture %
});

test('after exit: closes at each horizon and the best run, null when data runs out', () => {
  const cs = mk([...flat(10), ...Array.from({ length: 30 }, (_, i) => [100 + i, 101 + i, 99 + i, 100 + i])]);
  const a = afterExit(trade({ exitBar: 10, exitPrice: 100 }), cs, [5, 10, 50]);
  assert.equal(a.at[5], 0.5); assert.equal(a.at[10], 1); assert.equal(a.at[50], null);
  assert.equal(a.run, 3);
});

test('rule stats: R per month held, losing run and drawdown', () => {
  const st = ruleStats([{ r: -1, bars: 5 }, { r: -1, bars: 5 }, { r: 3, bars: 32 }, null, { r: -1, bars: 21 }]);
  assert.equal(st.n, 4); assert.equal(st.total, 0); assert.equal(st.winRate, 0.25);
  assert.equal(st.worstStreak, 2); assert.equal(st.maxDD, -2);
  assert.equal(st.perMonth, 0);
});

test('analyse skips trades without a stop or candles, and runs every rule', () => {
  const cs = mk(flat(40));
  const sessions = [{ id: 'a', trades: [trade({ exitBar: 10, exitPrice: 110 }), trade({ initialStop: null, exitBar: 10, exitPrice: 110 })] }, { id: 'b', trades: [trade({ exitBar: 9, exitPrice: 90 })] }];
  const out = analyse(sessions, (s) => (s.id === 'a' ? cs : null), { n: 21, p: 15 });
  assert.equal(out.rows.length, 1); assert.equal(out.skipped, 2);
  assert.equal(out.stats.length, exitRules().length);
  assert.equal(out.stats.find((x) => x.rule.id === 'actual').st.total, 1);
});
