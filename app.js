// FOMO Desk phone app · STEP 10 (plan B: static, read only). The data key comes from the URL fragment (#k=<base64url>)
// and plays the role of APP_TOKEN. Every file is AES-256-GCM encrypted ({"v":1,"iv","ct","ts"}); its name is
// HMAC-SHA256(key, "fomo-desk/v1/" + logical path)[:16 bytes] in hex, except api/state = data/state.enc.json.
// A wrong key fails to decrypt: that is the 401. Every FOMO link shown here is a string the desk built with links.py
// (coin_url, profile_url, SIGNUP_URL); the app never builds, shortens or edits one.
// Buttons that need a POST (pause, sell, mode, settings, test push) render but stay disabled until Telegram (STEP 11).
(function () {
  "use strict";
  var STORE = "desk_data_key", SEEN = "desk_seen_activity";
  var REFRESH_MS = 60000;           // data: plan B publishes at most every 10 min; checking each minute is cheap
  var SCREEN_MS = 15000;            // plan B: the screen frame every [15]s
  var STALE_MS = 25 * 60000;        // no publish for 25 min = the desk is offline
  var RANGES = ["LIVE", "1H", "4H", "1D", "1W", "ALL"];
  var TG = "Do it in Telegram";
  var REDUCED = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var BOTC = { scanner: "#64d2ff", analyst: "#ffd60a", brain: "#bf5af2", executor: "#00d35a", risk: "#ff6b9a" };
  var cryptoKey = null, hmacKey = null, keyParam = null;
  var S = { state: null, chart: {}, screen: null, search: null, account: null, settings: null, decisions: {},
            coin: {}, audit: {}, activity: null, lastOk: 0, failing: 0, retryAt: 0, range: "1D", loaded: false };    // plan B publishes every 10 min, so 1D is the default view (LIVE = last 15 min)
  var odo = null, chartPrev = {}, shownFrameTs = null;

  // ------------------------------------------------------------------ dom helpers
  function $(id) { return document.getElementById(id); }
  function h(tag, attrs) {
    var e = document.createElement(tag), i, a = attrs || {};
    for (var k in a) {
      if (!a.hasOwnProperty(k) || a[k] == null || a[k] === false) continue;
      if (k === "cls") e.className = a[k];
      else if (k === "text") e.textContent = a[k];
      else if (k === "html") e.innerHTML = a[k];
      else if (k.slice(0, 2) === "on") e.addEventListener(k.slice(2), a[k]);
      else if (k === "style") e.setAttribute("style", a[k]);
      else e.setAttribute(k, a[k] === true ? "" : a[k]);
    }
    for (i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(e, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(e, x); }); return; }
    e.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); return e; }
  var ICON = {
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 16V11a6 6 0 10-12 0v5l-2 2h16z"/><path d="M10 20a2 2 0 004 0"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3z"/></svg>',
    bots: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="4" y="7" width="16" height="12" rx="4"/><circle cx="9" cy="13" r="1.6" fill="#000"/><circle cx="15" cy="13" r="1.6" fill="#000"/><rect x="11" y="3" width="2" height="4"/></svg>',
    activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l3-7 4 14 3-7h4"/></svg>',
    account: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 4-6 8-6s8 2 8 6z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };
  function icon(n) { var s = h("span"); s.innerHTML = ICON[n]; return s.firstChild; }

  // ------------------------------------------------------------------ formatting (never a made-up number)
  function usd(x, sign) {
    if (x == null || !isFinite(x)) return "—";
    var s = Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (x < 0 ? "-" : sign ? "+" : "") + "$" + s;
  }
  function pct(x, sign) { return x == null || !isFinite(x) ? "—" : ((x >= 0 && sign ? "+" : "") + Number(x).toFixed(2) + "%"); }
  function price(x) {
    if (x == null || !isFinite(x)) return "—";
    if (x >= 1) return "$" + x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    if (x === 0) return "$0";
    var d = Math.min(12, Math.max(2, -Math.floor(Math.log10(x)) + 2));
    return "$" + x.toFixed(d);
  }
  function big(x) {
    if (x == null || !isFinite(x)) return "—";
    var a = Math.abs(x);
    if (a >= 1e9) return "$" + (x / 1e9).toFixed(2) + "B";
    if (a >= 1e6) return "$" + (x / 1e6).toFixed(2) + "M";
    if (a >= 1e3) return "$" + (x / 1e3).toFixed(1) + "K";
    return "$" + x.toFixed(0);
  }
  function int(x) { return x == null ? "—" : Number(x).toLocaleString("en-US"); }
  function ts(s) { return s ? new Date(s).getTime() : NaN; }
  function hm(s) { var d = new Date(typeof s === "number" ? s : ts(s)); return isNaN(d) ? "—" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
  function when(s) {
    var t = typeof s === "number" ? s : ts(s); if (isNaN(t)) return "—";
    var d = new Date(t), now = new Date();
    return d.toDateString() === now.toDateString() ? hm(t) : d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + hm(t);
  }
  function age(s) {
    var t = ts(s); if (isNaN(t)) return null;
    var m = Math.max(0, (Date.now() - t) / 60000);
    if (m < 60) return Math.round(m) + "m old";
    if (m < 48 * 60) return Math.round(m / 60) + "h old";
    return Math.round(m / 1440) + "d old";
  }
  function sym(o) { return (o && (o.symbol || (o.mint ? o.mint.slice(0, 4) + "…" + o.mint.slice(-4) : null))) || "—"; }
  function fomoUrl(u) { return typeof u === "string" && u.indexOf("https://") === 0 ? u : null; }
  function fomoLink(u, text, cls) {
    u = fomoUrl(u); if (!u) return null;
    return h("a", { cls: cls || "fomo-link", href: u, target: "_blank", rel: "noopener noreferrer",
                    onclick: function (e) { e.stopPropagation(); } }, text || "Open on FOMO");
  }
  function toast(t) { var e = $("toast"); e.textContent = t; e.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { e.hidden = true; }, 2200); }

  // ------------------------------------------------------------------ crypto + fetch
  function b64ToBytes(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64url(b) { var s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function hex(b) { var s = ""; for (var i = 0; i < b.length; i++) s += ("0" + b[i].toString(16)).slice(-2); return s; }
  function hashParams() {
    var out = {}; (location.hash || "").replace(/^#/, "").split("&").forEach(function (p) {
      var i = p.indexOf("="); if (i <= 0) return;
      var v = p.slice(i + 1);
      try { v = decodeURIComponent(v); } catch (e) {}           // a stray % must not stop the app
      out[p.slice(0, i)] = v;
    });
    return out;
  }
  function loadKey() {
    var p = hashParams();
    if (p.k && /^[A-Za-z0-9_-]+$/.test(p.k)) {
      try { var raw = b64ToBytes(p.k); if (raw.length === 32) { keyParam = p.k; localStorage.setItem(STORE, bytesToB64url(raw)); } } catch (e) {}
    }
    try { var k = localStorage.getItem(STORE); if (k) { var b = b64ToBytes(k); if (b.length === 32) return b; } } catch (e) {}
    return null;
  }
  async function pathFor(logical) {
    if (logical === "api/state") return "data/state.enc.json";
    var sig = await crypto.subtle.sign("HMAC", hmacKey, new TextEncoder().encode("fomo-desk/v1/" + logical));
    return "data/api/" + hex(new Uint8Array(sig).slice(0, 16)) + ".json";
  }
  // the decrypted JSON; null when the file is not published; throws when offline or it cannot be decrypted
  async function getApi(logical) {
    var res = await fetch((await pathFor(logical)) + "?t=" + Date.now(), { cache: "no-store" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error("http " + res.status);
    var env = await res.json();
    if (env.v !== 1) throw new Error("format");
    var pt;
    try { pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(env.iv), tagLength: 128 }, cryptoKey, b64ToBytes(env.ct)); }
    catch (e) { var x = new Error("key"); x.key = true; throw x; }
    return JSON.parse(new TextDecoder().decode(pt));
  }

  // ------------------------------------------------------------------ router (hash keeps the key: #k=..&v=..&m=..)
  function route() { var p = hashParams(); return { v: p.v || "home", m: p.m || null }; }
  function go(v, m, replace) {
    var hs = "#" + (keyParam ? "k=" + keyParam + "&" : "") + "v=" + v + (m ? "&m=" + encodeURIComponent(m) : "");
    if (replace) history.replaceState(null, "", hs); else history.pushState(null, "", hs);
    render();
  }
  function back() { if (history.length > 1 && back.pushed) history.back(); else go("home", null, true); }
  window.addEventListener("popstate", function () { render(); });

  // ------------------------------------------------------------------ odometer (digits roll 600ms, 30ms stagger)
  function Odometer(el) { this.el = el; this.text = null; }
  Odometer.prototype.set = function (text) {
    var el = this.el, old = this.text; this.text = text;
    var same = old != null && old.length === text.length && old.replace(/\d/g, "0") === text.replace(/\d/g, "0");
    if (!same || REDUCED) {
      clear(el);
      for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (/\d/.test(ch)) {
          var strip = h("span", { cls: "strip" });
          for (var d = 0; d <= 9; d++) strip.appendChild(h("span", { text: String(d) }));
          strip.style.transform = "translateY(-" + ch + "em)";
          el.appendChild(h("span", { cls: "d" }, strip));
        } else el.appendChild(h("span", { cls: "c", text: ch }));
      }
      return;
    }
    var k = 0;
    for (var j = 0; j < text.length; j++) {
      if (text[j] === old[j] || !/\d/.test(text[j])) continue;
      var s = el.children[j].firstChild;
      s.style.transitionDelay = (k++ * 30) + "ms";
      s.style.transform = "translateY(-" + text[j] + "em)";
    }
  };

  // ------------------------------------------------------------------ data
  async function refresh(full) {
    try {
      var st = await getApi("api/state");
      if (!st) throw new Error("not published");
      S.state = st; S.lastOk = Date.now(); S.failing = 0; S.loaded = true;
      var r = route(), jobs = [loadChart(S.range)];
      if (full || !S.search) jobs.push(getApi("api/search").then(function (x) { S.search = x; }));
      if (full || !S.account) jobs.push(getApi("api/account").then(function (x) { S.account = x; }));
      if (r.v === "account") jobs.push(getApi("api/settings").then(function (x) { S.settings = x; }));
      if (r.v === "bots") jobs.push(loadDecisions());
      if (r.v === "activity") jobs.push(getApi("api/activity").then(function (x) { S.activity = x; }));
      if (r.v === "coin" && r.m) jobs.push(loadCoin(r.m));
      if (r.v === "audit" && r.m) jobs.push(loadAudit(r.m));
      await Promise.all(jobs);
      await refreshScreen();
    } catch (e) {
      S.failing++;
      S.keyBad = !!e.key;
      S.retryAt = Date.now() + Math.min(60, 5 * Math.pow(2, S.failing - 1)) * 1000;
      clearTimeout(refresh._t); refresh._t = setTimeout(function () { refresh(true); }, S.retryAt - Date.now());
    }
    render();
  }
  async function loadChart(r) { var c = await getApi("api/chart?range=" + r); S.chart[r] = c; return c; }
  async function loadDecisions() {
    var names = ["scanner", "analyst", "brain", "executor", "risk"];
    var got = await Promise.all(names.map(function (n) { return getApi("api/bots/" + n + "/decisions"); }));
    names.forEach(function (n, i) { S.decisions[n] = got[i]; });
  }
  async function loadCoin(m) {
    var got = await Promise.all([getApi("api/coin/" + m), getApi("api/audit/" + m)]);
    S.coin[m] = got[0] || { missing: true }; S.audit[m] = got[1] || { missing: true };
  }
  async function loadAudit(m) { var a = await getApi("api/audit/" + m); S.audit[m] = a || { missing: true }; }
  async function refreshScreen() {
    try {
      var s = await getApi("api/screen.jpg");
      if (s) { var changed = !S.screen || S.screen.ts !== s.ts; S.screen = s; paintScreen(); if (changed && route().v === "screen") render(); }
    } catch (e) {}
  }

  // ------------------------------------------------------------------ error / demo rows (every screen)
  function paintStatus() {
    var err = $("err"), st = S.state, stale = st && (Date.now() - ts(st.updated) > STALE_MS);
    if (S.keyBad && !st) { err.hidden = false; err.textContent = "Could not read the data. Open your private link again."; showProblem("Could not read the desk data: this link's key does not match. Open your private link again.", true); return; }
    else if (S.failing || stale) {
      var n = Math.max(0, Math.round(((S.failing ? S.retryAt : S.lastOk + REFRESH_MS) - Date.now()) / 1000));
      err.hidden = false;
      err.textContent = "Desk offline · retrying in " + n + "s · last update " + (st ? when(st.updated) : "never");
    } else err.hidden = true;
    var demo = $("demo");
    demo.hidden = !(st && st.demo);
    if (st && st.demo) demo.textContent = "Demo data · " + (st.demo_note || "not real trades");
  }
  setInterval(function () { if (!$("err").hidden) paintStatus(); }, 1000);

  // ------------------------------------------------------------------ navbar + tabs
  function navbar(r) {
    var nav = clear($("nav")), st = S.state;
    if (r.v === "home") {
      var handle = S.account && S.account.fomo_handle;
      nav.appendChild(h("button", { cls: "icon-btn", "aria-label": "Account", onclick: function () { go("account"); } },
        h("span", { cls: "avatar", text: handle ? handle[0].toUpperCase() : "G" })));
      nav.appendChild(h("button", { cls: "title", onclick: function () { go("bots"); } }, "Grok Bot", h("span", { cls: "chev", text: "›" })));
      nav.appendChild(h("button", { cls: "icon-btn", "aria-label": "Search", onclick: function () { go("search"); } }, icon("search")));
      var unseen = st && st.activity && st.activity.length && st.activity[0].id > Number(localStorage.getItem(SEEN) || 0);
      nav.appendChild(h("button", { cls: "icon-btn", "aria-label": "Activity", onclick: function () { go("activity"); } },
        icon("bell"), unseen ? h("span", { cls: "bell-dot" }) : null));
    } else {
      var titles = { bots: "Bots", activity: "Activity", account: "Account" };
      nav.appendChild(h("div", { cls: "big-title", text: titles[r.v] || "" }));
    }
  }
  function tabs(r) {
    var t = clear($("tabs"));
    [["home", "Home"], ["bots", "Bots"], ["activity", "Activity"], ["account", "Account"]].forEach(function (x) {
      t.appendChild(h("button", { cls: r.v === x[0] ? "on" : "", "aria-label": x[1], onclick: function () { go(x[0]); } }, icon(x[0]), h("span", { text: x[1] })));
    });
  }

  // ------------------------------------------------------------------ render
  function render() {
    try { renderScreen(); bootDone(); }
    catch (e) { showProblem("The desk app hit an error: " + String(e && e.message || e).slice(0, 160) + ". Close the app fully and open it again.", true); }
  }
  function bootDone() {
    var b = $("boot");
    if (b && !(S.keyBad && !S.state) && !S.noKey) b.hidden = true;      // a no-key / wrong-key message stays
    if (window.__deskTimer) { clearTimeout(window.__deskTimer); window.__deskTimer = null; }
  }
  // full, always visible message (no key / wrong key / app error). Never blank, never shows a secret.
  function showProblem(text, bad) {
    var b = $("boot");
    if (!b) { b = h("div", { id: "boot" }); document.body.appendChild(b); }
    b.hidden = false; b.className = bad ? "bad" : ""; b.textContent = text;
    if (window.__deskTimer) { clearTimeout(window.__deskTimer); window.__deskTimer = null; }
  }
  function renderScreen() {
    var r = route(), view = $("view"), ov = $("overlay");
    paintStatus();
    var isOverlay = ["coin", "audit", "screen", "search"].indexOf(r.v) >= 0;
    if (!isOverlay) {
      ov.hidden = true; clear(ov);
      $("app").hidden = false; $("tabs").hidden = false;
      navbar(r); tabs(r);
      clear(view);
      if (r.v === "bots") viewBots(view); else if (r.v === "activity") viewActivity(view);
      else if (r.v === "account") viewAccount(view); else viewHome(view);
      if (r.v === "activity" && S.state && S.state.activity && S.state.activity.length) localStorage.setItem(SEEN, String(S.state.activity[0].id));
    } else {
      ov.hidden = false; clear(ov); $("tabs").hidden = r.v === "screen";
      if (r.v === "coin") viewCoin(ov, r.m); else if (r.v === "audit") viewAudit(ov, r.m);
      else if (r.v === "screen") viewScreenFull(ov); else viewSearch(ov);
    }
    // views that need files not loaded yet
    if (S.loaded) {
      if (r.v === "bots" && !S.decisions.scanner) loadDecisions().then(render, function () {});
      if (r.v === "account" && !S.settings) getApi("api/settings").then(function (x) { S.settings = x; render(); }, function () {});
      if (r.v === "activity" && !S.activity) getApi("api/activity").then(function (x) { S.activity = x || { rows: [] }; render(); }, function () {});
      if (r.v === "coin" && r.m && !S.coin[r.m]) loadCoin(r.m).then(render, function () {});
      if (r.v === "audit" && r.m && !S.audit[r.m]) loadAudit(r.m).then(render, function () {});
    }
  }
  function sk(hgt, extra) { return h("div", { cls: "sk", style: "height:" + hgt + "px;" + (extra || "") }); }

  // ================================================================== HOME
  function viewHome(v) {
    var st = S.state;
    if (!st) {
      v.appendChild(h("div", { cls: "hero" }, sk(66, "width:70%;margin-top:8px"), sk(22, "width:45%;margin-top:12px")));
      v.appendChild(sk(220, "margin-top:16px")); v.appendChild(sk(44, "margin-top:8px"));
      v.appendChild(sk(0, "aspect-ratio:16/9;border-radius:22px;margin-top:14px"));
      v.appendChild(sk(26, "width:40%;margin-top:26px")); v.appendChild(sk(196, "margin-top:10px;border-radius:18px"));
      v.appendChild(sk(26, "width:40%;margin-top:26px")); v.appendChild(sk(280, "margin-top:10px;border-radius:14px"));
      return;
    }
    // balance odometer + PAPER badge
    var bal = h("span", { cls: "balance odo num", "aria-label": "Balance" });
    odo = new Odometer(bal);
    var hero = h("div", { cls: "hero" },
      h("div", { cls: "balance-row" }, bal, st.paper ? h("span", { cls: "pill paper", text: "PAPER" }) : null),
      h("div", { cls: "today-row" },
        h("span", { cls: st.today_pct == null ? "muted" : st.today_pct < 0 ? "neg" : "pos", text: st.today_pct == null ? "—" : pct(st.today_pct, true) + " today" }),
        st.multiplier != null ? h("span", { cls: "pill mult", text: st.multiplier.toFixed(2) + "×" }) : null));
    v.appendChild(hero);
    var bt = st.balance == null ? "—" : usd(st.balance), from = Home.lastBal || bt, o2 = odo;
    bal.setAttribute("aria-label", "Balance " + bt);
    odo.set(from);                                     // changed digits roll from the last shown value
    if (from !== bt) requestAnimationFrame(function () { requestAnimationFrame(function () { o2.set(bt); }); });
    Home.lastBal = bt;

    // chart
    var cv = h("canvas", { cls: "chart", "aria-label": "Balance chart" });
    var wrap = h("div", { cls: "chart-wrap" }, cv);
    v.appendChild(wrap);
    var rs = h("div", { cls: "ranges" });
    RANGES.forEach(function (rg) {
      rs.appendChild(h("button", { cls: rg === S.range ? "on" : "", text: rg, onclick: function () {
        S.range = rg; if (S.chart[rg]) render(); else loadChart(rg).then(render, function () {}); render(); } }));
    });
    v.appendChild(rs);
    requestAnimationFrame(function () { drawChart(cv, wrap, S.chart[S.range]); });

    // live screen card
    v.appendChild(screenCard());

    // bots carousel
    var running = st.running != null ? st.running : (st.bots || []).filter(function (b) { return b.status === "running"; }).length;
    v.appendChild(h("div", { cls: "sec-head" }, h("h2", { text: "Bots · " + running + " running" })));
    var car = h("div", { cls: "carousel" });
    (st.bots || []).forEach(function (b) { car.appendChild(botCard(b)); });
    v.appendChild(car);

    // activity · see all
    v.appendChild(h("div", { cls: "sec-head" }, h("h2", { text: "Activity" }), h("button", { text: "See all", onclick: function () { go("activity"); } })));
    var rows = (st.activity || []).slice(0, 5);
    if (!rows.length && !(st.positions || []).length) v.appendChild(h("div", { cls: "list" }, h("div", { cls: "empty", text: "Waiting for the first trade" })));
    else v.appendChild(activityList(rows));
    if ((st.positions || []).length) {
      v.appendChild(h("div", { cls: "sec-head" }, h("h2", { text: "Open positions" })));
      var pl = h("div", { cls: "list" });
      st.positions.forEach(function (p) {
        pl.appendChild(h("div", { cls: "row", role: "button", onclick: function () { go("coin", p.mint); } },
          h("div", { cls: "main" }, h("div", { cls: "t", text: sym(p) }), h("div", { cls: "s", text: usd(p.size_usd) + " in · since " + hm(p.opened_at) })),
          h("div", { cls: "v" }, h("div", { cls: p.since_entry_pct == null ? "muted" : p.since_entry_pct < 0 ? "neg" : "pos", text: pct(p.since_entry_pct, true) }), fomoLink(p.fomo_url, "Open on FOMO", "fomo"))));
      });
      v.appendChild(pl);
    }
  }
  var Home = {};

  // ------------------------------------------------------------------ chart (canvas, dpr aware)
  function drawChart(cv, wrap, c) {
    var old = wrap.querySelector(".chart-empty"); if (old) old.remove();
    var dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 360, hh = cv.clientHeight || 220;
    cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr);
    var g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, hh);
    var pts = c && c.points ? c.points : [];
    if (!c) { wrap.appendChild(h("div", { cls: "chart-empty sk", style: "margin:0 16px" })); return; }
    if (pts.length < 2) { wrap.appendChild(h("div", { cls: "chart-empty", text: (S.state && (S.state.activity || []).length) ? "No balance change in this range" : "Waiting for the first trade" })); return; }
    var prev = chartPrev[c.range]; chartPrev[c.range] = pts.length;
    var grow = prev && pts.length > prev && !REDUCED, t0s = performance.now();
    function frame(now) {
      var p = grow ? Math.min(1, (now - t0s) / 250) : 1;
      paint(g, w, hh, c, pts, grow ? prev : pts.length, p);
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  function paint(g, w, hh, c, pts, from, p) {
    g.clearRect(0, 0, w, hh);
    var padT = 46, padB = 10, L = 16, Rr = 16;
    var t0 = pts[0][0], t1 = pts[pts.length - 1][0], lo = c.start_value, hi = c.start_value;
    pts.forEach(function (q) { lo = Math.min(lo, q[1]); hi = Math.max(hi, q[1]); });
    if (hi === lo) { hi += 1; lo -= 1; }
    var X = function (t) { return L + (w - L - Rr) * (t1 === t0 ? 0 : (t - t0) / (t1 - t0)); };
    var Y = function (val) { return padT + (hh - padT - padB) * (1 - (val - lo) / (hi - lo)); };
    // the points up to "from" are old; the newer ones slide in over 250ms
    var draw = pts.slice(0, Math.max(2, from));
    if (from < pts.length) {
      var a = pts[from - 1], b = pts[pts.length - 1];
      draw = pts.slice(0, from).concat([[a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p]]);
    }
    // dashed start line
    g.setLineDash([4, 4]); g.lineWidth = 1; g.strokeStyle = "rgba(235,235,245,0.3)";
    g.beginPath(); g.moveTo(L, Y(c.start_value)); g.lineTo(w - Rr, Y(c.start_value)); g.stroke(); g.setLineDash([]);
    // gradient under the line
    var grad = g.createLinearGradient(0, padT, 0, hh);
    grad.addColorStop(0, "rgba(0,211,90,0.22)"); grad.addColorStop(1, "rgba(0,211,90,0)");
    g.beginPath(); draw.forEach(function (q, i) { if (i) g.lineTo(X(q[0]), Y(q[1])); else g.moveTo(X(q[0]), Y(q[1])); });
    g.lineTo(X(draw[draw.length - 1][0]), hh); g.lineTo(X(draw[0][0]), hh); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath(); draw.forEach(function (q, i) { if (i) g.lineTo(X(q[0]), Y(q[1])); else g.moveTo(X(q[0]), Y(q[1])); });
    g.strokeStyle = "#00d35a"; g.lineWidth = 2; g.lineJoin = "round"; g.stroke();
    var last = draw[draw.length - 1];
    g.fillStyle = "#00d35a"; g.beginPath(); g.arc(X(last[0]), Y(last[1]), 3.5, 0, 6.3); g.fill();
    // marks above the line; a later mark moves up a row, never overlaps
    var TONE = { blue: "#0a84ff", green: "#00d35a", red: "#ff453a" };
    g.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif"; g.textBaseline = "alphabetic";
    var placed = [];
    function valAt(t) { var v = pts[0][1]; for (var i = 0; i < pts.length && pts[i][0] <= t; i++) v = pts[i][1]; return v; }
    (c.marks || []).slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (m) {
      if (m.t < t0 || m.t > t1) return;
      var tw = g.measureText(m.label).width, x = Math.min(Math.max(X(m.t) - tw / 2, 2), w - tw - 2);
      var base = Y(valAt(m.t)) - 10, ys = [], i;
      for (i = 0; i < 8; i++) { if (base - i * 14 >= 11) ys.push(base - i * 14); }
      for (i = 0; i < 12; i++) ys.push(11 + i * 14);
      for (i = 0; i < ys.length; i++) {
        var rct = [x - 2, ys[i] - 11, x + tw + 2, ys[i] + 3], hit = false;
        for (var j = 0; j < placed.length; j++) { var q = placed[j]; if (rct[0] < q[2] && q[0] < rct[2] && rct[1] < q[3] && q[1] < rct[3]) { hit = true; break; } }
        if (!hit) { placed.push(rct); g.fillStyle = TONE[m.tone] || "#fff"; g.fillText(m.label, x, ys[i]); break; }
      }
    });
  }

  // ------------------------------------------------------------------ live screen card
  function screenCard() {
    var st = S.state, box = h("div", { cls: "screen-card" });
    var scr = h("button", { cls: "screen", id: "screen", "aria-label": "Bot's computer, full screen", onclick: function () { go("screen"); } });
    scr.appendChild(h("img", { id: "frameA", alt: "", style: "opacity:0" }));
    scr.appendChild(h("img", { id: "frameB", alt: "", style: "opacity:0" }));
    scr.appendChild(h("div", { cls: "none", id: "frameNone", text: "No frame yet · the bot's computer shows here after its first click" }));
    scr.appendChild(h("span", { cls: "tag tl", id: "frameTag" }, h("i", { cls: "dot" }), h("span", { text: "Last frame —" })));
    var lane = st.lane || { busy: false, label: "Idle" };
    scr.appendChild(h("span", { cls: "tag tr", style: lane.busy ? "color:" + lane.color : "color:rgba(235,235,245,0.6)", text: lane.label || "Idle" }));
    box.appendChild(scr);
    box.appendChild(lastOrderLine(st.last_order));
    shownFrameTs = null;
    setTimeout(paintScreen, 0);
    return box;
  }
  function verb(o) { return o.side === "buy" ? "Bought" : (o.bot === "risk" ? "Stopped" : "Sold"); }
  function orderState(o) {
    if (!o) return "";
    if (o.status === "done" && o.verified) return "verified";
    if (o.status === "done" && S.state && S.state.paper) return "paper fill";
    return o.status === "unverified" ? "unverified" : o.status;
  }
  function lastOrderLine(o) {
    if (!o) return h("div", { cls: "last-order muted" }, "No orders yet");
    var c = o.checks || {};
    function ck(n, v) { return h("span", { cls: "chk" }, h("i", { cls: v === true ? "ok" : v === false ? "bad" : "na", text: v === true ? "✓" : v === false ? "✕" : "–" }), n); }
    return h("div", { cls: "last-order" },
      h("span", { text: verb(o) + " " + sym(o) + " · " + usd(o.side === "buy" ? o.usd : (o.fill_usd != null ? o.fill_usd : o.usd)) + " · " + orderState(o) }),
      h("span", { cls: "checks" }, ck("screen", c.screen), ck("api", c.api), ck("chain", c.chain)));
  }
  function paintScreen() {
    var s = S.screen, a = $("frameA"), b = $("frameB"), tag = $("frameTag"), none = $("frameNone");
    if (!tag) return;
    if (!s || !s.present) {
      clear(tag); tag.appendChild(h("i", { cls: "dot" })); tag.appendChild(h("span", { text: "No frame yet" }));
      return;
    }
    var fresh = Date.now() - ts(s.ts) < 5000;
    clear(tag); tag.appendChild(h("i", { cls: "dot" + (fresh ? " red" : "") }));
    tag.appendChild(h("span", { text: fresh ? "Live · Bot's computer" : "Last frame " + when(s.ts) }));
    if (none) none.hidden = true;
    if (shownFrameTs === s.ts) return;
    // double buffered: load into the hidden image, then swap, so it never flashes
    var show = a.style.opacity === "1" ? b : a, hide = show === a ? b : a;
    show.onload = function () { show.style.opacity = "1"; hide.style.opacity = "0"; if (none) none.hidden = true; };
    show.src = "data:" + (s.mime || "image/jpeg") + ";base64," + s.jpg_b64;
    shownFrameTs = s.ts;
  }
  setInterval(function () { if (S.loaded && document.visibilityState !== "hidden") refreshScreen(); }, SCREEN_MS);

  function viewScreenFull(ov) {
    var s = S.screen, st = S.state || {}, lane = st.lane || {};
    var coinUrl = lane.fomo_url || (st.last_order && st.last_order.fomo_url);
    var fs = h("div", { cls: "fs" });
    fs.appendChild(h("div", { cls: "bar2" },
      h("span", { cls: "muted small", text: s && s.present ? "Last frame " + when(s.ts) : "No frame yet" }),
      h("button", { cls: "icon-btn", "aria-label": "Close", onclick: back }, icon("close"))));
    var z = h("div", { cls: "zoom" });
    if (s && s.present) z.appendChild(h("img", { src: "data:" + (s.mime || "image/jpeg") + ";base64," + s.jpg_b64, alt: "Bot's computer" }));
    else z.appendChild(h("div", { cls: "muted", text: "No frame yet" }));
    fs.appendChild(z);
    fs.appendChild(h("div", { cls: "foot" }, coinUrl ? h("a", { cls: "btn blue", href: coinUrl, target: "_blank", rel: "noopener noreferrer", style: "width:100%" }, "Open on FOMO") : null));
    ov.appendChild(fs);
  }

  // ------------------------------------------------------------------ bot cards (carousel)
  function statusDot(b) { return h("i", { cls: "dot" + (b.status === "running" ? "" : b.status === "paused" ? " orange" : ""), style: b.status === "running" ? "background:" + b.color : null }); }
  function statusText(b) { return b.status === "running" ? "running" : b.status === "paused" ? "paused" : "no heartbeat"; }
  function ring(score, greenFrom) {
    var r = 27, c = 2 * Math.PI * r, v = score == null ? 0 : Math.max(0, Math.min(100, score));
    var col = score == null ? "rgba(235,235,245,0.3)" : v >= greenFrom ? "#00d35a" : "#ff453a";
    var ns = "http://www.w3.org/2000/svg", svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 64 64"); svg.setAttribute("class", "ring");
    function circ(stroke, dash) {
      var e = document.createElementNS(ns, "circle");
      e.setAttribute("cx", "32"); e.setAttribute("cy", "32"); e.setAttribute("r", String(r)); e.setAttribute("fill", "none");
      e.setAttribute("stroke", stroke); e.setAttribute("stroke-width", "6"); e.setAttribute("stroke-linecap", "round");
      if (dash != null) { e.setAttribute("stroke-dasharray", dash + " " + c); e.setAttribute("transform", "rotate(-90 32 32)"); }
      svg.appendChild(e);
    }
    circ("#2c2c2e"); if (score != null) circ(col, (c * v / 100).toFixed(1));
    var t = document.createElementNS(ns, "text"); t.setAttribute("x", "32"); t.setAttribute("y", "38"); t.setAttribute("text-anchor", "middle");
    t.textContent = score == null ? "—" : String(Math.round(v)); svg.appendChild(t);
    return svg;
  }
  function strips(layers) {
    var g = h("div", { cls: "strips" });
    for (var i = 0; i < 8; i++) { var x = layers ? layers[i] : null; g.appendChild(h("i", { cls: x === true ? "ok" : x === false ? "bad" : "" })); }
    return g;
  }
  function execBar(b) {
    var o = b.last, st = S.state || {}, lane = st.lane || {};
    if (lane.busy && lane.bot !== "risk") return h("div", { cls: "bar" }, h("i", { cls: "fill", style: "width:60%" }), h("span", { text: lane.status === "verifying" ? "Verifying…" : "Clicking Buy…" }));
    if (o && o.side === "buy" && o.status === "done") return h("div", { cls: "bar" }, h("span", { cls: "pos", text: "✓ Bought " + sym(o) + " · " + (o.verified ? "verified" : st.paper ? "paper fill" : "done") }));
    return h("div", { cls: "bar" }, h("span", { cls: "muted", text: b.waiting || "Waiting for a dip" }));
  }
  function botCard(b) {
    var c = h("div", { cls: "bcard", role: "button", onclick: function () { go("bots"); } });
    c.appendChild(h("div", { cls: "bhead" }, statusDot(b), h("span", { cls: "bname", style: "color:" + b.color, text: b.label }), h("span", { cls: "bstat", text: statusText(b) })));
    c.appendChild(h("div", { cls: "btitle num", text: b.title || "" }));
    if (b.name === "scanner") {
      var ul = h("ul", { cls: "feed" });
      (b.feed || []).slice(0, 4).forEach(function (f) {
        var pass = f.verdict === "pass";
        ul.appendChild(h("li", { cls: pass ? "" : "killed" }, h("span", { cls: "sym", text: sym(f) }),
          h("span", { cls: pass ? "reason passed" : "reason", text: pass ? "→ Analyst" : (f.reason || f.verdict) })));
      });
      if (!(b.feed || []).length) ul.appendChild(h("li", null, h("span", { cls: "muted", text: "No pools yet tonight" })));
      c.appendChild(ul);
    } else if (b.name === "analyst") {
      var l = b.last;
      c.appendChild(h("div", { cls: "an-row" }, ring(l ? l.score : null, b.green_from || 70),
        h("div", { style: "flex:1;min-width:0" }, h("div", { cls: "sub", text: l ? sym(l) + " · " + (l.pass ? "passed" : "rejected") : "No coin yet" }),
          h("div", { style: "margin-top:8px" }, strips(l ? l.layers : null)),
          h("div", { cls: "sub small", style: "margin-top:8px", text: l && l.social_pts != null && l.social_pts > 0 ? "Social +" + Math.round(l.social_pts) : "Social: off" }))));
    } else if (b.name === "brain") {
      var z = b.last;
      c.appendChild(h("div", { style: "font-size:17px;font-weight:600", text: z ? (z.action === "skip" ? "Skipped " + sym(z) : usd(z.usd) + " · " + (z.pct_of_cash != null ? Math.round(z.pct_of_cash) : "—") + "% of cash") : "Nothing sized yet" }));
      if (z) c.appendChild(h("div", { cls: "sub", text: sym(z) + (z.score != null ? " · score " + Math.round(z.score) : "") }));
      var leg = (b.legend || "80+ = full size / under 80 = half size").split(" / ");
      c.appendChild(h("div", { cls: "pills", style: "margin-top:12px" }, h("span", { cls: "pill mono green", text: leg[0] }), h("span", { cls: "pill mono grey", text: leg[1] || "" })));
    } else if (b.name === "executor") {
      c.appendChild(execBar(b));
      if (b.last) c.appendChild(h("div", { cls: "sub", style: "margin-top:10px", text: "Last: " + verb(b.last) + " " + sym(b.last) + " · " + hm(b.last.ts) }));
    } else if (b.name === "risk") {
      c.appendChild(h("div", { cls: "sub", style: "margin-bottom:10px", text: b.count ? b.count + " open position" + (b.count > 1 ? "s" : "") : "No open positions" }));
      var pl = h("div", { cls: "pills" });
      (b.pills || []).forEach(function (p) { pl.appendChild(h("span", { cls: "pill mono " + p.tone, text: p.text })); });
      c.appendChild(pl);
    }
    return c;
  }

  // ------------------------------------------------------------------ activity rows
  function activityList(rows) {
    var l = h("div", { cls: "list" });
    rows.forEach(function (r) {
      var cls = r.kind === "rejected" ? "muted" : (r.value || "").charAt(0) === "+" ? "pos" : (r.value || "").charAt(0) === "-" ? "neg" : "";
      l.appendChild(h("div", { cls: "row", role: "button", onclick: function () { if (r.mint) go(r.opens === "audit" ? "audit" : "coin", r.mint); } },
        h("div", { cls: "main" }, h("div", { cls: "t", text: r.title }), h("div", { cls: "s", text: r.subtitle || "" })),
        h("div", { cls: "v" }, h("div", { cls: cls, text: r.value || "" }), fomoLink(r.fomo_url, "Open on FOMO", "fomo"))));
    });
    return l;
  }

  // ================================================================== ACTIVITY TAB
  function viewActivity(v) {
    if (!S.state || !S.activity) { for (var i = 0; i < 8; i++) v.appendChild(sk(56, "margin-top:" + (i ? 2 : 8) + "px;border-radius:" + (i ? 0 : 14) + "px")); return; }
    var rows = S.activity.rows || [];
    if (!rows.length) { v.appendChild(h("div", { cls: "list", style: "margin-top:8px" }, h("div", { cls: "empty", text: "Nothing yet tonight" }))); return; }
    var l = activityList(rows); l.style.marginTop = "8px"; v.appendChild(l);
    if (S.activity.next_before) {
      v.appendChild(h("button", { cls: "more", text: "Load more", onclick: function () {
        getApi("api/activity?before=" + S.activity.next_before).then(function (p) {
          if (!p) { toast("No older rows published"); return; }
          S.activity = { rows: S.activity.rows.concat(p.rows || []), next_before: p.next_before }; render();
        }, function () { toast("Desk offline"); }); } }));
    }
  }

  // ================================================================== BOTS TAB
  function viewBots(v) {
    var st = S.state;
    if (!st) { for (var i = 0; i < 5; i++) v.appendChild(sk(220, "margin-top:12px;border-radius:18px")); return; }
    var openPos = (st.positions || []).length;
    (st.bots || []).forEach(function (b) {
      var c = h("div", { cls: "fcard", id: "bot-" + b.name });
      var locked = b.name === "risk" && openPos > 0;
      c.appendChild(h("div", { cls: "fhead" }, statusDot(b), h("span", { cls: "bname", style: "color:" + b.color, text: b.label }),
        h("button", { cls: "switch" + (b.paused ? " off" : ""), disabled: true, role: "switch", "aria-checked": b.paused ? "false" : "true",
                      "aria-label": "Pause " + b.label, title: locked ? "Locked while a position is open" : "Pause in Telegram: pause " + b.label })));
      c.appendChild(h("div", { cls: "sub", text: statusText(b) + " · today " + (b.count != null ? b.count : "—") + " · " + (b.title || "") +
                                              (b.last_beat ? " · beat " + when(b.last_beat) : "") }));
      c.appendChild(h("div", { cls: "note", text: locked ? "Pause locked while a position is open" : "Read only here. In Telegram: pause " + b.label + " · resume " + b.label }));
      var d = S.decisions[b.name], ul = h("ul", { cls: "dec" });
      if (!d) { for (var k = 0; k < 3; k++) ul.appendChild(h("li", null, sk(16, "width:100%"))); }
      else if (!(d.rows || []).length) ul.appendChild(h("li", null, h("span", { cls: "muted", text: "No decisions yet" })));
      else d.rows.forEach(function (r) {
        ul.appendChild(h("li", { role: r.mint ? "button" : null, onclick: r.mint ? function () { go(b.name === "analyst" || r.action === "kill" ? "audit" : "coin", r.mint); } : null },
          h("span", { cls: "tm", text: hm(r.ts) }), h("span", { cls: "sym", text: sym(r) }), h("span", { cls: "tx", text: r.text || r.action }),
          fomoLink(r.fomo_url, "FOMO")));
      });
      c.appendChild(ul);
      c.appendChild(h("button", { cls: "linkbtn", text: "Settings", onclick: function () { go("account", b.name); } }));
      v.appendChild(c);
    });
  }

  // ================================================================== SEARCH
  function viewSearch(ov) {
    var v = h("div", { cls: "view" });
    var inp = h("input", { cls: "search-input", type: "search", placeholder: "Name, symbol or mint", autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    var nav = h("div", { cls: "nav" }, inp, h("button", { cls: "back", text: "Cancel", onclick: back }));
    var list = h("div", { cls: "list", style: "margin-top:8px" });
    function run() {
      clear(list);
      var q = inp.value.trim().toLowerCase(), coins = (S.search && S.search.coins) || [];
      var hits = coins.filter(function (c) { return !q || (c.symbol || "").toLowerCase().indexOf(q) >= 0 || (c.name || "").toLowerCase().indexOf(q) >= 0 || c.mint.toLowerCase() === q || (q.length >= 4 && c.mint.toLowerCase().indexOf(q) >= 0); }).slice(0, 40);
      if (!S.search) { list.appendChild(h("div", { cls: "empty", text: "Loading…" })); return; }
      if (!hits.length) { list.appendChild(h("div", { cls: "empty", text: q ? "No coin matches \"" + inp.value.trim() + "\"" : "No coins yet" })); return; }
      hits.forEach(function (c) {
        list.appendChild(h("div", { cls: "row", role: "button", onclick: function () { go(c.coin ? "coin" : c.audit ? "audit" : "coin", c.mint); } },
          h("div", { cls: "main" }, h("div", { cls: "t", text: (c.symbol || "—") + (c.name ? " · " + c.name : "") }), h("div", { cls: "s", text: c.mint })),
          h("div", { cls: "v" }, fomoLink(c.fomo_url, "Open on FOMO", "fomo"))));
      });
    }
    inp.addEventListener("input", run);
    v.appendChild(list); ov.appendChild(nav); ov.appendChild(v); run();
    setTimeout(function () { inp.focus(); }, 50);
  }

  // ================================================================== COIN
  function overlayNav(ov, title) {
    ov.appendChild(h("div", { cls: "nav" }, h("button", { cls: "back", onclick: back }, "‹ Back"), h("div", { style: "flex:1;text-align:center;font-weight:600", text: title || "" }), h("span", { style: "width:44px" })));
  }
  function viewCoin(ov, m) {
    var c = S.coin[m], st = S.state || {};
    overlayNav(ov, c && !c.missing ? sym(c) : "");
    var v = h("div", { cls: "view" }); ov.appendChild(v);
    if (!c) { v.appendChild(sk(34, "width:60%;margin-top:8px")); v.appendChild(sk(66, "width:80%;margin-top:14px")); v.appendChild(sk(240, "margin-top:14px")); v.appendChild(sk(64, "margin-top:12px")); return; }
    if (c.missing) { v.appendChild(h("div", { cls: "empty", text: "This coin is not in the published data" })); return; }
    var sh = c.shield || { passed: 0, total: 8 };
    v.appendChild(h("div", { cls: "coin-head" },
      h("div", { cls: "coin-name" }, h("span", { text: c.name || sym(c) }), st.paper || c.paper ? h("span", { cls: "pill paper", text: "PAPER" }) : null),
      h("div", { style: "display:flex;align-items:center;gap:10px;margin-top:6px" },
        h("span", { cls: "muted", text: sym(c) + " · Solana" + (age(c.created_at) ? " · " + age(c.created_at) : "") }),
        h("button", { cls: "shield" + (sh.passed < sh.total ? " bad" : ""), onclick: function () { go("audit", m); }, "aria-label": "Open audit" }, "⛨ " + sh.passed + "/" + sh.total))));
    var pt = price(c.price);
    v.appendChild(h("div", { cls: "price num" + (pt.length > 11 ? " small-digits" : ""), text: pt }));
    if (c.since_entry_pct != null) v.appendChild(h("div", { cls: c.since_entry_pct < 0 ? "neg" : "pos", style: "font-size:17px;margin-top:4px", text: (c.since_entry_pct < 0 ? "▼ " : "▲ ") + Math.abs(c.since_entry_pct).toFixed(2) + "% since entry" }));
    var cv = h("canvas", { cls: "chart", style: "height:240px" }), wrap = h("div", { cls: "chart-wrap" }, cv);
    v.appendChild(wrap);
    requestAnimationFrame(function () { drawCandles(cv, wrap, c); });
    v.appendChild(h("div", { cls: "stats" },
      h("div", { cls: "stat" }, h("div", { cls: "k", text: "Market cap" }), h("div", { cls: "vv", text: big(c.market_cap) })),
      h("div", { cls: "stat" }, h("div", { cls: "k", text: "Liquidity" }), h("div", { cls: "vv", text: big(c.liquidity_usd) })),
      h("div", { cls: "stat" }, h("div", { cls: "k", text: "Holders" }), h("div", { cls: "vv", text: int(c.holders) }))));
    var p = c.position, open = p && !p.closed_at;
    if (p) {
      v.appendChild(h("div", { cls: "poscard" },
        h("div", { style: "font-weight:600", text: open ? "Your position · " + usd(p.size_usd) + " in · " + (c.bought_by || "Executor") : "Closed · " + usd(p.size_usd) + " in · " + (p.pnl_usd != null ? usd(p.pnl_usd, true) : "—") }),
        h("div", { cls: "sub", style: "margin-top:4px", text: open ? (p.value_usd != null ? "Now " + usd(p.value_usd) + " · " : "") + "stop " + price(p.stop_price) + (p.tp_done ? " · take profit done" : "") + (p.trail_active ? " · trail on" : "") : (p.exit_reason || "") + " · " + when(p.closed_at) })));
    }
    var btns = h("div", { cls: "btns" });
    var fu = fomoUrl(c.fomo_url);
    btns.appendChild(fu ? h("a", { cls: "btn grey", href: fu, target: "_blank", rel: "noopener noreferrer" }, "Open on FOMO") : h("button", { cls: "btn grey", disabled: true }, "Open on FOMO"));
    btns.appendChild(h("button", { cls: "btn red", disabled: !open, onclick: function () { sellSheet(c); } }, "Sell now"));
    v.appendChild(btns);
    if (!open) v.appendChild(h("div", { cls: "note", text: "No open position to sell" }));
    if (open && hashParams().sheet === "sell" && $("sheet").hidden) sellSheet(c);     // deep link #..&v=coin&m=..&sheet=sell
  }
  function drawCandles(cv, wrap, c) {
    var dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 360, hh = cv.clientHeight || 240;
    cv.width = Math.round(w * dpr); cv.height = Math.round(hh * dpr);
    var g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    var cs = c.candles || [];
    if (!cs.length) { wrap.appendChild(h("div", { cls: "chart-empty", text: "No prices yet" })); return; }
    var lo = Infinity, hi = -Infinity, ex = c.exit_line && c.exit_line.price;
    cs.forEach(function (k) { lo = Math.min(lo, k[3]); hi = Math.max(hi, k[2]); });
    if (ex) { lo = Math.min(lo, ex); hi = Math.max(hi, ex); }
    if (hi === lo) { hi *= 1.01; lo *= 0.99; }
    var L = 16, Rr = 16, T = 14, B = 14, n = Math.max(cs.length, 20), cw = (w - L - Rr) / n;
    var Y = function (v) { return T + (hh - T - B) * (1 - (v - lo) / (hi - lo)); };
    cs.forEach(function (k, i) {
      var x = L + i * cw + cw / 2, up = k[4] >= k[1], col = up ? "#00d35a" : "#ff453a";
      g.strokeStyle = col; g.lineWidth = 1; g.beginPath(); g.moveTo(x, Y(k[2])); g.lineTo(x, Y(k[3])); g.stroke();
      var y1 = Y(Math.max(k[1], k[4])), y2 = Y(Math.min(k[1], k[4]));
      g.fillStyle = col; g.fillRect(x - Math.max(1, cw * 0.35), y1, Math.max(2, cw * 0.7), Math.max(1, y2 - y1));
    });
    if (ex) {
      g.setLineDash([5, 4]); g.strokeStyle = "#ff9f0a"; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(L, Y(ex)); g.lineTo(w - Rr, Y(ex)); g.stroke(); g.setLineDash([]);
      g.fillStyle = "#ff9f0a"; g.font = "600 11px -apple-system, sans-serif";
      var lab = c.exit_line.label + " " + price(ex); g.fillText(lab, w - Rr - g.measureText(lab).width, Y(ex) - 5);
    }
  }
  function sellSheet(c) {
    var bg = $("sheet-bg"), sh = clear($("sheet")), pick = null;
    function close() { bg.hidden = true; sh.hidden = true; }
    bg.onclick = close;
    var opts = h("div", { cls: "opts" }), confirm = h("button", { cls: "btn red", style: "width:100%;margin-top:14px", disabled: true }, "Confirm sell");
    [25, 50, 100].forEach(function (p) {
      opts.appendChild(h("button", { text: p + "%", onclick: function () {
        pick = p; Array.prototype.forEach.call(opts.children, function (x) { x.className = x.textContent === p + "%" ? "on" : ""; });
        confirm.textContent = "Confirm sell " + p + "% of " + sym(c); } }));
    });
    sh.appendChild(h("div", { cls: "grab" })); sh.appendChild(h("h3", { text: "Sell " + sym(c) }));
    sh.appendChild(opts); sh.appendChild(confirm);
    sh.appendChild(h("div", { cls: "note", style: "text-align:center;margin-top:8px", text: "Read only here. Sell in Telegram: \"sell " + sym(c) + " 100\" (it asks Yes first)." }));
    sh.appendChild(h("button", { cls: "btn grey", style: "width:100%;margin-top:10px", onclick: close }, "Cancel"));
    bg.hidden = false; sh.hidden = false;
  }

  // ================================================================== AUDIT (8 discs, cyan beam)
  function viewAudit(ov, m) {
    var a = S.audit[m];
    overlayNav(ov, a && !a.missing ? "Audit · " + sym(a) : "Audit");
    var v = h("div", { cls: "view" }); ov.appendChild(v);
    if (!a) { var g0 = h("div", { cls: "discs" }); for (var i = 0; i < 8; i++) g0.appendChild(h("div", { cls: "disc" }, sk(58, "width:58px;border-radius:29px"), sk(12, "width:50px"))); v.appendChild(g0); return; }
    if (a.missing) { v.appendChild(h("div", { cls: "empty", text: "No audit published for this coin" })); return; }
    v.appendChild(h("div", { style: "display:flex;align-items:center;gap:10px;margin-top:6px" },
      h("div", { style: "font:700 28px/1.15 var(--display)", text: sym(a) }),
      h("span", { cls: "shield" + (a.passed < a.total ? " bad" : ""), text: "⛨ " + a.passed + "/" + a.total })));
    v.appendChild(h("div", { cls: "sub", text: "Checked " + when(a.checked_at) + (a.score != null ? " · score " + Math.round(a.score) : "") + (a.verdict ? " · " + a.verdict : "") }));
    var grid = h("div", { cls: "discs" }), cells = [];
    (a.layers || []).forEach(function (l) {
      var c = h("div", { cls: "c", text: String(l.layer) });
      cells.push([c, l]);
      grid.appendChild(h("div", { cls: "disc" }, c, h("div", { cls: "n", text: l.name }), h("div", { cls: "vv", text: l.value == null ? "—" : String(l.value) })));
    });
    v.appendChild(grid);
    function result(c, l) { c.classList.remove("reading"); c.className = "c " + (l.pass === true ? "ok" : l.pass === false ? "bad" : "na"); c.textContent = l.pass === true ? "✓" : l.pass === false ? "✕" : "–"; }
    if (REDUCED || viewAudit.seen === m) cells.forEach(function (x) { result(x[0], x[1]); });
    else cells.forEach(function (x, i) { setTimeout(function () { x[0].classList.add("reading"); setTimeout(function () { result(x[0], x[1]); }, 420); }, i * 450); });
    viewAudit.seen = m;
    var so = a.social || {};
    v.appendChild(h("div", { cls: "list social-row" }, h("div", { cls: "row" }, h("div", { cls: "main" },
      h("div", { cls: "t", text: so.on ? (so.text || "Social +" + Math.round(so.pts || 0)) + (so.u15 != null ? " · " + so.u15 + " accounts in 15m" : "") + (so.smart != null ? " · " + so.smart + " top traders hold" : "") : "Social: off" }),
      a.reason ? h("div", { cls: "s", text: a.reason }) : null))));
    var fu = fomoUrl(a.fomo_url);
    v.appendChild(h("div", { cls: "btns" }, fu ? h("a", { cls: "btn grey", href: fu, target: "_blank", rel: "noopener noreferrer" }, "Open on FOMO") : null,
      h("button", { cls: "btn grey", onclick: function () { go("coin", m); } }, "Coin")));
  }

  // ================================================================== ACCOUNT
  function viewAccount(v) {
    var ac = S.account, st = S.state;
    if (!ac || !st) { for (var i = 0; i < 6; i++) v.appendChild(sk(i % 3 ? 56 : 18, "margin-top:" + (i % 3 ? 2 : 20) + "px;" + (i % 3 ? "" : "width:30%"))); return; }
    function group(title, kids) { v.appendChild(h("div", { cls: "group-title", text: title })); v.appendChild(h("div", { cls: "list" }, kids)); }
    var seg = h("div", { cls: "seg" }, h("button", { cls: ac.mode === "PAPER" ? "on" : "", disabled: true, text: "PAPER" }), h("button", { cls: ac.mode === "LIVE" ? "on" : "", disabled: true, text: "LIVE" }));
    group("Mode", [
      h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Trading mode" }), h("div", { cls: "s", text: "Read only here. In Telegram: paper or live (LIVE needs you to type LIVE)" })), seg),
      h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Paper start cash" })), h("input", { cls: "field", type: "text", value: usd(ac.paper_start_cash), disabled: true, "aria-label": "Paper start cash" })),
      h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Free cash now" })), h("span", { cls: "valtext", text: usd(st.cash) }))]);
    var prof = fomoUrl(ac.profile_url), signup = fomoUrl(ac.signup_url || (st.links && st.links.signup));
    group("FOMO", [
      prof ? h("a", { cls: "row", href: prof, target: "_blank", rel: "noopener noreferrer" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Your FOMO profile" }), h("div", { cls: "s", text: "@" + ac.fomo_handle })), h("span", { cls: "ter", text: "›" }))
           : h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Your FOMO profile" }), h("div", { cls: "s", text: "No handle set" }))),
      h("button", { cls: "row", disabled: !signup, onclick: function () { invite(signup); } }, h("div", { cls: "main" }, h("div", { cls: "t", style: "color:var(--blue)", text: "Invite a friend" }), h("div", { cls: "s", text: "Share your invite link" })))]);
    // settings, grouped per bot (slider + exact number). Hosting B is read only: the controls make a draft and show the Telegram command
    var sets = S.settings, want = route().m;
    if (!sets) group("Settings", [h("div", { cls: "row" }, sk(16, "width:100%"))]);
    else (sets.groups || []).forEach(function (g) {
      var rows = (g.settings || []).map(settingRow);
      v.appendChild(h("div", { cls: "group-title", id: "set-" + g.group, text: g.group.charAt(0).toUpperCase() + g.group.slice(1) }));
      v.appendChild(h("div", { cls: "list" }, rows));
    });
    if (want && sets) setTimeout(function () { var e = $("set-" + want); if (e) e.scrollIntoView(); }, 30);
    var cp = h("div", { cls: "seg wide" }, ["off", "24h", "12h", "6h"].map(function (x) { return h("button", { cls: (ac.copy_picks || "off") === x ? "on" : "", disabled: true, text: x === "off" ? "Off" : "Every " + x }); }));
    group("Copy picks", [h("div", { cls: "set" }, h("div", { cls: "top" }, h("span", { cls: "lab", text: "Copy picks" }), h("span", { cls: "rng", text: "time —" })), cp, h("div", { cls: "note", text: "Not added yet (needs the chapter 3 prompt)." })) ]);
    var push = ac.push || {};
    group("Pushes", [
      h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Telegram" }), h("div", { cls: "s", text: (push.connected ? "Connected" : "Not connected") + " · plan B: Telegram only" })), h("i", { cls: "dot" + (push.connected ? " green" : "") })),
      h("button", { cls: "row", disabled: true }, h("div", { cls: "main" }, h("div", { cls: "t", style: "color:var(--ter)", text: "Send test push" }), h("div", { cls: "s", text: "Read only here. Type test in Telegram" })))]);
    group("Watch", [h("div", { cls: "row" }, h("div", { cls: "main" }, h("div", { cls: "t", text: "Watch in Grok Bot" }), h("div", { cls: "s", text: "Open the Grok Bot app and look at your bot's computer" })))]);
    v.appendChild(h("div", { cls: "note", style: "margin:18px 16px 0", text: "Nothing here changes the desk. Move a slider or type a number to get the Telegram command, send it, and tap Yes. Last update " + when(st.updated) + "." }));
  }
  function fmtNum(x) { return String(Math.round(Number(x) * 1e6) / 1e6); }
  function copyText(t, msg) {
    var done = function () { toast(msg || "Copied"); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(done, function () { fallbackCopy(t); done(); });
    else { fallbackCopy(t); done(); }
  }
  // One setting: slider + exact number make a DRAFT (nothing is sent). Under them: the Telegram command that would change it.
  function settingRow(s) {
    var r = h("div", { cls: "set" });
    var num = s.type === "int" || s.type === "float";
    var name = s.key, where = s.where || "telegram";
    var top = h("div", { cls: "top" }, h("span", { cls: "lab", text: s.label || s.key }), num ? h("span", { cls: "rng", text: s.min + "–" + s.max }) : null);
    var field = null, slider = null, cmd = h("button", { cls: "cmd", type: "button" }), hint = h("div", { cls: "note" });
    function cmdText(v) { return "set " + name + " to " + v; }
    function refresh(v) {
      var changed = num && Number(v) !== Number(s.value);
      if (where === "telegram") {
        cmd.textContent = cmdText(num ? fmtNum(v) : (s.type === "bool" ? (s.value ? "false" : "true") : s.type === "enum" ? (s.options || []).join("|") : s.type === "time" ? "HH:MM" : "<value>"));
        cmd.disabled = !num ? true : false;
        cmd.className = "cmd" + (changed ? " draft" : "");
      }
      hint.textContent = changed ? "Draft only, nothing changed. Tap the command to copy it, send it in Telegram, then tap Yes."
        : (s.note || "") + (s.changed && s.default != null ? (s.note ? " " : "") + "Spec default: " + s.default + "." : "");
    }
    if (num) {
      field = h("input", { type: "number", value: String(s.value), min: s.min, max: s.max, step: s.step, "aria-label": s.label || s.key });
      slider = h("input", { type: "range", value: String(s.value), min: s.min, max: s.max, step: s.step, "aria-label": (s.label || s.key) + " slider" });
      field.addEventListener("input", function () { if (field.value !== "") { slider.value = field.value; refresh(field.value); } });
      slider.addEventListener("input", function () { field.value = slider.value; refresh(slider.value); });
      top.appendChild(field);
    } else {
      top.appendChild(h("span", { cls: "valtext", text: s.type === "bool" ? (s.value ? "On" : "Off") : (s.value === "" || s.value == null ? "—" : String(s.value)) }));
    }
    r.appendChild(top);
    if (slider) r.appendChild(slider);
    if (where === "telegram") {
      cmd.addEventListener("click", function () { if (num) copyText(cmd.textContent, "Command copied"); });
      r.appendChild(cmd);
    } else if (!s.note) r.appendChild(h("div", { cls: "cmd off", text: where === "chat" ? "Only in the Grok Bot chat, with you confirming" : "In Telegram: paper or live" }));
    refresh(s.value);
    r.appendChild(hint);
    return r;
  }
  function invite(url) {
    if (!url) return;
    if (navigator.share) { navigator.share({ title: "FOMO", url: url }).catch(function () {}); return; }
    var done = function () { toast("Link copied"); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { fallbackCopy(url); done(); });
    else { fallbackCopy(url); done(); }
  }
  function fallbackCopy(t) { var ta = h("textarea", { style: "position:fixed;opacity:0" }); ta.value = t; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); } catch (e) {} ta.remove(); }

  // ------------------------------------------------------------------ boot
  var key = loadKey();
  if (!key) { S.noKey = true; render(); $("err").hidden = false; $("err").textContent = "Open your private link"; showProblem("No key on this device. Open your private link (the one from the QR code) to unlock the desk."); return; }
  if (!window.crypto || !crypto.subtle) { $("err").hidden = false; $("err").textContent = "This browser cannot decrypt the data"; showProblem("This browser cannot decrypt the desk data.", true); return; }
  back.pushed = false;
  var _push = history.pushState.bind(history);
  history.pushState = function (a, b, c) { back.pushed = true; return _push(a, b, c); };
  render();
  Promise.all([
    crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["decrypt"]),
    crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  ]).then(function (k) {
    cryptoKey = k[0]; hmacKey = k[1];
    refresh(true);
    setInterval(function () { if (document.visibilityState !== "hidden") refresh(false); }, REFRESH_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(false); });
    window.addEventListener("resize", function () { var r = route(); if (r.v === "home" || r.v === "coin") render(); });
  });
})();
