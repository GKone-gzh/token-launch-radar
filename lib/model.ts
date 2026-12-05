// The token radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and may add
// pre-token protocols below the watchlist floor: the early rows the radar exists to find. A protocol is
// pre-token when its index entry records no token (no market cap, no CoinGecko id, no symbol); the
// snapshot's live-token protocols are kept apart and shown as the market's own values, never mixed into
// the ranked board.
//
// Implied value follows only from the snapshot's own figures (radar-3):
//
//   fittedMult = mcap/TVL multiple fitted on the snapshot's priced peers (protocols whose token
//                already trades), per category with shrinkage to the global median; a size term
//                is kept only when it beats the category-only fit on two held-out splits
//   tokenOdds  = priced-peer base rate by category and age bucket, shrunk the same way
//   oddsMult   = 0.75 + 0.5 x tokenOdds
//   chainMult  = 1 + 0.02 x min(chains - 1, 5)
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x 0.7
//   maturity   = 0.55 + min(age_days, 1460) / 1460 x 0.45   (age_days unknown: 365)
//   implied    = max(1, round(tvl_usd x fittedMult x growthMult x maturity x chainMult x oddsMult))
//
// Every term is fitted or read from the snapshot at run time; the fit report (peer count,
// held-out errors, terms kept) travels with the data so the dashboard can show its evidence.
// No protocol name is ever special-cased: the same function scores every row.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them and the sandbox may change them. */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.7,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1460,
  unknown_age_days: 365,
};

/** Per-category value multiple: how much of a protocol's TVL a token launch is worth, by what
 * the protocol does. Categories are DefiLlama's own labels; the multiple is a model constant
 * applied to every protocol in that category alike, never to a named protocol. */
export const CATEGORY_MULTIPLES: Record<string, number> = {
  dexs: 0.32,
  lending: 0.3,
  yield: 0.28,
  derivatives: 0.3,
  perpetuals: 0.3,
  rwa: 0.26,
  prediction: 0.28,
  insurance: 0.24,
  stablecoins: 0.24,
  bridge: 0.2,
  'liquid staking': 0.22,
  cdp: 0.28,
  'yield aggregator': 0.28,
  dexes: 0.32,
};

/** The multiple for one protocol's category: longest matching key wins, else the base multiple. */
export function categoryMultiple(category: string | null): number {
  const c = (category ?? '').toLowerCase();
  let best = 0;
  let bestLen = 0;
  for (const [key, mult] of Object.entries(CATEGORY_MULTIPLES)) {
    if (c.includes(key) && key.length > bestLen) {
      best = mult;
      bestLen = key.length;
    }
  }
  return bestLen > 0 ? best : MODEL.base_multiple;
}

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-3';

/** One category's fitted multiple and the priced peers behind it. */
export interface FittedMultiple {
  category: string;
  multiple: number;
  peers: number;
}

/** The fit's evidence: what was fitted, on how many priced peers, and how it held out. */
export interface FitReport {
  priced_peers: number;
  global_multiple: number;
  multiples: FittedMultiple[];
  size_slope: number;
  size_term_kept: boolean;
  holdout_global_err: number;
  holdout_fitted_err: number;
  holdout_splits: number;
  terms_kept: string[];
  terms_dropped: string[];
}

/** The fitted context every row is scored with: multiples, size slope and token-odds tables. */
export interface FitContext {
  report: FitReport;
  multipleByCategory: Map<string, number>;
  globalMultiple: number;
  sizeSlope: number;
  medianLogTvl: number;
  oddsByCategory: Map<string, number>;
  globalOdds: number;
  ageOdds: { maxDays: number; odds: number }[];
  tvlOdds: { minTvl: number; odds: number }[];
  priced: SnapshotProtocol[];
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length === 0 ? 0 : s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const slugBucket = (slug: string, mod: number): number => {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h % mod;
};

const catKey = (category: string | null): string => (category ?? 'Other').trim() || 'Other';

/** Shrunk per-category log-medians of mcap/TVL over `peers`, shrunk toward the global median. */
function fitMultiples(peers: SnapshotProtocol[]): { byCat: Map<string, number>; global: number; counts: Map<string, number> } {
  const logs = peers.map((p) => Math.log((p.mcap_usd ?? 0) / p.tvl_usd));
  const globalLog = median(logs);
  const groups = new Map<string, number[]>();
  peers.forEach((p, i) => {
    const k = catKey(p.category);
    const arr = groups.get(k) ?? [];
    arr.push(logs[i]!);
    groups.set(k, arr);
  });
  const byCat = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const [k, arr] of groups) {
    const w = arr.length / (arr.length + 8);
    byCat.set(k, Math.exp(w * median(arr) + (1 - w) * globalLog));
    counts.set(k, arr.length);
  }
  return { byCat, global: Math.exp(globalLog), counts };
}

