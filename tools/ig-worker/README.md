# Instagram inbox Worker

A Cloudflare Worker that turns Reels, posts, screenshots and messages DM'd to an
Instagram inbox account into Botanical Network places. The app side is described
under *Instagram inbox* in the main [README](../../README.md).

```
Instagram DM ──webhook──> Worker /webhook ──> Workflow (one run per message)
                           (200 at once)        ├─ shared post: Apify ─> video/photos, location tag, comments
                                                ├─ media: CDN ─stream─> Gemini Files API
                                                ├─ Gemini: places + transcript and on-screen text (JSON)
                                                ├─ Google Places (New) Text Search, NCR-biased
                                                │    └─ Nominatim, then a station-only pin
                                                ├─ nearest non-regional metro station
                                                ├─ no exact address: pinned to the area, marked approximate
                                                ├─ KV queue: places, Obsidian notes (>150 km), Reel sheets
                                                └─ DM reply: "Added X at Station under food"
App ──GET /queue, POST /queue/ack (bearer)──> Worker
App <──WebSocket /live: {"type":"queue","ids":[...]} the moment a DM is saved── Worker (LiveHub)
```

## Files

| Path | What it does |
| --- | --- |
| `src/index.js` | Routes: `/webhook` (Meta verify + signed POST), `/queue`, `/queue/ack`, `/live`, `/health`; weekly cron re-checks the webhook subscription |
| `src/live.js` | `LiveHub` Durable Object: holds the open apps' WebSockets (hibernating) and nudges them when the Workflow queues something |
| `src/workflow.js` | `PlaceWorkflow`: media upload, Gemini, follow-up merging, geocoding, queueing, reply |
| `src/lib/apify.js` | Apify's Instagram scraper: a shared post's media files, location tag and top comments; daily cap |
| `src/lib/gemini.js` | Files API upload (streamed, fixed length), prompts, `PLACE_SCHEMA` / `MEDIA_SCHEMA`, model fallback |
| `src/lib/geo.js` | Places API (New) with the minimal field mask and daily cap, Nominatim, Google Maps links |
| `src/lib/pipeline.js` | Place location rules (area pins), app place, Obsidian note and Reel sheet shapes, reply text |
| `src/lib/instagram.js` | Instagram API with Unified Login: webhook parsing, Send API, webhook subscription |
| `src/lib/store.js` | KV keys: queue, drafts, counters, owner |
| `src/generated/stations.js` | Built from `src/data/network.json` and `STATION_ALIASES` in `src/app.js` by `npm run stations` |
| `scripts/set-secrets.ps1` | Stores the secrets with Wrangler (you run it; values are never printed) |
| `test/` | Unit tests, mock APIs and the dry run |

## Set up

Run everything from this folder (`tools/ig-worker`).

1. **Install and log in.** `npm install`, then `npx wrangler login` (opens the
   browser to authorise Wrangler on your Cloudflare account).
2. **KV.** `npx wrangler kv namespace create BN_KV` and put the `id` it prints
   into `wrangler.jsonc` (`kv_namespaces[0].id`).
3. **Deploy.** `npm run deploy`. Wrangler prints the address, e.g.
   `https://botanical-ig.<your-subdomain>.workers.dev`. The first deploy asks
   you to pick the `workers.dev` subdomain if your account has none.
