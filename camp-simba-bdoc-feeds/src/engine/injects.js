// Operator injects: discrete events that can be fired at any time from the console,
// plus per-tick PR device logic (CSEL burst cadence, battery, GNSS effects).
import { distanceM, bearingDeg, destination, offsetM, toMgrs, round } from '../geo.js';
import { INSTALLATION as B, SITES, ISOLATED_PERSONNEL, PERIMETER } from '../config.js';
import { spawnUas, spawnProbe } from './storyline.js';
import { compass } from './sensors.js';

const mg = (p) => toMgrs(p.lat, p.lon);

export const INJECTS = [
  // ---------------- base defense
  {
    id: 'uas_incursion',
    group: 'Base defense',
    label: 'UAS incursion (north)',
    description: 'COTS quadcopter approaches from the north and loiters ~900 m from the fence. Runs the full C-UAS detect / classify / RF-defeat chain.',
    params: { from_bearing: 350 },
    run(w, p) {
      spawnUas(w, { fromBrg: Number(p.from_bearing ?? 350), dist: 3900, alt: 110, controllerDist: 2400 });
    },
  },
  {
    id: 'uas_incursion_sea',
    group: 'Base defense',
    label: 'UAS incursion (from sea)',
    description: 'Small UAS launched from a vessel SE of the installation, loiters over the shoreline.',
    run(w) {
      spawnUas(w, { fromBrg: 150, dist: 3600, alt: 90, controllerDist: 3000 });
    },
  },
  {
    id: 'perimeter_probe',
    group: 'Base defense',
    label: 'Perimeter probe (north fence)',
    description: '2x unidentified personnel approach the north fence from 1.3 km, linger ~70 s at the wire (UGS + fence alarms, EO/IR confirm), then withdraw.',
    params: { edge: 1 },
    run(w, p) {
      const e = spawnProbe(w, { edge: Number(p.edge ?? 1) });
      w.say('#simba_bdoc', 'BDOC_BNCO', `GSR-1 picking up 2 pax ${compass(bearingDeg(B.lat, B.lon, e.lat, e.lon))} of the fence, ~1.3km, walking in`);
    },
  },
  {
    id: 'waterside_intrusion',
    group: 'Base defense',
    label: 'Fast skiff toward shoreline',
    description: 'A skiff with no AIS runs at ~18 kt from the bay toward the shoreline fence, enters the waterside exclusion zone, then turns away.',
    run(w) {
      const start = offsetM(B.lat, B.lon, 1600, -3800);
      const turn = offsetM(B.lat, B.lon, 300, -1050);
      const exit = offsetM(B.lat, B.lon, -2200, -3300);
      w.spawn({
        kind: 'vessel',
        domain: 'SEA',
        label: 'FAST SKIFF',
        affiliation: 'UNKNOWN',
        sidc: 'SUSP-----------',
        lat: start.lat,
        lon: start.lon,
        hdg: 330,
        spd: 9,
        accel: 1.5,
        turnRate: 20,
        meta: { ais: false, ship_type: 0, ship_type_text: 'Unknown (no AIS)', length_m: 7, rcs_m2: 2, nav_status: 'UNKNOWN', pob_est: '3-4' },
        beh: { type: 'route', i: 0, pts: [turn, exit], speed: 9.3, onEnd: 'remove', arriveR: 60 },
      });
      w.event({ precedence: 'PRIORITY', category: 'MARITIME', title: 'FAST MOVER - MANDA BAY', text: 'Coastal radar: fast surface contact (~18 kt), no AIS, heading NW toward installation shoreline from Manda Bay. EOIR-3 slewing. KN P31 alerted.', source: 'COASTAL RADAR', lat: start.lat, lon: start.lon });
    },
  },
  {
    id: 'ecp_incident',
    group: 'Base defense',
    label: 'ECP-1 suspicious vehicle',
    description: 'Vehicle refuses secondary inspection at ECP-1, driver departs on foot. ECP-1 closed, cordon established, EOD requested.',
    run(w) {
      w.state.ecp['ECP-1'] = { status: 'CLOSED', lanes_open: 0, posture: 'CLOSED - SUSPICIOUS VEHICLE / 300M CORDON' };
      w.state.installation_status = 'ECP-1 CLOSED - SUSPICIOUS VEHICLE';
      w.event({ precedence: 'IMMEDIATE', category: 'FORCE PROTECTION', title: 'SUSPICIOUS VEHICLE AT ECP-1', text: 'White pickup refused secondary inspection at ECP-1; driver departed on foot W toward Mokowe road. Vehicle left in search pit. ECP-1 CLOSED, 300 m cordon, EOD requested. DEFENDER 4 holding cordon.', source: 'BDOC', lat: SITES.ecp1.lat, lon: SITES.ecp1.lon });
      w.say('#simba_bdoc', 'BDOC_SF_DESK', 'ECP-1 driver bailed on foot, vehicle in the pit. gate closed, cordon 300m, EOD spun up');
      w.state.mass_notification = { last_message: 'ATTENTION: ECP-1 IS CLOSED. AVOID THE WEST GATE AREA. PERSONNEL WITHIN 300 METERS MOVE EAST IMMEDIATELY.', sent_at: new Date(w.now()).toISOString(), zones: ['WEST', 'ECP-1'] };
    },
  },
  {
    id: 'ecp_reopen',
    group: 'Base defense',
    label: 'ECP-1 all clear / reopen',
    description: 'EOD clears the vehicle; ECP-1 reopens at current FPCON posture.',
    run(w) {
      const charlie = w.state.fpcon === 'CHARLIE' || w.state.fpcon === 'DELTA';
      w.state.ecp['ECP-1'] = charlie ? { status: 'RESTRICTED', lanes_open: 1, posture: 'FPCON C - 100% ID + VEHICLE INSPECTION' } : { status: 'OPEN', lanes_open: 2, posture: 'STANDARD' };
      w.event({ precedence: 'PRIORITY', category: 'FORCE PROTECTION', title: 'ECP-1 ALL CLEAR', text: 'EOD render-safe complete: no explosive hazard found. Cordon collapsed. ECP-1 reopened.', source: 'BDOC', lat: SITES.ecp1.lat, lon: SITES.ecp1.lon });
    },
  },
  {
    id: 'tower_down',
    group: 'Base defense',
    label: 'Tower 2 EO/IR fault',
    description: 'EOIR-2 on Tower 2 faults (overtemp). NE sector assessment degraded until reset.',
    run(w) {
      w.state.cameraFaults = { ...(w.state.cameraFaults ?? {}), 'EOIR-2': 'FAULT - GIMBAL OVERTEMP' };
      w.event({ precedence: 'PRIORITY', category: 'SENSOR', title: 'EOIR-2 FAULT', text: 'EOIR-2 (Tower 2, NE) reporting gimbal overtemp fault; video lost. NE sector assessment via GSR-2 only. Tech dispatched.', source: 'BDOC' });
    },
  },
  {
    id: 'tower_restore',
    group: 'Base defense',
    label: 'Tower 2 EO/IR restored',
    run(w) {
      if (w.state.cameraFaults) delete w.state.cameraFaults['EOIR-2'];
      w.event({ precedence: 'ROUTINE', category: 'SENSOR', title: 'EOIR-2 RESTORED', text: 'EOIR-2 power-cycled and back online; video restored.', source: 'BDOC' });
    },
  },

  // ---------------- PR complications
  {
    id: 'gnss_interference_oa',
    group: 'PR complications',
    label: 'GNSS interference in OA',
    description: 'GNSS jamming in the objective area: CSEL/PLB fixes degrade (CEP grows), PEDRO reports GPS degraded.',
    run(w) {
      w.knobs.gnss_jn_incident_db = 28;
      w.event({ precedence: 'IMMEDIATE', category: 'GNSS', title: 'GNSS INTERFERENCE - PR OA', text: 'PEDRO 83 and CSEL ground station report degraded GNSS in the OA (J/N ~28 dB). CSEL position CEP growing; aircraft navigating on INS. Possible hostile jamming.', source: 'PRCC' });
    },
  },
  {
    id: 'gnss_clear',
    group: 'PR complications',
    label: 'Clear GNSS interference',
    run(w) {
      w.knobs.gnss_jn_incident_db = 0;
      w.knobs.gnss_jn_base_db = 0;
      w.event({ precedence: 'ROUTINE', category: 'GNSS', title: 'GNSS NOMINAL', text: 'GNSS interference no longer observed; fixes nominal.', source: 'PRCC' });
    },
  },
  {
    id: 'csel_battery_low',
    group: 'PR complications',
    label: 'CSEL battery low',
    description: 'ISOP-01 CSEL battery drops to 14%; PRCC directs burst interval to 10 min to conserve.',
    run(w) {
      const e = w.get('ISOP-01');
      if (!e?.meta?.csel) return;
      e.meta.csel.battery_pct = 14;
      e.meta.csel.interval_s = 600;
      w.event({ precedence: 'PRIORITY', category: 'PR', title: 'ISOP-01 CSEL BATTERY LOW', text: 'ISOP-01 CSEL reporting 14% battery. PRCC directing burst interval 10 min, voice only on call.', source: 'PRCC', related: ['ISOP-01'] });
    },
  },
  {
    id: 'isop2_deteriorate',
    group: 'PR complications',
    label: 'ISOP-02 deteriorates',
    description: 'ISOP-02 loses consciousness intermittently (suspected hemorrhage past TQ). Raises urgency; slows movement to HLZ.',
    run(w) {
      const e = w.get('ISOP-02');
      const e1 = w.get('ISOP-01');
      if (!e) return;
      e.meta.medical = { category: 'URGENT SURGICAL', injury: 'GSW left thigh, suspected bleed past TQ; intermittent LOC', ambulatory: false, note: 'ISOP-01 applied second TQ' };
      if (e.beh?.type === 'goto') e.beh.speed = 0.3;
      if (e1?.beh?.type === 'goto') e1.beh.speed = 0.3;
      if (e1?.meta?.csel) {
        e1.meta.csel.message = 'ISOP-02 GOING IN AND OUT / 2ND TQ ON / NEED PICKUP NOW';
        e1.meta.csel.last_burst = new Date(w.now()).toISOString();
      }
      w.event({ precedence: 'FLASH', category: 'PR', title: 'ISOP-02 CONDITION DETERIORATING', text: 'CSEL from ISOP-01: "ISOP-02 GOING IN AND OUT / 2ND TQ ON / NEED PICKUP NOW". ISOP-02 upgraded URGENT SURGICAL. Movement to HLZ slowed.', source: 'PRCC', related: ['ISOP-02'] });
    },
  },
  {
    id: 'hostiles_accelerate',
    group: 'PR complications',
    label: 'Hostiles accelerate toward ISOPs',
    description: 'Hostile element picks up pace (~9 km/h) directly toward ISOP-01.',
    run(w) {
      const h = w.get('UNK-GRP-1');
      if (!h) return;
      h.beh = { type: 'goto', targetId: 'ISOP-01', speed: 2.5, arriveR: 150 };
      const e = w.get('ISOP-01');
      const d = e ? Math.round(distanceM(h.lat, h.lon, e.lat, e.lon)) : null;
      w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'HOSTILE ELEMENT ACCELERATING', text: `DAGGER 51: hostile element increased pace to ~9 km/h toward ISOPs${d ? `, now ${d} m` : ''}.`, source: 'DAGGER 51', lat: h.lat, lon: h.lon, related: ['UNK-GRP-1'] });
    },
  },
  {
    id: 'hostiles_split',
    group: 'PR complications',
    label: 'Second hostile element (E flank)',
    description: 'A second 3-4 person element appears east of the HLZ.',
    run(w) {
      const base = w.get('ISOP-01') ?? { lat: B.lat, lon: B.lon };
      const p = offsetM(base.lat, base.lon, 900, -300);
      w.spawn({
        id: 'UNK-GRP-2',
        kind: 'group',
        domain: 'GROUND',
        label: 'ARMED DISMOUNTS',
        affiliation: 'SUSPECT',
        sidc: 'SSGPUCI--------',
        lat: p.lat,
        lon: p.lon,
        scripted: true,
        meta: { count: 4, gmti_seen: true, weapons: 'UNKNOWN' },
        beh: { type: 'goto', targetId: 'ISOP-01', speed: 1.3, arriveR: 350 },
      });
      w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'SECOND MOVER GROUP - EAST FLANK', text: `DAGGER 51 GMTI: 3-4 additional dismount movers ${mg(p)}, ~950 m E of ISOPs, moving W. Assessed SUSPECT.`, source: 'DAGGER 51', lat: p.lat, lon: p.lon });
    },
  },
  {
    id: 'isr_lost_link',
    group: 'PR complications',
    label: 'DAGGER 51 lost link',
    run(w) {
      w.state.isr.link = 'LOST LINK';
      const d = w.get('DAGGER 51');
      if (d) d.status = 'LOST LINK - EXECUTING LL PROFILE';
      w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'DAGGER 51 LOST LINK', text: 'DAGGER 51 lost command link; executing lost-link profile. FMV/GMTI unavailable.', source: 'DAGGER 51' });
    },
  },
  {
    id: 'isr_link_restore',
    group: 'PR complications',
    label: 'DAGGER 51 link restored',
    run(w) {
      w.state.isr.link = 'NOMINAL';
      const d = w.get('DAGGER 51');
      if (d) d.status = 'ON STATION';
      w.event({ precedence: 'PRIORITY', category: 'ISR', title: 'DAGGER 51 LINK RESTORED', text: 'DAGGER 51 command link and FMV restored.', source: 'DAGGER 51' });
    },
  },
  {
    id: 'pedro_wx_hold',
    group: 'PR complications',
    label: 'PEDRO weather hold',
    description: 'PEDRO lead calls weather below minimums at the HLZ and holds at the IP.',
    run(w) {
      const e = w.get('PEDRO 83');
      const ip = w.state.incident?.ip;
      if (!e || !ip) return;
      e.meta.prevBeh = e.beh;
      e.beh = { type: 'orbit', lat: ip.lat, lon: ip.lon, r: 1500, speed: 45, alt: 152, dir: 1 };
      e.status = 'HOLDING - WX';
      w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'PEDRO 83 WEATHER HOLD', text: 'PEDRO 83 reports ceiling/visibility below minimums at HLZ KUDU (heavy rain, < 1500 m). Holding at IP ORYX; fuel allows 25 min hold.', source: 'PEDRO 83' });
    },
  },
  {
    id: 'pedro_wx_resume',
    group: 'PR complications',
    label: 'PEDRO resume after hold',
    run(w) {
      const e = w.get('PEDRO 83');
      if (!e) return;
      if (e.meta.prevBeh) e.beh = e.meta.prevBeh;
      e.meta.prevBeh = null;
      e.status = 'ON APPROACH';
      w.event({ precedence: 'PRIORITY', category: 'PR', title: 'PEDRO 83 RESUMING', text: 'Rain shaft moved W of HLZ; PEDRO 83 resuming ingress from IP ORYX.', source: 'PEDRO 83' });
    },
  },

  // ---------------- environment / comms
  {
    id: 'storm_now',
    group: 'Environment & comms',
    label: 'Thunderstorm over installation',
    description: 'Places a strong convective cell directly over the installation (lightning warning, rain fade, IFR).',
    run(w) {
      w.state.storm = { id: 'CELL-02', lat: B.lat + 0.02, lon: B.lon + 0.05, r_m: 18000, intensity: 0.9, vel_e: -4, vel_n: 0, growth: 0, decay: 0.0004, max: 0.95 };
      w.event({ precedence: 'PRIORITY', category: 'WEATHER', title: 'THUNDERSTORM ON STATION', text: 'Thunderstorm over the airfield: +TSRA, vis < 2000 m, gusts > 35 kt. Lightning warning expected.', source: 'WEATHER FLIGHT' });
    },
  },
  {
    id: 'storm_clear',
    group: 'Environment & comms',
    label: 'Clear convective weather',
    run(w) {
      if (w.state.storm) w.state.storm.decay = 0.01;
      w.event({ precedence: 'ROUTINE', category: 'WEATHER', title: 'CONVECTION DISSIPATING', text: 'Convective cell dissipating; improving to VFR within 20 min.', source: 'WEATHER FLIGHT' });
    },
  },
  {
    id: 'satcom_outage',
    group: 'Environment & comms',
    label: 'SATCOM-1 outage',
    run(w) {
      w.state.satcom.outage = true;
      w.event({ precedence: 'IMMEDIATE', category: 'COMMS', title: 'SATCOM-1 DOWN', text: 'SATCOM-1 (Ku) lost lock. NIPR down; SIPR/voice on SATCOM-2 (X-band). BGAN on standby for PR net backup.', source: 'COMM FOCAL POINT' });
    },
  },
  {
    id: 'satcom_restore',
    group: 'Environment & comms',
    label: 'SATCOM restored',
    run(w) {
      w.state.satcom.outage = false;
      w.state.satcom.rain_fade_db = 0;
      w.event({ precedence: 'ROUTINE', category: 'COMMS', title: 'SATCOM-1 RESTORED', text: 'SATCOM-1 reacquired; all enclaves on primary paths.', source: 'COMM FOCAL POINT' });
    },
  },
  {
    id: 'power_gen_fail',
    group: 'Environment & comms',
    label: 'Generator G2 trips',
    description: 'Prime-power generator G2 trips offline; standby G4 auto-starts after ~40 s. Brief load shed.',
    run(w) {
      w.state.genFault = { gen: 'G2', at: w.now() };
      w.event({ precedence: 'PRIORITY', category: 'UTILITIES', title: 'GENERATOR G2 TRIP', text: 'Power plant G2 tripped (overcurrent). Non-critical loads shed; G4 auto-start initiated. BDOC/JOC, Role 2, and sensors on UPS.', source: 'POWER PLANT' });
    },
  },
];

