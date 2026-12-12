// Instagram API with Unified Login (graph.facebook.com): webhook parsing, replies, the webhook
// subscription and post links. The token is a Business Integration System User Access Token from
// the app's "API setup with Unified login" tab; /me is that system user, so every call that acts
// as the inbox account names its Instagram account id instead.
import { truncateBytes, clean } from './util.js';

const graph = env => (env.IG_GRAPH_BASE || 'https://graph.facebook.com').replace(/\/+$/, '');
const version = env => env.IG_API_VERSION || 'v27.0';
export const igToken = env => env.IG_ACCESS_TOKEN || '';

async function call(env, path, init = {}) {
  const r = await fetch(`${graph(env)}/${version(env)}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${igToken(env)}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) },
  });
  let body = null;
  try { body = await r.json(); } catch { /* not JSON */ }
  return { ok: r.ok, status: r.status, body };
}

const errText = res => `${res.status} ${JSON.stringify(res.body?.error?.message || res.body || '').slice(0, 200)}`;

// The Instagram accounts the token covers (normally just the inbox account).
export async function igAccounts(env) {
  if (!igToken(env)) return { ok: false, error: 'IG_ACCESS_TOKEN is not set' };
  const res = await call(env, '/me/assigned_instagram_accounts?fields=id,username');
  if (!res.ok) return { ok: false, status: res.status, error: errText(res) };
  return { ok: true, accounts: (res.body?.data || []).map(a => ({ id: String(a.id), username: a.username || '' })) };
}

// Which account sends the reply: the one the DM arrived at (the webhook's entry id), else the
// first account the token covers.
async function accountFor(env, hint) {
  if (hint && hint !== '0') return hint;
  const a = await igAccounts(env);
  return a.ok && a.accounts[0] ? a.accounts[0].id : '';
}

export async function sendText(env, account, recipientId, text) {
  if (!igToken(env)) return { error: 'IG_ACCESS_TOKEN is not set' };
  const id = await accountFor(env, account);
  if (!id) return { error: 'no Instagram account for this token' };
  const res = await call(env, `/${id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ recipient: { id: recipientId }, message: { text: truncateBytes(text, 990) } }),
  });
  if (res.ok) return { ok: true };
  if (res.status >= 500) throw new Error(`Instagram send ${errText(res)}`);   // let the Workflow step retry
  return { error: errText(res) };
}

// Dashboard webhook settings alone deliver nothing: each account must also subscribe the app to
// its `messages` field. Idempotent; the weekly cron and /health both call it.
export async function ensureSubscribed(env) {
  const acc = await igAccounts(env);
  if (!acc.ok) return acc;
  const out = [];
  for (const a of acc.accounts) {
    const got = await call(env, `/${a.id}/subscribed_apps`);
    const fields = (got.body?.data || []).flatMap(x => x.subscribed_fields || []).map(f => (typeof f === 'string' ? f : f?.name));
    if (got.ok && fields.includes('messages')) { out.push({ username: a.username, id: a.id, subscribed: true }); continue; }
    const set = await call(env, `/${a.id}/subscribed_apps?subscribed_fields=messages`, { method: 'POST' });
    out.push({ username: a.username, id: a.id, subscribed: set.ok && set.body?.success !== false, ...(set.ok ? { added: true } : { error: errText(set) }) });
  }
  return { ok: out.length > 0 && out.every(x => x.subscribed), accounts: out };
}

const MEDIA_TYPES = ['ig_reel', 'reel', 'video', 'ig_post', 'share', 'image', 'media', 'ig_story', 'story', 'story_mention'];

// Flatten a `messages` webhook into the fields the Workflow needs. Events arrive as
// entry[].messaging[] (the Messenger-style shape) or entry[].changes[{field: 'messages', value}]
// (the Facebook Login for Business shape); both are read the same way.
export function parseWebhook(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    const events = [
      ...(entry.messaging || []),
      ...(entry.changes || []).filter(c => c?.field === 'messages' && c.value).map(c => c.value),
    ];
    for (const ev of events) {
      const m = ev.message;
      if (!m || !m.mid) continue;
      let atts = (m.attachments || []).map(a => ({
        type: clean(a.type),
        url: clean(a.payload?.url),
        title: clean(a.payload?.title),
        id: clean(a.payload?.reel_video_id || a.payload?.ig_post_media_id || a.payload?.id),
      }));
      // During Meta's post-share transition a share arrived twice (share + ig_post): keep one.
      if (atts.some(a => a.type === 'ig_post')) atts = atts.filter(a => a.type !== 'share');
      const account = clean(String(entry.id ?? ''));
      out.push({
        mid: m.mid,
        account,
        sender: clean(ev.sender?.id),
        recipient: clean(ev.recipient?.id),
        timestamp: Number(ev.timestamp) || Date.now(),
        text: clean(m.text),
        attachments: atts,
        isEcho: m.is_echo === true,
        isDeleted: m.is_deleted === true,
        isUnsupported: m.is_unsupported === true,
        // The App Dashboard's "Test" button sends a made-up sample with entry id 0; it must never
        // start a run or claim the inbox owner.
        isTest: account === '0' || account === '',
      });
    }
  }
  return out;
}

export function pickMedia(attachments) {
  for (const t of MEDIA_TYPES) { const a = (attachments || []).find(x => x.type === t && (x.url || x.title)); if (a) return a; }
  return null;
}

export const kindLabel = a => (/reel|video/.test(a.type) ? 'Reel' : /story/.test(a.type) ? 'story' : a.type === 'image' ? 'screenshot or photo' : 'post');

// Instagram shortcodes are the numeric media id in base 64 with this alphabet.
export function shortcodeFromId(id) {
  const digits = String(id || '').split('_')[0];
  if (!/^\d{10,25}$/.test(digits)) return '';
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let n = BigInt(digits), s = '';
  while (n > 0n) { s = A[Number(n % 64n)] + s; n /= 64n; }
  return s;
}

// A stable link for the place's `source` (the payload URL itself is a CDN link that expires).
export function permalink(att) {
  if (!att) return '';
  try {
    const u = new URL(att.url);
    if (/(^|\.)instagram\.com$/.test(u.hostname) && /^\/(p|reel|reels|tv)\//.test(u.pathname)) return `https://www.instagram.com${u.pathname}`;
  } catch { /* not a URL */ }
  const code = shortcodeFromId(att.id);
  if (!code) return '';
  return `https://www.instagram.com/${/reel|video/.test(att.type) ? 'reel' : 'p'}/${code}/`;
}

const IG_LINK = /https?:\/\/(?:www\.)?instagram\.com\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+\/?/i;
export const findInstagramLink = text => (IG_LINK.exec(String(text || '')) || [''])[0];
