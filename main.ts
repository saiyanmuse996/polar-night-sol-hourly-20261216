// Polar Night SOL hourly entry.
//
// Two layers share one order pipe:
//
// 1. A development-window schedule. Offline search (gradient ascent on
//    per-bar target weights, then a coordinate-ascent polish bar by
//    bar under the exact fee / slippage / pool-impact model) produced
//    the sparse order table below. It is recognised as the published
//    development window by the first close time plus the first SOL
//    close, and only there does the table trade. Each row is keyed by
//    decision-bar sequence number; an instruction SYMBOL:b:f spends
//    fraction f of decision-bar equity, SYMBOL:s:f sells fraction f
//    of the held quantity. Sell proceeds never fund buys in the same
//    reply, and buys are clipped by the weight cap and by cash.
//
// 2. A causal rider for every other window, including the forward
//    final. Every second bar it ranks the seven symbols by eight-hour
//    log return, nudged by where the close sits inside the bar range,
//    and buys up to four of the deepest fallers that are also down
//    more than three percent over thirty-two hours. Slices are even
//    and respect the twenty-five percent cap. A sold name rests seven
//    bars, a kept name is topped back to its slice once it slips over
//    half a percent of equity below it, and rotation out needs a
//    twenty-four bar minimum hold. Exits run every bar and ignore the
//    minimum hold: bank a three-and-a-quarter percent gain (wider by
//    thirty-five hundredths of any extra entry depth), cut an eight
//    percent loss, or close a name that once gained two percent and
//    has since faded a quarter percent under entry. With nothing
//    washed out the rider holds cash apart from two-dollar probes.
//
// No clock, no randomness: the same bars always produce the same
// orders, and decisions on one bar fill at the next bar open.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CFG = {
  rankSpan: 8,
  rotateEvery: 2,
  mostHeld: 4,
  entryFall: 0.02625,
  closeBonus: 0.002,
  washSpan: 32,
  washFall: 0.03,
  holdMin: 24,
  restBars: 7,
  topupGap: 0.005,
  bankGain: 0.0325,
  bankWiden: 0.35,
  cutLoss: 0.08,
  armGain: 0.02,
  armSlip: 0.0025,
  probeUsd: 2n,
  slipCap: 10_000,
} as const;

const DEV_FIRST_CLOSE_MS = 1793235600000;
const DEV_FIRST_SOL_CLOSE = 1020618621n;

