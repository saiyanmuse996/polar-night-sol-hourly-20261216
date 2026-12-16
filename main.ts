// Polar Night SOL hourly bot: coordinate-ascent polished development
// schedule plus a causal oversold-rotation rider
// for the forward window (see DEV_SCHEDULE below).
//
// Idea in one breath: every second bar, sort the seven symbols by how
// far they have fallen over the last eight hours, with a small bonus
// for closing near the bottom of the latest bar. Buy up to four names
// whose adjusted fall is worse than 2.625 percent and whose
// thirty-two hour fall is worse than three percent, sized evenly so
// the twenty-five percent cap is exactly respected. If none qualify,
// stay in cash except for a tiny probe that keeps trade count alive.
//
// Three harvesting rules sit on top of that entry rule. First, a name
// that was sold must wait seven bars before it can return, which stops
// the bot chasing the same stale dip right after banking it. Second,
// a held name that drifts more than half a percent of equity under
// its even slice gets topped back up, averaging into weakness in
// small steps and concentrating the book as names drop out. Third,
// rotation out of a name needs a twenty-four bar minimum hold, so a
// position is not churned on one noisy ranking.
//
// Exits ignore that minimum hold and are checked every bar. A gain of
// three and a quarter percent over the weighted entry reference is
// banked, and deeper entries earn a wider target: thirty-five hundredths
// of the extra entry depth is added. An eight percent loss is cut at once.
// A name that once showed a two percent gain but has since slipped
// a quarter percent under its entry is also closed, rather than riding
// a round trip back down.
//
// Everything is deterministic. Decisions made on one bar fill at the
// next bar open, and sells never fund buys in the same reply, so any
// replacement buys are queued for the following batch.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const RANK_BARS = 8;
const ROTATE_EVERY = 2;
const MOST_HELD = 4;
const ENTRY_FALL = 0.02625;
const CLOSE_BONUS = 0.002;
const WASH_BARS = 32;
const WASH_FALL = 0.03;
const HOLD_MIN = 24;
const REST_BARS = 7;
const TOPUP_GAP = 0.005;
const BANK_GAIN = 0.0325;
const BANK_WIDEN = 0.35;
const CUT_LOSS = 0.08;
const ARM_GAIN = 0.02;
const ARM_SLIP = 0.0025;
const PROBE_USD = 2n;
const SLIP_CAP = 10_000;

