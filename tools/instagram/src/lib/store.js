// Everything the Worker keeps in Workers KV (binding BN_KV). One key per queue item so
// concurrent Workflow runs never overwrite each other.
//
//   queue:place:<iso>:<rand>  a botanical-network/1 place, waiting for the app to pull it
//   queue:note:<iso>:<rand>   a Markdown note for the Obsidian travel queue (outside Delhi-NCR)
//   pending:<sender>          drafts whose location is missing, newest first (14 days)
//   usage:places:<date>       Places Text Search calls today (the Worker-side daily cap)
//   owner                     the first sender seen, when ALLOWED_SENDER_IDS is empty
//   log:<ms>                  raw webhook bodies, only while LOG_WEBHOOKS is "1" (3 days)
import { todayKey } from './util.js';

const DAY = 86400;
const QUEUE_TTL = 180 * DAY;
const PENDING_TTL = 14 * DAY;
const MAX_DRAFTS = 8;

export async function enqueue(env, kind, payload) {
  const created = new Date().toISOString();
  const id = `queue:${kind}:${created}:${crypto.randomUUID().slice(0, 8)}`;
  await env.BN_KV.put(id, JSON.stringify({ id, kind, created, [kind]: payload }), { expirationTtl: QUEUE_TTL });
  return id;
}

// One KV list per pull (the free plan allows 1,000 lists a day).
export async function listQueue(env, limit = 200) {
  const { keys } = await env.BN_KV.list({ prefix: 'queue:', limit });
  const items = await Promise.all(keys.map(k => env.BN_KV.get(k.name, 'json')));
  return items.filter(Boolean);
}

export async function ackQueue(env, ids) {
  const valid = [...new Set((ids || []).filter(id => typeof id === 'string' && id.startsWith('queue:')))].slice(0, 500);
  await Promise.all(valid.map(id => env.BN_KV.delete(id)));
  return valid.length;
}

export async function getDrafts(env, sender) {
  return (await env.BN_KV.get(`pending:${sender}`, 'json'))?.drafts || [];
}

export async function setDrafts(env, sender, drafts) {
  const key = `pending:${sender}`;
  if (!drafts.length) { await env.BN_KV.delete(key); return; }
  await env.BN_KV.put(key, JSON.stringify({ updated: new Date().toISOString(), drafts: drafts.slice(0, MAX_DRAFTS) }), { expirationTtl: PENDING_TTL });
}

// Worker-side hard cap on Places Text Search calls, on top of the Cloud Console quota.
export async function takePlacesQuota(env) {
  const cap = Number(env.PLACES_DAILY_CAP || 150);
  const key = `usage:places:${todayKey()}`;
  const used = Number(await env.BN_KV.get(key)) || 0;
  if (used >= cap) return false;
  await env.BN_KV.put(key, String(used + 1), { expirationTtl: 3 * DAY });
  return true;
}

export const placesUsedToday = async env => Number(await env.BN_KV.get(`usage:places:${todayKey()}`)) || 0;

// Only the owner's DMs are processed. ALLOWED_SENDER_IDS (comma-separated Instagram-scoped ids)
// wins; without it the first sender ever seen becomes the owner (trust on first use).
export async function senderAllowed(env, sender) {
  const list = String(env.ALLOWED_SENDER_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (list.length) return list.includes(sender);
  const owner = await env.BN_KV.get('owner');
  if (owner) return owner === sender;
  await env.BN_KV.put('owner', sender);
  console.log(`owner set to sender ${sender} (set ALLOWED_SENDER_IDS to pin it)`);
  return true;
}
