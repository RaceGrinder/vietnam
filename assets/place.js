// Turns coordinates into a short place name, e.g. "Saigon" or "Da Lat, Lam Dong".
// Tries OpenStreetMap first, then BigDataCloud, so one service being slow or down doesn't leave "Somewhere".
// Used by both the trip page and the Roadbook uploader.
(function () {
  const tidy = (n) => {
    if (!n) return null;
    n = String(n).replace(/^(Thành phố|Thành Phố|Tỉnh|City of)\s+/i, "").replace(/\s+(City|Province|Municipality)$/i, "").trim();
    if (/^h[oồ] ch[ií] minh$/i.test(n)) return "Saigon";
    return n || null;
  };
  async function getJSON(url, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(url, { signal: ctl.signal });
      if (!r.ok) throw new Error(String(r.status));
      return await r.json();
    } finally { clearTimeout(t); }
  }
  const sources = [
    async (lat, lon) => {
      const a = (await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=en&lat=${lat}&lon=${lon}`, 8000)).address || {};
      return [a.city || a.town || a.village || a.suburb || a.county, a.state || a.province];
    },
    async (lat, lon) => {
      const j = await getJSON(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`, 8000);
      return [j.city || j.locality, j.principalSubdivision];
    },
  ];
  window.placeName = async function (lat, lon) {
    if (lat == null || lon == null) return null;
    for (const src of sources) {
      try {
        const parts = [...new Set((await src(lat, lon)).map(tidy).filter(Boolean))];
        if (parts.length) return parts.join(", ");
      } catch {}
    }
    return null;
  };
})();
