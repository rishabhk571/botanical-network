// Apify's Instagram scraper (apify/instagram-scraper): Instagram's webhook gives a shared Reel or
// post only as its public link and caption, never the video. One synchronous Actor run per post
// returns the media file links (video, photo, carousel), the post's location tag and its top
// comments, where followers often ask for the place and the creator answers. Optional: without
// APIFY_TOKEN the Worker reads the caption alone, as before.
import { clean, todayKey } from './util.js';

const apifyBase = env => (env.APIFY_BASE || 'https://api.apify.com').replace(/\/+$/, '');
const ACTOR = 'apify~instagram-scraper';
const DAY = 86400;
const MAX_CHILDREN = 4;
const MAX_COMMENTS = 15;

export const apifyEnabled = env => !!env.APIFY_TOKEN;

// Worker-side daily cap on Actor runs (each costs about $0.003 on the user's Apify account).
export async function takeApifyQuota(env) {
  const cap = Number(env.APIFY_DAILY_CAP || 40);
  const key = `usage:apify:${todayKey()}`;
  const used = Number(await env.BN_KV.get(key)) || 0;
  if (used >= cap) return false;
  await env.BN_KV.put(key, String(used + 1), { expirationTtl: 3 * DAY });
  return true;
}
export const apifyUsedToday = async env => Number(await env.BN_KV.get(`usage:apify:${todayKey()}`)) || 0;

// Only a post's own page can be scraped: /p/, /reel/, /reels/ or /tv/ on instagram.com.
export function scrapeableUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)instagram\.com$/.test(u.hostname)) return '';
    const m = /^\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)/.exec(u.pathname);
    return m ? `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/` : '';
  } catch { return ''; }
}

// The media Gemini should look at, best first: a video, else the photo(s).
export function mediaFiles(item) {
  const one = x => (x?.videoUrl ? { url: x.videoUrl, type: 'video' } : x?.displayUrl ? { url: x.displayUrl, type: 'image' } : null);
  if (Array.isArray(item?.childPosts) && item.childPosts.length) return item.childPosts.map(one).filter(Boolean).slice(0, MAX_CHILDREN);
  if (item?.videoUrl) return [{ url: item.videoUrl, type: 'video', fallback: item.displayUrl || '' }];
  if (Array.isArray(item?.images) && item.images.length > 1) return item.images.filter(Boolean).slice(0, MAX_CHILDREN).map(url => ({ url, type: 'image' }));
  return item?.displayUrl ? [{ url: item.displayUrl, type: 'image' }] : [];
}

// Comments flattened to short "@user: text" lines, the creator's replies included.
export function commentLines(item) {
  const owner = clean(item?.ownerUsername);
  const out = [];
  const add = c => {
    const t = clean(c?.text).replace(/\s+/g, ' ').slice(0, 200);
    if (t) out.push(`${clean(c?.ownerUsername) === owner && owner ? '(creator)' : '@' + (clean(c?.ownerUsername) || 'user')}: ${t}`);
  };
  for (const c of item?.latestComments || []) { add(c); for (const r of c?.replies || []) add(r); if (out.length >= MAX_COMMENTS) break; }
  return out.slice(0, MAX_COMMENTS);
}

// One post: { post } on success, { skipped } when Apify is off, capped or found nothing.
export async function scrapePost(env, url) {
  if (!apifyEnabled(env)) return { skipped: 'no Apify token' };
  const target = scrapeableUrl(url);
  if (!target) return { skipped: 'not a post link' };
  if (!(await takeApifyQuota(env))) return { skipped: 'daily Apify cap reached' };
  const qs = new URLSearchParams({ timeout: '120', maxItems: '1', maxTotalChargeUsd: String(env.APIFY_MAX_USD_PER_RUN || '0.05') });
  const r = await fetch(`${apifyBase(env)}/v2/acts/${ACTOR}/run-sync-get-dataset-items?${qs}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.APIFY_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ directUrls: [target], resultsType: 'posts', resultsLimit: 1, addParentData: false }),
  });
  if (!r.ok) {
    const body = (await r.text()).slice(0, 200);
    if (r.status === 401 || r.status === 403) return { skipped: `Apify refused the token (${r.status})` };
    throw new Error(`Apify ${r.status}: ${body}`);
  }
  const item = (await r.json())[0];
  if (!item || item.error) return { skipped: `Apify: ${clean(item?.errorDescription || item?.error) || 'post not found'}` };
  return {
    post: {
      url: target,
      type: clean(item.type),
      caption: clean(item.caption).slice(0, 2200),
      owner: clean(item.ownerUsername),
      ownerName: clean(item.ownerFullName),
      location: clean(item.locationName),
      duration: Number.isFinite(item.videoDuration) ? Math.round(item.videoDuration) : null,
      posted: clean(item.timestamp),
      files: mediaFiles(item),
      comments: commentLines(item),
    },
  };
}

// For /health: is the token accepted? (GET /v2/users/me is free.)
export async function apifyHealth(env) {
  if (!apifyEnabled(env)) return { token: false };
  const r = await fetch(`${apifyBase(env)}/v2/users/me`, { headers: { Authorization: `Bearer ${env.APIFY_TOKEN}` } });
  return { token: r.ok, status: r.status, usedToday: await apifyUsedToday(env), dailyCap: Number(env.APIFY_DAILY_CAP || 40) };
}
