// FOMO Desk phone app (plan B: static, read only). The data key comes from the URL fragment (#k=<base64url>) and
// plays the role of APP_TOKEN. Every file is AES-256-GCM encrypted ({"v":1,"iv","ct","ts"}); its name is
// HMAC-SHA256(key, "fomo-desk/v1/" + logical path)[:16 bytes] in hex, except api/state = data/state.enc.json.
// A wrong key fails to decrypt: that is the 401. Every FOMO link shown here is a string the desk built with links.py.
(function () {
  "use strict";
  var STORE = "desk_data_key";
  var REFRESH_MS = 60000;
  var RANGES = ["LIVE", "1H", "4H", "1D", "1W", "ALL"];
  var range = "1D";
  var keyBytes = null, cryptoKey = null, hmacKey = null;

  function $(id) { return document.getElementById(id); }
  function msg(t) { $("msg").textContent = t; $("msg").hidden = !t; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function b64ToBytes(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64url(b) {
    var s = "";
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function hex(b) { var s = ""; for (var i = 0; i < b.length; i++) s += ("0" + b[i].toString(16)).slice(-2); return s; }

  function loadKey() {
    var m = /(?:^|[#&])k=([A-Za-z0-9_-]+)/.exec(location.hash || "");
    if (m) {
      try {
        var raw = b64ToBytes(m[1]);
        // the key stays in the URL so an iPhone Home Screen icon keeps it (Home Screen apps have separate storage)
        if (raw.length === 32) localStorage.setItem(STORE, bytesToB64url(raw));
      } catch (e) {}
    }
    try {
      var k = localStorage.getItem(STORE);
      if (k) { var b = b64ToBytes(k); if (b.length === 32) return b; }
    } catch (e) {}
    return null;
  }

  async function pathFor(logical) {
    if (logical === "api/state") return "data/state.enc.json";
    var sig = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode("fomo-desk/v1/" + logical));
    return "data/api/" + hex(new Uint8Array(sig).slice(0, 16)) + ".json";
  }

  // returns the decrypted JSON, null when the file is not published, throws when it cannot be decrypted
  async function getApi(logical) {
    var res = await fetch((await pathFor(logical)) + "?t=" + Date.now(), { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("http " + res.status);
    var env = await res.json();
    if (env.v !== 1) throw new Error("format");
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(env.iv), tagLength: 128 }, cryptoKey, b64ToBytes(env.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  function usd(x) { return x == null ? "-" : "$" + Number(x).toFixed(2); }
  function fomoLink(url, text) {
    if (typeof url !== "string" || url.indexOf("https://") !== 0) return null;      // the desk built it with links.py; shown as is
    var a = el("a", "fomo", text || "Open on FOMO");
    a.href = url; a.target = "_blank"; a.rel = "noopener";
    return a;
  }

  function showState(s) {
    $("mode").textContent = s.mode || "";
    $("paper").hidden = !s.paper;
    $("balance").textContent = usd(s.balance);
    var t = $("today");
    t.textContent = s.today_pct == null ? "" : (s.today_pct >= 0 ? "+" : "") + s.today_pct.toFixed(2) + "% today";
    t.className = "today " + (s.today_pct != null && s.today_pct < 0 ? "neg" : "pos");
    $("mult").textContent = s.multiplier == null ? "" : s.multiplier.toFixed(2) + "×";
    $("cash").textContent = usd(s.cash);
    $("updated").textContent = s.updated ? new Date(s.updated).toLocaleString() : "";

    var bots = $("bots"); bots.innerHTML = "";
    (s.bots || []).forEach(function (b) {
      var li = el("li", "bot");
      var dot = el("span", "dot " + b.status); dot.style.background = b.status === "running" ? b.color : "";
      li.appendChild(dot);
      var n = el("strong", null, b.label); n.style.color = b.color; li.appendChild(n);
      li.appendChild(el("span", "sub", " " + (b.title || "") + (b.status === "paused" ? " · paused" : b.status === "down" ? " · no heartbeat" : "")));
      bots.appendChild(li);
    });

    var pos = $("positions"); pos.innerHTML = "";
    if (!s.positions || !s.positions.length) pos.appendChild(el("li", "empty", "Waiting for the first trade"));
    (s.positions || []).forEach(function (p) {
      var li = el("li");
      li.appendChild(el("strong", null, p.symbol || p.mint.slice(0, 6)));
      li.appendChild(el("span", "sub", " " + usd(p.size_usd) + " in" + (p.since_entry_pct != null ? " · " + (p.since_entry_pct >= 0 ? "+" : "") + p.since_entry_pct + "%" : "")));
      var a = fomoLink(p.fomo_url); if (a) li.appendChild(a);
      pos.appendChild(li);
    });
    $("state").hidden = false;
    msg(s.demo ? ("Demo data: " + (s.demo_note || "")) : "");
  }

  function showActivity(page) {
    var ul = $("activity"); ul.innerHTML = "";
    var rows = page && page.rows ? page.rows : [];
    if (!rows.length) ul.appendChild(el("li", "empty", "Nothing yet tonight"));
    rows.forEach(function (r) {
      var li = el("li");
      li.appendChild(el("strong", null, r.title));
      li.appendChild(el("span", "val", r.value || ""));
      li.appendChild(el("div", "sub", r.subtitle || ""));
      var a = fomoLink(r.fomo_url); if (a) li.appendChild(a);
      ul.appendChild(li);
    });
  }

  var TONE = { blue: "#0a84ff", green: "#00d35a", red: "#ff453a" };
  function drawChart(c) {
    var cv = $("chart"), dpr = window.devicePixelRatio || 1;
    var w = cv.clientWidth, h = 160;
    cv.width = w * dpr; cv.height = h * dpr;
    var g = cv.getContext("2d"); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
    var pts = c && c.points ? c.points : [];
    if (pts.length < 2) { g.fillStyle = "#6e7681"; g.font = "14px -apple-system, sans-serif"; g.fillText("Waiting for the first trade", 8, 24); return; }
    var t0 = pts[0][0], t1 = pts[pts.length - 1][0], lo = c.start_value, hi = c.start_value;
    pts.forEach(function (p) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); });
    if (hi === lo) { hi += 1; lo -= 1; }
    var X = function (t) { return 8 + (w - 16) * (t1 === t0 ? 0 : (t - t0) / (t1 - t0)); };
    var Y = function (v) { return 40 + (h - 56) * (1 - (v - lo) / (hi - lo)); };
    g.setLineDash([4, 4]); g.strokeStyle = "rgba(235,235,245,0.3)"; g.beginPath(); g.moveTo(8, Y(c.start_value)); g.lineTo(w - 8, Y(c.start_value)); g.stroke(); g.setLineDash([]);
    g.strokeStyle = "#00d35a"; g.lineWidth = 2; g.beginPath();
    pts.forEach(function (p, i) { if (i) g.lineTo(X(p[0]), Y(p[1])); else g.moveTo(X(p[0]), Y(p[1])); });
    g.stroke();
    g.font = "11px ui-monospace, monospace";
    var rowAt = {};
    (c.marks || []).forEach(function (m) {
      if (m.t < t0 || m.t > t1) return;
      var x = Math.min(Math.max(X(m.t), 8), w - 70), k = Math.round(x / 40), row = rowAt[k] = (rowAt[k] || 0) + 1;
      g.fillStyle = TONE[m.tone] || "#fff"; g.fillText(m.label, x, Math.max(12, 30 - (row - 1) * 12));
    });
  }

  async function refresh() {
    try {
      var s = await getApi("api/state");
      if (!s) { msg("Data not available yet"); return; }
      showState(s);
      showActivity(await getApi("api/activity"));
      drawChart(await getApi("api/chart?range=" + range));
      $("foot").textContent = "Refreshes every minute. Last check " + new Date().toLocaleTimeString();
    } catch (e) {
      msg("Could not read the data. Check that you opened your private link.");
    }
  }

  function buildRanges() {
    var box = $("ranges");
    RANGES.forEach(function (r) {
      var b = el("button", r === range ? "on" : "", r);
      b.onclick = function () { range = r; Array.prototype.forEach.call(box.children, function (x) { x.className = x.textContent === r ? "on" : ""; }); getApi("api/chart?range=" + r).then(drawChart).catch(function () {}); };
      box.appendChild(b);
    });
  }

  keyBytes = loadKey();
  if (!keyBytes) { $("state").hidden = true; msg("Open your private link"); return; }
  if (!window.crypto || !crypto.subtle) { msg("This browser cannot decrypt the data"); return; }
  Promise.all([
    crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]),
    crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  ]).then(function (k) {
    cryptoKey = k[0]; hmacKey = k[1];
    buildRanges(); refresh();
    setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });
  });
})();
