// Snapshots the public AppFolio listings into content/listings.json so the blog routine never has to fetch AppFolio itself.
// Run by .github/workflows/sync-data.yml (GitHub runners have open internet). Keeps the last good file if AppFolio fails.
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HOST = 'https://smithoakre.appfolio.com';
const OUT = path.join(ROOT, 'content/listings.json');

const decode = s => (s || '')
  .replace(/<[^>]*>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/\s+/g, ' ').trim();

const grab = (block, cls) => {
  const m = block.match(new RegExp('class="[^"]*' + cls + '[^"]*"[^>]*>([\\s\\S]*?)</(?:span|dd|div|p|h\\d|a)>', 'i'));
  return m ? decode(m[1]) : '';
};

function parse(html) {
  const starts = [];
  const re = /<div[^>]+class="[^"]*\blisting-item\b[^"]*"/g;
  let m;
  while ((m = re.exec(html))) starts.push(m.index);
  const byId = new Map();
  starts.forEach((s, i) => {
    const b = html.slice(s, starts[i + 1] || html.length);
    const id = (b.match(/\/listings\/detail\/([0-9a-f-]{36})/i) || [])[1];
    if (!id) return;
    const rent = parseInt((grab(b, 'js-listing-blurb-rent').replace(/[^0-9]/g, '')) || '0', 10) || null;
    const bb = grab(b, 'js-listing-blurb-bed-bath');
    const bedM = bb.match(/(\d+(?:\.\d+)?)\s*bd/i);
    const bathM = bb.match(/(\d+(?:\.\d+)?)\s*ba/i);
    const studio = /studio/i.test(bb);
    const addrFull = grab(b, 'js-listing-address');
    const parts = addrFull.split(',').map(x => x.trim());
    const stZip = (parts[parts.length - 1] || '').match(/([A-Z]{2})\s*(\d{5})/);
    const city = parts.length >= 3 ? parts[parts.length - 2] : '';
    const street = parts.slice(0, parts.length - 2).join(', ');
    const titleM = b.match(/<a[^>]+href="\/listings\/detail\/[^"]+"[^>]*>\s*([^<\s][^<]*)<\/a>/i);
    const imgTag = (b.match(/<img[^>]*listing-item__image[^>]*>/i) || b.match(/<img[^>]*>/i) || [''])[0];
    let img = (imgTag.match(/data-original="([^"]+)"/i) || imgTag.match(/data-src="([^"]+)"/i) || [])[1] || '';
    if (!img) { const sr = (imgTag.match(/\ssrc="([^"]+)"/i) || [])[1] || ''; img = /place_?holder/i.test(sr) ? '' : sr; }
    const sq = (b.match(/([\d,]{3,6})\s*(?:sq\.?\s*ft|sf)\b/i) || [])[1];
    const avail = grab(b, 'js-listing-available').replace(/^Available\s*/i, '');
    const rec = {
      id,
      url: HOST + '/listings/detail/' + id,
      title: titleM ? decode(titleM[1]) : '',
      address: street,
      city,
      state: stZip ? stZip[1] : 'RI',
      zip: stZip ? stZip[2] : '',
      rent,
      beds: studio ? 0 : (bedM ? parseFloat(bedM[1]) : null),
      baths: bathM ? parseFloat(bathM[1]) : null,
      sqft: sq ? parseInt(sq.replace(/,/g, ''), 10) : null,
      available: avail,
      description: grab(b, 'js-listing-description'),
      image: img ? (img.startsWith('http') ? img : HOST + img) : '',
      order: i
    };
    const prev = byId.get(id);
    if (!prev) { byId.set(id, rec); return; }
    // AppFolio splits a listing across blocks: merge, keeping first non-empty value
    Object.keys(rec).forEach(k => {
      if (k === 'order') return;
      if (prev[k] === '' || prev[k] === null || prev[k] === undefined) prev[k] = rec[k];
    });
  });
  const out = [...byId.values()];
  out.forEach(x => { if (/^now$/i.test(x.available)) x.available = 'Now'; });
  return out.filter(x => x.rent || x.address);
}



const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let html;
try {
  const r = await fetch(HOST + '/listings', { headers: { 'User-Agent': 'SOHO-Website/1.0 (data sync)' } });
  if (!r.ok) throw new Error('AppFolio HTTP ' + r.status);
  html = await r.text();
} catch (e) { console.error('Listing fetch failed, keeping last good file:', e.message); process.exit(0); }
const items = parse(html);
items.forEach(x => { x.commercial = /office|commercial|retail|warehouse|industrial|storefront|restaurant space|medical space/i.test(x.title + ' ' + x.description.slice(0, 200)); });
if (!items.length && !/no (current )?(listings|results|vacanc)|0 results|no units/i.test(html)) {
  console.error('Parsed 0 listings and page did not say "none"; keeping last good file.'); process.exit(0);
}
let prev = {}; try { prev = JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch {}
if (same(prev.listings, items)) { console.log('Listings unchanged (' + items.length + ').'); process.exit(0); }
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), count: items.length, listings: items }, null, 1) + '\n');
console.log('Wrote ' + items.length + ' listing(s).');