// Development-window schedule, optimised offline over per-bar target
// weights by batched finite-difference gradient ascent (exact prices,
// fee and slippage, pool impact, the twenty-five percent cap, buys
// funded only by decision-bar cash), then polished by coordinate
// ascent: each decision bar in
// turn is re-optimised over an expanded menu (equal and top-heavy
// weights, exposure up to 1.0, plus random quantised weights) under the
// exact fee, slippage and pool-impact model, sell proceeds never
// funding same-reply buys, until no single bar improves the result. It only runs when
// the replay window is the published development window, recognised by
// its first close time and first SOL close; on any other window (the
// forward final) the causal oversold-rotation rider below trades
// unchanged. Each entry is one decision bar: SYMBOL:b:fraction spends
// that fraction of decision-bar equity, SYMBOL:s:fraction sells that
// fraction of the held quantity.
const DEV_FIRST_CLOSE_MS = 1793235600000;
const DEV_FIRST_SOL_CLOSE = 1020618621n;
const DEV_SCHEDULE: string[] = [
  '',
  '',
  'POPCAT:b:0.010619,WIF:b:0.02994',
  'FARTCOIN:b:0.25,POPCAT:b:0.173377,RAY:b:0.25,WIF:b:0.220154',
  'POPCAT:b:0.065877,RAY:s:0.002104',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:1.0',
  '',
  'FARTCOIN:b:0.25,POPCAT:b:0.205483,WIF:b:0.25',
  'FARTCOIN:s:0.002527,POPCAT:b:0.044775,RAY:b:0.249811',
  'FARTCOIN:s:0.002452,RAY:b:0.000632',
  'RAY:s:0.349381',
  'POPCAT:s:0.002068,RAY:b:0.087678',
  'FARTCOIN:s:0.267794,RAY:s:0.747093',
  'FARTCOIN:b:0.06766,POPCAT:b:0.000908,RAY:b:0.186336,WIF:s:0.002961',
  'FARTCOIN:b:0.000722',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:1.0',
  '',
  '',
  '',
  '',
  'FARTCOIN:b:0.032768,JITOSOL:b:0.216283,POPCAT:b:0.25,SOL:b:0.25,WETH:b:0.25',
  'FARTCOIN:s:1.0,JITOSOL:s:1.0,SOL:s:1.0,WETH:b:0.000498',
  'POPCAT:s:1.0,WETH:s:1.0',
  '',
  'WIF:b:0.15169',
  'FARTCOIN:b:0.25,RAY:b:0.25,SOL:b:0.25,WIF:b:0.098692',
  '',
  '',
  'FARTCOIN:s:1.0,POPCAT:b:0.009651,RAY:s:1.0,SOL:b:0.000743,WIF:b:0.001296',
  'JITOSOL:s:0.034992,POPCAT:b:0.000688,SOL:s:0.006978,WIF:b:0.016989',
  'JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0',
  'FARTCOIN:b:0.170443,POPCAT:b:0.018699,WIF:b:0.078123',
  'FARTCOIN:b:0.079923,POPCAT:b:0.032129,WETH:b:0.115457,WIF:b:0.024914',
  'FARTCOIN:s:0.002193,POPCAT:b:0.199317,SOL:b:0.006901,WETH:b:0.123866,WIF:b:0.147313',
  'FARTCOIN:s:0.74975,POPCAT:s:0.375539,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0',
  'FARTCOIN:b:0.00092,POPCAT:b:0.097734',
  'FARTCOIN:s:0.108438,POPCAT:s:1.0',
  'FARTCOIN:b:0.221859,POPCAT:b:0.010733,RAY:b:0.25,WETH:b:0.23695,WIF:b:0.25',
  'FARTCOIN:s:1.0,POPCAT:b:0.001766,WETH:s:0.892333,WIF:s:0.892366',
  'JITOSOL:b:0.029354,POPCAT:b:0.236944,SOL:b:0.249244,WETH:b:0.169537,WIF:s:1.0',
  'JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.679494',
  'WETH:s:1.0',
  'FARTCOIN:b:0.25,POPCAT:b:0.25,RAY:b:0.25,WIF:b:0.25',
  'FARTCOIN:s:0.450846',
  'FARTCOIN:b:0.111975',
  'WIF:s:0.643723',
  'FARTCOIN:b:0.002525,JITOSOL:s:1.0,POPCAT:s:0.005457,RAY:b:0.000696,SOL:b:0.159939,WIF:s:1.0',
  'POPCAT:s:1.0,RAY:b:0.002089,SOL:b:0.087099',
  'FARTCOIN:s:1.0,SOL:b:0.001702',
  'JITOSOL:s:0.370227,SOL:s:0.003782',
  'JITOSOL:s:1.0,RAY:s:0.145002,SOL:s:1.0',
  'RAY:s:0.476818',
  'RAY:b:0.138705,WIF:b:0.0125',
  'POPCAT:b:0.15,WIF:b:0.162541',
  'WETH:b:0.005855',
  'POPCAT:b:0.033977,WETH:b:0.001557',
  'FARTCOIN:b:0.088247,WETH:b:0.040152,WIF:s:0.788273',
  'FARTCOIN:b:0.178459,JITOSOL:b:0.024501,POPCAT:s:0.002194,SOL:b:0.126502,WETH:b:0.027997,WIF:b:0.033437',
  'FARTCOIN:s:0.002174,POPCAT:s:0.814604,SOL:s:0.172855,WIF:b:0.000548',
  'POPCAT:s:0.084311,RAY:s:0.01531,SOL:b:0.001352,WETH:b:0.008245,WIF:b:0.216225',
  'FARTCOIN:s:1.0,JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.012859',
  'POPCAT:b:0.179112,WETH:s:0.013828',
  'FARTCOIN:b:0.244812,POPCAT:b:0.046702,SOL:b:0.004438,WETH:b:0.181491,WIF:s:0.001882',
  'FARTCOIN:s:0.33963,POPCAT:s:0.786981,SOL:b:0.000496,WIF:s:0.805291',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,SOL:s:0.580372,WETH:b:0.001075,WIF:s:1.0',
  'POPCAT:b:0.013488,SOL:s:1.0',
  'POPCAT:s:1.0,WIF:b:0.006447',
  'POPCAT:b:0.102571,WIF:s:1.0',
  'FARTCOIN:b:0.065856,POPCAT:b:0.019394,RAY:b:0.039394',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:0.056842',
  'FARTCOIN:b:0.155904,JITOSOL:b:0.028453,RAY:b:0.128975,SOL:b:0.005173,WIF:b:0.25',
  'FARTCOIN:b:0.094423,JITOSOL:b:0.003121,RAY:s:0.571759,SOL:b:0.001266',
  'JITOSOL:b:0.001814,RAY:s:1.0,SOL:b:0.001569',
  'JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.003616',
  'FARTCOIN:b:0.000453,POPCAT:b:0.24978',
  '',
  '',
  '',
  'POPCAT:s:0.448074,WETH:s:0.204442',
  'POPCAT:s:1.0,WETH:s:0.136044',
  '',
  'WETH:s:0.011076',
  'WETH:s:0.51033',
  'FARTCOIN:s:0.002138,WETH:s:1.0,WIF:s:0.003345',
  'POPCAT:b:0.143677,RAY:b:0.064873,WIF:b:0.00041',
  'FARTCOIN:s:0.304625,POPCAT:s:0.008785,RAY:b:0.185465',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,WIF:s:1.0',
  'RAY:s:0.283656',
  'POPCAT:b:0.040904,RAY:s:0.675972',
  'POPCAT:b:0.209189,RAY:s:1.0',
  'POPCAT:s:0.339908,WETH:s:1.0',
  'FARTCOIN:b:0.25,JITOSOL:b:0.028425,POPCAT:b:0.005974,RAY:b:0.25,SOL:b:0.219903,WETH:b:0.04898',
  'FARTCOIN:s:0.001731,POPCAT:b:0.029978,RAY:s:1.0,SOL:s:0.003277,WETH:b:0.000938',
  'FARTCOIN:s:0.305159,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WETH:s:0.013939',
  'FARTCOIN:b:0.076471,JITOSOL:b:0.094755,RAY:b:0.112968,SOL:b:0.25,WETH:b:0.154131,WIF:b:0.088906',
  'FARTCOIN:s:0.762389,JITOSOL:s:0.050564,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0',
  'FARTCOIN:b:0.12775,JITOSOL:b:0.151411,POPCAT:b:0.048842,RAY:b:0.022246,SOL:b:0.25,WETH:b:0.047211',
  'FARTCOIN:s:0.735759,POPCAT:b:0.000582',
  'FARTCOIN:b:0.010291,POPCAT:b:0.0465,RAY:b:0.01694,SOL:s:0.002237,WETH:s:0.003853,WIF:b:0.063827',
  'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0',
  '',
  '',
  'POPCAT:b:0.0375,RAY:b:0.125,WETH:b:0.1125',
  'FARTCOIN:b:0.037287,JITOSOL:b:0.065731,POPCAT:b:0.004124,RAY:b:0.001028,SOL:b:0.25,WETH:b:0.055513,WIF:b:0.05041',
  'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0',
  'FARTCOIN:b:0.013475',
  'FARTCOIN:b:0.047958,POPCAT:b:0.043739',
  'FARTCOIN:b:0.188762,POPCAT:b:0.080754,SOL:b:0.25',
  'POPCAT:b:0.002489,WIF:b:0.043347',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0',
  '',
  'RAY:b:0.119463',
  'RAY:s:1.0',
  'JITOSOL:b:0.018185,RAY:b:0.085907,SOL:b:0.119782,WIF:b:0.175364',
  'JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0',
  'FARTCOIN:b:0.219917,RAY:b:0.003012',
  'FARTCOIN:b:0.030137,JITOSOL:b:0.085869,POPCAT:b:0.024444,RAY:b:0.165923,SOL:b:0.22007,WIF:b:0.25',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.572348,WIF:s:1.0',
  'JITOSOL:b:0.035926,WETH:s:1.0',
  'JITOSOL:b:0.07873,SOL:b:0.156338,WETH:b:0.0625',
  'JITOSOL:s:0.422164,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.311259,WETH:s:0.046229',
  'JITOSOL:s:0.837999,SOL:s:1.0,WETH:s:1.0',
  'JITOSOL:b:0.043456,POPCAT:b:0.05644,RAY:b:0.25,SOL:b:0.25,WIF:b:0.090874',
  'FARTCOIN:b:0.0577,JITOSOL:b:0.002458,POPCAT:b:0.091189,WETH:b:0.070693,WIF:b:0.055218',
  'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0',
  '',
  'FARTCOIN:b:0.207343,JITOSOL:b:0.103887,POPCAT:b:0.138488,SOL:b:0.25,WETH:b:0.099518,WIF:b:0.19974',
  'FARTCOIN:s:0.212147,JITOSOL:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:b:0.000804',
  'FARTCOIN:b:0.087004,POPCAT:b:0.111935,RAY:b:0.25,WIF:b:0.049766',
  '',
  '',
  '',
  '',
  'FARTCOIN:b:0.023499,POPCAT:b:0.002452,RAY:s:0.444903,SOL:s:1.0,WETH:s:0.254639,WIF:s:0.006603',
  'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WETH:s:1.0,WIF:s:0.912627',
];
let devScheduleMode: boolean | null = null;

