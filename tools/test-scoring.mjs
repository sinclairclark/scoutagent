/* ScoutAgent — hand-computed tests for js/scoring.js. Run: node tools/test-scoring.mjs
 * Expectations below are computed by hand from the synthetic inputs (the
 * arithmetic is written out in comments / literal formulas), not copied from
 * the engine's output.
 */
import assert from "node:assert";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { scorePool, WEIGHTS } = require("../js/scoring.js");

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("PASS  " + name); }
  catch (e) { failed++; console.log("FAIL  " + name + "\n      " + e.message); }
}
const approx = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
const H = 3600, DAY = 86400, T0 = 1700000000; // fixed base time (unix seconds)
const iso = (sec) => new Date(sec * 1000).toISOString();
const hourly = (closes, volumes, start = T0) =>
  closes.map((c, i) => ({ t: start + i * H, o: c, h: c, l: c, c, v: volumes[i] }));

// --- Fixture 1: deep, liquid, calm pool -----------------------------------
// 48 hourly candles, price pinned at 100, volume pinned at 1000.
// By hand: every log return = ln(100/100) = 0  -> volatility 0, drawdown 0.
// volume/reserve = 200000/2000000 = 0.1. zero-volume share = 0/48 = 0.
// max/median volume = 1000/1000 = 1. price changes = 0.
// Age: created 200 days before T0, last candle at T0+47h -> 200 + 47/24 = 201.9583 days.
// Only 48 candles exist, so the behaviour window is all 48 of them.
// Points by hand (7 steps, weights 18/18/12/18/8/12/14): liquidity 18 (>= $1M tier)
//   volume_health: ratio 0.1 is in the healthy [0.1,0.5) band -> base 17, minus 0*9 -> 17
//   consistency 12 (ratio 1 <= 1.5), stability 11+7 = 18 (vol 0, dd 0)
//   momentum 4+4 = 8 (24h change 0 and window change 0), activity 6+3+3 = 12 (>=180d, 100% active, 0h old)
//   token_checks: mint "no" 4 + freeze "no" 2 + gt_score 100 -> 5 + dev holding 0% -> 3 = 14
//   TOTAL = 18+17+12+18+8+12+14 = 99 -> grade A.
const calmInput = {
  pool: { address: "CalmPool111", name: "CALM/SOL", dex: "raydium", reserveUsd: 2000000, volumeUsd24h: 200000, createdAt: iso(T0 - 200 * DAY) },
  tokenInfo: { symbol: "CALM", mint_authority: "no", freeze_authority: "no", is_honeypot: "no", gt_score: 100, developer_holding_percentage: 0 },
  candles: hourly(Array(48).fill(100), Array(48).fill(1000)),
};
const calm = scorePool(calmInput);

test("calm: hand-computed metrics match", () => {
  assert.ok(approx(calm.metrics.realizedVolatility, 0));
  assert.ok(approx(calm.metrics.maxDrawdown, 0));
  assert.ok(approx(calm.metrics.volumeReserveRatio, 0.1));
  assert.ok(approx(calm.metrics.zeroVolumeShare, 0));
  assert.ok(approx(calm.metrics.maxMedianVolumeRatio, 1));
  assert.ok(approx(calm.metrics.priceChangeFull, 0));
  assert.ok(approx(calm.metrics.priceChangeWindow, 0));
  assert.equal(calm.metrics.windowCandles, 48); // fewer than 168 exist -> use what's there
  assert.ok(approx(calm.metrics.priceChange24h, 0));
  assert.ok(approx(calm.metrics.ageDays, 200 + 47 / 24, 1e-9));
  assert.equal(calm.metrics.candleCount, 48);
});
test("calm: hand-computed score 99 and grade A", () => {
  assert.equal(calm.score, 99);
  assert.equal(calm.grade, "A");
  assert.deepEqual(calm.steps.map((s) => s.points), [18, 17, 12, 18, 8, 12, 14]);
  assert.ok(calm.steps.every((s) => s.status === "pass"));
});

