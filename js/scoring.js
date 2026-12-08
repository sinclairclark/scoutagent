/* ScoutAgent — deterministic pool due-diligence scoring engine.
 * Pure, dependency-free. Browser: window.ScoutScore. Node: module.exports.
 * Fresh code for ScoutAgent (not derived from any other project).
 *
 * scorePool(input)
 *   input = {
 *     pool:      { address, name, dex, reserveUsd, volumeUsd24h, createdAt },
 *     tokenInfo: { mint_authority, freeze_authority, is_honeypot,
 *                  gt_score, developer_holding_percentage, holders } | null,
 *     candles:   [{ t, o, h, l, c, v }],  // ascending; t = unix seconds
 *                                         // (millisecond t > 1e11 is normalised)
 *     asOf:      optional reference time (unix seconds, ms, or ISO string)
 *   }
 *   returns { score, grade, steps, flags, metrics } — see README contract in
 *   the test file. No randomness, no wall clock unless input.asOf is absent
 *   AND there are no candles (then recency/age are "insufficient data").
 *
 * Weights (sum = 100):
 *   liquidity 18, volume_health 18, volume_consistency 12,
 *   price_stability 18, momentum 8, activity_age 12, token_checks 14.
 * Grade bands: A >= 80, B >= 65, C >= 50, D >= 35, F < 35.
 *
 * Behaviour window: price_stability, momentum and the candle-derived
 * volume_consistency step are computed over the most recent 168 candles
 * (7 days of hourly candles; fewer when less history exists), so a
 * market-wide move weeks ago does not dominate a pool-quality verdict.
 * Liquidity, age/activity and the 24h figures stay current / full-history.
 * metrics.windowCandles reports how many candles the window actually used.
 * metrics.priceChangeFull is kept as an informational full-history figure
 * only — it is no longer scored.
 *
 * volume_health bands (24h volume / reserve): a healthy turnover range of
 * roughly 0.1–3.0x scores best (peak 0.5–1.5x); high turnover on a deep
 * pool (up to 10x) is normal market activity and still scores mid-to-good;
 * near-dead turnover (< 0.02x) scores low, and extreme churn (> 10x) is
 * tapered and flagged as a wash/manipulation watch-out, not zeroed.
 */
