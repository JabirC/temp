// MCP surface: tools + subscribable resources over the live feed hub.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { FEEDS } from './feeds.js';
import { INSTALLATION as B } from './config.js';
import { PRECEDENCE } from './engine/world.js';
import { distanceM, round } from './geo.js';

export const SERVER_INFO = { name: 'camp-simba-bdoc-feeds', version: '1.4.0' };

const URI = {
  feed: (id) => `simba://feeds/${id}`,
  events: 'simba://events/recent',
  cop: 'simba://cop',
  pr: 'simba://pr/active',
};

const json = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }], structuredContent: obj });

const FEED_IDS = Object.keys(FEEDS);
const feedEnum = z.enum(FEED_IDS);

// -------------------------------------------------------------- derived views

export function commonOperatingPicture(engine) {
  const w = engine.world;
  const hub = engine.hub;
  const air = hub.get('air_surveillance').data;
  const gsr = hub.get('ground_surveillance_radar').data;
  const per = hub.get('perimeter_ids').data;
  const sea = hub.get('maritime').data;
  const bft = hub.get('blue_force').data;
  const wx = hub.get('weather').data;
  const base = hub.get('base_status').data;
  const isr = hub.get('isr').data;
  const sat = hub.get('satellite').data;
  const pr = hub.get('personnel_recovery').data;
  const recent = w.events.filter((e) => PRECEDENCE.indexOf(e.precedence) >= 2).slice(-10).reverse();
  return {
    generated_at: new Date(w.now()).toISOString(),
    installation: { name: B.name, site: B.site, fpcon: base.fpcon, status: base.installation_status },
    alerts: {
      unacknowledged_immediate_or_flash: w.events.filter((e) => PRECEDENCE.indexOf(e.precedence) >= 2 && !e.acknowledged).length,
      recent_significant: recent.map((e) => ({ event_id: e.event_id, dtg: e.dtg, precedence: e.precedence, category: e.category, title: e.title })),
    },
    air: {
      tracks: air.track_count,
      by_identity: countBy(air.tracks, 'identity'),
      uas_tracks: air.tracks.filter((t) => t.cuas_state).map((t) => ({ track_number: t.track_number, state: t.cuas_state, distance_to_perimeter_m: t.distance_to_perimeter_m })),
      cuas_posture: air.cuas_posture,
    },
    ground: { detections: gsr.detection_count, gsr_alarms: gsr.alarms, open_perimeter_alarms: per.summary.open_alarms, ugs_faulted: per.summary.ugs_faulted },
    maritime: { tracks: sea.track_count, waterside_exclusion_violations: sea.waterside_exclusion_zone.violations_active },
    blue_force: { units: bft.unit_count, qrf: bft.qrf, accountability: bft.accountability },
    isr: { platform: isr.callsign, status: isr.status, tasking: isr.tasking, link: isr.link?.state, gmti_movers: isr.gmti?.mover_count ?? 0 },
    comms: { satcom: sat.satcom.terminals.map((t) => ({ id: t.terminal_id, band: t.band, state: t.state, margin_db: t.link_margin_db })), gnss: sat.gnss.base_monitor.state, sarsat_active_alerts: sat.sarsat.active_alerts },
    weather: { metar: wx.local_obs, flight_category: wx.current.flight_category, lightning_warning: wx.lightning.warning_in_effect, heat_category: wx.heat_stress.heat_category, light: wx.astronomy.light_condition, objective_area: wx.objective_area },
    airfield: { status: base.airfield.status, rsc: base.airfield.runway.rsc, pr_alert: base.defense_posture.pr_alert },
    personnel_recovery: pr.incident_id
      ? {
          incident_id: pr.incident_id,
          pr_task: pr.pr_task,
          duty_status: pr.duty_status,
          isops: pr.isolated_personnel.map((i) => ({ isop_id: i.isop_id, status: i.status, medical: i.medical?.category, position: i.best_position, nearest_threat_m: i.nearest_threat?.distance_m ?? null })),
          recovery_force: pr.recovery_force.map((r) => ({ callsign: r.callsign, status: r.status, eta_min: r.eta_min ?? null })),
        }
      : { status: 'NO ACTIVE INCIDENT' },
  };
}

function countBy(arr, key) {
  const out = {};
  for (const x of arr) out[x[key]] = (out[x[key]] ?? 0) + 1;
  return out;
}

