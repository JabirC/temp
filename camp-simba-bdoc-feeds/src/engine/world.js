// Core world state: entities, movement, event log, chat, knobs.
import { EventEmitter } from 'node:events';
import {
  makeRng, distanceM, bearingDeg, destination, wrap360, clamp, dtg, pos, round, KT,
} from '../geo.js';
import { INSTALLATION, PERIMETER, FENCE_ZONES } from '../config.js';

export const PRECEDENCE = ['ROUTINE', 'PRIORITY', 'IMMEDIATE', 'FLASH'];

export const DEFAULT_KNOBS = () => ({
  tempo: 1,
  autoplay: false,
  nuisance_rate: 1,
  air_density: 1,
  sea_density: 1,
  wildlife_density: 1,
  weather_mode: 'auto', // auto | manual
  weather_manual: { wind_dir: 150, wind_kt: 14, gust_kt: 0, vis_m: 9999, ceiling_ft: 0, precip: 'NONE', temp_c: 29 },
  satcom_ebno_offset_db: 0,
  gnss_jn_incident_db: 0,
  gnss_jn_base_db: 0,
});

export class World extends EventEmitter {
  constructor({ seed = 20417 } = {}) {
    super();
    this.setMaxListeners(100);
    this.knobs = DEFAULT_KNOBS();
    this.reset(seed);
  }

  reset(seed = this.seed) {
    const keepTempo = this.knobs?.tempo ?? 1;
    this.seed = seed;
    this.rng = makeRng(seed);
    this.entities = new Map();
    this.counters = {};
    this.events = [];
    this.chat = [];
    this.eventSeq = 0;
    this.chatSeq = 0;
    this.backdateMs = 0;
    this.knobs = { ...DEFAULT_KNOBS(), tempo: keepTempo };
    this.startedAt = Date.now();
    this.state = initialState(this);
    this.emit('reset');
  }

  now() {
    return Date.now() - this.backdateMs;
  }

  nowDate() {
    return new Date(this.now());
  }

  nextId(prefix, start = 1000, step = 1) {
    const c = (this.counters[prefix] ??= start);
    this.counters[prefix] = c + step;
    return `${prefix}${c}`;
  }

  // --------------------------------------------------------------- entities

  spawn(e) {
    const ent = {
      alt_m: 0,
      spd: 0,
      hdg: 0,
      vs: 0,
      scripted: false,
      affiliation: 'UNKNOWN',
      status: 'ACTIVE',
      meta: {},
      beh: { type: 'hold' },
      created: this.now(),
      ...e,
    };
    ent.id ??= this.nextId('E', 1);
    this.entities.set(ent.id, ent);
    return ent;
  }

  get(id) {
    return this.entities.get(id);
  }

  remove(id) {
    this.entities.delete(id);
  }

  list(pred = () => true) {
    return [...this.entities.values()].filter(pred);
  }

  // --------------------------------------------------------------- movement

  moveAll(dtReal, dtScn) {
    for (const e of this.entities.values()) {
      const dt = e.scripted ? dtScn : dtReal;
      if (dt <= 0) continue;
      try {
        stepEntity(this, e, dt);
      } catch (err) {
        // keep the loop alive regardless of a single entity fault
        e.beh = { type: 'hold' };
      }
    }
    for (const [id, e] of this.entities) if (e.removeMe) this.entities.delete(id);
  }

  // --------------------------------------------------------------- log

  /**
   * Add a significant event (SIGACT-style) to the log.
   * precedence: ROUTINE | PRIORITY | IMMEDIATE | FLASH
   */
  event({ precedence = 'ROUTINE', category, title, text, source = INSTALLATION.bdoc_callsign, lat, lon, related = [], data }) {
    const ts = this.now();
    const ev = {
      event_id: `EV-${dtg(new Date(ts)).slice(0, 6)}-${String(++this.eventSeq).padStart(4, '0')}`,
      seq: this.eventSeq,
      ts: new Date(ts).toISOString(),
      dtg: dtg(new Date(ts)),
      precedence,
      category,
      title,
      text,
      source,
      location: lat != null ? pos(lat, lon) : null,
      related,
      data: data ?? null,
      acknowledged: null,
    };
    this.events.push(ev);
    if (this.events.length > 1500) this.events.splice(0, this.events.length - 1500);
    this.emit('event', ev);
    return ev;
  }

  say(room, from, text) {
    const ts = this.now();
    const msg = {
      id: ++this.chatSeq,
      ts: new Date(ts).toISOString(),
      room,
      from,
      text,
    };
    this.chat.push(msg);
    if (this.chat.length > 2000) this.chat.splice(0, this.chat.length - 2000);
    this.emit('chat', msg);
    return msg;
  }

  ack(eventId, operator) {
    const ev = this.events.find((e) => e.event_id === eventId);
    if (!ev) return null;
    ev.acknowledged = { by: operator, at: new Date().toISOString() };
    this.emit('ack', ev);
    return ev;
  }
}