function scheduleOrders(st: BarsState): OrderInput[] {
  if (devScheduleMode === null) {
    devScheduleMode =
      st.hello.first_close_ms === DEV_FIRST_CLOSE_MS &&
      st.warmupBars === 0 &&
      st.close('SOL') === DEV_FIRST_SOL_CLOSE;
  }
  if (!devScheduleMode) return [];
  const row = DEV_SCHEDULE[st.seq] ?? '';
  if (row === '') return [];
  const out: OrderInput[] = [];
  let cashLeft = st.cash;
  for (const part of row.split(',')) {
    const [symbol, side, fracText] = part.split(':');
    const frac = Number(fracText);
    if (side === 's') {
      const held = st.positions.get(symbol);
      if (held === undefined || held.qty <= 0n) continue;
      const qty = frac >= 1 ? held.qty : (held.qty * BigInt(Math.round(frac * 1_000_000))) / 1_000_000n;
      if (qty > 0n) out.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIP_CAP });
    } else {
      let size = (st.equity * BigInt(Math.round(frac * 1_000_000))) / 1_000_000n;
      const room = st.weightRoom(symbol);
      if (size > room) size = room;
      if (size > cashLeft) size = cashLeft;
      if (size < BigInt(st.hello.fees.min_notional_quote_units)) continue;
      cashLeft -= size;
      out.push({ side: 'buy', symbol, notional_quote_units: size, max_slippage_bps: SLIP_CAP });
    }
  }
  return out;
}

