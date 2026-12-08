/* ScoutAgent — static configuration.
 * No secrets live here. The CoinGecko API key is entered by the user in the
 * settings modal and stored ONLY in the browser's localStorage (see store.js).
 */
(function () {
  "use strict";

  window.ScoutConfig = {
    appName: "ScoutAgent",
    snapshotPath: "data/snapshot.json",
    network: "solana",

    api: {
      // CoinGecko public API hosts. "pro" keys are sent to pro-api with the
      // x-cg-pro-api-key header; "demo" keys go to api.coingecko.com with
      // x-cg-demo-api-key.
      proBase: "https://pro-api.coingecko.com/api/v3",
      demoBase: "https://api.coingecko.com/api/v3",
      cacheTtlMs: 60 * 1000,
      ohlcv: {
        timeframe: "hour",
        aggregate: 1,
        limit: 100, // hours per page
        maxPages: 3 // up to ~300 hourly candles
      }
    },

    agent: {
      stepDelayMs: 650, // visible pacing between investigation steps
      findingDelayMs: 420 // pause between "fetching" and "finding"
    },

    storeKeys: {
      apiKey: "scoutagent.cgApiKey",
      apiFlavour: "scoutagent.cgApiFlavour",
      mode: "scoutagent.mode"
    }
  };
})();
