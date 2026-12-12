// Stand-ins for Meta's CDN, Apify's Instagram scraper, Gemini (Files API + generateContent), Places Text Search,
// Nominatim and the Instagram API with Unified Login (send, accounts, webhook subscription), for test/dry-run.mjs. Each scenario's "video" is a
// few bytes whose name tells the fake Gemini which answer to give.
import http from 'node:http';

const ok = (res, body, headers = {}) => { res.writeHead(200, { 'Content-Type': 'application/json', ...headers }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
const readBody = req => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
const p = o => ({ station: null, gate: null, tags: [], notes: '', city: '', is_delhi_ncr: true, location_missing: false, source: '', ...o });

export const ANSWERS = {
  food: [p({ name: 'Kasa Foods', query: 'Kasa Foods, Kalkaji, Delhi', category: 'food', tags: ['momos', 'street food'], notes: 'Tandoori momos ₹120; open till 11 pm', city: 'South Delhi' })],
  station: [p({ name: 'Kunzum Travel Cafe', query: 'Kunzum Travel Cafe, Hauz Khas Village, Delhi', category: 'food', tags: ['cafe'], notes: 'Pay what you like for coffee; 12 min walk from the gate', station: 'Hauz Khas Metro Station', gate: 'Gate No. 3', city: 'South Delhi' })],
  comment: [p({ name: 'Hidden rooftop cafe', query: 'rooftop cafe, Delhi', category: 'food', tags: ['rooftop', 'sunset'], notes: 'Sunset views, cold coffee ₹180', city: 'Delhi', location_missing: true })],
  followup: [p({ name: 'Cafe Tesu', query: 'Cafe Tesu, Sunder Nagar, Delhi', category: 'other', tags: ['cafe'], city: 'Central Delhi' })],
  travel: [p({ name: 'Baba Au Rhum', query: 'Baba Au Rhum, Anjuna, Goa', category: 'food', tags: ['bakery', 'beach'], notes: 'Croissants and rum cake; go before 10 am', city: 'Goa', is_delhi_ncr: false })],
  // Apify scenarios: an unnamed stall (the post's location tag gives the area) and a link-only DM.
  amar: [p({ name: 'Afghani food stall near Gurudwara', query: 'Gurudwara, Amar Colony, Delhi', category: 'food', tags: ['street food'], notes: 'Afghani dishes, ₹150', city: 'South Delhi', has_own_name: false, area: null })],
  DgLINK2: [p({ name: 'Big Chill Cafe', query: 'Big Chill Cafe, Khan Market, Delhi', category: 'food', tags: ['cafe'], notes: 'Pasta and cheesecake', city: 'Central Delhi', area: 'Khan Market' })],
};
const SHEETS = { amar: { transcript: 'Yeh Afghani aunty ka stall hai (This is an Afghani aunty\'s stall)', on_screen: [{ time: '0:33', seen: 'Signboard: "Kabul Kitchen"' }] } };
// Apify's dataset rows by shortcode.
const APIFY = port => ({
  DgAMAR1: { type: 'Video', caption: 'Hardworking Afghani lady 📍Amar Colony', ownerUsername: 'delhifoodtest', locationName: 'Amar Colony', videoDuration: 34.1,
    videoUrl: `http://127.0.0.1:${port}/media/amar.mp4`, displayUrl: `http://127.0.0.1:${port}/media/amarcover.mp4`,
    latestComments: [{ ownerUsername: 'fan1', text: 'Exact location?', replies: [{ ownerUsername: 'delhifoodtest', text: 'Gurudwara road, Amar Colony' }] }] },
  DgLINK2: { type: 'Video', caption: 'Khan Market classic', ownerUsername: 'cafetest', locationName: 'New Delhi', videoUrl: `http://127.0.0.1:${port}/media/DgLINK2.mp4` },
});
const PLACES = {
  kasa: { id: 'g-kasa', displayName: { text: 'Kasa Foods' }, formattedAddress: 'Kalkaji, New Delhi', location: { latitude: 28.5457, longitude: 77.2508 }, types: ['restaurant'] },
  chill: { id: 'g-chill', displayName: { text: 'Big Chill Cafe' }, formattedAddress: 'Khan Market, New Delhi', location: { latitude: 28.6003, longitude: 77.2270 }, types: ['cafe'] },
};

export function startMocks(port = 8790) {
  const log = { media: [], uploads: [], deleted: [], gemini: [], places: [], nominatim: [], dms: [], subscribed: [], apify: [] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const path = url.pathname;
    const body = await readBody(req);
    let m;
    if (path === '/_log') return ok(res, log);
    if (path === '/apify/v2/acts/apify~instagram-scraper/run-sync-get-dataset-items' && req.method === 'POST') {
      const input = JSON.parse(body);
      const code = (/\/(?:p|reel|tv)\/([\w-]+)/.exec(input.directUrls?.[0] || '') || [])[1];
      log.apify.push({ code, auth: req.headers.authorization === 'Bearer test-apify', limit: input.resultsLimit, maxItems: url.searchParams.get('maxItems'), maxUsd: url.searchParams.get('maxTotalChargeUsd'), tokenInQuery: url.searchParams.has('token') });
      const row = APIFY(port)[code];
      return ok(res, row ? [row] : [{ error: 'not_found', errorDescription: 'Post not found' }]);
    }
    if (path === '/apify/v2/users/me') return req.headers.authorization === 'Bearer test-apify' ? ok(res, { data: { username: 'tester' } }) : (res.writeHead(401), res.end('{}'));
    if ((m = /^\/media\/(\w+)\.mp4$/.exec(path))) {
      log.media.push(m[1]);
      if (m[1] === 'expired') { res.writeHead(403); return res.end('URL signature expired'); }
      const bytes = Buffer.from(`FAKEVIDEO:${m[1]}:`.padEnd(4096, '.'));
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length });
      return res.end(bytes);
    }
    if (path === '/gemini/upload/v1beta/files' && req.method === 'POST') {
      const sc = JSON.parse(body).file.display_name.replace(/^ig-/, '');
      log.uploads.push({ sc, start: req.headers['x-goog-upload-command'], declaredLength: req.headers['x-goog-upload-header-content-length'], type: req.headers['x-goog-upload-header-content-type'] });
      return ok(res, '{}', { 'x-goog-upload-url': `http://127.0.0.1:${port}/gemini/upload-session/${sc}` });
    }
    if ((m = /^\/gemini\/upload-session\/(\w+)$/.exec(path))) {
      Object.assign(log.uploads.find(u => u.sc === m[1]) || {}, { received: body.length, contentLength: req.headers['content-length'] || null, chunked: req.headers['transfer-encoding'] || null, command: req.headers['x-goog-upload-command'], head: body.subarray(0, 20).toString() });
      return ok(res, { file: { name: `files/${m[1]}`, uri: `http://127.0.0.1:${port}/gemini/v1beta/files/${m[1]}`, mimeType: 'video/mp4', state: 'PROCESSING' } });
    }
    if ((m = /^\/gemini\/v1beta\/files\/(\w+)$/.exec(path))) {
      if (req.method === 'DELETE') { log.deleted.push(m[1]); return ok(res, {}); }
      return ok(res, { name: `files/${m[1]}`, state: 'ACTIVE' });
    }
    if (path === '/gemini/v1beta/models') return ok(res, { models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.5-flash-lite' }] });
    if ((m = /^\/gemini\/v1beta\/models\/([^:]+):generateContent$/.exec(path))) {
      const model = decodeURIComponent(m[1]);
      const reqBody = JSON.parse(body);
      const parts = reqBody.contents[0].parts;
      const file = parts.find(x => x.fileData)?.fileData?.fileUri || '';
      const prompt = parts.map(x => x.text || '').join('\n');
      // No file: a follow-up DM, or a post whose media link had expired (caption only).
      const sc = file ? file.split('/').pop() : /Cafe Tesu/.test(prompt) ? 'followup' : /could not be opened/.test(prompt) && /Kasa Foods/.test(prompt) ? 'food' : 'none';
      log.gemini.push({ model, sc, hasFile: !!file, schema: !!reqBody.generationConfig?.responseSchema, mime: reqBody.generationConfig?.responseMimeType,
        tag: (/tagged with the location "([^"]+)"/.exec(prompt) || [])[1] || '', comments: /\(creator\): Gurudwara road/.test(prompt), sheetAsked: /on_screen: what is shown/.test(prompt) });
      if (sc === 'travel' && model === 'gemini-3.8-flash') { res.writeHead(429, { 'Content-Type': 'application/json' }); return res.end('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}'); }
      return ok(res, { candidates: [{ content: { parts: [{ text: JSON.stringify({ places: ANSWERS[sc] || [], ...(SHEETS[sc] || {}) }) }] }, finishReason: 'STOP' }] });
    }
    if (path === '/places/v1/places:searchText') {
      const q = JSON.parse(body);
      log.places.push({ textQuery: q.textQuery, fieldMask: req.headers['x-goog-fieldmask'], bias: q.locationBias });
      if (!q.textQuery) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"error":{"code":400}}'); }
      return ok(res, /kasa/i.test(q.textQuery) ? { places: [PLACES.kasa] } : /big chill/i.test(q.textQuery) ? { places: [PLACES.chill] } : {});
    }
    if (path === '/nominatim/search') {
      const q = url.searchParams.get('q');
      log.nominatim.push(q);
      // Only the area query finds something: a suburb-rank hit for Amar Colony.
      return ok(res, /^Amar Colony, /.test(q) ? [{ lat: '28.5627', lon: '77.2378', name: 'Amar Colony', display_name: 'Amar Colony, Lajpat Nagar, New Delhi', type: 'suburb', place_rank: 20 }] : []);
    }
    if ((m = /^\/ig\/v[\d.]+\/(\d+)\/messages$/.exec(path)) && req.method === 'POST') {
      const j = JSON.parse(body);
      log.dms.push({ account: m[1], to: j.recipient.id, text: j.message.text, auth: req.headers.authorization === 'Bearer test-ig' });
      return ok(res, { recipient_id: j.recipient.id, message_id: `out-${log.dms.length}` });
    }
    if (/^\/ig\/v[\d.]+\/me\/assigned_instagram_accounts$/.test(path)) return ok(res, { data: [{ id: '178400', username: 'botanical.inbox.test' }] });
    if ((m = /^\/ig\/v[\d.]+\/(\d+)\/subscribed_apps$/.exec(path))) {
      if (req.method === 'POST') { log.subscribed.push({ account: m[1], fields: url.searchParams.get('subscribed_fields') }); return ok(res, { success: true }); }
      const on = log.subscribed.some(x => x.account === m[1]);
      return ok(res, { data: on ? [{ id: 'app-1', name: 'Botanical Network Inbox', subscribed_fields: ['messages'] }] : [] });
    }
    res.writeHead(404); res.end('mock: no route ' + path);
  });
  return new Promise(r => server.listen(port, '127.0.0.1', () => r({ server, log, port })));
}
