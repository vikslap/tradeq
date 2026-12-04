// 📈 Futures replay — practise leverage on past futures charts (Kite's continuous contract).
// You trade in lots; margin is blocked as a % of the position's value, the account is marked
// to market every day, and a close below the required margin is a margin call: fix it by the
// next open or the broker squares you off there (+ ₹59). The scorecard then asks the real
// question: did leverage turn an edge into more money, or just make the swings bigger?
import { normPos, avgEntry, addUnit, exitPart, stepBar } from './practice.js';
import { orderCharges } from './charges.js';

// ---------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------
// `units` = how many units of the quoted price one lot is. For NSE futures it's the lot size
// (Kite's list has the current one, which wins when Kite is connected). For MCX, Kite quotes
// per 10 g / per kg / per barrel and trades in lots, so the multiplier lives here.
// `margin` = a starting estimate of NRML margin as a share of the position's value; the setup
// asks Kite's margin calculator for today's figure when it can.
export const FUT_CATALOG = [
  { name: 'NIFTY', ex: 'NFO', label: 'Nifty 50', units: 65, margin: 0.12, index: true },
  { name: 'BANKNIFTY', ex: 'NFO', label: 'Bank Nifty', units: 30, margin: 0.12, index: true },
  { name: 'FINNIFTY', ex: 'NFO', label: 'Fin Nifty', units: 60, margin: 0.12, index: true },
  { name: 'MIDCPNIFTY', ex: 'NFO', label: 'Midcap Select', units: 120, margin: 0.14, index: true },
  { name: 'RELIANCE', ex: 'NFO', label: 'Reliance', units: 500, margin: 0.2 },
  { name: 'HDFCBANK', ex: 'NFO', label: 'HDFC Bank', units: 550, margin: 0.2 },
  { name: 'ICICIBANK', ex: 'NFO', label: 'ICICI Bank', units: 700, margin: 0.2 },
  { name: 'INFY', ex: 'NFO', label: 'Infosys', units: 400, margin: 0.2 },
  { name: 'TCS', ex: 'NFO', label: 'TCS', units: 175, margin: 0.2 },
  { name: 'SBIN', ex: 'NFO', label: 'SBI', units: 750, margin: 0.2 },
  { name: 'AXISBANK', ex: 'NFO', label: 'Axis Bank', units: 625, margin: 0.2 },
  { name: 'LT', ex: 'NFO', label: 'L&T', units: 175, margin: 0.2 },
  { name: 'ITC', ex: 'NFO', label: 'ITC', units: 1600, margin: 0.2 },
  { name: 'BHARTIARTL', ex: 'NFO', label: 'Bharti Airtel', units: 475, margin: 0.2 },
  { name: 'GOLDM', ex: 'MCX', label: 'Gold Mini (100 g)', units: 10, margin: 0.12, quote: '₹ per 10 g' },
  { name: 'GOLD', ex: 'MCX', label: 'Gold (1 kg)', units: 100, margin: 0.12, quote: '₹ per 10 g' },
  { name: 'SILVERM', ex: 'MCX', label: 'Silver Mini (5 kg)', units: 5, margin: 0.15, quote: '₹ per kg' },
  { name: 'SILVER', ex: 'MCX', label: 'Silver (30 kg)', units: 30, margin: 0.15, quote: '₹ per kg' },
  { name: 'CRUDEOILM', ex: 'MCX', label: 'Crude Oil Mini (10 bbl)', units: 10, margin: 0.3, quote: '₹ per barrel' },
  { name: 'CRUDEOIL', ex: 'MCX', label: 'Crude Oil (100 bbl)', units: 100, margin: 0.3, quote: '₹ per barrel' },
  { name: 'NATGASMINI', ex: 'MCX', label: 'Natural Gas Mini (250 mmBtu)', units: 250, margin: 0.3, quote: '₹ per mmBtu' },
  { name: 'NATURALGAS', ex: 'MCX', label: 'Natural Gas (1,250 mmBtu)', units: 1250, margin: 0.3, quote: '₹ per mmBtu' },
  { name: 'COPPER', ex: 'MCX', label: 'Copper (2,500 kg)', units: 2500, margin: 0.12, quote: '₹ per kg' },
  { name: 'ZINC', ex: 'MCX', label: 'Zinc (5 t)', units: 5000, margin: 0.12, quote: '₹ per kg' },
  { name: 'ALUMINIUM', ex: 'MCX', label: 'Aluminium (5 t)', units: 5000, margin: 0.12, quote: '₹ per kg' },
];
export const catalogOf = (name, ex) => FUT_CATALOG.find((x) => x.name === name && (!ex || x.ex === ex)) || null;
/** Default margin share when an underlying isn't in the catalogue. */
export const defaultMargin = (name, ex) => catalogOf(name, ex)?.margin ?? (ex === 'MCX' ? 0.15 : /NIFTY|SENSEX|BANKEX/.test(name) ? 0.12 : 0.2);

