// The TradeQuest API, independent of where it runs. The local server (server.js)
// and the Cloudflare Worker (worker/index.js) both pass requests in here.
//
// A handler returns plain data (sent as JSON), or one of:
//   { redirect: '/path' }                     302 redirect
//   { json, headers }                         JSON with extra headers
//   { response }                              a fetch Response, passed through
import { chartPlan, defaultInterval, excursionsFromCandles, toWeekly } from './chart.js';
import { parseNseRows, mergeSeries, yearChunks, nseDate } from '../public/valuation.js';
import { paperRoutes } from './paper-api.js';
import { macroSeries } from './macro.js';

// One window of Nifty 50 P/E, P/B, dividend yield from niftyindices.com.
async function fetchNsePe(from, to) {
  const cinfo = `{'name':'NIFTY 50','startDate':'${nseDate(from)}','endDate':'${nseDate(to)}','indexName':'NIFTY 50'}`;
  const res = await fetch('https://www.niftyindices.com/Backpage.aspx/getpepbHistoricaldataDBtoString', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: 'application/json, text/javascript, */*; q=0.01', Origin: 'https://www.niftyindices.com', Referer: 'https://www.niftyindices.com/reports/historical-data', 'X-Requested-With': 'XMLHttpRequest', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' },
    body: JSON.stringify({ cinfo }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  try { return parseNseRows(JSON.parse(text)); } catch { throw new Error('unexpected reply'); }
}

/**
 * store: lib/store.js (already loaded)
 * kite:  createKite(...) (already init()-ed)
 * cache: { get(key), put(key, value) } — async, JSON values; for candles that never change.
 */
export function createApi({ store, kite, cache, hosted = false }) {
  const routes = [];
  const on = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });
  const HttpError = store.HttpError;

  on('GET', '/api/state', () => store.getState());
  // Live paper trading (a separate account; never touches the journal or Kite orders).
  paperRoutes(on, { kite, cache, HttpError });
  // DXY, Brent and gold (not on Kite) for the Market page.
  on('GET', '/api/macro', async (c) => {
    const d = await macroSeries(c.url.searchParams.get('range') || '1d', { mock: kite.status().mock });
    if (!d.series.some((x) => x.points.length)) throw new HttpError(`Couldn't load DXY, Brent and gold right now (${d.errors.join('; ')})`, 502);
    return d;
  });
  on('POST', '/api/trades', async (c) => store.createTrade(await c.body()));
  on('PUT', '/api/trades/:id', async (c) => store.updateTrade(c.params.id, await c.body()));
  on('DELETE', '/api/trades/:id', (c) => { store.deleteTrade(c.params.id); return { ok: true }; });
  on('POST', '/api/trades/:id/thesis-reviews', async (c) => store.addThesisReview(c.params.id, await c.body()));
  on('DELETE', '/api/trades/:id/thesis-reviews/:rid', (c) => store.deleteThesisReview(c.params.id, c.params.rid));
  on('POST', '/api/groups', async (c) => store.createGroup(await c.body()));
  on('PUT', '/api/groups/:id', async (c) => store.updateGroup(c.params.id, await c.body()));
  on('DELETE', '/api/groups/:id', (c) => { store.deleteGroup(c.params.id); return { ok: true }; });
  on('DELETE', '/api/trades/:id/group', (c) => { store.unlinkTrade(c.params.id); return { ok: true }; });

  // ---------- Practice (chart replay) ----------
  // Candles around a start date: enough history to read the chart, plus the "future" to play.
  // Daily replays run ~550 calendar days (~375 trading days) so long trends can finish
  // before the data does.
  const PRACTICE_WINDOW = { day: [500, 550], '60minute': [60, 60], '15minute': [25, 25], '5minute': [8, 8] };
  // Exit Lab asks for extra candles past the replay window, to see what happened after the exit.
  // Same `from`, so bar indexes saved with practice trades still line up.
  const PRACTICE_EXTEND = { day: 150, '60minute': 30, '15minute': 10, '5minute': 4 };
  on('GET', '/api/practice/candles', async (c) => {
    const q = c.url.searchParams;
    const exchange = (q.get('exchange') || 'NSE').toUpperCase();
    const symbol = (q.get('symbol') || '').toUpperCase().trim();
    const interval = PRACTICE_WINDOW[q.get('interval')] ? q.get('interval') : 'day';
    const start = Date.parse(q.get('start'));
    if (!symbol || !Number.isFinite(start)) throw new HttpError('symbol and start are required');
    const [back, fwdMax] = PRACTICE_WINDOW[interval];
    // A session keeps the window it was created with (older daily sessions ran 300 days).
    const asked = Number(q.get('fwd'));
    const fwd = asked > 0 && asked <= fwdMax ? Math.round(asked) : fwdMax;
    const from = start - back * 86400000;
    const extra = q.get('extend') === '1' ? PRACTICE_EXTEND[interval] : 0;
    const to = Math.min(start + (fwd + extra) * 86400000, Date.now());
    if (to <= start) throw new HttpError('Start date must be in the past');
    const key = ['practice2', exchange, symbol, interval, from, to].join('|');
    const settled = to < Date.now() - 86400000; // past data never changes: cache it
    if (settled) { const hit = await cache.get(key).catch(() => null); if (hit) return hit; }
    let fake = null;
    if (kite.status().mock) {
      const k = `${exchange}:${symbol}`;
      const last = (await kite.quotes([k]))[k]?.last || 500;
      const px = last * (0.6 + Math.random() * 0.5);
      fake = { id: `${k}|${start}|${Math.random()}`, entryTime: new Date(start).toISOString(), entryPrice: px, initialStop: px * 0.75, status: 'OPEN' };
    }
    const candles = await kite.candles({ exchange, symbol, interval, from, to, token: q.get('token'), trade: fake, plan: { interval, from, to } });
    const at = candles.findIndex((x) => x[0] >= start);
    // The Nifty 50 over the same bars, for relative strength.
    let bench = null;
    try {
      const fakeBench = kite.status().mock ? { id: `bench|${from}|${interval}`, entryTime: new Date(start).toISOString(), entryPrice: 20000, initialStop: 18000, status: 'OPEN' } : null;
      bench = await kite.candles({ exchange: 'NSE', symbol: 'NIFTY 50', interval, from, to, token: 256265, trade: fakeBench, plan: { interval, from, to } });
    } catch { bench = null; }
    const out = { exchange, symbol, interval, fwd, candles, bench, startIndex: at < 0 ? candles.length : Math.max(0, at) };
    if (settled && candles.length) await cache.put(key, out).catch(() => {});
    return out;
  });
  // ---------- Futures replay (continuous contract, daily) ----------
  on('GET', '/api/futures/candles', async (c) => {
    const q = c.url.searchParams;
    const exchange = ['NFO', 'MCX', 'BFO'].includes((q.get('exchange') || '').toUpperCase()) ? q.get('exchange').toUpperCase() : 'NFO';
    const name = (q.get('name') || '').toUpperCase().trim();
    const start = Date.parse(q.get('start'));
    if (!name || !Number.isFinite(start)) throw new HttpError('name and start are required');
    const fwd = Math.min(550, Math.max(30, Number(q.get('fwd')) || 400));
    const from = start - 300 * 86400000;
    const to = Math.min(start + fwd * 86400000, Date.now());
    if (to <= start) throw new HttpError('Start date must be in the past');
    const key = ['fut2', exchange, name, from, to].join('|');
    const settled = to < Date.now() - 86400000;
    if (settled) { const hit = await cache.get(key).catch(() => null); if (hit) return hit; }
    let fake = null;
    if (kite.status().mock) {
      const px = { NIFTY: 21000, BANKNIFTY: 46000, GOLDM: 62000, GOLD: 62000, CRUDEOIL: 6500, CRUDEOILM: 6500, SILVERM: 72000 }[name] || 1500;
      fake = { id: `fut|${name}|${start}|${Math.random()}`, entryTime: new Date(start).toISOString(), entryPrice: px * (0.85 + Math.random() * 0.3), initialStop: px * 0.8, status: 'OPEN' };
    }
    const candles = await kite.candles({ exchange, symbol: name, interval: 'day', from, to, token: q.get('token'), continuous: true, futName: name, trade: fake, plan: { interval: 'day', from, to } });
    const at = candles.findIndex((x) => x[0] >= start);
    // Nifty 50 for relative strength — NSE futures only (a commodity vs Nifty means little).
    let bench = null;
    if (exchange !== 'MCX' && name !== 'NIFTY') {
      try {
        const fb = kite.status().mock ? { id: `bench|${from}|day`, entryTime: new Date(start).toISOString(), entryPrice: 20000, initialStop: 18000, status: 'OPEN' } : null;
        bench = await kite.candles({ exchange: 'NSE', symbol: 'NIFTY 50', interval: 'day', from, to, token: 256265, trade: fb, plan: { interval: 'day', from, to } });
      } catch { bench = null; }
    }
    const out = { exchange, name, fwd, candles, bench, startIndex: at < 0 ? candles.length : Math.max(0, at) };
    if (settled && candles.length) await cache.put(key, out).catch(() => {});
    return out;
  });
  // Today's NRML margin as a share of the position's value, from Kite's margin calculator
  // (read-only — it never places anything). The replay applies that share to past prices.
  on('GET', '/api/futures/margin', async (c) => {
    const q = c.url.searchParams;
    const exchange = (q.get('exchange') || 'NFO').toUpperCase(); const symbol = (q.get('symbol') || '').toUpperCase();
    const units = Number(q.get('units')) || 1;
    if (!symbol) throw new HttpError('symbol is required');
    const k = `${exchange}:${symbol}`;
    const last = (await kite.quotes([k]))[k]?.last;
    if (!(last > 0)) throw new HttpError('No price for that contract');
    // Kite takes MCX quantity in lots and NSE F&O quantity in units.
    const quantity = exchange === 'MCX' ? 1 : units;
    const m = await kite.orderMargins([{ exchange, tradingsymbol: symbol, transaction_type: 'BUY', variety: 'regular', product: 'NRML', order_type: 'MARKET', quantity, price: 0 }]);
    const total = Array.isArray(m) ? m[0]?.total : null;
    if (!(total > 0)) throw new HttpError('Kite returned no margin');
    return { last, margin: total, pct: total / (last * units) };
  });
  on('POST', '/api/futures/sessions', async (c) => store.createFuturesSession(await c.body()));
  on('PUT', '/api/futures/sessions/:id', async (c) => store.updateFuturesSession(c.params.id, await c.body()));
  on('DELETE', '/api/futures/sessions/:id', (c) => { store.deleteFuturesSession(c.params.id); return { ok: true }; });
  on('POST', '/api/practice/sessions', async (c) => store.createPracticeSession(await c.body()));
  on('PUT', '/api/practice/sessions/:id', async (c) => store.updatePracticeSession(c.params.id, await c.body()));
  on('DELETE', '/api/practice/sessions/:id', (c) => { store.deletePracticeSession(c.params.id); return { ok: true }; });

  on('POST', '/api/reviews', async (c) => store.upsertReview(await c.body()));
  on('DELETE', '/api/reviews/:id', (c) => { store.deleteReview(c.params.id); return { ok: true }; });
  on('PUT', '/api/settings', async (c) => store.updateSettings(await c.body()));
  on('POST', '/api/symbols/rename', async (c) => store.renameSymbol(await c.body()));
  on('POST', '/api/trades/bulk', async (c) => store.bulkUpdate(await c.body()));
  on('POST', '/api/trades/delete-imported', () => store.deleteImported());
  on('POST', '/api/journal/reset', () => store.resetJournal());
  on('POST', '/api/import/ledger', async (c) => store.importLedger(await c.body()));
  on('DELETE', '/api/ledger', () => store.clearLedger());

  // Daily NAVs of an index fund (AMFI data via mfapi.in), for "what if it went into an index fund".
  on('GET', '/api/benchmark', async (c) => {
    const code = /^\d{3,7}$/.test(c.url.searchParams.get('scheme') || '') ? c.url.searchParams.get('scheme') : '120716';
    const day = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const key = `nav|${code}|${day}`;
    const hit = await cache.get(key).catch(() => null);
    if (hit) return hit;
    let out;
    if (kite.status().mock) {
      // Demo: a smooth ~11%/yr line with wobble.
      const nav = []; let v = 50; const start = Date.UTC(2015, 0, 1);
      for (let t = start; t <= Date.now(); t += 86400000) { const d = new Date(t); if (d.getUTCDay() % 6 === 0) continue; v *= 1 + 0.11 / 250 + Math.sin(t / 4e9) * 0.004; nav.push([d.toISOString().slice(0, 10), Math.round(v * 1e4) / 1e4]); }
      out = { scheme: code, name: 'Demo Nifty 50 Index Fund', nav };
    } else {
      const res = await fetch(`https://api.mfapi.in/mf/${code}`, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new HttpError(`Couldn't load index fund prices (HTTP ${res.status})`, 502);
      const j = await res.json();
      const nav = (j.data || []).map((x) => { const [d, m, y] = String(x.date).split('-'); return [`${y}-${m}-${d}`, Number(x.nav)]; }).filter((x) => x[1] > 0).sort((a, b) => a[0].localeCompare(b[0]));
      if (!nav.length) throw new HttpError('No prices found for that fund code', 404);
      out = { scheme: code, name: j.meta?.scheme_name || code, nav };
    }
    await cache.put(key, out).catch(() => {});
    return out;
  });
  on('POST', '/api/import/tradebook', async (c) => store.importTradebook(await c.body()));
  on('POST', '/api/import', async (c) => store.importState(await c.body()));
  on('GET', '/api/export', () => {
    const day = new Date().toISOString().slice(0, 10);
    return { json: store.getState(), headers: { 'Content-Disposition': `attachment; filename="tradequest-${day}.json"` } };
  });

  // ---------- Kite ----------
  on('GET', '/api/kite/status', () => ({ ...kite.status(), hosted }));
  on('GET', '/api/kite/login', () => ({ redirect: kite.loginUrl() }));
  on('GET', '/api/kite/callback', async (c) => {
    const token = c.url.searchParams.get('request_token');
    if (c.url.searchParams.get('status') !== 'success' || !token) return { redirect: '/#/settings?kite=error&msg=' + encodeURIComponent('Login was cancelled') };
    try {
      await kite.exchange(token);
      return { redirect: '/#/settings?kite=ok' };
    } catch (e) {
      return { redirect: '/#/settings?kite=error&msg=' + encodeURIComponent(e.message) };
    }
  });
  on('POST', '/api/kite/logout', async () => { await kite.logout(); return kite.status(); });
  on('GET', '/api/kite/quote', async (c) => {
    const keys = [...new Set((c.url.searchParams.get('i') || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]+:[A-Z0-9&\-_. ]+$/.test(s)))];
    if (!keys.length) throw new HttpError('Pass instruments as ?i=NSE:INFY,NFO:NIFTY25DECFUT');
    const quotes = await kite.quotes(keys, { full: c.url.searchParams.get('full') === '1' });
    store.recordExcursions(quotes);
    return { quotes };
  });
  on('GET', '/api/kite/search', async (c) => ({ results: await kite.search(c.url.searchParams.get('q') || '') }));
  on('GET', '/api/kite/instruments/:ex', async (c) => ({ response: await kite.instrumentsCsv(c.params.ex.toUpperCase()) }));
  on('GET', '/api/kite/portfolio', () => kite.portfolio());
  // Market breadth: the browser fetches each member's daily candles through this proxy
  // (paced to Kite's limit), tallies them, and stores the result with PUT /api/breadth.
  on('GET', '/api/kite/raw-candles', async (c) => {
    const q = c.url.searchParams;
    const interval = ['day', '60minute', '15minute', '5minute', 'minute'].includes(q.get('interval')) ? q.get('interval') : 'day';
    const from = Date.parse(q.get('from')); const to = Date.parse(q.get('to'));
    if (!Number(q.get('token')) || !Number.isFinite(from) || !Number.isFinite(to)) throw new HttpError('token, from and to are required');
    return { response: await kite.rawCandles({ token: q.get('token'), interval, from, to }) };
  });
  on('POST', '/api/kite/tokens', async (c) => { const b = await c.body(); return { tokens: await kite.tokens(String(b.exchange || 'NSE'), (b.symbols || []).slice(0, 1000).map(String)) }; });
  on('GET', '/api/breadth/tails', async () => (await cache.get('breadth|tails').catch(() => null)) || { closes: {} });
  on('PUT', '/api/breadth/tails', async (c) => { const b = await c.body(); if (!b || typeof b.closes !== 'object') throw new HttpError('Bad tails'); await cache.put('breadth|tails', { asOf: String(b.asOf || '').slice(0, 10), closes: b.closes }); return { ok: true }; });
  const breadthKey = (c) => (c.url.searchParams.get('u') === 'n50' ? 'breadth|nifty50' : 'breadth|nifty500');
  on('GET', '/api/breadth', async (c) => (await cache.get(breadthKey(c)).catch(() => null)) || { dates: [] });
  on('PUT', '/api/breadth', async (c) => {
    const b = await c.body();
    if (!Array.isArray(b.dates) || ['adv', 'dec', 'unch', 'a50', 'n50', 'a200', 'n200'].some((k) => !Array.isArray(b[k]) || b[k].length !== b.dates.length)) throw new HttpError('Bad breadth data');
    await cache.put(breadthKey(c), b);
    return { ok: true, days: b.dates.length };
  });
  // Nifty 50 P/E history from NSE Indices. Stored once, then topped up with the
  // missing days at most once a day (or when ?refresh=1).
  on('GET', '/api/valuation', async (c) => {
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    let s = (await cache.get('valuation|nifty50').catch(() => null)) || { dates: [], pe: [], pb: [], dy: [] };
    if (s.checked === today && c.url.searchParams.get('refresh') !== '1') return s;
    if (kite.status().mock) {
      const rows = []; let pe = 18;
      for (let t = Date.UTC(2005, 0, 3); t <= Date.now(); t += 86400000) { const d = new Date(t); if (d.getUTCDay() % 6 === 0) continue; pe = Math.max(11, Math.min(38, pe + Math.sin(t / 3e10) * 0.04 + (Math.random() - 0.5) * 0.25)); rows.push({ date: d.toISOString().slice(0, 10), pe: Math.round(pe * 100) / 100, pb: Math.round(pe / 6 * 100) / 100, dy: Math.round(30 / pe * 100) / 100 }); }
      s = { ...mergeSeries(null, rows), source: 'demo', checked: today };
    } else {
      const last = s.dates[s.dates.length - 1];
      const from = last ? new Date(Date.parse(last) + 86400000).toISOString().slice(0, 10) : '1999-01-01';
      let err = null; let rows = [];
      for (const [a, b] of from <= today ? yearChunks(from, today) : []) {
        try { rows = rows.concat(await fetchNsePe(a, b)); } catch (e) { err = e.message; break; }
      }
      s = { ...mergeSeries(s, rows), source: s.source === 'upload' && !rows.length ? 'upload' : 'nse' };
      if (err) { if (!s.dates.length) throw new HttpError(`Couldn't load the Nifty 50 P/E from NSE (${err}). You can upload the CSV from niftyindices.com instead.`, 502); s.error = err; }
      else { delete s.error; s.checked = today; }
    }
    await cache.put('valuation|nifty50', s).catch(() => {});
    return s;
  });
  on('PUT', '/api/valuation', async (c) => {
    const b = await c.body();
    const rows = (Array.isArray(b?.rows) ? b.rows : []).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r?.date) && Number(r.pe) > 0).map((r) => ({ date: r.date, pe: Number(r.pe), pb: Number(r.pb) || null, dy: Number(r.dy) || null }));
    if (!rows.length) throw new HttpError('No P/E rows found in that file');
    const prev = (await cache.get('valuation|nifty50').catch(() => null)) || null;
    const s = { ...mergeSeries(prev, rows), source: 'upload', checked: prev?.checked };
    await cache.put('valuation|nifty50', s);
    return { ok: true, days: s.dates.length };
  });
  on('GET', '/api/kite/fills', async () => ({ fills: await kite.fills() }));

  // Candles for one trade. Closed trades are cached (their chart never changes), and
  // the candles also fill in the best/worst price reached while the trade was open.
  on('GET', '/api/trades/:id/chart', async (c) => {
    const t = store.getState().trades.find((x) => x.id === c.params.id);
    if (!t) throw new HttpError('Trade not found', 404);
    const plan = chartPlan(t, Date.now(), c.url.searchParams.get('interval') || undefined);
    const fetchInterval = plan.interval === 'week' ? 'day' : plan.interval;
    const sig = `${t.exchange}:${t.symbol}|${t.entryTime}|${t.exitTime}|${plan.interval}|${plan.from}`;
    const key = `chart|${t.id}|${plan.interval}`;
    let candles = null;
    if (t.status === 'CLOSED') {
      const hit = await cache.get(key).catch(() => null);
      if (hit?.key === sig) candles = hit.candles;
    }
    if (!candles) {
      candles = await kite.candles({ exchange: t.exchange, symbol: t.symbol, interval: fetchInterval, from: plan.from, to: plan.to, token: c.url.searchParams.get('token'), trade: t, plan: { ...plan, interval: fetchInterval } });
      if (plan.interval === 'week') candles = toWeekly(candles);
      if (t.status === 'CLOSED' && candles.length) await cache.put(key, { key: sig, candles }).catch(() => {});
    }
    const updated = store.mergeExcursions(t.id, excursionsFromCandles(t, candles, plan.interval));
    return { interval: plan.interval, defaultInterval: defaultInterval(t), candles, updated };
  });

  /** Returns null when no route matches. */
  return async function handle({ method, pathname, url, body }) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = pathname.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(Object.entries(m.groups || {}).map(([k, v]) => [k, decodeURIComponent(v)]));
      return { result: await r.handler({ params, url, body }) };
    }
    return null;
  };
}