4. **Keys** (each in its own project, so one can't spend the other's quota):
   - *Gemini*: an API key from Google AI Studio on a project **without
     billing**, so it stays on the free tier.
   - *Google Places*: a Google Cloud project with billing, **Places API (New)**
     enabled, a key restricted to that API, a quota of 150 *Text Search
     requests per day*, and a budget alert. The Worker also stops itself at
     `PLACES_DAILY_CAP` (150) searches a day and requests only
     `places.id,places.displayName,places.formattedAddress,places.location,places.types`.
   - *Instagram*: a Meta app with the use case *Manage messaging & content on
     Instagram*, owned by a business portfolio. New apps get the **Instagram
     API with Unified Login** (graph.facebook.com); *API setup with Instagram
     login* is no longer offered to them. No Facebook Page is needed. The inbox
     account must be a Professional account with *Allow access to messages*
     on (switch it in the Instagram app first). In *Use cases > Customize >
     API setup with Unified login*:
     1. *Create new configuration*, then *Edit permissions* down to
        `instagram_basic` and `instagram_manage_messages`, and check that the
        preview says the token never expires. *Use this configuration*; any
        HTTPS redirect URL will do (the Worker address), as the token comes
        from step 2, not from the login link.
     2. *Add account*: invite the inbox account as an **Instagram Tester** and
        accept at instagram.com > Settings > Website permissions > Apps and
        websites > Tester Invites. *Generate token* and copy it (shown once).
     3. Copy the **Meta app secret** from *App settings > Basic* (it signs the
        webhooks; there is no separate Instagram app secret).
5. **Secrets.** `powershell -ExecutionPolicy Bypass -File scripts/set-secrets.ps1`.
   It asks for the Gemini key, the Instagram token and the app secret (input
   hidden) and generates `IG_VERIFY_TOKEN` and `SYNC_BEARER_TOKEN` into
   `.local-tokens.txt` (gitignored). Rerun with `-Only NAME` to change one.
   The Google Places key is optional: without it places are found with
   Nominatim and the station named in the Reel. Add it with `-WithPlaces`, or
   later with `-Only GOOGLE_PLACES_API_KEY` (no redeploy needed).
   The Apify token is optional too, but without it a shared Reel or post is read
   from its caption only: Instagram's webhook sends a shared post as its link and
   caption, never the video. Copy a personal API token from Apify Console >
   Settings > API & Integrations and add it with `-WithApify` or
   `-Only APIFY_TOKEN`.
6. **Webhook.** In *API setup with Unified login > Configure webhooks* (the
   **Instagram** object of the Meta app): callback URL
   `<worker address>/webhook`, verify token from `.local-tokens.txt`,
   *Verify and save*, then subscribe to **messages**. That alone delivers
   nothing: the inbox account must also subscribe the app, which the Worker
   does on the first `/health` call (step 8) and re-checks every Monday. In
   development mode only accounts with a role on the app can message the
   inbox, so invite the account you send from as an Instagram Tester too, or
   switch the app to Live. Don't press the dashboard's *Test* button before
   the owner is pinned: its sample (entry id `0`) is ignored, but nothing
   else proves the pipe.
7. **App.** Settings > *Instagram inbox*: the Worker address and the sync token
   from `.local-tokens.txt`.
8. **Check.** `curl -H "Authorization: Bearer <sync token>" <worker address>/health`
   answers with booleans and status codes: every secret set, KV, the Gemini
   models, the Places key, today's Places use, the Apify token and today's
   Apify runs, the Instagram account the token
   covers and whether it is subscribed to `messages` (subscribing it if not),
   and whether an owner is set.

## Who may use the inbox

With `ALLOWED_SENDER_IDS` empty, the first account that messages the inbox
becomes its owner (stored in KV as `owner`) and everyone else is ignored. To pin
it, read the id with `npx wrangler kv key get owner --binding BN_KV --remote` and
put it (comma-separated for several) into `ALLOWED_SENDER_IDS` in
`wrangler.jsonc`, then deploy.

For the first live test, set `LOG_WEBHOOKS` to `"1"`: raw webhook bodies are
kept in KV under `log:` for 3 days (`npx wrangler kv key list --binding BN_KV
--prefix log: --remote`). Set it back to `"0"` afterwards.

## What it does with a message