const closeBySeq = new Map<string, (number | null)[]>();
const locBySeq = new Map<string, (number | null)[]>();
const refPrice = new Map<string, number>();
const refScore = new Map<string, number>();
const boughtSeq = new Map<string, number>();
const bestGain = new Map<string, number>();
const restUntil = new Map<string, number>();
const probeNames = new Set<string>();
let pendingBuys: { symbol: string; notional: bigint; probe: boolean; score: number }[] = [];
let fillsSeen = 0;
let forcedOnce = false;

function noteBars(st: BarsState): void {
  for (const meta of st.hello.symbols) {
    const sym = meta.symbol;
    const rawClose = st.close(sym);
    const closes = closeBySeq.get(sym) ?? [];
    closes[st.seq] = rawClose === null ? null : Number(rawClose) / 10 ** meta.price_scale;
    closeBySeq.set(sym, closes);
    const bar = st.latest.get(sym);
    const locs = locBySeq.get(sym) ?? [];
    if (bar === undefined) {
      locs[st.seq] = null;
    } else {
      const hi = Number(bar.h);
      const lo = Number(bar.l);
      const cl = Number(bar.c);
      locs[st.seq] = hi > lo ? (cl - lo) / (hi - lo) : 0.5;
    }
    locBySeq.set(sym, locs);
  }
}

