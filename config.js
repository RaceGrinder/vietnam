// Site settings. The only thing you need to fill in is driveApiKey.
window.ROADBOOK = {
  // Google Cloud API key, restricted to https://racegrinder.github.io/* and the Google Drive API.
  // Lets Molly's page stream videos with a normal player. Without it, it falls back to Drive's embed player.
  driveApiKey: "AIzaSyATxRIFpBETMYgCpraiToVckV1MwRxMwZI",

  // Leave blank: worked out from the address (racegrinder.github.io/vietnam → RaceGrinder/vietnam).
  owner: "",
  repo: "",
  branch: "main",
};

// Reads a data file straight from GitHub so new uploads show up right away,
// instead of waiting a minute or two for GitHub Pages to rebuild.
window.roadbookLoad = async function (path, fallbackURL) {
  const c = window.ROADBOOK || {};
  const owner = c.owner || location.hostname.split(".")[0];
  const repo = c.repo || location.pathname.split("/").filter(Boolean)[0] || "";
  if (location.hostname.endsWith("github.io") || c.owner) {
    try {
      const r = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${c.branch || "main"}&t=${Date.now()}`,
        { cache: "no-store", headers: { Accept: "application/vnd.github.raw+json" } });
      if (r.status === 404) return null;
      if (r.ok) return await r.text();
    } catch {}
  }
  // Fallback: the copy GitHub Pages serves (may lag a minute behind).
  const r = await fetch(`${fallbackURL}?t=${Date.now()}`, { cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Couldn't load ${path} (${r.status})`);
  return r.text();
};
