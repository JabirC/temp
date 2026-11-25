# Camp Simba BDOC Feed Service

Live base-defense data feeds for **Camp Simba (Manda Bay, Lamu County, Kenya)**. They are served over **MCP** (Streamable HTTP or stdio), plain REST, and SSE. An **operator console** drives the operational picture, including a full **personnel recovery (PR)** sequence.

```
npm install
npm start                      # console  http://127.0.0.1:8787/
                               # MCP      http://127.0.0.1:8787/mcp
```

Node 18.17 or later is required. Leaflet is served from `node_modules`, so the console works offline. Satellite imagery and OSM basemaps load when internet access is available; otherwise use **Grid only**.

---

## 1. Connecting bdoc-x

**Streamable HTTP (recommended)**
```json
{ "mcpServers": { "camp-simba": { "url": "http://127.0.0.1:8787/mcp" } } }
```

**stdio**: the console still starts on the HTTP port alongside it.
```json
{ "mcpServers": { "camp-simba": { "command": "node", "args": ["/abs/path/camp-simba-bdoc-feeds/src/index.js", "--stdio"] } } }
```

To verify connectivity, run `npm run probe`. It connects, lists tools and resources, subscribes, and prints live events.

### Resources (subscribable)
| URI | Content |
|---|---|
| `simba://feeds/{feed}` | Latest envelope for each feed (see section 2). A `notifications/resources/updated` is sent on every publish. |
| `simba://cop` | Fused common operating picture |
| `simba://events/recent` | Last 100 significant events |
| `simba://pr/active` | Active PR incident |

### Tools
| Tool | Purpose |
|---|---|
| `list_feeds` | Feed IDs, resource URIs, update rates, latest seq |
| `get_feed(feed, since_seq?)` | Latest snapshot. Returns `{unchanged:true}` if nothing is newer than `since_seq` |
| `get_feed_history(feed, since_seq?, limit?)` | Up to the last 40 snapshots |
| `get_common_operating_picture` | Fused summary across all feeds |
| `get_events(since_seq?, min_precedence?, category?, limit?)` | SIGACT-style log (ROUTINE < PRIORITY < IMMEDIATE < FLASH) |
| `acknowledge_event(event_id, operator)` | Operator acknowledgement |
| `get_tracks(domain, identity?, near_lat?, near_lon?, radius_km?)` | Cross-domain track query (air / surface / ground / blue / gmti / all) |
| `get_track(ref)` | Lookup by track number, callsign, MMSI, ICAO24 or name |
| `get_area_summary(lat, lon, radius_km)` | Everything in an area: tracks, alarms, events |
| `get_personnel_recovery_status` | ISOPs, best positions, medical, threat proximity, recovery force ETAs, timeline |
| `get_chat(room?, since_id?)` | Ops chat (`#simba_bdoc`, `#simba_joc`, `#pr_coord`, `#isr_dagger51`) |
| `poll_updates(cursor?, feeds?, include_snapshots?, timeout_ms?)` | Long-poll stream for clients without subscriptions |

### Non-MCP access
* `GET /api/feeds/{feed}`, `GET /api/cop`, `GET /api/events?since=N`, `GET /api/chat?since=N`
* `GET /api/feeds/stream?feeds=a,b`: SSE stream of feed envelopes and events

---

## 2. Feeds

Every message uses the same envelope:
```json
{ "feed": "maritime", "seq": 412, "gseq": 5120, "generated_at": "…Z",
  "installation": { "name": "Camp Simba", "site": "Manda Bay, Lamu County, Kenya" },
  "classification": "UNCLASSIFIED", "source": { "system": "…" }, "data": { … } }
```
Positions are WGS84 `lat`/`lon` plus **MGRS**. Times are ISO-8601 UTC, and events also carry a military **DTG**. Tracks carry **MIL-STD-2525C SIDCs**.

