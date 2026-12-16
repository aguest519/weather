function parseSpcCsv(csvText, type) {
  const lines = (csvText || '').split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const parts = line.split(',');
    if (parts.length < 7) continue;
    const time = parts[0]?.trim();
    const mag = parts[1]?.trim();
    const location = parts[2]?.trim();
    const county = parts[3]?.trim();
    const state = parts[4]?.trim();
    const lat = parseFloat(parts[5]);
    const lon = parseFloat(parts[6]);
    const comments = parts.slice(7).join(',').trim();
    if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
    out.push({ type, time, mag, location, county, state, lat, lon, comments });
  }
  return out;
}

export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const lat = parseFloat(url.searchParams.get('lat'));
  const lon = parseFloat(url.searchParams.get('lon'));
  const hasCoord = !Number.isNaN(lat) && !Number.isNaN(lon);

  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'public, max-age=120'
  };

  try {
    const [tornRes, windRes, hailRes] = await Promise.allSettled([
      fetch('https://www.spc.noaa.gov/climo/reports/today_torn.csv', { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' } }),
      fetch('https://www.spc.noaa.gov/climo/reports/today_wind.csv', { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' } }),
      fetch('https://www.spc.noaa.gov/climo/reports/today_hail.csv', { headers: { 'User-Agent': 'Weather-Cloudflare-Pages/1.0' } })
    ]);

    let reports = [];
    if (tornRes.status === 'fulfilled' && tornRes.value.ok) reports.push(...parseSpcCsv(await tornRes.value.text(), 'Tornado'));
    if (windRes.status === 'fulfilled' && windRes.value.ok) reports.push(...parseSpcCsv(await windRes.value.text(), 'Wind'));
    if (hailRes.status === 'fulfilled' && hailRes.value.ok) reports.push(...parseSpcCsv(await hailRes.value.text(), 'Hail'));

    if (hasCoord) {
      reports = reports.filter((r) => Math.abs(r.lat - lat) <= 3.5 && Math.abs(r.lon - lon) <= 4.0);
    }
    return new Response(JSON.stringify({ reports: reports.slice(0, 200) }), { status: 200, headers });
  } catch {
    return new Response(JSON.stringify({ reports: [] }), { status: 200, headers });
  }
}