function initialState(w) {
  const r = w.rng;
  const now = w.now();
  return {
    fpcon: 'BRAVO',
    fpcon_set_at: new Date(now - 1000 * 3600 * 24 * r.int(4, 19)).toISOString(),
    installation_status: 'NORMAL OPERATIONS',
    mass_notification: {
      last_message: 'SCHEDULED TEST OF GIANT VOICE SYSTEM COMPLETE',
      sent_at: new Date(now - 1000 * 3600 * r.int(5, 30)).toISOString(),
      zones: ['ALL'],
    },
    qrf: { callsign: 'LION 6', redcon: 3, location: 'QRF STAGING (BLDG 14)', pax: 10, tasking: null },
    pr_alert: { posture: 'ALERT 30', aircraft: ['PEDRO 83', 'PEDRO 84'], status: 'AVAILABLE' },
    airfield: {
      status: 'OPEN',
      rsc: 'DRY',
      bash: 'LOW',
      lightning_warning: false,
      notes: [],
      pr_launch: false,
    },
    ecp: {
      'ECP-1': { status: 'OPEN', lanes_open: 2, posture: 'STANDARD' },
      'ECP-2': { status: 'OPEN', lanes_open: 1, posture: 'STANDARD' },
    },
    medical: {
      status: 'GREEN',
      beds_total: 10,
      beds_occupied: 1,
      or_status: 'AVAILABLE',
      whole_blood_units: 14,
      lto_units: 6,
      incoming: [],
      patients: [],
    },
    towers: { manned: 4, total: 4 },
    storm: null,
    satcom: { rain_fade_db: 0, outage: false, terminals_override: {} },
    gnss: {},
    isr: { link: 'NOMINAL', observations: [], spi_target: null, mode: 'IR WHT-HOT', fov: 'WIDE', tasking: 'PLANNED NAI 4 / BONI ROUTE OVERWATCH', gmti: false },
    cuas: { engagements: [], posture: 'WEAPONS HOLD' },
    alarms: [],
    pr: null,
    accountability: { nomad21: { assigned: 12, accounted: 12 } },
    ugs: null,
    overhead_tasking: [],
    thermal_anomalies: null,
    sarsat: [],
    nets: {},
    lastReports: {},
  };
}

// ------------------------------------------------------------------ motion

function turnToward(cur, desired, maxDeg) {
  let diff = wrap360(desired - cur);
  if (diff > 180) diff -= 360;
  if (Math.abs(diff) <= maxDeg) return wrap360(desired);
  return wrap360(cur + Math.sign(diff) * maxDeg);
}

function approach(cur, target, maxStep) {
  if (Math.abs(target - cur) <= maxStep) return target;
  return cur + Math.sign(target - cur) * maxStep;
}

function advance(e, dt, desiredHdg, targetSpd) {
  const turnRate = e.turnRate ?? (e.kind === 'aircraft' ? 3 : e.kind === 'uas' ? 25 : 90);
  const accel = e.accel ?? (e.kind === 'aircraft' ? 2 : e.kind === 'vessel' ? 0.15 : 2);
  e.hdg = turnToward(e.hdg, desiredHdg, turnRate * dt);
  e.spd = approach(e.spd, targetSpd, accel * dt);
  if (e.spd > 0.01) {
    const p = destination(e.lat, e.lon, e.hdg, e.spd * dt);
    e.lat = p.lat;
    e.lon = p.lon;
  }
}

function altStep(e, dt, targetAltM, rate = 7) {
  if (targetAltM == null) return;
  const before = e.alt_m;
  e.alt_m = approach(e.alt_m, targetAltM, rate * dt);
  e.vs = (e.alt_m - before) / dt;
}