| Feed | Rate | Contents |
|---|---|---|
| `air_surveillance` | 2 s | Fused ASR / SSR / ADS-B / IFF-M5 / C2-link tracks: HKLU civil traffic, coastal overflights, DAGGER 51, PEDRO 83/84. Includes the C-UAS detect → classify → RF-defeat chain with RF/DF data |
| `ground_surveillance_radar` | 1 s | GSR-1/2/3 detections: range/az, RCS, micro-Doppler class and confidence (wildlife is sometimes misclassified), zone, PLI/AIS correlation, alarm flag |
| `perimeter_ids` | 2 s | 18 UGS nodes (battery, RSSI, one standing fault) and 9 fence zones. Alarm lifecycle ALARM → ASSESSING → CLEARED/CONFIRMED, with the assessment and camera used |
| `eo_ir` | 2 s | 4 tower turrets: DAY-TV or MWIR by light and visibility, FOV, az/el, slew-to-cue target, tracker state |
| `maritime` | 5 s | Coastal radar and AIS: dhows, fishing craft, water taxis, Lamu-port cargo (IMO/MMSI), Kenya Navy partner craft. Waterside exclusion zone status |
| `blue_force` | 3 s | PLI for patrols, QRF, security forces, aircraft and dismounts (including **stale/lost PLI**). QRF REDCON and NOMAD 21 accountability |
| `isr` | 2 s | DAGGER 51 (MQ-9A): telemetry, fuel/endurance, link state, MTS-B sensor mode/SPI, **MISB 0601 KLV subset**, GMTI movers, analyst observations |
| `satellite` | 5 s | SATCOM terminals (Eb/No, margin, rain fade), TACSAT nets, GNSS monitor (J/N, C/N0, PDOP), **COSPAS-SARSAT** alerts (DOA → encoded), overhead passes/tasking, thermal anomalies |
| `weather` | 15 s | AWOS observation, METAR/SPECI, flight category, density altitude, WBGT heat category, lightning, convective cells, tides, sea state, BMNT/EENT, moon illumination, **objective-area weather** with rotary-wing GO/MARGINAL/BELOW |
| `base_status` | 10 s | FPCON, Giant Voice, towers, QRF, C-UAS posture, PR alert, ECPs, airfield/helipads/ARFF, generators and bulk fuel, water, network enclaves, Role 2 medical |
| `personnel_recovery` | 3 s | PRCC incident picture (see section 3) |
| `comms` | 5 s | Net status and ops chat |

Background activity runs continuously so the picture never looks static: LAU arrivals and departures in daylight only, a diurnal weather cycle with a semidiurnal pressure tide, monsoon-dependent winds, M2 tides with spring/neap, baboon troops that trip the north fence, fishermen drifting into the waterside exclusion zone, and ECP road traffic.

---

## 3. Personnel recovery sequence

The sequence runs for about 28 minutes at 1×. Set the tempo (0.5×–10×) to compress it. Each phase lists **"Watch in the data"** cues in the console, which work as talking points for a demo.

| # | Phase | What happens | PR task |
|---|---|---|---|
| 0 | Steady state | NOMAD 21 (3× M-ATV, 12 PAX) on route recon up MSR TUSKER. DAGGER 51 over NAI 4. A cell develops offshore | — |
| 1 | Contact | IED strike on NOMAD 21A plus SAF. 9-line MEDEVAC. D51 retasked. PEDRO ALERT 15. QRF REDCON-2 | — |
| 2 | Isolation | 2 dismounts unaccounted for. **DUSTWUN**, PLI goes stale, PR incident opened, **FPCON CHARLIE**, ISOPREPs retrieved, D51 begins its search | REPORT |
| 3 | Locate | **CSEL** burst (GPS) from ISOP-01. **SARSAT MEOSAR** alert from the ISOP-02 PLB (DOA, then encoded). D51 gets PID. **GMTI** shows hostiles closing | LOCATE |
| 4 | Support | Authentication, medical report, HLZ KUDU / IP ORYX / LZ HORNBILL, **PEDRO launch**, QRF departs. Ku **rain fade**, **D51 lost link**, **C-UAS** incursion during the launch | SUPPORT |
| 5 | Recover | PEDRO 83 holds at IP until the ISOPs reach the HLZ, then takes **fire on final**. ISOPs recovered, PEDRO 84 CASEVACs the WIA, both RTB | RECOVER |
| 6 | Reintegrate | Aircraft land, Role 2 (OR, blood), DUSTWUN rescinded, SATCOM restored, QRF link-up, FPCON CHARLIE sustained | REINTEGRATE |

