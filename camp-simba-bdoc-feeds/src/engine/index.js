// Engine: owns the world, the operational sequence, the feed hub and the tick loop.
import { EventEmitter } from 'node:events';
import { World } from './world.js';
import { Storyline, PHASES } from './storyline.js';
import { setupAmbient, tickAmbient } from './ambient.js';
import { tickEnvironment } from './environment.js';
import { setupSensors, tickSensors, tickMaritimeSecurity } from './sensors.js';
import { tickProbes } from './storyline.js';
import { INJECTS, runInject, tickPrDevices } from './injects.js';
import { FEEDS } from '../feeds.js';
import { INSTALLATION as B, ROUTE_MSR_TUSKER, PERIMETER, POIS, SITES, TOWERS, INCIDENT_GEOMETRY, AIR_SENSORS } from '../config.js';
import { pointAlong, projectOnRoute } from './world.js';
import { offsetM, round, toMgrs, clamp } from '../geo.js';

const HISTORY_PER_FEED = 40;

export class FeedHub extends EventEmitter {
  constructor(world) {
    super();
    this.setMaxListeners(200);
    this.w = world;
    this.latest = {};
    this.history = {};
    this.seq = {};
    this.lastAt = {};
    this.gseq = 0;
  }

  reset() {
    this.lastAt = {};
  }

  build(id) {
    const f = FEEDS[id];
    const out = f.build(this.w);
    this.seq[id] = (this.seq[id] ?? 0) + 1;
    this.gseq += 1;
    const env = {
      feed: id,
      seq: this.seq[id],
      gseq: this.gseq,
      generated_at: new Date(this.w.now()).toISOString(),
      installation: { name: B.name, site: B.site },
      classification: 'UNCLASSIFIED',
      source: out.source,
      data: out.data,
    };
    this.latest[id] = env;
    (this.history[id] ??= []).push(env);
    if (this.history[id].length > HISTORY_PER_FEED) this.history[id].shift();
    this.lastAt[id] = Date.now();
    this.emit('feed', env);
    return env;
  }

  publishDue(force = false) {
    const now = Date.now();
    for (const id of Object.keys(FEEDS)) {
      if (force || !this.lastAt[id] || now - this.lastAt[id] >= FEEDS[id].rate_ms - 50) {
        try {
          this.build(id);
        } catch (err) {
          this.emit('error', err);
        }
      }
    }
  }

  get(id) {
    return this.latest[id] ?? this.build(id);
  }
}

export class Engine extends EventEmitter {
  constructor({ seed = 20417, tickMs = 1000 } = {}) {
    super();
    this.setMaxListeners(200);
    this.world = new World({ seed });
    this.story = new Storyline(this.world);
    this.hub = new FeedHub(this.world);
    this.tickMs = tickMs;
    this.world.on('reset', () => {
      setupSensors(this.world);
      setupAmbient(this.world);
      this.hub.reset();
    });
    this.world.on('error', (e) => this.emit('log', `engine error: ${e?.stack ?? e}`));
    this.story.start(seed);
    this.last = Date.now();
    this.hub.publishDue(true);
  }