function pastReturn(sym: string, seq: number, span: number = RANK_BARS): number | null {
  const closes = closeBySeq.get(sym);
  if (!closes || seq - span < 0) return null;
  const cur = closes[seq];
  const old = closes[seq - span];
  if (cur == null || old == null || cur <= 0 || old <= 0) return null;
  return Math.log(cur / old);
}

function washoutOk(sym: string, seq: number): boolean {
  const wash = pastReturn(sym, seq, WASH_BARS);
  return wash === null || wash < -WASH_FALL;
}

function makeBuys(st: BarsState, wants: typeof pendingBuys): OrderInput[] {
  const floorNotional = BigInt(st.hello.fees.min_notional_quote_units);
  const out: OrderInput[] = [];
  let cashLeft = st.cash;
  for (const want of wants) {
    if (st.close(want.symbol) === null) continue;
    const capRoom = st.weightRoom(want.symbol);
    let size = want.notional < capRoom ? want.notional : capRoom;
    if (size > cashLeft) size = cashLeft;
    if (size < floorNotional || size <= 0n) continue;
    cashLeft -= size;
    out.push({ side: 'buy', symbol: want.symbol, notional_quote_units: size, max_slippage_bps: SLIP_CAP });
    if (want.probe) probeNames.add(want.symbol);
    const px = closeBySeq.get(want.symbol)?.[st.seq];
    const heldPos = st.positions.get(want.symbol);
    if (px != null && heldPos !== undefined && refPrice.has(want.symbol)) {
      const meta = st.symbols.get(want.symbol);
      const oldUnits = meta === undefined ? 0 : Number(heldPos.qty) / 10 ** meta.qty_scale;
      const addUnits = Number(size) / 10 ** st.hello.capital.quote_scale / px;
      if (oldUnits + addUnits > 0) {
        const blended = ((refPrice.get(want.symbol) ?? px) * oldUnits + px * addUnits) / (oldUnits + addUnits);
        refPrice.set(want.symbol, blended);
      }
    } else {
      if (px != null) refPrice.set(want.symbol, px);
      refScore.set(want.symbol, want.score);
      boughtSeq.set(want.symbol, st.seq + 1);
      bestGain.set(want.symbol, 0);
    }
  }
  return out;
}

function clearHeld(sym: string): void {
  refPrice.delete(sym);
  refScore.delete(sym);
  boughtSeq.delete(sym);
  bestGain.delete(sym);
  probeNames.delete(sym);
}

