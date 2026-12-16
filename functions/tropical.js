export async function onRequestGet() {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=300'
  };

  try {
    const now = new Date();
    const from = new Date(now.getTime() - 3 * 86400000).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10);
    const gdacsUrl = `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC&fromDate=${from}&toDate=${to}`;

    const res = await fetch(gdacsUrl, {
      headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' }
    });
    if (!res.ok) {
      return new Response(JSON.stringify({ pts: [], trk: [], cone: [], source: 'unavailable' }), { status: 200, headers });
    }
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const pts = [];
    const trk = [];
    const cone = [];

    // Filter to active/recent systems (todate within last 24h)
    const cutoff = now.getTime() - 24 * 3600000;
    const active = features.filter((f) => {
      const td = f?.properties?.todate ? Date.parse(f.properties.todate) : now.getTime();
      return !Number.isNaN(td) && td >= cutoff;
    }).slice(0, 8);

    await Promise.allSettled(
      active.map(async (f) => {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) return;
        const name = (p.name || p.eventname || 'Tropical Cyclone').replace(/-\d+$/, '');
        const windKmh = Number(p.severitydata?.severity) || null;
        const windKt = windKmh ? Math.round(windKmh / 1.852) : null;
        const lat = coords[1], lon = coords[0];
        let basin = 'SH';
        if (lat >= 0) {
          if (lon >= -100 && lon <= -10) basin = 'AL';
          else if (lon > -140 && lon < -100) basin = 'EP';
          else if (lon >= -180 && lon <= -140) basin = 'CP';
          else if (lon >= 100 && lon <= 180) basin = 'WP';
          else if (lon >= 40 && lon < 100) basin = 'IO';
        }

        pts.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {
            STORMNAME: name,
            STORMTYPE: p.severitydata?.severitytext || 'Tropical Cyclone',
            MAXWIND: windKt,
            BASIN: basin,
            DATELBL: 'Now · Global Feed',
            TAU: 0
          }
        });

        // Try fetching GDACS episode track/cone geometry if eventid/episodeid present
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

    return new Response(JSON.stringify({ pts, trk, cone, source: 'gdacs' }), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ pts: [], trk: [], cone: [], source: 'fallback' }), { status: 200, headers });
  }
}
