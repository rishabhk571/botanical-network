// End-to-end dry run: the real Worker and Workflow in local `wrangler dev` (local KV and
// Workflows), every outside API replaced by test/mock-apis.mjs. Sends signed webhooks for:
//   1. a normal food Reel            -> place, nearest station, confirmation DM
//   2. a visual-only Reel showing a metro station board and exit gate -> station-only pin, gate 3
//   3. a "comment for location" Reel, then a follow-up DM with a Maps link -> draft, question, place
//   4. a non-Delhi travel Reel (primary model 429s) -> fallback model, Obsidian note
//   5. a Reel whose CDN link expired -> caption-only analysis
//   6. a Reel shared as its instagram.com link (the live shape): Apify fetches the video, the
//      location tag and the comments; the stall has no name, so it is pinned to the tagged area
//      and marked approximate; a Reel sheet with the transcript and on-screen text is queued
//   7. a DM that is only a Reel's link -> read through Apify like a shared Reel
// plus echo, stranger, duplicate-delivery, dashboard-test-sample, bad-signature and auth checks,
// and the /health call that subscribes the inbox account to the `messages` webhook.
//
//   node test/dry-run.mjs          run, check, clean up
//   node test/dry-run.mjs --keep   leave the queue un-acked and both servers running (for the app test)
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { startMocks } from './mock-apis.mjs';

