// Trip page: map + check-in feed. Data comes from data/trip.json, which Roadbook updates on every upload.
(function () {
  const TZ = "Asia/Ho_Chi_Minh";
  const PER_ENTRY = 9;
  const THUMB = 400, FULL = 1600;      // grid tiles / full-screen photos (px wide)
  const REFRESH_MS = 2 * 60 * 1000;

  const photoURL = window.ROADBOOK_PHOTO_URL ||
    ((id, w) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${w}`);
  const photoFallback = (id, w) => `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=w${w}`;

  const fmtDate = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" });
  const fmtTime = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ago = (d) => {
    const m = Math.max(0, (Date.now() - d) / 6e4);
    if (m < 2) return "just now";
    if (m < 60) return `${Math.round(m)}m ago`;
    if (m < 48 * 60) return `${Math.round(m / 60)}h ago`;
    return `${Math.round(m / 1440)}d ago`;
  };

  // ---------- map ----------
  let map, routeLine, markers = {}, lastSig = "";
  function initMap() {
    if (!window.L) return;
    map = L.map("map", { zoomControl: true, attributionControl: true, worldCopyJump: true }).setView([16.2, 106.6], 5);
    // OpenStreetMap's own tiles: free, no API key. Darkened with a CSS filter (see .leaflet-tile-pane in style.css).
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
  }

  function drawMap(chrono) {
    if (!map) return;
    Object.values(markers).forEach((m) => m.remove());
    markers = {};
    routeLine?.remove();
    const pts = chrono.filter((c) => c.lat != null && c.lon != null);
    if (!pts.length) return;
    const latlngs = pts.map((c) => [c.lat, c.lon]);
    routeLine = L.polyline(latlngs, { color: "#f2a33a", weight: 2.5, opacity: .8, dashArray: "1 6", lineCap: "round" }).addTo(map);
    pts.forEach((c, i) => {
      const latest = i === pts.length - 1;
      const cover = c.photos?.[0];
      const html = cover
        ? `<div class="mk${latest ? " latest" : ""}" style="background-image:url('${photoURL(cover.id, 120)}')"></div>`
        : `<div class="mk dot${latest ? " latest" : ""}"></div>`;
      const size = cover ? 40 : 14;
      const m = L.marker([c.lat, c.lon], {
        icon: L.divIcon({ className: "", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
        zIndexOffset: latest ? 1000 : i,
      }).addTo(map);
      m.on("click", () => select(c.id, true));
      markers[c.id] = m;
    });
    frame(latlngs);
  }
  // Frame the latest stop and the one before it. If the previous stop is far away
  // (another country, like home before the flight), just zoom in on the latest.
  const km = (a, b) => {
    const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  };
  function frame(latlngs) {
    const last = latlngs[latlngs.length - 1], prev = latlngs[latlngs.length - 2];
    if (prev && km(prev, last) < 1500) map.fitBounds([prev, last], { padding: [60, 60], maxZoom: 11 });
    else map.setView(last, 11);
  }

  // ---------- feed ----------
  let entries = [], gallery = [];
  const expanded = new Set();          // check-ins showing all their photos
  function select(id, fromMap) {
    document.querySelectorAll(".entry").forEach((e) => e.classList.toggle("active", e.dataset.id === id));
    document.querySelectorAll(".mk").forEach((e) => e.classList.remove("hi"));
    const c = entries.find((x) => x.id === id);
    const m = markers[id];
    if (m) { m.getElement()?.querySelector(".mk")?.classList.add("hi"); }
    if (c?.lat != null && map) map.flyTo([c.lat, c.lon], Math.max(map.getZoom(), 9), { duration: .8 });
    if (fromMap) document.querySelector(`.entry[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function render(feed) {
    entries = (feed.checkins || []).map((c) => ({ ...c, time: new Date(c.time) })).sort((a, b) => b.time - a.time);

    const live = $("#live");
    if (entries.length) {
      live.classList.toggle("on", Date.now() - entries[0].time < 36 * 36e5);
      live.querySelector("span").textContent = `${entries[0].place || "On the road"} · ${ago(entries[0].time)}`;
    } else {
      live.querySelector("span").textContent = "Not on the road yet";
    }

    drawMap(entries.slice().reverse());
    renderFeed();
    fillPlaces();
  }

  function renderFeed() {
    const box = $("#feed");
    if (!entries.length) { box.innerHTML = `<p class="empty">No check-ins yet.</p>`; return; }
    gallery = [];
    box.innerHTML = entries.map((c) => {
      const photos = (c.photos || []).slice().sort((a, b) => new Date(a.taken || 0) - new Date(b.taken || 0));
      const start = gallery.length;
      photos.forEach((p) => gallery.push({ ...p, place: c.place, cid: c.id }));
      const open = expanded.has(c.id);
      const shown = open ? photos : photos.slice(0, PER_ENTRY);
      const extra = photos.length - shown.length;
      return `
        <article class="entry" data-id="${esc(c.id)}">
          <div class="entry-head">
            <h2 class="place">${esc(c.place || "Somewhere")}</h2>
            <span class="when">${fmtDate.format(c.time)} · ${fmtTime.format(c.time)}</span>
          </div>
          ${c.note ? `<p class="note">${esc(c.note)}</p>` : ""}
          ${photos.length ? `<div class="grid">${shown.map((p, i) => `
            ${i === shown.length - 1 && extra > 0
              ? `<button data-more="${esc(c.id)}" aria-label="Show all ${photos.length} photos">
              <img loading="lazy" data-id="${esc(p.id)}" src="${photoURL(p.id, THUMB)}" alt="">
              <span class="more">+${extra}</span></button>`
              : `<button data-i="${start + i}" aria-label="Open photo">
              <img loading="lazy" data-id="${esc(p.id)}" src="${photoURL(p.id, THUMB)}" alt=""></button>`}`).join("")}</div>
          ${open && photos.length > PER_ENTRY ? `<button class="fewer" data-fewer="${esc(c.id)}">Show fewer</button>` : ""}`
          : `<p class="ping">Location only</p>`}
        </article>`;
    }).join("");

    box.querySelectorAll("img[data-id]").forEach((img) => {
      img.addEventListener("load", () => img.classList.add("ok"));
      img.addEventListener("error", () => { if (!img.dataset.r) { img.dataset.r = 1; img.src = photoFallback(img.dataset.id, THUMB); } });
    });
    box.querySelectorAll(".entry").forEach((el) => el.addEventListener("click", (e) => {
      const more = e.target.closest("[data-more]");
      if (more) { expanded.add(more.dataset.more); renderFeed(); return; }
      const fewer = e.target.closest("[data-fewer]");
      if (fewer) {
        expanded.delete(fewer.dataset.fewer); renderFeed();
        document.querySelector(`.entry[data-id="${CSS.escape(fewer.dataset.fewer)}"]`)?.scrollIntoView({ block: "nearest" });
        return;
      }
      const btn = e.target.closest(".grid button[data-i]");
      if (btn) { openLightbox(+btn.dataset.i); return; }
      select(el.dataset.id, false);
    }));
  }

  // ---------- place names missing from a check-in (the lookup failed on the road) ----------
  const placeCache = (() => { try { return JSON.parse(localStorage.getItem("rb.places") || "{}"); } catch { return {}; } })();
  async function fillPlaces() {
    if (!window.placeName) return;
    for (const c of entries) {
      if (c.place || c.lat == null) continue;
      const k = `${c.lat},${c.lon}`;
      const name = placeCache[k] || await window.placeName(c.lat, c.lon);
      if (!name) continue;
      placeCache[k] = name;
      try { localStorage.setItem("rb.places", JSON.stringify(placeCache)); } catch {}
      c.place = name;
      const h = document.querySelector(`.entry[data-id="${CSS.escape(c.id)}"] .place`);
      if (h) h.textContent = name;
      gallery.forEach((g) => { if (g.cid === c.id) g.place = name; });
      if (c === entries[0]) $("#live span").textContent = `${name} · ${ago(c.time)}`;
    }
  }

  // ---------- lightbox ----------
  const lb = $("#lightbox"), lbImg = lb.querySelector("img"), lbCap = lb.querySelector("figcaption");
  let cur = 0;
  function openLightbox(i) {
    if (!gallery.length) return;
    cur = (i + gallery.length) % gallery.length;
    const p = gallery[cur];
    // Show the grid-size copy right away (usually already loaded), then swap in the sharp one.
    lb.classList.add("loading");
    lbImg.onerror = () => { lbImg.onerror = null; lbImg.src = photoFallback(p.id, THUMB); };
    lbImg.src = photoURL(p.id, THUMB);
    loadFull(p.id, (src) => { if (gallery[cur] === p) { lbImg.onerror = null; lbImg.src = src; lb.classList.remove("loading"); } });
    [cur + 1, cur - 1].forEach((j) => { const q = gallery[(j + gallery.length) % gallery.length]; if (q) loadFull(q.id); });
    const t = p.taken ? new Date(p.taken) : null;
    lbCap.textContent = [p.place, t && `${fmtDate.format(t)} ${fmtTime.format(t)}`, `${cur + 1} / ${gallery.length}`].filter(Boolean).join("  ·  ");
    lb.hidden = false;
    document.body.style.overflow = "hidden";
  }
  const fullDone = {};
  function loadFull(id, cb) {
    if (fullDone[id]) { cb?.(fullDone[id]); return; }
    const im = new Image();
    im.onload = () => { fullDone[id] = im.src; cb?.(im.src); };
    im.onerror = () => { if (!im.dataset.r) { im.dataset.r = 1; im.src = photoFallback(id, FULL); } };
    im.src = photoURL(id, FULL);
  }
  function closeLightbox() { lb.hidden = true; lbImg.removeAttribute("src"); document.body.style.overflow = ""; }
  lb.querySelector(".lb-close").onclick = closeLightbox;
  lb.querySelector(".lb-prev").onclick = () => openLightbox(cur - 1);
  lb.querySelector(".lb-next").onclick = () => openLightbox(cur + 1);
  lb.addEventListener("click", (e) => { if (e.target === lb || e.target.tagName === "FIGURE") closeLightbox(); });
  document.addEventListener("keydown", (e) => {
    if (lb.hidden) return;
    if (e.key === "Escape") closeLightbox();
    if (e.key === "ArrowLeft") openLightbox(cur - 1);
    if (e.key === "ArrowRight") openLightbox(cur + 1);
  });
  let tx = null;
  lb.addEventListener("touchstart", (e) => { tx = e.touches[0].clientX; }, { passive: true });
  lb.addEventListener("touchend", (e) => {
    if (tx == null) return;
    const dx = e.changedTouches[0].clientX - tx; tx = null;
    if (Math.abs(dx) > 50) openLightbox(cur + (dx < 0 ? 1 : -1));
  });

  // ---------- load + auto-refresh ----------
  async function load() {
    try {
      const text = await window.roadbookLoad("data/trip.json", "data/trip.json");
      if (text === lastSig) return;          // nothing new
      lastSig = text;
      render(text ? JSON.parse(text) : { checkins: [] });
    } catch (e) {
      console.warn(e);
      if (!lastSig) render({ checkins: [] });
    }
  }
  initMap();
  load();
  setInterval(() => { if (lb.hidden && !document.hidden) load(); }, REFRESH_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
})();
