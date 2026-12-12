// node --test test/unit.test.mjs   (no network: fetch and KV are stubbed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStation, nearestStation, nearestGate, stationName } from '../src/lib/stations.js';
import { parseMapsUrl, resolveMapsLink, extractMapsLinks, PLACES_FIELD_MASK, placesSearch } from '../src/lib/geo.js';
import { locatePlace, mergeFollowUp, replyText, toObsidianNote, toAppPlace, toReelSheet, areaQueries } from '../src/lib/pipeline.js';
import { normalizePlaces, normalizeSheet, cityOnly, PLACE_SCHEMA, MEDIA_SCHEMA } from '../src/lib/gemini.js';
import { scrapeableUrl, mediaFiles, commentLines, scrapePost } from '../src/lib/apify.js';
import { parseWebhook, pickMedia, permalink, shortcodeFromId, sendText, ensureSubscribed } from '../src/lib/instagram.js';
import { senderAllowed, takePlacesQuota } from '../src/lib/store.js';
import { CATEGORIES, hmacSha256Hex, truncateBytes, offeredToken } from '../src/lib/util.js';

const kv = () => { const m = new Map(); return { m, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); }, list: async ({ prefix }) => ({ keys: [...m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }) }; };
const place = o => ({ name: 'X', query: 'X, Delhi', category: 'food', tags: [], notes: '', station: null, gate: null, city: '', is_delhi_ncr: true, location_missing: false, source: '', ...o });
const miss = () => ({ none: true });

test('station names resolve like the app (aliases, suffixes, bare keys)', () => {
  assert.equal(resolveStation('Hauz Khas'), 'hauz-khas');
  assert.equal(resolveStation('Hauz Khas Metro Station'), 'hauz-khas');
  assert.equal(resolveStation('RK Ashram Marg'), 'ramakrishna-ashram-marg');
  assert.equal(resolveStation('INA'), 'dilli-haat-ina');
  assert.equal(resolveStation('Kalkaji'), 'kalkaji-mandir');
  assert.equal(resolveStation('Govindpuri'), 'govind-puri');
  assert.equal(resolveStation('Atlantis'), null);
});

test('nearest station skips regional-only stations', () => {
  const n = nearestStation(28.6328, 77.2197);              // Connaught Place
  assert.equal(n.station, 'rajiv-chowk');
  assert.ok(n.distanceM < 600);
  const ghaziabad = nearestStation(28.6700, 77.4200);
  assert.notEqual(stationName(ghaziabad.station), '');
});

test('Google Maps URLs: pin beats viewport, q=lat,lon, place names', () => {
  const p = parseMapsUrl('https://www.google.com/maps/place/Cafe+Tesu,+Sunder+Nagar/@28.60,77.24,17z/data=!3d28.6025!4d77.2421');
  assert.deepEqual([p.lat, p.lon, p.name], [28.6025, 77.2421, 'Cafe Tesu']);
  assert.equal(parseMapsUrl('https://maps.google.com/?q=28.55,77.25').lat, 28.55);
  assert.equal(parseMapsUrl('https://www.google.com/maps/search/?api=1&query=Big+Chill+Khan+Market').name, 'Big Chill Khan Market');
  assert.deepEqual(extractMapsLinks('here https://maps.app.goo.gl/AbC123. thanks'), ['https://maps.app.goo.gl/AbC123']);
});

test('maps.app.goo.gl short links follow redirects without leaving Google', async () => {
  const hops = { 'https://maps.app.goo.gl/AbC123': 'https://www.google.com/maps/place/Kasa+Foods/@28.54,77.25,17z/data=!3d28.5401!4d77.2502' };
  const fake = async u => ({ headers: new Headers(hops[u] ? { location: hops[u] } : {}) });
  const r = await resolveMapsLink('https://maps.app.goo.gl/AbC123', fake);
  assert.deepEqual([r.lat, r.lon, r.name], [28.5401, 77.2502, 'Kasa Foods']);
  const evil = async () => ({ headers: new Headers({ location: 'https://evil.example/maps/place/x/@1,2' }) });
  assert.equal(await resolveMapsLink('https://maps.app.goo.gl/x', evil), null);
});

