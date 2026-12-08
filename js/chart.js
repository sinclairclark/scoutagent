/* ScoutAgent — price chart, drawn by hand on a <canvas>.
 * Fresh implementation: close-price area/line on the top ~72% of the plot,
 * volume bars along the bottom, min/max/last price labels, and a crosshair
 * with a readout on hover. Handles devicePixelRatio for crisp lines and
 * resizes with its container.
 */
(function () {
  "use strict";

  function fmtPrice(v) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    if (v >= 1000) return v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (v >= 1) return v.toFixed(3);
    if (v >= 0.01) return v.toFixed(5);
    return v.toPrecision(3);
  }

  function fmtVol(v) {
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
    return "$" + v.toFixed(0);
  }

  function fmtTime(tsSeconds) {
    var d = new Date(tsSeconds * 1000);
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":00";
  }

  function draw(canvas, candles, hoverIndex) {
    var ctx = canvas.getContext("2d");
    if (!ctx) return;
    var dpr = window.devicePixelRatio || 1;
    var cssW = canvas.clientWidth || canvas.parentElement.clientWidth || 600;
    var cssH = canvas.clientHeight || 260;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    var styles = window.getComputedStyle(document.documentElement);
    var colLine = (styles.getPropertyValue("--amber") || "#e8a33d").trim() || "#e8a33d";
    var colGrid = "rgba(148, 163, 184, 0.16)";
    var colText = "rgba(203, 213, 225, 0.85)";
    var colUp = "#4ade80";
    var colDown = "#f87171";

    ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = colText;

    if (!candles || candles.length < 2) {
      ctx.fillText("Not enough candle data to draw a chart.", 12, 24);
      return;
    }

    var padL = 8, padR = 64, padT = 14, padB = 20;
    var plotW = cssW - padL - padR;
    var plotH = cssH - padT - padB;
    var volH = Math.round(plotH * 0.2);
    var priceH = plotH - volH - 6;

    var min = Infinity, max = -Infinity, maxVol = 0;
    candles.forEach(function (c) {
      if (c.l < min) min = c.l;
      if (c.h > max) max = c.h;
      if (c.v > maxVol) maxVol = c.v;
    });
    if (max === min) { max = min * 1.01 + 1e-9; }
    var spanPad = (max - min) * 0.06;
    max += spanPad; min -= spanPad;

    function x(i) { return padL + (i / (candles.length - 1)) * plotW; }
    function yPrice(v) { return padT + (1 - (v - min) / (max - min)) * priceH; }
    function yVol(v) { return padT + priceH + 6 + volH - (maxVol > 0 ? (v / maxVol) * volH : 0); }

    // gridlines + price axis labels
    ctx.strokeStyle = colGrid;
    ctx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var gv = min + ((max - min) * g) / 4;
      var gy = yPrice(gv);
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
      ctx.fillStyle = colText;
      ctx.fillText(fmtPrice(gv), padL + plotW + 6, gy + 3);
    }

    // time labels (first / middle / last)
    ctx.fillStyle = colText;
    [0, Math.floor(candles.length / 2), candles.length - 1].forEach(function (i) {
      var label = fmtTime(candles[i].t);
      var tx = Math.min(Math.max(x(i) - 28, padL), padL + plotW - 56);
      ctx.fillText(label, tx, cssH - 6);
    });

    // volume bars
    var barW = Math.max(1, (plotW / candles.length) * 0.7);
    candles.forEach(function (c, i) {
      ctx.fillStyle = c.c >= c.o ? "rgba(74, 222, 128, 0.45)" : "rgba(248, 113, 113, 0.45)";
      var top = yVol(c.v);
      ctx.fillRect(x(i) - barW / 2, top, barW, padT + priceH + 6 + volH - top);
    });

    // area fill under close line
    var grad = ctx.createLinearGradient(0, padT, 0, padT + priceH);
    grad.addColorStop(0, "rgba(232, 163, 61, 0.30)");
    grad.addColorStop(1, "rgba(232, 163, 61, 0.02)");
    ctx.beginPath();
    candles.forEach(function (c, i) {
      if (i === 0) ctx.moveTo(x(i), yPrice(c.c));
      else ctx.lineTo(x(i), yPrice(c.c));
    });
    ctx.lineTo(x(candles.length - 1), padT + priceH);
    ctx.lineTo(x(0), padT + priceH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // close line
    ctx.beginPath();
    candles.forEach(function (c, i) {
      if (i === 0) ctx.moveTo(x(i), yPrice(c.c));
      else ctx.lineTo(x(i), yPrice(c.c));
    });
    ctx.strokeStyle = colLine;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // last price dot + tag
    var last = candles[candles.length - 1];
    ctx.beginPath();
    ctx.arc(x(candles.length - 1), yPrice(last.c), 3.2, 0, Math.PI * 2);
    ctx.fillStyle = colLine;
    ctx.fill();
    ctx.fillStyle = colText;
    ctx.fillText("last " + fmtPrice(last.c), padL + 2, padT - 3);

    // crosshair
    if (typeof hoverIndex === "number" && candles[hoverIndex]) {
      var hc = candles[hoverIndex];
      var hx = x(hoverIndex);
      ctx.strokeStyle = "rgba(226, 232, 240, 0.4)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hx, yPrice(hc.c), 3.4, 0, Math.PI * 2);
      ctx.fillStyle = "#e2e8f0";
      ctx.fill();
      var rising = hc.c >= hc.o;
      ctx.fillStyle = rising ? colUp : colDown;
      var readout = fmtTime(hc.t) + "  close " + fmtPrice(hc.c) + "  vol " + fmtVol(hc.v || 0);
      ctx.fillText(readout, Math.min(hx + 8, padL + plotW - 210), padT + 12);
    }
  }

  window.ScoutChart = {
    render: function (canvas, candles) {
      var hover = -1;
      function paint() { draw(canvas, candles, hover >= 0 ? hover : null); }
      paint();

      canvas.onmousemove = function (ev) {
        if (!candles || candles.length < 2) return;
        var rect = canvas.getBoundingClientRect();
        var padL = 8, padR = 64;
        var plotW = rect.width - padL - padR;
        var ratio = (ev.clientX - rect.left - padL) / plotW;
        var idx = Math.round(ratio * (candles.length - 1));
        idx = Math.max(0, Math.min(candles.length - 1, idx));
        if (idx !== hover) { hover = idx; paint(); }
      };
      canvas.onmouseleave = function () { hover = -1; paint(); };

      if (window.ResizeObserver) {
        var ro = new ResizeObserver(function () { paint(); });
        ro.observe(canvas);
      }
      return { repaint: paint };
    }
  };
})();