(function (global) {
  "use strict";

  var WEIGHTS = {
    liquidity: 18,
    volume_health: 18,
    volume_consistency: 12,
    price_stability: 18,
    momentum: 8,
    activity_age: 12,
    token_checks: 14
  };

  function isNum(x) { return typeof x === "number" && isFinite(x); }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function round2(x) { return Math.round(x * 100) / 100; }
  function fmt(x, digits) {
    if (!isNum(x)) return "n/a";
    return x.toFixed(digits == null ? 2 : digits);
  }
  function fmtPct(frac, digits) { return fmt(frac * 100, digits == null ? 2 : digits) + "%"; }
  function fmtUsd(x) {
    if (!isNum(x)) return "n/a";
    return "$" + Math.round(x).toLocaleString("en-US");
  }

  // Normalise a timestamp to unix seconds. Numbers > 1e11 are treated as ms;
  // strings are parsed as ISO dates (or numeric strings).
  function toSeconds(v) {
    if (v == null) return null;
    if (typeof v === "number") {
      if (!isFinite(v)) return null;
      return v > 1e11 ? v / 1000 : v;
    }
    if (typeof v === "string") {
      var n = Number(v);
      if (v.trim() !== "" && isFinite(n)) return n > 1e11 ? n / 1000 : n;
      var d = Date.parse(v);
      return isNaN(d) ? null : d / 1000;
    }
    return null;
  }

  function median(values) {
    if (!values.length) return null;
    var s = values.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  // Population standard deviation (deterministic, hand-replicable).
  function popStd(values) {
    if (!values.length) return null;
    var mean = values.reduce(function (a, b) { return a + b; }, 0) / values.length;
    var varSum = values.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0);
    return Math.sqrt(varSum / values.length);
  }

  function statusFor(points, maxPoints, insufficient) {
    if (insufficient) return "warn";
    var r = maxPoints ? points / maxPoints : 0;
    if (r >= 0.7) return "pass";
    if (r >= 0.4) return "warn";
    return "fail";
  }

  function scorePool(input) {
    input = input || {};
    var pool = input.pool || {};
    var candles = Array.isArray(input.candles)
      ? input.candles.filter(function (c) { return c && isNum(c.t) && isNum(c.c); })
          .slice().sort(function (a, b) { return a.t - b.t; })
      : [];

    var reserveUsd = isNum(pool.reserveUsd) ? pool.reserveUsd : null;
    var volumeUsd24h = isNum(pool.volumeUsd24h) ? pool.volumeUsd24h : null;

    var n = candles.length;
    var volumes = candles.map(function (c) { return isNum(c.v) ? c.v : 0; });
    var closes = candles.map(function (c) { return c.c; });

    // Behaviour window: most recent 168 candles (7 days hourly), or all of
    // them when fewer exist. Behaviour/market steps use ONLY this window.
    var WINDOW = 168;
    var winCandles = candles.slice(-WINDOW);
    var w = winCandles.length;
    var winVolumes = winCandles.map(function (c) { return isNum(c.v) ? c.v : 0; });
    var winCloses = winCandles.map(function (c) { return c.c; });
    var windowLabel = "last " + w + " hourly candles";
    var firstT = n ? toSeconds(candles[0].t) : null;
    var lastT = n ? toSeconds(candles[n - 1].t) : null;
    var firstPrice = n ? closes[0] : null;
    var lastPrice = n ? closes[n - 1] : null;

    // ---- Shared metrics -------------------------------------------------
    var volumeReserveRatio =
      reserveUsd != null && reserveUsd > 0 && volumeUsd24h != null
        ? volumeUsd24h / reserveUsd : null;

    var zeroVolumeCandles = volumes.filter(function (v) { return !(v > 0); }).length;
    var zeroVolumeShare = n ? zeroVolumeCandles / n : null;
    var activeShare = n ? (n - zeroVolumeCandles) / n : null;

    // Volume-consistency figures are candle-derived, so they use the window.
    var medianVolume = w ? median(winVolumes) : null;
    var maxVolume = w ? Math.max.apply(null, winVolumes) : null;
    var spikeRatio =
      medianVolume != null && medianVolume > 0 && maxVolume != null
        ? maxVolume / medianVolume : null;

    // Log returns on positive closes within the window, population stdev.
    var logReturns = [];
    for (var i = 1; i < w; i++) {
      if (winCloses[i] > 0 && winCloses[i - 1] > 0) logReturns.push(Math.log(winCloses[i] / winCloses[i - 1]));
    }
    var realizedVolatility = logReturns.length ? popStd(logReturns) : null;

    // Max drawdown within the window: max over (peak so far -> later trough).
    var maxDrawdown = null;
    if (w >= 2) {
      var peak = winCloses[0], dd = 0;
      for (var j = 0; j < w; j++) {
        if (winCloses[j] > peak) peak = winCloses[j];
        if (peak > 0) dd = Math.max(dd, (peak - winCloses[j]) / peak);
      }
      maxDrawdown = dd;
    }

    // Full-history change: informational only, no longer scored.
    var priceChangeFull =
      firstPrice != null && firstPrice > 0 && lastPrice != null
        ? (lastPrice - firstPrice) / firstPrice : null;

    // Scored momentum change: first -> last close within the window.
    var windowFirstPrice = w ? winCloses[0] : null;
    var priceChangeWindow =
      w >= 2 && windowFirstPrice != null && windowFirstPrice > 0 && lastPrice != null
        ? (lastPrice - windowFirstPrice) / windowFirstPrice : null;

    // Last-24h change: close at/just before (lastT - 86400s) vs last close.
    var priceChange24h = null;
    if (n >= 2 && lastT != null && lastPrice != null) {
      var cutoff = lastT - 86400;
      var refIdx = -1;
      for (var k = 0; k < n; k++) {
        if (toSeconds(candles[k].t) <= cutoff) refIdx = k; else break;
      }
      var ref = refIdx >= 0 ? closes[refIdx] : closes[0]; // window < 24h: use first
      if (ref > 0) priceChange24h = (lastPrice - ref) / ref;
    }

    var createdSec = toSeconds(pool.createdAt);
    var ageDays = null;
    if (createdSec != null && lastT != null) ageDays = Math.max(0, (lastT - createdSec) / 86400);
    else if (firstT != null && lastT != null) ageDays = Math.max(0, (lastT - firstT) / 86400);

    // Recency: against input.asOf when supplied, otherwise against the last
    // candle itself (0h) so the function stays deterministic / wall-clock free.
    var asOfSec = toSeconds(input.asOf);
    var recencyHours = lastT != null ? Math.max(0, ((asOfSec != null ? asOfSec : lastT) - lastT) / 3600) : null;

    var flags = [];
    function flag(f) { if (flags.indexOf(f) === -1) flags.push(f); }

    var steps = [];

    // ---- 1. Liquidity depth (18) ---------------------------------------
    (function () {
      var max = WEIGHTS.liquidity, pts = 0, insufficient = reserveUsd == null;
      if (!insufficient) {
        if (reserveUsd >= 1e6) pts = 18;
        else if (reserveUsd >= 5e5) pts = 16;
        else if (reserveUsd >= 1e5) pts = 13;
        else if (reserveUsd >= 5e4) pts = 10;
        else if (reserveUsd >= 1e4) pts = 6;
        else if (reserveUsd >= 1e3) pts = 3;
        else pts = 0;
        if (reserveUsd < 1e4) flag("thin_liquidity");
      }
      steps.push({
        id: "liquidity", title: "Liquidity depth", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: reserveUsd is missing, so liquidity depth cannot be assessed"
          : "Reserve is " + fmtUsd(reserveUsd) + " (reserveUsd=" + fmt(reserveUsd, 2) + "), scoring " + pts + "/" + max + " on the liquidity tiers",
        evidence: { reserveUsd: reserveUsd }
      });
    })();

    // ---- 2. Volume health (18) ------------------------------------------
    (function () {
      var max = WEIGHTS.volume_health, pts = 0;
      var insufficient = volumeReserveRatio == null || n === 0;
      if (!insufficient) {
        var r = volumeReserveRatio, base;
        // Healthy turnover is roughly 0.1–3.0x reserve per 24h (peak
        // 0.5–1.5x). High turnover on a deep pool is normal activity, so
        // 3–10x still scores mid-to-good; < 0.02x is near-dead, and
        // > 10x is extreme churn (wash/manipulation watch-out, tapered
        // rather than zeroed).
        if (r <= 0) base = 0;
        else if (r < 0.02) base = 6;
        else if (r < 0.05) base = 10;
        else if (r < 0.1) base = 13;
        else if (r < 0.5) base = 17;
        else if (r < 1.5) base = 18;
        else if (r < 3) base = 17;
        else if (r < 5) base = 15;
        else if (r < 10) base = 14;
        else if (r < 20) base = 10;
        else if (r < 50) base = 7;
        else base = 4;
        pts = clamp(Math.round(base - zeroVolumeShare * 9), 0, max);
        if (r === 0) flag("no_24h_volume");
        if (r > 10) flag("extreme_turnover_churn_watchout");
        if (zeroVolumeShare > 0.5) flag("mostly_inactive_candles");
      }
      steps.push({
        id: "volume_health", title: "Volume health", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: 24h volume, reserve, or candles are missing, so volume health cannot be assessed"
          : "24h volume " + fmtUsd(volumeUsd24h) + " is " + fmt(volumeReserveRatio, 3) + "x the " + fmtUsd(reserveUsd) +
            " reserve (ratio=" + fmt(volumeReserveRatio, 4) + "; healthy turnover is roughly 0.1-3.0x, >10x is an extreme-churn watch-out) and " + fmtPct(zeroVolumeShare, 1) +
            " of " + n + " candles had zero volume (zeroVolumeShare=" + fmt(zeroVolumeShare, 4) + ")",
        evidence: { reserveUsd: reserveUsd, volumeUsd24h: volumeUsd24h, volumeReserveRatio: volumeReserveRatio, zeroVolumeShare: zeroVolumeShare, candleCount: n }
      });
    })();

    // ---- 3. Volume consistency / wash-trading watch-out (12) ------------
    (function () {
      var max = WEIGHTS.volume_consistency, pts = 0;
      var insufficient = spikeRatio == null;
      if (!insufficient) {
        var r = spikeRatio;
        if (r <= 1.5) pts = 12;
        else if (r <= 2) pts = 10;
        else if (r <= 3) pts = 8;
        else if (r <= 5) pts = 6;
        else if (r <= 10) pts = 3;
        else pts = 1;
        if (r > 5) flag("volume_spike_wash_trading_watchout");
      } else if (n > 0) flag("volume_spike_wash_trading_watchout");
      steps.push({
        id: "volume_consistency", title: "Volume consistency", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: median candle volume is " + fmt(medianVolume, 2) + " over the " + windowLabel + ", so no spike ratio can be computed"
          : "Over the " + windowLabel + ", the largest candle volume " + fmt(maxVolume, 2) + " is " + fmt(spikeRatio, 2) + "x the median candle volume " +
            fmt(medianVolume, 2) + " (maxMedianRatio=" + fmt(spikeRatio, 4) + "); " +
            (spikeRatio > 5 ? "that spike is a wash-trading watch-out" : "no extreme single-candle spike"),
        evidence: { maxCandleVolume: maxVolume, medianCandleVolume: medianVolume, maxMedianRatio: spikeRatio, candleCount: w, windowCandles: w, totalCandleCount: n }
      });
    })();

    // ---- 4. Price stability (18) ----------------------------------------
    (function () {
      var max = WEIGHTS.price_stability, pts = 0;
      var insufficient = realizedVolatility == null || maxDrawdown == null;
      if (!insufficient) {
        var v = realizedVolatility, volPts;
        if (v <= 0.01) volPts = 11; else if (v <= 0.02) volPts = 9;
        else if (v <= 0.05) volPts = 6; else if (v <= 0.10) volPts = 4;
        else if (v <= 0.20) volPts = 2; else volPts = 0;
        var d = maxDrawdown, ddPts;
        if (d <= 0.02) ddPts = 7; else if (d <= 0.05) ddPts = 5;
        else if (d <= 0.10) ddPts = 4; else if (d <= 0.20) ddPts = 2;
        else if (d <= 0.40) ddPts = 1; else ddPts = 0;
        pts = volPts + ddPts;
        if (v > 0.10) flag("high_volatility");
        if (d > 0.40) flag("severe_drawdown");
      }
      steps.push({
        id: "price_stability", title: "Price stability", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: only " + w + " usable candles in the " + windowLabel + ", so volatility and drawdown cannot be computed"
          : "Over the " + windowLabel + ", realized volatility is " + fmt(realizedVolatility, 4) + " per candle interval over " + logReturns.length +
            " log returns and max drawdown within that window is " + fmtPct(maxDrawdown, 2) + " (maxDrawdown=" + fmt(maxDrawdown, 4) + ")",
        evidence: { realizedVolatility: realizedVolatility, maxDrawdown: maxDrawdown, logReturnCount: logReturns.length, candleCount: w, windowCandles: w, totalCandleCount: n }
      });
    })();

    // ---- 5. Momentum (8) — extremes flagged, not rewarded ---------------
    (function () {
      var max = WEIGHTS.momentum, pts = 0;
      var insufficient = priceChangeWindow == null || priceChange24h == null;
      function changePts(change) {
        var a = Math.abs(change);
        if (a <= 0.05) return 4; if (a <= 0.10) return 3; if (a <= 0.20) return 2;
        if (a <= 0.50) return 1; return 0;
      }
      if (!insufficient) {
        pts = changePts(priceChange24h) + changePts(priceChangeWindow);
        if (Math.abs(priceChangeWindow) > 0.5) flag("extreme_price_move_window");
        if (Math.abs(priceChange24h) > 0.3) flag("extreme_price_move_24h");
      }
      steps.push({
        id: "momentum", title: "Momentum", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: only " + w + " usable candles in the " + windowLabel + ", so price change cannot be computed"
          : "Price moved " + fmtPct(priceChange24h, 2) + " in the last 24h (change24h=" + fmt(priceChange24h, 4) +
            ") and " + fmtPct(priceChangeWindow, 2) + " over the " + windowLabel + " (changeWindow=" + fmt(priceChangeWindow, 4) +
            ") from " + fmt(windowFirstPrice, 4) + " to " + fmt(lastPrice, 4) + "; extreme moves are penalised, not rewarded",
        evidence: { priceChange24h: priceChange24h, priceChangeWindow: priceChangeWindow, priceChangeFull: priceChangeFull, firstPrice: windowFirstPrice, lastPrice: lastPrice, windowCandles: w }
      });
    })();

    // ---- 6. Activity & age (12) ------------------------------------------
    (function () {
      var max = WEIGHTS.activity_age, pts = 0;
      var insufficient = n === 0 || ageDays == null;
      if (!insufficient) {
        var agePts;
        if (ageDays >= 180) agePts = 6; else if (ageDays >= 90) agePts = 5;
        else if (ageDays >= 30) agePts = 4; else if (ageDays >= 7) agePts = 2;
        else if (ageDays >= 1) agePts = 1; else agePts = 0;
        var actPts = activeShare >= 0.9 ? 3 : activeShare >= 0.7 ? 2 : activeShare >= 0.5 ? 2 : activeShare >= 0.3 ? 1 : 0;
        var recPts = recencyHours <= 2 ? 3 : recencyHours <= 12 ? 2 : recencyHours <= 48 ? 1 : 0;
        pts = agePts + actPts + recPts;
        if (ageDays < 7) flag("young_pool");
        if (recencyHours > 48) flag("stale_last_candle");
      }
      steps.push({
        id: "activity_age", title: "Activity & age", status: statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: no usable candles, so pool age and activity cannot be assessed"
          : "Pool age is " + fmt(ageDays, 2) + " days (ageDays=" + fmt(ageDays, 4) + "), " + fmtPct(activeShare, 1) +
            " of " + n + " candles were active (activeShare=" + fmt(activeShare, 4) +
            "), and the last candle is " + fmt(recencyHours, 2) + "h old (recencyHours=" + fmt(recencyHours, 4) + ")",
        evidence: { ageDays: ageDays, activeCandleShare: activeShare, recencyHours: recencyHours, candleCount: n, lastCandleT: n ? candles[n - 1].t : null, createdAt: pool.createdAt != null ? pool.createdAt : null }
      });
    })();

    // ---- 7. Token contract & control checks (14) -------------------------
    // Sub-points: mint_authority "no" 4 (active mint = major deduction),
    // freeze_authority "no" 2, gt_score up to 5 proportional to the 0-100
    // score, developer holding up to 3 (<=1% best, >10% = 0 + flag).
    // A honeypot flag zeroes the whole step. Fields that are missing or
    // "unknown" earn nothing and are named in the finding; if NO relevant
    // field is usable the step is "insufficient data" (warn), never invented.
    (function () {
      var max = WEIGHTS.token_checks, pts = 0;
      var ti = input.tokenInfo && typeof input.tokenInfo === "object" ? input.tokenInfo : null;

      function normStr(v) {
        return typeof v === "string" ? v.trim().toLowerCase() : null;
      }
      function normNum(v) {
        if (isNum(v)) return v;
        if (typeof v === "string" && v.trim() !== "" && isFinite(Number(v))) return Number(v);
        return null;
      }
      // Authority fields: only "yes"/"no" are usable answers.
      function authority(v) {
        var s = normStr(v);
        return s === "yes" || s === "no" ? s : null;
      }
      var mint = ti ? authority(ti.mint_authority) : null;
      var freeze = ti ? authority(ti.freeze_authority) : null;
      // Honeypot: "yes"/true = flagged, "no"/false = clear, else unknown.
      var honeypot = null;
      if (ti) {
        if (ti.is_honeypot === true || normStr(ti.is_honeypot) === "yes") honeypot = true;
        else if (ti.is_honeypot === false || normStr(ti.is_honeypot) === "no") honeypot = false;
      }
      var gtScore = ti ? normNum(ti.gt_score) : null;
      var devHolding = ti ? normNum(ti.developer_holding_percentage) : null;
      var holdersCount = null;
      if (ti && ti.holders != null) {
        holdersCount = isNum(ti.holders) ? ti.holders
          : (typeof ti.holders === "object" ? normNum(ti.holders.count) : normNum(ti.holders));
      }

      var known = [];
      if (mint != null) known.push("mint_authority");
      if (freeze != null) known.push("freeze_authority");
      if (honeypot != null) known.push("is_honeypot");
      if (gtScore != null) known.push("gt_score");
      if (devHolding != null) known.push("developer_holding_percentage");
      var insufficient = known.length === 0;

      var parts = [];
      if (!insufficient) {
        if (honeypot === true) {
          flag("honeypot_flag");
          pts = 0;
          parts.push("is_honeypot=" + JSON.stringify(ti.is_honeypot) + " flags this token as a honeypot, so the step fails with 0/" + max);
        } else {
          if (mint === "yes") { flag("mint_authority_active"); parts.push("mint_authority=\"yes\" means supply can still be inflated (major deduction, 0/4)"); }
          else if (mint === "no") { pts += 4; parts.push("mint_authority=\"no\" (4/4)"); }
          if (freeze === "yes") { flag("freeze_authority_active"); parts.push("freeze_authority=\"yes\" means holder balances can be frozen (deduction, 0/2)"); }
          else if (freeze === "no") { pts += 2; parts.push("freeze_authority=\"no\" (2/2)"); }
          if (gtScore != null) {
            var gtPts = Math.round(clamp(gtScore, 0, 100) / 100 * 5);
            pts += gtPts;
            parts.push("gt_score=" + fmt(gtScore, 2) + " contributes " + gtPts + "/5 proportionally");
          }
          if (devHolding != null) {
            var devPts = devHolding <= 1 ? 3 : devHolding <= 5 ? 2 : devHolding <= 10 ? 1 : 0;
            pts += devPts;
            if (devHolding > 10) flag("high_developer_holding");
            parts.push("developer_holding_percentage=" + fmt(devHolding, 2) + "% scores " + devPts + "/3" +
              (devHolding > 10 ? " (developer holds over 10% of supply)" : ""));
          }
          if (honeypot === false) parts.push("is_honeypot=" + JSON.stringify(ti.is_honeypot) + " (not flagged as a honeypot)");
          var missing = ["mint_authority", "freeze_authority", "is_honeypot", "gt_score", "developer_holding_percentage"]
            .filter(function (f) { return known.indexOf(f) === -1; });
          if (missing.length) parts.push("no usable data for " + missing.join(", ") + " (\"unknown\"/missing earns 0)");
        }
      }
      steps.push({
        id: "token_checks", title: "Token contract & control checks",
        status: honeypot === true ? "fail" : statusFor(pts, max, insufficient),
        points: pts, maxPoints: max,
        finding: insufficient
          ? "insufficient data: " + (ti == null
              ? "tokenInfo is missing, so mint/freeze authority, honeypot status, gt_score and developer holding cannot be assessed"
              : "mint_authority, freeze_authority, is_honeypot, gt_score and developer_holding_percentage are all missing or \"unknown\", so token control cannot be assessed")
          : parts.join("; "),
        evidence: {
          mintAuthority: ti ? (ti.mint_authority != null ? ti.mint_authority : null) : null,
          freezeAuthority: ti ? (ti.freeze_authority != null ? ti.freeze_authority : null) : null,
          isHoneypot: ti ? (ti.is_honeypot != null ? ti.is_honeypot : null) : null,
          gtScore: gtScore,
          developerHoldingPercentage: devHolding,
          holdersCount: holdersCount
        }
      });
    })();

    // ---- Totals ----------------------------------------------------------
    var score = steps.reduce(function (a, s) { return a + s.points; }, 0);
    score = clamp(Math.round(score), 0, 100);
    var grade = score >= 80 ? "A" : score >= 65 ? "B" : score >= 50 ? "C" : score >= 35 ? "D" : "F";

    // Confidence: share of steps that had enough data, scaled by candle count.
    var assessed = steps.filter(function (s) { return s.finding.indexOf("insufficient data") !== 0; }).length;
    var confidence = round2(clamp((assessed / steps.length) * (n >= 24 ? 1 : n >= 6 ? 0.8 : n >= 2 ? 0.6 : n === 1 ? 0.4 : 0.2), 0, 1));
    if (confidence < 0.6) flag("low_confidence_insufficient_data");
    if (!input.tokenInfo) flag("token_info_missing");

    var metrics = {
      reserveUsd: reserveUsd, volumeUsd24h: volumeUsd24h,
      volumeReserveRatio: volumeReserveRatio,
      zeroVolumeShare: zeroVolumeShare, activeCandleShare: activeShare,
      medianCandleVolume: medianVolume, maxCandleVolume: maxVolume,
      maxMedianVolumeRatio: spikeRatio,
      realizedVolatility: realizedVolatility, maxDrawdown: maxDrawdown,
      priceChange24h: priceChange24h, priceChangeFull: priceChangeFull,
      priceChangeWindow: priceChangeWindow, windowCandles: w,
      firstPrice: firstPrice, lastPrice: lastPrice,
      ageDays: ageDays, recencyHours: recencyHours,
      candleCount: n, confidence: confidence
    };

    return { score: score, grade: grade, steps: steps, flags: flags, metrics: metrics };
  }

  var api = { scorePool: scorePool, WEIGHTS: WEIGHTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.ScoutScore = api;
})(typeof window !== "undefined" ? window : globalThis);