export function runInject(w, id, params = {}) {
  const inj = INJECTS.find((x) => x.id === id);
  if (!inj) throw new Error(`unknown inject ${id}`);
  inj.run(w, params);
  return { ok: true, id };
}

// ------------------------------------------------------------ PR device cadence

export function tickPrDevices(w, dtScn) {
  const jn = w.knobs.gnss_jn_incident_db ?? 0;
  for (const ip of ISOLATED_PERSONNEL) {
    const e = w.get(ip.isop_id);
    if (!e) continue;
    const c = e.meta.csel;
    if (c?.active) {
      c.battery_pct = Math.max(0, c.battery_pct - dtScn * 0.004);
      c.interval_s ??= 150;
      c.since = (c.since ?? 0) + dtScn;
      const cep = jn > 20 ? 90 + jn * 4 : jn > 10 ? 35 : 12;
      c.cep_m = cep;
      if (c.since >= c.interval_s && !e.meta.aboard) {
        c.since = 0;
        c.last_burst = new Date(w.now()).toISOString();
        const err = destination(e.lat, e.lon, w.rng.range(0, 360), Math.abs(w.rng.gauss(0, cep * 0.6)));
        c.reported = { lat: err.lat, lon: err.lon, ts: c.last_burst };
        c.gps = jn > 20 ? 'DEGRADED (2D)' : 'FIX 3D';
      }
      if (!c.reported) c.reported = { lat: e.lat, lon: e.lon, ts: c.last_burst };
      if (c.battery_pct < 20 && !c.lowWarned) {
        c.lowWarned = true;
      }
    }
  }
}

export { round, mg, PERIMETER };