test('Places request uses only Text Search Pro fields and the NCR bias', async () => {
  assert.equal(PLACES_FIELD_MASK, 'places.id,places.displayName,places.formattedAddress,places.location,places.types');
  for (const banned of ['websiteUri', 'nationalPhoneNumber', 'rating', 'reviews']) assert.ok(!PLACES_FIELD_MASK.includes(banned));
  const env = { GOOGLE_PLACES_API_KEY: 'k', BN_KV: kv(), PLACES_DAILY_CAP: '2' };
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ places: [{ id: 'p', displayName: { text: 'Kasa' }, formattedAddress: 'Kalkaji', location: { latitude: 28.54, longitude: 77.25 } }] })); };
  const r = await placesSearch(env, 'Kasa Foods, Kalkaji, Delhi');
  assert.equal(r.hit.name, 'Kasa');
  assert.equal(seen.init.headers['X-Goog-FieldMask'], PLACES_FIELD_MASK);
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.locationBias.rectangle, { low: { latitude: 28.2, longitude: 76.7 }, high: { latitude: 29.2, longitude: 77.9 } });
  await placesSearch(env, 'b');
  assert.equal((await placesSearch(env, 'c')).skipped, 'daily Places cap reached');
});

test('locatePlace: coordinates, named station, station-only pin, outside NCR, missing', async () => {
  const at = (lat, lon) => ({ placesSearch: async () => ({ hit: { lat, lon, address: 'addr', via: 'google' } }), nominatim: miss });
  const none = { placesSearch: async () => miss(), nominatim: async () => miss() };
  let r = await locatePlace({}, place({ name: 'Kasa Foods' }), at(28.5494, 77.2590));
  assert.equal(r.kind, 'place'); assert.ok(r.place.station); assert.ok(r.place.lat);
  r = await locatePlace({}, place({ station: 'Hauz Khas', gate: '3' }), at(28.5535, 77.1940));
  assert.equal(r.place.station, 'hauz-khas'); assert.equal(r.place.gate, '3');
  r = await locatePlace({}, place({ station: 'Hauz Khas', gate: '3' }), none);
  assert.deepEqual([r.kind, r.place.station, r.place.lat], ['place', 'hauz-khas', undefined]);
  r = await locatePlace({}, place({}), at(15.55, 73.75));    // Goa
  assert.equal(r.kind, 'note');
  r = await locatePlace({}, place({ is_delhi_ncr: false }), none);
  assert.equal(r.kind, 'note');
  r = await locatePlace({}, place({ location_missing: true }), none);
  assert.equal(r.kind, 'missing');
  r = await locatePlace({}, place({}), none);
  assert.equal(r.kind, 'missing');
});

test('a follow-up DM fills the newest draft and keeps its notes', () => {
  const drafts = [{ name: 'Hidden rooftop cafe', notes: 'Try the cold coffee, ₹180', category: 'food', tags: ['rooftop'], source: 'https://www.instagram.com/reel/abc/' }, { name: 'Older', notes: '' }];
  const link = { lat: 28.6025, lon: 77.2421, name: 'Cafe Tesu', query: 'Cafe Tesu, Sunder Nagar' };
  const { places, remaining } = mergeFollowUp(drafts, [place({ name: 'Cafe Tesu', category: 'other', tags: ['cafe'] })], link, 'its Cafe Tesu');
  assert.equal(places[0].name, 'Cafe Tesu');
  assert.equal(places[0].category, 'food');
  assert.equal(places[0].lat, 28.6025);
  assert.ok(places[0].notes.includes('cold coffee'));
  assert.equal(places[0].source, 'https://www.instagram.com/reel/abc/');
  assert.deepEqual(places[0].tags, ['rooftop', 'cafe']);
  assert.equal(remaining.length, 1);
  assert.equal(mergeFollowUp(drafts, [], null, 'Cafe Tesu Sunder Nagar').places[0].query, 'Cafe Tesu Sunder Nagar, Delhi');
});

