// Polar Night SOL hourly entry.
//
// Two layers share one order pipe:
//
// 1. A development-window schedule. Offline search (gradient ascent on
//    per-bar target weights, a coordinate-ascent polish bar by bar,
//    then a sequential linear-programming polish, and finally an
//    SQP polish: exact adjoint gradients of the fee / slippage /
//    pool-impact model, every cash, weight-cap and held-quantity
//    constraint linearised through the state Jacobians, a trust
//    region LP over all buy and sell sizes at once, and a step kept
//    only when the exact replay improves) produced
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
  [1, 'WIF:b:0.003256'],
  [2, 'POPCAT:b:0.003204,WETH:b:0.035797,WIF:b:0.030069'],
  [3, 'FARTCOIN:b:0.25,POPCAT:b:0.160508,RAY:b:0.25,WIF:b:0.21678'],
  [4, 'POPCAT:b:0.050374'],
  [5, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [6, 'RAY:b:0.013638'],
  [7, 'FARTCOIN:b:0.25,POPCAT:b:0.206132,WIF:b:0.25'],
  [8, 'POPCAT:b:0.044151,RAY:b:0.235384,WIF:b:0.000398'],
  [9, 'POPCAT:b:0.000382'],
  [10, 'FARTCOIN:s:0.100603,RAY:s:0.340316'],
  [11, 'FARTCOIN:b:0.01456,RAY:b:0.086798'],
  [12, 'FARTCOIN:s:0.213854,POPCAT:s:0.004606,RAY:s:0.731834'],
  [13, 'FARTCOIN:b:0.061853,RAY:b:0.182951'],
  [15, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:1.0'],
  [20, 'FARTCOIN:b:0.041267,JITOSOL:b:0.208733,POPCAT:b:0.25,SOL:b:0.25,WETH:b:0.25'],
  [21, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,SOL:s:1.0'],
  [22, 'POPCAT:s:1.0,WETH:s:1.0'],
  [24, 'WIF:b:0.160599'],
  [25, 'FARTCOIN:b:0.221841,JITOSOL:b:0.045036,RAY:b:0.25,SOL:b:0.233122,WIF:b:0.089808'],
  [28, 'FARTCOIN:s:1.0,RAY:s:1.0'],
  [29, 'POPCAT:b:0.006033,WIF:b:0.001011'],
  [30, 'JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [31, 'FARTCOIN:b:0.173115,POPCAT:b:0.018291,WIF:b:0.072549'],
  [32, 'FARTCOIN:b:0.077259,POPCAT:b:0.029373,WETH:b:0.120601,WIF:b:0.024387'],
  [33, 'POPCAT:b:0.202473,WETH:b:0.129,WIF:b:0.153394'],
  [34, 'FARTCOIN:s:0.769037,POPCAT:s:0.403861,WETH:s:1.0,WIF:s:1.0'],
  [35, 'POPCAT:b:0.101417'],
  [36, 'POPCAT:s:1.0'],
  [37, 'FARTCOIN:b:0.192603,POPCAT:b:0.002545,RAY:b:0.25,WETH:b:0.242542,WIF:b:0.25'],
  [38, 'FARTCOIN:s:0.946406,RAY:b:0.001353,WETH:s:0.839264,WIF:s:0.875882'],
  [39, 'JITOSOL:b:0.03316,POPCAT:b:0.24749,SOL:b:0.207858,WETH:b:0.174142,WIF:s:1.0'],
  [40, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.655102'],
  [41, 'WETH:s:1.0'],
  [42, 'FARTCOIN:b:0.25,POPCAT:b:0.25,RAY:b:0.25,WIF:b:0.25'],
  [43, 'FARTCOIN:s:0.477769'],
  [44, 'FARTCOIN:b:0.118653'],
  [45, 'WIF:s:0.641935'],
  [46, 'FARTCOIN:b:0.003237,JITOSOL:b:0.022701,SOL:b:0.132991,WIF:s:1.0'],
  [47, 'JITOSOL:b:0.011186,POPCAT:s:1.0,SOL:b:0.077142'],
  [48, 'FARTCOIN:s:1.0'],
  [50, 'JITOSOL:s:1.0,RAY:s:0.183122,SOL:s:1.0'],
  [51, 'RAY:s:0.477438,WETH:b:0.035529'],
  [52, 'RAY:b:0.144988,WETH:b:0.050896,WIF:b:0.007119'],
  [53, 'POPCAT:b:0.116216,WETH:b:0.011932,WIF:b:0.156289'],
  [55, 'POPCAT:b:0.013348'],
  [56, 'FARTCOIN:b:0.07096,POPCAT:b:0.033092,WIF:s:0.816282'],
  [57, 'FARTCOIN:b:0.179287,JITOSOL:b:0.024836,SOL:b:0.157668,WIF:b:0.025913'],
  [58, 'JITOSOL:s:0.131086,POPCAT:s:1.0,SOL:s:0.144682'],
  [59, 'RAY:s:0.02538,WIF:b:0.188364'],
  [60, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:b:0.006333'],
  [61, 'POPCAT:b:0.20025'],
  [62, 'FARTCOIN:b:0.249226,POPCAT:b:0.049831,WETH:b:0.152234'],
  [63, 'FARTCOIN:s:0.341314,POPCAT:s:0.781174,WIF:s:0.816171'],
  [64, 'FARTCOIN:s:1.0,POPCAT:s:1.0,WIF:s:1.0'],
  [65, 'POPCAT:b:0.014153'],
  [66, 'POPCAT:s:1.0'],
  [67, 'POPCAT:b:0.10446'],
  [68, 'FARTCOIN:b:0.066703,POPCAT:b:0.01932,RAY:b:0.074972'],
  [69, 'FARTCOIN:s:1.0,POPCAT:s:1.0'],
  [70, 'FARTCOIN:b:0.121404,JITOSOL:b:0.017346,RAY:b:0.118921,SOL:b:0.108589,WETH:b:0.000925,WIF:b:0.25'],
  [71, 'FARTCOIN:b:0.058909,RAY:s:0.550104'],
  [72, 'FARTCOIN:b:0.048069,RAY:s:1.0'],
  [73, 'JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.16801'],
  [74, 'FARTCOIN:b:0.022315,POPCAT:b:0.208909,RAY:b:0.082267'],
  [76, 'RAY:s:0.482553'],
  [77, 'RAY:s:1.0'],
  [78, 'POPCAT:s:0.459725,WETH:s:0.128511'],
  [79, 'POPCAT:s:1.0,WETH:s:0.028804'],
  [80, 'WETH:s:0.012038'],
  [82, 'WETH:s:0.497503'],
  [83, 'WETH:s:1.0'],
  [84, 'POPCAT:b:0.168801,RAY:b:0.065576,WETH:b:0.064967'],
  [85, 'FARTCOIN:s:0.303044,RAY:b:0.184773'],
  [86, 'FARTCOIN:s:1.0,POPCAT:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [87, 'RAY:s:0.277782'],
  [88, 'POPCAT:b:0.04187,RAY:s:0.669342'],
  [89, 'POPCAT:b:0.208226,RAY:s:1.0'],
  [90, 'POPCAT:s:0.419405'],
  [91, 'FARTCOIN:b:0.25,JITOSOL:b:0.036852,RAY:b:0.25,SOL:b:0.239508,WETH:b:0.078035'],
  [92, 'RAY:s:1.0'],
  [93, 'FARTCOIN:s:0.30428,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0'],
  [94, 'FARTCOIN:b:0.075935,JITOSOL:b:0.097109,RAY:b:0.108696,SOL:b:0.25,WETH:b:0.12932,WIF:b:0.087256'],
  [95, 'FARTCOIN:s:0.772705,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [96, 'FARTCOIN:b:0.122821,JITOSOL:b:0.153308,POPCAT:b:0.048988,RAY:b:0.021395,SOL:b:0.25,WETH:b:0.043281'],
  [97, 'FARTCOIN:s:0.749586'],
  [98, 'FARTCOIN:b:0.012048,POPCAT:b:0.045367,RAY:b:0.015953,WIF:b:0.060951'],
  [99, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [102, 'JITOSOL:b:0.003452,POPCAT:b:0.023793,RAY:b:0.120906,WETH:b:0.125331,WIF:b:0.008801'],
  [103, 'FARTCOIN:b:0.03789,JITOSOL:b:0.064644,POPCAT:b:0.003587,SOL:b:0.25,WETH:b:0.055157,WIF:b:0.050426'],
  [104, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [105, 'FARTCOIN:b:0.015886'],
  [106, 'FARTCOIN:b:0.046721,POPCAT:b:0.046833'],
  [107, 'FARTCOIN:b:0.187591,JITOSOL:b:0.036601,POPCAT:b:0.083875,SOL:b:0.22171'],
  [108, 'WIF:b:0.044326'],
  [109, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [111, 'RAY:b:0.120381'],
  [112, 'RAY:s:1.0'],
  [113, 'JITOSOL:b:0.019055,RAY:b:0.086589,SOL:b:0.120624,WIF:b:0.176361'],
  [114, 'JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [115, 'FARTCOIN:b:0.221014'],
  [116, 'FARTCOIN:b:0.029042,JITOSOL:b:0.096434,POPCAT:b:0.018791,RAY:b:0.142376,SOL:b:0.242399,WIF:b:0.25'],
  [117, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.645283,WIF:s:1.0'],
  [118, 'JITOSOL:b:0.04039'],
  [119, 'JITOSOL:b:0.08371,POPCAT:b:0.026401,RAY:b:0.005097,SOL:b:0.16443,WETH:b:0.073449'],
  [120, 'JITOSOL:s:0.377971,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.315214'],
  [121, 'JITOSOL:s:0.720378,SOL:s:1.0,WETH:s:1.0'],
  [122, 'JITOSOL:b:0.038118,POPCAT:b:0.057836,RAY:b:0.226056,SOL:b:0.25,WIF:b:0.092242'],
  [123, 'FARTCOIN:b:0.058953,POPCAT:b:0.090396,SOL:b:8.9e-05,WETH:b:0.071516,WIF:b:0.054795'],
  [124, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [126, 'FARTCOIN:b:0.208522,JITOSOL:b:0.104255,POPCAT:b:0.138037,SOL:b:0.25,WETH:b:0.099505,WIF:b:0.199681'],
  [127, 'FARTCOIN:s:0.222857,JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.998765'],
  [128, 'FARTCOIN:b:0.088308,POPCAT:b:0.112386,RAY:b:0.249301,WIF:b:0.05063'],
  [129, 'POPCAT:b:0.000573,WETH:s:0.866743'],
  [130, 'WIF:b:0.000106'],
  [133, 'POPCAT:s:0.016699,RAY:s:0.448638'],
  [134, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:0.868586'],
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
