/* ScoutAgent — UI wiring: pool picker, mode toggle, settings modal,
 * and the Run button. All investigation logic lives in agent.js. */
(function () {
  "use strict";

  function $(id) { return document.getElementById(id); }

  var els = {
    notice: $("noticeBar"),
    poolSelect: $("poolSelect"),
    snapshotMeta: $("snapshotMeta"),
    addressInput: $("addressInput"),
    useAddressBtn: $("useAddressBtn"),
    runBtn: $("runBtn"),
    status: $("statusLine"),
    trace: $("trace"),
    traceEmpty: $("traceEmpty"),
    chart: $("priceChart"),
    chartTitle: $("chartTitle"),
    verdict: $("verdict"),
    modeSnapshot: $("modeSnapshot"),
    modeLive: $("modeLive"),
    modeHint: $("modeHint"),
    settingsBtn: $("settingsBtn"),
    settingsModal: $("settingsModal"),
    settingsClose: $("settingsClose"),
    flavourSelect: $("flavourSelect"),
    apiKeyInput: $("apiKeyInput"),
    saveKeyBtn: $("saveKeyBtn"),
    clearKeyBtn: $("clearKeyBtn"),
    pingBtn: $("pingBtn"),
    pingResult: $("pingResult")
  };

  function showNotice(text) {
    if (text) {
      els.notice.textContent = text;
      els.notice.hidden = false;
    } else {
      els.notice.hidden = true;
      els.notice.textContent = "";
    }
  }

  function shortAddr(a) {
    if (!a || a.length <= 14) return a || "";
    return a.slice(0, 6) + "…" + a.slice(-5);
  }

  /* ---------- mode toggle ---------- */
  function paintMode() {
    var mode = window.ScoutStore.getMode();
    var snap = mode === "snapshot";
    els.modeSnapshot.classList.toggle("active", snap);
    els.modeLive.classList.toggle("active", !snap);
    els.modeSnapshot.setAttribute("aria-checked", String(snap));
    els.modeLive.setAttribute("aria-checked", String(!snap));
    els.modeHint.textContent = snap
      ? "Snapshot mode replays a captured case file — no key, no network needed."
      : window.ScoutStore.hasKey()
        ? "Live mode queries CoinGecko now. Any failure falls back to the snapshot with a notice."
        : "Live mode needs a CoinGecko API key — add one in Settings. Failures fall back to the snapshot.";
  }

  function setMode(mode) {
    window.ScoutStore.setMode(mode);
    paintMode();
    refreshPoolList();
  }

  els.modeSnapshot.addEventListener("click", function () { setMode("snapshot"); });
  els.modeLive.addEventListener("click", function () { setMode("live"); });

  /* ---------- pool picker ---------- */
  function refreshPoolList(keepAddress) {
    return window.ScoutData.listPools().then(function (listing) {
      var current = keepAddress || els.poolSelect.value;
      els.poolSelect.innerHTML = "";
      listing.pools.forEach(function (pool) {
        var opt = document.createElement("option");
        opt.value = pool.address;
        opt.textContent = pool.name + " · " + shortAddr(pool.address);
        els.poolSelect.appendChild(opt);
      });
      if (current && listing.pools.some(function (p) { return p.address === current; })) {
        els.poolSelect.value = current;
      }
      if (listing.origin === "sample") {
        els.snapshotMeta.textContent = "Built-in sample case file (real snapshot unreachable from here).";
      } else if (listing.capturedAt) {
        els.snapshotMeta.textContent = "Snapshot captured " + new Date(listing.capturedAt).toLocaleString() +
          " · source: CoinGecko onchain (Solana) · " + listing.pools.length + " pool(s) on file.";
      } else {
        els.snapshotMeta.textContent = listing.pools.length + " pool(s) on file.";
      }
      showNotice(listing.notice);
      return listing;
    }).catch(function (err) {
      els.snapshotMeta.textContent = "Could not load the pool list: " + err.message;
    });
  }

  els.useAddressBtn.addEventListener("click", function () {
    var addr = els.addressInput.value.trim();
    if (!addr) return;
    var exists = Array.prototype.some.call(els.poolSelect.options, function (o) { return o.value === addr; });
    if (!exists) {
      var opt = document.createElement("option");
      opt.value = addr;
      opt.textContent = "Pasted pool · " + shortAddr(addr);
      els.poolSelect.appendChild(opt);
    }
    els.poolSelect.value = addr;
    els.status.textContent = "Target set to pasted address " + shortAddr(addr) + ". Press Run investigation.";
  });

  /* ---------- run ---------- */
  els.runBtn.addEventListener("click", function () {
    var address = els.poolSelect.value;
    if (!address) {
      els.status.textContent = "No pool selected.";
      return;
    }
    els.traceEmpty.hidden = true;
    window.ScoutAgent.run(address, {
      traceEl: els.trace,
      verdictEl: els.verdict,
      chartEl: els.chart,
      chartTitleEl: els.chartTitle,
      noticeEl: els.notice,
      runBtn: els.runBtn,
      statusEl: els.status
    });
  });

  /* ---------- settings modal ---------- */
  function openSettings() {
    els.flavourSelect.value = window.ScoutStore.getApiFlavour();
    els.apiKeyInput.value = window.ScoutStore.getApiKey();
    els.pingResult.textContent = "";
    els.settingsModal.hidden = false;
  }
  function closeSettings() {
    els.settingsModal.hidden = true;
  }

  els.settingsBtn.addEventListener("click", openSettings);
  els.settingsClose.addEventListener("click", closeSettings);
  els.settingsModal.addEventListener("click", function (ev) {
    if (ev.target === els.settingsModal) closeSettings();
  });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && !els.settingsModal.hidden) closeSettings();
  });

  els.saveKeyBtn.addEventListener("click", function () {
    window.ScoutStore.setApiFlavour(els.flavourSelect.value);
    window.ScoutStore.setApiKey(els.apiKeyInput.value);
    window.ScoutApi.clearCache();
    els.pingResult.textContent = "Saved. The key now lives only in this browser's localStorage.";
    paintMode();
  });

  els.clearKeyBtn.addEventListener("click", function () {
    window.ScoutStore.setApiKey("");
    els.apiKeyInput.value = "";
    window.ScoutApi.clearCache();
    els.pingResult.textContent = "Key cleared from localStorage.";
    paintMode();
  });

  els.pingBtn.addEventListener("click", function () {
    // Test with the values currently in the form, then restore saved ones.
    var savedKey = window.ScoutStore.getApiKey();
    var savedFlavour = window.ScoutStore.getApiFlavour();
    window.ScoutStore.setApiFlavour(els.flavourSelect.value);
    window.ScoutStore.setApiKey(els.apiKeyInput.value);
    window.ScoutApi.clearCache();
    els.pingResult.textContent = "Pinging CoinGecko…";
    window.ScoutApi.ping().then(function () {
      els.pingResult.textContent = "Connection OK — CoinGecko answered the ping.";
    }).catch(function (err) {
      els.pingResult.textContent = "Ping failed: " + err.message;
    }).then(function () {
      window.ScoutStore.setApiFlavour(savedFlavour);
      window.ScoutStore.setApiKey(savedKey);
    });
  });

  /* ---------- boot ---------- */
  paintMode();
  refreshPoolList().then(function () {
    // Boot straight into a full investigation of the first pool on file so
    // the dossier experience is visible immediately (snapshot mode, offline).
    if (els.poolSelect.value) els.runBtn.click();
  });
})();
