// Read-only uptime/content check for soho-mgmt.com. Exits 1 (failing the workflow, which emails the repo owner) on any problem.
// Never POSTs and never touches the lead endpoint.
const BASE = process.env.SITE || 'https://soho-mgmt.com';
const v = '?v=' + Date.now();
const fails = [];
const fail = (m) => { fails.push(m); console.log('FAIL', m); };
const ok = (m) => console.log('ok  ', m);
// Warnings show in the log + run summary but don't fail the run (no email).
const warns = [];
const warn = (m) => { warns.push(m); console.log('WARN', m); console.log(`::warning::${m}`); };

async function get(path, { json = false, qs = true } = {}) {
  const url = BASE + path + (qs ? v : '');
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'soho-health-check' }, redirect: 'follow' });
    const text = await r.text();
    if (r.status !== 200) { fail(`${path} -> HTTP ${r.status}`); return null; }
    if (!json) return text;
    try { return JSON.parse(text); } catch { fail(`${path} -> invalid JSON`); return null; }
  } catch (e) { fail(`${path} -> ${e.message}`); return null; }
}

// 1. Home page
const home = await get('/');
if (home) {
  /listing/i.test(home) && /<nav/i.test(home) ? ok('/ has nav + listings') : fail('/ missing nav or listings section');
}

// 2. Listings API
const raw = await get('/api/listings', { json: true });
const list = Array.isArray(raw) ? raw : raw?.listings;
const ids = new Set();
if (raw) {
  if (!Array.isArray(list) || list.length < 1) fail('/api/listings is empty or not a list');
  else {
    const bad = list.filter((l) => !(l.id && l.address && l.rent != null && l.url));
    bad.length ? fail(`/api/listings: ${bad.length} listing(s) missing id/address/rent/url`) : ok(`/api/listings: ${list.length} listings`);
    list.forEach((l) => ids.add(l.id));
  }
}

// 3. Premium ids must exist in the API
const prem = await get('/premium.json', { json: true });
if (prem) {
  if (!Array.isArray(prem.premium)) fail('/premium.json missing "premium" array');
  else if (ids.size) {
    const stale = prem.premium.filter((id) => !ids.has(id));
    // A leased/removed featured unit is simply not shown as featured by the site, so this is a warning, not a failure.
    stale.length ? warn(`/premium.json has ${stale.length} stale id(s) (unit leased/removed — remove from premium.json): ${stale.join(', ')}`) : ok('/premium.json ids all live');
  }
}

// 4. Blog + latest post
await get('/blog/');
const posts = await get('/blog/posts.json', { json: true });
if (Array.isArray(posts) && posts.length) {
  const latest = [...posts].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
  const html = await get(`/blog/${latest.slug}/`);
  if (html) {
    const imgs = [...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => !s.startsWith('data:'));
    for (const src of imgs.slice(0, 10)) {
      const u = new URL(src, `${BASE}/blog/${latest.slug}/`);
      if (u.origin !== BASE) continue;
      const r = await fetch(u, { method: 'HEAD' }).catch(() => null);
      r && r.status === 200 ? ok(`image ${u.pathname}`) : fail(`latest post image broken: ${u.pathname}`);
    }
  }
} else if (posts) fail('/blog/posts.json is empty');

// 5. Misc pages
await get('/team/');
const sm = await get('/sitemap.xml');
if (sm && !/<urlset/.test(sm)) fail('/sitemap.xml not a valid sitemap');
await get('/robots.txt');
await get('/reviews.json', { json: true });

// 6. Source of truth (AppFolio) vs API — third-party site, so retry once and only warn (the site serves from its own API).
{
  let last = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch('https://smithoakre.appfolio.com/listings', { headers: { 'User-Agent': 'soho-health-check' }, signal: AbortSignal.timeout(20000) });
      const t = await r.text();
      if (r.status !== 200) { last = `HTTP ${r.status}`; }
      else {
        const n = (t.match(/listing-item|js-listing-item/g) || []).length;
        ok(`appfolio loads (${n} item markers vs ${list?.length ?? 0} in API)`);
        last = '';
        break;
      }
    } catch (e) { last = e.message; }
    if (attempt === 1) await new Promise((res) => setTimeout(res, 5000));
  }
  if (last) warn(`appfolio listings unreachable -> ${last}`);
}

if (fails.length) { console.error('\n' + fails.length + ' problem(s):\n- ' + fails.join('\n- ')); process.exit(1); }
console.log(warns.length ? `\nAll checks passed (${warns.length} warning(s)).` : '\nAll checks passed.');
