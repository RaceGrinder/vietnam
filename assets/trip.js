// Trip page. Reads data/trip.json, which the Roadbook app commits after each upload.
(function () {
  const TZ = "Asia/Ho_Chi_Minh";
  const START = new Date("2026-12-23T00:00:00+07:00");          // day the bikes leave Saigon
  const HIDE_LATEST_PIN_HOURS = 24;                              // safety: don't pin where I'm sleeping tonight
  const PHOTOS_PER_ENTRY = 12;

  // Drive serves publicly shared images through its thumbnail endpoint.
  const photoURL = window.ROADBOOK_PHOTO_URL ||
    ((id, w) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w${w}`);
  const photoFallback = (id, w) => `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=w${w}`;

  const fmtDay = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" });
  const fmtWeekday = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long" });
  const fmtTime = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function ago(date) {
    const h = (Date.now() - date) / 36e5;
    if (h < 1) return "just now";
    if (h < 24) return `${Math.round(h)} hours ago`;
    const d = Math.round(h / 24);
    return d === 1 ? "yesterday" : `${d} days ago`;
  }

  async function load() {
    try {
      const res = await fetch(`data/trip.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(res.status);
      render(await res.json());
    } catch (e) {
      console.warn("trip.json not available yet", e);
      render({ checkins: [] });
    }
  }

  function render(feed) {
    const checkins = (feed.checkins || [])
      .map((c) => ({ ...c, time: new Date(c.time) }))
      .sort((a, b) => b.time - a.time);

    // ---- stats
    const photos = checkins.reduce((n, c) => n + (c.photos || []).length, 0);
    const days = Math.max(0, Math.floor((Date.now() - START) / 864e5) + 1);
    $("#n-checkins").textContent = checkins.length;
    $("#n-photos").textContent = photos;
    $("#days").textContent = Date.now() < START ? "0" : days;
    if (checkins.length) {
      const last = checkins[0];
      $("#last-seen").innerHTML = `${esc(last.place || "Somewhere")}<small>${ago(last.time)}</small>`;
    }

    // ---- map
    drawMap(checkins.slice().reverse());

    // ---- log
    const log = $("#log");
    if (!checkins.length) return;
    log.innerHTML = "";
    const all = [];   // flat list for the lightbox
    for (const c of checkins) {
      const el = document.createElement("article");
      el.className = "entry";
      const list = (c.photos || []).slice().sort((a, b) => new Date(a.taken || 0) - new Date(b.taken || 0));
      const shown = list.slice(0, PHOTOS_PER_ENTRY);
      const startIndex = all.length;
      list.forEach((p) => all.push({ ...p, place: c.place }));

      el.innerHTML = `
        <div class="when">
          <span class="day">${fmtDay.format(c.time)}</span>
          ${fmtWeekday.format(c.time)} · ${fmtTime.format(c.time)}
        </div>
        <div>
          <h2 class="place">${esc(c.place || "Somewhere off the map")}</h2>
          ${c.note ? `<p class="note">“${esc(c.note)}”</p>` : ""}
          ${list.length ? `<div class="grid">${shown.map((p, i) => `
            <button data-i="${startIndex + i}" aria-label="Open photo">
              <img loading="lazy" src="${photoURL(p.id, 600)}" data-id="${esc(p.id)}" alt="Photo from ${esc(c.place || "the road")}">
            </button>`).join("")}
            ${list.length > shown.length ? `<button class="more" data-i="${startIndex + shown.length}">+${list.length - shown.length} more</button>` : ""}
          </div>` : `<p class="no-photos">Location ping only. No photos this time.</p>`}
        </div>`;
      log.appendChild(el);
    }
    log.querySelectorAll("img[data-id]").forEach((img) => {
      img.addEventListener("error", () => {
        if (!img.dataset.retried) { img.dataset.retried = 1; img.src = photoFallback(img.dataset.id, 600); }
      }, { once: false });
    });
    setupLightbox(all);
  }

  function drawMap(chrono) {
    if (!window.L) return;
    const map = L.map("map", { scrollWheelZoom: false, zoomControl: true, attributionControl: true });
    L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", {
      maxZoom: 12, subdomains: "abcd",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> &copy; <a href="https://carto.com/">CARTO</a>',
    }).addTo(map);

    const cutoff = Date.now() - HIDE_LATEST_PIN_HOURS * 36e5;
    const pts = chrono.filter((c) => c.lat != null && c.lon != null);
    const visible = pts.filter((c, i) => i < pts.length - 1 || c.time < cutoff);

    if (!visible.length) {
      map.setView([16.2, 106.5], 5);   // whole of Vietnam
      return;
    }
    const latlngs = visible.map((c) => [c.lat, c.lon]);
    L.polyline(latlngs, { color: "#a8462a", weight: 3, opacity: .85, dashArray: "2 7", lineCap: "round" }).addTo(map);
    visible.forEach((c, i) => {
      const latest = i === visible.length - 1;
      L.marker([c.lat, c.lon], {
        icon: L.divIcon({ className: "", html: `<div class="pin${latest ? " latest" : ""}"></div>`, iconSize: latest ? [18, 18] : [14, 14] }),
      }).addTo(map).bindPopup(`<strong>${esc(c.place || "Somewhere")}</strong><br>${fmtDay.format(c.time)}`);
    });
    if (latlngs.length === 1) map.setView(latlngs[0], 8);
    else map.fitBounds(latlngs, { padding: [40, 40], maxZoom: 9 });
  }

  function setupLightbox(items) {
    const lb = $("#lightbox"), img = lb.querySelector("img"), cap = lb.querySelector("figcaption");
    let i = 0;
    const show = (n) => {
      i = (n + items.length) % items.length;
      const p = items[i];
      img.src = photoURL(p.id, 2000);
      img.onerror = () => { img.onerror = null; img.src = photoFallback(p.id, 2000); };
      cap.textContent = `${p.place || ""}${p.taken ? " · " + fmtDay.format(new Date(p.taken)) + ", " + fmtTime.format(new Date(p.taken)) : ""}`;
      lb.hidden = false;
      document.body.style.overflow = "hidden";
    };
    const close = () => { lb.hidden = true; img.src = ""; document.body.style.overflow = ""; };
    document.querySelectorAll(".grid button").forEach((b) => b.addEventListener("click", () => show(+b.dataset.i)));
    lb.querySelector(".lb-close").onclick = close;
    lb.querySelector(".lb-prev").onclick = () => show(i - 1);
    lb.querySelector(".lb-next").onclick = () => show(i + 1);
    lb.addEventListener("click", (e) => { if (e.target === lb || e.target.tagName === "FIGURE") close(); });
    document.addEventListener("keydown", (e) => {
      if (lb.hidden) return;
      if (e.key === "Escape") close();
      if (e.key === "ArrowLeft") show(i - 1);
      if (e.key === "ArrowRight") show(i + 1);
    });
  }

  load();
})();
