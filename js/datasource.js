/* ScoutAgent — data source unification.
 *
 * One interface for the rest of the app:
 *   ScoutData.listPools()          -> { pools, origin, capturedAt, notice }
 *   ScoutData.loadCase(address)    -> { input, origin, capturedAt, notice }
 * where `input` is exactly the scoring contract:
 *   { pool, tokenInfo, candles }
 *
 * Modes:
 *   snapshot — read data/snapshot.json (captured CoinGecko data shipped with
 *              the app). Works offline, no API key needed.
 *   live     — query CoinGecko through ScoutApi. ANY failure falls back to
 *              the snapshot copy of the same pool when one exists, and the
 *              returned `notice` explains what happened so the UI can show it.
 *
 * If snapshot.json itself cannot be fetched (e.g. the page was opened via
 * file://, where browsers block fetch of local files), a tiny built-in
 * sample case file is used so an investigation still runs end-to-end.
 */
(function () {
  "use strict";

  /* ---------------- built-in emergency sample ----------------
   * Deterministic, clearly-labelled SAMPLE data. Only used when the real
   * snapshot file is unreachable. Candles are synthesised from a seeded
   * walk so this file stays small. */
  function seededWalk(seed, points, startPrice, drift, vol) {
    var s = seed >>> 0;
    function rnd() {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    }
    var candles = [];
    var price = startPrice;
    var t0 = Math.floor(Date.now() / 1000) - points * 3600;
    for (var i = 0; i < points; i++) {
      var open = price;
      var change = (rnd() - 0.5 + drift) * vol * open;
      var close = Math.max(open + change, open * 0.5);
      var high = Math.max(open, close) * (1 + rnd() * vol * 0.4);
      var low = Math.min(open, close) * (1 - rnd() * vol * 0.4);
      var volume = 40000 + rnd() * 260000;
      candles.push({ t: t0 + i * 3600, o: open, h: high, l: low, c: close, v: volume });
      price = close;
    }
    return candles;
  }

  function daysAgoIso(days) {
    return new Date(Date.now() - days * 86400 * 1000).toISOString();
  }

  var FALLBACK_SNAPSHOT = {
    capturedAt: null,
    source: "Built-in sample (offline fallback — not live CoinGecko data)",
    network: "solana",
    isBuiltInSample: true,
    pools: [
      {
        address: "SAMPLEpool1111111111111111111111111111111111",
        name: "SAMPSOL / USDC",
        dex: "sample-dex",
        baseToken: { address: "SAMPLEtoken111111111111111111111111111111111", symbol: "SAMPSOL", name: "SampleSol" },
        quoteToken: { address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin" },
        reserveUsd: 842150.42,
        volumeUsd24h: 391204.77,
        createdAt: daysAgoIso(96),
        tokenInfo: { name: "SampleSol", symbol: "SAMPSOL", gt_score: 61.4 },
        candles: seededWalk(1234567, 168, 0.148, 0.004, 0.055)
      },
      {
        address: "SAMPLEpool2222222222222222222222222222222222",
        name: "NEWCOIN / SOL",
        dex: "sample-dex",
        baseToken: { address: "SAMPLEtoken222222222222222222222222222222222", symbol: "NEWCOIN", name: "NewCoin" },
        quoteToken: { address: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Wrapped SOL" },
        reserveUsd: 23140.9,
        volumeUsd24h: 512880.13,
        createdAt: daysAgoIso(2),
        tokenInfo: { name: "NewCoin", symbol: "NEWCOIN", gt_score: 18.2 },
        candles: seededWalk(987654, 44, 0.0039, -0.01, 0.16)
      }
    ]
  };

  /* Snapshot entries are FLAT pool dossiers:
   *   { address, name, dex, baseToken:{address,symbol,name}, quoteToken:{…},
   *     reserveUsd, volumeUsd24h, createdAt, tokenInfo, candles }
   * The scoring contract wants { pool:{…}, tokenInfo, candles } — adapt here. */
  function entryToInput(entry) {
    return {
      pool: {
        address: entry.address,
        name: entry.name,
        dex: entry.dex,
        reserveUsd: entry.reserveUsd,
        volumeUsd24h: entry.volumeUsd24h,
        createdAt: entry.createdAt,
        baseTokenAddress: entry.baseToken ? entry.baseToken.address : null,
        quoteTokenAddress: entry.quoteToken ? entry.quoteToken.address : null
      },
      tokenInfo: entry.tokenInfo || null,
      candles: entry.candles || []
    };
  }

  /* ---------------- snapshot loading ---------------- */

  var snapshotPromise = null;

  function loadSnapshot() {
    if (snapshotPromise) return snapshotPromise;
    snapshotPromise = fetch(window.ScoutConfig.snapshotPath, { cache: "no-cache" })
      .then(function (res) {
        if (!res.ok) throw new Error("snapshot HTTP " + res.status);
        return res.json();
      })
      .then(function (json) {
        if (!json || !Array.isArray(json.pools)) {
          throw new Error("snapshot file is malformed");
        }
        return json;
      })
      .catch(function () {
        // file:// or missing file: serve the built-in sample instead of dying.
        var copy = JSON.parse(JSON.stringify(FALLBACK_SNAPSHOT));
        copy.notice =
          "Could not load data/snapshot.json (this happens when the page is opened via file:// — browsers block local file fetches). " +
          "Showing ScoutAgent's built-in sample case file instead. Serve the folder over http (e.g. python3 -m http.server) to use the real snapshot.";
        return copy;
      });
    return snapshotPromise;
  }

  function findInSnapshot(snapshot, address) {
    for (var i = 0; i < snapshot.pools.length; i++) {
      var entry = snapshot.pools[i];
      if (entry && entry.address === address) return entry;
    }
    return null;
  }

  function snapshotCase(entry, snapshot, extraNotice) {
    var notices = [];
    if (snapshot.notice) notices.push(snapshot.notice);
    if (extraNotice) notices.push(extraNotice);
    return {
      input: entryToInput(entry),
      origin: snapshot.isBuiltInSample ? "sample" : "snapshot",
      capturedAt: snapshot.capturedAt || null,
      notice: notices.join(" ") || null
    };
  }

  /* ---------------- public interface ---------------- */

  window.ScoutData = {
    listPools: function () {
      var mode = window.ScoutStore.getMode();
      return loadSnapshot().then(function (snapshot) {
        var pools = snapshot.pools.slice();
        var notice = snapshot.notice || null;
        if (mode === "live" && !window.ScoutStore.hasKey()) {
          notice = (notice ? notice + " " : "") +
            "Live mode needs a CoinGecko API key — open Settings to add one. Until then the pool list comes from the snapshot.";
        }
        return {
          pools: pools,
          origin: snapshot.isBuiltInSample ? "sample" : "snapshot",
          capturedAt: snapshot.capturedAt || null,
          notice: notice
        };
      });
    },

    loadCase: function (address) {
      var mode = window.ScoutStore.getMode();
      if (mode !== "live") {
        return loadSnapshot().then(function (snapshot) {
          var entry = findInSnapshot(snapshot, address);
          if (!entry) throw new Error("That pool is not in the snapshot case file.");
          return snapshotCase(entry, snapshot, null);
        });
      }

      // Live mode: pool -> candles -> token info, in that order.
      var live = window.ScoutApi.getPool(address).then(function (pool) {
        return window.ScoutApi.getPoolOhlcv(address).then(function (candles) {
          return window.ScoutApi.getTokenInfo(pool.baseTokenAddress).then(function (tokenInfo) {
            return {
              input: { pool: pool, tokenInfo: tokenInfo, candles: candles },
              origin: "live",
              capturedAt: new Date().toISOString(),
              notice: null
            };
          });
        });
      });

      return live.catch(function (err) {
        return loadSnapshot().then(function (snapshot) {
          var entry = findInSnapshot(snapshot, address);
          if (entry) {
            return snapshotCase(
              entry,
              snapshot,
              "Live lookup failed (" + err.message + ") — fell back to the snapshot copy of this pool."
            );
          }
          throw new Error(
            "Live lookup failed (" + err.message + ") and this pool is not in the snapshot, so there is nothing to fall back to."
          );
        });
      });
    },

    _fallbackSnapshot: FALLBACK_SNAPSHOT,
    _loadSnapshot: loadSnapshot
  };
})();