// --- Fixture 2: volatility & drawdown by hand ------------------------------
// Closes [100, 120, 90, 110].
// Log returns: ln(120/100)=ln(1.2), ln(90/120)=ln(0.75), ln(110/90)=ln(1.2222...)
// Population stdev of those three values (formula written out here):
// Drawdown: running peak 120, later trough 90 -> (120-90)/120 = 0.25 exactly.
// Full change: (110-100)/100 = 0.10. Window is 3h (<24h) so 24h change = full = 0.10.
const r = [Math.log(1.2), Math.log(0.75), Math.log(110 / 90)];
const mean = (r[0] + r[1] + r[2]) / 3;
const expectedVol = Math.sqrt(((r[0] - mean) ** 2 + (r[1] - mean) ** 2 + (r[2] - mean) ** 2) / 3);
const volPool = scorePool({
  pool: { address: "VolPool222", name: "VOL/SOL", dex: "orca", reserveUsd: 200000, volumeUsd24h: 20000, createdAt: iso(T0 - 40 * DAY) },
  tokenInfo: { symbol: "VOL" },
  candles: hourly([100, 120, 90, 110], [100, 100, 100, 100]),
});
test("volatility/drawdown: hand-computed metrics match", () => {
  assert.ok(approx(volPool.metrics.realizedVolatility, expectedVol, 1e-12),
    `vol ${volPool.metrics.realizedVolatility} != ${expectedVol}`);
  assert.ok(approx(volPool.metrics.maxDrawdown, 0.25, 1e-12));
  assert.ok(approx(volPool.metrics.priceChangeFull, 0.10, 1e-12));
  assert.ok(approx(volPool.metrics.priceChangeWindow, 0.10, 1e-12)); // window = all 4 candles
  assert.equal(volPool.metrics.windowCandles, 4);
  assert.ok(approx(volPool.metrics.priceChange24h, 0.10, 1e-12));
});

// --- Fixture 3: volume ratios by hand --------------------------------------
// Volumes [0, 0, 10, 10]: zero share = 2/4 = 0.5; sorted median = (0+10)/2 = 5;
// max = 10 -> spike ratio = 10/5 = 2. Reserve ratio = 30000/10000 = 3.
const volRatio = scorePool({
  pool: { address: "RatioPool333", name: "R/SOL", dex: "orca", reserveUsd: 10000, volumeUsd24h: 30000, createdAt: iso(T0 - 10 * DAY) },
  tokenInfo: null,
  candles: hourly([10, 10, 10, 10], [0, 0, 10, 10]),
});
test("volume: hand-computed zero share, median, spike ratio, reserve ratio", () => {
  assert.ok(approx(volRatio.metrics.zeroVolumeShare, 0.5));
  assert.ok(approx(volRatio.metrics.medianCandleVolume, 5));
  assert.ok(approx(volRatio.metrics.maxMedianVolumeRatio, 2));
  assert.ok(approx(volRatio.metrics.volumeReserveRatio, 3));
  assert.ok(volRatio.flags.includes("token_info_missing")); // tokenInfo was null
});

// --- Fixture 4: grade ordering — calm beats thin & spiky --------------------
// Spiky: $2k reserve, prices alternating 100/150/75, 47 candles of volume 10
// plus one 10000-volume candle (spike ratio 10000/10 = 1000).
const spikyCandles = hourly(
  Array.from({ length: 48 }, (_, i) => [100, 150, 75][i % 3]),
  Array.from({ length: 48 }, (_, i) => (i === 20 ? 10000 : 10))
);
const spiky = scorePool({
  pool: { address: "SpikyPool444", name: "SPK/SOL", dex: "raydium", reserveUsd: 2000, volumeUsd24h: 20000, createdAt: iso(T0 - 2 * DAY) },
  tokenInfo: { symbol: "SPK" },
  candles: spikyCandles,
});
test("ordering: deep liquid calm pool scores and grades above thin spiky pool", () => {
  assert.ok(calm.score > spiky.score, `${calm.score} !> ${spiky.score}`);
  assert.equal(calm.grade, "A");
  assert.ok(["D", "F"].includes(spiky.grade), `spiky grade ${spiky.grade}`);
  assert.ok(spiky.flags.includes("thin_liquidity"));
  assert.ok(spiky.flags.includes("volume_spike_wash_trading_watchout"));
  assert.ok(approx(spiky.metrics.maxMedianVolumeRatio, 1000));
  // drawdown by hand: peak 150 -> trough 75 = (150-75)/150 = 0.5
  assert.ok(approx(spiky.metrics.maxDrawdown, 0.5));
});

