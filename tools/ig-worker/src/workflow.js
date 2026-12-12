// One Workflow run per Instagram DM. Each network call is its own step, so a slow video,
// a Gemini 429 or a flaky CDN is retried on its own without redoing the rest, and no single
// invocation comes near the Workers Free CPU limit (the bytes stream, they are never parsed).
import { WorkflowEntrypoint } from 'cloudflare:workers';
import { uploadMedia, fileState, deleteFile, readPost, readMessage, cityOnly } from './lib/gemini.js';
import { apifyEnabled, scrapeableUrl, scrapePost } from './lib/apify.js';
import { sendText, pickMedia, kindLabel, permalink, findInstagramLink } from './lib/instagram.js';
import { extractMapsLinks, resolveMapsLink } from './lib/geo.js';
import { locatePlace, toObsidianNote, toReelSheet, draftOf, mergeFollowUp, replyText, addedSummary } from './lib/pipeline.js';
import { enqueue, getDrafts, setDrafts } from './lib/store.js';
import { notifyApps } from './live.js';

const NET = { retries: { limit: 3, delay: '10 seconds', backoff: 'exponential' }, timeout: '2 minutes' };
const UPLOAD = { retries: { limit: 2, delay: '15 seconds', backoff: 'exponential' }, timeout: '5 minutes' };
const GEMINI = { retries: { limit: 2, delay: '45 seconds', backoff: 'exponential' }, timeout: '5 minutes' };
// Each Apify attempt is a paid Actor run (about $0.003), so it is retried once only.
const APIFY = { retries: { limit: 1, delay: '20 seconds', backoff: 'constant' }, timeout: '3 minutes' };
const SKIP_WORDS = /^\s*(skip|cancel|drop( it)?|never ?mind|forget it)\s*[.!]?\s*$/i;
const shortErr = e => (/429|quota|RESOURCE_EXHAUSTED/i.test(String(e)) ? 'Gemini quota is used up for now' : 'Gemini error');

