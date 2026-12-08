/* ScoutAgent — the investigator.
 *
 * ScoutAgent.run(address, ui) performs a due-diligence investigation as a
 * VISIBLE sequence of steps in the trace panel:
 *   1. case opened / target identified
 *   2. evidence gathered (snapshot file or live CoinGecko calls)
 *   3. each scoring check appears as it "executes": what it examines, then
 *      its finding, points and evidence (from ScoutScore.scorePool)
 *   4. the verdict report is revealed: grade badge, score gauge, metrics,
 *      evidence table, flags, and the full audit trail.
 *
 * Every figure ScoutAgent computes itself is stamped
 * "computed by ScoutAgent — not a CoinGecko field".
 *
 * If the ScoutScore module (js/scoring.js) has not loaded, a small built-in
 * fallback checker with the same output contract is used and the trace says
 * so — the investigation still runs end-to-end.
 */
(function () {
  "use strict";

  var STAMP = "computed by ScoutAgent — not a CoinGecko field";

  function esc(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function shortAddr(a) {
    if (!a || a.length <= 14) return a || "—";
    return a.slice(0, 6) + "…" + a.slice(-5);
  }

  function fmtUsd(v) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    if (Math.abs(v) >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (Math.abs(v) >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
    return "$" + v.toFixed(2);
  }

  /* ScoutScore steps carry evidence as an object of raw values
   * (e.g. { reserveUsd: 14253689.9 }); flatten it to "k=v · k=v". */
  function fmtEvidence(ev) {
    if (ev === null || ev === undefined || ev === "") return "";
    if (typeof ev === "string") return ev;
    if (Array.isArray(ev)) return ev.map(fmtEvidence).join("; ");
    if (typeof ev === "object") {
      return Object.keys(ev).map(function (k) {
        var v = ev[k];
        var s = typeof v === "number" ? fmtNum(v) : String(v === null || v === undefined ? "n/a" : v);
        return k + "=" + s;
      }).join(" · ");
    }
    return String(ev);
  }

  /* Flags arrive as snake_case codes (e.g. "thin_liquidity"); present a
   * readable label with the code kept for the record. */
  function fmtFlag(f) {
    var code = String(f);
    if (!/^[a-z0-9_]+$/.test(code)) return code; // already a sentence
    var label = code.replace(/_/g, " ");
    label = label.charAt(0).toUpperCase() + label.slice(1);
    return label + " (" + code + ")";
  }

  function fmtNum(v) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    return Number(v).toLocaleString("en-US", { maximumFractionDigits: 4 });
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* ---------- fallback scorer (same contract as ScoutScore) ---------- */
  function fallbackScore(input) {
    var pool = input.pool || {};
    var candles = input.candles || [];
    var steps = [];
    var flags = [];
    var metrics = {};

    var liq = pool.reserveUsd || 0;
    var liqPts = liq >= 500000 ? 25 : liq >= 100000 ? 18 : liq >= 25000 ? 10 : 4;
    steps.push({
      id: "liquidity-depth", title: "Liquidity depth", status: liqPts >= 18 ? "pass" : liqPts >= 10 ? "warn" : "fail",
      points: liqPts, maxPoints: 25,
      finding: "Pool holds " + fmtUsd(liq) + " in reserves.",
      evidence: "reserve_in_usd = " + fmtNum(liq)
    });
    metrics.reserveUsd = liq;

    var vol = pool.volumeUsd24h || 0;
    var ratio = liq > 0 ? vol / liq : 0;
    metrics.volumeLiquidityRatio24h = Math.round(ratio * 1000) / 1000;
    var actPts = ratio >= 0.1 && ratio <= 3 ? 25 : ratio > 0 ? 14 : 3;
    if (ratio > 3) flags.push("24h volume is " + ratio.toFixed(1) + "× the pool's liquidity — unusually hot; check for wash trading.");
    steps.push({
      id: "trading-activity", title: "Trading activity vs liquidity", status: actPts >= 20 ? "pass" : "warn",
      points: actPts, maxPoints: 25,
      finding: "24h volume " + fmtUsd(vol) + " is " + ratio.toFixed(2) + "× liquidity.",
      evidence: "volume/liquidity = " + ratio.toFixed(3) + " (" + STAMP + ")"
    });

    var ageDays = pool.createdAt ? (Date.now() - new Date(pool.createdAt).getTime()) / 86400000 : 0;
    metrics.poolAgeDays = Math.round(ageDays * 10) / 10;
    var agePts = ageDays >= 90 ? 25 : ageDays >= 30 ? 18 : ageDays >= 7 ? 10 : 4;
    if (ageDays < 7) flags.push("Pool is less than a week old — limited track record.");
    steps.push({
      id: "pool-age", title: "Pool age", status: agePts >= 18 ? "pass" : agePts >= 10 ? "warn" : "fail",
      points: agePts, maxPoints: 25,
      finding: "Pool has existed for about " + Math.floor(ageDays) + " days.",
      evidence: "pool_created_at = " + (pool.createdAt || "unknown")
    });

    var volPts = 12;
    var volFinding = "Not enough candles to measure volatility.";
    if (candles.length >= 12) {
      var rets = [];
      for (var i = 1; i < candles.length; i++) {
        if (candles[i - 1].c > 0) rets.push(Math.log(candles[i].c / candles[i - 1].c));
      }
      var mean = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
      var sd = Math.sqrt(rets.reduce(function (a, r) { return a + (r - mean) * (r - mean); }, 0) / rets.length);
      metrics.hourlyVolatility = Math.round(sd * 10000) / 10000;
      volPts = sd <= 0.03 ? 25 : sd <= 0.07 ? 18 : sd <= 0.12 ? 10 : 4;
      volFinding = "Hourly return volatility is " + (sd * 100).toFixed(1) + "%.";
      if (sd > 0.12) flags.push("Extreme hourly volatility (" + (sd * 100).toFixed(1) + "% σ) — price swings are violent.");
    }
    steps.push({
      id: "price-stability", title: "Price stability", status: volPts >= 18 ? "pass" : volPts >= 10 ? "warn" : "fail",
      points: volPts, maxPoints: 25, finding: volFinding,
      evidence: "σ of hourly log returns (" + STAMP + ")"
    });

    var total = steps.reduce(function (a, s) { return a + s.points; }, 0);
    var max = steps.reduce(function (a, s) { return a + s.maxPoints; }, 0);
    var score = max > 0 ? Math.round((total / max) * 100) : 0;
    var grade = score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "F";
    return { score: score, grade: grade, steps: steps, flags: flags, metrics: metrics, _fallback: true };
  }

  function score(input) {
    if (window.ScoutScore && typeof window.ScoutScore.scorePool === "function") {
      return { result: window.ScoutScore.scorePool(input), usedFallback: false };
    }
    return { result: fallbackScore(input), usedFallback: true };
  }

  /* ---------- trace rendering ---------- */
  function traceLine(traceEl, kind, html) {
    var li = document.createElement("li");
    li.className = "trace-line trace-" + kind;
    li.innerHTML = html;
    traceEl.appendChild(li);
    li.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return li;
  }

  function stepCard(traceEl, step, index) {
    var li = document.createElement("li");
    li.className = "trace-step status-running";
    li.innerHTML =
      '<div class="step-head"><span class="step-num">' + (index + 1) + "</span>" +
      '<span class="step-title">' + esc(step.title) + "</span>" +
      '<span class="step-state">examining…</span></div>' +
      '<div class="step-finding" hidden></div>';
    traceEl.appendChild(li);
    li.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return li;
  }

  function resolveStepCard(card, step) {
    card.classList.remove("status-running");
    card.classList.add("status-" + (step.status || "info"));
    var state = card.querySelector(".step-state");
    state.textContent = (step.status || "done") + " · " + step.points + "/" + step.maxPoints + " pts";
    var finding = card.querySelector(".step-finding");
    finding.hidden = false;
    var evText = fmtEvidence(step.evidence);
    finding.innerHTML =
      "<p>" + esc(step.finding) + "</p>" +
      (evText ? '<p class="step-evidence">Evidence: ' + esc(evText) + "</p>" : "");
  }

  /* ---------- verdict rendering ---------- */
  function gaugeSvg(scoreVal) {
    var pct = Math.max(0, Math.min(100, scoreVal)) / 100;
    var arcLen = Math.PI * 52; // semicircle radius 52
    var filled = (arcLen * pct).toFixed(1);
    return (
      '<svg class="gauge" viewBox="0 0 140 84" role="img" aria-label="Score ' + scoreVal + ' out of 100">' +
      '<path d="M 18 74 A 52 52 0 0 1 122 74" fill="none" stroke="rgba(148,163,184,.25)" stroke-width="11" stroke-linecap="round"/>' +
      '<path d="M 18 74 A 52 52 0 0 1 122 74" fill="none" stroke="var(--amber)" stroke-width="11" stroke-linecap="round" stroke-dasharray="' + filled + " " + arcLen.toFixed(1) + '"/>' +
      '<text x="70" y="66" text-anchor="middle" class="gauge-num">' + scoreVal + "</text>" +
      '<text x="70" y="80" text-anchor="middle" class="gauge-sub">/ 100</text></svg>'
    );
  }

  function renderVerdict(el, ctx) {
    var r = ctx.result;
    var pool = ctx.input.pool;
    var metrics = r.metrics || {};

    var metricRows = Object.keys(metrics).map(function (k) {
      return "<tr><th>" + esc(k) + "</th><td>" + esc(fmtNum(metrics[k])) + "</td></tr>";
    }).join("");

    var evidenceRows = (r.steps || []).map(function (s, i) {
      return "<tr><td>" + (i + 1) + "</td><td>" + esc(s.title) + "</td><td>" +
        esc(s.status) + "</td><td>" + s.points + "/" + s.maxPoints + "</td><td>" +
        esc(s.finding) + "</td><td>" + esc(fmtEvidence(s.evidence) || "—") + "</td></tr>";
    }).join("");

    var flagsHtml = (r.flags && r.flags.length)
      ? '<ul class="flags">' + r.flags.map(function (f) { return "<li>" + esc(fmtFlag(f)) + "</li>"; }).join("") + "</ul>"
      : '<p class="no-flags">No watch-outs raised by the checks.</p>';

    var auditHtml = (r.steps || []).map(function (s, i) {
      return "<li><strong>Step " + (i + 1) + " — " + esc(s.title) + ":</strong> " +
        esc(s.finding) + ' <span class="audit-pts">(' + s.points + "/" + s.maxPoints + " pts, " + esc(s.status) + ")</span></li>";
    }).join("");

    el.innerHTML =
      '<div class="verdict-top">' +
        '<div class="grade-badge grade-' + esc(String(r.grade).toLowerCase()) + '">' + esc(r.grade) + "</div>" +
        '<div class="verdict-headline"><h3>Verdict on ' + esc(pool.name || "pool") + "</h3>" +
        '<p class="verdict-sub">Pool ' + esc(shortAddr(pool.address)) + " · DEX " + esc(pool.dex || "—") +
        " · evidence from " + esc(ctx.originLabel) + "</p></div>" +
        '<div class="gauge-wrap">' + gaugeSvg(r.score) + "</div>" +
      "</div>" +
      '<div class="verdict-cols">' +
        '<section><h4>Key metrics</h4>' +
          (metricRows ? '<table class="kv-table"><tbody>' + metricRows + "</tbody></table>" : "<p>No metrics reported.</p>") +
          '<p class="stamp">All metrics above are ' + STAMP + ".</p></section>" +
        '<section><h4>Watch-outs</h4>' + flagsHtml + "</section>" +
      "</div>" +
      '<section><h4>Evidence table</h4><div class="table-scroll"><table class="evidence-table"><thead><tr>' +
      "<th>#</th><th>Check</th><th>Status</th><th>Points</th><th>Finding</th><th>Evidence</th>" +
      "</tr></thead><tbody>" + evidenceRows + "</tbody></table></div>" +
      '<p class="stamp">Findings and points are ' + STAMP + ".</p></section>" +
      '<section><h4>Audit trail</h4><ol class="audit">' + auditHtml + "</ol></section>";

    el.hidden = false;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  /* ---------- the investigation itself ---------- */
  var runCounter = 0;

  function run(address, ui) {
    var myRun = ++runCounter;
    var alive = function () { return myRun === runCounter; };
    var stepMs = window.ScoutConfig.agent.stepDelayMs;
    var findMs = window.ScoutConfig.agent.findingDelayMs;
    var mode = window.ScoutStore.getMode();

    ui.traceEl.innerHTML = "";
    ui.verdictEl.hidden = true;
    ui.verdictEl.innerHTML = "";
    if (ui.noticeEl) { ui.noticeEl.hidden = true; ui.noticeEl.textContent = ""; }
    if (ui.runBtn) ui.runBtn.disabled = true;
    if (ui.statusEl) ui.statusEl.textContent = "Investigating…";

    function done(statusText) {
      if (ui.runBtn) ui.runBtn.disabled = false;
      if (ui.statusEl) ui.statusEl.textContent = statusText;
    }

    traceLine(ui.traceEl, "case",
      "<strong>Case opened.</strong> Target pool <code>" + esc(shortAddr(address)) + "</code> on Solana. Mode: " + esc(mode) + ".");
    if (ui.chartTitleEl) ui.chartTitleEl.textContent = "Price chart — gathering evidence…";

    return sleep(stepMs)
      .then(function () {
        if (!alive()) return null;
        traceLine(ui.traceEl, "fetch",
          mode === "live"
            ? "Contacting CoinGecko: pool record, hourly OHLCV candles and base-token info…"
            : "Opening the snapshot case file and locating the pool dossier…");
        return window.ScoutData.loadCase(address);
      })
      .then(function (loaded) {
        if (!loaded || !alive()) return null;
        var input = loaded.input;
        var pool = input.pool;

        if (loaded.notice && ui.noticeEl) {
          ui.noticeEl.textContent = loaded.notice;
          ui.noticeEl.hidden = false;
        }
        if (loaded.notice) {
          traceLine(ui.traceEl, "warn", esc(loaded.notice));
        }

        var originLabel = loaded.origin === "live"
          ? "live CoinGecko data"
          : loaded.origin === "sample"
            ? "the built-in sample case file"
            : "snapshot captured " + (loaded.capturedAt ? new Date(loaded.capturedAt).toLocaleString() : "at an unknown time");

        traceLine(ui.traceEl, "fetch",
          "Evidence secured from " + esc(originLabel) + ": pool <strong>" + esc(pool.name || "—") +
          "</strong>, reserves " + esc(fmtUsd(pool.reserveUsd)) + ", 24h volume " + esc(fmtUsd(pool.volumeUsd24h)) +
          ", " + (input.candles ? input.candles.length : 0) + " hourly candles" +
          (input.tokenInfo ? ", token file for " + esc(input.tokenInfo.symbol || input.tokenInfo.name || "base token") : ", no token file available") + ".");

        if (ui.chartEl && window.ScoutChart) {
          window.ScoutChart.render(ui.chartEl, input.candles || []);
          if (ui.chartTitleEl) {
            ui.chartTitleEl.textContent = "Price chart — " + (pool.name || "pool") +
              " (hourly closes, " + originLabel + ")";
          }
        }

        var scored = score(input);
        var result = scored.result;
        if (scored.usedFallback) {
          traceLine(ui.traceEl, "warn",
            "Scoring module (js/scoring.js) not loaded — running ScoutAgent's built-in fallback checks with the same report format.");
        }
        traceLine(ui.traceEl, "case",
          "Running " + (result.steps || []).length + " due-diligence checks against the evidence…");

        // Reveal each check sequentially.
        var chain = Promise.resolve();
        (result.steps || []).forEach(function (step, i) {
          chain = chain.then(function () {
            if (!alive()) return null;
            var card = stepCard(ui.traceEl, step, i);
            return sleep(findMs).then(function () {
              if (alive()) resolveStepCard(card, step);
            });
          });
        });

        return chain.then(function () {
          if (!alive()) return null;
          return sleep(stepMs).then(function () {
            if (!alive()) return;
            traceLine(ui.traceEl, "verdict",
              "<strong>Investigation complete.</strong> Final score <strong>" + result.score +
              "/100</strong>, grade <strong>" + esc(result.grade) + "</strong>. Full report below.");
            renderVerdict(ui.verdictEl, { result: result, input: input, originLabel: originLabel });
            done("Investigation complete — grade " + result.grade + " (" + result.score + "/100).");
          });
        });
      })
      .catch(function (err) {
        if (!alive()) return;
        traceLine(ui.traceEl, "error", "<strong>Investigation stalled:</strong> " + esc(err.message || String(err)));
        done("Investigation failed — see trace.");
      });
  }

  window.ScoutAgent = {
    run: run,
    _fallbackScore: fallbackScore,
    _stamp: STAMP
  };
})();
