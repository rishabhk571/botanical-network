// Turning Gemini's place list into app places, Obsidian notes or drafts awaiting a location.
import { DELHI, NCR_LIMIT_KM, haversineKm, clean, slug } from './util.js';
import { resolveStation, nearestStation, nearestGate, stationById, stationName } from './stations.js';
import { placesSearch, nominatim } from './geo.js';
import { cityOnly } from './gemini.js';

// A station named in the post wins over the nearest one only if it is this close to the pin.
const NAMED_STATION_MAX_KM = 3;
// An area pin must be a suburb, neighbourhood or smaller (Nominatim place_rank; a city is 16).
const AREA_MIN_RANK = 17;
const CITY_IN = /delhi|gurugram|gurgaon|noida|ghaziabad|faridabad/i;

// The area, then ever broader parts of it, for when OpenStreetMap does not know the narrow one:
// "Choti Sabzi Mandi, Janakpuri" tries itself, then "Janakpuri". A whole city is never tried.
export function areaQueries(area, city) {
  const parts = clean(area).split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < parts.length && out.length < 3; i++) {
    const a = parts.slice(i).join(', ');
    if (cityOnly(a)) break;
    out.push(CITY_IN.test(a) ? a : `${a}, ${clean(city) || 'Delhi'}`);
  }
  return out;
}

// Where is this place? Returns one of
//   { kind: 'place', place }      a botanical-network/1 place for the app's import
//   { kind: 'note', p, geo }      outside Delhi-NCR: goes to the Obsidian queue
//   { kind: 'missing', p }        no location yet: kept as a draft, the user is asked for it
// A place with no name of its own, or found only by its area, is pinned there and marked
// approximate instead of asking the user.
export async function locatePlace(env, p, deps = { placesSearch, nominatim }) {
  if (p.is_delhi_ncr === false) return { kind: 'note', p, geo: null };
  const stationId = p.station ? resolveStation(p.station) : null;
  const area = clean(p.area);
  if (p.location_missing && p.lat == null && !stationId && !area) return { kind: 'missing', p };

  let geo = null, approx = '';
  const tried = [];
  if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) geo = { lat: p.lat, lon: p.lon, name: p.name, address: '', via: 'maps link' };
  const query = clean(p.query) || `${p.name}, Delhi`;
  if (!geo) {
    const g = await deps.placesSearch(env, query);
    if (g.hit) geo = g.hit; else tried.push(g.skipped || g.error || 'Google: no match');
  }
  if (!geo) {
    const n = await deps.nominatim(env, query);
    if (n.hit) geo = n.hit; else tried.push(n.error || 'OSM: no match');
  }
  if (geo && p.has_own_name === false) approx = area || query.replace(/,\s*(new\s+)?delhi$/i, '');
  if (!geo && area) {
    for (const q of areaQueries(area, p.city)) {
      const n = await deps.nominatim(env, q);
      if (n.hit && (n.hit.rank == null || n.hit.rank >= AREA_MIN_RANK)) { geo = n.hit; approx = area; break; }
      tried.push(n.error || (n.hit ? `OSM: "${q}" is too wide an area` : `OSM: no match for "${q}"`));
      if (n.error) break;
    }
  }

  if (geo) {
    if (haversineKm(geo, DELHI) > NCR_LIMIT_KM) return { kind: 'note', p, geo };
    let station = null, distanceM = null;
    if (stationId) {
      const d = haversineKm(geo, stationById(stationId));
      if (d <= NAMED_STATION_MAX_KM) { station = stationId; distanceM = Math.round(d * 1000); }
    }
    if (!station) ({ station, distanceM } = nearestStation(geo.lat, geo.lon));
    return { kind: 'place', place: toAppPlace(p, { station, distanceM, lat: geo.lat, lon: geo.lon, address: geo.address, approx }), via: geo.via, approx };
  }
  // Station-only pin: the post showed or named the metro station but the place itself was not found.
  if (stationId) return { kind: 'place', place: toAppPlace(p, { station: stationId }), via: 'station', tried };
  return { kind: 'missing', p, tried };
}

