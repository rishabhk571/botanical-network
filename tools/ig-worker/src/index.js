// Botanical Network Instagram inbox.
//
//   GET  /webhook      Meta's subscription check (hub.verify_token = IG_VERIFY_TOKEN)
//   POST /webhook      `messages` events: verify X-Hub-Signature-256, start a Workflow per DM, 200 at once
//   GET  /queue        places and travel notes ready for the app        (Authorization: Bearer SYNC_BEARER_TOKEN)
//   POST /queue/ack    {"ids": [...]} once the app has saved them        (bearer)
//   GET  /live         WebSocket for an open app (Receiving): a {"type":"queue","ids":[...]} nudge whenever
//                      a DM queues something. Token as the second subprotocol: "bn-live, <sync token>"
//   GET  /health       which secrets work, as booleans only, and subscribes the inbox account
//                      to the app's `messages` webhook if it is not yet  (bearer)
//   cron (weekly)      re-checks that subscription (the Unified Login token does not expire)
import { PlaceWorkflow } from './workflow.js';
import { LiveHub, LIVE_PROTOCOL, LIVE_NAME, liveConnections } from './live.js';
import { parseWebhook, ensureSubscribed } from './lib/instagram.js';
import { listQueue, ackQueue, senderAllowed, placesUsedToday } from './lib/store.js';
import { PLACES_FIELD_MASK } from './lib/geo.js';
import { apifyHealth } from './lib/apify.js';
import { FORMAT, hmacSha256Hex, safeEqual, sha256Hex, offeredToken } from './lib/util.js';

export { PlaceWorkflow, LiveHub };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });
const text = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

function bearerOk(request, env) {
  if (!env.SYNC_BEARER_TOKEN) return false;
  const h = request.headers.get('Authorization') || '';
  return safeEqual(h.replace(/^Bearer\s+/i, ''), env.SYNC_BEARER_TOKEN);
}

// The live line. The token never goes in the URL (observability logs URLs).
function openLive(request, env) {
  if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return text('expected a WebSocket upgrade', 426);
  const token = offeredToken(request.headers.get('Sec-WebSocket-Protocol'), LIVE_PROTOCOL);
  if (!env.SYNC_BEARER_TOKEN || !token || !safeEqual(token, env.SYNC_BEARER_TOKEN)) return text('unauthorized', 401);
  return env.LIVE_HUB.getByName(LIVE_NAME).fetch(request);
}

async function handleWebhook(request, env, ctx) {
  const raw = await request.text();
  if (!env.IG_APP_SECRET) return text('IG_APP_SECRET is not set', 503);
  const sig = request.headers.get('X-Hub-Signature-256') || '';
  if (!safeEqual(sig, `sha256=${await hmacSha256Hex(env.IG_APP_SECRET, raw)}`)) return text('bad signature', 401);
  let body;
  try { body = JSON.parse(raw); } catch { return text('EVENT_RECEIVED'); }
  if (env.LOG_WEBHOOKS === '1') ctx.waitUntil(env.BN_KV.put(`log:${Date.now()}`, raw, { expirationTtl: 3 * 86400 }));

  for (const m of parseWebhook(body)) {
    if (m.isEcho || m.isDeleted || m.sender === m.account) continue;   // our own replies come back as echoes
    if (m.isTest) { console.log('ignored the App Dashboard test sample'); continue; }
    if (!m.text && !m.attachments.length && !m.isUnsupported) continue;
    if (!(await senderAllowed(env, m.sender))) { console.log(`ignored DM from ${m.sender}`); continue; }
    const id = `m-${(await sha256Hex(m.mid)).slice(0, 40)}`;   // Meta retries: one run per message
    try { await env.PLACE_FLOW.create({ id, params: m }); }
    catch (e) { if (!/already|exists|duplicate/i.test(String(e))) console.error('workflow create failed', String(e)); }
  }
  return text('EVENT_RECEIVED');
}

async function health(env) {
  const out = {
    secrets: Object.fromEntries(['GEMINI_API_KEY', 'GOOGLE_PLACES_API_KEY', 'IG_ACCESS_TOKEN', 'IG_APP_SECRET', 'IG_VERIFY_TOKEN', 'SYNC_BEARER_TOKEN', 'APIFY_TOKEN'].map(k => [k, !!env[k]])),
    models: { primary: env.GEMINI_MODEL, fallback: env.GEMINI_FALLBACK_MODEL },
  };
  try { await env.BN_KV.put('health', new Date().toISOString()); out.kv = (await env.BN_KV.get('health')) != null; } catch { out.kv = false; }
  if (env.GEMINI_API_KEY) {
    const base = (env.GEMINI_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const r = await fetch(`${base}/v1beta/models?pageSize=1000`, { headers: { 'x-goog-api-key': env.GEMINI_API_KEY } });
    if (r.ok) {
      const names = new Set(((await r.json()).models || []).map(m => m.name.replace(/^models\//, '')));
      out.gemini = { key: true, primaryAvailable: names.has(env.GEMINI_MODEL), fallbackAvailable: names.has(env.GEMINI_FALLBACK_MODEL) };
    } else out.gemini = { key: false, status: r.status };
  }
  if (env.GOOGLE_PLACES_API_KEY) {
    // An empty query is rejected with 400 when the key is accepted, 403 when it is not. Errors are not billed.
    const base = (env.PLACES_BASE || 'https://places.googleapis.com').replace(/\/+$/, '');
    const r = await fetch(`${base}/v1/places:searchText`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, 'X-Goog-FieldMask': PLACES_FIELD_MASK }, body: '{"textQuery":""}' });
    out.places = { key: r.status === 400 || r.ok, status: r.status, usedToday: await placesUsedToday(env), dailyCap: Number(env.PLACES_DAILY_CAP || 150) };
  }
  if (env.APIFY_TOKEN) out.apify = await apifyHealth(env);
  if (env.IG_ACCESS_TOKEN) out.instagram = await ensureSubscribed(env);
  out.liveApps = await liveConnections(env);
  out.owner = (env.ALLOWED_SENDER_IDS || '') ? 'pinned by ALLOWED_SENDER_IDS' : (await env.BN_KV.get('owner')) ? 'set on first DM' : 'not set yet (first DM sets it)';
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (path === '/webhook') {
      if (request.method === 'GET') {
        const ok = url.searchParams.get('hub.mode') === 'subscribe' && env.IG_VERIFY_TOKEN && safeEqual(url.searchParams.get('hub.verify_token'), env.IG_VERIFY_TOKEN);
        return ok ? text(url.searchParams.get('hub.challenge') || '') : text('forbidden', 403);
      }
      if (request.method === 'POST') return handleWebhook(request, env, ctx);
    }

    if (path === '/live') return openLive(request, env);

    if (path === '/queue' || path === '/queue/ack' || path === '/health') {
      if (!bearerOk(request, env)) return json({ error: 'unauthorized' }, 401);
      if (path === '/queue' && request.method === 'GET') return json({ format: FORMAT, items: await listQueue(env) });
      if (path === '/queue/ack' && request.method === 'POST') {
        let ids = [];
        try { ids = (await request.json()).ids || []; } catch { return json({ error: 'expected {"ids": [...]}' }, 400); }
        return json({ acked: await ackQueue(env, ids) });
      }
      if (path === '/health' && request.method === 'GET') return json(await health(env));
    }

    if (path === '/') return text('Botanical Network Instagram inbox. Nothing to see here.');
    return text('not found', 404);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(ensureSubscribed(env).then(r => console.log('webhook subscription', JSON.stringify(r))));
  },
};