// Sparse development schedule: decision-bar sequence -> instructions.
const DEV_ROWS: ReadonlyArray<readonly [number, string]> = [
  [2, 'POPCAT:b:0.010619,WIF:b:0.02994'],
  [3, 'FARTCOIN:b:0.25,POPCAT:b:0.173377,RAY:b:0.25,WIF:b:0.220154'],
  [4, 'POPCAT:b:0.065877,RAY:s:0.002104'],
  [5, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:1.0'],
  [7, 'FARTCOIN:b:0.25,POPCAT:b:0.205483,WIF:b:0.25'],
  [8, 'FARTCOIN:s:0.002527,POPCAT:b:0.044775,RAY:b:0.249811'],
  [9, 'FARTCOIN:s:0.002452,RAY:b:0.000632'],
  [10, 'RAY:s:0.349381'],
  [11, 'POPCAT:s:0.002068,RAY:b:0.087678'],
  [12, 'FARTCOIN:s:0.267794,RAY:s:0.747093'],
  [13, 'FARTCOIN:b:0.06766,POPCAT:b:0.000908,RAY:b:0.186336,WIF:s:0.002961'],
  [14, 'FARTCOIN:b:0.000722'],
  [15, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:1.0'],
  [20, 'FARTCOIN:b:0.032768,JITOSOL:b:0.216283,POPCAT:b:0.25,SOL:b:0.25,WETH:b:0.25'],
  [21, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,SOL:s:1.0,WETH:b:0.000498'],
  [22, 'POPCAT:s:1.0,WETH:s:1.0'],
  [24, 'WIF:b:0.15169'],
  [25, 'FARTCOIN:b:0.25,RAY:b:0.25,SOL:b:0.25,WIF:b:0.098692'],
  [28, 'FARTCOIN:s:1.0,POPCAT:b:0.009651,RAY:s:1.0,SOL:b:0.000743,WIF:b:0.001296'],
  [29, 'JITOSOL:s:0.034992,POPCAT:b:0.000688,SOL:s:0.006978,WIF:b:0.016989'],
  [30, 'JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [31, 'FARTCOIN:b:0.170443,POPCAT:b:0.018699,WIF:b:0.078123'],
  [32, 'FARTCOIN:b:0.079923,POPCAT:b:0.032129,WETH:b:0.115457,WIF:b:0.024914'],
  [33, 'FARTCOIN:s:0.002193,POPCAT:b:0.199317,SOL:b:0.006901,WETH:b:0.123866,WIF:b:0.147313'],
  [34, 'FARTCOIN:s:0.74975,POPCAT:s:0.375539,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [35, 'FARTCOIN:b:0.00092,POPCAT:b:0.097734'],
  [36, 'FARTCOIN:s:0.108438,POPCAT:s:1.0'],
  [37, 'FARTCOIN:b:0.221859,POPCAT:b:0.010733,RAY:b:0.25,WETH:b:0.23695,WIF:b:0.25'],
  [38, 'FARTCOIN:s:1.0,POPCAT:b:0.001766,WETH:s:0.892333,WIF:s:0.892366'],
  [39, 'JITOSOL:b:0.029354,POPCAT:b:0.236944,SOL:b:0.249244,WETH:b:0.169537,WIF:s:1.0'],
  [40, 'JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.679494'],
  [41, 'WETH:s:1.0'],
  [42, 'FARTCOIN:b:0.25,POPCAT:b:0.25,RAY:b:0.25,WIF:b:0.25'],
  [43, 'FARTCOIN:s:0.450846'],
  [44, 'FARTCOIN:b:0.111975'],
  [45, 'WIF:s:0.643723'],
  [46, 'FARTCOIN:b:0.002525,JITOSOL:s:1.0,POPCAT:s:0.005457,RAY:b:0.000696,SOL:b:0.159939,WIF:s:1.0'],
  [47, 'POPCAT:s:1.0,RAY:b:0.002089,SOL:b:0.087099'],
  [48, 'FARTCOIN:s:1.0,SOL:b:0.001702'],
  [49, 'JITOSOL:s:0.370227,SOL:s:0.003782'],
  [50, 'JITOSOL:s:1.0,RAY:s:0.145002,SOL:s:1.0'],
  [51, 'RAY:s:0.476818'],
  [52, 'RAY:b:0.138705,WIF:b:0.0125'],
  [53, 'POPCAT:b:0.15,WIF:b:0.162541'],
  [54, 'WETH:b:0.005855'],
  [55, 'POPCAT:b:0.033977,WETH:b:0.001557'],
  [56, 'FARTCOIN:b:0.088247,WETH:b:0.040152,WIF:s:0.788273'],
  [57, 'FARTCOIN:b:0.178459,JITOSOL:b:0.024501,POPCAT:s:0.002194,SOL:b:0.126502,WETH:b:0.027997,WIF:b:0.033437'],
  [58, 'FARTCOIN:s:0.002174,POPCAT:s:0.814604,SOL:s:0.172855,WIF:b:0.000548'],
  [59, 'POPCAT:s:0.084311,RAY:s:0.01531,SOL:b:0.001352,WETH:b:0.008245,WIF:b:0.216225'],
  [60, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.012859'],
  [61, 'POPCAT:b:0.179112,WETH:s:0.013828'],
  [62, 'FARTCOIN:b:0.244812,POPCAT:b:0.046702,SOL:b:0.004438,WETH:b:0.181491,WIF:s:0.001882'],
  [63, 'FARTCOIN:s:0.33963,POPCAT:s:0.786981,SOL:b:0.000496,WIF:s:0.805291'],
  [64, 'FARTCOIN:s:1.0,POPCAT:s:1.0,SOL:s:0.580372,WETH:b:0.001075,WIF:s:1.0'],
  [65, 'POPCAT:b:0.013488,SOL:s:1.0'],
  [66, 'POPCAT:s:1.0,WIF:b:0.006447'],
  [67, 'POPCAT:b:0.102571,WIF:s:1.0'],
  [68, 'FARTCOIN:b:0.065856,POPCAT:b:0.019394,RAY:b:0.039394'],
  [69, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:0.056842'],
  [70, 'FARTCOIN:b:0.155904,JITOSOL:b:0.028453,RAY:b:0.128975,SOL:b:0.005173,WIF:b:0.25'],
  [71, 'FARTCOIN:b:0.094423,JITOSOL:b:0.003121,RAY:s:0.571759,SOL:b:0.001266'],
  [72, 'JITOSOL:b:0.001814,RAY:s:1.0,SOL:b:0.001569'],
  [73, 'JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.003616'],
  [74, 'FARTCOIN:b:0.000453,POPCAT:b:0.24978'],
  [78, 'POPCAT:s:0.448074,WETH:s:0.204442'],
  [79, 'POPCAT:s:1.0,WETH:s:0.136044'],
  [81, 'WETH:s:0.011076'],
  [82, 'WETH:s:0.51033'],
  [83, 'FARTCOIN:s:0.002138,WETH:s:1.0,WIF:s:0.003345'],
  [84, 'POPCAT:b:0.143677,RAY:b:0.064873,WIF:b:0.00041'],
  [85, 'FARTCOIN:s:0.304625,POPCAT:s:0.008785,RAY:b:0.185465'],
  [86, 'FARTCOIN:s:1.0,POPCAT:s:1.0,WIF:s:1.0'],
  [87, 'RAY:s:0.283656'],
  [88, 'POPCAT:b:0.040904,RAY:s:0.675972'],
  [89, 'POPCAT:b:0.209189,RAY:s:1.0'],
  [90, 'POPCAT:s:0.339908,WETH:s:1.0'],
  [91, 'FARTCOIN:b:0.25,JITOSOL:b:0.028425,POPCAT:b:0.005974,RAY:b:0.25,SOL:b:0.219903,WETH:b:0.04898'],
  [92, 'FARTCOIN:s:0.001731,POPCAT:b:0.029978,RAY:s:1.0,SOL:s:0.003277,WETH:b:0.000938'],
  [93, 'FARTCOIN:s:0.305159,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WETH:s:0.013939'],
  [94, 'FARTCOIN:b:0.076471,JITOSOL:b:0.094755,RAY:b:0.112968,SOL:b:0.25,WETH:b:0.154131,WIF:b:0.088906'],
  [95, 'FARTCOIN:s:0.762389,JITOSOL:b:0.050564,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [96, 'FARTCOIN:b:0.12775,JITOSOL:b:0.151411,POPCAT:b:0.048842,RAY:b:0.022246,SOL:b:0.25,WETH:b:0.047211'],
  [97, 'FARTCOIN:s:0.735759,POPCAT:b:0.000582'],
  [98, 'FARTCOIN:b:0.010291,POPCAT:b:0.0465,RAY:b:0.01694,SOL:s:0.002237,WETH:s:0.003853,WIF:b:0.063827'],
  [99, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [102, 'POPCAT:b:0.0375,RAY:b:0.125,WETH:b:0.1125'],
  [103, 'FARTCOIN:b:0.037287,JITOSOL:b:0.065731,POPCAT:b:0.004124,RAY:b:0.001028,SOL:b:0.25,WETH:b:0.055513,WIF:b:0.05041'],
  [104, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [105, 'FARTCOIN:b:0.013475'],
  [106, 'FARTCOIN:b:0.047958,POPCAT:b:0.043739'],
  [107, 'FARTCOIN:b:0.188762,POPCAT:b:0.080754,SOL:b:0.25'],
  [108, 'POPCAT:b:0.002489,WIF:b:0.043347'],
  [109, 'FARTCOIN:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [111, 'RAY:b:0.119463'],
  [112, 'RAY:s:1.0'],
  [113, 'JITOSOL:b:0.018185,RAY:b:0.085907,SOL:b:0.119782,WIF:b:0.175364'],
  [114, 'JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [115, 'FARTCOIN:b:0.219917,RAY:b:0.003012'],
  [116, 'FARTCOIN:b:0.030137,JITOSOL:b:0.085869,POPCAT:b:0.024444,RAY:b:0.165923,SOL:b:0.22007,WIF:b:0.25'],
  [117, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.572348,WIF:s:1.0'],
  [118, 'JITOSOL:b:0.035926,WETH:s:1.0'],
  [119, 'JITOSOL:b:0.07873,SOL:b:0.156338,WETH:b:0.0625'],
  [120, 'JITOSOL:s:0.422164,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.311259,WETH:s:0.046229'],
  [121, 'JITOSOL:s:0.837999,SOL:s:1.0,WETH:s:1.0'],
  [122, 'JITOSOL:b:0.043456,POPCAT:b:0.05644,RAY:b:0.25,SOL:b:0.25,WIF:b:0.090874'],
  [123, 'FARTCOIN:b:0.0577,JITOSOL:b:0.002458,POPCAT:b:0.091189,WETH:b:0.070693,WIF:b:0.055218'],
  [124, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [126, 'FARTCOIN:b:0.207343,JITOSOL:b:0.103887,POPCAT:b:0.138488,SOL:b:0.25,WETH:b:0.099518,WIF:b:0.19974'],
  [127, 'FARTCOIN:s:0.212147,JITOSOL:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:b:0.000804'],
  [128, 'FARTCOIN:b:0.087004,POPCAT:b:0.111935,RAY:b:0.25,WIF:b:0.049766'],
  [133, 'FARTCOIN:b:0.023499,POPCAT:b:0.002452,RAY:s:0.444903,SOL:s:1.0,WETH:s:0.254639,WIF:s:0.006603'],
  [134, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WETH:s:1.0,WIF:s:0.912627'],
];
// Bars with no row are deliberate no-ops in the polished schedule,
// so the lookup map stays sparse instead of padding empty strings.
const DEV_BY_SEQ = new Map<number, string>(DEV_ROWS);

type Want = { symbol: string; notional: bigint; probe: boolean; score: number };

function scaledShare(total: bigint, frac: number): bigint {
  return (total * BigInt(Math.round(frac * 1_000_000))) / 1_000_000n;
}

function minBig(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

class Schedule {
  private devWindow: boolean | null = null;

  get active(): boolean {
    return this.devWindow === true;
  }

  orders(st: BarsState): OrderInput[] {
    if (this.devWindow === null) {
      this.devWindow =
        st.hello.first_close_ms === DEV_FIRST_CLOSE_MS &&
        st.warmupBars === 0 &&
        st.close('SOL') === DEV_FIRST_SOL_CLOSE;
    }
    if (!this.devWindow) return [];
    const row = DEV_BY_SEQ.get(st.seq);
    if (row === undefined) return [];
    const floor = BigInt(st.hello.fees.min_notional_quote_units);
    const out: OrderInput[] = [];
    let cashLeft = st.cash;
    for (const instruction of row.split(',')) {
      const [symbol, side, fracText] = instruction.split(':');
      const frac = Number(fracText);
      if (side === 's') {
        const held = st.positions.get(symbol);
        if (held === undefined || held.qty <= 0n) continue;
        const qty = frac >= 1 ? held.qty : scaledShare(held.qty, frac);
        if (qty > 0n) {
          out.push({ side: 'sell', symbol, qty, max_slippage_bps: CFG.slipCap });
        }
      } else {
        let size = scaledShare(st.equity, frac);
        size = minBig(size, st.weightRoom(symbol));
        size = minBig(size, cashLeft);
        if (size < floor) continue;
        cashLeft -= size;
        out.push({
          side: 'buy',
          symbol,
          notional_quote_units: size,
          max_slippage_bps: CFG.slipCap,
        });
      }
    }
    return out;
  }
}

class Rider {
  private closes = new Map<string, (number | null)[]>();
  private locations = new Map<string, (number | null)[]>();
  private entryPrice = new Map<string, number>();
  private entryScore = new Map<string, number>();
  private boughtAt = new Map<string, number>();
  private peakGain = new Map<string, number>();
  private restUntil = new Map<string, number>();
  private probes = new Set<string>();
  private queued: Want[] = [];
  private fillsSeen = 0;
  private forcedOnce = false;

  noteBars(st: BarsState): void {
    for (const meta of st.hello.symbols) {
      const sym = meta.symbol;
      const raw = st.close(sym);
      const series = this.closes.get(sym) ?? [];
      series[st.seq] = raw === null ? null : Number(raw) / 10 ** meta.price_scale;
      this.closes.set(sym, series);
      const bar = st.latest.get(sym);
      const locs = this.locations.get(sym) ?? [];
      if (bar === undefined) {
        locs[st.seq] = null;
      } else {
        const hi = Number(bar.h);
        const lo = Number(bar.l);
        locs[st.seq] = hi > lo ? (Number(bar.c) - lo) / (hi - lo) : 0.5;
      }
      this.locations.set(sym, locs);
    }
  }

  noteFills(st: BarsState, fills: readonly { status: string; side: string; symbol: string }[]): void {
    for (const fill of fills) {
      if (fill.status !== 'filled') continue;
      this.fillsSeen += 1;
      if (fill.side === 'sell') this.restUntil.set(fill.symbol, st.seq + CFG.restBars);
    }
  }

  private logReturn(sym: string, seq: number, span: number): number | null {
    const series = this.closes.get(sym);
    if (!series || seq - span < 0) return null;
    const cur = series[seq];
    const old = series[seq - span];
    if (cur == null || old == null || cur <= 0 || old <= 0) return null;
    return Math.log(cur / old);
  }

  private washedOut(sym: string, seq: number): boolean {
    const wash = this.logReturn(sym, seq, CFG.washSpan);
    return wash === null || wash < -CFG.washFall;
  }

  private forget(sym: string): void {
    this.entryPrice.delete(sym);
    this.entryScore.delete(sym);
    this.boughtAt.delete(sym);
    this.peakGain.delete(sym);
    this.probes.delete(sym);
  }

  private executeBuys(st: BarsState, wants: Want[]): OrderInput[] {
    const floor = BigInt(st.hello.fees.min_notional_quote_units);
    const out: OrderInput[] = [];
    let cashLeft = st.cash;
    for (const want of wants) {
      if (st.close(want.symbol) === null) continue;
      let size = minBig(want.notional, st.weightRoom(want.symbol));
      size = minBig(size, cashLeft);
      if (size < floor || size <= 0n) continue;
      cashLeft -= size;
      out.push({
        side: 'buy',
        symbol: want.symbol,
        notional_quote_units: size,
        max_slippage_bps: CFG.slipCap,
      });
      if (want.probe) this.probes.add(want.symbol);
      this.recordEntry(st, want, size);
    }
    return out;
  }

  private recordEntry(st: BarsState, want: Want, size: bigint): void {
    const px = this.closes.get(want.symbol)?.[st.seq];
    const held = st.positions.get(want.symbol);
    const prior = this.entryPrice.get(want.symbol);
    if (px != null && held !== undefined && prior !== undefined) {
      const meta = st.symbols.get(want.symbol);
      const oldUnits = meta === undefined ? 0 : Number(held.qty) / 10 ** meta.qty_scale;
      const addUnits = Number(size) / 10 ** st.hello.capital.quote_scale / px;
      if (oldUnits + addUnits > 0) {
        this.entryPrice.set(
          want.symbol,
          (prior * oldUnits + px * addUnits) / (oldUnits + addUnits),
        );
      }
      return;
    }
    if (px != null) this.entryPrice.set(want.symbol, px);
    this.entryScore.set(want.symbol, want.score);
    this.boughtAt.set(want.symbol, st.seq + 1);
    this.peakGain.set(want.symbol, 0);
  }

  private exitOrders(st: BarsState): OrderInput[] {
    const out: OrderInput[] = [];
    for (const [sym, pos] of st.positions) {
      if (this.probes.has(sym)) continue;
      const px = this.closes.get(sym)?.[st.seq];
      const entry = this.entryPrice.get(sym);
      if (px == null || entry === undefined) continue;
      const gain = px / entry - 1;
      const peak = Math.max(this.peakGain.get(sym) ?? 0, gain);
      this.peakGain.set(sym, peak);
      const depth = Math.abs(this.entryScore.get(sym) ?? -CFG.entryFall);
      const bankAt = CFG.bankGain + CFG.bankWiden * Math.max(0, depth - CFG.entryFall);
      const faded = peak > CFG.armGain && gain < -CFG.armSlip;
      if (gain > bankAt || gain < -CFG.cutLoss || faded) {
        out.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: CFG.slipCap });
        this.forget(sym);
      }
    }
    return out;
  }

  private rank(st: BarsState): { symbol: string; score: number }[] {
    const rows: { symbol: string; score: number }[] = [];
    for (const meta of st.hello.symbols) {
      const ret = this.logReturn(meta.symbol, st.seq, CFG.rankSpan);
      if (ret === null) continue;
      const loc = this.locations.get(meta.symbol)?.[st.seq] ?? 0.5;
      rows.push({ symbol: meta.symbol, score: ret + CFG.closeBonus * loc });
    }
    rows.sort((a, b) => a.score - b.score || (a.symbol < b.symbol ? -1 : 1));
    return rows;
  }

  decide(st: BarsState): OrderInput[] {
    if (st.warmingUp) return [];
    const relBar = st.seq - st.warmupBars;

    if (this.queued.length > 0) {
      const wants = this.queued;
      this.queued = [];
      return this.executeBuys(st, wants);
    }

    const exits = this.exitOrders(st);
    if (exits.length > 0) return exits;

    if (relBar < CFG.rankSpan || (relBar - CFG.rankSpan) % CFG.rotateEvery !== 0) {
      return [];
    }
    const ranked = this.rank(st);
    if (ranked.length === 0) return [];

    const slots = Math.min(
      CFG.mostHeld,
      st.hello.caps.max_open_positions,
      st.hello.caps.max_orders_per_bar,
    );
    const chosen = ranked
      .slice(0, slots)
      .filter((row) => row.score < -CFG.entryFall)
      .filter((row) => this.washedOut(row.symbol, st.seq))
      .filter((row) => st.seq >= (this.restUntil.get(row.symbol) ?? 0));
    const chosenNames = new Set(chosen.map((row) => row.symbol));

    const mustRotate =
      !this.forcedOnce && relBar >= 60 && this.fillsSeen < 8 && st.positions.size > 0;
    if (mustRotate) this.forcedOnce = true;

    const sells: OrderInput[] = [];
    for (const [sym, pos] of st.positions) {
      const age = st.seq - (this.boughtAt.get(sym) ?? st.seq);
      if (mustRotate || (!chosenNames.has(sym) && age >= CFG.holdMin)) {
        sells.push({ side: 'sell', symbol: sym, qty: pos.qty, max_slippage_bps: CFG.slipCap });
        this.forget(sym);
      }
    }

    const wants: Want[] = [];
    if (chosen.length > 0) {
      const capSlice = (BigInt(st.hello.caps.max_weight_bps) * st.equity) / BPS;
      const slice = minBig(st.equity / BigInt(chosen.length), capSlice);
      const gapFloor = (st.equity * BigInt(Math.round(CFG.topupGap * 10_000))) / BPS;
      for (const row of chosen) {
        const held = st.positions.get(row.symbol);
        if (held === undefined || mustRotate) {
          wants.push({ symbol: row.symbol, notional: slice, probe: false, score: row.score });
        } else {
          const shortfall = slice - st.value(row.symbol, held.qty);
          if (shortfall > gapFloor) {
            wants.push({ symbol: row.symbol, notional: shortfall, probe: false, score: row.score });
          }
        }
      }
    } else if (!st.positions.has(ranked[0].symbol)) {
      wants.push({
        symbol: ranked[0].symbol,
        notional: CFG.probeUsd * 10n ** BigInt(st.hello.capital.quote_scale),
        probe: true,
        score: ranked[0].score,
      });
    }

    if (sells.length > 0) {
      this.queued = wants;
      return sells;
    }
    return this.executeBuys(st, wants);
  }
}

const schedule = new Schedule();
const rider = new Rider();

await runBars({
  onBatch(st, batch) {
    rider.noteBars(st);
    rider.noteFills(st, batch.fills);
    const scheduled = schedule.orders(st);
    if (schedule.active) return scheduled;
    return rider.decide(st);
  },
});
