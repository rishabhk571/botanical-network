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

The step-by-step setup is under *Instagram inbox > Set it up* in the main
[README](../../README.md). Run every command from this folder. A few details for
whoever maintains the Worker:

`scripts/set-secrets.ps1` asks for the Gemini key, the Instagram token and the
app secret (input hidden), and generates `IG_VERIFY_TOKEN` and
`SYNC_BEARER_TOKEN` into `.local-tokens.txt` (gitignored, never committed). Rerun
it with `-Only NAME` to change one, or `-WithPlaces` / `-WithApify` to add the
optional keys. Secrets take effect without a redeploy.

`/health` (bearer: the sync token) answers with booleans and status codes: every
secret set, KV, the Gemini models, the Places key and today's use, the Apify
token and today's runs, the Instagram account the token covers and whether it is
subscribed to `messages` (subscribing it if not), whether an owner is set, and
`liveApps`, the number of apps on the live line. A weekly cron re-checks the
subscription.

The Places key, kept in a project of its own so it can't spend Gemini's quota,
is capped at `PLACES_DAILY_CAP` (150) searches a day and asks only for
`places.id,places.displayName,places.formattedAddress,places.location,places.types`.

## Who may use the inbox

With `ALLOWED_SENDER_IDS` empty, the first account that messages the inbox
becomes its owner (stored in KV as `owner`) and everyone else is ignored. To pin
it, read the id with `npx wrangler kv key get owner --binding BN_KV --remote` and
put it (comma-separated for several) into `ALLOWED_SENDER_IDS` in
`wrangler.jsonc`, then deploy. The committed value is the original owner's id;
anyone deploying their own copy replaces it.

For a first live test, set `LOG_WEBHOOKS` to `"1"`: raw webhook bodies are kept
in KV under `log:` for 3 days (`npx wrangler kv key list --binding BN_KV --prefix
log: --remote`). Set it back to `"0"` afterwards. Don't start runs by hand with
`wrangler workflows trigger`: they run from a region Gemini refuses ("User
location is not supported").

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