- **Shared Reel or post** (or a DM that is only a post's link): Instagram sends
  the post's link and caption only, so with `APIFY_TOKEN` set the Worker runs
  Apify's Instagram scraper (`apify/instagram-scraper`) once on it. That is an
  unofficial scraper, outside Instagram's terms; it runs on Apify's servers,
  never with your accounts, and costs about $0.003 a post on your Apify account.
  It returns the video (or up to four photos), the post's location tag and the
  top 15 comments with the creator's replies. `APIFY_DAILY_CAP` (40) caps runs a
  day and `APIFY_MAX_USD_PER_RUN` (0.05) caps each run's charge.
- **Media**: streamed from Instagram's CDN to the Gemini Files API (no copy in
  the Worker; up to 95 MB). Gemini watches every frame, listens to the speech,
  reads the caption, the location tag and the comments, and the files are deleted
  afterwards. A DM'd photo or screenshot is read the same way. If the video can't
  be fetched the cover image is used, and failing that the caption alone.
- **Reel sheet**: for every shared post Gemini also writes what is said (Hindi
  kept, with English in brackets) and what is shown, with times ("0:33: signboard
  ..."). The app saves it, with the caption and top comments, as Markdown in the
  inbox folder's `reels/` subfolder.
- **Places found**: located with the Maps link's pin, Google Places, Nominatim,
  or the station named in the Reel (in that order); a named station is kept when
  it is within 3 km of the place, else the nearest station is used. The exit
  gate is the one the Reel shows or says, else the station's exit nearest the
  pin (OpenStreetMap numbers exits at about half the stations; the gate stays
  blank at the rest). An approximate pin gets an equally approximate gate.
- **No exact address**: a place with no name of its own (a street stall), or
  one that can't be found by name, is pinned to its area (from the video, the
  caption, the comments or the post's location tag) when Nominatim knows it as a
  suburb or smaller. If it doesn't know the narrow area ("Choti Sabzi Mandi,
  Janakpuri"), the broader part is tried ("Janakpuri"). It gets the
  *approximate* tag and a note (starting with any exact address the post or its
  comments give), and the reply says so. A whole city is not an area.
- **No location at all**: a draft is kept for 14 days and the inbox asks *Where
  is "…"?*. A reply with the name and area, or a Google Maps link, completes the
  newest draft; *skip* drops it.
- **More than 150 km from Delhi**: a Markdown note for Obsidian.
- Meta retries the same delivery: each message id runs once.

Free-plan budgets: Workers KV allows 1,000 writes and 1,000 lists a day, and
Workflows 3,000 steps a day; one Reel uses about 10 to 20 steps and a handful of
writes. Every pull of `/queue` is one list, which is why the app doesn't poll
fast. Instead an open app holds a WebSocket to `/live` (*Receiving* in its
settings), and the Workflow's last step tells it to pull. The `LiveHub` Durable
Object hibernates between nudges, and the app's "ping" every 30 seconds is
answered "pong" by the runtime without waking it, so an idle line costs nothing.
The app sends the sync token as the second WebSocket subprotocol
(`bn-live, <token>`), never in the URL. `/health` reports `liveApps`, the number
of apps connected.

## Tests

```
npm test            # unit tests (station matching, Maps links, merging, replies, Apify, area pins, sheets, exit gates)
npm run test:dry    # the Worker under wrangler dev against mock APIs: 49 checks
node test/dry-run.mjs --keep   # same, then leaves it running at http://127.0.0.1:8787
                               # with a filled queue (sync token test-sync) for the app
```

The dry run covers a food Reel, a visual-only Reel with a station and gate, a
Reel without a location followed by a Maps-link reply, a Goa Reel (travel note),
an expired CDN link, a Reel shared as its link (Apify, location tag, comments,
an unnamed stall pinned to its area, a Reel sheet), a DM that is only a Reel's
link, a stranger, an echo, a duplicate delivery, the dashboard's
test sample, a rate-limited Gemini model, the signature and bearer checks, the
webhook subscription made by `/health`, and the queue ack.
