// Station matching, mirroring resolveStation() and nearestStation() in src/app.js and
// tools/make_places.py: names, everyday aliases, a last-resort "bare" key, and nearest
// station by straight-line distance over non-regional stations only.
import { STATIONS, STATION_ALIASES, GATES } from '../generated/stations.js';
import { slug, haversineKm } from './util.js';

const byId = new Map(STATIONS.map(([id, name, lat, lon, regional]) => [id, { id, name, lat, lon, regional: !!regional }]));
const bySlug = new Map(STATIONS.map(([id, name]) => [slug(name), id]));
const bareKey = s => slug(String(s).replace(/\(.*?\)/g, '').replace(/\b(metro|station)\b/gi, '')).replace(/-/g, '');
const byBare = new Map();
for (const [id, name] of STATIONS) { const k = bareKey(name); byBare.set(k, byBare.has(k) ? null : id); }

export const stationById = id => byId.get(id) || null;
export const stationName = id => (byId.get(id) || {}).name || String(id);

export function resolveStation(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (byId.has(raw)) return raw;
  const s = slug(raw).replace(/-metro(-station)?$/, '').replace(/-station$/, '');
  return bySlug.get(s) || STATION_ALIASES[s] || byBare.get(bareKey(raw)) || null;
}

// The station's numbered exit closest to a point (OpenStreetMap data, about half the stations
// have it); null when the station has none. Mirrors nearestGate() in src/app.js.
export function nearestGate(stationId, lat, lon) {
  let best = null, bd = Infinity;
  for (const [ref, glat, glon] of GATES[stationId] || []) {
    const d = haversineKm({ lat, lon }, { lat: glat, lon: glon });
    if (d < bd) { bd = d; best = ref; }
  }
  return best;
}

export function nearestStation(lat, lon) {
  let best = null, bd = Infinity;
  for (const s of byId.values()) {
    if (s.regional) continue;
    const d = haversineKm({ lat, lon }, s);
    if (d < bd) { bd = d; best = s; }
  }
  return best ? { station: best.id, distanceM: Math.round(bd * 1000) } : null;
}
