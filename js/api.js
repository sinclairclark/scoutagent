/* ScoutAgent — CoinGecko onchain API client (Solana).
 *
 * Endpoint set (CoinGecko Onchain / GeckoTerminal-compatible surface):
 *   GET /ping
 *   GET /onchain/networks/solana/pools/{pool_address}
 *   GET /onchain/networks/solana/pools/{pool_address}/ohlcv/hour?aggregate=1&limit=100&before_timestamp=…
 *   GET /onchain/networks/solana/tokens/{token_address}/info
 *   GET /onchain/search?query=…            (discovery)
 *   GET /onchain/networks/solana/pools/multi/{addresses}  (megafilter-style batch)
 *
 * Responses are normalised into ScoutAgent's internal shapes:
 *   pool:     { address, name, dex, reserveUsd, volumeUsd24h, createdAt,
 *               baseTokenAddress, quoteTokenAddress }
 *   candles:  [{ t, o, h, l, c, v }]  (t = unix seconds, ascending)
 *   tokenInfo:{ address, name, symbol, decimals, totalSupply, fdvUsd,
 *               marketCapUsd, imageUrl, gtScore, description }
 *
 * A 60-second in-memory cache sits in front of every GET. All failures are
 * thrown as Error objects with a human-readable message; callers decide how
 * to degrade (datasource.js falls back to the snapshot).
 */
