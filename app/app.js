// Roadbook uploader: a web page that runs in Safari on the locked-down iPhone.
//
// Flow: pick files from the SD card → check in location → upload to Google Drive
// (resumable, 8 MB chunks, MD5 verified) → update data/trip.json on GitHub
// (and the encrypted data/molly.enc.json) → tell you it's safe to format the card.
(() => {
  "use strict";

  // ---------- config & storage ----------
  const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
  const CHUNK = 8 * 1024 * 1024;                 // multiple of 256 KB, as Drive requires
  const TZ = "Asia/Ho_Chi_Minh";
  const KDF_ITER = 250000;

  const store = {
    get(k, d) { try { const v = localStorage.getItem("rb." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("rb." + k, JSON.stringify(v)); } catch {} },
    del(k) { try { localStorage.removeItem("rb." + k); } catch {} },
  };
  const DEFAULTS = { clientId: "", folder: "Vietnam Trip", ghOwner: "", ghRepo: "", ghBranch: "main", ghToken: "", mollyPw: "", meEmail: "racejgrinder@gmail.com" };
  const READ_SCOPE = "https://www.googleapis.com/auth/drive.readonly";   // only for listing videos Molly shared
  const CAP = 120;                                                       // hard cap on Molly videos, both ways: 2 minutes
  let cfg = { ...DEFAULTS, ...store.get("cfg", {}) };

  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // fetch that rides out flaky Wi-Fi/cell: retries dropped connections and 5xx/429, up to 4 tries.
  async function fetchR(url, opts, label) {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch(url, opts);
        if ((r.status >= 500 || r.status === 429) && i < 3) { last = new Error(`server ${r.status}`); }
        else return r;
      } catch (e) { last = e; }
      log(`${label}: connection hiccup, retrying (${i + 1})…`);
      await sleep(2000 * 2 ** i);
    }
    throw new Error(`${label}: couldn't connect (${last && last.message}). Check Connection and try again`);
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gb = (n) => n < 1e9 ? `${Math.max(1, Math.round(n / 1e6))} MB` : `${(n / 1e9).toFixed(1)} GB`;
  const fileKey = (f) => `${f.name}|${f.size}`;
  const kindOf = (f) => {
    if (f.type.startsWith("image/") && !/\.orf$/i.test(f.name)) return "photo";
    if (f.type.startsWith("video/")) return "video";
    const ext = f.name.split(".").pop().toLowerCase();
    if (ext === "jpg" || ext === "jpeg") return "photo";
    if (ext === "orf") return "raw";
    if (["avi", "mov", "mp4"].includes(ext)) return "video";
    return null;
  };
  const mimeOf = (f) => f.type || ({ jpg: "image/jpeg", jpeg: "image/jpeg", orf: "image/x-olympus-orf", avi: "video/x-msvideo",
    mov: "video/quicktime", mp4: "video/mp4" }[f.name.split(".").pop().toLowerCase()]) || "application/octet-stream";

  // ---------- navigation ----------
  function show(id) {
    document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== "v-" + id));
    window.scrollTo(0, 0);
    if (id === "home") renderHome();
    if (id === "setup") fillSetup();
    if (id === "net") runChecks();
    if (id === "upload") renderPicked();
    if (id === "inbox") openInbox();
  }
  document.addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { e.preventDefault(); show(go.dataset.go); }
  });

  const todayVN = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  function renderHome() {
    const last = store.get("last");
    $("#st-last").textContent = last
      ? `Last upload ${new Date(last.time).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` +
        (last.place ? ` · ${last.place}` : "") + ` · ${last.photos} photo${last.photos === 1 ? "" : "s"}`
      : "No uploads yet";
    $("#st-last").className = "";
    const sent = store.get("mollyDay") === todayVN();
    $("#st-molly").textContent = sent ? "✓ Molly video sent today" : "○ Molly video not sent today";
    $("#st-molly").className = sent ? "good" : "todo";
    if (!configured()) { $("#st-last").textContent = "Setup not finished"; $("#st-last").className = "todo"; }
    const fresh = newFromMolly();
    $("#inbox-sub").textContent = fresh ? `${fresh} new video${fresh === 1 ? "" : "s"}` : "Videos she sent you";
    $("#inbox-sub").className = fresh ? "todo" : "";
    if (hasRead()) listInbox(true).then(() => { const n = newFromMolly(); if (n) { $("#inbox-sub").textContent = `${n} new video${n === 1 ? "" : "s"}`; $("#inbox-sub").className = "todo"; } }).catch(() => {});
    quickNet();
    warmLocation();
  }
  const configured = () => !!(cfg.clientId && cfg.ghOwner && cfg.ghRepo && cfg.ghToken && cfg.mollyPw.length >= 6);

  // ---------- setup ----------
  function fillSetup() {
    const f = $("#setup-form");
    for (const k of Object.keys(DEFAULTS)) if (f.elements[k]) f.elements[k].value = cfg[k] || "";
  }
  $("#setup-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    for (const k of Object.keys(DEFAULTS)) if (f.elements[k]) cfg[k] = f.elements[k].value.trim();
    // Pasted IDs often carry extra bits: "http://", a trailing "/", spaces.
    cfg.clientId = cfg.clientId.replace(/^https?:\/\//i, "").replace(/[\/\s]+$/g, "").replace(/\s+/g, "");
    f.elements.clientId.value = cfg.clientId;
    if (!cfg.ghBranch) cfg.ghBranch = "main";
    if (!cfg.folder) cfg.folder = "Vietnam Trip";
    store.set("cfg", cfg);
    $("#setup-msg").textContent = !/\.apps\.googleusercontent\.com$/.test(cfg.clientId) ? "Saved, but the client ID should end in .apps.googleusercontent.com"
      : configured() ? "Saved ✓" : "Saved, but something's still missing.";
    if (configured() && cfg.meEmail) ensureInbox().catch(() => {});
  });
  $("#test-github").addEventListener("click", async () => {
    $("#setup-form").requestSubmit();
    try {
      await gh.get("data/trip.json");
      $("#setup-msg").textContent = "GitHub ✓ can read data/trip.json";
    } catch (e) { $("#setup-msg").textContent = "GitHub ✗ " + e.message; }
  });

  // ---------- Google sign-in (popup; must start from a tap) ----------
  const saved = store.get("tok", null);
  let token = saved && saved.t || null, tokenExp = saved && saved.e || 0, tokenRead = !!(saved && saved.r);
  const dropToken = () => { token = null; tokenExp = 0; tokenRead = false; store.del("tok"); };
  const hasRead = () => !!(token && tokenRead && Date.now() < tokenExp - 120000);
  // withRead: also ask for read access, so Roadbook can list the videos Molly shared with you.
  function getToken(withRead) {
    return new Promise((resolve, reject) => {
      if (token && Date.now() < tokenExp - 120000 && (!withRead || tokenRead)) return resolve(token);
      if (!window.google?.accounts?.oauth2) return reject(new Error("Google sign-in didn't load. Check Wi-Fi and reload."));
      const client = google.accounts.oauth2.initTokenClient({
        client_id: cfg.clientId,
        scope: withRead || tokenRead ? `${DRIVE_SCOPE} ${READ_SCOPE}` : DRIVE_SCOPE,
        callback: (r) => {
          if (r.error) return reject(new Error("Google: " + r.error));
          token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
          tokenRead = google.accounts.oauth2.hasGrantedAllScopes(r, READ_SCOPE);
          if (withRead && !tokenRead) return reject(new Error("Google didn't give read access. Tap again and tick the box to let Roadbook see your Google Drive files"));
          store.set("tok", { t: token, e: tokenExp, r: tokenRead });      // reused for the hour, so fewer sign-in pop-ups
          resolve(token);
        },
        error_callback: (e) => reject(new Error(
          e?.type === "popup_failed_to_open" ? "Google sign-in pop-up was blocked. Turn off Settings › Apps › Safari › Block Pop-ups, or open Roadbook in a Safari tab instead of the Home Screen icon"
          : e?.type === "popup_closed" ? "Google sign-in window closed before it finished. Tap Upload again and finish signing in"
          : "Google sign-in " + (e?.type || "failed"))),
      });
      client.requestAccessToken({ prompt: "" });
    });
  }

  // ---------- Drive ----------
  const drive = {
    async api(method, url, body) {
      const r = await fetchR(url, {
        method,
        headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }, "Drive");
      if (r.status === 401) { dropToken(); throw new Error("Google sign-in expired. Tap Upload again to sign back in"); }
      if (!r.ok) throw Object.assign(new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 160)}`), { status: r.status });
      return r.json();
    },

    // Folder shared "anyone with the link" → every file inside is viewable by link too,
    // so photos and Molly's clips need no per-file sharing call.
    async folder(name, parent, shareByLink) {
      const key = `folder:${parent || "root"}:${name}`;
      const cached = store.get(key);
      if (cached) return cached;
      const q = `mimeType='application/vnd.google-apps.folder' and trashed=false and name='${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' and '${parent || "root"}' in parents`;
      const list = await drive.api("GET", "https://www.googleapis.com/drive/v3/files?fields=files(id)&q=" + encodeURIComponent(q));
      let id = list.files?.[0]?.id;
      if (!id) {
        id = (await drive.api("POST", "https://www.googleapis.com/drive/v3/files?fields=id",
          { name, mimeType: "application/vnd.google-apps.folder", parents: [parent || "root"] })).id;
      }
      if (shareByLink) {
        await drive.api("POST", `https://www.googleapis.com/drive/v3/files/${id}/permissions?fields=id`, { role: "reader", type: "anyone" });
      }
      store.set(key, id);
      return id;
    },

    // Opening an upload session needs the Google token; sending the bytes afterwards doesn't.
    // So we open every session up front, and long uploads survive the 1-hour token expiry.
    async startSession(file, name, parent) {
      const r = await fetchR("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,md5Checksum,size", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": mimeOf(file),
          "X-Upload-Content-Length": String(file.size),
        },
        body: JSON.stringify({ name, parents: [parent] }),
      }, "Drive");
      if (r.status === 401) { dropToken(); throw new Error("Google sign-in expired. Tap Upload again to sign back in"); }
      const loc = r.headers.get("Location");
      if (!r.ok || !loc) throw Object.assign(new Error(`Drive couldn't start upload (${r.status})`), { status: r.status });
      return loc;
    },

    // Ask Drive how much of the file it has.
    async status(session, size) {
      const r = await fetch(session, { method: "PUT", headers: { "Content-Range": `bytes */${size}` } });
      if (r.status === 200 || r.status === 201) return { done: await r.json() };
      if (r.status === 308) return { offset: rangeEnd(r) ?? 0 };
      return { gone: true };
    },
  };
  function rangeEnd(r) {
    const rg = r.headers.get("Range");                 // "bytes=0-8388607"
    if (!rg) return null;
    const n = parseInt(rg.split("-").pop(), 10);
    return Number.isFinite(n) ? n + 1 : null;
  }

  async function hashInto(spark, file, from, to) {
    for (let p = from; p < to; p += CHUNK) spark.append(await file.slice(p, Math.min(p + CHUNK, to)).arrayBuffer());
  }

  // Uploads one file through its (already opened) session. Resumes after dropped Wi-Fi.
  // Returns { file: DriveFile, md5: localMD5 }.
  async function sendFile(file, session, onBytes) {
    let spark = new SparkMD5.ArrayBuffer();
    let offset = 0;
    let st = await drive.status(session, file.size).catch(() => ({ offset: 0 }));
    if (st.gone) throw Object.assign(new Error("upload session expired"), { expired: true });
    if (st.done) { await hashInto(spark, file, 0, file.size); onBytes(file.size); return { file: st.done, md5: spark.end() }; }
    offset = st.offset || 0;
    await hashInto(spark, file, 0, offset);
    onBytes(offset);

    let retries = 0;
    while (offset < file.size) {
      const end = Math.min(offset + CHUNK, file.size);
      const buf = await file.slice(offset, end).arrayBuffer();
      let r;
      try {
        r = await fetch(session, { method: "PUT", headers: { "Content-Range": `bytes ${offset}-${end - 1}/${file.size}` }, body: buf });
        if (r.status >= 500 || r.status === 429) throw new TypeError("server busy");
      } catch (e) {
        // Network dropped (fetch throws TypeError). Back off, ask Drive where we are, carry on.
        if (!(e instanceof TypeError)) throw e;
        if (++retries > 10) throw new Error("Wi-Fi kept dropping. Run the upload again to resume.");
        log(`Connection hiccup on ${file.name}, retrying (${retries})…`);
        await sleep(Math.min(60, 2 ** retries) * 1000);
        st = await drive.status(session, file.size).catch(() => ({ offset }));
        if (st.gone) throw Object.assign(new Error("upload session expired"), { expired: true });
        if (st.done) { await hashInto(spark, file, offset, file.size); onBytes(file.size); return { file: st.done, md5: spark.end() }; }
        if (st.offset !== offset) { spark = new SparkMD5.ArrayBuffer(); await hashInto(spark, file, 0, st.offset); offset = st.offset; }
        continue;
      }
      if (r.status === 308) {
        const next = rangeEnd(r) ?? end;
        spark.append(next === end ? buf : buf.slice(0, next - offset));
        offset = next;
        retries = 0;
        onBytes(offset);
      } else if (r.ok) {
        spark.append(buf);
        onBytes(file.size);
        return { file: await r.json(), md5: spark.end() };
      } else if (r.status === 404 || r.status === 410) {
        throw Object.assign(new Error("upload session expired"), { expired: true });
      } else {
        throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 160)}`);
      }
    }
    // zero-byte edge case
    const fin = await drive.status(session, file.size);
    if (fin.done) return { file: fin.done, md5: spark.end() };
    throw new Error("Upload didn't finish");
  }

  // ---------- GitHub (publishes the site's data files) ----------
  const gh = {
    url: (path) => `https://api.github.com/repos/${encodeURIComponent(cfg.ghOwner)}/${encodeURIComponent(cfg.ghRepo)}/contents/${path}`,
    headers: () => ({ Authorization: "Bearer " + cfg.ghToken, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }),
    async get(path) {
      const r = await fetchR(gh.url(path) + `?ref=${encodeURIComponent(cfg.ghBranch)}&t=${Date.now()}`, { headers: gh.headers(), cache: "no-store" }, "GitHub");
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 160)}`);
      const j = await r.json();
      return { text: b64ToText(j.content || ""), sha: j.sha };
    },
    async update(path, message, transform) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const cur = await gh.get(path);
        const next = await transform(cur ? cur.text : null);
        if (next == null) return;                      // nothing to change
        const r = await fetchR(gh.url(path), {
          method: "PUT",
          headers: { ...gh.headers(), "Content-Type": "application/json" },
          body: JSON.stringify({ message, content: textToB64(next), branch: cfg.ghBranch, ...(cur ? { sha: cur.sha } : {}) }),
        }, "GitHub");
        if (r.ok) return;
        if ((r.status === 409 || r.status === 422) && attempt < 2) continue;
        throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 160)}`);
      }
    },
  };
  function textToB64(s) {
    const bytes = new TextEncoder().encode(s);
    let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64ToText(b) { return new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, "")), (c) => c.charCodeAt(0))); }
  const bytesToB64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const b64ToBytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));

  // ---------- Molly's feed encryption (same format as molly/index.html and tools/molly_feed.py) ----------
  async function kdf(password, salt, iter) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: iter, hash: "SHA-256" }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function seal(obj, password) {
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await kdf(password, salt, KDF_ITER),
      new TextEncoder().encode(JSON.stringify(obj))));
    const data = new Uint8Array(12 + ct.length); data.set(iv); data.set(ct, 12);
    return JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iter: KDF_ITER, salt: bytesToB64(salt), data: bytesToB64(data) }, null, 2);
  }
  async function open_(envText, password) {
    const env = JSON.parse(envText), data = b64ToBytes(env.data);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, await kdf(password, b64ToBytes(env.salt), env.iter), data.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  window.RoadbookCrypto = { seal, open: open_ };   // for tests

  // ---------- reading camera files ----------
  // Photo time from EXIF (first "YYYY:MM:DD HH:MM:SS" in the header). Set the camera clock to Vietnam time.
  async function photoDate(file) {
    const head = new TextDecoder("latin1").decode(await file.slice(0, 65536).arrayBuffer());
    const m = head.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (!m) return new Date(file.lastModified);
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);   // camera clock = local time
  }

  // XZ-1 AVI: length from the 'avih' header, thumbnail = first JPEG frame.
  async function probeVideo(file) {
    const u8 = new Uint8Array(await file.slice(0, 6_000_000).arrayBuffer());
    const find = (needle, from = 0) => {
      outer: for (let i = from; i <= u8.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) if (u8[i + j] !== needle[j]) continue outer;
        return i;
      }
      return -1;
    };
    const le32 = (i) => (u8[i] | (u8[i + 1] << 8) | (u8[i + 2] << 16) | (u8[i + 3] << 24)) >>> 0;
    let duration = null, thumb = null;
    const avih = find([0x61, 0x76, 0x69, 0x68]);
    if (avih >= 0 && avih + 28 <= u8.length) {
      const us = le32(avih + 8), frames = le32(avih + 24);
      if (us && frames) duration = (us * frames) / 1e6;
    }
    const movi = find([0x6d, 0x6f, 0x76, 0x69]);
    const soi = find([0xff, 0xd8, 0xff], Math.max(0, movi));
    if (soi >= 0) {
      const eoi = find([0xff, 0xd9], soi + 3);
      if (eoi > soi) thumb = URL.createObjectURL(new Blob([u8.slice(soi, eoi + 2)], { type: "image/jpeg" }));
    }
    return { duration, thumb };
  }

  // ---------- location ----------
  // Returns { loc, err, stale }. Quick network-based fix first, then GPS; falls back to a fix
  // from the last 3 hours so a check-in indoors still lands on the map.
  function fix(opts) {
    return new Promise((res) => {
      if (!navigator.geolocation) return res({ err: "unsupported" });
      navigator.geolocation.getCurrentPosition(
        (p) => res({ loc: { lat: p.coords.latitude, lon: p.coords.longitude, at: Date.now() } }),
        (e) => res({ err: e.code === 1 ? "denied" : e.code === 3 ? "timeout" : "unavailable" }),
        opts);
    });
  }
  async function locate() {
    let r = await fix({ enableHighAccuracy: false, timeout: 15000, maximumAge: 5 * 60 * 1000 });
    if (!r.loc && r.err !== "denied") r = await fix({ enableHighAccuracy: true, timeout: 30000, maximumAge: 30 * 60 * 1000 });
    if (r.loc) { store.set("lastFix", r.loc); return r; }
    const last = store.get("lastFix");
    if (last && Date.now() - last.at < 3 * 3600e3) return { loc: last, stale: true, err: r.err };
    return r;
  }
  function whyNoFix(err) {
    if (err === "denied") return "Location is blocked for Roadbook. Fix: Settings › Privacy & Security › Location Services (on) › Safari Websites › While Using the App. Then in Safari tap aA › Website Settings › Location › Allow";
    if (err === "unsupported") return "This browser can't share location";
    return "No GPS fix (weak signal, often indoors). Step outside or near a window and tap Check in again";
  }
  // Warms the GPS when the app opens, if location is already allowed (never triggers a prompt).
  async function warmLocation() {
    try {
      const p = await navigator.permissions?.query({ name: "geolocation" });
      if (p && p.state === "granted") fix({ enableHighAccuracy: false, timeout: 20000, maximumAge: 10 * 60 * 1000 }).then((r) => r.loc && store.set("lastFix", r.loc));
    } catch {}
  }
  async function placeName(loc) {
    try { return window.placeName ? await window.placeName(loc.lat, loc.lon) : null; } catch { return null; }
  }


  // ---------- connection ----------
  async function reach(url, opts = {}) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const t0 = performance.now();
    try { await fetch(url, { mode: "no-cors", cache: "no-store", signal: ctl.signal, ...opts }); return Math.round(performance.now() - t0); }
    catch { return null; } finally { clearTimeout(t); }
  }
  async function quickNet() {
    const el = $("#st-net");
    if (!navigator.onLine) { el.textContent = "✗ Offline"; el.className = "bad"; return; }
    const ms = await reach("https://www.googleapis.com/generate_204");
    el.textContent = ms == null ? "✗ No internet" : "✓ Online";
    el.className = ms == null ? "bad" : "good";
  }
  async function runChecks() {
    const box = $("#checks");
    const items = [
      ["Connected to a network", async () => navigator.onLine],
      ["Internet works (not stuck on a Wi-Fi login page)", async () => (await reach("https://www.googleapis.com/generate_204")) != null],
      ["Google Drive reachable", async () => (await reach("https://www.googleapis.com/discovery/v1/apis?name=drive")) != null],
      ["Website (GitHub) reachable", async () => (await reach("https://api.github.com/zen")) != null],
      ["Location works", async () => {
        let st = "unknown";
        try { st = (await navigator.permissions.query({ name: "geolocation" })).state; } catch {}
        const r = await fix({ enableHighAccuracy: false, timeout: 15000, maximumAge: 0 });
        if (r.loc) { store.set("lastFix", r.loc); return true; }
        throw new Error(`${r.err}, Safari says "${st}"`);
      }],
    ];
    box.innerHTML = items.map(([t]) => `<li>… ${esc(t)}</li>`).join("");
    const lis = box.querySelectorAll("li");
    await Promise.all(items.map(async ([t, fn], i) => {
      let ok = false, why = "";
      try { ok = await fn(); } catch (e) { why = e.message; }
      lis[i].textContent = `${ok ? "✓" : "✗"} ${t}${why ? ` (${why})` : ""}`; lis[i].className = ok ? "good" : "bad";
    }));
  }
  $("#recheck").addEventListener("click", runChecks);
  window.addEventListener("online", () => { if (!$("#v-home").hidden) quickNet(); });
  window.addEventListener("offline", () => { if (!$("#v-home").hidden) quickNet(); });

  // ---------- picking photos ----------
  let picked = [];                 // [{file, kind, key, source}]
  let skippedCount = 0;

  // When a file was taken: EXIF for photos, file date for videos. "Today" = since midnight, phone's local time.
  async function takenAt(file, kind) {
    try { if (kind === "photo") return await photoDate(file); } catch {}
    return new Date(file.lastModified);
  }
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const toSend = () => picked.filter((x) => x.today || $("#include-older").checked);

  async function addFiles(list, source) {
    const ledger = new Set(store.get("ledger", []));
    const have = new Set(picked.map((x) => x.key));
    const now = new Date();
    $("#counts").innerHTML = `<div class="reading">Reading dates…</div>`;
    let empty = 0;
    for (const file of list) {
      const kind = kindOf(file);
      if (!kind) continue;
      // iOS sometimes hands over empty copies when a big batch is picked off the SD card.
      if (!file.size) { empty++; continue; }
      const key = fileKey(file);
      if (ledger.has(key)) { skippedCount++; continue; }
      if (have.has(key)) continue;
      have.add(key);
      const taken = await takenAt(file, kind);
      picked.push({ file, kind, key, source, taken, today: sameDay(taken, now) || taken > now });
    }
    const w = $("#empty-warn");
    if (empty) {
      w.textContent = `✗ The iPhone handed over ${empty} empty file${empty === 1 ? "" : "s"} (0 bytes), so ${empty === 1 ? "it was" : "they were"} left out. Pick ${empty === 1 ? "it" : "them"} again in smaller batches of about 20.`;
      w.hidden = false;
    } else w.hidden = true;
    renderPicked();
  }
  $("#card-files").addEventListener("change", async (e) => { const f = [...e.target.files]; e.target.value = ""; await addFiles(f, "card"); });
  $("#roll-files").addEventListener("change", async (e) => { const f = [...e.target.files]; e.target.value = ""; await addFiles(f, "roll"); });
  $("#include-older").addEventListener("change", () => renderPicked());
  $("#clear-picked").addEventListener("click", () => { picked = []; skippedCount = 0; $("#empty-warn").hidden = true; $("#include-older").checked = false; renderPicked(); });

  function renderPicked() {
    const send = toSend();
    const n = (k) => send.filter((x) => x.kind === k).length;
    const total = send.reduce((s, x) => s + x.file.size, 0);
    const older = picked.filter((x) => !x.today).length;
    const label = $("#include-older").checked ? "" : " today";
    $("#counts").innerHTML = `<div><dt>Photos${label}</dt><dd>${n("photo")}</dd></div><div><dt>Videos${label}</dt><dd>${n("video")}</dd></div><div><dt>Size</dt><dd>${gb(total)}</dd></div>`;
    $("#older-wrap").hidden = !older;
    $("#older-count").textContent = `${older} file${older === 1 ? " is" : "s are"} from before today and not uploaded yet`;
    $("#skipped").textContent = skippedCount ? `${skippedCount} already in Drive, skipped.` : "";
    $("#clear-picked").hidden = !picked.length;
    $("#start").disabled = !send.length;
    const minutes = (total * 8) / 10e6 / 60;
    $("#eta").textContent = !picked.length ? "Add photos first"
      : !send.length ? "Nothing from today. Tick the box above to send the older ones"
      : `${n("video") ? "Videos stay private in Drive. " : ""}` +
        (minutes < 2 ? "About a minute on decent Wi-Fi" : minutes < 90 ? `About ${Math.round(minutes)} min on decent Wi-Fi` : `About ${(minutes / 60).toFixed(1)} hours on decent Wi-Fi`);
  }

  // ---------- shared progress UI ----------
  function log(msg, cls) {
    const li = document.createElement("li");
    li.textContent = msg; if (cls) li.className = cls;
    $("#log").appendChild(li);
  }
  function progress(title, done, total, sub) {
    $("#p-title").textContent = title;
    $("#p-bar").style.width = total ? `${Math.min(100, (done / total) * 100).toFixed(1)}%` : "0%";
    if (sub != null) $("#p-sub").textContent = sub;
  }
  // Keep the screen on during a run. Safari's wake lock drops whenever the page is hidden,
  // and older iPhones / Home Screen apps don't honour it, so a muted looping video backs it up.
  let wakeLock = null, awake = false, awakeVid = null;
  async function lockOn() {
    try { if (navigator.wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); return true; } } catch {}
    return false;
  }
  function keepAwake() {
    awake = true;
    if (!awakeVid) {
      awakeVid = document.createElement("video");
      Object.assign(awakeVid, { src: "keepawake.mp4", muted: true, loop: true, playsInline: true });
      awakeVid.setAttribute("playsinline", ""); awakeVid.setAttribute("muted", "");
      awakeVid.style.cssText = "position:fixed;width:1px;height:1px;opacity:0.01;pointer-events:none;bottom:0;left:0";
      document.body.appendChild(awakeVid);
    }
    awakeVid.play().catch(() => {});        // runs inside the tap that started the upload
    lockOn();
  }
  function letSleep() {
    awake = false;
    try { wakeLock?.release(); } catch {}
    wakeLock = null;
    try { awakeVid?.pause(); } catch {}
  }
  document.addEventListener("visibilitychange", () => {
    if (awake && document.visibilityState === "visible") { lockOn(); awakeVid?.play().catch(() => {}); }
  });
  async function beginRun(title) {
    $("#log").innerHTML = ""; $("#p-done").hidden = true; $("#p-keep").hidden = false; $("#p-sub").textContent = "";
    progress(title, 0, 1, "");
    show("progress");
    keepAwake();
  }
  function endRun(title, box) {
    letSleep();
    $("#p-keep").hidden = true;
    $("#p-done").hidden = false;
    $("#p-title").textContent = title;
    $("#p-bar").style.width = "100%";
    const fb = $("#format-box");
    fb.hidden = !box;
    if (box) { fb.className = "format" + (box.bad ? " notyet" : ""); fb.innerHTML = box.html; }
  }

  async function driveFolders() {
    const root = await drive.folder(cfg.folder, null, false);
    return {
      photo: await drive.folder("Photos (public)", root, true),
      video: await drive.folder("Videos (private)", root, false),
      raw: await drive.folder("RAW (private)", root, false),
      molly: await drive.folder("Molly (link only)", root, true),
    };
  }
  // Opens every upload session. If a Drive folder was moved or deleted (404), forget the
  // cached folder and session ids and try once more from scratch.
  async function openSessions(files) {
    for (let attempt = 0; ; attempt++) {
      try {
        const f = await driveFolders();
        for (const x of files) Object.assign(x, await sessionFor(x, f[x.kind]));
        return;
      } catch (e) {
        if (attempt || e.status !== 404) throw e;
        log("Drive folder changed. Finding it again…");
        try { Object.keys(localStorage).filter((k) => k.startsWith("rb.folder:") || k.startsWith("rb.sess:")).forEach((k) => localStorage.removeItem(k)); } catch {}
      }
    }
  }
  // Opens the upload session (needs the Google token) or reuses one from an interrupted run.
  async function sessionFor(x, parent) {
    const sk = "sess:" + x.key + ":" + parent;
    let s = store.get(sk);
    if (!s) {
      const day = new Date(x.file.lastModified).toLocaleDateString("en-CA", { timeZone: TZ });
      s = await drive.startSession(x.file, `${day}_${x.file.name}`, parent);
      store.set(sk, s);
    }
    return { session: s, storeKey: sk };
  }
  // Uploads + verifies one file. Throws on any mismatch.
  async function uploadOne(x, onBytes) {
    let res;
    try { res = await sendFile(x.file, x.session, onBytes); }
    catch (e) {
      if (e.expired) { store.del(x.storeKey); throw new Error("upload session expired. Run it again and it will start fresh"); }
      throw e;
    }
    const remote = res.file.md5Checksum;
    if (remote ? remote !== res.md5 : String(res.file.size) !== String(x.file.size)) throw new Error("checksum didn't match. Run it again");
    store.del(x.storeKey);
    return res.file;
  }
  const remember = (key) => { const l = store.get("ledger", []); l.push(key); store.set("ledger", l); };

  // ---------- upload photos & check in ----------
  $("#start").addEventListener("click", () => startUpload($("#note").value.trim()));
  $("#checkin-only").addEventListener("click", () => { picked = []; skippedCount = 0; startUpload(""); });

  function startUpload(note) {
    if (!configured()) { show("setup"); $("#setup-msg").textContent = "Fill this in first."; return; }
    const sending = toSend();
    const tokenP = sending.length ? getToken() : Promise.resolve(null);   // must start inside the tap (Google popup)
    beginRun(sending.length ? "Signing in to Google…" : "Getting a GPS fix…");
    uploadRun(tokenP, note).catch((e) => {
      log("✗ " + e.message, "bad");
      endRun("Didn't finish", picked.some((x) => x.source === "card") ? { bad: true, html: "<b>Don't format the card yet.</b>Run the upload again. Finished files are skipped and interrupted ones resume." } : null);
    });
  }

  async function uploadRun(tokenP, note) {
    const locP = locate();
    await tokenP;
    const sending = toSend();
    const files = [...sending.filter((x) => x.kind === "photo"), ...sending.filter((x) => x.kind !== "photo")];

    if (files.length) {
      progress("Preparing Drive…", 0, 1);
      await openSessions(files);
    }

    progress("Getting a GPS fix…", 0, 1);
    const L = await locP, loc = L.loc || null;
    const place = loc ? await placeName(loc) : null;
    if (loc) log(`Checked in: ${place || `${loc.lat.toFixed(3)}, ${loc.lon.toFixed(3)}`}${L.stale ? ` (location from ${Math.max(1, Math.round((Date.now() - loc.at) / 60000))} min ago)` : ""}`, "good");
    else log("✗ " + whyNoFix(L.err) + (files.length || note ? ". Posting without a location." : ""), "bad");
    if (!files.length && !loc && !note) { endRun("Didn't check in", null); return; }

    const total = files.reduce((s, x) => s + x.file.size, 0);
    let done = 0, failed = 0, published = false;
    const photos = [];
    for (let i = 0; i < files.length; i++) {
      const x = files[i];
      if (x.kind !== "photo" && !published) { await publishTrip(photos, loc, place, note); published = true; }
      const base = done, label = `Uploading ${i + 1} of ${files.length}`;
      progress(label, base, total, `${x.file.name} · ${gb(base)} of ${gb(total)}`);
      try {
        const df = await uploadOne(x, (b) => progress(label, base + b, total, `${x.file.name} · ${gb(base + b)} of ${gb(total)}`));
        remember(x.key);
        x.done = true;
        if (x.kind === "photo") photos.push({ id: df.id, taken: (await photoDate(x.file)).toISOString() });
        log(`✓ ${x.file.name}`, "good");
      } catch (e) { failed++; log(`✗ ${x.file.name}: ${e.message}`, "bad"); }
      done = base + x.file.size;
    }
    progress("Updating the trip page…", 1, 1, "");
    if (!published) await publishTrip(photos, loc, place, note);

    if (files.length) store.set("last", { time: new Date().toISOString(), place, photos: photos.length });
    log(`Done: ${photos.length} photo${photos.length === 1 ? "" : "s"}${failed ? `, ${failed} failed` : ""}.`, failed ? "bad" : "good");

    const fromCard = picked.some((x) => x.source === "card");
    const leftOnCard = picked.filter((x) => x.source === "card" && !x.done).length;
    picked = picked.filter((x) => !x.done); skippedCount = 0;
    $("#note").value = "";
    let box = null;
    if (fromCard && failed) box = { bad: true, html: "<b>Don't format the card yet.</b>Some files didn't make it. Run the upload again. Finished files are skipped and interrupted ones resume." };
    else if (fromCard && leftOnCard) box = { bad: true, html: `<b>Don't format the card yet.</b>${leftOnCard} older file${leftOnCard === 1 ? " is" : "s are"} still only on the card. Pick the card again, tick <b>Include older files</b>, and upload before formatting.` };
    else if (fromCard) box = { html: "<b>✓ Safe to clear the card.</b>Every file on the card is in Drive and its checksum matches. On the camera, use <b>Format</b> in the setup (wrench) menu." };
    endRun(failed ? "Finished with problems" : "All done", box);
  }

  async function publishTrip(photos, loc, place, note) {
    const r2 = (n) => Math.round(n * 100) / 100;     // ~1 km precision on the public page
    if (!loc && !photos.length && !note) return;
    const checkin = { id: crypto.randomUUID(), time: new Date().toISOString(), lat: loc ? r2(loc.lat) : null, lon: loc ? r2(loc.lon) : null,
      place, note: note || null, photos };
    try {
      await gh.update("data/trip.json", `Check-in: ${place || "on the road"}`, (text) => {
        let feed = { checkins: [] };
        try { if (text) feed = JSON.parse(text); } catch {}
        feed.checkins = feed.checkins || [];
        feed.checkins.push(checkin);
        feed.updated = new Date().toISOString();
        return JSON.stringify(feed, null, 2);
      });
      log("Trip page updated.", "good");
    } catch (e) {
      log(`✗ Couldn't update the trip page (${e.message}). Photos are safe in Drive.`, "bad");
    }
  }

  // ---------- Molly's daily video ----------
  let mollyClip = null;   // {file, key, duration}
  $("#molly-file").addEventListener("change", (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    mollyClip = { file, key: "molly|" + fileKey(file), kind: "video", duration: null };
    const v = $("#molly-video");
    v.src = URL.createObjectURL(file);
    $("#molly-preview").hidden = false;
    $("#molly-pick-label").textContent = "Choose a different video";
    $("#molly-size").textContent = gb(file.size);
    $("#molly-send").disabled = true;
    $("#molly-len").textContent = "Checking length…"; $("#molly-len").className = "small muted";
    const clip = mollyClip;
    const setLen = (d) => {
      if (mollyClip !== clip || clip.duration != null) return;
      clip.duration = d;
      const s = Math.round(d);
      const txt = s < 60 ? `${s} seconds` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      const over = s > CAP;
      $("#molly-len").textContent = over ? `${txt}. Over the 2:00 limit, so it can't be sent. Trim it in Photos (Edit, drag the ends) and choose it again.` : txt;
      $("#molly-len").className = "small " + (over ? "bad" : "muted");
      $("#molly-send").disabled = over;
    };
    const cantRead = () => {
      if (mollyClip !== clip || clip.duration != null) return;
      $("#molly-len").textContent = "Couldn't read how long this video is, so it can't be sent. Trim or re-save it in Photos and try that copy.";
      $("#molly-len").className = "small bad";
    };
    v.onloadedmetadata = () => { if (isFinite(v.duration)) setLen(v.duration); };
    if (/\.avi$/i.test(file.name)) {          // Safari can't preview AVI; read the length from the header instead
      probeVideo(file).then((p) => { if (p.duration) setLen(p.duration); else cantRead(); if (p.thumb) v.poster = p.thumb; }).catch(cantRead);
    } else {
      v.onerror = cantRead;
      setTimeout(cantRead, 15000);
    }
  });

  $("#molly-send").addEventListener("click", () => {
    if (!configured()) { show("setup"); $("#setup-msg").textContent = "Fill this in first."; return; }
    if (!mollyClip || mollyClip.duration == null || Math.round(mollyClip.duration) > CAP) return;
    const tokenP = getToken();
    beginRun("Signing in to Google…");
    mollyRun(tokenP, mollyClip).catch((e) => { log("✗ " + e.message, "bad"); endRun("Didn't send", null); });
  });

  async function mollyRun(tokenP, clip) {
    const locP = locate();
    await tokenP;
    progress("Preparing…", 0, 1);
    await openSessions([Object.assign(clip, { kind: "molly" })]);
    progress("Sending to Molly…", 0, clip.file.size, "");
    const df = await uploadOne(clip, (b) => progress("Sending to Molly…", b, clip.file.size, `${gb(b)} of ${gb(clip.file.size)}`));
    log("✓ Video uploaded", "good");
    const loc = (await locP).loc || null;
    const place = loc ? await placeName(loc) : null;
    await gh.update("data/molly.enc.json", "Update", async (text) => {
      const feed = text ? await open_(text, cfg.mollyPw) : { clips: [] };
      feed.clips = (feed.clips || []).concat([{ id: df.id, recorded: new Date(clip.file.lastModified).toISOString(),
        duration: clip.duration, place, lat: loc?.lat ?? null, lon: loc?.lon ?? null }]);
      if (cfg.meEmail) feed.inbox = inboxInfo();
      return seal(feed, cfg.mollyPw);
    }).catch((e) => { throw new Error(e.name === "OperationError" ? "Molly's page password doesn't match the one used before" : e.message); });
    store.set("mollyDay", todayVN());
    log("✓ Added to Molly's page", "good");
    mollyClip = null;
    $("#molly-preview").hidden = true;
    $("#molly-pick-label").textContent = "Record or choose video";
    endRun("Sent", null);
  }

  // ---------- videos from Molly ----------
  // Molly's page uploads to her own Google Drive and shares each video with cfg.meEmail.
  // Her page learns where to send (client ID + your Gmail) from the encrypted feed.
  const inboxInfo = () => ({ clientId: cfg.clientId, to: cfg.meEmail });
  async function ensureInbox() {
    await gh.update("data/molly.enc.json", "Update", async (text) => {
      const feed = text ? await open_(text, cfg.mollyPw) : { clips: [] };
      const want = inboxInfo();
      if (feed.inbox && feed.inbox.clientId === want.clientId && feed.inbox.to === want.to) return null;
      feed.inbox = want;
      return seal(feed, cfg.mollyPw);
    });
  }
  let inboxFiles = store.get("inboxFiles", []);   // [{id, name, created, recorded, duration, who}]
  const newFromMolly = () => { const seen = store.get("inboxSeen", ""); return inboxFiles.filter((f) => f.created > seen).length; };
  async function listInbox(quiet) {
    const q = "sharedWithMe and trashed=false and appProperties has { key='roadbook' and value='toRace' }";
    const fields = "files(id,name,createdTime,appProperties,videoMediaMetadata(durationMillis),owners(displayName))";
    const r = await fetchR("https://www.googleapis.com/drive/v3/files?pageSize=200&orderBy=createdTime%20desc&fields=" + encodeURIComponent(fields) + "&q=" + encodeURIComponent(q),
      { headers: { Authorization: "Bearer " + token } }, "Drive");
    if (r.status === 401) { dropToken(); throw new Error("Google sign-in expired. Tap Check for videos"); }
    if (!r.ok) throw new Error(`Drive ${r.status}: ${(await r.text()).slice(0, 160)}`);
    const j = await r.json();
    inboxFiles = (j.files || []).map((f) => ({
      id: f.id, name: f.name, created: f.createdTime,
      recorded: f.appProperties?.recorded || f.createdTime,
      duration: f.videoMediaMetadata?.durationMillis ? f.videoMediaMetadata.durationMillis / 1000 : +f.appProperties?.duration || null,
      who: f.owners?.[0]?.displayName || "Molly",
    }));
    store.set("inboxFiles", inboxFiles);
    if (!quiet) renderInbox();
  }
  function renderInbox() {
    const box = $("#inbox-list");
    const seen = store.get("inboxSeen", "");
    const key = (window.ROADBOOK || {}).driveApiKey || "";
    if (!inboxFiles.length) { box.innerHTML = `<p class="muted small">Nothing yet.</p>`; return; }
    box.innerHTML = inboxFiles.map((f) => {
      const t = new Date(f.recorded);
      const when = t.toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const len = f.duration ? `${Math.floor(Math.round(f.duration) / 60)}:${String(Math.round(f.duration) % 60).padStart(2, "0")}` : "";
      const id = encodeURIComponent(f.id);
      const player = key
        ? `<video controls playsinline preload="metadata" data-id="${id}" src="https://www.googleapis.com/drive/v3/files/${id}?alt=media&key=${encodeURIComponent(key)}"></video>`
        : `<iframe src="https://drive.google.com/file/d/${id}/preview" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>`;
      return `<article><div class="clip-head"><b>${esc(when)}${f.created > seen ? `<span class="new">NEW</span>` : ""}</b><span>${esc(len)}</span></div>${player}</article>`;
    }).join("");
    box.querySelectorAll("video").forEach((v) => v.addEventListener("error", () => {
      v.outerHTML = `<iframe src="https://drive.google.com/file/d/${v.dataset.id}/preview" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
    }, { once: true }));
    if (inboxFiles[0]) store.set("inboxSeen", inboxFiles[0].created);
  }
  function openInbox() {
    renderInbox();
    $("#inbox-msg").textContent = "Videos Molly sends from her page show up here.";
    if (hasRead()) listInbox(false).catch((e) => { $("#inbox-msg").textContent = "✗ " + e.message; });
    if (!configured() || !cfg.meEmail) { $("#inbox-on").textContent = "✗ Molly's send button is off: finish Setup (including Your Gmail) first."; $("#inbox-on").className = "small bad"; return; }
    $("#inbox-on").textContent = "Turning on Molly's send button…"; $("#inbox-on").className = "small muted";
    ensureInbox().then(() => { $("#inbox-on").textContent = "✓ Molly's page has its Send Race a video button. She may need to reload it."; $("#inbox-on").className = "small good"; })
      .catch((e) => { $("#inbox-on").textContent = "✗ Couldn't turn on Molly's send button: " + (e.name === "OperationError" ? "Molly's page password in Setup doesn't match her page" : e.message); $("#inbox-on").className = "small bad"; });
  }
  $("#inbox-load").addEventListener("click", () => {
    if (!configured()) { show("setup"); $("#setup-msg").textContent = "Fill this in first."; return; }
    const tokenP = getToken(true);                 // inside the tap: Google pop-up
    $("#inbox-msg").textContent = "Checking…";
    tokenP.then(() => listInbox(false)).then(() => {
      $("#inbox-msg").textContent = inboxFiles.length ? `${inboxFiles.length} video${inboxFiles.length === 1 ? "" : "s"} from Molly.` : "Nothing from Molly yet.";
    }).catch((e) => { $("#inbox-msg").textContent = "✗ " + e.message; });
  });

  show("home");
})();