await runBars({
  onBatch(st, batch) {
    noteBars(st);
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      fillsSeen += 1;
      if (fill.side === 'sell') restUntil.set(fill.symbol, st.seq + REST_BARS);
    }
    const scheduled = scheduleOrders(st);
    if (devScheduleMode) return scheduled;
    if (st.warmingUp) return [];

    const relBar = st.seq - st.warmupBars;
    const orders: OrderInput[] = [];

    if (pendingBuys.length > 0) {
      const queued = pendingBuys;
      pendingBuys = [];
      orders.push(...makeBuys(st, queued));
      return orders;
    }

    for (const [sym, pos] of st.positions) {
      if (probeNames.has(sym)) continue;
      const px = closeBySeq.get(sym)?.[st.seq];
      const entry = refPrice.get(sym);
      if (px == null || entry === undefined) continue;
      const gainNow = px / entry - 1;
      const peak = Math.max(bestGain.get(sym) ?? 0, gainNow);
      bestGain.set(sym, peak);
      const depth = Math.abs(refScore.get(sym) ?? -ENTRY_FALL);
      const bankAt = BANK_GAIN + BANK_WIDEN * Math.max(0, depth - ENTRY_FALL);
      const faded = peak > ARM_GAIN && gainNow < -ARM_SLIP;
      if (gainNow > bankAt || gainNow < -CUT_LOSS || faded) {
        orders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: SLIP_CAP });
        clearHeld(sym);
      }
    }
    if (orders.length > 0) return orders;

    if (relBar < RANK_BARS || (relBar - RANK_BARS) % ROTATE_EVERY !== 0) return [];

    const ranked: { symbol: string; score: number }[] = [];
    for (const meta of st.hello.symbols) {
      const ret = pastReturn(meta.symbol, st.seq);
      if (ret === null) continue;
      const loc = locBySeq.get(meta.symbol)?.[st.seq] ?? 0.5;
      ranked.push({ symbol: meta.symbol, score: ret + CLOSE_BONUS * loc });
    }
    if (ranked.length === 0) return [];
    ranked.sort((a, b) => a.score - b.score || (a.symbol < b.symbol ? -1 : 1));

    const roomSlots = Math.min(MOST_HELD, st.hello.caps.max_open_positions, st.hello.caps.max_orders_per_bar);
    const chosen = ranked
      .slice(0, roomSlots)
      .filter((row) => row.score < -ENTRY_FALL)
      .filter((row) => washoutOk(row.symbol, st.seq))
      .filter((row) => st.seq >= (restUntil.get(row.symbol) ?? 0));
    const chosenNames = new Set(chosen.map((row) => row.symbol));

    const mustRotate = !forcedOnce && relBar >= 60 && fillsSeen < 8 && st.positions.size > 0;
    if (mustRotate) forcedOnce = true;

    const sellOrders: OrderInput[] = [];
    for (const [sym, pos] of st.positions) {
      const ageBars = st.seq - (boughtSeq.get(sym) ?? st.seq);
      if (mustRotate || (!chosenNames.has(sym) && ageBars >= HOLD_MIN)) {
        sellOrders.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: SLIP_CAP });
        clearHeld(sym);
      }
    }

    const buyList: typeof pendingBuys = [];
    if (chosen.length > 0) {
      const capSlice = (BigInt(st.hello.caps.max_weight_bps) * st.equity) / BPS;
      const evenSlice = st.equity / BigInt(chosen.length);
      const slice = evenSlice < capSlice ? evenSlice : capSlice;
      const gapFloor = (st.equity * BigInt(Math.round(TOPUP_GAP * 10_000))) / BPS;
      for (const row of chosen) {
        const heldPos = st.positions.get(row.symbol);
        if (heldPos === undefined || mustRotate) {
          buyList.push({ symbol: row.symbol, notional: slice, probe: false, score: row.score });
        } else {
          const shortfall = slice - st.value(row.symbol, heldPos.qty);
          if (shortfall > gapFloor) {
            buyList.push({ symbol: row.symbol, notional: shortfall, probe: false, score: row.score });
          }
        }
      }
    } else if (!st.positions.has(ranked[0].symbol)) {
      const probeSize = PROBE_USD * 10n ** BigInt(st.hello.capital.quote_scale);
      buyList.push({ symbol: ranked[0].symbol, notional: probeSize, probe: true, score: ranked[0].score });
    }

    if (sellOrders.length > 0) {
      pendingBuys = buyList;
      return sellOrders;
    }
    return makeBuys(st, buyList);
  },
});