// --- Fixture 5: extreme momentum is flagged, not rewarded -------------------
// Price 100 -> 300 in 2 candles: full & 24h change = +200% -> 0 momentum points.
const moon = scorePool({
  pool: { address: "MoonPool555", name: "MOON/SOL", dex: "orca", reserveUsd: 500000, volumeUsd24h: 50000, createdAt: iso(T0 - 100 * DAY) },
  tokenInfo: { symbol: "MOON" },
  candles: hourly([100, 300], [500, 500]),
});
test("momentum: +200% move earns 0 momentum points and is flagged", () => {
  const step = moon.steps.find((s) => s.id === "momentum");
  assert.equal(step.points, 0);
  assert.ok(moon.flags.includes("extreme_price_move_window"));
  assert.ok(approx(moon.metrics.priceChangeWindow, 2.0));
  assert.ok(approx(moon.metrics.priceChangeFull, 2.0));
});

// --- Fixture 5b: volume_health turnover bands by hand ------------------------
// Band table (24h volume / reserve -> base points, before the zero-volume
// deduction; these pools have zeroVolumeShare 0, so step points = base):
//   0 -> 0, (0,0.02) -> 6, [0.02,0.05) -> 10, [0.05,0.1) -> 13,
//   [0.1,0.5) -> 17, [0.5,1.5) -> 18, [1.5,3) -> 17, [3,5) -> 15,
//   [5,10) -> 14, [10,20) -> 10, [20,50) -> 7, >= 50 -> 4.
// Reserve is pinned at $1,000,000, so ratio = volumeUsd24h / 1e6.
const vhStep = (volumeUsd24h) => scorePool({
  pool: { address: "BandPool", name: "B/SOL", dex: "orca", reserveUsd: 1000000, volumeUsd24h, createdAt: iso(T0 - 100 * DAY) },
  tokenInfo: { symbol: "B" },
  candles: hourly([100, 100], [1000, 1000]),
});
test("volume_health: hand-computed turnover bands, incl. deep-pool and churn ranges", () => {
  const vh = (v) => vhStep(v).steps.find((s) => s.id === "volume_health");
  assert.equal(vh(0).points, 0);          // ratio 0
  assert.equal(vh(10000).points, 6);      // ratio 0.01, near-dead
  assert.equal(vh(70000).points, 13);     // ratio 0.07
  assert.equal(vh(300000).points, 17);    // ratio 0.3, healthy
  assert.equal(vh(1000000).points, 18);   // ratio 1.0, peak band
  assert.equal(vh(2000000).points, 17);   // ratio 2.0, healthy
  assert.equal(vh(4000000).points, 15);   // ratio 4.0, busy but normal
  assert.equal(vh(6000000).points, 14);   // ratio 6.0, deep-pool turnover: mid-to-good, NOT worst band
  assert.equal(vh(15000000).points, 10);  // ratio 15, extreme churn: tapered, not zeroed
  assert.equal(vh(100000000).points, 4);  // ratio 100, extreme churn
  assert.ok(vhStep(15000000).flags.includes("extreme_turnover_churn_watchout"));
  assert.ok(vhStep(100000000).flags.includes("extreme_turnover_churn_watchout"));
  assert.ok(!vhStep(6000000).flags.includes("extreme_turnover_churn_watchout"));
});

