// Installation sensor logic: UGS / fence intrusion alarms with assessment lifecycle,
// counter-UAS detect-track-defeat chain, EO/IR slew-to-cue, GSR classification.
import {
  distanceM, bearingDeg, destination, distanceToPolygonEdge, pointInPolygon, wrap360, round, clamp,
} from '../geo.js';
import {
  INSTALLATION as B, PERIMETER, FENCE_ZONES, TOWERS, AIR_SENSORS, WATERSIDE_EXCLUSION_M,
} from '../config.js';
import { weatherAt } from './environment.js';

const UGS_TYPES = ['SEISMIC/ACOUSTIC', 'SEISMIC/PIR', 'SEISMIC/MAGNETIC'];

export function setupSensors(w) {
  const nodes = [];
  PERIMETER.forEach((a, i) => {
    const b = PERIMETER[(i + 1) % PERIMETER.length];
    const zone = FENCE_ZONES.find((z) => z.edge === i);
    [1 / 3, 2 / 3].forEach((t, k) => {
      const mid = { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
      const out = destination(mid.lat, mid.lon, bearingDeg(B.lat, B.lon, mid.lat, mid.lon), 25);
      nodes.push({
        node_id: `UGS-${String(i + 1).padStart(2, '0')}${k ? 'B' : 'A'}`,
        type: UGS_TYPES[(i + k) % 3],
        zone: zone.id,
        zone_name: zone.name,
        lat: out.lat,
        lon: out.lon,
        battery_pct: round(w.rng.range(58, 99), 1),
        rssi_dbm: -Math.round(w.rng.range(62, 88)),
        state: 'SECURE',
        last_alarm: null,
        alarms_24h: w.rng.int(0, 9),
        cooldown: 0,
        fault: false,
      });
    });
  });
  // One node with a realistic standing fault.
  nodes[13].fault = true;
  nodes[13].state = 'FAULT';
  nodes[13].fault_text = 'LOW BATTERY / INTERMITTENT MESH';
  nodes[13].battery_pct = 11.4;

  w.state.ugs = nodes;
  w.state.fence = FENCE_ZONES.map((z) => ({ zone: z.id, name: z.name, state: 'SECURE', last_event: null, cooldown: 0, alarms_24h: w.rng.int(0, 4) }));
  w.state.cameras = TOWERS.map((t) => ({
    camera_id: t.eoir,
    tower: t.id,
    az: (t.sector[0] + 30) % 360,
    el: -2,
    sector: t.sector,
    scanDir: 1,
    task: 'SCAN',
    target: null,
    cue_source: null,
  }));
}

function newAlarm(w, a) {
  const alarm = {
    alarm_id: w.nextId('ALM-', 5100),
    opened_at: new Date(w.now()).toISOString(),
    opened_ms: w.now(),
    state: 'ALARM',
    assessment: null,
    assessed_by: null,
    cleared_at: null,
    camera: null,
    ...a,
  };
  w.state.alarms.push(alarm);
  if (w.state.alarms.length > 300) w.state.alarms.splice(0, w.state.alarms.length - 300);
  return alarm;
}

const KIND_RANGE = { animal: 28, herd: 45, dismount: 38, vehicle: 65, group: 45 };

function truthAssessment(e) {
  if (!e) return null;
  if (e.kind === 'animal') return `NUISANCE - WILDLIFE (${e.meta.species})`;
  if (e.kind === 'herd') return 'NUISANCE - LIVESTOCK / HERDERS';
  if (e.kind === 'vehicle' && e.affiliation === 'FRIEND') return `FRIENDLY - ${e.callsign}`;
  if (e.meta?.probe) return 'CONFIRMED - UNIDENTIFIED PERSONNEL';
  if (e.kind === 'dismount' && e.meta?.local) return 'NUISANCE - LOCAL NATIONALS (NON-THREATENING)';
  if (e.kind === 'vehicle') return 'NUISANCE - CIVILIAN VEHICLE TRAFFIC';
  return 'UNRESOLVED';
}

export function tickSensors(w, dt) {
  const st = w.state;
  const k = w.knobs;
  const wx = weatherAt(w);
  const windFactor = clamp((wx.wind_gust_kt ?? wx.wind_speed_kt) / 25, 0, 2);
  const groundMovers = w.list((e) => ['animal', 'herd', 'dismount', 'vehicle', 'group'].includes(e.kind) && e.domain === 'GROUND');

  // ---------------- UGS
  for (const n of st.ugs) {
    n.cooldown = Math.max(0, n.cooldown - dt);
    n.battery_pct = Math.max(0, n.battery_pct - dt * 0.00002);
    if (n.fault) continue;
    if (n.cooldown > 0) continue;
    let hit = null;
    for (const e of groundMovers) {
      if (e.affiliation === 'FRIEND') continue;
      const d = distanceM(n.lat, n.lon, e.lat, e.lon);
      if (d < (KIND_RANGE[e.kind] ?? 30) && (e.spd > 0.1 || w.rng.chance(0.15))) {
        hit = e;
        break;
      }
    }
    const nuisance = !hit && w.rng.chance((dt * k.nuisance_rate * (0.35 + windFactor * 0.6)) / 3600);
    if (hit || nuisance) {
      n.cooldown = 45;
      n.state = 'ALARM';
      n.last_alarm = new Date(w.now()).toISOString();
      n.alarms_24h += 1;
      const cls = hit
        ? hit.kind === 'vehicle'
          ? 'VEHICLE (SEISMIC/MAG SIGNATURE)'
          : hit.kind === 'animal' && hit.meta.count > 3
            ? 'MULTIPLE FOOTFALL (IRREGULAR CADENCE)'
            : 'FOOTFALL (SEISMIC)'
        : w.rng.pick(['SEISMIC (LOW CONFIDENCE)', 'ACOUSTIC TRANSIENT', 'PIR TRIGGER']);
      const alarm = newAlarm(w, {
        source: 'UGS',
        sensor_id: n.node_id,
        zone: n.zone,
        zone_name: n.zone_name,
        lat: n.lat,
        lon: n.lon,
        classification: cls,
        truth_entity: hit?.id ?? null,
        truth: hit ? truthAssessment(hit) : wx.wind_speed_kt > 18 ? 'NUISANCE - ENVIRONMENTAL (WIND/VEGETATION)' : 'NUISANCE - UNRESOLVED (NO CAUSE OBSERVED)',
      });
      const threat = hit?.meta?.probe;
      w.event({
        precedence: threat ? 'PRIORITY' : 'ROUTINE',
        category: 'PERIMETER',
        title: `UGS ALARM ${n.node_id} (${n.zone_name})`,
        text: `${n.node_id} ${n.type} alarm: ${cls}. ${alarm.alarm_id} opened. Slewing nearest EO/IR for assessment.`,
        source: 'PERIMETER IDS',
        lat: n.lat,
        lon: n.lon,
        related: [alarm.alarm_id],
      });
    }
  }

  // ---------------- fence (climb/cut)
  for (const z of st.fence) {
    z.cooldown = Math.max(0, z.cooldown - dt);
    if (z.cooldown > 0) continue;
    const edge = FENCE_ZONES.find((f) => f.id === z.zone).edge;
    const a = PERIMETER[edge];
    const b = PERIMETER[(edge + 1) % PERIMETER.length];
    let hit = null;
    for (const e of groundMovers) {
      if (e.affiliation === 'FRIEND') continue;
      if (!(e.kind === 'animal' && /BABOON|VERVET/.test(e.meta.species)) && !e.meta?.probe) continue;
      const d = distanceToPolygonEdge(e.lat, e.lon, [a, b]).d;
      if (d < 9) {
        hit = e;
        break;
      }
    }
    const gustNuisance = !hit && (wx.wind_gust_kt ?? 0) > 28 && w.rng.chance((dt * k.nuisance_rate) / 600);
    if (hit || gustNuisance) {
      z.cooldown = 90;
      z.state = 'ALARM';
      z.last_event = new Date(w.now()).toISOString();
      z.alarms_24h += 1;
      const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
      const p = hit ? { lat: hit.lat, lon: hit.lon } : mid;
      const alarm = newAlarm(w, {
        source: 'FENCE',
        sensor_id: `FIDS-${z.zone}`,
        zone: z.zone,
        zone_name: z.name,
        lat: p.lat,
        lon: p.lon,
        classification: hit ? (hit.meta?.probe ? 'FENCE DISTURBANCE - CUT/CLIMB SIGNATURE' : 'FENCE DISTURBANCE - CLIMB SIGNATURE') : 'FENCE DISTURBANCE - HIGH WIND',
        truth_entity: hit?.id ?? null,
        truth: hit ? truthAssessment(hit) : 'NUISANCE - ENVIRONMENTAL (WIND LOADING)',
      });
      w.event({
        precedence: hit?.meta?.probe ? 'IMMEDIATE' : 'ROUTINE',
        category: 'PERIMETER',
        title: `FENCE ALARM ${z.zone} (${z.name})`,
        text: `Fence intrusion detection ${z.zone}: ${alarm.classification}. ${alarm.alarm_id} opened. ${hit?.meta?.probe ? 'DEFENDER 3 dispatched.' : 'Assessing via EO/IR.'}`,
        source: 'PERIMETER IDS',
        lat: p.lat,
        lon: p.lon,
        related: [alarm.alarm_id],
      });
    }
  }

  // ---------------- alarm lifecycle / assessment
  for (const al of st.alarms) {
    if (al.state === 'CLEARED') continue;
    const age = (w.now() - al.opened_ms) / 1000;
    if (al.state === 'ALARM' && age > 8) {
      al.state = 'ASSESSING';
      const cam = nearestCamera(w, al.lat, al.lon);
      al.camera = cam?.camera_id ?? null;
    }
    if (al.state === 'ASSESSING' && age > (al.assessDelay ??= w.rng.range(35, 80))) {
      const ent = al.truth_entity ? w.get(al.truth_entity) : null;
      if (ent?.meta?.probe) {
        if (al.state !== 'CONFIRMED') {
          al.state = 'CONFIRMED';
          al.assessment = al.truth;
          al.assessed_by = 'BDOC (EO/IR)';
        }
      } else {
        al.state = 'CLEARED';
        al.assessment = al.truth;
        al.assessed_by = al.camera ? `BDOC (${al.camera})` : 'BDOC';
        al.cleared_at = new Date(w.now()).toISOString();
      }
    }
    if (al.state === 'CONFIRMED') {
      const ent = al.truth_entity ? w.get(al.truth_entity) : null;
      if (!ent || distanceToPolygonEdge(ent.lat, ent.lon, PERIMETER).d > 400) {
        al.state = 'CLEARED';
        al.assessment = `${al.truth}; DEPARTED AREA`;
        al.cleared_at = new Date(w.now()).toISOString();
      }
    }
  }
  for (const n of st.ugs) {
    if (n.state === 'ALARM' && n.cooldown < 25) n.state = 'SECURE';
  }
  for (const z of st.fence) {
    if (z.state === 'ALARM' && z.cooldown < 45) z.state = 'SECURE';
  }

  tickCuas(w, dt);
  tickCameras(w, dt);
}

export function nearestCamera(w, lat, lon) {
  let best = null;
  let bd = Infinity;
  for (const c of w.state.cameras) {
    const t = TOWERS.find((x) => x.id === c.tower);
    const d = distanceM(t.lat, t.lon, lat, lon);
    if (d < bd) {
      bd = d;
      best = c;
    }
  }
  return best;
}

function inSector(az, [a, b]) {
  const x = wrap360(az - a);
  const span = wrap360(b - a);
  return x <= span;
}

// ------------------------------------------------------------ EO/IR

function tickCameras(w, dt) {
  const st = w.state;
  const activeAlarms = st.alarms.filter((a) => a.state === 'ALARM' || a.state === 'ASSESSING' || a.state === 'CONFIRMED');
  const uas = w.list((e) => e.kind === 'uas' && e.meta.cuas_state && e.meta.cuas_state !== 'LOST');
  const excl = w.list((e) => e.domain === 'SEA' && e.meta.in_exclusion);
  for (const cam of st.cameras) {
    const t = TOWERS.find((x) => x.id === cam.tower);
    let target = null;
    let source = null;
    // priority: UAS > confirmed alarms > alarms > exclusion vessels
    for (const u of uas) {
      if (distanceM(t.lat, t.lon, u.lat, u.lon) < 4500) {
        target = { lat: u.lat, lon: u.lon, alt_m: u.alt_m, id: u.meta.track_no ?? u.id, cls: 'UAS' };
        source = 'C-UAS';
        break;
      }
    }
    if (!target) {
      const al = activeAlarms
        .filter((a) => a.camera === cam.camera_id)
        .sort((a, b) => (b.state === 'CONFIRMED') - (a.state === 'CONFIRMED'))[0];
      if (al) {
        const ent = al.truth_entity ? w.get(al.truth_entity) : null;
        target = { lat: ent?.lat ?? al.lat, lon: ent?.lon ?? al.lon, alt_m: 0, id: al.alarm_id, cls: al.state === 'CONFIRMED' || al.state === 'CLEARED' ? al.assessment : 'ASSESSING', entity: ent };
        source = al.source === 'UGS' ? 'UGS' : 'FIDS';
      }
    }
    if (!target) {
      for (const v of excl) {
        if (distanceM(t.lat, t.lon, v.lat, v.lon) < 5000 && inSector(bearingDeg(t.lat, t.lon, v.lat, v.lon), cam.sector)) {
          target = { lat: v.lat, lon: v.lon, alt_m: 0, id: v.meta.track_no ?? v.id, cls: v.label, entity: v };
          source = 'COASTAL RADAR';
          break;
        }
      }
    }
    if (target) {
      const brg = bearingDeg(t.lat, t.lon, target.lat, target.lon);
      const rng = distanceM(t.lat, t.lon, target.lat, target.lon);
      cam.az = brg;
      cam.el = round((Math.atan2((target.alt_m ?? 0) - 18, rng) * 180) / Math.PI, 2);
      cam.task = cam.target?.id === target.id ? 'TRACK' : 'CUED';
      cam.target = { ...target, range_m: Math.round(rng) };
      cam.cue_source = source;
    } else {
      cam.task = 'SCAN';
      cam.target = null;
      cam.cue_source = null;
      cam.el = -1.5;
      const [a, b] = cam.sector;
      const span = wrap360(b - a);
      let rel = wrap360(cam.az - a);
      if (rel > span) rel = cam.scanDir > 0 ? 0 : span;
      rel += cam.scanDir * 2.5 * dt;
      if (rel >= span) {
        rel = span;
        cam.scanDir = -1;
      } else if (rel <= 0) {
        rel = 0;
        cam.scanDir = 1;
      }
      cam.az = wrap360(a + rel);
    }
  }
}

// ------------------------------------------------------------ C-UAS

function tickCuas(w, dt) {
  const radar = AIR_SENSORS.cuas_radar;
  for (const u of w.list((e) => e.kind === 'uas')) {
    const m = u.meta;
    const d = distanceM(radar.lat, radar.lon, u.lat, u.lon);
    m.range_m = Math.round(d);
    m.state_age = (m.state_age ?? 0) + dt;
    if (!m.cuas_state && d < radar.range_m) {
      m.cuas_state = 'DETECTED';
      m.state_age = 0;
      m.track_no = w.nextId('U', 7001);
      w.event({
        precedence: 'IMMEDIATE',
        category: 'C-UAS',
        title: `UAS DETECTION ${m.track_no}`,
        text: `C-UAS radar detection ${m.track_no}: small UAS, ${Math.round(d)} m ${compass(bearingDeg(B.lat, B.lon, u.lat, u.lon))} of installation, ${Math.round(u.alt_m)} m AGL, ${round(u.spd * 1.94384, 0)} kt. RF detector correlating.`,
        source: 'C-UAS',
        lat: u.lat,
        lon: u.lon,
        related: [m.track_no],
      });
      w.say('#simba_bdoc', 'BDOC_CUAS_OP', `${m.track_no} new track, ${Math.round(d)}m ${compass(bearingDeg(B.lat, B.lon, u.lat, u.lon))}, slewing EO/IR`);
    } else if (m.cuas_state === 'DETECTED' && m.state_age > 18 && d < AIR_SENSORS.cuas_rf.range_m) {
      m.cuas_state = 'TRACKING';
      m.state_age = 0;
      m.rf = {
        band: m.rf_band ?? '2.4 GHz / 5.8 GHz',
        protocol: m.rf_protocol ?? 'COTS QUADCOPTER C2 LINK (FHSS)',
        df_bearing_deg: Math.round(bearingDeg(B.lat, B.lon, u.lat, u.lon)),
        controller_est: m.controller ? { lat: round(m.controller.lat, 5), lon: round(m.controller.lon, 5), cep_m: 150 } : null,
      };
      w.event({
        precedence: 'IMMEDIATE',
        category: 'C-UAS',
        title: `UAS ${m.track_no} CLASSIFIED - GROUP 1 COTS QUADCOPTER`,
        text: `RF detector correlates ${m.track_no}: ${m.rf.protocol}, ${m.rf.band}. EO/IR PID: commercial quadcopter, no payload observed. ${m.controller ? 'Probable controller position derived (CEP 150 m).' : ''} Installation CDR notified; requesting defeat authority.`,
        source: 'C-UAS',
        lat: u.lat,
        lon: u.lon,
        related: [m.track_no],
      });
      w.say('#simba_bdoc', 'BDOC_CUAS_OP', `${m.track_no} PID COTS quad. RF ${m.rf.band}. Req weapons free RF defeat`);
    } else if (m.cuas_state === 'TRACKING' && m.state_age > (m.defeat_after ?? 40)) {
      m.cuas_state = 'ENGAGED';
      m.state_age = 0;
      w.state.cuas.posture = 'WEAPONS FREE (RF DEFEAT ONLY)';
      w.state.cuas.engagements.push({ track: m.track_no, ts: new Date(w.now()).toISOString(), effector: AIR_SENSORS.cuas_effector.id, method: 'RF DEFEAT', result: 'PENDING' });
      w.event({ precedence: 'IMMEDIATE', category: 'C-UAS', title: `UAS ${m.track_no} ENGAGED - RF DEFEAT`, text: `Installation CDR authorized RF defeat. ${AIR_SENSORS.cuas_effector.id} engaging ${m.track_no}.`, source: 'C-UAS', lat: u.lat, lon: u.lon, related: [m.track_no] });
    } else if (m.cuas_state === 'ENGAGED' && m.state_age > 12 && !m.rth) {
      m.rth = true;
      const home = m.controller ?? destination(u.lat, u.lon, bearingDeg(B.lat, B.lon, u.lat, u.lon), 3000);
      u.beh = { type: 'goto', lat: home.lat, lon: home.lon, speed: 12, alt: 60, arriveR: 30, then: { type: 'hold', alt: 0 } };
      const eng = w.state.cuas.engagements.find((x) => x.track === m.track_no);
      if (eng) eng.result = 'LINK DENIED - UAS RETURN-TO-HOME';
      w.event({ precedence: 'PRIORITY', category: 'C-UAS', title: `UAS ${m.track_no} DEFEATED - RETURN TO HOME`, text: `${m.track_no} lost C2 link and initiated return-to-home, bearing ${Math.round(bearingDeg(B.lat, B.lon, home.lat, home.lon))}°. Tracking to landing point for follow-on.`, source: 'C-UAS', lat: u.lat, lon: u.lon, related: [m.track_no] });
    } else if (m.rth && (d > radar.range_m || u.alt_m < 3)) {
      m.cuas_state = 'LOST';
      w.event({ precedence: 'ROUTINE', category: 'C-UAS', title: `UAS ${m.track_no} TRACK DROPPED`, text: `${m.track_no} ${u.alt_m < 3 ? 'landed' : 'exited coverage'} vic ${round(u.lat, 4)}, ${round(u.lon, 4)}. Landing point passed to partner police for follow-up. C-UAS returned to WEAPONS HOLD.`, source: 'C-UAS', lat: u.lat, lon: u.lon, related: [m.track_no] });
      w.state.cuas.posture = 'WEAPONS HOLD';
      u.removeMe = true;
    }
  }
}

export function compass(brg) {
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return pts[Math.round(wrap360(brg) / 22.5) % 16];
}

// ------------------------------------------------------------ maritime exclusion

export function tickMaritimeSecurity(w) {
  const shore = PERIMETER.slice(4, 8);
  for (const v of w.list((e) => e.domain === 'SEA')) {
    const d = distanceToPolygonEdge(v.lat, v.lon, shore).d;
    v.meta.dist_to_shore_fence_m = Math.round(d);
    const limit = v.meta.in_exclusion ? WATERSIDE_EXCLUSION_M + 60 : WATERSIDE_EXCLUSION_M;
    const inside = d < limit && !pointInPolygon(v.lat, v.lon, PERIMETER);
    if (inside && !v.meta.in_exclusion && v.affiliation !== 'FRIEND') {
      v.meta.in_exclusion = true;
      w.event({
        precedence: 'PRIORITY',
        category: 'MARITIME',
        title: 'WATERSIDE EXCLUSION ZONE ENTRY',
        text: `${v.label}${v.callsign ? ` ${v.callsign}` : ''} (${v.meta.ais ? `AIS ${v.meta.mmsi}` : 'NO AIS'}) entered waterside exclusion zone, ${Math.round(d)} m from shoreline fence, ${round(v.spd * 1.94384, 1)} kt. EOIR-3 assessing. KN P31 notified.`,
        source: 'COASTAL RADAR',
        lat: v.lat,
        lon: v.lon,
      });
    } else if (!inside && v.meta.in_exclusion) {
      v.meta.in_exclusion = false;
      w.event({ precedence: 'ROUTINE', category: 'MARITIME', title: 'WATERSIDE EXCLUSION ZONE EXIT', text: `${v.label}${v.callsign ? ` ${v.callsign}` : ''} departed waterside exclusion zone. Assessed non-threatening (fishing activity).`, source: 'COASTAL RADAR', lat: v.lat, lon: v.lon });
    }
  }
}