// The app's import format (see validatePlace in src/app.js). The app derives the id from the name.
export function toAppPlace(p, loc) {
  const place = { name: p.name, station: loc.station };
  // A gate shown or said in the post wins; otherwise the station's exit nearest the pin.
  const gate = p.gate || (Number.isFinite(loc.lat) ? nearestGate(loc.station, loc.lat, loc.lon) : null);
  if (gate) place.gate = gate;
  if (Number.isFinite(loc.lat)) { place.lat = +loc.lat.toFixed(6); place.lon = +loc.lon.toFixed(6); }
  if (loc.distanceM != null) place.distanceM = loc.distanceM;
  place.category = p.category;
  place.tags = loc.approx ? [...new Set([...(p.tags || []), 'approximate'])] : p.tags;
  place.notes = loc.approx ? `Approximate pin: ${loc.approx} (the post gives no exact address). ${p.notes || ''}`.trim().slice(0, 500) : p.notes;
  if (loc.approx) place.approx = loc.approx;
  place.source = p.source || '';
  if (loc.address) place.geocoded = loc.address;
  return place;
}

const yamlStr = s => JSON.stringify(String(s ?? ''));
const fileSafe = s => String(s).replace(/[\\/:*?"<>|#^[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Place';

// A Markdown note for the Obsidian travel queue (places outside Delhi-NCR).
export function toObsidianNote(p, geo, created = new Date()) {
  const day = created.toISOString().slice(0, 10);
  const mapsQuery = encodeURIComponent(geo?.address || p.query || p.name);
  const maps = `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`;
  const tags = ['instagram', 'travel', p.category, ...(p.tags || [])].map(t => slug(t)).filter(Boolean);
  const lines = [
    '---',
    `title: ${yamlStr(p.name)}`,
    `city: ${yamlStr(p.city || '')}`,
    `category: ${p.category}`,
    `tags: [${[...new Set(tags)].join(', ')}]`,
    `source: ${yamlStr(p.source || '')}`,
    `maps: ${yamlStr(maps)}`,
    ...(geo ? [`location: [${geo.lat.toFixed(6)}, ${geo.lon.toFixed(6)}]`] : []),
    `saved: ${day}`,
    '---',
    '',
    `# ${p.name}`,
    '',
    p.notes || '',
    '',
    `- Where: ${geo?.address || p.query || p.city || 'unknown'}`,
    `- Map: [Google Maps](${maps})`,
    ...(p.source ? [`- Saved from: [Instagram](${p.source})`] : []),
    '',
  ];
  return { filename: `${day} ${fileSafe(p.name)}.md`, markdown: lines.join('\n'), name: p.name, city: p.city || '' };
}

export const draftOf = (p, source) => ({
  name: p.name, query: p.query, category: p.category, tags: p.tags, notes: p.notes, city: p.city, area: p.area || null, has_own_name: p.has_own_name,
  station: p.station, gate: p.gate, source: p.source || source || '', created: new Date().toISOString(),
});

const union = (a, b) => [...new Set([...(a || []), ...(b || [])])].slice(0, 6);
const joinNotes = (a, b) => (!b || (a && a.includes(b)) ? a || '' : !a || b.includes(a) ? b : `${a} · ${b}`).slice(0, 500);

// A text DM after a "comment for location" post: pair what it names (a Maps link and/or the
// places Gemini read from it) with the waiting drafts, newest draft first.
export function mergeFollowUp(drafts, found, link, text) {
  let ps = found.map(p => ({ ...p }));
  if (link && (link.lat != null || link.name)) {
    const fromLink = { lat: link.lat ?? undefined, lon: link.lon ?? undefined, location_missing: false };
    if (link.lat == null) { delete fromLink.lat; delete fromLink.lon; }
    if (ps.length) ps[0] = { ...ps[0], ...fromLink, name: ps[0].name || link.name, query: ps[0].query || link.query };
    else ps = [{ name: link.name || 'Saved place', query: link.query || link.name || '', category: 'other', tags: [], notes: '', station: null, gate: null, city: '', is_delhi_ncr: true, source: '', ...fromLink }];
  }
  // Gemini unavailable and the message is short: take it as the place name.
  const bare = clean(text);
  if (!ps.length && drafts.length && bare && bare.length <= 80 && !/https?:\/\//.test(bare)) {
    ps = [{ name: bare, query: `${bare}, Delhi`, category: 'other', tags: [], notes: '', station: null, gate: null, city: '', is_delhi_ncr: true, location_missing: false, source: '' }];
  }
  const rest = drafts.slice();
  const places = ps.map(p => {
    const d = rest.shift();
    if (!d) return p;
    return {
      ...p,
      category: d.category && d.category !== 'other' ? d.category : p.category,
      tags: union(d.tags, p.tags),
      notes: joinNotes(d.notes, p.notes),
      station: p.station || d.station || null,
      gate: p.gate || d.gate || null,
      area: p.area || d.area || null,
      city: p.city || d.city || '',
      source: d.source || p.source || '',
    };
  });
  return { places, remaining: rest };
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const whereLine = a => `${a.name} at ${a.station}${a.gate ? ` (gate ${a.gate})` : ''}${a.approx ? ` (approximate: ${a.approx})` : ''} under ${a.category}`;

// The confirmation DM, e.g. "Added Kasa Foods at Nehru Enclave under food".
export function replyText({ added = [], notes = [], missing = [], waiting = [] }) {
  const out = [];
  if (added.length === 1) out.push(`Added ${whereLine(added[0])}`);
  else if (added.length) out.push(`Added ${plural(added.length, 'place')}:\n` + added.map(a => `• ${whereLine(a)}`).join('\n'));
  if (notes.length === 1) out.push(`Saved ${notes[0].name}${notes[0].city ? ` (${notes[0].city})` : ''} to your travel notes: it's outside Delhi-NCR`);
  else if (notes.length) out.push(`Saved ${plural(notes.length, 'place')} outside Delhi-NCR to your travel notes: ${notes.map(n => n.name).join(', ')}`);
  if (missing.length === 1) out.push(`Where is "${missing[0]}"? Reply with the place name or a Google Maps link, or forward the creator's DM. (Reply "skip" to drop it.)`);
  else if (missing.length) out.push(`No location for: ${missing.map(m => `"${m}"`).join(', ')}. Reply with a name or Maps link for the first; I'll ask for the rest after.`);
  if (!out.length) out.push("I couldn't spot a place in that. Send the place name or a Google Maps link and I'll add it.");
  if (waiting.length && !missing.length) out.push(`Still waiting on a location for "${waiting[0]}"${waiting.length > 1 ? ` and ${plural(waiting.length - 1, 'other')}` : ''}.`);
  return out.join('\n\n');
}

export const addedSummary = place => ({ name: place.name, station: stationName(place.station), gate: place.gate || '', category: place.category, ...(place.approx ? { approx: place.approx } : {}) });

// The Reel sheet: what the post says and shows, kept beside the inbox (reels/) so a place can be
// checked against its source later. post is Apify's record, when there was one.
export function toReelSheet({ source = '', kind = 'post', post = null, caption = '', sheet = null, summary, created = new Date() }) {
  const day = created.toISOString().slice(0, 10);
  const code = (/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/.exec(source) || [])[1] || '';
  const s = summary || {};
  const names = [...(s.added || []).map(a => a.name), ...(s.notes || []).map(n => n.name), ...(s.missing || [])];
  const title = names[0] || `Instagram ${kind}${post?.owner ? ` by @${post.owner}` : ''}`;
  const quote = t => String(t).split('\n').map(l => `> ${l}`).join('\n');
  const lines = [
    '---',
    `title: ${yamlStr(title)}`,
    `source: ${yamlStr(source)}`,
    ...(post?.owner ? [`creator: ${yamlStr('@' + post.owner)}`] : []),
    ...(post?.location ? [`location_tag: ${yamlStr(post.location)}`] : []),
    ...(post?.duration ? [`length_s: ${post.duration}`] : []),
    `places: [${names.map(yamlStr).join(', ')}]`,
    `saved: ${day}`,
    '---',
    '',
    `# ${title}`,
    '',
    ...(source ? [`Instagram ${kind}${post?.owner ? ` by @${post.owner}` : ''}: ${source}`, ''] : []),
    '## Places',
    ...(s.added || []).map(a => `- Added: ${a.name}, ${a.station}${a.gate ? ` gate ${a.gate}` : ''}${a.approx ? ` (approximate: ${a.approx})` : ''}, ${a.category}`),
    ...(s.notes || []).map(n => `- Travel note: ${n.name}${n.city ? `, ${n.city}` : ''}`),
    ...(s.missing || []).map(m => `- Waiting for a location: ${m}`),
    ...(names.length ? [] : ['- None found']),
    '',
  ];
  if (caption) lines.push('## Caption', '', quote(caption.slice(0, 2200)), '');
  if (sheet?.transcript) lines.push('## Said', '', sheet.transcript, '');
  if (sheet?.onScreen?.length) lines.push('## On screen', '', ...sheet.onScreen.map(r => `- **${r.time || '-'}** ${r.seen}`), '');
  if (post?.comments?.length) lines.push('## Top comments', '', ...post.comments.map(c => `- ${c}`), '');
  if (!sheet) lines.push('_The video or photos could not be opened, so this sheet has the text only._', '');
  // The post's shortcode keeps names unique; a DM'd photo has none, so it gets the time instead.
  const tag = code || created.toISOString().slice(11, 19).replace(/:/g, '');
  return { filename: `${day} ${fileSafe(title)} ${tag}.md`, markdown: lines.join('\n'), name: title };
}