  start() {
    if (this.timer) return;
    this.last = Date.now();
    this.timer = setInterval(() => this.tick(), this.tickMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    const now = Date.now();
    const dtReal = clamp((now - (this.last ?? now)) / 1000, 0, 5) || 0;
    this.last = now;
    const w = this.world;
    const tempo = w.knobs.tempo;
    const dtScn = dtReal * tempo;
    try {
      this.story.tick(dtScn);
      const steps = Math.max(1, Math.ceil(dtScn / 1.5));
      for (let i = 0; i < steps; i++) w.moveAll(dtReal / steps, dtScn / steps);
      tickAmbient(w, dtReal);
      tickEnvironment(w, dtReal, dtScn);
      tickSensors(w, dtReal);
      tickMaritimeSecurity(w);
      tickProbes(w, dtReal);
      tickPrDevices(w, dtScn);
      // consumables
      for (const e of w.entities.values()) {
        const dt = e.scripted ? dtScn : dtReal;
        if (e.meta?.fuel_lbs != null && e.alt_m > 5) e.meta.fuel_lbs = Math.max(0, e.meta.fuel_lbs - ((e.meta.burn_pph ?? 1200) * dt) / 3600);
        if (e.meta?.fuel_pct != null && e.domain === 'GROUND' && e.spd > 1) e.meta.fuel_pct = Math.max(0, e.meta.fuel_pct - dt * 0.0009);
      }
    } catch (err) {
      this.emit('log', `tick error: ${err?.stack ?? err}`);
    }
    this.hub.publishDue();
    this.emit('tick');
  }

  // ------------------------------------------------------------ operator control

  control(action, p = {}) {
    const w = this.world;
    switch (action) {
      case 'advance':
        return this.story.advance();
      case 'jump':
        this.story.jumpTo(Number(p.phase ?? 0));
        this.hub.publishDue(true);
        return this.story.status();
      case 'reset':
        this.story.start(p.seed != null ? Number(p.seed) : w.seed);
        this.hub.publishDue(true);
        return this.story.status();
      case 'autoplay':
        w.knobs.autoplay = !!p.on;
        return this.story.status();
      case 'tempo':
        w.knobs.tempo = clamp(Number(p.value ?? 1), 0.25, 20);
        return this.story.status();
      case 'fire_beat': {
        const phase = PHASES[this.story.s.phase];
        const b = phase.beats.find((x) => x.id === p.id);
        if (!b) throw new Error(`beat ${p.id} not in current phase`);
        this.story.fireBeat(b);
        return this.story.status();
      }
      case 'inject':
        return runInject(w, p.id, p.params ?? {});
      case 'knobs':
        for (const [k, v] of Object.entries(p)) {
          if (k === 'weather_manual') w.knobs.weather_manual = { ...w.knobs.weather_manual, ...v };
          else if (k in w.knobs) w.knobs[k] = typeof w.knobs[k] === 'number' ? Number(v) : v;
        }
        return { knobs: w.knobs };
      case 'fpcon': {
        const lvl = String(p.level ?? 'BRAVO').toUpperCase();
        w.state.fpcon = lvl;
        w.state.fpcon_set_at = new Date(w.now()).toISOString();
        const map = {
          NORMAL: [{ status: 'OPEN', lanes_open: 2, posture: 'STANDARD' }, { status: 'OPEN', lanes_open: 1, posture: 'STANDARD' }],
          ALPHA: [{ status: 'OPEN', lanes_open: 2, posture: 'STANDARD' }, { status: 'OPEN', lanes_open: 1, posture: 'STANDARD' }],
          BRAVO: [{ status: 'OPEN', lanes_open: 2, posture: 'STANDARD' }, { status: 'OPEN', lanes_open: 1, posture: 'STANDARD' }],
          CHARLIE: [{ status: 'RESTRICTED', lanes_open: 1, posture: 'FPCON C - 100% ID + VEHICLE INSPECTION' }, { status: 'CLOSED', lanes_open: 0, posture: 'CLOSED BY FPCON C' }],
          DELTA: [{ status: 'CLOSED', lanes_open: 0, posture: 'FPCON D - MISSION ESSENTIAL ONLY' }, { status: 'CLOSED', lanes_open: 0, posture: 'CLOSED BY FPCON D' }],
        }[lvl];
        if (map && !String(w.state.ecp['ECP-1'].posture).includes('CORDON')) {
          w.state.ecp['ECP-1'] = map[0];
          w.state.ecp['ECP-2'] = map[1];
        }
        w.state.mass_notification = { last_message: `ATTENTION ALL PERSONNEL. FPCON ${lvl} IS NOW IN EFFECT.`, sent_at: new Date(w.now()).toISOString(), zones: ['ALL'] };
        w.event({ precedence: lvl === 'DELTA' || lvl === 'CHARLIE' ? 'IMMEDIATE' : 'PRIORITY', category: 'FORCE PROTECTION', title: `FPCON ${lvl} DIRECTED`, text: p.text ?? `Installation CDR directed FPCON ${lvl}. ECP posture and tower manning adjusted accordingly.`, source: 'INSTALLATION CDR' });
        return { fpcon: lvl };
      }
      case 'mass_notify':
        w.state.mass_notification = { last_message: String(p.message ?? '').toUpperCase(), sent_at: new Date(w.now()).toISOString(), zones: p.zones ?? ['ALL'] };
        w.event({ precedence: 'PRIORITY', category: 'FORCE PROTECTION', title: 'MASS NOTIFICATION SENT', text: `Giant Voice / AtHoc: "${w.state.mass_notification.last_message}"`, source: 'BDOC' });
        return w.state.mass_notification;
      case 'custom_event':
        return w.event({ precedence: p.precedence ?? 'ROUTINE', category: p.category ?? 'GENERAL', title: String(p.title ?? 'REPORT').toUpperCase(), text: p.text ?? '', source: p.source ?? B.bdoc_callsign, lat: p.lat != null ? Number(p.lat) : undefined, lon: p.lon != null ? Number(p.lon) : undefined });
      case 'chat':
        return w.say(p.room ?? '#simba_bdoc', p.from ?? 'BDOC_BWO', p.text ?? '');
      case 'move_entity': {
        const e = w.get(p.id);
        if (!e) throw new Error(`no entity ${p.id}`);
        e.lat = Number(p.lat);
        e.lon = Number(p.lon);
        if (e.beh?.type === 'wander') Object.assign(e.beh, { lat: e.lat, lon: e.lon });
        if (e.meta?.csel?.active) e.meta.csel.since = 1e9; // force a fresh burst
        return this.entityView(e);
      }
      case 'entity_goto': {
        const e = w.get(p.id);
        if (!e) throw new Error(`no entity ${p.id}`);
        e.beh = { type: 'goto', lat: Number(p.lat), lon: Number(p.lon), speed: Number(p.speed ?? (e.spd || 1.5)), alt: e.domain === 'AIR' ? e.alt_m : undefined, arriveR: 8, tag: p.tag ?? 'operator_goto' };
        return this.entityView(e);
      }
      case 'entity_hold': {
        const e = w.get(p.id);
        if (!e) throw new Error(`no entity ${p.id}`);
        e.beh = { type: 'hold', alt: e.domain === 'AIR' && e.alt_m > 10 ? e.alt_m : undefined };
        if (e.domain === 'AIR' && e.alt_m > 10) e.beh = { type: 'orbit', lat: e.lat, lon: e.lon, r: e.kind === 'uas' ? 150 : 1500, speed: Math.max(20, Math.min(e.spd, 60)), alt: e.alt_m };
        return this.entityView(e);
      }
      case 'entity_set': {
        const e = w.get(p.id);
        if (!e) throw new Error(`no entity ${p.id}`);
        const patch = p.patch ?? {};
        for (const k of ['affiliation', 'status', 'label', 'callsign']) if (patch[k] != null) e[k] = patch[k];
        if (patch.sidc) e.sidc = patch.sidc;
        if (patch.speed != null && e.beh) e.beh.speed = Number(patch.speed);
        if (patch.count != null) e.meta.count = Number(patch.count);
        if (patch.medical) e.meta.medical = { ...(e.meta.medical ?? {}), ...patch.medical };
        if (patch.csel && e.meta.csel) Object.assign(e.meta.csel, patch.csel);
        if (patch.remove) e.removeMe = true;
        return this.entityView(e);
      }
      case 'place_patrol': {
        const proj = projectOnRoute(ROUTE_MSR_TUSKER, Number(p.lat), Number(p.lon));
        ['NOMAD 21A', 'NOMAD 21B', 'NOMAD 21C'].forEach((id, i) => {
          const e = w.get(id);
          if (!e) return;
          const q = pointAlong(ROUTE_MSR_TUSKER, Math.max(0, proj.along - i * 110));
          Object.assign(e, { lat: q.lat, lon: q.lon, hdg: q.hdg });
          if (e.beh?.type === 'route') e.beh.i = q.i;
        });
        return { placed_at_along_m: Math.round(proj.along) };
      }
      case 'storm': {
        const s = w.state.storm ?? { id: 'CELL-01', r_m: 20000, intensity: 0.5, vel_e: -5, vel_n: 0, growth: 0, decay: 0, max: 0.95 };
        if (p.lat != null) s.lat = Number(p.lat);
        if (p.lon != null) s.lon = Number(p.lon);
        if (s.lat == null) Object.assign(s, offsetM(B.lat, B.lon, 20000, 5000));
        if (p.intensity != null) s.intensity = clamp(Number(p.intensity), 0, 1);
        if (p.radius_km != null) s.r_m = Number(p.radius_km) * 1000;
        if (p.vel_e != null) s.vel_e = Number(p.vel_e);
        if (p.vel_n != null) s.vel_n = Number(p.vel_n);
        s.growth = 0;
        s.decay = 0;
        w.state.storm = s;
        return s;
      }
      case 'ack':
        return w.ack(p.event_id, p.operator ?? 'CONSOLE');
      default:
        throw new Error(`unknown action ${action}`);
    }
  }

  // ------------------------------------------------------------ console views

  entityView(e) {
    return {
      id: e.id,
      kind: e.kind,
      domain: e.domain,
      callsign: e.callsign ?? null,
      label: e.label ?? null,
      affiliation: e.affiliation,
      status: e.status,
      lat: round(e.lat, 6),
      lon: round(e.lon, 6),
      alt_ft: Math.round(e.alt_m / 0.3048),
      spd_kt: round(e.spd / 0.514444, 1),
      hdg: Math.round(e.hdg),
      beh: e.beh?.type,
      scripted: !!e.scripted,
      count: e.meta?.count ?? null,
      aboard: e.meta?.aboard ?? null,
      uas_state: e.meta?.cuas_state ?? null,
    };
  }

  consoleState() {
    const w = this.world;
    return {
      now: new Date().toISOString(),
      story: this.story.status(),
      knobs: w.knobs,
      fpcon: w.state.fpcon,
      storm: w.state.storm ? { lat: w.state.storm.lat, lon: w.state.storm.lon, r_m: w.state.storm.r_m, intensity: round(w.state.storm.intensity, 2) } : null,
      incident: w.state.incident ?? null,
      pr: w.state.pr ? { incident_id: w.state.pr.incident_id, pr_task: w.state.pr.pr_task, duty_status: w.state.pr.duty_status, hlz: w.state.pr.objective_area.hlz, ip: w.state.pr.objective_area.ip, casevac_lz: w.state.pr.objective_area.casevac_lz } : null,
      isr_link: w.state.isr.link,
      satcom: w.state.satcom,
      entities: w.list().map((e) => this.entityView(e)),
      feeds: Object.fromEntries(Object.keys(FEEDS).map((k) => [k, { seq: this.hub.seq[k] ?? 0, rate_ms: FEEDS[k].rate_ms, title: FEEDS[k].title }])),
    };
  }

  geometry() {
    return {
      installation: B,
      perimeter: PERIMETER,
      route: ROUTE_MSR_TUSKER,
      pois: POIS,
      sites: SITES,
      towers: TOWERS,
      sensors: AIR_SENSORS,
      incident_geometry: INCIDENT_GEOMETRY,
      ugs: this.world.state.ugs.map((n) => ({ id: n.node_id, lat: n.lat, lon: n.lon })),
    };
  }

  catalog() {
    return {
      phases: PHASES.map((p, i) => ({ index: i, id: p.id, name: p.name, summary: p.summary, dwell_s: p.dwell, beats: p.beats.map((b) => b.id) })),
      injects: INJECTS.map(({ id, group, label, description, params }) => ({ id, group, label, description: description ?? '', params: params ?? null })),
    };
  }
}

export { toMgrs };
