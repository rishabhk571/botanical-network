// Gemini: stream the shared media straight from Meta's CDN into the Files API (no buffering,
// no base64), then ask for a strict JSON list of places.
import { CATEGORIES, clean, orNull } from './util.js';

const base = env => (env.GEMINI_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
const MAX_MEDIA_BYTES = 95 * 1024 * 1024;

export const PLACE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    places: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          query: { type: 'STRING' },
          category: { type: 'STRING', enum: CATEGORIES },
          tags: { type: 'ARRAY', items: { type: 'STRING' } },
          notes: { type: 'STRING' },
          has_own_name: { type: 'BOOLEAN' },
          area: { type: 'STRING', nullable: true },
          station: { type: 'STRING', nullable: true },
          gate: { type: 'STRING', nullable: true },
          city: { type: 'STRING' },
          is_delhi_ncr: { type: 'BOOLEAN' },
          location_missing: { type: 'BOOLEAN' },
          source: { type: 'STRING' },
        },
        required: ['name', 'query', 'category', 'tags', 'notes', 'is_delhi_ncr', 'location_missing', 'source'],
        propertyOrdering: ['name', 'query', 'category', 'tags', 'notes', 'has_own_name', 'area', 'station', 'gate', 'city', 'is_delhi_ncr', 'location_missing', 'source'],
      },
    },
  },
  required: ['places'],
};

// For a post with its video or photos: the places plus a sheet of what was said and shown,
// which the app saves beside the inbox (reels/).
export const MEDIA_SCHEMA = {
  type: 'OBJECT',
  properties: {
    places: PLACE_SCHEMA.properties.places,
    transcript: { type: 'STRING' },
    on_screen: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { time: { type: 'STRING' }, seen: { type: 'STRING' } },
        required: ['time', 'seen'],
        propertyOrdering: ['time', 'seen'],
      },
    },
  },
  required: ['places', 'transcript', 'on_screen'],
  propertyOrdering: ['transcript', 'on_screen', 'places'],
};

const CATEGORY_GUIDE = 'worship (temples, gurudwaras, mosques, churches, dargahs), food (cafes, restaurants, street food, bakeries, bars), ' +
  'sights (viewpoints and landmarks that fit nowhere else), monument (tombs, forts, stepwells, heritage ruins), nature (parks, gardens, lakes, trails), ' +
  'culture (museums, galleries, libraries, theatres, art districts), activity (escape rooms, gaming, sports, cinemas, workshops), ' +
  'shopping (markets, malls, shops), other';

const fieldRules = source => `For each place:
- name: the place's own name as on its signboard, menu, bill, cup or bag, in the caption or comments, or said aloud; not the creator's name. Read signboards closely, even ones seen for a second or in Hindi. If the place is never named, describe it briefly with where it is (for example "Momos stall outside Lajpat Nagar metro").
- has_own_name: true when name is the place's real name, false when it is your description.
- query: a Google Maps search for it: name, locality, city. Example: "Kasa Foods, Kalkaji, Delhi". For a place with no name, search for the landmark it is at or near, then the area: "Gurudwara, Amar Colony, Delhi".
- area: the neighbourhood, market or locality it is in (for example "Amar Colony, Lajpat Nagar"), from the post's location tag, caption, comments, signs or speech; null if none of them says. A whole city ("Delhi", "Gurugram") is not an area.
- category: exactly one of: ${CATEGORY_GUIDE}.
- tags: 1 to 4 short lowercase tags.
- notes: one or two lines under 240 characters: what to order or do, prices in rupees as shown or said, timings, tips. When the post, a sign or a comment (above all the creator's or the place's own account) gives an exact address, a block, shop number or nearby landmark, start notes with it: "A Block, shop 21, near furniture market. ..."
- station: the Delhi Metro station only if it is shown on screen, written in the caption or said aloud; otherwise null. Never guess one.
- gate: the metro exit gate number only if shown or said; otherwise null.
- city: the city or area, for example "South Delhi", "Gurugram", "Jaipur".
- is_delhi_ncr: true for Delhi, Noida, Greater Noida, Gurugram, Ghaziabad and Faridabad; false for anywhere else.
- location_missing: true only when nothing says where it is: no name with an area, no area or landmark, no address and no metro station (for example when the creator only says "comment LOCATION and I'll DM you"). An area or landmark alone is enough to set it false.
- source: "${source || ''}".`;

