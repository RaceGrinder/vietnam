// Trip page: map + check-in feed. Data comes from data/trip.json, which Roadbook updates on every upload.
(function () {
  const TZ = "Asia/Ho_Chi_Minh";
  const PER_ENTRY = 9;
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
    if (latlngs.length === 1) map.setView(latlngs[0], 10);
    else map.fitBounds(latlngs, { padding: [50, 50], maxZoom: 11 });
  }

  // ---------- feed ----------
  let entries = [], gallery = [];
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

    const box = $("#feed");
    if (!entries.length) { box.innerHTML = `<p class="empty">No check-ins yet.</p>`; return; }
    gallery = [];
    box.innerHTML = entries.map((c) => {
      const photos = (c.photos || []).slice().sort((a, b) => new Date(a.taken || 0) - new Date(b.taken || 0));
      const start = gallery.length;
      photos.forEach((p) => gallery.push({ ...p, place: c.place }));
      const shown = photos.slice(0, PER_ENTRY);
      const extra = photos.length - shown.length;
      return `
        <article class="entry" data-id="${esc(c.id)}">
          <div class="entry-head">
            <h2 class="place">${esc(c.place || "Somewhere")}</h2>
            <span class="when">${fmtDate.format(c.time)} · ${fmtTime.format(c.time)}</span>
          </div>
          ${c.note ? `<p class="note">${esc(c.note)}</p>` : ""}
          ${photos.length ? `<div class="grid">${shown.map((p, i) => `
            <button data-i="${start + i}" aria-label="Open photo">
              <img loading="lazy" data-id="${esc(p.id)}" src="${photoURL(p.id, 500)}" alt="">
              ${i === shown.length - 1 && extra > 0 ? `<span class="more">+${extra}</span>` : ""}
            </button>`).join("")}</div>`
          : `<p class="ping">Location only</p>`}
        </article>`;
    }).join("");

    box.querySelectorAll("img[data-id]").forEach((img) => {
      img.addEventListener("load", () => img.classList.add("ok"));
      img.addEventListener("error", () => { if (!img.dataset.r) { img.dataset.r = 1; img.src = photoFallback(img.dataset.id, 500); } });
    });
    box.querySelectorAll(".entry").forEach((el) => el.addEventListener("click", (e) => {
      const btn = e.target.closest(".grid button");
      if (btn) { openLightbox(+btn.dataset.i); return; }
      select(el.dataset.id, false);
    }));
  }

  // ---------- lightbox ----------
  const lb = $("#lightbox"), lbImg = lb.querySelector("img"), lbCap = lb.querySelector("figcaption");
  let cur = 0;
  function openLightbox(i) {
    if (!gallery.length) return;
    cur = (i + gallery.length) % gallery.length;
    const p = gallery[cur];
    lbImg.onerror = () => { lbImg.onerror = null; lbImg.src = photoFallback(p.id, 2000); };
    lbImg.src = photoURL(p.id, 2000);
    const t = p.taken ? new Date(p.taken) : null;
    lbCap.textContent = [p.place, t && `${fmtDate.format(t)} ${fmtTime.format(t)}`, `${cur + 1} / ${gallery.length}`].filter(Boolean).join("  ·  ");
    lb.hidden = false;
    document.body.style.overflow = "hidden";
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
