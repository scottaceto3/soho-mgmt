// Keeps content/areas.json (town coordinates + Walk Score link) and content/photo-bank.json (openly licensed
// Wikimedia Commons photos per town) up to date, so the blog routine never needs live lookups.
// Run by .github/workflows/sync-data.yml. No API keys. Never removes existing entries; only adds/refreshes.
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const C = f => path.join(ROOT, 'content', f);
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(C(f), 'utf8')); } catch { return d; } };
const UA = { 'User-Agent': 'SOHO-Website-DataSync/1.0 (+https://soho-mgmt.com)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const strip = h => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();

const listings = read('listings.json', { listings: [] }).listings || [];
const areas = read('areas.json', {});
const bank = read('photo-bank.json', {});

// 1) Make sure every listing city has an area entry (geocoded once via OpenStreetMap Nominatim).
const cities = new Map();
for (const l of listings) if (l.city && l.state && !l.commercial) cities.set(slugify(l.city + ' ' + l.state), { city: l.city, state: l.state });
for (const [key, { city, state }] of cities) {
  if (areas[key]) continue;
  try {
    const r = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(`${city}, ${state}, USA`), { headers: UA });
    const j = await r.json();
    if (j[0]) {
      areas[key] = { name: `${city}, ${state}`, city, state, lat: +(+j[0].lat).toFixed(4), lon: +(+j[0].lon).toFixed(4),
        walkScoreUrl: `https://www.walkscore.com/${state}/${city.replace(/ /g, '_')}` };
      console.log('Added area', key);
    }
  } catch (e) { console.error('Geocode failed for', key, e.message); }
  await sleep(1200);
}

// 2) Photo bank from Wikimedia Commons (CC0 / public domain / CC BY / CC BY-SA only; no personality-rights restrictions).
const OK_LICENSE = /^(cc0|public domain|pd\b|cc[- ]by(-sa)?[- ]\d)/i;
const BAD_WORDS = /portrait|people|person|\bman\b|\bwoman\b|\bmen\b|women|child|kids?\b|crowd|parade|runner|race|rally|protest|candidate|selfie|team\b|band\b|logo|\bmap\b|diagram|flag\b|seal\b|coat of arms|sign\b|document|plan of|poster|screenshot|fire truck|car\b|truck/i;
async function commons(lat, lon, radius) {
  const u = new URL('https://commons.wikimedia.org/w/api.php');
  Object.entries({ action: 'query', format: 'json', generator: 'geosearch', ggscoord: `${lat}|${lon}`, ggsradius: radius, ggslimit: 50, ggsnamespace: 6,
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: 1200, origin: '*' }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { headers: UA });
  if (!r.ok) throw new Error('Commons HTTP ' + r.status);
  const pages = Object.values((await r.json()).query?.pages || {});
  const out = [];
  for (const p of pages) {
    const ii = p.imageinfo?.[0]; if (!ii || ii.mime !== 'image/jpeg' || ii.width < 1200 || ii.height > ii.width * 1.2) continue;
    const m = ii.extmetadata || {}, v = k => m[k]?.value || '';
    const lic = v('LicenseShortName');
    if (!OK_LICENSE.test(lic) || /\b(nc|nd)\b/i.test(lic)) continue;
    if (strip(v('Restrictions'))) continue;
    const desc = strip(v('ImageDescription')) || p.title.replace(/^File:|\.\w+$/g, '');
    if (BAD_WORDS.test(p.title + ' ' + desc + ' ' + v('Categories').replace(/\|/g, ' '))) continue;
    const author = strip(v('Artist')) || 'Unknown'; if (author.length > 60) continue;
    out.push({ src: ii.thumburl, alt: desc.slice(0, 140), author, license: lic, credit: `Photo: ${author} / Wikimedia Commons (${lic})`,
      creditUrl: ii.descriptionurl, title: p.title, radiusM: radius });
  }
  return out;
}
async function loads(url) { try { const r = await fetch(url, { headers: UA }); return r.ok && /^image\//.test(r.headers.get('content-type') || ''); } catch { return false; } }

for (const [key, a] of Object.entries(areas)) {
  const have = (bank[key] || []).filter(x => x.src);
  if (have.length >= 6) continue;
  try {
    const found = [];
    for (const radius of [2500, 10000]) {
      for (const c of await commons(a.lat, a.lon, radius)) if (!found.some(f => f.title === c.title) && !have.some(h => h.title === c.title)) found.push(c);
      if (found.length + have.length >= 8) break;
      await sleep(500);
    }
    const good = [];
    for (const c of found) { if (good.length + have.length >= 8) break; if (await loads(c.src)) good.push(c); }
    bank[key] = [...have, ...good];
    console.log(key, '+' + good.length, 'photos');
  } catch (e) { console.error('Photo search failed for', key, e.message); }
}

const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
fs.writeFileSync(C('areas.json'), JSON.stringify(sorted(areas), null, 1) + '\n');
fs.writeFileSync(C('photo-bank.json'), JSON.stringify(sorted(bank), null, 1) + '\n');