export function mediaPrompt({ kind, caption, text, source, media = 'none', location = '', owner = '', comments = [] }) {
  const look = {
    video: 'Watch every frame and listen to all speech, which may be Hindi, English or Hinglish. Read on-screen text and captions, shop signboards (often shown for only a moment), menus and price boards, map pins, Delhi Metro station name boards and exit gate signs ("Gate No. 3").',
    image: 'Look at every photo closely. Read on-screen text, shop signboards, menus and price boards, map pins, Delhi Metro station name boards and exit gate signs ("Gate No. 3").',
    none: 'The video and photos could not be opened; work from the text below only.',
  }[media];
  return [
    `You are reading an Instagram ${kind}${owner ? ` by @${owner}` : ''} that someone saved so they can visit the places in it. They live in Delhi and use a Delhi Metro map app.`,
    look,
    location ? `The post is tagged with the location "${location}".` : '',
    caption ? `Post caption:\n"""${caption.slice(0, 2200)}"""` : 'The post has no caption.',
    comments.length ? `Top comments (followers often ask where it is; "(creator)" marks the creator's own replies):\n${comments.join('\n').slice(0, 3000)}` : '',
    text ? `Message sent with it:\n"""${text.slice(0, 1000)}"""` : '',
    'Return every distinct place the post recommends; one post can cover several spots.',
    fieldRules(source),
    'If the post shows no specific place at all, return an empty places list.',
    media === 'none' ? 'Set transcript to "" and on_screen to [].' :
      'Also fill in:\n- transcript: everything said in it, in the original language (Hindi in Latin letters), with an English translation in brackets after each Hindi sentence; "" if nothing is said.\n' +
      '- on_screen: what is shown, in order, one row per moment worth keeping: time as "m:ss" ("0:33") for a video or "photo 2" for photos, and seen: the text on signboards, menus, prices and captions word for word, and the place, dish or landmark shown. At most 25 rows.',
  ].filter(Boolean).join('\n\n');
}

export function messagePrompt({ text, drafts, link }) {
  const parts = [];
  if (drafts.length) {
    parts.push('Earlier the user saved Instagram posts whose location was missing. These drafts are newest first:\n' +
      JSON.stringify(drafts.map(d => ({ name: d.name, notes: d.notes, category: d.category, tags: d.tags, city: d.city })), null, 1));
    parts.push(`Now they sent the message below. It may be a reply forwarded from the creator, a place name, an address or a Google Maps link.\n"""${text.slice(0, 1500)}"""`);
    parts.push('Return the place or places the message identifies, matched to the drafts in the same order (newest draft first). Keep the drafts\' notes, category and tags unless the message adds something. Set location_missing to false when the message gives the place\'s name with its area, an address, a map link or a metro station.');
  } else {
    parts.push(`The user sent this message to save a place to their Delhi Metro map:\n"""${text.slice(0, 1500)}"""`);
    parts.push('Return the place or places it names. If it names no place, return {"places": []}.');
  }
  if (link && (link.name || link.lat != null)) parts.push(`The Google Maps link in it points to: ${JSON.stringify(link)}`);
  parts.push(fieldRules(drafts[0]?.source || ''));
  return parts.join('\n\n');
}

// Download from Meta's CDN and pipe the bytes straight into a resumable Files API upload.
// Returns { file } or { skipped: reason } (then the caller falls back to the caption alone).
export async function uploadMedia(env, media) {
  const r = await fetch(media.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; botanical-network-ig/1.0)' } });
  if (!r.ok) { await r.body?.cancel(); return { skipped: `media download ${r.status}` }; }
  let type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const len = Number(r.headers.get('content-length') || 0);
  if (!/^(video|image)\//.test(type)) {
    if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') { await r.body?.cancel(); return { skipped: `media is ${type}` }; }
    type = /reel|video/.test(media.type) ? 'video/mp4' : media.type === 'image' ? 'image/jpeg' : '';
    if (!type) { await r.body?.cancel(); return { skipped: 'unknown media type' }; }
  }
  if (!len) { await r.body?.cancel(); return { skipped: 'media size unknown' }; }
  if (len > MAX_MEDIA_BYTES) { await r.body?.cancel(); return { skipped: `media too large (${Math.round(len / 1048576)} MB)` }; }

  const start = await fetch(`${base(env)}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': env.GEMINI_API_KEY,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(len),
      'X-Goog-Upload-Header-Content-Type': type,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: `ig-${clean(media.id) || Date.now()}` } }),
  });
  const uploadUrl = start.headers.get('x-goog-upload-url');
  if (!start.ok || !uploadUrl) { await r.body?.cancel(); throw new Error(`Gemini upload start ${start.status}: ${(await start.text()).slice(0, 200)}`); }

  // FixedLengthStream keeps a Content-Length on the outgoing request while the bytes stream through.
  let body = r.body, pipe = null;
  if (typeof FixedLengthStream === 'function') {
    const fls = new FixedLengthStream(len);
    pipe = r.body.pipeTo(fls.writable);
    body = fls.readable;
  }
  const up = await fetch(uploadUrl, {
    method: 'POST',
    headers: { 'Content-Length': String(len), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body,
    ...(pipe ? {} : { duplex: 'half' }),
  });
  if (pipe) await pipe.catch(() => {});
  if (!up.ok) throw new Error(`Gemini upload ${up.status}: ${(await up.text()).slice(0, 200)}`);
  const f = (await up.json()).file || {};
  return { file: { name: f.name, uri: f.uri, mimeType: f.mimeType || type, state: f.state || 'PROCESSING', bytes: len } };
}

export async function fileState(env, name) {
  const r = await fetch(`${base(env)}/v1beta/${name}`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
  if (!r.ok) return r.status === 404 ? 'FAILED' : 'PROCESSING';
  return (await r.json()).state || 'PROCESSING';
}

export async function deleteFile(env, name) {
  const r = await fetch(`${base(env)}/v1beta/${name}`, { method: 'DELETE', headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
  return r.ok;
}

// One structured-output call, primary model first, then the fallback on any error
// (429 quota, 404 retired model, 5xx).
export async function generate(env, parts, schema = PLACE_SCHEMA) {
  if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
  const models = [...new Set([env.GEMINI_MODEL || 'gemini-3.8-flash', env.GEMINI_FALLBACK_MODEL].filter(Boolean))];
  const errors = [];
  for (const model of models) {
    const r = await fetch(`${base(env)}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
      }),
    });
    if (!r.ok) { errors.push(`${model} ${r.status}: ${(await r.text()).slice(0, 160)}`); continue; }
    const j = await r.json();
    const out = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
    try {
      const parsed = JSON.parse(out.replace(/^```(?:json)?\s*|\s*```$/g, ''));
      return { model, places: normalizePlaces(parsed), sheet: normalizeSheet(parsed) };
    } catch {
      errors.push(`${model}: reply was not JSON (${j.candidates?.[0]?.finishReason || 'no candidate'})`);
    }
  }
  throw new Error(errors.join(' | '));
}

