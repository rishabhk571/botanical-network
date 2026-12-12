// Finding coordinates: Google Places API (New) Text Search, OpenStreetMap Nominatim as the
// fallback, and Google Maps links pasted into a DM.
import { NCR_RECT, NCR_VIEWBOX, clean } from './util.js';
import { takePlacesQuota } from './store.js';

const placesBase = env => (env.PLACES_BASE || 'https://places.googleapis.com').replace(/\/+$/, '');
const nominatimBase = env => (env.NOMINATIM_BASE || 'https://nominatim.openstreetmap.org').replace(/\/+$/, '');
const UA = 'botanical-network-ig/1.0 (personal Delhi Metro map)';

// Cost guard: only Text Search Pro fields (5,000 free calls a month). Never add websiteUri,
// nationalPhoneNumber, rating, reviews or any other Enterprise field here.
export const PLACES_FIELD_MASK = 'places.id,places.displayName,places.formattedAddress,places.location,places.types';

export async function placesSearch(env, query) {
  if (!env.GOOGLE_PLACES_API_KEY) return { skipped: 'no Places key' };
  if (!(await takePlacesQuota(env))) return { skipped: 'daily Places cap reached' };
  const r = await fetch(`${placesBase(env)}/v1/places:searchText`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, 'X-Goog-FieldMask': PLACES_FIELD_MASK },
    body: JSON.stringify({ textQuery: query, locationBias: { rectangle: NCR_RECT }, regionCode: 'IN', languageCode: 'en', pageSize: 1 }),
  });
  if (!r.ok) return { error: `Places ${r.status}: ${(await r.text()).slice(0, 160)}` };
  const p = ((await r.json()).places || [])[0];
  if (!p?.location) return { none: true };
  return { hit: { lat: p.location.latitude, lon: p.location.longitude, name: p.displayName?.text || '', address: p.formattedAddress || '', types: p.types || [], via: 'google' } };
}

// Nominatim's usage policy allows one request a second; a run may ask several in a row.
let nominatimAt = 0;
async function nominatimTurn() {
  const wait = nominatimAt + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  nominatimAt = Date.now();
}

export async function nominatim(env, query) {
  await nominatimTurn();
  const qs = new URLSearchParams({ q: query, format: 'jsonv2', limit: '1', viewbox: NCR_VIEWBOX, bounded: '1', countrycodes: 'in' });
  const r = await fetch(`${nominatimBase(env)}/search?${qs}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (!r.ok) return { error: `Nominatim ${r.status}` };
  const h = (await r.json())[0];
  if (!h) return { none: true };
  return { hit: { lat: +h.lat, lon: +h.lon, name: h.name || '', address: h.display_name || '', types: [h.type].filter(Boolean), rank: Number(h.place_rank) || null, via: 'osm' } };
}

const MAPS_LINK = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs|(?:www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6})[^\s<>"')]*/gi;
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'g.co']);

export const extractMapsLinks = text => [...String(text || '').matchAll(MAPS_LINK)].map(m => m[0].replace(/[.,!?]+$/, ''));

// Coordinates and name from a full Google Maps URL. The place pin (!3d..!4d..) beats the
// viewport centre (@lat,lon); ?q=lat,lon and ?query= are understood too.
export function parseMapsUrl(href) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const s = (() => { try { return decodeURIComponent(url.href); } catch { return url.href; } })();
  let lat = null, lon = null, m;
  if ((m = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(s))) { lat = +m[1]; lon = +m[2]; }
  else if ((m = /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(s))) { lat = +m[1]; lon = +m[2]; }
  const q = url.searchParams.get('q') || url.searchParams.get('query') || url.searchParams.get('ll') || url.searchParams.get('destination') || '';
  if (lat == null && (m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q))) { lat = +m[1]; lon = +m[2]; }
  const pm = /\/maps\/place\/([^/@?]+)/.exec(url.pathname);
  let query = pm ? (() => { try { return decodeURIComponent(pm[1].replace(/\+/g, ' ')); } catch { return pm[1].replace(/\+/g, ' '); } })() : '';
  if (!query && q && !/^\s*-?\d/.test(q)) query = q;
  query = clean(query);
  if (lat == null && !query) return null;
  return { lat, lon, name: query.split(',')[0].trim(), query };
}

// Follow a maps.app.goo.gl short link (a few redirects, Google hosts only) and parse the result.
export async function resolveMapsLink(link, fetcher = fetch) {
  let u;
  try { u = new URL(link); } catch { return null; }
  for (let hop = 0; hop < 5 && SHORT_HOSTS.has(u.hostname); hop++) {
    const r = await fetcher(u.href, { redirect: 'manual', headers: { 'User-Agent': UA } });
    const loc = r.headers.get('location');
    if (!loc) break;
    u = new URL(loc, u);
    if (/^consent\.google\./.test(u.hostname) && u.searchParams.get('continue')) u = new URL(u.searchParams.get('continue'));
  }
  if (!/google\./.test(u.hostname) && !SHORT_HOSTS.has(u.hostname)) return null;
  const parsed = parseMapsUrl(u.href);
  return parsed ? { ...parsed, url: link } : null;
}
