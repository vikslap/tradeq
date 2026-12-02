import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepBar, tradeResult, scoreTrade, randomStart, practiceStats } from '../public/practice.js';

const pos = (o = {}) => ({ side: 'LONG', qty: 100, entryPrice: 100, stop: 95, initialStop: 95, target: 110, ...o });
const bar = (o, h, l, c) => [Date.parse('2026-03-02T03:45:00Z'), o, h, l, c, 1000];

test('stop hit intrabar fills at the stop', () => {
  const { closed } = stepBar(pos(), bar(99, 101, 94, 96), 5);
  assert.equal(closed.exitPrice, 95); assert.equal(closed.exitReason, 'Stop');
});

test('gap through the stop fills at the open (worse than the stop)', () => {
  const { closed } = stepBar(pos(), bar(90, 92, 88, 91), 5);
  assert.equal(closed.exitPrice, 90); assert.equal(closed.exitReason, 'Stop (gap)');
  assert.ok(tradeResult(closed).r < -1);
});

test('target hit; gap above target fills at the open (better)', () => {
  assert.equal(stepBar(pos(), bar(105, 111, 104, 109), 5).closed.exitPrice, 110);
  assert.equal(stepBar(pos(), bar(113, 115, 112, 114), 5).closed.exitPrice, 113);
});

test('bar touching both stop and target assumes the stop (conservative)', () => {
  assert.equal(stepBar(pos(), bar(100, 112, 94, 105), 5).closed.exitReason, 'Stop');
});

test('shorts mirror; manual exit fills at the open; no hit keeps the position', () => {
  const s = pos({ side: 'SHORT', stop: 105, initialStop: 105, target: 90 });
  assert.equal(stepBar(s, bar(101, 106, 100, 104), 5).closed.exitPrice, 105);
  assert.equal(stepBar(pos(), bar(101, 103, 99, 102), 5, { pendingExit: true }).closed.exitPrice, 101);
  assert.equal(stepBar(pos(), bar(101, 103, 99, 102), 5).closed, null);
});

test('scoring rewards the same habits as the journal', () => {
  const win3 = { ...pos(), exitPrice: 116 };
  assert.equal(tradeResult(win3).r, 3.2);
  const xp = scoreTrade(win3, 2000).reduce((a, b) => a + b.xp, 0);
  assert.equal(xp, 10 + 3 + 5 + 15); // stop, target, risk within limit, 3R+
  const sloppy = { ...pos({ stop: null, initialStop: null, target: null }), exitPrice: 90 };
  assert.ok(scoreTrade(sloppy, 2000).reduce((a, b) => a + b.xp, 0) < 0);
});

test('random start is a past weekday with room for the future', () => {
  for (const iv of ['day', '60minute', '15minute', '5minute']) {
    const d = new Date(randomStart(iv, Date.parse('2026-11-18T12:00:00Z'), () => 0.5));
    assert.ok(d.getDay() !== 0 && d.getDay() !== 6);
    assert.ok(d < new Date('2026-11-01'));
  }
});

test('practice stats aggregate across sessions', () => {
  const s = { status: 'done', startIndex: 10, cursor: 60, risk: 2000, trades: [{ ...pos(), exitPrice: 110 }, { ...pos(), exitPrice: 95 }] };
  const st = practiceStats([s], 2000);
  assert.equal(st.trades, 2); assert.equal(st.wins, 1); assert.equal(st.totalR, 1);
  assert.ok(st.xp > 0);
});

import { fillOrder, checkOrder } from '../public/practice.js';

test('limit buy: fills at the limit intrabar, at the open if it gaps below', () => {
  const o = { type: 'LIMIT', side: 'LONG', price: 98 };
  assert.deepEqual(fillOrder(o, bar(100, 101, 97, 99)), { price: 98, atOpen: false });
  assert.deepEqual(fillOrder(o, bar(96, 99, 95, 97)), { price: 96, atOpen: true });
  assert.equal(fillOrder(o, bar(100, 102, 98.5, 101)), null);
});

test('breakout stop buy: fills when price rises to the trigger; gaps fill at the open', () => {
  const o = { type: 'STOP', side: 'LONG', price: 105 };
  assert.deepEqual(fillOrder(o, bar(103, 106, 102, 105.5)), { price: 105, atOpen: false });
  assert.deepEqual(fillOrder(o, bar(107, 108, 106, 107)), { price: 107, atOpen: true });
  assert.equal(fillOrder(o, bar(103, 104.9, 101, 104)), null);
});