/** Random weekday 2–8 years back, with ~a year of data after it. */
export function randomFutStart(now = Date.now(), rnd = Math.random) {
  const d = new Date(now - (400 + rnd() * (365 * 8 - 400)) * 86400000);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
  d.setHours(9, 15, 0, 0);
  return d.toISOString();
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------
export const SQUAREOFF_FEE = 59; // Zerodha: ₹50 + GST per order it squares off for you
const dirOf = (side) => (side === 'SHORT' ? -1 : 1);
const r2 = (v) => Math.round(v * 100) / 100;
const monthOf = (ts) => new Date(ts + 330 * 60000).toISOString().slice(0, 7);
const keyOf = (ex) => (ex === 'MCX' ? 'COM_FUT' : 'FUT');
export const chargeOf = (ex, side, value) => orderCharges(keyOf(ex), ex, side, value).total;

/** A fresh account for a session. */
export function newAccount({ capital = 600000, riskPct = 1, units, marginPct, exchange = 'NFO' }) {
  return { capital, riskPct, units, marginPct, exchange, cash: capital, pos: null, trades: [], marginCall: null, peak: capital, maxDD: 0, charges: 0, calls: 0, forced: 0, curve: [], lastTs: null };
}

/** Account value at `price`: cash (booked P&L and charges included) + open P&L. */
export function equityAt(A, price) {
  const p = A.pos; if (!p || price == null) return A.cash;
  return A.cash + (price - avgEntry(p)) * dirOf(p.side) * p.qty;
}
export const marginFor = (A, qty, price) => qty * price * A.marginPct;
export const usedMargin = (A, price) => (A.pos ? marginFor(A, A.pos.qty, price) : 0);
export const freeMargin = (A, price) => equityAt(A, price) - usedMargin(A, price);
/** Position value ÷ account value. 1× = no leverage. */
export const leverageAt = (A, price) => { const e = equityAt(A, price); return A.pos && e > 0 ? (A.pos.qty * price) / e : A.pos ? Infinity : 0; };

/** Most lots the free margin allows at `price`. */
export const maxLotsByMargin = (A, price) => Math.max(0, Math.floor(freeMargin(A, price) / (A.units * price * A.marginPct)));
/** Lots that risk `riskPct` of the account if the stop is hit (0 without a stop). */
export function lotsForRisk(A, price, stop) {
  if (!(stop > 0) || stop === price) return 0;
  const budget = (equityAt(A, price) * A.riskPct) / 100;
  return Math.max(0, Math.floor(budget / (Math.abs(price - stop) * A.units)));
}

export const ORDER_TYPES = ['MARKET', 'LIMIT', 'SL'];
/** The price an entry is planned at: the limit / trigger, or the last close for a market order. */
export const plannedPrice = (o, last) => (o.type === 'LIMIT' || o.type === 'SL') && o.price > 0 ? o.price : last;

/**
 * Check an entry before queuing it. Types, as on Kite:
 *   MARKET — fills at the next open.
 *   LIMIT  — fills at your price or better (buy: at or below it).
 *   SL     — a stop-entry: triggers when price trades through your trigger (buy: at or above it,
 *            for breakouts) and fills there, or at the open if it gaps past.
 * validity: DAY (next session only) or GTT (stays until it fills or you cancel).
 */
export function checkEntry(A, { side, lots, stop, target, type = 'MARKET', price = null }, last) {
  if (A.pos) return 'You already have a position. Add to it or exit first.';
  if (!(lots >= 1) || !Number.isInteger(lots)) return 'Lots must be a whole number, 1 or more.';
  const d = dirOf(side);
  if (type !== 'MARKET' && !(price > 0)) return `Enter the ${type === 'SL' ? 'trigger' : 'limit'} price.`;
  if (type === 'SL' && (price - last) * d <= 0) return `A ${d > 0 ? 'buy' : 'sell'} SL trigger must be ${d > 0 ? 'above' : 'below'} the price (${last}) — otherwise use a limit order.`;
  const at = plannedPrice({ type, price }, last);
  if (stop != null && (stop - at) * d >= 0) return `For a ${side === 'SHORT' ? 'short' : 'long'} the stop must be ${d > 0 ? 'below' : 'above'} your entry price (${at}).`;
  if (target != null && (target - at) * d <= 0) return `The target must be ${d > 0 ? 'above' : 'below'} your entry price (${at}).`;
  const need = marginFor(A, lots * A.units, at);
  if (need > freeMargin(A, last)) return `Not enough margin: ${lots} lot${lots > 1 ? 's' : ''} need about ₹${Math.round(need).toLocaleString('en-IN')}, you have ₹${Math.round(Math.max(0, freeMargin(A, last))).toLocaleString('en-IN')} free (max ${maxLotsByMargin(A, at)}).`;
  return null;
}

/**
 * Advance the account through one daily bar. `orders` are what you queued for this open:
 *   { entry: { side, lots, stop, target }, addLots, reduceLots, exitAll }
 * Order of events at the open: your exit / reduce; a margin call not fixed → squared off;
 * monthly rollover; your add / entry; then the stop and target through the bar
 * (gaps fill at the open, stop assumed first). At the close: mark to market, margin check.
 * Returns { A, events, left } — a new account (the old one is untouched) and `left`: orders still
 * waiting (an unfilled GTT limit / SL entry), to queue again for the next bar.
 */
export function stepFut(A0, bar, i, orders = {}) {
  const A = structuredClone(A0);
  const [ts, o, h, l, c] = bar;
  const time = new Date(ts).toISOString();
  const ev = [];
  const left = {};
  let filledIntrabar = false;
  const fee = (side, value) => { const x = chargeOf(A.exchange, side, value); A.cash -= x; A.charges += x; if (A.pos) { A.pos.chg = (A.pos.chg || 0) + x; A.pos.turn = (A.pos.turn || 0) + value; } return x; };
  const closeSide = () => (A.pos.side === 'LONG' ? 'SELL' : 'BUY');
  const book = (r, extra = {}) => {
    // r: result of exitPart / stepBar. Book each sale and its charges; finish the trade when flat.
    for (const part of r.parts || (r.part ? [r.part] : [])) {
      const value = part.price * part.qty;
      // Gap through the stop: what you lost beyond the stop price.
      if (/^Stop \(gap\)/.test(part.reason) && A.pos.stop != null) A.pos.slip = (A.pos.slip || 0) + Math.max(0, (A.pos.stop - part.price) * dirOf(A.pos.side) * part.qty);
      A.cash += part.pnl;
      const x = chargeOf(A.exchange, closeSide(), value); A.cash -= x; A.charges += x;
      A.pos.chg = (A.pos.chg || 0) + x; A.pos.turn = (A.pos.turn || 0) + value;
      ev.push({ kind: 'exit', text: `${part.reason}: ${part.qty / A.units} lot${part.qty / A.units === 1 ? '' : 's'} @ ${r2(part.price)}`, pnl: part.pnl - x });
    }
    if (r.closed) {
      // r.closed was built before this sale's charges were added: take the running totals from A.pos.
      A.trades.push(finishTrade(A, { ...r.closed, chg: A.pos.chg, turn: A.pos.turn, slip: A.pos.slip, ...extra }));
      A.pos = null;
    } else if (r.position) A.pos = { ...A.pos, ...r.position, chg: A.pos.chg, turn: A.pos.turn };
  };

  // 1) Your exit / reduce orders fill at the open first, so cutting lots can answer a margin call.
  if (A.pos && (orders.exitAll || orders.reduceLots > 0)) {
    const q = orders.exitAll ? A.pos.qty : Math.min(orders.reduceLots * A.units, A.pos.qty);
    const r = exitPart(A.pos, o, q, i, ts, orders.exitAll || q >= A.pos.qty ? 'Manual' : 'Partial');
    book({ part: r.part, closed: r.closed, position: r.position });
  }

  // 2) A margin call from the last close: still short of margin at this open → squared off.
  let forced = false;
  if (A.marginCall && A.pos) {
    if (equityAt(A, o) < marginFor(A, A.pos.qty, o)) forced = true;
    else ev.push({ kind: 'info', text: 'Margin call cleared at the open.' });
  }
  A.marginCall = null;
  if (forced) {
    A.forced++;
    const r = exitPart(A.pos, o, A.pos.qty, i, ts, 'Margin square-off');
    A.cash -= SQUAREOFF_FEE; A.charges += SQUAREOFF_FEE; A.pos.chg = (A.pos.chg || 0) + SQUAREOFF_FEE;
    ev.push({ kind: 'bad', text: `🚨 Squared off by the broker at the open (margin still short) · ₹${SQUAREOFF_FEE} charge` });
    book({ part: r.part, closed: r.closed, position: r.position }, { forced: true });
  }

  // 3) Monthly rollover: an open position is rolled to the next contract (one exit + one entry).
  if (A.pos && A.lastTs != null && monthOf(ts) !== monthOf(A.lastTs)) {
    const v = A.pos.qty * o;
    const x = fee('SELL', v) + fee('BUY', v);
    A.pos.rolls = (A.pos.rolls || 0) + 1;
    ev.push({ kind: 'info', text: `🔁 Rolled to the next month's contract · charges ₹${Math.round(x).toLocaleString('en-IN')}` });
  }

  // 4) Add to the position at the open (margin checked at the fill).
  if (A.pos && orders.addLots > 0) {
    const room = maxLotsByMargin(A, o);
    const lots = Math.min(orders.addLots, room);
    if (lots > 0) {
      const q = lots * A.units;
      A.pos = { ...addUnit(A.pos, o, q, i, time), chg: A.pos.chg, turn: A.pos.turn, eq0: A.pos.eq0, peakNotional: Math.max(A.pos.peakNotional || 0, (A.pos.qty + q) * o), calls: A.pos.calls, minEq: A.pos.minEq, rolls: A.pos.rolls };
      fee(A.pos.side === 'LONG' ? 'BUY' : 'SELL', q * o);
      ev.push({ kind: 'info', text: `➕ Added ${lots} lot${lots > 1 ? 's' : ''} @ ${r2(o)}${lots < orders.addLots ? ` (cut from ${orders.addLots}: not enough free margin)` : ''}` });
    } else ev.push({ kind: 'bad', text: 'Add skipped: not enough free margin at the open.' });
  }

  // 5) New entry: market at the open; limit / SL when price reaches it.
  if (!A.pos && orders.entry && !forced) {
    const e = orders.entry; const d = dirOf(e.side); const q = e.lots * A.units;
    const type = e.type || 'MARKET';
    let px = null; let atOpen = false;
    if (type === 'MARKET') { px = o; atOpen = true; }
    else if (type === 'LIMIT') {
      // Buy limit: at the open if it opens at/below your price, else at your price if the low reaches it.
      if ((o - e.price) * d <= 0) { px = o; atOpen = true; } else if (d > 0 ? l <= e.price : h >= e.price) px = e.price;
    } else if (type === 'SL') {
      // Buy SL (stop-entry): at the open if it gaps above the trigger, else at the trigger when the high reaches it.
      if ((o - e.price) * d >= 0) { px = o; atOpen = true; } else if (d > 0 ? h >= e.price : l <= e.price) px = e.price;
    }
    const what = `${e.side === 'LONG' ? 'Buy' : 'Sell'} ${type === 'MARKET' ? '' : `${type} @ ${r2(e.price)} `}${e.lots} lot${e.lots > 1 ? 's' : ''}`;
    if (px == null) {
      if (e.validity === 'GTT') left.entry = e;
      else ev.push({ kind: 'info', text: `⌛ ${what} didn't fill today — expired (Day order).` });
    } else {
      const need = marginFor(A, q, px);
      const past = e.stop != null && (px - e.stop) * d <= 0;
      if (past) ev.push({ kind: 'bad', text: `Entry cancelled: it would fill at ${r2(px)}, past your stop ${r2(e.stop)}.` });
      else if (need > A.cash) ev.push({ kind: 'bad', text: `Entry rejected: ${e.lots} lot${e.lots > 1 ? 's' : ''} need ₹${Math.round(need).toLocaleString('en-IN')} margin at ${r2(px)}, you have ₹${Math.round(A.cash).toLocaleString('en-IN')}.` });
      else {
        const eq0 = A.cash;
        A.pos = { side: e.side, qty: q, entryPrice: r2(px), entryBar: i, entryTime: time, stop: e.stop ?? null, initialStop: e.stop ?? null, target: e.target ?? null, units: [{ price: r2(px), qty: q, bar: i, time }], exits: [], eq0, peakNotional: q * px, chg: 0, turn: 0, calls: 0, minEq: eq0, rolls: 0 };
        fee(e.side === 'LONG' ? 'BUY' : 'SELL', q * px);
        filledIntrabar = !atOpen;
        ev.push({ kind: 'info', text: `${e.side === 'LONG' ? '🟢 Bought' : '🔴 Sold short'} ${e.lots} lot${e.lots > 1 ? 's' : ''} @ ${r2(px)}${type === 'MARKET' ? '' : ` (${type}${atOpen ? ', at the open' : ''})`} · ${((q * px) / eq0).toFixed(1)}× leverage` });
      }
    }
  }

  // 6) Stop and target through the bar. On a bar where the entry filled intrabar we can't know
  // what came after the fill: only the stop is checked (conservative), at the stop price.
  if (A.pos && !forced) {
    const meta = A.pos;
    if (filledIntrabar) {
      const d = dirOf(meta.side);
      if (meta.stop != null && (d > 0 ? l <= meta.stop : h >= meta.stop)) {
        const r = exitPart(meta, meta.stop, meta.qty, i, ts, 'Stop');
        book({ part: r.part, closed: r.closed, position: r.position });
      }
    } else {
      const r = stepBar(meta, bar, i);
      if (r.parts?.length) book(r);
    }
  }

  // 7) Close: mark to market, worst point of the day, margin check, equity curve.
  if (A.pos) {
    const d = dirOf(A.pos.side);
    const worstPx = d > 0 ? l : h;
    A.pos.minEq = Math.min(A.pos.minEq ?? A.pos.eq0, equityAt(A, worstPx));
    // Margin cushion: account ÷ required margin at the day's worst price (below 1 = margin call).
    A.pos.minCover = Math.min(A.pos.minCover ?? Infinity, equityAt(A, worstPx) / marginFor(A, A.pos.qty, worstPx));
    A.pos.peakNotional = Math.max(A.pos.peakNotional || 0, A.pos.qty * c);
    const eq = equityAt(A, c); const req = marginFor(A, A.pos.qty, c);
    if (eq < req) {
      A.marginCall = { short: req - eq, req, eq };
      A.calls++; A.pos.calls = (A.pos.calls || 0) + 1;
      ev.push({ kind: 'bad', text: `⚠️ Margin call: account ₹${Math.round(eq).toLocaleString('en-IN')} < required ₹${Math.round(req).toLocaleString('en-IN')} (short ₹${Math.round(req - eq).toLocaleString('en-IN')}). Reduce lots before the next open, or you'll be squared off there.` });
    }
  }
  const eq = equityAt(A, c);
  A.curve.push([ts, Math.round(eq)]);
  A.peak = Math.max(A.peak, eq);
  A.maxDD = Math.min(A.maxDD, A.peak > 0 ? eq / A.peak - 1 : 0);
  A.lastTs = ts;
  return { A, events: ev, left };
}

/** End of session: close anything still open at the last close. */
export function closeOut(A0, bar, i) {
  if (!A0.pos) return A0;
  const A = structuredClone(A0);
  const r = exitPart(A.pos, bar[4], A.pos.qty, i, bar[0], 'Session end');
  A.cash += r.part.pnl;
  const x = chargeOf(A.exchange, A.pos.side === 'LONG' ? 'SELL' : 'BUY', r.part.price * r.part.qty);
  A.cash -= x; A.charges += x; A.pos.chg = (A.pos.chg || 0) + x; A.pos.turn = (A.pos.turn || 0) + r.part.price * r.part.qty;
  A.trades.push(finishTrade(A, { ...r.closed, chg: A.pos.chg, turn: A.pos.turn }));
  A.pos = null;
  return A;
}

/** A closed trade with its leverage facts. */
function finishTrade(A, t) {
  const p = normPos(t);
  const first = p.units[0];
  const gross = p.exits.reduce((a, e) => a + (e.pnl || 0), 0);
  const net = gross - (t.chg || 0);
  const entryNotional = first.price * first.qty;
  const risk = t.initialStop != null ? Math.abs(first.price - t.initialStop) * first.qty : null;
  // Per unit of the first buy, so adds don't distort "what the market gave you".
  const sold = p.exits.reduce((a, e) => a + e.qty, 0);
  const perUnit = sold ? p.exits.reduce((a, e) => a + e.qty * (e.price - first.price) * dirOf(p.side), 0) / sold : 0;
  return {
    side: p.side, qty: p.units.reduce((a, u) => a + u.qty, 0), lots: p.units.reduce((a, u) => a + u.qty, 0) / A.units, firstLots: first.qty / A.units,
    entryPrice: first.price, entryBar: first.bar, entryTime: first.time, initialStop: t.initialStop ?? null, target: t.target ?? null,
    exitPrice: t.exitPrice, exitBar: t.exitBar, exitTime: t.exitTime, exitReason: t.exitReason,
    units: p.units, exits: p.exits.map(({ price, qty, bar, time, reason, pnl }) => ({ price, qty, bar, time, reason, pnl: r2(pnl) })),
    gross: r2(gross), charges: r2(t.chg || 0), net: r2(net), eq0: r2(t.eq0), turnover: r2(t.turn || 0),
    entryLev: entryNotional / t.eq0, peakLev: (t.peakNotional || entryNotional) / t.eq0,
    move: perUnit / first.price, risk, r: risk ? net / risk : null,
    worstPct: t.minEq != null ? t.minEq / t.eq0 - 1 : null, calls: t.calls || 0, forced: !!t.forced, rolls: t.rolls || 0,
    slip: r2(t.slip || 0), minCover: Number.isFinite(t.minCover) ? t.minCover : null, ctx: t.ctx ?? null,
    stopPct: t.initialStop != null ? Math.abs(first.price - t.initialStop) / first.price : null,
  };
}

// ---------------------------------------------------------------------------
// Scorecard: is leverage working for you?
// ---------------------------------------------------------------------------
export const LEV_BUCKETS = [[0, 1, 'Under 1×'], [1, 2, '1–2×'], [2, 4, '2–4×'], [4, 6, '4–6×'], [6, Infinity, '6× or more']];

/**
 * The same trades sized three ways, per trade: as you did, with no leverage (position value =
 * account), and at your risk rule (stop decides the lots). Uses the first buy's price moves and
 * your costs per unit, so only the size changes.
 */
export function sizedAs(t, units, riskPct = 1) {
  const sold = t.exits.reduce((a, e) => a + e.qty, 0) || 1;
  const perUnit = t.exits.reduce((a, e) => a + e.qty * (e.price - t.entryPrice) * dirOf(t.side), 0) / sold;
  const cost = t.charges / Math.max(1, t.qty); // ₹ per unit, round trip (rollovers included)
  const at = (q) => q * (perUnit - cost);
  const oneX = t.eq0 / t.entryPrice;
  const rps = t.initialStop != null ? Math.abs(t.entryPrice - t.initialStop) : null;
  const riskLots = rps ? Math.floor((t.eq0 * riskPct) / 100 / (rps * units)) : null;
  return { yours: t.net, oneX: at(oneX), rule: riskLots != null ? at(riskLots * units) : null, riskLots };
}

export function leverageScore(sessions) {
  const trades = [];
  for (const s of sessions) for (const t of s.acc?.trades || []) trades.push({ ...t, s });
  const n = trades.length;
  const sum = (f) => trades.reduce((a, t) => a + (f(t) || 0), 0);
  const wins = trades.filter((t) => t.net > 0); const losses = trades.filter((t) => t.net <= 0);
  const avg = (a, f) => (a.length ? a.reduce((x, t) => x + f(t), 0) / a.length : null);
  const exposure = sum((t) => t.entryPrice * t.qty);
  const edge = exposure ? sum((t) => t.net) / exposure : null; // net ₹ per ₹ of position value
  const sized = trades.map((t) => ({ t, ...sizedAs(t, t.qty / t.lots, t.s.acc.riskPct) }));
  const tot = (k) => sized.reduce((a, x) => a + (x[k] ?? 0), 0);
  const worst = (k) => Math.min(0, ...sized.map((x) => (x[k] ?? 0) / x.t.eq0));
  const buckets = LEV_BUCKETS.map(([lo, hi, label]) => {
    const g = trades.filter((t) => t.peakLev >= lo && t.peakLev < hi);
    return { label, n: g.length, winRate: g.length ? g.filter((t) => t.net > 0).length / g.length : null, avgR: avg(g.filter((t) => t.r != null), (t) => t.r), avgPct: avg(g, (t) => t.net / t.eq0), net: g.reduce((a, t) => a + t.net, 0) };
  }).filter((b) => b.n);
  const out = {
    n, edge, wins: wins.length, winRate: n ? wins.length / n : null,
    levWin: avg(wins, (t) => t.peakLev), levLoss: avg(losses, (t) => t.peakLev), avgLev: avg(trades, (t) => t.peakLev),
    net: sum((t) => t.net), charges: sum((t) => t.charges), gross: sum((t) => t.gross),
    yours: tot('yours'), oneX: tot('oneX'), rule: sized.some((x) => x.rule != null) ? tot('rule') : null,
    // Your risk rule: trades it would have skipped (even 1 lot risked more than your %), and those it couldn't size (no stop).
    ruleTaken: sized.filter((x) => x.riskLots > 0).length, ruleSkipped: sized.filter((x) => x.riskLots === 0).length,
    // What each trade really risked at the stop (first lots, vs the account at entry).
    riskAvg: avg(trades.filter((t) => t.risk != null), (t) => t.risk / t.eq0), riskMax: Math.max(0, ...trades.filter((t) => t.risk != null).map((t) => t.risk / t.eq0)) || null,
    riskPct: sessions[0]?.acc?.riskPct ?? 1,
    worstYours: worst('yours'), worstOneX: worst('oneX'), worstRule: worst('rule'),
    calls: sessions.reduce((a, s) => a + (s.acc?.calls || 0), 0), forced: trades.filter((t) => t.forced).length,
    gapLosses: trades.filter((t) => t.r != null && t.r < -1.2).length, noStop: trades.filter((t) => t.initialStop == null).length,
    maxDD: Math.min(0, ...sessions.map((s) => s.acc?.maxDD || 0)),
    buckets, trades: sized,
  };
  Object.assign(out, payoffStats(trades));
  out.payoffR = out.payoff;
  Object.assign(out, affordStats(trades, out), gapCushion(trades), { context: contextTable(trades) });
  out.verdict = verdictOf(out);
  return out;
}

// ---------- 2) expectancy & payoff ----------
function payoffStats(trades) {
  const withR = trades.filter((t) => t.r != null);
  const wR = withR.filter((t) => t.r > 0); const lR = withR.filter((t) => t.r <= 0);
  const mean = (a, f) => (a.length ? a.reduce((x, t) => x + f(t), 0) / a.length : null);
  const won = trades.filter((t) => t.net > 0).reduce((a, t) => a + t.net, 0);
  const lost = -trades.filter((t) => t.net <= 0).reduce((a, t) => a + t.net, 0);
  const avgWinR = mean(wR, (t) => t.r); const avgLossR = mean(lR, (t) => t.r);
  return {
    avgWinR, avgLossR, payoff: avgWinR != null && avgLossR ? avgWinR / Math.abs(avgLossR) : null,
    expR: mean(withR, (t) => t.r), expPct: mean(trades, (t) => t.net / t.eq0), expInr: mean(trades, (t) => t.net),
    profitFactor: lost > 0 ? won / lost : won > 0 ? Infinity : null, rCount: withR.length,
  };
}

// ---------- 3) how much leverage can you afford? ----------
/** Longest run of losses, in exit order. */
export function maxLossStreak(trades) {
  let run = 0; let best = 0;
  for (const t of [...trades].sort((a, b) => String(a.exitTime).localeCompare(String(b.exitTime)))) { run = t.net <= 0 ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}
/** The longest losing streak to expect over `n` trades with loss rate q (≈ ln n ÷ ln(1/q)). */
export const expectedStreak = (q, n = 50) => (q > 0 && q < 1 ? Math.max(1, Math.round(Math.log(n) / Math.log(1 / q))) : q >= 1 ? n : 0);
/**
 * Kelly: the share of capital to risk per trade that grows the account fastest, given your win
 * rate and payoff (W − (1−W) ÷ payoff). Half-Kelly is the usual safe ceiling. With your usual stop
 * distance it becomes a leverage figure: risk% ÷ stop% = position value ÷ account.
 */
function affordStats(trades, x) {
  const n = trades.length; const W = x.winRate;
  const kelly = W != null && x.payoffR > 0 ? W - (1 - W) / x.payoffR : null;
  const stops = trades.filter((t) => t.stopPct > 0);
  const stopPct = stops.length ? stops.reduce((a, t) => a + t.stopPct, 0) / stops.length : null;
  const half = kelly != null ? Math.max(0, kelly / 2) : null;
  const losers = trades.filter((t) => t.net <= 0 && t.peakLev > 0);
  // Loss per trade as % of the account per 1× of leverage, so it scales to any leverage.
  const lossPerLev = losers.length ? losers.reduce((a, t) => a + (-t.net / t.eq0) / t.peakLev, 0) / losers.length : null;
  const streak = maxLossStreak(trades); const expStreak = expectedStreak(n ? 1 - (W ?? 0) : 0, 50);
  const K = Math.max(streak, expStreak);
  const levels = [...new Set([x.avgLev ? Math.round(x.avgLev * 10) / 10 : null, 1, 2, 3, 5].filter((v) => v > 0))].sort((a, b) => a - b);
  const streakTable = lossPerLev != null && K > 0 ? levels.map((L) => ({ lev: L, yours: x.avgLev != null && Math.abs(L - Math.round(x.avgLev * 10) / 10) < 1e-9, dd: 1 - Math.max(0, 1 - L * lossPerLev) ** K })) : [];
  return { kelly, halfKelly: half, stopPct, levAfford: half != null && stopPct ? half / stopPct : null, streak, expStreak, streakLen: K, lossPerLev, streakTable };
}

// ---------- 4) gaps and 5) margin cushion ----------
function gapCushion(trades) {
  const gaps = trades.filter((t) => t.slip > 0);
  const cov = trades.filter((t) => t.minCover != null);
  return {
    gapTrades: gaps.length, slipInr: gaps.reduce((a, t) => a + t.slip, 0), slipPct: gaps.reduce((a, t) => a + t.slip / t.eq0, 0),
    worstSlipPct: gaps.length ? Math.max(...gaps.map((t) => t.slip / t.eq0)) : 0,
    minCover: cov.length ? Math.min(...cov.map((t) => t.minCover)) : null, nearCalls: cov.filter((t) => t.minCover < 1.25).length, coverTracked: cov.length,
  };
}

// ---------- 1) market context at entry ----------
/**
 * Was the market with you when you entered? ctx is tagged from the day before the entry (what
 * you could see): rs = your future's 20-day move minus the Nifty's; breadth from the rolling
 * 10-day net A/D (falls back to % above the 50-DMA). For a short, "with you" flips.
 */
export function contextOf(t) {
  const c = t.ctx; if (!c) return { rs: null, br: null };
  const d = t.side === 'SHORT' ? -1 : 1;
  const rs = c.rs == null ? null : c.rs * d > 0 ? 'with' : 'against';
  const b = c.net10 != null ? c.net10 : c.pct50 != null ? c.pct50 - 50 : null;
  const br = b == null ? null : b * d > 0 ? 'with' : 'against';
  return { rs, br };
}
function contextTable(trades) {
  const tagged = trades.filter((t) => t.ctx);
  const row = (label, f) => {
    const g = tagged.filter(f); if (!g.length) return null;
    const r = g.filter((t) => t.r != null);
    return { label, n: g.length, winRate: g.filter((t) => t.net > 0).length / g.length, avgR: r.length ? r.reduce((a, t) => a + t.r, 0) / r.length : null, avgPct: g.reduce((a, t) => a + t.net / t.eq0, 0) / g.length, net: g.reduce((a, t) => a + t.net, 0), lev: g.reduce((a, t) => a + t.peakLev, 0) / g.length };
  };
  const C = (t) => contextOf(t);
  return {
    tagged: tagged.length, untagged: trades.length - tagged.length,
    rows: [
      row('RS with you', (t) => C(t).rs === 'with'), row('RS against you', (t) => C(t).rs === 'against'),
      row('Breadth with you', (t) => C(t).br === 'with'), row('Breadth against you', (t) => C(t).br === 'against'),
      row('Both with you', (t) => C(t).rs === 'with' && C(t).br === 'with'), row('Both against you', (t) => C(t).rs === 'against' && C(t).br === 'against'),
    ].filter(Boolean),
  };
}

function verdictOf(x) {
  const pct = (v, dp = 1) => `${(v * 100).toFixed(dp)}%`;
  const inr = (v) => `${v < 0 ? '−' : ''}₹${Math.abs(Math.round(v)).toLocaleString('en-IN')}`;
  if (x.n < 5) return { tone: 'wait', title: 'Too early to tell', text: `Take at least 5 futures trades (better 20+). So far: ${x.n}.` };
  const notes = [];
  if (x.levLoss != null && x.levWin != null && x.levLoss > x.levWin * 1.2) notes.push(`you use more leverage on losers (${x.levLoss.toFixed(1)}×) than on winners (${x.levWin.toFixed(1)}×)`);
  if (x.forced) notes.push(`${x.forced} trade${x.forced > 1 ? 's were' : ' was'} squared off on a margin call`);
  if (x.worstYours < -0.05) notes.push(`your worst trade cost ${pct(-x.worstYours)} of the account in one go`);
  if (x.gapLosses) notes.push(`${x.gapLosses} loss${x.gapLosses > 1 ? 'es' : ''} went past 1.2R (gaps through the stop)`);
  if (x.riskAvg != null && x.riskAvg > (x.riskPct / 100) * 1.25) notes.push(`your trades risked ${pct(x.riskAvg)} of the account on average at the stop, vs your ${x.riskPct}% rule`);
  if (x.levAfford != null && x.avgLev > x.levAfford * 1.1 && x.n >= 10) notes.push(`you average ${x.avgLev.toFixed(1)}× but your win rate and payoff support about ${x.levAfford.toFixed(1)}× (half-Kelly)`);
  if (x.nearCalls) notes.push(`${x.nearCalls} trade${x.nearCalls > 1 ? 's' : ''} came within 25% of a margin call`);
  if (x.noStop) notes.push(`${x.noStop} trade${x.noStop > 1 ? 's had' : ' had'} no stop`);
  if (x.edge <= 0) return { tone: 'bad', title: 'Leverage is hurting you', text: `Your trades lose on the underlying (${pct(x.edge, 2)} per ₹ of position, after costs), and leverage multiplies that: ${inr(x.yours)} with your sizing vs ${inr(x.oneX)} with no leverage. Fix the entries and exits first; leverage only magnifies an edge you already have.${notes.length ? ` Also: ${notes.join('; ')}.` : ''}` };
  if (notes.length) return { tone: 'mixed', title: 'You have an edge, but leverage is leaking', text: `The trades make ${pct(x.edge, 2)} per ₹ of position after costs, and your sizing turned that into ${inr(x.yours)} (vs ${inr(x.oneX)} with no leverage). But ${notes.join('; ')}.` };
  return { tone: 'good', title: 'Leverage is working for you', text: `The trades make ${pct(x.edge, 2)} per ₹ of position after costs, and leverage turned that into ${inr(x.yours)} vs ${inr(x.oneX)} with none — with a worst single trade of ${pct(-x.worstYours)} and no forced square-offs.` };
}

// ---------------------------------------------------------------------------
// Capital needed to keep a trade's loss to your risk % (default 1%)
// ---------------------------------------------------------------------------
/**
 * Capital so that `lots` lots lose only riskPct% at the stop. "Safe" also allows for the price
 * opening past the stop by `gapPct` of the price (a typical bad overnight gap), and the account
 * must still cover the margin with room to spare (cushion × margin).
 */
export function capitalFor({ units, entry, stop, lots = 1, riskPct = 1, gapPct = 0, marginPct = null, cushion = 1.5 }) {
  if (!(units > 0) || !(entry > 0) || !(stop > 0) || stop === entry) return null;
  const stopRisk = Math.abs(entry - stop) * units * lots;
  const gapRisk = entry * gapPct * units * lots;
  const byRisk = stopRisk / (riskPct / 100);
  const safe = (stopRisk + gapRisk) / (riskPct / 100);
  const margin = marginPct ? entry * units * lots * marginPct : null;
  const byMargin = margin ? margin * cushion : 0;
  return { stopRisk, gapRisk, byRisk, safe: Math.max(safe, byMargin), margin, marginBound: byMargin > safe, stopPct: Math.abs(entry - stop) / entry, leverage: (entry * units * lots) / Math.max(safe, byMargin) };
}

/**
 * Gap and range facts from daily candles up to bar `i`: the 95th-percentile overnight gap
 * (|open ÷ previous close − 1|) over the last `n` days, and ATR(14) as % of price.
 */
export function gapStats(candles, i = candles.length - 1, n = 250) {
  const from = Math.max(1, i - n + 1);
  const gaps = [];
  for (let k = from; k <= i; k++) gaps.push(Math.abs(candles[k][1] / candles[k - 1][4] - 1));
  gaps.sort((a, b) => a - b);
  const q = (p) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))] : null);
  let atr = null;
  if (i >= 14) {
    let s = 0;
    for (let k = i - 13; k <= i; k++) { const [, , h, l] = candles[k]; const pc = candles[k - 1][4]; s += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)); }
    atr = s / 14 / candles[i][4];
  }
  return { gap95: q(0.95), gap99: q(0.99), gapMedian: q(0.5), atrPct: atr, days: gaps.length };
}

