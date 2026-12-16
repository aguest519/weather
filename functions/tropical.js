export async function onRequestGet() {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=180'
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

  const addStormIfNew = (name, ptFeature, extraTrk = [], extraCone = []) => {
    const nmKey = name.toUpperCase().replace(/^TROPICAL (CYCLONE|STORM|DEPRESSION)\s+/, '').trim();
    if (!nmKey) return;
    if (Array.from(seen).some((s) => s.includes(nmKey) || nmKey.includes(s))) return;
    seen.add(name.toUpperCase());
    pts.push(ptFeature);
    extraTrk.forEach((f) => trk.push(f));
    extraCone.forEach((f) => cone.push(f));
  };

  const fetchWithTimeout = (url, opts = {}, ms = 3800) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ms);
    return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
  };

  // Run NASA EONET, GDACS, and JTWC RSS in parallel so total latency stays fast
  const fetchEonet = async () => {
    const eRes = await fetchWithTimeout(
      'https://eonet.gsfc.nasa.gov/api/v3/events?category=severeStorms&status=open&days=10',
      { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' } },
      4200
    );
    if (!eRes.ok) return [];
    const eData = await eRes.json();
    const cutoffMs = Date.now() - 7 * 86400000;
    const out = [];
    (eData?.events || []).forEach((ev) => {
      const geom = Array.isArray(ev.geometry)
        ? ev.geometry.filter((g) => Array.isArray(g.coordinates) && typeof g.coordinates[0] === 'number' && typeof g.coordinates[1] === 'number')
        : [];
      if (!geom.length) return;
      const latest = geom[geom.length - 1];
      const latestMs = latest.date ? Date.parse(latest.date) : Date.now();
      if (Number.isNaN(latestMs) || latestMs < cutoffMs) return;

      const rawTitle = ev.title || 'Tropical Cyclone';
      const [gLon, gLat] = latest.coordinates;
      const basin = inferBasin(gLat, gLon);
      const windKt = latest.magnitudeValue ? Math.round(Number(latest.magnitudeValue)) : null;
      const srcTag = ev.sources?.[0]?.id || 'EONET';

      const ptFeature = {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [gLon, gLat] },
        properties: {
          STORMNAME: rawTitle,
          STORMTYPE: windKt >= 64 ? 'Tropical Cyclone (64+ kt)' : 'Tropical Storm',
          MAXWIND: windKt,
          BASIN: basin,
          DATELBL: `Latest (${srcTag})`,
          TAU: 0
        }
      };
      const extraTrk = geom.length >= 2 ? [{
        type: 'Feature',
        properties: { STORMNAME: rawTitle, BASIN: basin },
        geometry: { type: 'LineString', coordinates: geom.map((g) => g.coordinates) }
      }] : [];
      out.push({ name: rawTitle, ptFeature, extraTrk, extraCone: [] });
    });
    return out;
  };

  const fetchGdacs = async () => {
    const now = new Date();
    const from = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10);
    const gdacsUrl = `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC&fromDate=${from}&toDate=${to}`;
    const res = await fetchWithTimeout(gdacsUrl, {
      headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' }
    }, 4000);
    if (!res.ok) return [];
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const cutoff = now.getTime() - 72 * 3600000;
    const active = features.filter((f) => {
      const td = f?.properties?.todate ? Date.parse(f.properties.todate) : now.getTime();
      return !Number.isNaN(td) && td >= cutoff;
    }).slice(0, 8);

    const results = await Promise.allSettled(
      active.map(async (f) => {
        const p = f.properties || {};
        const coords = f.geometry?.coordinates;
        if (!coords || typeof coords[0] !== 'number' || typeof coords[1] !== 'number') return null;
        const name = (p.name || p.eventname || 'Tropical Cyclone').replace(/-\d+$/, '');
        const windKmh = Number(p.severitydata?.severity) || null;
        const windKt = windKmh ? Math.round(windKmh / 1.852) : null;
        const lat = coords[1], lon = coords[0];
        const basin = inferBasin(lat, lon);
        const ptFeature = {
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
        };
        const extraTrk = [], extraCone = [];
        if (p.eventid && p.episodeid) {
          try {
            const gRes = await fetchWithTimeout(
              `https://www.gdacs.org/gdacsapi/api/polygons/getgeometry?eventtype=TC&eventid=${p.eventid}&episodeid=${p.episodeid}`,
              { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0', 'Accept': 'application/json' } },
              2500
            );
            if (gRes.ok) {
              const gJson = await gRes.json();
              (gJson.features || []).forEach((gf) => {
                const gType = gf.geometry?.type;
                gf.properties = { ...(gf.properties || {}), STORMNAME: name, BASIN: basin };
                if (gType === 'LineString' || gType === 'MultiLineString') extraTrk.push(gf);
                else if (gType === 'Polygon' || gType === 'MultiPolygon') extraCone.push(gf);
              });
            }
          } catch {}
        }
        return { name, ptFeature, extraTrk, extraCone };
      })
    );
    return results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
  };

  const fetchJtwc = async () => {
    const jtwcRes = await fetchWithTimeout('https://www.metoc.navy.mil/jtwc/rss/jtwc.rss', {
      headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' }
    }, 3800);
    if (!jtwcRes.ok) return [];
    const xml = await jtwcRes.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
    const parsed = [];
    for (const item of items) {
      const title = (item.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
      const desc = (item.match(/<description>([\s\S]*?)<\/description>/i)?.[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '');
      if (!title || /abp|abio|abpw|significant tropical weather/i.test(title)) continue;

      let textToParse = desc;
      let coordMatch = textToParse.match(/(\d+(?:\.\d+)?)\s*([NS])\s+(\d+(?:\.\d+)?)\s*([EW])/i);
      if (!coordMatch) {
        const txtUrlMatch = desc.match(/https?:\/\/[^\s"'<>]+web\.txt/i);
        if (txtUrlMatch) {
          try {
            const wRes = await fetchWithTimeout(txtUrlMatch[0], { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' } }, 2500);
            if (wRes.ok) {
              textToParse = await wRes.text();
              coordMatch = textToParse.match(/(\d+(?:\.\d+)?)\s*([NS])\s+(\d+(?:\.\d+)?)\s*([EW])/i);
            }
          } catch {}
        }
      }
      if (!coordMatch) continue;

      let lat = parseFloat(coordMatch[1]);
      if (coordMatch[2].toUpperCase() === 'S') lat = -lat;
      let lon = parseFloat(coordMatch[3]);
      if (coordMatch[4].toUpperCase() === 'W') lon = -lon;

      const windMatch = textToParse.match(/MAX\s+SUSTAINED\s+WINDS\s*[-:]\s*(\d+)\s*KT/i) || textToParse.match(/(\d+)\s*KT/i);
      const windKt = windMatch ? parseInt(windMatch[1], 10) : null;
      const cleanName = title.replace(/\s+Warning\s+#?\d+.*$/i, '').trim();
      parsed.push({
        name: cleanName,
        ptFeature: {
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
        },
        extraTrk: [],
        extraCone: []
      });
    }
    return parsed;
  };

  const [eonetOut, gdacsOut, jtwcOut] = await Promise.allSettled([fetchEonet(), fetchGdacs(), fetchJtwc()]);
  [eonetOut, jtwcOut, gdacsOut].forEach((res) => {
    if (res.status === 'fulfilled' && Array.isArray(res.value)) {
      res.value.forEach((item) => addStormIfNew(item.name, item.ptFeature, item.extraTrk, item.extraCone));
    }
  });

  return new Response(JSON.stringify({ pts, trk, cone, source: 'eonet+jtwc+gdacs' }), { status: 200, headers });
}
