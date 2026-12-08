/* ScoutAgent — tiny localStorage wrapper.
 * Persists ONLY: the user's CoinGecko API key, its flavour (pro/demo),
 * and the preferred data mode (snapshot/live). Nothing else is stored.
 */
(function () {
  "use strict";

  var KEYS = window.ScoutConfig.storeKeys;

  function read(key, fallback) {
    try {
      var v = window.localStorage.getItem(key);
      return v === null || v === undefined ? fallback : v;
    } catch (e) {
      return fallback; // storage unavailable (private mode, file:// quirks)
    }
  }

  function write(key, value) {
    try {
      if (value === null || value === undefined || value === "") {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, String(value));
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  window.ScoutStore = {
    getApiKey: function () {
      return read(KEYS.apiKey, "");
    },
    setApiKey: function (key) {
      return write(KEYS.apiKey, key ? String(key).trim() : "");
    },
    getApiFlavour: function () {
      var f = read(KEYS.apiFlavour, "demo");
      return f === "pro" ? "pro" : "demo";
    },
    setApiFlavour: function (flavour) {
      return write(KEYS.apiFlavour, flavour === "pro" ? "pro" : "demo");
    },
    getMode: function () {
      var m = read(KEYS.mode, "snapshot");
      return m === "live" ? "live" : "snapshot";
    },
    setMode: function (mode) {
      return write(KEYS.mode, mode === "live" ? "live" : "snapshot");
    },
    hasKey: function () {
      return this.getApiKey().length > 0;
    }
  };
})();
