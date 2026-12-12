# Botanical Network

A small app that puts the places you want to visit on the Delhi Metro map. Each
place sits at its nearest station, with the exit gate to use. You can plan a
journey across the network, see which saved places lie along it, and pick a day
to go. Share a Reel to your own Instagram inbox and the place appears on the map
by itself.

![A Reel shared on Instagram becomes a pin at its metro station](docs/images/instagram-inbox.svg)

It runs on Windows, on a Mac, or in any web browser. The map covers every line
on DMRC's official network map (August 2026), including the Pink Line ring,
Noida's Aqua Line and Rapid Metro Gurugram, with Namo Bharat and the Meerut
Metro as an optional layer.

## Get the app

Download the latest version from the [Releases](../../releases) page.

**Windows 10 or 11:** run the `setup.exe`. The app is not signed, so Windows
may say *Windows protected your PC*: click *More info*, then *Run anyway*. This
happens once. If you would rather not install anything, the `portable.exe` runs
as it is.

**Mac (macOS 11 or later):** open the `.dmg` and drag the app into
Applications. The first launch is blocked because Apple has not checked the
app: click *Done*, open *System Settings > Privacy & Security*, scroll down and
click *Open Anyway*. On macOS 14 or earlier you can Control-click the app and
choose *Open* instead.

**Any other computer:** unzip the `web.zip` and double-click
`Open Botanical Network.html`. Your places are then kept in that browser, so use
*Export…* now and then to keep a copy.

Your saved places stay on your computer. Reinstalling or updating the app keeps
them.

## First steps

Drop `delhi-all-places.json` onto the map (or press *Import places…*) to start
with a ready-made list: 86 places around 45 stations, mostly forts, tombs and
stepwells, with parks, temples, food spots and markets. It is on the Releases
page and in the `places` folder. A checklist shows what came in.

Hover a station to see what is saved there. Click a station and choose *Start
here*, then another and choose *End here*. The app offers up to three routes
(fastest, fewest changes, shortest), and saved places along the way pulse. Click
a place to pick a day and time to visit, or mark it *Next up* or *Visited*.

Zoom with the mouse wheel, a touchpad pinch or the `+` and `-` keys. `Tab` hides
the side panel, `/` searches and `Esc` closes things.

## Add your own places

The quickest way is the **i** button next to *Import places…*. It copies a
prompt that you paste into any AI chat together with your list of places. Save
the reply as a `.json` file and drop it on the map. The app finds the nearest
station and its closest exit for each place, works out its category, and never
overwrites places you already have. Anything it adjusts or skips is listed in
the checklist, with the reason.

![Each place gets the station exit nearest to it](docs/images/exit-gates.svg)

You can also write the file yourself. The shortest version is a name and a
position:

```json
{
  "format": "botanical-network/1",
  "places": [
    { "name": "Cafe Lota", "lat": 28.6132, "lon": 77.2426, "tags": ["cafe"] }
  ]
}
```

A spreadsheet saved as CSV works too, with the columns
`name,station,gate,lat,lon,notes,source,tags`. Every rule the import follows is
in [docs/how-it-works.md](docs/how-it-works.md).

## Instagram inbox

Send a Reel, a post, a screenshot or a plain message from your Instagram account
to a second account that you use as an inbox. A small free service on
Cloudflare (the *Worker*) watches and listens to the Reel, finds the place, pins
it to its station and exit gate, and replies in the chat: *Added Kasa Foods at
Nehru Enclave (gate 4) under food*. With *Receiving* switched on in the app, the
place appears around the time the reply does.

![The live line: the Worker tells the app the moment a place is ready](docs/images/receiving.svg)