export function stepEntity(w, e, dt) {
  const b = e.beh || { type: 'hold' };
  switch (b.type) {
    case 'hold': {
      e.spd = approach(e.spd, 0, (e.accel ?? 2) * dt);
      if (b.alt != null) altStep(e, dt, b.alt, b.climb ?? 5);
      else e.vs = 0;
      break;
    }
    case 'goto': {
      let tlat = b.lat;
      let tlon = b.lon;
      if (b.targetId) {
        const t = w.get(b.targetId);
        if (t) {
          tlat = t.lat;
          tlon = t.lon;
        }
      }
      const d = distanceM(e.lat, e.lon, tlat, tlon);
      const brg = bearingDeg(e.lat, e.lon, tlat, tlon);
      let spd = b.speed;
      if (b.slowWithin && d < b.slowWithin) spd = Math.max(b.minSpeed ?? 2, b.speed * (d / b.slowWithin));
      if (d <= (b.arriveR ?? Math.max(5, spd * dt))) {
        e.arrived = b.tag || true;
        if (b.then) e.beh = b.then;
        else e.beh = { type: 'hold', alt: b.alt };
        if (b.snap) {
          e.lat = tlat;
          e.lon = tlon;
        }
      } else {
        // Dismounts / vehicles turn instantly; aircraft use turn rate
        advance(e, dt, brg, Math.min(spd, d / Math.max(dt, 0.001)));
      }
      altStep(e, dt, b.alt, b.climb ?? 6);
      break;
    }
    case 'route': {
      const pts = b.pts;
      if (!pts || b.i >= pts.length) {
        if (b.onEnd === 'loop') b.i = 0;
        else if (b.onEnd === 'remove') {
          e.removeMe = true;
          break;
        } else {
          e.beh = { type: 'hold', alt: b.alt };
          e.arrived = b.tag || 'route_end';
          break;
        }
      }
      const tgt = pts[b.i];
      const d = distanceM(e.lat, e.lon, tgt.lat, tgt.lon);
      const step = Math.max(b.speed * dt * 1.2, b.arriveR ?? 15);
      if (d <= step) {
        b.i += 1;
        if (tgt.name) e.lastWaypoint = tgt.name;
        if (b.onWaypoint) b.onWaypoint(w, e, tgt);
      }
      const brg = bearingDeg(e.lat, e.lon, tgt.lat, tgt.lon);
      advance(e, dt, brg, b.speedFn ? b.speedFn(e) : b.speed);
      if (b.altFn) altStep(e, dt, b.altFn(e), b.climb ?? 6);
      else altStep(e, dt, b.alt, b.climb ?? 6);
      break;
    }
    case 'orbit': {
      const d = distanceM(b.lat, b.lon, e.lat, e.lon);
      const brgFromC = bearingDeg(b.lat, b.lon, e.lat, e.lon);
      const dir = b.dir ?? 1;
      let desired;
      if (d > b.r * 1.6) desired = bearingDeg(e.lat, e.lon, b.lat, b.lon);
      else {
        // tangent heading with radial correction
        const tangent = wrap360(brgFromC + 90 * dir);
        const corr = clamp(((d - b.r) / b.r) * 60, -45, 45) * dir;
        desired = wrap360(tangent - corr);
      }
      advance(e, dt, desired, b.speed);
      altStep(e, dt, b.alt, b.climb ?? 5);
      break;
    }
    case 'wander': {
      b.nextTurn = (b.nextTurn ?? 0) - dt;
      if (b.nextTurn <= 0) {
        b.nextTurn = w.rng.range(b.minLeg ?? 8, b.maxLeg ?? 40);
        b.pausing = w.rng.chance(b.pauseProb ?? 0.35);
        b.hdg = wrap360(e.hdg + w.rng.range(-100, 100));
      }
      const d = distanceM(b.lat, b.lon, e.lat, e.lon);
      if (d > b.r) b.hdg = bearingDeg(e.lat, e.lon, b.lat, b.lon);
      advance(e, dt, b.hdg ?? e.hdg, b.pausing ? 0 : b.speed);
      break;
    }
    case 'follow': {
      const t = w.get(b.id);
      if (!t) {
        e.beh = { type: 'hold' };
        break;
      }
      const p = b.brg != null ? destination(t.lat, t.lon, wrap360(t.hdg + b.brg), b.dist ?? 0) : { lat: t.lat, lon: t.lon };
      e.lat = p.lat;
      e.lon = p.lon;
      e.hdg = t.hdg;
      e.spd = t.spd;
      e.alt_m = t.alt_m + (b.dAlt ?? 0);
      e.vs = t.vs;
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ routes

/** Point at a given distance along a polyline: returns lat, lon, next index and heading. */
export function pointAlong(pts, distM) {
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = distanceM(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon);
    if (acc + seg >= distM) {
      const brg = bearingDeg(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon);
      const p = destination(pts[i].lat, pts[i].lon, brg, distM - acc);
      return { ...p, i: i + 1, hdg: brg, lastName: pts[i].name };
    }
    acc += seg;
  }
  const last = pts[pts.length - 1];
  return { lat: last.lat, lon: last.lon, i: pts.length, hdg: 0, lastName: last.name };
}

export function routeLength(pts) {
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) acc += distanceM(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon);
  return acc;
}

/** Distance along a polyline of the point closest to (lat, lon). */
export function projectOnRoute(pts, lat, lon) {
  let best = { d: Infinity, along: 0 };
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = distanceM(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon);
    for (let k = 0; k <= 20; k++) {
      const p = destination(pts[i].lat, pts[i].lon, bearingDeg(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon), (seg * k) / 20);
      const d = distanceM(lat, lon, p.lat, p.lon);
      if (d < best.d) best = { d, along: acc + (seg * k) / 20 };
    }
    acc += seg;
  }
  return best;
}

export { PERIMETER, FENCE_ZONES, round, KT };
