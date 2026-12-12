# How Botanical Network works

The details behind the [README](../README.md): what the import does with your
files, how journey times are worked out, what the Instagram inbox does with a
message, and where the map comes from.

## Importing places

Drop a `.json` or `.csv` file on the map, or use *Import places…*. A place needs
a name and either coordinates (`lat`, `lon`) or a station. Everything else is
optional: `station` (an id or a name), `gate` (the exit you prefer), `notes`,
`source`, `tags`, `category`. Everyday station names such as "RK Ashram Marg",
"INA" or "Qutub Minar" are understood.

With coordinates, the app finds the nearest station (Namo Bharat and Meerut
Metro stations are left out) and the walking distance to it. A place with
coordinates and no gate gets the station's exit nearest to it. Exit numbers
come from OpenStreetMap, which has them for 146 of the 275 metro stations; at
the others, such as Moolchand or Janakpuri East, the gate stays blank.

Each place gets one of nine categories: worship, food, sights, monument,
nature, culture (museums, galleries, libraries, theatres), activity (escape
rooms, games, sports, cinemas, workshops), shopping or other. It is worked out
from the tags, name and notes unless the file sets `"category"`. The category
chips under *Saved places* filter the list and show that category's icon on the
map.

Every import ends with a checklist in three groups. *Imported* lists each new
place with its station and gate, and notes any adjustment under it: a misspelt
station replaced by the nearest one, an unknown category worked out instead,
coordinates far from Delhi ignored, a gate filled in. *Already in your places*
lists rows that match a place you have (the same id, or the same name at the
same station). An import never overwrites your notes, gates or dates; to
refresh a place, remove it and import again. *Skipped* lists rows that could not
be used, with the reason and, for an unknown station, a "did you mean". A file
that cannot be read at all changes nothing, and the checklist says why. If you
save a whole AI chat reply as the file, the JSON inside it is used.
*Copy report* puts the checklist on the clipboard.

To make a file from a spreadsheet, with optional lookup of positions by name:

```
python tools/make_places.py places.csv -o my-places.json --geocode
```

## Journeys

Pick a start and an end station; add saved places on the way as stops. The app
offers up to three routes, like DMRC's own planner: fastest, fewest changes and
shortest distance. The chosen one opens into a timeline with each line, each
change and its walk, and the saved places along every leg. *Save journey* keeps
the start, end, stops and ranking for one-click reloading.

Journey time is 1.5 minutes per km plus 0.35 minutes per stop (matched to
DMRC's published times), the platform-to-platform walk at each interchange
(`tools/data/interchanges.json`), and half the line's headway each time you
board, as the expected wait. Headways are set in `tools/build_network.py`.

## The time capsule

Click a place to pick a day on the timeline and slide the time from sun to
moon, or tag it *Next up* or *Visited*. Scheduled places become filled
terracotta circles and are listed under *Time capsule*. Stations with saved
places have a slow heartbeat ring, terracotta when something there is
scheduled or next up.

## The Instagram inbox

The Worker in `tools/instagram` gets each message from Instagram through a
webhook and starts one run per message, so Instagram gets its answer at once.

For a shared Reel or post, Instagram sends only the link and caption. With an
Apify token the Worker fetches the video (or up to four photos), the post's
location tag and its top comments. Gemini then watches every frame, listens to
the speech (Hindi, English or both), and reads signboards, station and gate
signs, the caption, the tag and the comments. Without Apify, only the caption
is read. A photo or screenshot sent directly is read the same way.

Each place is located from a Google Maps link in the message, Google Places (if
set up), OpenStreetMap, or the station named in the Reel, in that order. A gate
shown or said in the Reel wins; otherwise it is the exit nearest the pin. A
place with no name of its own, or one that can't be found, is pinned to its
area if OpenStreetMap knows the area (a narrow area is widened if needed, say
"Janakpuri" for "Choti Sabzi Mandi, Janakpuri"). It is tagged *approximate* and
its note starts with any address the post or its comments give. A place with
no location at all becomes a draft, and the inbox asks *Where is …?*. Places
more than 150 km from Connaught Place become travel notes for Obsidian.

The app collects what is ready at launch, when its window gets focus, when you
press *Check now*, and whenever the Worker says something is ready (while
*Receiving* is on). It writes each batch as a file in the inbox folder, then
imports it with the usual rules, silently, and shows a short message such as
*Added 2 places from Instagram*. Imported files move to `inbox/done/`; files
that cannot be read go to `inbox/failed/`. Reel sheets go to `inbox/reels/`
and travel notes to your Obsidian folder. The browser version has no folders,
so it imports directly and leaves notes and sheets on the Worker.

The Worker stays within free tiers: Gemini on a free key (a lighter model takes
over when the main one is busy), at most 150 Google Places searches a day, and
a few Cloudflare storage reads per check. That last limit is why the app does
not check every minute, and why the live line exists instead.

## Speed on old computers

The map is one SVG in a layer with 25% spare margin. While you zoom or drag,
only that layer moves (GPU work, under 1 ms a frame); the map is redrawn once
when you stop. During a gesture the rings pause, the panel's blur switches off
and the station card closes. *Lite mode* also turns off blur and animation for
very old machines.

## Where the map comes from

`tools/build_network.py` turns OpenStreetMap's metro routes, stops and entrances
(`tools/data/osm_*.json`) into `src/data/network.js`. Lines OpenStreetMap does
not have are in `tools/data/extra_lines.json`, walkways between stations with
different names in `extra_links.json`, and interchange walks in
`interchanges.json`. Run it again after changing any of them.

`tools/build_layout.py` draws the schematic map (`src/data/layout.js`) from
hand-placed interchanges and ends of lines in `tools/layout/anchors.json`: every
connection runs at 0, 45 or 90 degrees with at most one bend, and shared track
is drawn side by side. It also writes `tools/layout/preview.png` so a change can
be checked without opening the app. *Settings > Map style* switches between
this schematic and the geographic map.