// files: Gemini Files API uploads (a video, or up to four photos), possibly none.
export const readPost = (env, { files = [], caption, text, source, kind, location, owner, comments }) => {
  const media = files.some(f => /^video\//.test(f.mimeType)) ? 'video' : files.length ? 'image' : 'none';
  return generate(env, [
    ...files.map(f => ({ fileData: { mimeType: f.mimeType, fileUri: f.uri } })),
    { text: mediaPrompt({ kind, caption, text, source, media, location, owner, comments }) },
  ], MEDIA_SCHEMA);
};

// The transcript and on-screen notes, trimmed; null when there is nothing in them.
export function normalizeSheet(parsed) {
  const transcript = clean(parsed?.transcript).slice(0, 6000);
  const onScreen = (Array.isArray(parsed?.on_screen) ? parsed.on_screen : [])
    .map(r => ({ time: clean(r?.time).slice(0, 12), seen: clean(r?.seen).replace(/\s+/g, ' ').slice(0, 400) }))
    .filter(r => r.seen).slice(0, 25);
  return transcript || onScreen.length ? { transcript, onScreen } : null;
}

export const readMessage = (env, { text, drafts, link }) => generate(env, [{ text: messagePrompt({ text, drafts, link }) }]);

// A whole city is too wide to pin a place to.
const CITIES = /^(new\s+)?delhi$|^(delhi[\s-]?)?ncr$|^gurugram$|^gurgaon$|^noida$|^greater noida$|^ghaziabad$|^faridabad$|^india$/i;
export const cityOnly = area => !!area && CITIES.test(area.replace(/,?\s*(india|delhi ncr)$/i, '').trim()) && !/,/.test(area.replace(/,?\s*(india|delhi ncr)$/i, ''));

// Coerce whatever came back into the documented shape; drop nameless rows.
export function normalizePlaces(parsed) {
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.places) ? parsed.places : [];
  const out = [];
  for (const p of rows) {
    if (!p || typeof p !== 'object') continue;
    const name = clean(p.name).slice(0, 120);
    if (!name) continue;
    const cat = clean(p.category).toLowerCase();
    const tags = (Array.isArray(p.tags) ? p.tags : clean(p.tags).split(','))
      .map(t => clean(t).toLowerCase().replace(/^#/, '')).filter(Boolean).slice(0, 5);
    const gate = orNull(p.gate);
    out.push({
      name,
      query: clean(p.query) || name,
      category: CATEGORIES.includes(cat) ? cat : 'other',
      tags: [...new Set(tags)],
      notes: clean(p.notes).slice(0, 500),
      has_own_name: p.has_own_name !== false,
      area: cityOnly(orNull(p.area)) ? null : orNull(p.area),
      station: orNull(p.station),
      gate: gate ? gate.replace(/^gate\s*(number|no\.?)?\s*/i, '') : null,
      city: clean(p.city),
      is_delhi_ncr: p.is_delhi_ncr !== false,
      location_missing: p.location_missing === true,
      source: clean(p.source),
      ...(Number.isFinite(p.lat) && Number.isFinite(p.lon) ? { lat: p.lat, lon: p.lon } : {}),
    });
    if (out.length >= 10) break;
  }
  return out;
}