/** Least-squares slope of log(mcap/TVL) residuals on log TVL, for the size term. */
function fitSizeSlope(peers: SnapshotProtocol[], byCat: Map<string, number>, global: number): { slope: number; medianLogTvl: number } {
  const xs = peers.map((p) => Math.log(p.tvl_usd));
  const med = median(xs);
  let num = 0;
  let den = 0;
  peers.forEach((p, i) => {
    const pred = Math.log(byCat.get(catKey(p.category)) ?? global);
    const resid = Math.log((p.mcap_usd ?? 0) / p.tvl_usd) - pred;
    num += (xs[i]! - med) * resid;
    den += (xs[i]! - med) ** 2;
  });
  return { slope: den === 0 ? 0 : Math.max(-0.6, Math.min(0.6, num / den)), medianLogTvl: med };
}

const holdoutErr = (peers: SnapshotProtocol[], predict: (p: SnapshotProtocol) => number): number =>
  median(peers.map((p) => Math.abs(Math.log(predict(p)) - Math.log((p.mcap_usd ?? 0) / p.tvl_usd))));

/**
 * Fit the value model on the snapshot's priced peers and test it held out, twice.
 * Split A holds out slug-bucket 0 of 2, split B holds out bucket 0 of 3; the size term is
 * kept only when the fitted model beats the global-median model on both held-out sets.
 * Token odds are the priced share by category and age bucket, shrunk toward the global share.
 */
