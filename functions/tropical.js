export async function onRequestGet() {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300'
  };

  const pts = [];
  const trk = [];
  const cone = [];
  const seen = new Set();

  const inferBasin = (lat, lon) => {
    if (lat < 0) return 'SH';
    if (lon >= -100 && lon <= -10) return 'AL';
    if (lon > -140 && lon < -100) return 'EP';
    if (lon >= -180 && lon <= -140) return 'CP';
    if (lon >= 100 && lon <= 180) return 'WP';
    if (lon >= 40 && lon < 100) return 'IO';
    return 'SH';
  };

  // 1. GDACS Global Tropical Cyclones
  try {
    const now = new Date();
    const from = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10);
    const gdacsUrl = `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC&fromDate=${from}&toDate=${to}`;
    const res = await fetch(gdacsUrl, {
      headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' }
    });
    if (res.ok) {
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features : [];
      const cutoff = now.getTime() - 72 * 3600000;
      const active = features.filter((f) => {
        const td = f?.properties?.todate ? Date.parse(f.properties.todate) : now.getTime();
        return !Number.isNaN(td) && td >= cutoff;
      }).slice(0, 10);

      await Promise.allSettled(
        active.map(async (f) => {
          const p = f.properties || {};
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) return;
          const name = (p.name || p.eventname || 'Tropical Cyclone').replace(/-\d+$/, '');
          const windKmh = Number(p.severitydata?.severity) || null;
          const windKt = windKmh ? Math.round(windKmh / 1.852) : null;
          const lat = coords[1], lon = coords[0];
          const basin = inferBasin(lat, lon);
          seen.add(name.toUpperCase());

          pts.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: {
              STORMNAME: name,
              STORMTYPE: p.severitydata?.severitytext || 'Tropical Cyclone',
              MAXWIND: windKt,
              BASIN: basin,
              DATELBL: 'Now · GDACS',
              TAU: 0
            }
          });

          if (p.eventid && p.episodeid) {
            try {
              const gRes = await fetch(
                `https://www.gdacs.org/gdacsapi/api/polygons/getgeometry?eventtype=TC&eventid=${p.eventid}&episodeid=${p.episodeid}`,
                { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' } }
              );
              if (gRes.ok) {
                const gJson = await gRes.json();
                (gJson.features || []).forEach((gf) => {
                  const gType = gf.geometry?.type;
                  gf.properties = { ...(gf.properties || {}), STORMNAME: name, BASIN: basin };
                  if (gType === 'LineString' || gType === 'MultiLineString') trk.push(gf);
                  else if (gType === 'Polygon' || gType === 'MultiPolygon') cone.push(gf);
                });
              }
            } catch {}
          }
        })
      );
    }
  } catch {}

  // 2. JTWC Official RSS Feed (Western Pacific, Indian Ocean, Southern Hemisphere)
  try {
    const jtwcRes = await fetch('https://www.metoc.navy.mil/jtwc/rss/jtwc.rss', {
      headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' }
    });
    if (jtwcRes.ok) {
      const xml = await jtwcRes.text();
      const items = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
      for (const item of items) {
        const title = (item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
        const desc = (item.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '');
        if (!/warning/i.test(title) || /abp|abio|abpw/i.test(title)) continue;
        // Parse coordinates like "13.2S 165.4W" or "15.1N 132.0E"
        const coordMatch = desc.match(/(\d+(?:\.\d+)?)\s*([NS])\s+(\d+(?:\.\d+)?)\s*([EW])/i);
        if (!coordMatch) continue;
        let lat = parseFloat(coordMatch[1]);
        if (coordMatch[2].toUpperCase() === 'S') lat = -lat;
        let lon = parseFloat(coordMatch[3]);
        if (coordMatch[4].toUpperCase() === 'W') lon = -lon;

        const windMatch = desc.match(/MAX\s+SUSTAINED\s+WINDS\s*[-:]\s*(\d+)\s*KT/i) || desc.match(/(\d+)\s*KT/i);
        const windKt = windMatch ? parseInt(windMatch[1], 10) : null;
        const cleanName = title.replace(/\s+Warning\s+#?\d+.*$/i, '').trim();
        const nmKey = cleanName.toUpperCase();
        if (Array.from(seen).some((s) => nmKey.includes(s) || s.includes(nmKey))) continue;

        seen.add(nmKey);
        pts.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {
            STORMNAME: cleanName,
            STORMTYPE: windKt >= 64 ? 'Tropical Cyclone' : 'Tropical Storm',
            MAXWIND: windKt,
            BASIN: inferBasin(lat, lon),
            DATELBL: 'Now · JTWC',
            TAU: 0
          }
        });
      }
    }
  } catch {}

  return new Response(JSON.stringify({ pts, trk, cone, source: 'gdacs+jtwc' }), { status: 200, headers });
}