test('replies read like the spec', () => {
  assert.equal(replyText({ added: [{ name: 'Kasa Foods', station: 'Nehru Enclave', category: 'food' }] }), 'Added Kasa Foods at Nehru Enclave under food');
  assert.match(replyText({ missing: ['Rooftop cafe'] }), /Reply with the place name or a Google Maps link/);
  assert.match(replyText({}), /couldn't spot a place/);
});

test('Obsidian note has front matter and a safe file name', () => {
  const n = toObsidianNote(place({ name: 'Baba Au Rhum: Anjuna/Goa', city: 'Goa', notes: 'Croissants', source: 'https://www.instagram.com/reel/x/' }), null, new Date('2026-12-12T10:00:00Z'));
  assert.equal(n.filename, '2026-12-12 Baba Au Rhum Anjuna Goa.md');
  assert.match(n.markdown, /^---\ntitle: "Baba Au Rhum: Anjuna\/Goa"\ncity: "Goa"/);
  assert.match(n.markdown, /\[Instagram\]\(https:\/\/www\.instagram\.com\/reel\/x\/\)/);
});

test('Gemini output is normalised to the schema and the 9 categories', () => {
  assert.deepEqual(PLACE_SCHEMA.properties.places.items.properties.category.enum, CATEGORIES);
  const [p] = normalizePlaces({ places: [{ name: ' Kasa ', category: 'Cafe', tags: '#Momos, cheap', station: 'null', gate: 'Gate No. 2', is_delhi_ncr: true }] });
  assert.deepEqual([p.name, p.category, p.station, p.gate, p.location_missing], ['Kasa', 'other', null, '2', false]);
  assert.deepEqual(p.tags, ['momos', 'cheap']);
  assert.deepEqual(normalizePlaces({ places: [{ name: '' }] }), []);
});

test('webhook parsing: reels, echoes, share+ig_post duplicates, permalinks', () => {
  const body = { object: 'instagram', entry: [{ id: '178', time: 1, messaging: [
    { sender: { id: 'u1' }, recipient: { id: '178' }, timestamp: 1, message: { mid: 'm1', attachments: [{ type: 'ig_reel', payload: { url: 'https://lookaside.fbsbx.com/x', title: 'Momos!', reel_video_id: '3512345678901234567' } }] } },
    { sender: { id: '178' }, recipient: { id: 'u1' }, timestamp: 2, message: { mid: 'm2', text: 'Added …', is_echo: true } },
    { sender: { id: 'u1' }, recipient: { id: '178' }, timestamp: 3, message: { mid: 'm3', attachments: [{ type: 'share', payload: { url: 'u' } }, { type: 'ig_post', payload: { url: 'u', ig_post_media_id: '3512345678901234567', title: 'cap' } }] } },
  ] }] };
  const [a, b, c] = parseWebhook(body);
  assert.equal(a.account, '178');
  assert.equal(a.isTest, false);
  assert.equal(pickMedia(a.attachments).type, 'ig_reel');
  assert.equal(b.isEcho, true);
  assert.deepEqual(c.attachments.map(x => x.type), ['ig_post']);
  const code = shortcodeFromId('3512345678901234567');
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  assert.equal([...code].reduce((n, ch) => n * 64n + BigInt(A.indexOf(ch)), 0n), 3512345678901234567n);
  assert.equal(shortcodeFromId('3512345678901234567_1784'), code);
  assert.equal(shortcodeFromId('abc'), '');
  assert.equal(permalink(a.attachments[0]), `https://www.instagram.com/reel/${code}/`);
  assert.equal(permalink({ type: 'ig_post', url: 'https://www.instagram.com/p/AbC/?igsh=1', id: '' }), 'https://www.instagram.com/p/AbC/');
});

test('owner lock and helpers', async () => {
  const env = { BN_KV: kv() };
  assert.equal(await senderAllowed(env, 'me'), true);
  assert.equal(await senderAllowed(env, 'stranger'), false);
  assert.equal(await senderAllowed({ BN_KV: kv(), ALLOWED_SENDER_IDS: 'a, b' }, 'b'), true);
  assert.equal(await senderAllowed({ BN_KV: kv(), ALLOWED_SENDER_IDS: 'a' }, 'me'), false);
  assert.equal(await hmacSha256Hex('secret', 'body'), 'dc46983557fea127b43af721467eb9b3fde2338fe3e14f51952aa8478c13d355');
  assert.ok(new TextEncoder().encode(truncateBytes('é'.repeat(800), 990)).length <= 990);
  assert.equal(await takePlacesQuota({ BN_KV: kv(), PLACES_DAILY_CAP: '0' }), false);
  assert.ok(toAppPlace(place({ name: 'Y' }), { station: 'aiims' }).station === 'aiims');
});

test('webhook parsing: Facebook Login for Business `changes` shape and the dashboard test sample', () => {
  const [m] = parseWebhook({ object: 'instagram', entry: [{ id: '1784', time: 1, changes: [{ field: 'messages', value: { sender: { id: 'u9' }, recipient: { id: '1784' }, timestamp: '1700000000', message: { mid: 'm9', text: 'Cafe Tesu' } } }, { field: 'comments', value: { id: 'c1' } }] }] });
  assert.deepEqual([m.account, m.sender, m.text, m.timestamp, m.isTest], ['1784', 'u9', 'Cafe Tesu', 1700000000, false]);
  const [t] = parseWebhook({ object: 'instagram', entry: [{ id: '0', time: 1, changes: [{ field: 'messages', value: { sender: { id: '12334' }, recipient: { id: '23245' }, timestamp: '1527459824', message: { mid: 'random_mid', text: 'random_text' } } }] }] });
  assert.equal(t.isTest, true);
});

test('Unified Login calls: send as the inbox account, subscribe once', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  let subscribed = false;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', auth: init.headers?.Authorization });
    const u = new URL(url);
    const json = b => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (u.pathname.endsWith('/assigned_instagram_accounts')) return json({ data: [{ id: '1784', username: 'alpha.inbox' }] });
    if (u.pathname.endsWith('/subscribed_apps')) {
      if ((init.method || 'GET') === 'POST') { subscribed = true; return json({ success: true }); }
      return json({ data: subscribed ? [{ subscribed_fields: ['messages'] }] : [] });
    }
    if (u.pathname.endsWith('/messages')) return json({ message_id: 'x' });
    return new Response('{}', { status: 404 });
  };
  try {
    const env = { IG_ACCESS_TOKEN: 'tok' };
    assert.deepEqual(await sendText(env, '1784', 'u1', 'hi'), { ok: true });
    assert.equal(calls[0].url, 'https://graph.facebook.com/v27.0/1784/messages');
    assert.equal(calls[0].auth, 'Bearer tok');
    calls.length = 0;
    assert.deepEqual(await sendText(env, '', 'u1', 'hi'), { ok: true });          // no hint: first assigned account
    assert.deepEqual(calls.map(c => new URL(c.url).pathname), ['/v27.0/me/assigned_instagram_accounts', '/v27.0/1784/messages']);
    const first = await ensureSubscribed(env);
    assert.equal(first.ok, true);
    assert.equal(first.accounts[0].added, true);
    assert.ok(calls.some(c => c.method === 'POST' && c.url.endsWith('/1784/subscribed_apps?subscribed_fields=messages')));
    const again = await ensureSubscribed(env);
    assert.equal(again.ok, true);
    assert.equal(again.accounts[0].added, undefined);
    assert.deepEqual(await ensureSubscribed({}), { ok: false, error: 'IG_ACCESS_TOKEN is not set' });
  } finally { globalThis.fetch = realFetch; }
});

