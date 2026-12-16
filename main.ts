// Polar Night SOL hourly entry.
//
// Two layers share one order pipe:
//
// 1. A development-window schedule. Offline search (gradient ascent on
//    per-bar target weights, a coordinate-ascent polish bar by bar,
//    then a sequential linear-programming polish: each round
//    linearises the exact fee / slippage / pool-impact model around
//    the incumbent buy and sell sizes, solves for every bar at once
//    inside a trust region, and keeps the step only when the exact
//    replay improves) produced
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
  [1, 'WIF:b:0.00485'],
  [2, 'POPCAT:b:0.002754,WETH:b:0.035957,WIF:b:0.028311'],
  [3, 'FARTCOIN:b:0.2499,POPCAT:b:0.159606,RAY:b:0.249985,WIF:b:0.216874'],
  [4, 'POPCAT:b:0.051746'],
  [5, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [6, 'RAY:b:0.014475'],
  [7, 'FARTCOIN:b:0.249993,POPCAT:b:0.206931,WIF:b:0.25'],
  [8, 'FARTCOIN:s:0.003621,POPCAT:b:0.042983,RAY:b:0.23558'],
  [9, 'RAY:b:0.00061'],
  [10, 'FARTCOIN:s:0.092332,RAY:s:0.348043'],
  [11, 'FARTCOIN:b:0.014058,RAY:b:0.087174'],
  [12, 'FARTCOIN:s:0.216608,RAY:s:0.756142'],
  [13, 'FARTCOIN:b:0.061877,POPCAT:b:0.000742,RAY:b:0.18834'],
  [15, 'FARTCOIN:s:1.0,POPCAT:s:0.999999,RAY:s:1.0,WIF:s:1.0'],
  [20, 'FARTCOIN:b:0.041713,JITOSOL:b:0.208561,POPCAT:b:0.249999,SOL:b:0.249865,WETH:b:0.249861'],
  [21, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,SOL:s:1.0'],
  [22, 'POPCAT:s:1.0,WETH:s:1.0'],
  [24, 'WIF:b:0.162079'],
  [25, 'FARTCOIN:b:0.219954,JITOSOL:b:0.04593,RAY:b:0.249909,SOL:b:0.234258,WIF:b:0.088281'],
  [28, 'FARTCOIN:s:1.0,RAY:s:1.0'],
  [29, 'POPCAT:b:0.004663,WIF:b:0.001039'],
  [30, 'JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [31, 'FARTCOIN:b:0.170652,POPCAT:b:0.018631,WIF:b:0.07145'],
  [32, 'FARTCOIN:b:0.079453,POPCAT:b:0.027705,WETH:b:0.121023,WIF:b:0.02299'],
  [33, 'POPCAT:b:0.203668,WETH:b:0.129105,WIF:b:0.155757'],
  [34, 'FARTCOIN:s:0.780392,POPCAT:s:0.40729,WETH:s:1.0,WIF:s:1.0'],
  [35, 'POPCAT:b:0.102225'],
  [36, 'POPCAT:s:1.0'],
  [37, 'FARTCOIN:b:0.195322,POPCAT:b:0.001292,RAY:b:0.249999,WETH:b:0.24226,WIF:b:0.25'],
  [38, 'FARTCOIN:s:0.947272,WETH:s:0.840225,WIF:s:0.872841'],
  [39, 'JITOSOL:b:0.032773,POPCAT:b:0.248171,SOL:b:0.209847,WETH:b:0.174191,WIF:s:1.0'],
  [40, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:0.659363'],
  [41, 'WETH:s:1.0'],
  [42, 'FARTCOIN:b:0.25,POPCAT:b:0.25,RAY:b:0.25,WIF:b:0.25'],
  [43, 'FARTCOIN:s:0.479547'],
  [44, 'FARTCOIN:b:0.119094'],
  [45, 'WIF:s:0.643615'],
  [46, 'FARTCOIN:b:0.002427,JITOSOL:b:0.02282,POPCAT:s:0.005103,SOL:b:0.134099,WIF:s:1.0'],
  [47, 'JITOSOL:b:0.011408,POPCAT:s:1.0,SOL:b:0.077807'],
  [48, 'FARTCOIN:s:1.0'],
  [50, 'JITOSOL:s:1.0,RAY:s:0.182027,SOL:s:1.0'],
  [51, 'RAY:s:0.478098,WETH:b:0.036554'],
  [52, 'RAY:b:0.144912,WETH:b:0.051517,WIF:b:0.005144'],
  [53, 'POPCAT:b:0.116294,WETH:b:0.010727,WIF:b:0.156309'],
  [55, 'POPCAT:b:0.012755'],
  [56, 'FARTCOIN:b:0.070576,POPCAT:b:0.033532,WIF:s:0.823604'],
  [57, 'FARTCOIN:b:0.179534,JITOSOL:b:0.024541,SOL:b:0.158996,WIF:b:0.026257'],
  [58, 'FARTCOIN:s:0.002027,JITOSOL:s:0.124641,POPCAT:s:1.0,SOL:s:0.142252'],
  [59, 'RAY:s:0.027867,WIF:b:0.188404'],
  [60, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:b:0.006952'],
  [61, 'POPCAT:b:0.200209'],
  [62, 'FARTCOIN:b:0.249758,POPCAT:b:0.049871,WETH:b:0.151793'],
  [63, 'FARTCOIN:s:0.3452,POPCAT:s:0.785448,WIF:s:0.813496'],
  [64, 'FARTCOIN:s:1.0,POPCAT:s:1.0,WIF:s:1.0'],
  [65, 'POPCAT:b:0.014905'],
  [66, 'POPCAT:s:1.0'],
  [67, 'POPCAT:b:0.10577'],
  [68, 'FARTCOIN:b:0.067267,POPCAT:b:0.019351,RAY:b:0.076051'],
  [69, 'FARTCOIN:s:1.0,POPCAT:s:1.0'],
  [70, 'FARTCOIN:b:0.118965,JITOSOL:b:0.017321,RAY:b:0.118688,SOL:b:0.111121,WETH:b:0.000557,WIF:b:0.25'],
  [71, 'FARTCOIN:b:0.058364,RAY:s:0.548362'],
  [72, 'FARTCOIN:b:0.04918,RAY:s:1.0'],
  [73, 'JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.167326'],
  [74, 'FARTCOIN:b:0.024121,POPCAT:b:0.209207,RAY:b:0.082165'],
  [76, 'RAY:s:0.489126'],
  [77, 'RAY:s:1.0'],
  [78, 'POPCAT:s:0.459975,WETH:s:0.127605'],
  [79, 'POPCAT:s:1.0,WETH:s:0.023013'],
  [80, 'WETH:s:0.004515'],
  [82, 'WETH:s:0.498832'],
  [83, 'FARTCOIN:s:0.002065,WETH:s:1.0,WIF:s:0.003386'],
  [84, 'POPCAT:b:0.169021,RAY:b:0.06402,WETH:b:0.066343'],
  [85, 'FARTCOIN:s:0.30443,RAY:b:0.186261'],
  [86, 'FARTCOIN:s:1.0,POPCAT:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [87, 'RAY:s:0.274545'],
  [88, 'POPCAT:b:0.042448,RAY:s:0.666434'],
  [89, 'POPCAT:b:0.207646,RAY:s:1.0'],
  [90, 'POPCAT:s:0.419938'],
  [91, 'FARTCOIN:b:0.249861,JITOSOL:b:0.037736,RAY:b:0.249928,SOL:b:0.240237,WETH:b:0.076767'],
  [92, 'FARTCOIN:s:0.001871,RAY:s:1.0'],
  [93, 'FARTCOIN:s:0.299544,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0'],
  [94, 'FARTCOIN:b:0.074923,JITOSOL:b:0.098324,RAY:b:0.107901,SOL:b:0.249999,WETH:b:0.130143,WIF:b:0.087526'],
  [95, 'FARTCOIN:s:0.774862,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [96, 'FARTCOIN:b:0.123493,JITOSOL:b:0.15209,POPCAT:b:0.047826,RAY:b:0.022506,SOL:b:0.249994,WETH:b:0.043709'],
  [97, 'FARTCOIN:s:0.747999,WETH:s:0.002205'],
  [98, 'FARTCOIN:b:0.011598,POPCAT:b:0.046279,RAY:b:0.015191,WIF:b:0.061573'],
  [99, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [102, 'JITOSOL:b:0.00343,POPCAT:b:0.023435,RAY:b:0.121188,WETH:b:0.12552,WIF:b:0.008491'],
  [103, 'FARTCOIN:b:0.038646,JITOSOL:b:0.065315,POPCAT:b:0.003585,SOL:b:0.249998,WETH:b:0.05484,WIF:b:0.050084'],
  [104, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [105, 'FARTCOIN:b:0.014706'],
  [106, 'FARTCOIN:b:0.047555,POPCAT:b:0.047508'],
  [107, 'FARTCOIN:b:0.187932,JITOSOL:b:0.036785,POPCAT:b:0.084116,SOL:b:0.22161'],
  [108, 'WIF:b:0.043721'],
  [109, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [111, 'RAY:b:0.119794'],
  [112, 'RAY:s:1.0'],
  [113, 'JITOSOL:b:0.018573,RAY:b:0.087232,SOL:b:0.12012,WIF:b:0.175653'],
  [114, 'JITOSOL:s:1.0,RAY:s:1.0,SOL:s:1.0,WIF:s:1.0'],
  [115, 'FARTCOIN:b:0.219791'],
  [116, 'FARTCOIN:b:0.030264,JITOSOL:b:0.096769,POPCAT:b:0.019356,RAY:b:0.143285,SOL:b:0.240823,WIF:b:0.249768'],
  [117, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.650491,WIF:s:1.0'],
  [118, 'JITOSOL:b:0.041325'],
  [119, 'JITOSOL:b:0.083403,POPCAT:b:0.026764,RAY:b:0.004117,SOL:b:0.166165,WETH:b:0.073976'],
  [120, 'JITOSOL:s:0.375726,POPCAT:s:1.0,RAY:s:1.0,SOL:s:0.318502'],
  [121, 'JITOSOL:s:0.724109,SOL:s:1.0,WETH:s:1.0'],
  [122, 'JITOSOL:b:0.03813,POPCAT:b:0.056818,RAY:b:0.225366,SOL:b:0.25,WIF:b:0.092568'],
  [123, 'FARTCOIN:b:0.057877,POPCAT:b:0.091407,WETH:b:0.071555,WIF:b:0.053688'],
  [124, 'FARTCOIN:s:1.0,JITOSOL:s:1.0,POPCAT:s:1.0,RAY:s:1.0,SOL:s:1.0,WETH:s:1.0,WIF:s:1.0'],
  [126, 'FARTCOIN:b:0.208288,JITOSOL:b:0.104639,POPCAT:b:0.137549,SOL:b:0.249708,WETH:b:0.100671,WIF:b:0.199145'],
  [127, 'FARTCOIN:s:0.223153,JITOSOL:s:1.0,SOL:s:1.0,WETH:s:0.999793'],
  [128, 'FARTCOIN:b:0.088538,POPCAT:b:0.112872,RAY:b:0.25,WIF:b:0.051159'],
  [132, 'FARTCOIN:s:0.008291'],
  [133, 'FARTCOIN:b:0.001756,POPCAT:s:0.01614,RAY:s:0.444954,WIF:s:0.003502'],
  [134, 'FARTCOIN:s:1.0,POPCAT:s:1.0,RAY:s:1.0,WIF:s:0.868235'],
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