const KEEP = process.argv.includes('--keep');
const here = dirname(fileURLToPath(import.meta.url));
const W = 'http://127.0.0.1:8787', M = 'http://127.0.0.1:8790';
const SECRET = 'test-app-secret', SYNC = 'test-sync', OWNER = 'u-owner', ME = '178400';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = [];
const check = (name, cond, detail = '') => { results.push({ name, ok: !!cond }); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

const { server, log } = await startMocks(8790);
const persist = mkdtempSync(join(tmpdir(), 'bn-ig-dry-'));
const vars = {
  GEMINI_BASE: `${M}/gemini`, PLACES_BASE: `${M}/places`, NOMINATIM_BASE: `${M}/nominatim`, IG_GRAPH_BASE: `${M}/ig`, APIFY_BASE: `${M}/apify`, APIFY_TOKEN: 'test-apify',
  GEMINI_API_KEY: 'test-gemini', GOOGLE_PLACES_API_KEY: 'test-places', IG_ACCESS_TOKEN: 'test-ig',
  IG_APP_SECRET: SECRET, IG_VERIFY_TOKEN: 'test-verify', SYNC_BEARER_TOKEN: SYNC, LOG_WEBHOOKS: '1', ALLOWED_SENDER_IDS: OWNER,
};
const args = [join(here, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js'), 'dev', '--port', '8787', '--ip', '127.0.0.1', '--persist-to', persist, '--show-interactive-dev-session=false',
  ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
const wr = spawn(process.execPath, args, { cwd: join(here, '..'), env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let wrOut = '';
wr.stdout.on('data', d => { wrOut += d; }); wr.stderr.on('data', d => { wrOut += d; });

const stop = () => { try { wr.kill(); } catch { /* gone */ } server.close(); try { rmSync(persist, { recursive: true, force: true }); } catch { /* locked */ } };
process.on('SIGINT', () => { stop(); process.exit(1); });

async function until(fn, ms, label) {
  const t0 = Date.now();
  for (;;) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${label}`); await sleep(500); }
}
const sign = raw => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;
let n = 0;
const dm = (sender, message) => ({ object: 'instagram', entry: [{ id: ME, time: Date.now(), messaging: [{ sender: { id: sender }, recipient: { id: ME }, timestamp: Date.now(), message: { mid: `mid-${++n}-${Date.now()}`, ...message } }] }] });
const reel = (sc, title) => ({ attachments: [{ type: 'ig_reel', payload: { url: `${M}/media/${sc}.mp4`, title, reel_video_id: sc } }] });
async function post(body, signed = true) {
  const raw = JSON.stringify(body);
  return fetch(`${W}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(signed ? { 'X-Hub-Signature-256': sign(raw) } : {}) }, body: raw });
}
const auth = { Authorization: `Bearer ${SYNC}` };
const dmCount = async () => (await (await fetch(`${M}/_log`)).json()).dms.length;
// The app's live line (Receiving): resolves to the open socket, or to null when the upgrade is refused.
const LIVE = `${W.replace(/^http/, 'ws')}/live`;
const openLive = protocols => new Promise(resolve => {
  const ws = new WebSocket(LIVE, protocols);
  ws.onopen = () => resolve(ws);
  ws.onerror = () => resolve(null);
});
const live = [];

try {
  await until(async () => (await fetch(`${W}/`)).ok, 120000, 'wrangler dev');
  console.log('wrangler dev is up\n');

  // --- protocol checks
  check('/live refused with a wrong token', (await openLive(['bn-live', 'nope'])) === null);
  check('/live refused without the bn-live subprotocol', (await openLive([SYNC])) === null);
  check('/live answers 426 to a plain GET', (await fetch(LIVE.replace(/^ws/, 'http'))).status === 426);
  const ws = await openLive(['bn-live', SYNC]);
  check('/live opens with the sync token as the second subprotocol', ws && ws.protocol === 'bn-live', ws?.protocol);
  if (ws) ws.onmessage = e => live.push(String(e.data));
  ws?.send('ping');
  await until(() => live.includes('pong'), 5000, 'pong');
  check('"ping" is answered "pong" (auto-response, the hub stays asleep)', live.includes('pong'));
  check('webhook verify: right token echoes the challenge', (await (await fetch(`${W}/webhook?hub.mode=subscribe&hub.verify_token=test-verify&hub.challenge=4242`)).text()) === '4242');
  check('webhook verify: wrong token is refused', (await fetch(`${W}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`)).status === 403);
  check('unsigned webhook is refused', (await post(dm(OWNER, { text: 'hi' }), false)).status === 401);
  check('/queue needs the bearer token', (await fetch(`${W}/queue`)).status === 401);
  const pre = await fetch(`${W}/queue`, { method: 'OPTIONS', headers: { Origin: 'http://tauri.localhost', 'Access-Control-Request-Headers': 'authorization' } });
  check('CORS preflight allows the app', pre.status === 204 && /Authorization/i.test(pre.headers.get('access-control-allow-headers') || ''));

  // The App Dashboard's Test button: entry id 0 and the Login for Business `changes` shape. It must
  // not start a run or claim the owner (if it did, every check below would fail).
  const sample = { object: 'instagram', entry: [{ id: '0', time: 1, changes: [{ field: 'messages', value: { sender: { id: '12334' }, recipient: { id: '23245' }, timestamp: '1527459824', message: { mid: 'random_mid', text: 'random_text' } } }] }] };
  check('dashboard test sample answered 200', (await post(sample)).status === 200);

  // --- scenario 1 first, so the owner is set by the owner
  const first = dm(OWNER, reel('food', 'Best tandoori momos in Kalkaji 🔥 @kasafoods'));
  const r1 = await post(first);
  check('food Reel webhook answered 200 straight away', r1.status === 200);
  await until(async () => (await dmCount()) >= 1, 90000, 'reply 1');

  await post(dm('u-stranger', reel('food', 'spam')));                                  // ignored: not the owner
  await post({ object: 'instagram', entry: [{ id: ME, time: 1, messaging: [{ sender: { id: ME }, recipient: { id: OWNER }, timestamp: 1, message: { mid: 'echo-1', text: 'Added …', is_echo: true } }] }] });
  await post(first);                                                                   // Meta retrying the same delivery
  await post(dm(OWNER, reel('station', '')));                                          // no caption: visuals only
  await post(dm(OWNER, reel('comment', 'This rooftop is unreal 😍 Comment LOCATION and I\'ll DM you')));
  await post(dm(OWNER, reel('travel', 'Goa diaries: best bakery in Anjuna')));
  await until(async () => (await dmCount()) >= 4, 120000, 'replies 2-4');

  // --- scenario 3, step 2: forward the place with a Maps link
  await post(dm(OWNER, { text: 'Creator replied: it\'s Cafe Tesu in Sunder Nagar https://www.google.com/maps/place/Cafe+Tesu/@28.60,77.24,17z/data=!3d28.6025!4d77.2421' }));
  await until(async () => (await dmCount()) >= 5, 90000, 'reply 5');

  // --- scenario 5: expired CDN link, caption only
  await post(dm(OWNER, reel('expired', 'Tandoori momos at Kasa Foods, Kalkaji')));
  await until(async () => (await dmCount()) >= 6, 90000, 'reply 6');

  // --- scenarios 6 and 7: Apify
  await post(dm(OWNER, { attachments: [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/DgAMAR1/', title: 'Hardworking Afghani lady 📍Amar Colony', reel_video_id: 'amar' } }] }));
  await until(async () => (await dmCount()) >= 7, 90000, 'reply 7');
  await post(dm(OWNER, { text: 'https://www.instagram.com/reel/DgLINK2/' }));
  await until(async () => (await dmCount()) >= 8, 90000, 'reply 8');
  await sleep(1500);

  const L = await (await fetch(`${M}/_log`)).json();
  console.log('\nDMs sent back on Instagram:');
  L.dms.forEach((d, i) => console.log(`  ${i + 1}. to ${d.to}: ${d.text.replace(/\n/g, ' / ')}`));
  console.log('');

  check('every reply went to the owner, from the inbox account, with the bearer token', L.dms.every(d => d.to === OWNER && d.account === ME && d.auth));
  check('stranger, echo and duplicate delivery made no extra runs', L.dms.length === 8 && L.media.filter(x => x === 'food').length === 1, `${L.dms.length} replies, food media fetched ${L.media.filter(x => x === 'food').length}x`);
  check('reply 1 reads "Added Kasa Foods at Nehru Enclave (gate 4) under food" (nearest exit to the pin)', L.dms[0].text === 'Added Kasa Foods at Nehru Enclave (gate 4) under food', L.dms[0].text);
  check('station-only Reel: pinned at Hauz Khas, gate 3', L.dms.some(d => d.text === 'Added Kunzum Travel Cafe at Hauz Khas (gate 3) under food'));
  check('comment-for-location Reel: asks for the place', L.dms.some(d => /Where is "Hidden rooftop cafe"\?/.test(d.text)));
  check('travel Reel: saved to travel notes', L.dms.some(d => /Saved Baba Au Rhum \(Goa\) to your travel notes/.test(d.text)));
  check('follow-up DM: Cafe Tesu added (draft category kept)', /^Added Cafe Tesu at .+ under food$/.test(L.dms[4].text), L.dms[4].text);
  check('expired media link: caption-only analysis still added the place', /Added Kasa Foods/.test(L.dms[5].text) && L.media.includes('expired'));
  check('Apify: one run per post, bearer header (never the query), 1 result, charge cap', L.apify.length === 2 && L.apify.every(a => a.auth && !a.tokenInQuery && a.limit === 1 && a.maxItems === '1' && a.maxUsd === '0.05'), JSON.stringify(L.apify));
  check('Apify Reel: the video was fetched and uploaded, not the post page', L.media.includes('amar') && L.uploads.some(u => u.sc === 'amar' && u.received === 4096));
  const ga = L.gemini.find(g => g.sc === 'amar');
  check('Gemini got the video, the location tag, the creator\'s comment and the sheet request', ga?.hasFile && ga.tag === 'Amar Colony' && ga.comments && ga.sheetAsked, JSON.stringify(ga));
  check('unnamed stall: pinned to the tagged area, marked approximate, not asked about', /^Added Afghani food stall near Gurudwara at .+ \(approximate: Amar Colony\) under food$/.test(L.dms[6].text), L.dms[6].text);
  check('area pin used Nominatim with the area, after the landmark search', L.nominatim.includes('Gurudwara, Amar Colony, Delhi') && L.nominatim.includes('Amar Colony, South Delhi'), JSON.stringify(L.nominatim.filter(q => /Amar/.test(q))));
  check('link-only DM: read through Apify and added', L.dms[7].text === 'Added Big Chill Cafe at Khan Market (gate 4) under food', L.dms[7].text);

  const ups = L.uploads.filter(u => u.received != null);
  check('media streamed to the Files API with a Content-Length (not chunked)', ups.length === 6 && ups.every(u => u.contentLength === '4096' && !u.chunked && u.received === 4096 && u.command === 'upload, finalize'), JSON.stringify(ups.map(u => [u.sc, u.contentLength, u.chunked])));
  check('uploaded bytes are the Reel itself', ups.every(u => u.head.startsWith(`FAKEVIDEO:${u.sc}`)));
  check('Gemini files deleted after reading', ['food', 'station', 'comment', 'travel', 'amar', 'DgLINK2'].every(s => L.deleted.includes(s)));
  check('structured output requested on every call', L.gemini.every(g => g.schema && g.mime === 'application/json'));
  check('travel Reel: 429 on gemini-3.8-flash fell back to gemini-3.5-flash-lite', L.gemini.some(g => g.sc === 'travel' && g.model === 'gemini-3.8-flash') && L.gemini.some(g => g.sc === 'travel' && g.model === 'gemini-3.5-flash-lite'));
  check('Places: Pro-only field mask and NCR bias on every call', L.places.length > 0 && L.places.every(p => p.fieldMask === 'places.id,places.displayName,places.formattedAddress,places.location,places.types' && p.bias?.rectangle?.low?.latitude === 28.2));
  check('no Places call for the outside-NCR place or the Maps-link place', !L.places.some(p => /Goa|Tesu/i.test(p.textQuery)));
  check('Nominatim tried when Places had no match', L.nominatim.some(q => /Kunzum/.test(q)));

  const q = await (await fetch(`${W}/queue`, { headers: auth })).json();
  const places = q.items.filter(i => i.kind === 'place').map(i => i.place);
  const notes = q.items.filter(i => i.kind === 'note').map(i => i.note);
  const sheets = q.items.filter(i => i.kind === 'sheet').map(i => i.sheet);
  writeFileSync(join(tmpdir(), 'bn-ig-dry-queue.json'), JSON.stringify(q, null, 2));
  console.log(`\nqueue: ${places.length} places, ${notes.length} notes, ${sheets.length} sheets (copy in ${join(tmpdir(), 'bn-ig-dry-queue.json')})`);
  const by = name => places.find(x => x.name === name);
  check('queue format is botanical-network/1', q.format === 'botanical-network/1');
  const nudges = live.filter(m => m !== 'pong').map(m => JSON.parse(m));
  const announced = nudges.flatMap(m => m.ids || []);
  check('live line: one "queue" nudge per DM that queued something, carrying its ids', nudges.length === 8 && nudges.every(m => m.type === 'queue' && m.ids.length > 0), `${nudges.length} nudges`);
  check('live line: every announced id is in the queue, and every queued item was announced', announced.every(id => q.items.some(i => i.id === id)) && q.items.every(i => announced.includes(i.id)), `${announced.length} announced, ${q.items.length} queued`);
  ws?.close(1000, 'done');
  const kasa = by('Kasa Foods');
  check('Kasa Foods: coordinates, nearest station, distance, category, notes', kasa?.station === 'nehru-enclave' && kasa.lat === 28.5457 && kasa.distanceM > 0 && kasa.category === 'food' && /momos/.test(kasa.notes) && kasa.geocoded === 'Kalkaji, New Delhi', JSON.stringify(kasa));
  check('Kunzum: station-only pin with gate, no coordinates', by('Kunzum Travel Cafe')?.station === 'hauz-khas' && by('Kunzum Travel Cafe').gate === '3' && by('Kunzum Travel Cafe').lat === undefined);
  const tesu = by('Cafe Tesu');
  check('Cafe Tesu: Maps-link coordinates + the draft\'s notes and tags', tesu && tesu.lat === 28.6025 && /cold coffee/.test(tesu.notes) && tesu.tags.includes('rooftop') && tesu.category === 'food', JSON.stringify(tesu));
  const stall = by('Afghani food stall near Gurudwara');
  check('stall: area coordinates, "approximate" tag and note', stall && stall.lat === 28.5627 && stall.tags.includes('approximate') && /^Approximate pin: Amar Colony/.test(stall.notes), JSON.stringify(stall));
  const amarSheet = sheets.find(x => /DgAMAR1\.md$/.test(x.filename));
  check('one Reel sheet per shared post', sheets.length === 7, sheets.map(x => x.filename).join(' | '));
  check('Reel sheet: transcript, 0:33 on-screen text, location tag, creator comment', amarSheet && /## Said/.test(amarSheet.markdown) && /\*\*0:33\*\* Signboard: "Kabul Kitchen"/.test(amarSheet.markdown) && /location_tag: "Amar Colony"/.test(amarSheet.markdown) && /\(creator\): Gurudwara road/.test(amarSheet.markdown), amarSheet?.filename);
  check('Baba Au Rhum: Obsidian note, not a place', notes.length === 1 && notes[0].filename.endsWith('Baba Au Rhum.md') && /city: "Goa"/.test(notes[0].markdown) && !by('Baba Au Rhum'));
  check('no uncaught errors in the Worker log', !/Uncaught|Error: /.test(wrOut), wrOut.match(/.*(Uncaught|Error: ).*/)?.[0] || '');

  const h = await (await fetch(`${W}/health`, { headers: auth })).json();
  check('/health: secrets, KV, models, Places key, Instagram account (booleans only)', h.kv && h.gemini.primaryAvailable && h.gemini.fallbackAvailable && h.places.key && h.instagram.ok && h.instagram.accounts[0]?.username === 'botanical.inbox.test' && h.apify?.token && h.apify.usedToday === 2 && Object.values(h.secrets).every(v => v === true), JSON.stringify(h));
  const L2 = await (await fetch(`${M}/_log`)).json();
  check('/health subscribed the inbox account to `messages`, once', L2.subscribed.length === 1 && L2.subscribed[0].account === ME && L2.subscribed[0].fields === 'messages', JSON.stringify(L2.subscribed));
  const h2 = await (await fetch(`${W}/health`, { headers: auth })).json();
  check('second /health finds the subscription and adds nothing', h2.instagram.ok && !h2.instagram.accounts[0].added && (await (await fetch(`${M}/_log`)).json()).subscribed.length === 1);

  if (KEEP) {
    console.log(`\n--keep: Worker at ${W} (bearer ${SYNC}) with ${q.items.length} items queued; Ctrl+C to stop.`);
  } else {
    const ack = await (await fetch(`${W}/queue/ack`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: q.items.map(i => i.id) }) })).json();
    const after = await (await fetch(`${W}/queue`, { headers: auth })).json();
    check('ack removes exactly the pulled items', ack.acked === q.items.length && after.items.length === 0);
  }
} catch (e) {
  check(`run finished (${e.message})`, false);
  console.log(wrOut.split('\n').slice(-40).join('\n'));
} finally {
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (!KEEP || failed) { stop(); process.exit(failed ? 1 : 0); }
}