test('Apify: post links only, media best-first, comments with the creator marked', () => {
  assert.equal(scrapeableUrl('https://www.instagram.com/reels/Dgt5ubSTExQ/?igsh=x'), 'https://www.instagram.com/reel/Dgt5ubSTExQ/');
  assert.equal(scrapeableUrl('https://instagram.com/p/ABC_1-2/'), 'https://www.instagram.com/p/ABC_1-2/');
  assert.equal(scrapeableUrl('https://www.instagram.com/delhifood/'), '');
  assert.equal(scrapeableUrl('https://scontent.cdninstagram.com/v/x.mp4'), '');
  assert.deepEqual(mediaFiles({ videoUrl: 'v', displayUrl: 'd' }), [{ url: 'v', type: 'video', fallback: 'd' }]);
  assert.deepEqual(mediaFiles({ displayUrl: 'd' }), [{ url: 'd', type: 'image' }]);
  assert.equal(mediaFiles({ childPosts: [{ displayUrl: 'a' }, { videoUrl: 'b' }, {}, { displayUrl: 'c' }, { displayUrl: 'd' }, { displayUrl: 'e' }] }).length, 4);
  const lines = commentLines({ ownerUsername: 'chef', latestComments: [{ ownerUsername: 'fan', text: 'where?', replies: [{ ownerUsername: 'chef', text: 'Amar Colony' }] }] });
  assert.deepEqual(lines, ['@fan: where?', '(creator): Amar Colony']);
});