export class PlaceWorkflow extends WorkflowEntrypoint {
  async run(event, step) {
    const env = this.env;
    const msg = event.payload;
    const text = msg.text || '';
    // Every path below replies exactly once, so this step name stays unique within a run.
    const say = body => step.do('reply on instagram', NET, () => sendText(env, msg.account, msg.sender, body));

    let media = pickMedia(msg.attachments);
    // With Apify, a DM that is just a post's link is read like a shared post.
    const linkOnly = findInstagramLink(text);
    if (!media && linkOnly && apifyEnabled(env) && text.replace(linkOnly, '').trim().length < 3) {
      media = { type: /\/(reel|reels|tv)\//.test(linkOnly) ? 'ig_reel' : 'share', url: linkOnly, title: '', id: '' };
    }
    if (!media && !text) {
      if (msg.isUnsupported) await say("Instagram didn't pass that share on to me. Send a screenshot, the place name or a Google Maps link instead.");
      return { empty: true };
    }

    let found = [], remaining = null, model = '', source = '', post = null, sheet = null, caption = '';
    const why = [];

    if (media) {
      source = scrapeableUrl(media.url) || permalink(media) || findInstagramLink(text);
      // Instagram's webhook gives a shared post as its link and caption only; Apify fetches the
      // video or photos, the location tag and the top comments.
      if (apifyEnabled(env) && scrapeableUrl(source)) {
        try {
          const a = await step.do('fetch post from apify', APIFY, () => scrapePost(env, source));
          post = a.post || null;
          if (a.skipped) why.push(a.skipped);
        } catch (e) { why.push(String(e).slice(0, 200)); }
      }
      caption = media.title || post?.caption || '';
      // What Gemini looks at: Apify's media files, else the attachment itself when it is a file
      // (a DM'd photo or screenshot), never a post's web page.
      const uploads = post?.files?.length ? post.files : media.url && !scrapeableUrl(media.url) ? [media] : [];
      const files = [];
      const baseId = media.id || (/\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/.exec(source) || [])[1] || 'post';
      for (let i = 0; i < uploads.length; i++) {
        const m = { ...uploads[i], id: i ? `${baseId}_${i + 1}` : baseId };
        let up = null;
        try { up = await step.do(`upload media ${i + 1}`, UPLOAD, () => uploadMedia(env, m)); } catch (e) { up = { skipped: String(e).slice(0, 200) }; }
        if (!up.file && m.fallback) {
          why.push(`video ${i + 1}: ${up.skipped}`);
          try { up = await step.do(`upload cover ${i + 1}`, UPLOAD, () => uploadMedia(env, { url: m.fallback, type: 'image', id: `${m.id}_cover` })); } catch (e) { up = { skipped: String(e).slice(0, 200) }; }
        }
        if (up.file) files.push(up.file); else why.push(`media ${i + 1}: ${up.skipped}`);
      }
      const ready = [];
      for (let f = 0; f < files.length; f++) {
        let state = files[f].state;
        for (let i = 0; i < 12 && state === 'PROCESSING'; i++) {
          await step.sleep(`wait for gemini processing ${f + 1}-${i + 1}`, i < 4 ? '5 seconds' : '15 seconds');
          state = await step.do(`check gemini file ${f + 1}-${i + 1}`, NET, () => fileState(env, files[f].name));
        }
        if (state === 'ACTIVE') ready.push(files[f]); else why.push(`Gemini file ${f + 1} ${state}`);
      }
      if (!ready.length && !caption && !text) {
        for (const f of files) await step.do(`delete gemini file ${f.name}`, NET, () => deleteFile(env, f.name).catch(() => false));
        await say("I couldn't open that post: Instagram's media link had expired or was blocked. Send it again, or send a screenshot or the place name.");
        return { failed: why.join('; ') };
      }
      let res = null, err = null;
      try {
        res = await step.do('read post with gemini', GEMINI, () => readPost(env, {
          files: ready, caption, text, source, kind: kindLabel(media),
          location: post?.location || '', owner: post?.owner || '', comments: post?.comments || [],
        }));
      } catch (e) { err = e; }
      for (const f of files) await step.do(`delete gemini file ${f.name}`, NET, () => deleteFile(env, f.name).catch(() => false));
      if (err) {
        await say(`I couldn't read that post right now (${shortErr(err)}). Send it again in a while.`);
        return { failed: String(err).slice(0, 300) };
      }
      model = res.model;
      sheet = res.sheet;
      // The post's location tag stands in for an area Gemini did not name.
      const tag = post?.location && !cityOnly(post.location) ? post.location : null;
      found = res.places.map(p => ({ ...p, source, area: p.area || tag }));
      if (tag && found.length === 1 && found[0].location_missing && !found[0].area) found[0].area = tag;
    } else {
      const drafts = await step.do('load pending drafts', () => getDrafts(env, msg.sender));
      if (drafts.length && SKIP_WORDS.test(text)) {
        await step.do('drop newest draft', () => setDrafts(env, msg.sender, drafts.slice(1)).then(() => true));
        await say(`Dropped "${drafts[0].name}".${drafts.length > 1 ? ` Still waiting on "${drafts[1].name}".` : ''}`);
        return { dropped: drafts[0].name };
      }
      const igLink = findInstagramLink(text);
      const mapsLinks = extractMapsLinks(text);
      if (!drafts.length && igLink && !mapsLinks.length && text.replace(igLink, '').trim().length < 3) {
        await say("I can't open Instagram links. Share the Reel or post itself: tap Share, then send it to this account.");
        return { instagramLinkOnly: true };
      }
      const link = mapsLinks.length ? await step.do('resolve maps link', NET, () => resolveMapsLink(mapsLinks[0])) : null;
      let res = null;
      try {
        res = await step.do('read message with gemini', GEMINI, () => readMessage(env, { text, drafts, link }));
      } catch (e) { console.warn('message read failed', String(e).slice(0, 300)); }
      model = res?.model || '';
      ({ places: found, remaining } = mergeFollowUp(drafts, res?.places || [], link, text));
      source = drafts[0]?.source || '';
    }

    const results = [];
    for (let i = 0; i < found.length; i++) {
      results.push(await step.do(`locate place ${i + 1}`, NET, () => locatePlace(env, found[i])));
    }

    const summary = await step.do('save results', async () => {
      const added = [], notes = [], missing = [], queued = [];
      for (const r of results) {
        if (r.kind === 'place') { queued.push(await enqueue(env, 'place', r.place)); added.push(addedSummary(r.place)); }
        else if (r.kind === 'note') { const n = toObsidianNote(r.p, r.geo); queued.push(await enqueue(env, 'note', n)); notes.push({ name: n.name, city: n.city }); }
        else missing.push(draftOf(r.p, source));
      }
      if (media) { if (missing.length) await setDrafts(env, msg.sender, [...missing, ...(await getDrafts(env, msg.sender))]); }
      else await setDrafts(env, msg.sender, [...missing, ...(remaining || [])]);
      const out = { added, notes, missing: missing.map(d => d.name), waiting: (remaining || []).map(d => d.name) };
      if (media) {
        const s = toReelSheet({ source, kind: kindLabel(media), post, caption, sheet, summary: out });
        queued.push(await enqueue(env, 'sheet', s));
        out.sheet = s.filename;
      }
      return { ...out, queued };
    });

    // Open apps pull at once (Settings > Instagram inbox > Receiving). The ids let an app retry while
    // the queue listing, which KV makes eventually consistent across locations, catches up.
    if (summary.queued?.length) await step.do('tell the app', () => notifyApps(env, { ids: summary.queued }));

    await say(replyText(summary));
    return { model, ...summary, ...(why.length ? { notes_on_media: why } : {}) };
  }
}