(function () {
  "use strict";

  var CFG = window.ScoutConfig.api;
  var cache = {}; // url -> { at, data }

  function baseAndHeaders() {
    var flavour = window.ScoutStore.getApiFlavour();
    var key = window.ScoutStore.getApiKey();
    var headers = { Accept: "application/json" };
    if (flavour === "pro") {
      if (key) headers["x-cg-pro-api-key"] = key;
      return { base: CFG.proBase, headers: headers };
    }
    if (key) headers["x-cg-demo-api-key"] = key;
    return { base: CFG.demoBase, headers: headers };
  }

  function friendlyHttpError(status, bodyText) {
    if (status === 401 || status === 403) {
      return "CoinGecko rejected the API key (HTTP " + status + "). Check the key and its Pro/Demo flavour in Settings.";
    }
    if (status === 429) {
      return "CoinGecko rate limit hit (HTTP 429). Wait a minute, or keep working from the snapshot.";
    }
    if (status === 404) {
      return "CoinGecko has no record for that address on Solana (HTTP 404).";
    }
    var detail = "";
    try {
      var parsed = JSON.parse(bodyText || "{}");
      detail = (parsed.error && (parsed.error.message || parsed.error)) || parsed.status || "";
    } catch (e) { /* keep detail empty */ }
    return "CoinGecko request failed (HTTP " + status + ")" + (detail ? ": " + detail : "") + ".";
  }

  function get(path, params) {
    var bh = baseAndHeaders();
    var url = bh.base + path;
    if (params) {
      var qs = Object.keys(params)
        .filter(function (k) { return params[k] !== undefined && params[k] !== null && params[k] !== ""; })
        .map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); })
        .join("&");
      if (qs) url += "?" + qs;
    }

    var hit = cache[url];
    if (hit && Date.now() - hit.at < CFG.cacheTtlMs) {
      return Promise.resolve(hit.data);
    }

    return fetch(url, { headers: bh.headers }).then(function (res) {
      return res.text().then(function (text) {
        if (!res.ok) throw new Error(friendlyHttpError(res.status, text));
        var data;
        try {
          data = JSON.parse(text);
        } catch (e) {
          throw new Error("CoinGecko returned a response ScoutAgent could not parse.");
        }
        cache[url] = { at: Date.now(), data: data };
        return data;
      });
    }).catch(function (err) {
      if (err instanceof TypeError) {
        throw new Error("Could not reach CoinGecko (network error or CORS block). Check your connection.");
      }
      throw err;
    });
  }

  function num(v) {
    var n = typeof v === "string" ? parseFloat(v) : v;
    return typeof n === "number" && isFinite(n) ? n : null;
  }

  function normalisePool(raw) {
    if (!raw) return null;
    var a = raw.attributes || raw;
    var rel = raw.relationships || {};
    function relId(group) {
      return rel[group] && rel[group].data ? rel[group].data.id : null;
    }
    return {
      address: a.address || raw.id || null,
      name: a.name || "Unknown pool",
      dex: (rel.dex && rel.dex.data && rel.dex.data.id) || a.dex_id || null,
      reserveUsd: num(a.reserve_in_usd),
      volumeUsd24h: num(a.volume_usd && a.volume_usd.h24),
      createdAt: a.pool_created_at || a.created_at || null,
      baseTokenAddress: relId("base_token"),
      quoteTokenAddress: relId("quote_token"),
      baseTokenPriceUsd: num(a.base_token_price_usd),
      transactions24h: a.transactions && a.transactions.h24
        ? (num(a.transactions.h24.buys) || 0) + (num(a.transactions.h24.sells) || 0)
        : null
    };
  }

  function normaliseTokenInfo(raw) {
    if (!raw) return null;
    var a = raw.attributes || raw;
    return {
      address: a.address || raw.id || null,
      name: a.name || null,
      symbol: a.symbol || null,
      decimals: typeof a.decimals === "number" ? a.decimals : null,
      totalSupply: num(a.total_supply),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      imageUrl: a.image_url || null,
      gtScore: num(a.gt_score),
      description: a.description || null
    };
  }

  function normaliseCandles(raw) {
    var list = raw && raw.data && raw.data.attributes && raw.data.attributes.ohlcv_list;
    if (!Array.isArray(list)) return [];
    return list
      .map(function (row) {
        return { t: row[0], o: row[1], h: row[2], l: row[3], c: row[4], v: row[5] };
      })
      .filter(function (c) { return typeof c.t === "number" && typeof c.c === "number"; })
      .sort(function (a, b) { return a.t - b.t; });
  }

  window.ScoutApi = {
    ping: function () {
      return get("/ping");
    },

    getPool: function (address) {
      return get("/onchain/networks/" + window.ScoutConfig.network + "/pools/" + encodeURIComponent(address))
        .then(function (raw) {
          var pool = normalisePool(raw && raw.data);
          if (!pool || !pool.address) throw new Error("CoinGecko returned an empty pool record for that address.");
          return pool;
        });
    },

    /* Hourly OHLCV, paging backwards with before_timestamp until we have
     * maxPages pages or the API returns a short page. */
    getPoolOhlcv: function (address) {
      var all = [];
      var before = null;
      function page(remaining) {
        var params = {
          aggregate: CFG.ohlcv.aggregate,
          limit: CFG.ohlcv.limit,
          currency: "usd",
          token: "base"
        };
        if (before) params.before_timestamp = before;
        return get(
          "/onchain/networks/" + window.ScoutConfig.network + "/pools/" +
            encodeURIComponent(address) + "/ohlcv/" + CFG.ohlcv.timeframe,
          params
        ).then(function (raw) {
          var rows = normaliseCandles(raw);
          all = rows.concat(all);
          if (rows.length >= CFG.ohlcv.limit && remaining > 1) {
            before = rows[0].t;
            return page(remaining - 1);
          }
          return all;
        });
      }
      return page(CFG.ohlcv.maxPages);
    },

    getTokenInfo: function (address) {
      if (!address) return Promise.resolve(null);
      return get("/onchain/networks/" + window.ScoutConfig.network + "/tokens/" + encodeURIComponent(address) + "/info")
        .then(function (raw) { return normaliseTokenInfo(raw && raw.data); })
        .catch(function () { return null; }); // token info is enriching, never fatal
    },

    /* Discovery: free-text search across pools/tokens on Solana. */
    searchPools: function (query) {
      return get("/onchain/search", { query: query, network: window.ScoutConfig.network })
        .then(function (raw) {
          var pools = (raw && raw.data) || [];
          return pools
            .filter(function (item) { return item.type === "pool"; })
            .map(normalisePool)
            .filter(Boolean);
        });
    },

    /* Batch fetch (megafilter-style): several pools in one call. */
    getPoolsMulti: function (addresses) {
      var joined = addresses.map(encodeURIComponent).join(",");
      return get("/onchain/networks/" + window.ScoutConfig.network + "/pools/multi/" + joined)
        .then(function (raw) {
          return ((raw && raw.data) || []).map(normalisePool).filter(Boolean);
        });
    },

    clearCache: function () {
      cache = {};
    },

    _normalisePool: normalisePool,
    _normaliseCandles: normaliseCandles
  };
})();