The contact happens **wherever NOMAD 21A is** when phase 1 starts. To choose the spot, use the map's *Place patrol* tool. All incident geometry (LKP, hide site, HLZ, hostile rally, IP) is derived from that point.

Phases can be advanced manually, auto-played, or jumped to. A jump rebuilds the picture and replays earlier phases with back-dated timestamps, so the event log stays chronological.

### Injects (fire at any time)
* **Base defense:** UAS incursion (N / from sea), perimeter probe, fast skiff toward the shoreline, suspicious vehicle at ECP-1 / reopen, Tower 2 EO/IR fault / restore
* **PR complications:** GNSS interference in the OA, CSEL battery low, ISOP-02 deteriorates, hostiles accelerate, second hostile element, D51 lost link / restore, PEDRO weather hold / resume
* **Environment and comms:** thunderstorm over the installation, clear convection, SATCOM-1 outage / restore, generator trip

### Direct manipulation (console)
* **Map tools:** select, teleport, go-to, place patrol, place storm, set event location. Enable *drag* to drag symbols.
* **Entity tab:** hold/orbit, speed, affiliation, status, group size, remove. ISOP medical category and injury, CSEL battery and message, forced CSEL burst.
* **Controls tab:** FPCON, Giant Voice text, nuisance alarm rate, air and surface traffic density, SATCOM Eb/No offset, GNSS J/N (OA and base), manual weather override, convective cell intensity/size/drift, custom events with precedence and location.
* **Chat tab:** post into any ops room as any station.

All controls are also exposed as `POST /api/control {action, params}` for scripting. Actions: `advance`, `jump`, `reset`, `autoplay`, `tempo`, `fire_beat`, `inject`, `knobs`, `fpcon`, `mass_notify`, `custom_event`, `chat`, `move_entity`, `entity_goto`, `entity_hold`, `entity_set`, `place_patrol`, `storm`, `ack`. These controls are intentionally **not** exposed through MCP.

---

## 4. Command line
```
node src/index.js [--port 8787] [--host 127.0.0.1] [--seed 20417]
                  [--tempo 1] [--autoplay] [--phase N] [--stdio]
```
Use `--host 0.0.0.0` to expose the service on the network. CORS is open, and the MCP session header is exposed.

## 5. Layout
```
src/config.js            installation geography, sensor laydown, units, ISOPs, incident geometry
src/engine/world.js      entities, movement behaviours, event log, chat
src/engine/ambient.js    civil air, maritime, wildlife, locals, standing forces
src/engine/environment.js weather / cells / tides / sea state / OU noise
src/engine/sensors.js    UGS + fence alarm lifecycle, C-UAS chain, EO/IR cueing, waterside zone
src/engine/storyline.js  PR sequence (phases → beats), history seed
src/engine/injects.js    operator injects, CSEL/PLB device cadence
src/feeds.js             feed builders (one function per feed)
src/mcp.js               MCP tools/resources/subscriptions, COP
src/index.js             HTTP server, REST/SSE, MCP transports
public/index.html        operator console
tools/probe-client.js    MCP connectivity probe
```

To add a story beat, append `{ id, at, when?, after?, delay?, do(w) {...} }` to a phase in `storyline.js`. Inside a beat, `w.event({...})` writes to the log, `w.say(room, from, text)` posts to chat, and entity behaviours (`goto`, `route`, `orbit`, `hold`, `follow`, `wander`) move units.

Coordinates in `config.js` (perimeter, towers, route checkpoints, villages, maritime zones) are set by hand. Align them with your own GIS layers before any imagery-backed demo.
