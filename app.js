// FOMO Desk phone app. Reads the data key from the URL fragment (#k=<base64url>),
// keeps it in localStorage, fetches data/state.enc.json and decrypts it with
// WebCrypto AES-256-GCM (12-byte IV, 128-bit tag appended to the ciphertext).
(function () {
  "use strict";
  var STORE = "desk_data_key";
  var REFRESH_MS = 60000;

  function $(id) { return document.getElementById(id); }
  function msg(t) { $("msg").textContent = t; $("msg").hidden = false; }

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

  function loadKey() {
    var m = /(?:^|[#&])k=([A-Za-z0-9_-]+)/.exec(location.hash || "");
    if (m) {
      try {
        var raw = b64ToBytes(m[1]);
        if (raw.length === 32) {
          localStorage.setItem(STORE, bytesToB64url(raw));
          // drop the key from the address bar once stored
          // key stays in the URL so an iPhone Home Screen icon keeps it (Home Screen apps have separate storage)
        }
      } catch (e) {}
    }
    try {
      var k = localStorage.getItem(STORE);
      if (k) { var b = b64ToBytes(k); if (b.length === 32) return b; }
    } catch (e) {}
    return null;
  }

  function list(el, items, empty) {
    el.innerHTML = "";
    if (!items || !items.length) {
      var li = document.createElement("li"); li.className = "empty"; li.textContent = empty;
      el.appendChild(li); return;
    }
    items.forEach(function (it) {
      var li = document.createElement("li");
      li.textContent = typeof it === "string" ? it : JSON.stringify(it);
      el.appendChild(li);
    });
  }

  function show(state) {
    $("mode").textContent = state.mode || "";
    $("cash").textContent = state.cash_label != null ? String(state.cash_label) : String(state.cash);
    $("updated").textContent = state.updated ? new Date(state.updated).toLocaleString() : "";
    list($("positions"), state.positions, "No open positions");
    list($("activity"), state.activity, "No activity yet");
    $("state").hidden = false;
    msg(state.demo ? "Demo data (hosting test)" : "");
    if (!state.demo) $("msg").hidden = true;
    $("foot").textContent = "Refreshes every minute. Last check " + new Date().toLocaleTimeString();
  }

  async function refresh(keyBytes) {
    try {
      var res = await fetch("data/state.enc.json?t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) { msg("Data not available yet (" + res.status + ")"); return; }
      var env = await res.json();
      if (env.v !== 1) { msg("Unknown data format"); return; }
      var key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]);
      var pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64ToBytes(env.iv), tagLength: 128 }, key, b64ToBytes(env.ct));
      show(JSON.parse(new TextDecoder().decode(pt)));
    } catch (e) {
      msg("Could not read the data. Check that you opened your private link.");
    }
  }

  var keyBytes = loadKey();
  if (!keyBytes) {
    $("state").hidden = true;
    msg("Open your private link");
    return;
  }
  if (!window.crypto || !crypto.subtle) { msg("This browser cannot decrypt the data"); return; }
  refresh(keyBytes);
  setInterval(function () { refresh(keyBytes); }, REFRESH_MS);
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) refresh(keyBytes);
  });
})();