test('Apify: token in the header, capped per day, skipped without a token', async () => {
  assert.deepEqual(await scrapePost({}, 'https://www.instagram.com/reel/X/'), { skipped: 'no Apify token' });
  const env = { APIFY_TOKEN: 'tok', BN_KV: kv(), APIFY_DAILY_CAP: '1' };
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url: String(url), init }; return new Response(JSON.stringify([{ type: 'Video', videoUrl: 'v', locationName: 'Amar Colony', ownerUsername: 'o', caption: 'c' }])); };
  const r = await scrapePost(env, 'https://www.instagram.com/reel/X/');
  assert.equal(r.post.location, 'Amar Colony');
  assert.equal(r.post.files[0].url, 'v');
  assert.equal(seen.init.headers.Authorization, 'Bearer tok');
  assert.ok(!seen.url.includes('tok') && seen.url.includes('maxItems=1') && seen.url.includes('maxTotalChargeUsd='));
  assert.equal(JSON.parse(seen.init.body).resultsLimit, 1);
  assert.deepEqual(await scrapePost(env, 'https://www.instagram.com/reel/Y/'), { skipped: 'daily Apify cap reached' });
});

test('an unnamed place or a bare area is pinned there, marked approximate; a city alone is not enough', async () => {
  const amar = { hit: { lat: 28.5627, lon: 77.2378, name: 'Amar Colony', address: 'Amar Colony', rank: 20, via: 'osm' } };
  const city = { hit: { lat: 28.61, lon: 77.21, name: 'New Delhi', address: 'New Delhi', rank: 16, via: 'osm' } };
  const deps = { placesSearch: async () => ({ skipped: 'no Places key' }), nominatim: async (env, q) => (/^Amar Colony/.test(q) ? amar : /^Lodhi/.test(q) ? city : miss()) };
  const r = await locatePlace({}, place({ name: 'Afghani stall', query: 'Gurudwara, Amar Colony, Delhi', has_own_name: false, area: 'Amar Colony', location_missing: true }), deps);
  assert.equal(r.kind, 'place');
  assert.equal(r.place.approx, 'Amar Colony');
  assert.ok(r.place.tags.includes('approximate') && /^Approximate pin: Amar Colony/.test(r.place.notes));
  assert.equal((await locatePlace({}, place({ location_missing: true, area: null }), deps)).kind, 'missing');
  assert.equal((await locatePlace({}, place({ area: 'Lodhi' }), deps)).kind, 'missing');      // only a city-rank hit
  // OSM does not know the narrow area: the broader part of it is pinned instead.
  const asked = [];
  const janak = { hit: { lat: 28.6219, lon: 77.0875, name: 'Janakpuri', address: 'Janakpuri', rank: 18, via: 'osm' } };
  const wide = { placesSearch: async () => ({ skipped: 'no Places key' }), nominatim: async (env, q) => (asked.push(q), /^Janakpuri/.test(q) ? janak : miss()) };
  const cafe = await locatePlace({}, place({ name: 'Coffee Kulture', query: 'Coffee Kulture, Choti Sabzi Mandi, Janakpuri, New Delhi', area: 'Choti Sabzi Mandi, Janakpuri', city: 'New Delhi' }), wide);
  assert.equal(cafe.kind, 'place');
  assert.equal(cafe.place.approx, 'Choti Sabzi Mandi, Janakpuri');
  assert.deepEqual(asked.slice(1), ['Choti Sabzi Mandi, Janakpuri, New Delhi', 'Janakpuri, New Delhi']);
  assert.deepEqual(areaQueries('Janakpuri, New Delhi', 'New Delhi'), ['Janakpuri, New Delhi']);
  assert.ok(cityOnly('New Delhi') && cityOnly('Delhi, India') && cityOnly('Gurugram') && !cityOnly('Delhi Cantt') && !cityOnly('Amar Colony'));
  assert.match(replyText({ added: [{ name: 'Afghani stall', station: 'Lajpat Nagar', category: 'food', approx: 'Amar Colony' }] }), /\(approximate: Amar Colony\)/);
});

