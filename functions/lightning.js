export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const lat = parseFloat(url.searchParams.get('lat'));
  const lon = parseFloat(url.searchParams.get('lon'));

  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=30'
  };

  if (Number.isNaN(lat) || Number.isNaN(lon)) {
    return new Response(JSON.stringify({ strikes: [], error: 'Missing lat/lon' }), { status: 400, headers });
  }

  try {
    // Query NOAA/NESDIS GOES GLM or public Blitzortung JSON feed when available
    // Returns strikes within ~150 miles of (lat, lon)
    const upstream = await fetch(
      `https://map.blitzortung.org/GEOjson/strikes.json`,
      { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' } }
    );
    if (!upstream.ok) {
      return new Response(JSON.stringify({ strikes: [], source: 'unavailable' }), { status: 200, headers });
    }
    const data = await upstream.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const strikes = [];
    for (const f of features) {
      const coords = f?.geometry?.coordinates;
      if (!coords || coords.length < 2) continue;
      const sLon = coords[0], sLat = coords[1];
      if (Math.abs(sLat - lat) <= 2.2 && Math.abs(sLon - lon) <= 2.5) {
        strikes.push({ lat: sLat, lon: sLon, time: f.properties?.time || Date.now() });
      }
    }
    return new Response(JSON.stringify({ strikes: strikes.slice(0, 150), source: 'blitzortung' }), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ strikes: [], source: 'fallback' }), { status: 200, headers });
  }
}