test('short limit / short stop mirror the long rules', () => {
  assert.deepEqual(fillOrder({ type: 'LIMIT', side: 'SHORT', price: 102 }, bar(100, 103, 99, 101)), { price: 102, atOpen: false });
  assert.deepEqual(fillOrder({ type: 'STOP', side: 'SHORT', price: 95 }, bar(97, 98, 94, 95)), { price: 95, atOpen: false });
});

test('order validation by type', () => {
  assert.match(checkOrder({ type: 'LIMIT', side: 'LONG', price: 101 }, 100), /below the current price/);
  assert.match(checkOrder({ type: 'STOP', side: 'LONG', price: 99 }, 100), /above the current price/);
  assert.match(checkOrder({ type: 'LIMIT', side: 'LONG', price: 95, stop: 96 }, 100), /below your entry \(95\)/);
  assert.equal(checkOrder({ type: 'LIMIT', side: 'LONG', price: 95, stop: 90, target: 110 }, 100), null);
});

test('on an intrabar fill bar only the stop is checked, not the target', () => {
  const p = pos({ entryPrice: 98, stop: 94, initialStop: 94, target: 100.5 });
  assert.equal(stepBar(p, bar(100, 101, 97, 99), 5, { skipTarget: true }).closed, null);
  assert.equal(stepBar(p, bar(100, 101, 93, 99), 5, { skipTarget: true }).closed.exitReason, 'Stop');
});

import { heldOf } from '../public/practice.js';
test('practice trade holding time in chart days and candles', () => {
  const h = heldOf({ entryTime: '2023-07-03T03:45:00Z', exitTime: '2023-07-17T03:45:00Z', entryBar: 100, exitBar: 110 });
  assert.equal(Math.round(h.days), 14); assert.equal(h.bars, 10);
  assert.equal(heldOf({ entryTime: '2023-07-03T03:45:00Z' }), null);
});

// ---------- scaling in and out ----------
import { addUnit, exitPart, maxAdd, openRisk, avgEntry, normPos } from '../public/practice.js';
import * as store from '../lib/store.js';
import { init as initFileStore } from '../lib/store-file.js';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const scaled = (o = {}) => normPos({ side: 'LONG', qty: 100, entryPrice: 100, stop: 95, initialStop: 95, target: null, entryBar: 3, ...o }); // 1R = ₹500

test('book half, then the rest stops at breakeven: R counts both sales', () => {
  let r = exitPart(scaled(), 110, 50, 10, Date.now(), 'Partial');
  assert.equal(r.closed, null); assert.equal(r.position.qty, 50); assert.equal(r.part.pnl, 500);
  const p = { ...r.position, stop: 100 };
  const { closed, parts } = stepBar(p, bar(101, 102, 99, 100), 12);
  assert.equal(parts.length, 1); assert.equal(closed.exitReason, 'Stop');
  assert.equal(closed.qty, 100); assert.equal(closed.exitPrice, 105); // average exit
  assert.equal(tradeResult(closed).r, 1);
});

test('partial sale at the next open via stepBar keeps the rest running', () => {
  const { position, closed, parts } = stepBar(scaled(), bar(108, 109, 107, 108), 9, { partialQty: 30 });
  assert.equal(closed, null); assert.equal(position.qty, 70); assert.equal(parts[0].price, 108);
  assert.equal(tradeResult(position).pnl, 240);
});

test('pyramiding: room to add once the stop is at breakeven; R measured on the first unit', () => {
  const p = scaled({ stop: 100 });
  assert.equal(openRisk(p), 0);
  assert.equal(maxAdd(p, 110, 500), 50); // ₹500 budget ÷ ₹10 to the stop
  assert.equal(maxAdd(scaled(), 110, 500), 0); // first unit already uses the budget
  const added = addUnit(p, 110, 50, 8, null);
  assert.equal(added.qty, 150); assert.ok(Math.abs(avgEntry(added) - 103.333) < 0.01); assert.equal(added.units[1].inProfit, true);
  const { closed } = stepBar({ ...added, target: 130 }, bar(125, 131, 124, 130), 20);
  assert.ok(Math.abs(tradeResult(closed).pnl - (30 * 100 + 20 * 50)) < 1e-6);
  assert.ok(Math.abs(tradeResult(closed).r - 8) < 1e-9); // ₹4,000 on ₹500 of original risk
});