// --- Fixture 5c: regression — old crash must not drag the 7-day verdict ------
// 889 hourly candles: price flat at 200 for the first 169 candles, crashes to
// 100 at candle index 169 (719h = ~30 days before the last candle) and stays
// flat at 100. Volume flat at 1000 throughout. The behaviour window is the
// last 168 candles (indices 721..888), which are all flat at 100, so by hand:
//   window log returns all ln(100/100) = 0 -> volatility 0, drawdown 0
//   stability = 11 (vol) + 7 (dd) = 18; window change = 0 and 24h change = 0
//   -> momentum 4+4 = 8. Full-history change = (100-200)/200 = -0.5 is
//   reported in metrics but NOT scored.
// Other steps by hand: liquidity 18 ($2M), volume_health 17 (ratio 0.1,
// zero-share 0), consistency 12 (spike ratio 1), activity 12 (age > 180d,
// 100% active, 0h old), token_checks 14 (same tokenInfo as the calm pool).
// TOTAL = 18+17+12+18+8+12+14 = 99 -> grade A, identical to the calm pool:
// the ~30-day-old crash is invisible to the windowed verdict.
const crashCandles = hourly(
  Array.from({ length: 889 }, (_, i) => (i < 169 ? 200 : 100)),
  Array(889).fill(1000)
);
const crashed = scorePool({
  pool: { address: "CrashPool777", name: "CRASH/SOL", dex: "raydium", reserveUsd: 2000000, volumeUsd24h: 200000, createdAt: iso(T0 - 200 * DAY) },
  tokenInfo: calmInput.tokenInfo,
  candles: crashCandles,
});
test("regression: crash ~30 days ago is outside the window — stability/momentum use last 168 candles only", () => {
  assert.equal(crashed.metrics.windowCandles, 168);
  assert.equal(crashed.metrics.candleCount, 889);
  assert.ok(approx(crashed.metrics.realizedVolatility, 0));
  assert.ok(approx(crashed.metrics.maxDrawdown, 0)); // window drawdown, not the full-history 50%
  assert.ok(approx(crashed.metrics.priceChangeWindow, 0));
  assert.ok(approx(crashed.metrics.priceChangeFull, -0.5)); // informational only
  assert.equal(crashed.steps.find((s) => s.id === "price_stability").points, 18);
  assert.equal(crashed.steps.find((s) => s.id === "momentum").points, 8);
  assert.ok(!crashed.flags.includes("severe_drawdown"));
  assert.ok(!crashed.flags.includes("high_volatility"));
  assert.ok(!crashed.flags.includes("extreme_price_move_window"));
  assert.equal(crashed.score, 99);
  assert.equal(crashed.grade, "A");
});

// --- Fixture 6: missing data is honest, not invented -------------------------
const empty = scorePool({ pool: {}, tokenInfo: null, candles: [] });
test("missing data: no throw, all steps warn 'insufficient data', score 0 / grade F", () => {
  assert.equal(empty.score, 0);
  assert.equal(empty.grade, "F");
  assert.equal(empty.metrics.candleCount, 0);
  assert.equal(empty.metrics.realizedVolatility, null);
  assert.equal(empty.metrics.volumeReserveRatio, null);
  assert.ok(empty.steps.every((s) => s.status === "warn" && s.finding.startsWith("insufficient data")));
  assert.ok(empty.flags.includes("low_confidence_insufficient_data"));
  assert.ok(empty.metrics.confidence < 0.6);
});
test("short data: a single candle cannot support stability/momentum verdicts", () => {
  const one = scorePool({
    pool: { address: "OnePool666", name: "ONE/SOL", dex: "orca", reserveUsd: 100000, volumeUsd24h: 5000, createdAt: iso(T0 - 30 * DAY) },
    tokenInfo: { symbol: "ONE" },
    candles: hourly([42], [100]),
  });
  for (const id of ["price_stability", "momentum"]) {
    const s = one.steps.find((x) => x.id === id);
    assert.equal(s.status, "warn"); assert.ok(s.finding.startsWith("insufficient data"));
  }
  assert.ok(one.score < calm.score);
});