test('Gemini sheet and the Reel sheet file', () => {
  assert.ok(MEDIA_SCHEMA.required.includes('on_screen') && MEDIA_SCHEMA.properties.places === PLACE_SCHEMA.properties.places);
  assert.equal(normalizeSheet({ places: [] }), null);
  const sheet = normalizeSheet({ transcript: ' hello ', on_screen: [{ time: '0:33', seen: 'Sign: "Kabul Kitchen"' }, { time: '1:00', seen: '' }] });
  assert.deepEqual(sheet, { transcript: 'hello', onScreen: [{ time: '0:33', seen: 'Sign: "Kabul Kitchen"' }] });
  const s = toReelSheet({ source: 'https://www.instagram.com/reel/Dgt5ubSTExQ/', kind: 'Reel', post: { owner: 'chef', location: 'Amar Colony', duration: 34, comments: ['(creator): near the gurudwara'] }, caption: 'line 1\nline 2', sheet, summary: { added: [{ name: 'Kabul Kitchen', station: 'Lajpat Nagar', category: 'food' }] }, created: new Date('2026-12-12T10:00:00Z') });
  assert.equal(s.filename, '2026-12-12 Kabul Kitchen Dgt5ubSTExQ.md');
  assert.match(s.markdown, /location_tag: "Amar Colony"/);
  assert.match(s.markdown, /> line 1\n> line 2/);
  assert.match(s.markdown, /- \*\*0:33\*\* Sign: "Kabul Kitchen"/);
  assert.match(s.markdown, /## Top comments\n\n- \(creator\): near the gurudwara/);
  assert.match(toReelSheet({ summary: {}, kind: 'post' }).markdown, /could not be opened/);
});

test('exit gate: one read from the post wins, else the station exit nearest the pin', () => {
  assert.equal(nearestGate('kailash-colony', 28.55544, 77.24209), '1');
  assert.equal(nearestGate('moolchand', 28.5643, 77.2341), null);             // no numbered exits in OSM
  const base = { name: 'Azimi Brew & Bites', category: 'food', tags: [], notes: '', source: '' };
  const at = { station: 'kailash-colony', lat: 28.55544, lon: 77.24209, distanceM: 10 };
  assert.equal(toAppPlace(base, at).gate, '1');
  assert.equal(toAppPlace({ ...base, gate: '7' }, at).gate, '7');
  assert.equal(toAppPlace(base, { station: 'kailash-colony' }).gate, undefined);  // station-only pin: no point to measure from
  assert.equal(toAppPlace(base, { ...at, approx: 'Amar Colony' }).gate, '1');     // as approximate as the station, and tagged so
});

test('live line: the token is the second subprotocol after bn-live, nothing else', () => {
  assert.equal(offeredToken('bn-live, abc123', 'bn-live'), 'abc123');
  assert.equal(offeredToken('bn-live,abc123', 'bn-live'), 'abc123');
  assert.equal(offeredToken('abc123', 'bn-live'), null);
  assert.equal(offeredToken('bn-live', 'bn-live'), null);
  assert.equal(offeredToken('other, abc123', 'bn-live'), null);
  assert.equal(offeredToken('bn-live, abc, extra', 'bn-live'), null);
  assert.equal(offeredToken(null, 'bn-live'), null);
});