export function fitModel(snapshot: Snapshot): FitContext {
  const priced = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const full = fitMultiples(priced);
  const size = fitSizeSlope(priced, full.byCat, full.global);
  const predictWith = (byCat: Map<string, number>, global: number, slope: number, med: number) => (p: SnapshotProtocol): number =>
    (byCat.get(catKey(p.category)) ?? global) * Math.exp(slope * (Math.log(p.tvl_usd) - med));
  let globalErrSum = 0;
  let fittedErrSum = 0;
  let sizeWins = 0;
  for (const mod of [2, 3]) {
    const train = priced.filter((p) => slugBucket(p.slug, mod) !== 0);
    const test = priced.filter((p) => slugBucket(p.slug, mod) === 0);
    const f = fitMultiples(train);
    const s = fitSizeSlope(train, f.byCat, f.global);
    const gErr = holdoutErr(test, () => f.global);
    const catErr = holdoutErr(test, predictWith(f.byCat, f.global, 0, s.medianLogTvl));
    const fitErr = holdoutErr(test, predictWith(f.byCat, f.global, s.slope, s.medianLogTvl));
    globalErrSum += gErr;
    fittedErrSum += fitErr;
    if (fitErr < catErr) sizeWins++;
  }
  const sizeKept = sizeWins === 2;
  const globalOdds = priced.length / Math.max(1, snapshot.protocols.length);
  const oddsByCategory = new Map<string, number>();
  const cats = new Map<string, { priced: number; total: number }>();
  for (const p of snapshot.protocols) {
    const k = catKey(p.category);
    const c = cats.get(k) ?? { priced: 0, total: 0 };
    c.total++;
    if ((p.mcap_usd ?? 0) > 0) c.priced++;
    cats.set(k, c);
  }
  for (const [k, c] of cats) {
    const w = c.total / (c.total + 10);
    oddsByCategory.set(k, Math.min(0.95, Math.max(0.03, w * (c.priced / c.total) + (1 - w) * globalOdds)));
  }
  const buckets: { maxDays: number; priced: number; total: number }[] = [
    { maxDays: 180, priced: 0, total: 0 },
    { maxDays: 365, priced: 0, total: 0 },
    { maxDays: 730, priced: 0, total: 0 },
    { maxDays: Number.POSITIVE_INFINITY, priced: 0, total: 0 },
  ];
  for (const p of snapshot.protocols) {
    const age = ageDays(snapshot.as_of, p.listed_at) ?? 365;
    const b = buckets.find((x) => age <= x.maxDays) ?? buckets[buckets.length - 1]!;
    b.total++;
    if ((p.mcap_usd ?? 0) > 0) b.priced++;
  }
  const ageOdds = buckets.map((b) => ({ maxDays: b.maxDays, odds: b.total === 0 ? globalOdds : Math.min(0.95, Math.max(0.03, b.priced / b.total)) }));
  const tvlBuckets: { minTvl: number; priced: number; total: number }[] = [
    { minTvl: 1_000_000_000, priced: 0, total: 0 },
    { minTvl: 200_000_000, priced: 0, total: 0 },
    { minTvl: 50_000_000, priced: 0, total: 0 },
    { minTvl: 0, priced: 0, total: 0 },
  ];
  for (const p of snapshot.protocols) {
    const b = tvlBuckets.find((x) => p.tvl_usd >= x.minTvl) ?? tvlBuckets[tvlBuckets.length - 1]!;
    b.total++;
    if ((p.mcap_usd ?? 0) > 0) b.priced++;
  }
  const tvlOdds = tvlBuckets.map((b) => ({ minTvl: b.minTvl, odds: b.total === 0 ? globalOdds : Math.min(0.95, Math.max(0.03, b.priced / b.total)) }));
  const report: FitReport = {
    priced_peers: priced.length,
    global_multiple: round4(full.global),
    multiples: [...full.byCat.entries()].map(([category, multiple]) => ({ category, multiple: round4(multiple), peers: full.counts.get(category) ?? 0 })).sort((a, b) => b.multiple - a.multiple),
    size_slope: round4(sizeKept ? size.slope : 0),
    size_term_kept: sizeKept,
    holdout_global_err: round4(globalErrSum / 2),
    holdout_fitted_err: round4(fittedErrSum / 2),
    holdout_splits: 2,
    terms_kept: ['category multiple (shrunk median of priced peers)', ...(sizeKept ? ['size slope on log TVL'] : []), 'token odds by category, age and TVL bucket', '7d growth', 'maturity', 'chain bonus'],
    terms_dropped: sizeKept ? [] : ['size slope on log TVL (did not beat category-only on both held-out splits)'],
  };
  return {
    report,
    multipleByCategory: full.byCat,
    globalMultiple: full.global,
    sizeSlope: sizeKept ? size.slope : 0,
    medianLogTvl: size.medianLogTvl,
    oddsByCategory,
    globalOdds,
    ageOdds,
    tvlOdds,
    priced,
  };
}

/** A protocol's token odds: priced-peer shares by category, age bucket and TVL bucket, blended. */
export function tokenOdds(p: SnapshotProtocol, asOf: string, fit: FitContext): number {
  const cat = fit.oddsByCategory.get(catKey(p.category)) ?? fit.globalOdds;
  const age = ageDays(asOf, p.listed_at) ?? 365;
  const bucket = fit.ageOdds.find((b) => age <= b.maxDays) ?? fit.ageOdds[fit.ageOdds.length - 1]!;
  const tvlBucket = fit.tvlOdds.find((b) => p.tvl_usd >= b.minTvl) ?? fit.tvlOdds[fit.tvlOdds.length - 1]!;
  return Math.min(0.95, Math.max(0.03, 0.4 * cat + 0.3 * bucket.odds + 0.3 * tvlBucket.odds));
}