/**
 * From your trades: the capital each would have needed for 1 lot to lose only riskPct% at the stop
 * (plus any gap you actually suffered), grouped by underlying, and how many fit your capital.
 */
export function capitalNeeds(sessions, { riskPct = 1, capital = null } = {}) {
  const rows = [];
  for (const s of sessions) for (const t of s.acc?.trades || []) {
    if (t.initialStop == null || !(t.lots > 0)) continue;
    const units = t.qty / t.lots;
    const perLotSlip = t.slip > 0 ? t.slip / (t.qty) * units : 0; // gap loss beyond the stop, per lot
    const c = capitalFor({ units, entry: t.entryPrice, stop: t.initialStop, riskPct, marginPct: s.acc.marginPct });
    if (!c) continue;
    rows.push({ name: s.name, exchange: s.exchange, units, stopPct: c.stopPct, need: c.byRisk, needGap: (c.stopRisk + perLotSlip) / (riskPct / 100), margin: c.margin, cap: s.acc.capital });
  }
  const med = (a) => { if (!a.length) return null; const x = [...a].sort((p, q) => p - q); return x[Math.floor((x.length - 1) / 2)]; };
  const pctile = (a, p) => { if (!a.length) return null; const x = [...a].sort((u, v) => u - v); return x[Math.min(x.length - 1, Math.ceil(p * x.length) - 1)]; };
  const by = new Map();
  for (const r of rows) { const k = `${r.exchange}:${r.name}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const groups = [...by.values()].map((g) => ({ name: g[0].name, exchange: g[0].exchange, units: g[0].units, n: g.length, stopPct: med(g.map((r) => r.stopPct)), need: med(g.map((r) => r.need)), needMax: Math.max(...g.map((r) => r.needGap)), margin: med(g.map((r) => r.margin).filter(Boolean)) })).sort((a, b) => b.need - a.need);
  const cap = capital ?? sessions[0]?.acc?.capital ?? null;
  return { rows, groups, capital: cap, fit: cap ? rows.filter((r) => r.need <= cap).length : null, need90: pctile(rows.map((r) => r.needGap), 0.9), median: med(rows.map((r) => r.need)) };
}