// --- Fixture 7: token_checks -------------------------------------------------
// Token sub-points by hand: mint "no" 4, freeze "no" 2,
// gt_score 80 -> round(80/100*5) = 4, dev holding 0% -> 3. Clean total = 13/14.
const tokenBase = { mint_authority: "no", freeze_authority: "no", is_honeypot: "no", gt_score: 80, developer_holding_percentage: 0 };
const withToken = (tokenInfo) => scorePool({ pool: calmInput.pool, tokenInfo, candles: calmInput.candles });
const tokenStep = (res) => res.steps.find((s) => s.id === "token_checks");
test("token_checks: active mint authority scores strictly lower and is flagged", () => {
  const clean = withToken({ ...tokenBase });
  const minty = withToken({ ...tokenBase, mint_authority: "yes" });
  assert.equal(tokenStep(clean).points, 13); // 4+2+4+3
  assert.equal(tokenStep(minty).points, 9);  // 0+2+4+3 (major 4-point deduction)
  assert.ok(minty.score < clean.score);
  assert.equal(clean.score - minty.score, 4);
  assert.ok(minty.flags.includes("mint_authority_active"));
  assert.ok(!clean.flags.includes("mint_authority_active"));
  assert.equal(tokenStep(minty).evidence.mintAuthority, "yes");
});
test("token_checks: honeypot flag fails the step outright", () => {
  for (const hp of ["yes", true]) {
    const res = withToken({ ...tokenBase, is_honeypot: hp });
    assert.equal(tokenStep(res).points, 0);
    assert.equal(tokenStep(res).status, "fail");
    assert.ok(res.flags.includes("honeypot_flag"));
  }
});
test("token_checks: freeze authority and >10% developer holding are deducted and flagged", () => {
  const res = withToken({ ...tokenBase, freeze_authority: "yes", developer_holding_percentage: 25 });
  assert.equal(tokenStep(res).points, 8); // mint 4 + freeze 0 + gt 4 + dev 0
  assert.ok(res.flags.includes("freeze_authority_active"));
  assert.ok(res.flags.includes("high_developer_holding"));
});
test("token_checks: missing or all-unknown tokenInfo warns 'insufficient data', invents nothing", () => {
  const missing = withToken(null);
  assert.equal(tokenStep(missing).status, "warn");
  assert.equal(tokenStep(missing).points, 0);
  assert.ok(tokenStep(missing).finding.startsWith("insufficient data"));
  assert.ok(missing.flags.includes("token_info_missing"));
  const unknown = withToken({ mint_authority: "unknown", freeze_authority: "unknown", is_honeypot: "unknown" });
  assert.equal(tokenStep(unknown).status, "warn");
  assert.equal(tokenStep(unknown).points, 0);
  assert.ok(tokenStep(unknown).finding.startsWith("insufficient data"));
});

// --- Contract / structure ----------------------------------------------------
test("contract: weights sum to 100, 7 steps, points within bounds, findings cite numbers", () => {
  assert.equal(Object.values(WEIGHTS).reduce((a, b) => a + b, 0), 100);
  assert.equal(calm.steps.length, 7);
  assert.equal(calm.steps.reduce((a, s) => a + s.maxPoints, 0), 100);
  for (const s of calm.steps) {
    assert.ok(s.points >= 0 && s.points <= s.maxPoints);
    assert.ok(["pass", "warn", "fail"].includes(s.status));
    assert.ok(/\d/.test(s.finding), `finding for ${s.id} cites no number: ${s.finding}`);
    assert.equal(typeof s.evidence, "object");
  }
  assert.ok(Number.isInteger(calm.score) && calm.score >= 0 && calm.score <= 100);
  assert.ok(["A", "B", "C", "D", "F"].includes(calm.grade));
});
test("grade bands: A>=80, B>=65, C>=50, D>=35, F<35 are consistent with scores", () => {
  for (const res of [calm, spiky, moon, volPool, volRatio, empty]) {
    const expected = res.score >= 80 ? "A" : res.score >= 65 ? "B" : res.score >= 50 ? "C" : res.score >= 35 ? "D" : "F";
    assert.equal(res.grade, expected);
  }
});
test("determinism: same input twice -> identical output", () => {
  assert.equal(JSON.stringify(scorePool(calmInput)), JSON.stringify(scorePool(calmInput)));
  assert.equal(JSON.stringify(scorePool(calmInput)), JSON.stringify(calm));
});

console.log(`\n${passed} passed / ${failed} failed`);
process.exit(failed ? 1 : 0);