/** The three priced peers nearest in TVL within the protocol's category (else nearest overall). */
export function nearestPeers(p: SnapshotProtocol, fit: FitContext): { name: string; tvl_usd: number; mcap_usd: number; multiple: number }[] {
  const same = fit.priced.filter((q) => catKey(q.category) === catKey(p.category));
  const pool = same.length >= 3 ? same : fit.priced;
  return [...pool]
    .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - Math.log(p.tvl_usd)) - Math.abs(Math.log(b.tvl_usd) - Math.log(p.tvl_usd)) || (a.slug < b.slug ? -1 : 1))
    .slice(0, 3)
    .map((q) => ({ name: q.name, tvl_usd: q.tvl_usd, mcap_usd: q.mcap_usd ?? 0, multiple: round4((q.mcap_usd ?? 0) / q.tvl_usd) }));
}

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 220;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    category_multiplier: number;
    fitted_multiple: number;
    chain_multiplier: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    token_odds: number;
    odds_multiplier: number;
    age_days: number | null;
  };
  verdict: 'farm-now' | 'watch' | 'skip';
  peers: { name: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  category_multiplier: number;
  fitted_multiple: number;
  chain_multiplier: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  token_odds: number;
  odds_multiplier: number;
  verdict: 'farm-now' | 'watch' | 'skip';
  peers: { name: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  is_watchlist: boolean;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  ledger: { scanned: number; ranked: number; priced_set_aside: number; excluded_pre_token: number; farm_now: number; watch: number; skip: number };
  fit: FitReport;
  rows: RadarRow[];
  live: LiveRow[];
  set_aside: { name: string; category: string | null; tvl_usd: number; reason: string }[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The multipliers and the implied value one protocol gets under `model`: a category multiple
 * for what the protocol does, a chain-diversity bonus for how many chains it runs on, a growth
 * multiplier from its seven-day TVL change, and a maturity multiplier from how long it has run
 * with no token. Every term comes from the snapshot's own figures. */
export function impliedValue(protocol: SnapshotProtocol, asOf: string, model: ModelConstants, fit?: FitContext): { implied: number; catMult: number; fittedMult: number; chainMult: number; growthPct: number; growthMult: number; maturityMult: number; odds: number; oddsMult: number; age: number | null } {
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const catMult = categoryMultiple(protocol.category);
  const fittedMult = fit === undefined
    ? catMult
    : (fit.multipleByCategory.get(catKey(protocol.category)) ?? fit.globalMultiple) * Math.exp(fit.sizeSlope * (Math.log(Math.max(1, protocol.tvl_usd)) - fit.medianLogTvl));
  const odds = fit === undefined ? 0.5 : tokenOdds(protocol, asOf, fit);
  const oddsMult = 0.75 + 0.5 * odds;
  const chainCount = Math.max(0, Math.min(protocol.chains.length - 1, 5));
  const chainMult = 1 + chainCount * 0.02;
  const base = protocol.tvl_usd * fittedMult;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult * chainMult * oddsMult));
  return { implied, catMult, fittedMult, chainMult, growthPct, growthMult, maturityMult, odds, oddsMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** The house watchlist rule's set-aside categories: wrapped, staked or bridged products of trading tokens. */
const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Whether a protocol is one the board may rank: pre-token and not a wrapped, staked, bridged,
 * exchange or versioned product of a token that already trades. Set-aside protocols are still
 * accounted in the ledger and shown with their reason, never ranked as pre-token. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !SET_ASIDE_CATEGORIES.has(p.category ?? '') && !VERSIONED.test(p.name) && !WRAPPED_WORD.test(p.name) && !EXCHANGE_PREFIX.test(p.name);
}

/** Why a pre-token protocol is set aside instead of ranked, in the watchlist rule's own terms. */
export function setAsideReason(p: SnapshotProtocol): string {
  if (SET_ASIDE_CATEGORIES.has(p.category ?? '')) return `${p.category} product of a token that already trades`;
  if (VERSIONED.test(p.name)) return 'versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked product';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product';
  return 'set aside by the watchlist rule';
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** The farm verdict: expected value per dollar of farm capital, from odds, implied value and cost. */
export function verdictFor(implied: number, odds: number, capital: number): 'farm-now' | 'watch' | 'skip' {
  const density = (odds * implied) / Math.max(1, capital);
  if (density >= 20000 && odds >= 0.12) return 'farm-now';
  if (odds < 0.09 || density < 1000) return 'skip';
  return 'watch';
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL, fit: FitContext = fitModel(snapshot)): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but the
  // board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // Full coverage: every rankable pre-token protocol in the snapshot joins the board, above and
  // below the floor alike; priced and set-aside protocols are counted in the ledger, never ranked.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, model, fit);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => {
    const verdict = verdictFor(s.implied, s.odds, capitalFor(s.p));
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token' as const,
      age_days: s.age,
      implied_value_usd: s.implied,
      model: {
        base_multiple: round4(fit.globalMultiple),
        category_multiplier: s.catMult,
        fitted_multiple: round8(s.fittedMult),
        chain_multiplier: round4(s.chainMult),
        growth_pct: s.growthPct,
        growth_multiplier: round4(s.growthMult),
        maturity_multiplier: round4(s.maturityMult),
        token_odds: round4(s.odds),
        odds_multiplier: round8(s.oddsMult),
        age_days: s.age,
      },
      verdict,
      peers: nearestPeers(s.p, fit),
      farm_steps: farmSteps(s.p, s.age, verdict, s.odds).map(stepText),
    };
  });
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
// Carried at 8dp so the dashboard's in-page recomputation reproduces
// implied_value_usd to the dollar instead of drifting on rounded terms.
const round8 = (n: number): number => Math.round(n * 1e8) / 1e8;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** One qualifying action a week, chosen by the protocol's category and chain. */
function weeklyActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp')) return `Each week, borrow a small amount against your ${p.name} deposit on ${chain}, then repay it.`;
  if (c.includes('dex') || c.includes('yield')) return `Each week, swap a small amount in ${p.name}'s main pool on ${chain} and re-add the liquidity.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Each week, open and close one small hedged trade on ${p.name} on ${chain}.`;
  if (c.includes('bridge')) return `Each week, bridge a small amount to ${chain} through ${p.name} and use it in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Each week, check your ${p.name} staking receipt on ${chain} and restake any rewards.`;
  if (c.includes('prediction')) return `Each week, place one small market position on ${p.name} on ${chain}.`;
  return `Make one qualifying action each week on ${p.name} on ${chain}, such as a deposit, a swap or a vote.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, verdict: 'farm-now' | 'watch' | 'skip' = 'watch', odds = 0.5): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const gasTotal = capital >= 150 ? 8 + 2 * Math.ceil(hold / 7) + 3 : 4 + 2 * Math.ceil(hold / 7) + 3;
  const verdictText = verdict === 'farm-now'
    ? `Verdict: farm now. Token odds ${Math.round(odds * 100)}% from priced peers; budget $${capital} of capital plus about $${gasTotal} of gas in total.`
    : verdict === 'watch'
      ? `Verdict: watch. Token odds ${Math.round(odds * 100)}% from priced peers; start with $${capital} only if you already use ${chain}, else wait for a points program.`
      : `Verdict: skip for now. Token odds ${Math.round(odds * 100)}% from priced peers are too low for $${capital} of capital; revisit only if TVL or growth rises.`;
  return [
    {
      text: verdictText,
      cost: `$${capital} of capital and about $${gasTotal} of gas over the whole plan`,
      time: '2 minutes to decide',
    },
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: weeklyActionFor(p, chain),
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
    {
      text: `Exit rule: unwind after ${hold} days if no points or token news appears, and never add capital to chase a falling TVL.`,
      cost: 'about $2 of gas to exit',
      time: '10 minutes',
    },
  ];
}

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow, isWatchlist: boolean): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    category_multiplier: row.model.category_multiplier,
    fitted_multiple: row.model.fitted_multiple,
    chain_multiplier: row.model.chain_multiplier,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    token_odds: row.model.token_odds,
    odds_multiplier: row.model.odds_multiplier,
    verdict: row.verdict,
    peers: row.peers,
    is_watchlist: isWatchlist,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const fit = fitModel(snapshot);
  const board = buildBoard(snapshot, model, fit);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const pricedCount = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    ledger: {
      scanned: snapshot.protocols.length,
      ranked: board.length,
      priced_set_aside: pricedCount,
      excluded_pre_token: snapshot.protocols.filter((p) => isPreToken(p) && !board.some((r) => r.slug === p.slug)).length,
      farm_now: board.filter((r) => r.verdict === 'farm-now').length,
      watch: board.filter((r) => r.verdict === 'watch').length,
      skip: board.filter((r) => r.verdict === 'skip').length,
    },
    fit: fit.report,
    rows: board.map((r) => radarRow(r, snapshot.watchlist.includes(r.slug))),
    live,
    set_aside: snapshot.protocols
      .filter((p) => isPreToken(p) && !board.some((r) => r.slug === p.slug))
      .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
      .map((p) => ({ name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p) })),
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
