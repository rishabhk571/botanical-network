// Shared constants and small helpers. Nothing here touches the network.

export const FORMAT = 'botanical-network/1';
// Must match CATEGORIES in src/app.js and the allowed set in tools/make_places.py.
export const CATEGORIES = ['worship', 'food', 'sights', 'monument', 'nature', 'culture', 'activity', 'shopping', 'other'];
// validatePlace() in src/app.js ignores coordinates more than 150 km from here.
export const DELHI = { lat: 28.62, lon: 77.2 };
export const NCR_LIMIT_KM = 150;
// Delhi-NCR box, the same one tools/make_places.py gives Nominatim.
export const NCR_RECT = { low: { latitude: 28.2, longitude: 76.7 }, high: { latitude: 29.2, longitude: 77.9 } };
export const NCR_VIEWBOX = '76.70,29.20,77.90,28.20'; // left, top, right, bottom

// Same slug as src/app.js (station ids and place ids are slugs of the display name).
export const slug = s => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function haversineKm(a, b) {
  const R = 6371, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export async function hmacSha256Hex(secret, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

// Constant-time string comparison (for signatures and bearer tokens).
export function safeEqual(a, b) {
  a = String(a ?? ''); b = String(b ?? '');
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// The token an app offers when it opens the live line: browsers can't set an Authorization header on a
// WebSocket, so it rides as the second subprotocol ("bn-live, <token>"). Null when the header lacks it.
export function offeredToken(header, protocol) {
  const parts = String(header || '').split(',').map(x => x.trim()).filter(Boolean);
  return parts[0] === protocol && parts.length === 2 ? parts[1] : null;
}

// Instagram caps a text message at 1000 UTF-8 bytes.
export function truncateBytes(s, max) {
  s = String(s);
  if (enc.encode(s).length <= max) return s;
  let out = '';
  for (const ch of s) { if (enc.encode(out + ch + '…').length > max) break; out += ch; }
  return out + '…';
}

export const todayKey = () => new Date().toISOString().slice(0, 10);
export const clean = v => (v == null ? '' : String(v)).trim();
// Gemini sometimes writes "null" or "none" instead of leaving a field out.
export const orNull = v => { const s = clean(v); return !s || /^(null|none|n\/a|unknown|not (shown|mentioned)|-)$/i.test(s) ? null : s; };