function collectTracks(engine, domain) {
  const hub = engine.hub;
  const out = [];
  if (domain === 'air' || domain === 'all') for (const t of hub.get('air_surveillance').data.tracks) out.push({ domain: 'air', ref: t.track_number, ...t });
  if (domain === 'surface' || domain === 'all') for (const t of hub.get('maritime').data.tracks) out.push({ domain: 'surface', ref: t.track_number, ...t });
  if (domain === 'ground' || domain === 'all') for (const t of hub.get('ground_surveillance_radar').data.detections) out.push({ domain: 'ground', ref: t.detection_id, identity: t.correlated_with ? 'FRIEND' : 'UNKNOWN', ...t });
  if (domain === 'blue' || domain === 'all') for (const t of hub.get('blue_force').data.units) out.push({ domain: 'blue', ref: t.uid, identity: 'FRIEND', ...t });
  if (domain === 'gmti' || domain === 'all') for (const t of hub.get('isr').data.gmti?.movers ?? []) out.push({ domain: 'gmti', ref: t.mover_id, identity: t.correlation, ...t });
  return out;
}

// -------------------------------------------------------------- server factory

/**
 * Build one MCP server instance (one per client session).
 * `session` is a mutable object used to track resource subscriptions.
 */
export function createMcpServer(engine, session = { subs: new Set() }) {
  const w = engine.world;
  const hub = engine.hub;
  const server = new McpServer(SERVER_INFO, {
    capabilities: { resources: { subscribe: true, listChanged: false }, tools: {}, logging: {} },
    instructions:
      'Live base-defense data service for Camp Simba (Manda Bay, Kenya). Feeds: air surveillance, ground surveillance radar, perimeter intrusion detection, EO/IR, coastal surveillance, blue force tracking, ISR (MQ-9 DAGGER 51), satellite/SATCOM/GNSS/SARSAT, weather, installation status, personnel recovery and C2 comms. ' +
      'Use get_common_operating_picture for a fused summary, poll_updates for incremental streaming, or subscribe to simba://feeds/{feed} resources for push notifications. Positions are WGS84 with MGRS; times are UTC ISO-8601 plus military DTG.',
  });

  // ---------------- resources
  for (const id of FEED_IDS) {
    server.registerResource(
      `feed_${id}`,
      URI.feed(id),
      { title: FEEDS[id].title, description: `${FEEDS[id].title}. Updates every ${FEEDS[id].rate_ms / 1000}s.`, mimeType: 'application/json' },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(hub.get(id)) }] }),
    );
  }
  server.registerResource('events_recent', URI.events, { title: 'Significant events (last 100)', description: 'SIGACT-style event log, newest first.', mimeType: 'application/json' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({ generated_at: new Date(w.now()).toISOString(), latest_seq: w.eventSeq, events: w.events.slice(-100).reverse() }) }],
  }));
  server.registerResource('cop', URI.cop, { title: 'Common operating picture (fused summary)', mimeType: 'application/json' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(commonOperatingPicture(engine)) }],
  }));
  server.registerResource('pr_active', URI.pr, { title: 'Active personnel recovery incident', mimeType: 'application/json' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(hub.get('personnel_recovery')) }],
  }));

  server.server.setRequestHandler(SubscribeRequestSchema, async (req) => {
    session.subs.add(req.params.uri);
    return {};
  });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
    session.subs.delete(req.params.uri);
    return {};
  });

  // ---------------- tools
  const ro = { readOnlyHint: true, openWorldHint: false };

  server.registerTool(
    'list_feeds',
    { title: 'List live feeds', description: 'List every live feed with its resource URI, update rate and latest sequence number.', inputSchema: {}, annotations: ro },
    async () =>
      json({
        installation: B.name,
        feeds: FEED_IDS.map((id) => ({ feed: id, title: FEEDS[id].title, resource_uri: URI.feed(id), update_interval_ms: FEEDS[id].rate_ms, latest_seq: hub.seq[id] ?? 0 })),
        other_resources: [URI.cop, URI.events, URI.pr],
      }),
  );

  server.registerTool(
    'get_feed',
    {
      title: 'Get feed snapshot',
      description: 'Latest snapshot of a feed. Pass since_seq to receive {unchanged:true} when nothing newer exists.',
      inputSchema: { feed: feedEnum, since_seq: z.number().int().optional() },
      annotations: ro,
    },
    async ({ feed, since_seq }) => {
      const env = hub.get(feed);
      if (since_seq != null && env.seq <= since_seq) return json({ feed, unchanged: true, seq: env.seq });
      return json(env);
    },
  );

  server.registerTool(
    'get_feed_history',
    {
      title: 'Get recent feed history',
      description: 'Up to the last 40 snapshots of a feed (oldest first), optionally only those after since_seq.',
      inputSchema: { feed: feedEnum, since_seq: z.number().int().optional(), limit: z.number().int().min(1).max(40).optional() },
      annotations: ro,
    },
    async ({ feed, since_seq, limit = 10 }) => {
      const list = (hub.history[feed] ?? []).filter((e) => since_seq == null || e.seq > since_seq);
      return json({ feed, snapshots: list.slice(-limit) });
    },
  );

  server.registerTool(
    'get_common_operating_picture',
    { title: 'Common operating picture', description: 'Fused installation summary across all feeds: FPCON, alerts, air/ground/maritime counts, ISR, comms, weather, airfield and any active personnel recovery incident.', inputSchema: {}, annotations: ro },
    async () => json(commonOperatingPicture(engine)),
  );

  server.registerTool(
    'get_events',
    {
      title: 'Get significant events',
      description: 'Event log (SIGACT-style). Filter by since_seq (exclusive), minimum precedence (ROUTINE < PRIORITY < IMMEDIATE < FLASH) and category. Returns oldest-first.',
      inputSchema: {
        since_seq: z.number().int().optional(),
        min_precedence: z.enum(PRECEDENCE).optional(),
        category: z.string().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: ro,
    },
    async ({ since_seq, min_precedence, category, limit = 50 }) => {
      const minIdx = min_precedence ? PRECEDENCE.indexOf(min_precedence) : 0;
      let list = w.events.filter((e) => (since_seq == null || e.seq > since_seq) && PRECEDENCE.indexOf(e.precedence) >= minIdx && (!category || e.category.toUpperCase() === category.toUpperCase()));
      list = since_seq == null ? list.slice(-limit) : list.slice(0, limit);
      return json({ latest_seq: w.eventSeq, count: list.length, events: list });
    },
  );

  server.registerTool(
    'acknowledge_event',
    {
      title: 'Acknowledge event',
      description: 'Record operator acknowledgement of an event.',
      inputSchema: { event_id: z.string(), operator: z.string().default('BDOC') },
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ event_id, operator }) => {
      const ev = w.ack(event_id, operator);
      if (!ev) return { isError: true, content: [{ type: 'text', text: `No event ${event_id}` }] };
      return json({ ok: true, event: ev });
    },
  );

  server.registerTool(
    'get_tracks',
    {
      title: 'Query tracks',
      description: 'Query tracks across domains (air, surface, ground, blue, gmti, all). Optionally filter by identity (FRIEND, HOSTILE, SUSPECT, UNKNOWN, NEUTRAL) and by radius around a point.',
      inputSchema: {
        domain: z.enum(['air', 'surface', 'ground', 'blue', 'gmti', 'all']).default('all'),
        identity: z.string().optional(),
        near_lat: z.number().optional(),
        near_lon: z.number().optional(),
        radius_km: z.number().positive().optional(),
        limit: z.number().int().min(1).max(500).optional(),
      },
      annotations: ro,
    },
    async ({ domain, identity, near_lat, near_lon, radius_km, limit = 200 }) => {
      let list = collectTracks(engine, domain);
      if (identity) list = list.filter((t) => String(t.identity ?? '').toUpperCase().includes(identity.toUpperCase()));
      if (near_lat != null && near_lon != null && radius_km) {
        list = list
          .map((t) => ({ ...t, distance_km: t.position ? round(distanceM(near_lat, near_lon, t.position.lat, t.position.lon) / 1000, 2) : null }))
          .filter((t) => t.distance_km != null && t.distance_km <= radius_km)
          .sort((a, b) => a.distance_km - b.distance_km);
      }
      return json({ count: list.length, tracks: list.slice(0, limit) });
    },
  );

  server.registerTool(
    'get_track',
    {
      title: 'Look up a track / unit',
      description: 'Find a track, detection, mover or unit by track number, callsign, MMSI, ICAO24 or name.',
      inputSchema: { ref: z.string() },
      annotations: ro,
    },
    async ({ ref }) => {
      const q = ref.toUpperCase();
      const hit = collectTracks(engine, 'all').filter((t) => [t.ref, t.callsign, t.name, t.mmsi, t.icao24, t.uid].filter(Boolean).some((v) => String(v).toUpperCase() === q || String(v).toUpperCase().includes(q)));
      return json({ query: ref, matches: hit.slice(0, 20) });
    },
  );

  server.registerTool(
    'get_area_summary',
    {
      title: 'Area summary',
      description: 'Everything observed within radius_km of a point: tracks in every domain, perimeter alarms, GMTI movers, recent events located in the area.',
      inputSchema: { lat: z.number(), lon: z.number(), radius_km: z.number().positive().max(100) },
      annotations: ro,
    },
    async ({ lat, lon, radius_km }) => {
      const within = (p) => p && distanceM(lat, lon, p.lat, p.lon) / 1000 <= radius_km;
      const tracks = collectTracks(engine, 'all').filter((t) => within(t.position));
      const alarms = hub.get('perimeter_ids').data.alarms_open.filter((a) => within(a.position));
      const events = w.events.filter((e) => within(e.location)).slice(-30).reverse();
      return json({ center: { lat, lon }, radius_km, track_count: tracks.length, tracks, open_alarms: alarms, recent_events: events });
    },
  );

  server.registerTool(
    'get_personnel_recovery_status',
    { title: 'Personnel recovery status', description: 'Active PR incident: isolated personnel, best positions (CSEL/SARSAT/ISR), medical, threat proximity, recovery force with ETAs, coordination status and timeline.', inputSchema: {}, annotations: ro },
    async () => json(hub.get('personnel_recovery')),
  );

  server.registerTool(
    'get_chat',
    {
      title: 'Get ops chat',
      description: 'Operations chat traffic (rooms: #simba_bdoc, #simba_joc, #pr_coord, #isr_dagger51). Filter by room and since_id.',
      inputSchema: { room: z.string().optional(), since_id: z.number().int().optional(), limit: z.number().int().min(1).max(500).optional() },
      annotations: ro,
    },
    async ({ room, since_id, limit = 50 }) => {
      let list = w.chat.filter((m) => (!room || m.room === room) && (since_id == null || m.id > since_id));
      list = since_id == null ? list.slice(-limit) : list.slice(0, limit);
      return json({ latest_id: w.chatSeq, messages: list });
    },
  );

  server.registerTool(
    'poll_updates',
    {
      title: 'Poll for updates (long-poll)',
      description:
        'Incremental stream for clients without resource subscriptions. Pass the cursor from the previous call (omit on first call). Blocks up to timeout_ms until new data exists, then returns feeds that changed (with full snapshots if include_snapshots), new events and new chat.',
      inputSchema: {
        cursor: z.string().optional(),
        feeds: z.array(feedEnum).optional(),
        include_snapshots: z.boolean().default(false),
        timeout_ms: z.number().int().min(0).max(25000).default(10000),
      },
      annotations: ro,
    },
    async ({ cursor, feeds, include_snapshots, timeout_ms }) => {
      const want = feeds?.length ? feeds : FEED_IDS;
      let c = decodeCursor(cursor) ?? { f: {}, e: w.eventSeq, c: w.chatSeq };
      const hasNew = () => w.eventSeq > c.e || w.chatSeq > c.c || want.some((id) => (hub.seq[id] ?? 0) > (c.f[id] ?? 0));
      if (!hasNew() && timeout_ms > 0) {
        await new Promise((resolve) => {
          const t = setTimeout(done, timeout_ms);
          function done() {
            clearTimeout(t);
            hub.off('feed', onFeed);
            w.off('event', done);
            w.off('chat', done);
            resolve();
          }
          function onFeed(env) {
            if (want.includes(env.feed)) done();
          }
          hub.on('feed', onFeed);
          w.on('event', done);
          w.on('chat', done);
        });
      }
      const changed = want.filter((id) => (hub.seq[id] ?? 0) > (c.f[id] ?? 0));
      const events = w.events.filter((e) => e.seq > c.e);
      const chat = w.chat.filter((m) => m.id > c.c);
      const next = { f: { ...c.f }, e: w.eventSeq, c: w.chatSeq };
      for (const id of changed) next.f[id] = hub.seq[id];
      return json({
        cursor: encodeCursor(next),
        feeds_changed: changed.map((id) => (include_snapshots ? hub.get(id) : { feed: id, seq: hub.seq[id], generated_at: hub.latest[id]?.generated_at })),
        events,
        chat,
      });
    },
  );

  return server;
}

function encodeCursor(c) {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

function decodeCursor(s) {
  if (!s) return null;
  try {
    return JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Wire hub/world notifications to every session's subscribed resources.
 * `sessions` is a Map of id -> { server: McpServer, subs: Set<string> }.
 */
export function wireNotifications(engine, sessions) {
  const send = (uri) => {
    for (const s of sessions.values()) {
      if (!s.subs.has(uri)) continue;
      s.server.server.sendResourceUpdated({ uri }).catch(() => {});
    }
  };
  engine.hub.on('feed', (env) => {
    send(URI.feed(env.feed));
    if (env.feed === 'personnel_recovery') send(URI.pr);
    if (env.feed === 'base_status') send(URI.cop);
  });
  let pendingEv = false;
  engine.world.on('event', () => {
    if (engine.world.quiet || pendingEv) return;
    pendingEv = true;
    setTimeout(() => {
      pendingEv = false;
      send(URI.events);
    }, 250);
  });
  engine.world.on('rebuilt', () => send(URI.events));
}

export { URI };