It handles the awkward cases too. A street stall with no address is pinned to
its area and marked *approximate*. If a Reel hides the location ("comment
LOCATION and I'll DM you"), the inbox asks *Where is …?*; answer with the name
and area or a Google Maps link, or reply *skip*. Every Reel also leaves a short
sheet in the inbox folder with what was said and shown, so you can look it up
later. Places outside Delhi-NCR become travel notes for Obsidian. Nothing is
lost while your computer is off: the Worker keeps what you send for 180 days,
and the app collects it the next time it opens.

### Set it up

Allow about an hour the first time. You need two Instagram accounts (yours and
the inbox), a free [Cloudflare](https://dash.cloudflare.com/sign-up) account, a
Google account for a free Gemini key, a
[Meta for Developers](https://developers.facebook.com/) account, and
[Node.js](https://nodejs.org/) (the LTS version). Run the commands in a terminal
opened in the `tools/instagram` folder.

1. **Prepare the inbox account.** In the Instagram app, switch it to a
   Professional account (Business or Creator, either works). Then turn on
   *Allow access to messages*, which is in the account's message settings under
   *Connected tools*. Without it, Instagram never passes messages on.

2. **Install and sign in to Cloudflare.** Run `npm install`, then
   `npx wrangler login`. A browser window opens; allow access.

3. **Make the Worker yours.** Run `npx wrangler kv namespace create BN_KV` and
   copy the `id` it prints into `wrangler.jsonc`, replacing the one there. In
   the same file, set `"ALLOWED_SENDER_IDS": ""`. The id already in it belongs
   to the original owner, and while it is there your messages are silently
   ignored; left empty, the first account to message the inbox becomes its
   owner. Then run `npm run deploy` and note the address it prints, such as
   `https://botanical-ig.your-name.workers.dev`. If Cloudflare asks you to pick
   a `workers.dev` subdomain first, pick any name and deploy again.

4. **Get a Gemini key.** At [Google AI Studio](https://aistudio.google.com/apikey),
   create an API key in a new project. Leave billing off and it stays free.

5. **Create the Meta app.** In Meta for Developers, create an app with the use
   case *Manage messaging & content on Instagram*. If it asks for a business
   portfolio, create one; no Facebook Page is needed. Meta now gives new apps
   only *API setup with Unified login*, not *Instagram login*, and that is the
   right one. Then, under *Use cases > Customize > API setup with Unified
   login*:

   Create a configuration, edit its permissions down to `instagram_basic` and
   `instagram_manage_messages`, and check that it says the token never expires.
   Any redirect address will do; use your Worker address.

   Add the inbox account as an *Instagram Tester*. Accept the invite on the
   Instagram website, not in the phone app: *Settings > Website permissions >
   Apps and websites > Tester invites*. Back in Meta, press *Generate token* and
   copy it at once, because it is shown only once.

   Last, copy the *App secret* from *App settings > Basic*. It is the only app
   secret you need; there is no separate Instagram one.

6. **Store the secrets.** Run
   `powershell -ExecutionPolicy Bypass -File scripts/set-secrets.ps1`. It asks
   for the Gemini key, the Instagram token and the app secret. Paste each with a
   right-click; nothing shows while you paste, which is normal. It also makes
   two passwords of its own, the *verify token* and the *sync token*, and saves
   them in `.local-tokens.txt`. Keep that file, because Cloudflare will not show
   them again. On a Mac or Linux, use `npx wrangler secret put` instead, once
   each for `GEMINI_API_KEY`, `IG_ACCESS_TOKEN`, `IG_APP_SECRET`,
   `IG_VERIFY_TOKEN` and `SYNC_BEARER_TOKEN`, making the last two with
   `openssl rand -hex 32`.

7. **Connect the webhook.** In the Meta app, open *Configure webhooks* under
   *API setup with Unified login*. Enter your Worker address followed by
   `/webhook` as the callback URL, and the verify token from
   `.local-tokens.txt`. Press *Verify and save*, then subscribe to
   **messages**. Skip the *Test* button; the Worker ignores Meta's sample.

8. **Switch it on.** Run
   `curl.exe -H "Authorization: Bearer YOUR-SYNC-TOKEN" https://YOUR-WORKER/health`
   (on a Mac, `curl` without `.exe`). This subscribes the inbox account to your
   app, which step 7 alone does not do. In the answer, nothing should say `false`
   except the optional `GOOGLE_PLACES_API_KEY` and `APIFY_TOKEN`, and under
   *instagram* your inbox account should show `"subscribed": true`.

9. **Let yourself send.** While the Meta app is in development mode, only
   accounts added to the app can message the inbox. Add your own account as an
   Instagram Tester too and accept the invite the same way, or switch the app
   to *Live*.

10. **Connect the app.** In Botanical Network, open *Settings > Instagram
    inbox* and fill in the Worker address and the sync token. Leave *Receiving*
    on. The dot next to the title turns green, with a ring while the live line
    is open.

11. **Try it.** Share a Reel from your account to the inbox account. The reply
    comes within a minute or two, and the place appears on the map.

Always test with real messages. A run started by hand from Cloudflare
(`wrangler workflows trigger`) comes from a location Gemini refuses, and fails
with *User location is not supported*.

### Optional extras

**Read the whole video (recommended).** Instagram hands the Worker only a Reel's
link and caption, so on its own the Worker reads just the caption. With an
[Apify](https://apify.com/) account it fetches the video too, for about a third
of a US cent a Reel. In Apify Console, open *Settings > API & Integrations*,
create a token with a long expiry, and add it with
`powershell -ExecutionPolicy Bypass -File scripts/set-secrets.ps1 -Only APIFY_TOKEN`.
When the token expires, Reels quietly fall back to the caption, so renew it in
time.

**Exact pins.** Out of the box, places are found with OpenStreetMap. For
Google's more exact results, create a Google Cloud project with billing, enable
*Places API (New)*, make a key limited to that API, set a quota of 150 *Text
Search* requests a day, and add the key the same way with
`-Only GOOGLE_PLACES_API_KEY`. The Worker also stops itself at 150 searches a
day.

**Two computers.** In *Settings > Instagram inbox*, choose a synced folder
(OneDrive, iCloud Drive or Dropbox) as the inbox folder on both. Each computer
remembers what it has imported, so both get every place.

**Obsidian.** Choose your vault, or a folder in it, and travel notes for places
outside Delhi-NCR are saved there.

### If something goes wrong

If the inbox never replies, run the check from step 8 again. If *instagram* was
not subscribed, the check subscribes it. If it was, the sending account is
probably not a tester yet (step 9), or another account messaged first and became
the owner; clear the owner with
`npx wrangler kv key delete owner --binding BN_KV --remote` and send again.

If the app says *the sync token was refused*, copy the sync token from
`.local-tokens.txt` again; one missing character is enough. If it says *Live
line down*, the app could not reach the Worker for a moment. It keeps checking
every 10 minutes, reconnects by itself, and nothing you sent is lost; *Check
now* collects everything at once.

If a reply says the Reel could not be read, Gemini was busy or out of its free
quota for the day. Send the Reel again later.

## Build it yourself

You need [Node.js](https://nodejs.org/) (LTS), [Rust](https://rustup.rs/) and,
on Windows, Visual Studio Build Tools with the C++ workload.

```
npm install          # once
npm run dev          # opens the app while you work on it
npm run build        # Windows installer, in src-tauri/target/release/bundle/nsis/
npm run package      # after a build: a share folder and zip in dist/windows/
npm run package:web  # the browser version, no build needed: dist/web/
```

The Mac app is built on GitHub's Macs whenever the app changes on `main`, and
`npm run fetch:mac` downloads it into `dist/macos/`. For a quick look without
building anything, open `src/index.html` in Edge or Chrome.

## What is where

```
src/          the app itself: index.html, style.css, app.js
src-tauri/    the desktop shell for Windows and Mac
places/       the ready-made list of 86 Delhi places, and a small sample
tools/        scripts that build the metro map from OpenStreetMap
  data/       their inputs: lines, stations, exits, interchanges
  layout/     hand-placed positions for the schematic map
  instagram/  the Instagram inbox Worker (Cloudflare)
platforms/    what goes into each download: read-me files, the web launcher
docs/         how the app works in detail, and the pictures in this file
```

More detail lives in [docs/how-it-works.md](docs/how-it-works.md) (import
rules, journey times, the map data),
[tools/instagram/README.md](tools/instagram/README.md) (the Worker) and
[platforms/macos/README.md](platforms/macos/README.md) (the Mac build).

Map data © OpenStreetMap contributors (ODbL).