test('average cost after a partial sale and a later add (like Zerodha)', () => {
  let p = exitPart(scaled(), 120, 50, 5, Date.now(), 'Partial').position; // 50 left at avg 100
  p = addUnit(p, 130, 50, 6, null);
  assert.equal(avgEntry(p), 115);
  const done = exitPart(p, 140, 100, 7, Date.now(), 'Manual').closed;
  assert.equal(tradeResult(done).pnl, 50 * 20 + 100 * 25);
  assert.equal(tradeResult(done).pnl, (120 * 50 + 140 * 100) - (100 * 100 + 130 * 50)); // = all sales − all buys
});

test('scale-out order fills intrabar; the stop still comes first when a bar hits both', () => {
  const p = { ...scaled(), scaleOut: { price: 110, qty: 40 } };
  const a = stepBar(p, bar(105, 111, 104, 109), 6);
  assert.equal(a.position.qty, 60); assert.equal(a.parts[0].reason, 'Scale-out'); assert.equal(a.position.scaleOut, null);
  const b = stepBar(p, bar(105, 112, 94, 100), 6);
  assert.equal(b.closed.exitReason, 'Stop'); assert.equal(b.closed.exits.length, 1);
  const g = stepBar(p, bar(113, 114, 112, 113), 6);
  assert.equal(g.parts[0].price, 113); assert.equal(g.parts[0].reason, 'Scale-out (gap)');
});

test('XP: pyramiding a winner and booking partial profit are rewarded, adding to a loser is not', () => {
  const win = exitPart(addUnit(scaled({ stop: 100 }), 110, 50, 8, null), 120, 150, 9, Date.now(), 'Manual').closed;
  assert.ok(scoreTrade(win, 500).some((i) => i.label === 'Pyramided a winner'));
  const loser = addUnit(scaled(), 97, 50, 8, null);
  assert.equal(loser.units[1].inProfit, false);
  const lost = exitPart(loser, 95, 150, 9, Date.now(), 'Stop').closed;
  assert.ok(scoreTrade(lost, 500).some((i) => i.label.startsWith('Added to a loser') && i.xp < 0));
  const part = exitPart(exitPart(scaled(), 110, 50, 5, Date.now(), 'Partial').position, 100, 50, 6, Date.now(), 'Stop').closed;
  assert.ok(scoreTrade(part, 500).some((i) => i.label === 'Booked partial profit'));
});

test('older single-entry trades still score and compute as before', () => {
  const t = { side: 'LONG', qty: 100, entryPrice: 100, initialStop: 95, exitPrice: 110 };
  assert.equal(tradeResult(t).r, 2);
  assert.equal(avgEntry(t), 100);
});

test('store keeps units, partial sales, average cost and scale-out orders', () => {
  initFileStore(mkdtempSync(path.join(os.tmpdir(), 'tq-')));
  const s = store.createPracticeSession({ symbol: 'ITC', exchange: 'NSE', interval: 'day', start: '2024-01-02T03:45:00Z' });
  const pos = { ...exitPart(addUnit(scaled({ stop: 100 }), 110, 50, 8, '2024-02-01T03:45:00Z'), 115, 30, 9, Date.now(), 'Partial').position, scaleOut: { price: 125, qty: 40 } };
  const out = store.updatePracticeSession(s.id, { position: pos });
  assert.equal(out.position.units.length, 2); assert.equal(out.position.exits.length, 1);
  assert.equal(out.position.exits[0].pnl, pos.exits[0].pnl); assert.equal(out.position.avg, pos.avg);
  assert.deepEqual(out.position.scaleOut, { price: 125, qty: 40 });
  store.deletePracticeSession(s.id);
});

test('older daily sessions keep their 300-day replay; new ones use what they saved', async () => {
  const { fwdOf } = await import('../public/practice.js');
  assert.equal(fwdOf({ interval: 'day', createdAt: '2026-11-20T10:00:00Z' }), 300);
  assert.equal(fwdOf({ interval: 'day', createdAt: '2026-12-03T10:00:00Z' }), null);
  assert.equal(fwdOf({ interval: 'day', createdAt: '2026-11-20T10:00:00Z', fwd: 550 }), 550);
  assert.equal(fwdOf({ interval: '15minute', createdAt: '2026-11-20T10:00:00Z' }), null);
});
