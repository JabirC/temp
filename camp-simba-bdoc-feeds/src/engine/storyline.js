// Operational sequence: NOMAD 21 complex attack -> DUSTWUN -> personnel recovery.
// Phases map to the five PR execution tasks (REPORT, LOCATE, SUPPORT, RECOVER, REINTEGRATE).
import {
  distanceM, bearingDeg, destination, offsetM, toMgrs, round, FT, KT, dtg,
} from '../geo.js';
import {
  INSTALLATION as B, ROUTE_MSR_TUSKER, DEFAULT_INCIDENT_POINT, INCIDENT_GEOMETRY as G, ISOLATED_PERSONNEL,
  SITES, UNITS, PERIMETER,
} from '../config.js';
import { pointAlong, projectOnRoute } from './world.js';
import { compass } from './sensors.js';
import { weatherAt, advanceStorm } from './environment.js';

const HELO_CRUISE = 140 * KT;
const HELO_LOW_ALT = 500 * FT;
const MQ9_SPEED = 85;

// ------------------------------------------------------------ helpers

const mg = (p) => toMgrs(p.lat, p.lon);
const at = (p, off) => offsetM(p.lat, p.lon, off.e, off.n);
const hhmmL = (w, plusMin = 0) => {
  const d = new Date(w.now() + plusMin * 60000 + 3 * 3600e3);
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}L`;
};
const hhmmZ = (w, plusMin = 0) => {
  const d = new Date(w.now() + plusMin * 60000);
  return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
};

function pr(w) {
  return w.state.pr;
}

function prLog(w, text) {
  const p = pr(w);
  if (!p) return;
  p.timeline.push({ ts: new Date(w.now()).toISOString(), dtg: dtg(w.nowDate()), text });
}

function setPrTask(w, task) {
  const p = pr(w);
  if (!p) return;
  p.pr_task = task;
  p.task_history.push({ task, ts: new Date(w.now()).toISOString() });
}

function isop(w, idx) {
  return w.get(ISOLATED_PERSONNEL[idx].isop_id);
}

function hostile(w) {
  return w.get('UNK-GRP-1');
}

function ap(w) {
  return w.state.incident?.ap ?? DEFAULT_INCIDENT_POINT;
}

function geom(w) {
  const p = ap(w);
  return {
    ap: p,
    lkp: at(p, G.isopLastKnownPli),
    hide: at(p, G.isopHide),
    hlz: at(p, G.hlz),
    hostileContact: at(p, G.hostileContact),
    hostileRally: at(p, G.hostileRally),
    sarsat1: at(p, G.sarsatFirstFix),
    casevacLz: at(p, { e: 60, n: -480 }),
    ip: w.state.incident?.ip ?? destination(p.lat, p.lon, bearingDeg(p.lat, p.lon, B.lat, B.lon) + G.ip.brg_from_base_offset, G.ip.dist_before_m),
  };
}

function nomadVehicles(w) {
  return UNITS.nomad21.vehicles.map((v) => w.get(v.id)).filter(Boolean);
}

function spawnNomad(w, leadAlongM) {
  const cpCallback = (ww, e, tgt) => {
    if (e.id !== 'NOMAD 21A' || !tgt.name || tgt.name.startsWith('SP')) return;
    ww.say('#simba_joc', 'JOC_RTO', `[TACSAT 2] NOMAD 21: ${tgt.name} time now, ${ww.state.accountability.nomad21.accounted} pax 3 veh, no change, continuing mission`);
    ww.event({ precedence: 'ROUTINE', category: 'PATROL', title: `NOMAD 21 ${tgt.name}`, text: `NOMAD 21 passed ${tgt.name} (${mg(tgt)}). 3 VEH / 12 PAX. No change.`, source: 'NOMAD 21', lat: tgt.lat, lon: tgt.lon });
  };
  UNITS.nomad21.vehicles.forEach((v, i) => {
    const p = pointAlong(ROUTE_MSR_TUSKER, Math.max(0, leadAlongM - i * 110));
    w.spawn({
      id: v.id,
      kind: 'vehicle',
      domain: 'GROUND',
      callsign: v.id,
      affiliation: 'FRIEND',
      sidc: UNITS.nomad21.sidc,
      lat: p.lat,
      lon: p.lon,
      hdg: p.hdg,
      spd: 11,
      scripted: true,
      status: 'MOVING',
      lastWaypoint: p.lastName,
      meta: { platform: v.platform, pax: v.pax, role: v.role, unit: 'NOMAD 21', pli: true, fuel_pct: 81 - i * 2, comms: 'UP' },
      beh: { type: 'route', i: p.i, pts: ROUTE_MSR_TUSKER, speed: 11, onEnd: 'hold', arriveR: 25, onWaypoint: cpCallback },
    });
  });
}

function setStorm(w, opts) {
  w.state.storm = {
    id: 'CELL-01',
    r_m: 24000,
    intensity: 0.2,
    vel_e: -5.5,
    vel_n: 1.2,
    growth: 0,
    decay: 0,
    max: 0.95,
    ...w.state.storm,
    ...opts,
  };
}

function heloLaunch(w, id, pts, finalTag) {
  const e = w.get(id);
  e.status = 'AIRBORNE';
  e.beh = { type: 'route', i: 0, pts, speed: HELO_CRUISE, alt: HELO_LOW_ALT, climb: 6, onEnd: 'hold', tag: finalTag, arriveR: 120 };
}

function heloOrbit(w, id, center, r = 1500) {
  const e = w.get(id);
  e.beh = { type: 'orbit', lat: center.lat, lon: center.lon, r, speed: 45, alt: HELO_LOW_ALT, dir: id === 'PEDRO 84' ? -1 : 1 };
  e.status = 'HOLDING';
}

function heloLand(w, id, p, tag) {
  const e = w.get(id);
  e.status = 'ON APPROACH';
  e.beh = { type: 'goto', lat: p.lat, lon: p.lon, speed: HELO_CRUISE, slowWithin: 1500, minSpeed: 2, alt: 0, climb: 5, arriveR: 25, tag, snap: true };
}

function isopsFollow(w, heloId) {
  [0, 1].forEach((i) => {
    const e = isop(w, i);
    if (!e) return;
    e.beh = { type: 'follow', id: heloId, brg: 0, dist: 0 };
    e.meta.aboard = heloId;
  });
}

function isrObs(w, text) {
  w.state.isr.observations.push({ ts: new Date(w.now()).toISOString(), text });
  if (w.state.isr.observations.length > 60) w.state.isr.observations.shift();
}

function nineLine(p) {
  return {
    line1_location: mg(p),
    line2_freq_callsign: 'TACSAT 2 / NOMAD 21',
    line3_patients_by_precedence: 'A-1 (URGENT), B-2 (PRIORITY)',
    line4_special_equipment: 'A - NONE',
    line5_patients_by_type: 'L-1, A-2',
    line6_security: 'E - ENEMY TROOPS IN AREA, ARMED ESCORT REQUIRED',
    line7_marking: 'C - SMOKE (GREEN)',
    line8_nationality_status: 'A-3 (US MILITARY)',
    line9_terrain_obstacles: 'DENSE BUSH BOTH SIDES OF ROAD, OPEN ROAD SURFACE 400M S OF POI, NO WIRES',
  };
}

// ------------------------------------------------------------ PR incident object

function openIncident(w) {
  const g = geom(w);
  const year = String(w.nowDate().getUTCFullYear()).slice(2);
  w.state.pr = {
    incident_id: `PR-SMB-${year}-${String(w.rng.int(4, 19)).padStart(4, '0')}`,
    opened_at: new Date(w.now()).toISOString(),
    status: 'ACTIVE',
    pr_task: 'REPORT',
    task_history: [{ task: 'REPORT', ts: new Date(w.now()).toISOString() }],
    duty_status: 'DUSTWUN',
    isolating_event: {
      type: 'COMPLEX ATTACK (IED + SAF) ON MOUNTED PATROL',
      unit: 'NOMAD 21',
      dtg: w.state.incident?.dtg,
      location: { lat: round(g.ap.lat, 6), lon: round(g.ap.lon, 6), mgrs: mg(g.ap) },
      route: 'MSR TUSKER (LAMU-KIUNGA ROAD)',
    },
    coordination: {
      jprc_notified: null,
      prcc_activated: null,
      isoprep_retrieved: null,
      sarsat_mcc_notified: null,
      authentication: 'PENDING',
      recovery_coa: null,
      launch_authority: null,
    },
    objective_area: {
      last_known_position: { lat: round(g.lkp.lat, 6), lon: round(g.lkp.lon, 6), mgrs: mg(g.lkp), source: 'DISMOUNT PLI (LAST REPORT)' },
      hlz: null,
      ip: null,
      casevac_lz: null,
    },
    recovery_force: [],
    timeline: [],
  };
}

// ------------------------------------------------------------ phases

export const PHASES = [
  // ================================================================== 0
  {
    id: 'STEADY_STATE',
    name: 'Steady state',
    summary: 'Routine operations. NOMAD 21 conducting route reconnaissance north on MSR TUSKER toward the Boni forest. DAGGER 51 on station over NAI 4. Civil air and maritime traffic normal. FPCON BRAVO.',
    dwell: 200,
    watch: [
      'blue_force: NOMAD 21A/B/C moving north on MSR TUSKER, CP reports in comms (#simba_joc)',
      'isr: DAGGER 51 orbiting NAI 4 at FL180, tasking "PLANNED NAI 4"',
      'air_surveillance / maritime: normal LAU arrivals, overflights, dhows, cargo inbound to Lamu port',
      'perimeter_ids / ground_surveillance_radar: wildlife nuisance alarms assessed and cleared',
      'weather: convective cell appears ENE of the airfield (convection[])',
    ],
    enter(w) {
      const along = projectOnRoute(ROUTE_MSR_TUSKER, DEFAULT_INCIDENT_POINT.lat, DEFAULT_INCIDENT_POINT.lon).along;
      spawnNomad(w, along - 2300);
      seedHistory(w, along - 2300);
    },
    beats: [
      {
        id: 'p0_isr_routine',
        at: 25,
        do(w) {
          isrObs(w, 'NAI 4: 2x PAX working shamba IVO BASUBA, no weapons observed. Road surface clear.');
          w.say('#isr_dagger51', 'D51_SO', 'nai 4 continuing, 2x pax farming ivo basuba, nsta');
        },
      },
      {
        id: 'p0_wx_outlook',
        at: 70,
        do(w) {
          const g = geom(w);
          void g;
          const c = offsetM(B.lat, B.lon, 24000, 26000);
          setStorm(w, { lat: c.lat, lon: c.lon, r_m: 26000, intensity: 0.18, growth: 0.00045, vel_e: -6.8, vel_n: -4.2 });
          w.event({ precedence: 'ROUTINE', category: 'WEATHER', title: 'CONVECTIVE DEVELOPMENT OFFSHORE', text: `Meteosat IODC shows convective development ~${Math.round(distanceM(B.lat, B.lon, c.lat, c.lon) / 1852)} NM ${compass(bearingDeg(B.lat, B.lon, c.lat, c.lon))} of the airfield, cloud tops cooling, moving WSW ~15 kt. Isolated TSRA possible over Boni and the Lamu archipelago after ${hhmmL(w, 20)}.`, source: 'WEATHER FLIGHT' });
          w.say('#simba_joc', 'JOC_WX', `fyi cells building offshore ${compass(bearingDeg(B.lat, B.lon, c.lat, c.lon))}, moving WSW ~15 kt. could see TS over boni and the field within the hour`);
        },
      },
      {
        id: 'p0_s2_note',
        at: 140,
        do(w) {
          w.say('#simba_joc', 'JOC_S2', 'reminder: CP6-CP8 on MSR TUSKER had 2x IED finds last 30 days. NOMAD 21 entering that stretch now');
        },
      },
    ],
    settle(w) {
      const along = projectOnRoute(ROUTE_MSR_TUSKER, DEFAULT_INCIDENT_POINT.lat, DEFAULT_INCIDENT_POINT.lon).along;
      nomadVehicles(w).forEach((e, i) => {
        const p = pointAlong(ROUTE_MSR_TUSKER, along - i * 110);
        e.lat = p.lat;
        e.lon = p.lon;
        e.hdg = p.hdg;
      });
    },
  },

  // ================================================================== 1
  {
    id: 'CONTACT',
    name: 'Contact: IED + SAF on NOMAD 21',
    summary: 'NOMAD 21 lead vehicle struck by IED followed by small-arms fire from the north. Troops in contact; 3 WIA. DAGGER 51 retasked; PEDRO alert posture elevated; QRF to REDCON-2.',
    pr_task: null,
    dwell: 150,
    watch: [
      'events: FLASH TIC, then 9-line MEDEVAC (data.nine_line)',
      'blue_force: NOMAD 21A status "DISABLED - MOBILITY KILL", 21B/C halted; two dismount PLIs appear (NOMAD 21C-D1/D2)',
      'isr: DAGGER 51 tasking changes to TIC SUPPORT and it leaves NAI 4 for the contact grid',
      'base_status: PR alert ALERT 30 -> ALERT 15; QRF REDCON-3 -> REDCON-2',
    ],
    enter(w) {
      const lead = w.get('NOMAD 21A');
      const p = lead ? { lat: lead.lat, lon: lead.lon } : DEFAULT_INCIDENT_POINT;
      w.state.incident = { ap: p, dtg: dtg(w.nowDate()), ts: new Date(w.now()).toISOString() };
      const g = geom(w);
      w.state.incident.ip = g.ip;
      nomadVehicles(w).forEach((e) => {
        e.beh = { type: 'hold' };
        e.spd = 0;
        e.status = e.id === 'NOMAD 21A' ? 'DISABLED - MOBILITY KILL' : 'HALTED - IN CONTACT';
      });
      lead && (lead.meta.damage = 'IED STRIKE - FRONT AXLE / ENGINE COMPARTMENT, SMOKE');
      // Dismount team from 21C (the two soldiers who will become isolated)
      const trail = w.get('NOMAD 21C') ?? lead;
      ISOLATED_PERSONNEL.forEach((ip, i) => {
        w.spawn({
          id: ip.isop_id,
          kind: 'dismount',
          domain: 'GROUND',
          callsign: `NOMAD 21C-D${i + 1}`,
          affiliation: 'FRIEND',
          sidc: 'SFGPUCI----A---',
          lat: trail.lat,
          lon: trail.lon,
          scripted: true,
          status: 'DISMOUNTED',
          meta: { pax: 1, unit: 'NOMAD 21', pli: true, roster: ip.battle_roster, isop: true },
          beh: { type: 'goto', ...destination(trail.lat, trail.lon, 300 + i * 8, 70), speed: 2.2 },
        });
      });
      w.spawn({
        id: 'UNK-GRP-1',
        kind: 'group',
        domain: 'GROUND',
        label: 'ARMED DISMOUNTS',
        affiliation: 'HOSTILE',
        sidc: 'SHGPUCI--------',
        ...g.hostileContact,
        scripted: true,
        meta: { count: 8, weapons: 'AK-PATTERN RIFLES, PKM, RPG (reported)', reported: { source: 'NOMAD 21 (SPOTREP)', ts: new Date(w.now()).toISOString(), ...g.hostileContact }, gmti_seen: false },
        beh: { type: 'hold' },
      });
      w.state.accountability.nomad21 = { assigned: 12, accounted: 12 };
    },
    beats: [
      {
        id: 'p1_tic',
        at: 0,
        do(w) {
          const g = geom(w);
          w.event({ precedence: 'FLASH', category: 'TIC', title: 'TIC - NOMAD 21 IED STRIKE / SAF', text: `NOMAD 21 reports IED strike on lead vehicle NOMAD 21A vic ${mg(g.ap)} followed by SAF from N/NE. Casualties unknown. NOMAD 21 returning fire, establishing security.`, source: 'NOMAD 21 (TACSAT 2)', lat: g.ap.lat, lon: g.ap.lon, related: ['NOMAD 21'] });
          w.say('#simba_joc', 'JOC_RTO', `[TACSAT 2] NOMAD 21: CONTACT CONTACT, IED on 21A, taking SAF from the north, grid ${mg(g.ap)}, wait out`);
        },
      },
      {
        id: 'p1_battle_drill',
        at: 10,
        do(w) {
          const g = geom(w);
          w.say('#simba_joc', 'JOC_BC', `ALL STATIONS: TIC NOMAD 21 grid ${mg(g.ap)}. executing TIC battle drill. D51 retask to NOMAD 21. PEDRO go ALERT 15. LION 6 to REDCON-2`);
          w.say('#simba_bdoc', 'BDOC_BWO', 'copy TIC NOMAD 21. BDOC tracking, standing by for FPCON guidance');
          w.event({ precedence: 'IMMEDIATE', category: 'C2', title: 'JOC TIC BATTLE DRILL INITIATED', text: 'JOC initiated TIC battle drill for NOMAD 21. Installation CDR notified. ISR retask, PR alert posture and QRF readiness directed.', source: 'JOC' });
        },
      },
      {
        id: 'p1_isr_retask',
        at: 18,
        do(w) {
          const g = geom(w);
          const d = w.get('DAGGER 51');
          const dist = distanceM(d.lat, d.lon, g.ap.lat, g.ap.lon);
          d.beh = { type: 'goto', lat: g.ap.lat, lon: g.ap.lon, speed: MQ9_SPEED, alt: 15000 * FT, climb: 5, arriveR: 3500, tag: 'd51_on_station', then: { type: 'orbit', lat: g.ap.lat, lon: g.ap.lon, r: 3500, speed: 75, alt: 15000 * FT, dir: 1 } };
          d.status = 'RETASKED';
          w.state.isr.tasking = 'TIC SUPPORT - NOMAD 21';
          w.state.isr.spi_target = 'AP';
          w.event({ precedence: 'PRIORITY', category: 'ISR', title: 'DAGGER 51 RETASKED TO NOMAD 21', text: `DAGGER 51 retasked from NAI 4 to NOMAD 21 TIC. ${round(dist / 1852, 1)} NM, ETA ${Math.max(1, Math.round(dist / MQ9_SPEED / 60))} min. Descending FL150.`, source: 'JOC ISR' });
          w.say('#isr_dagger51', 'JOC_ISR_MGR', `D51 break off NAI 4, proceed direct NOMAD 21 grid ${mg(g.ap)}, TIC. descend FL150 for FMV quality`);
          w.say('#isr_dagger51', 'D51_MC', `D51 copies, off NAI 4 direct, ETA ${Math.max(1, Math.round(dist / MQ9_SPEED / 60))} min`);
        },
      },
      {
        id: 'p1_pedro_alert15',
        at: 25,
        do(w) {
          w.state.pr_alert.posture = 'ALERT 15';
          ['PEDRO 83', 'PEDRO 84'].forEach((id) => (w.get(id).status = 'ALERT 15'));
          w.event({ precedence: 'PRIORITY', category: 'PR', title: 'PEDRO 83/84 ALERT 15', text: 'PR alert posture elevated from ALERT 30 to ALERT 15. Crews to aircraft, preflight in progress.', source: 'PRCC' });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO 83/84 stepping to ALERT 15, crews at the jets');
        },
      },
      {
        id: 'p1_nine_line',
        at: 42,
        do(w) {
          const g = geom(w);
          const nl = nineLine(g.casevacLz);
          w.event({ precedence: 'IMMEDIATE', category: 'MEDEVAC', title: '9-LINE MEDEVAC REQUEST - NOMAD 21', text: `L1 ${nl.line1_location} / L2 ${nl.line2_freq_callsign} / L3 ${nl.line3_patients_by_precedence} / L4 A / L5 ${nl.line5_patients_by_type} / L6 E / L7 C / L8 A-3 / L9 dense bush, road surface usable.`, source: 'NOMAD 21 (TACSAT 2)', lat: g.casevacLz.lat, lon: g.casevacLz.lon, data: { nine_line: nl } });
          w.say('#simba_joc', 'JOC_RTO', `[TACSAT 2] NOMAD 21: 9-line follows. L1 ${nl.line1_location} L2 TACSAT2 NOMAD21 L3 A1 B2 L4 A L5 L1 A2 L6 E L7 C L8 A3 L9 road surface S of POI`);
          w.state.medical.incoming.push({ source: 'NOMAD 21', count: 3, precedence: 'A-1, B-2', status: 'AWAITING EVACUATION' });
        },
      },
      {
        id: 'p1_qrf',
        at: 55,
        do(w) {
          w.state.qrf.redcon = 2;
          ['LION 11', 'LION 12', 'LION 13'].forEach((id) => (w.get(id).status = 'REDCON-2'));
          w.event({ precedence: 'PRIORITY', category: 'QRF', title: 'LION 6 (QRF) REDCON-2', text: 'QRF LION 6 at REDCON-2: crews at vehicles, weapons mounted, radio checks complete. 3 VEH / 10 PAX incl. wrecker.', source: 'BDOC' });
        },
      },
      {
        id: 'p1_s2',
        at: 75,
        do(w) {
          w.say('#simba_joc', 'JOC_S2', 'pattern consistent with VEO complex attack on Lamu-Kiunga road: command-wire IED + 6-10 dismounts w/ PKM. expect follow-on IED on egress and possible exploitation of any isolated personnel');
        },
      },
      {
        id: 'p1_break_contact',
        at: 95,
        do(w) {
          const g = geom(w);
          const h = hostile(w);
          h.beh = { type: 'goto', ...g.hostileRally, speed: 2.1, arriveR: 40 };
          w.event({ precedence: 'IMMEDIATE', category: 'TIC', title: 'NOMAD 21 - ENEMY BREAKING CONTACT', text: `NOMAD 21 reports SAF decreasing; est. 8x enemy withdrawing NW into bush. 3x WIA (1 URGENT - blast injury, 2 PRIORITY). 21A mobility kill. Dismount team from 21C pushed W of road to suppress.`, source: 'NOMAD 21 (TACSAT 2)', lat: g.ap.lat, lon: g.ap.lon });
          w.say('#simba_joc', 'JOC_RTO', '[TACSAT 2] NOMAD 21: SAF tapering off, est 8 enemy, EKIA unk, enemy moving NW. 3x WIA, 1 urgent. 21A is a mobility kill. sent dismount team W side to suppress');
          [0, 1].forEach((i) => {
            const e = isop(w, i);
            if (e) e.beh = { type: 'goto', ...offsetM(geom(w).lkp.lat, geom(w).lkp.lon, i * 6, i * 4), speed: 2.4 };
          });
        },
      },
      {
        id: 'p1_lace',
        at: 130,
        do(w) {
          w.say('#simba_joc', 'JOC_RTO', '[TACSAT 2] NOMAD 21: LACE - liquids green, ammo amber, casualties 3 WIA, equipment 1 M-ATV mobility kill. consolidating');
        },
      },
    ],
    settle(w) {
      const g = geom(w);
      const h = hostile(w);
      Object.assign(h, g.hostileRally);
      h.beh = { type: 'hold' };
      const d = w.get('DAGGER 51');
      const p = destination(g.ap.lat, g.ap.lon, 180, 3500);
      Object.assign(d, p, { alt_m: 15000 * FT, status: 'ON STATION' });
      d.beh = { type: 'orbit', lat: g.ap.lat, lon: g.ap.lon, r: 3500, speed: 75, alt: 15000 * FT, dir: 1 };
      [0, 1].forEach((i) => Object.assign(isop(w, i), offsetM(g.lkp.lat, g.lkp.lon, i * 6, i * 4)));
    },
  },

  // ================================================================== 2
  {
    id: 'ISOLATION',
    name: 'Isolation: DUSTWUN x2 / PR REPORT',
    summary: 'NOMAD 21 accountability reveals 2 PAX missing from the dismount team. DUSTWUN declared, PR incident opened (REPORT). Installation to FPCON CHARLIE. ISOPREP retrieved. DAGGER 51 arrives and begins search.',
    pr_task: 'REPORT',
    dwell: 150,
    watch: [
      'blue_force: dismount PLIs go STALE ("PLI LOST"); accountability.nomad21 drops to 10/12',
      'personnel_recovery: incident opens (pr_task REPORT, duty_status DUSTWUN, coordination timestamps fill in)',
      'base_status: FPCON BRAVO -> CHARLIE, ECP-2 CLOSED, ECP-1 RESTRICTED, Giant Voice message, PR alert ALERT 7',
      'isr: DAGGER 51 on station, SPI sweeping an expanding-square search from the LKP',
    ],
    enter(w) {
      const g = geom(w);
      w.state.accountability.nomad21 = { assigned: 12, accounted: 10 };
      [0, 1].forEach((i) => {
        const e = isop(w, i);
        if (!e) return;
        e.meta.pli = false;
        e.meta.pli_lost_at = new Date(w.now() - 140000).toISOString();
        e.meta.pli_last = { lat: g.lkp.lat, lon: g.lkp.lon };
        e.status = 'UNACCOUNTED';
        e.affiliation = 'FRIEND';
        e.beh = { type: 'goto', ...offsetM(g.hide.lat, g.hide.lon, i * 3, -i * 2), speed: 0.85, arriveR: 4 };
      });
    },
    beats: [
      {
        id: 'p2_dustwun',
        at: 0,
        do(w) {
          const g = geom(w);
          w.event({ precedence: 'FLASH', category: 'DUSTWUN', title: 'DUSTWUN - 2X NOMAD 21 PERSONNEL', text: `NOMAD 21 reports 2x PAX unaccounted for after contact (BR# ${ISOLATED_PERSONNEL.map((x) => x.battle_roster).join(', ')}). Last seen moving W on foot to suppress. Last dismount PLI ${mg(g.lkp)} at ${hhmmZ(w, -2)}. Hasty search initiated. DUSTWUN declared.`, source: 'NOMAD 21 (TACSAT 2)', lat: g.lkp.lat, lon: g.lkp.lon, related: ISOLATED_PERSONNEL.map((x) => x.isop_id) });
          w.say('#simba_joc', 'JOC_RTO', '[TACSAT 2] NOMAD 21: BREAK BREAK. accountability 10 of 12. 2x pax from 21C dismount team not accounted for. last seen W side of road. conducting hasty search now');
        },
      },
      {
        id: 'p2_joc',
        at: 12,
        do(w) {
          w.say('#simba_joc', 'JOC_BC', 'DUSTWUN x2 NOMAD 21. CDR notified. opening PR incident, notify JPRC. D51 priority is search W of the road from last PLI');
          w.say('#simba_bdoc', 'BDOC_BWO', 'installation CDR directing FPCON CHARLIE in 5 mikes, stand by giant voice');
        },
      },
      {
        id: 'p2_pr_open',
        at: 22,
        do(w) {
          openIncident(w);
          const p = pr(w);
          p.coordination.jprc_notified = new Date(w.now()).toISOString();
          p.coordination.prcc_activated = new Date(w.now()).toISOString();
          prLog(w, `Isolating event reported by NOMAD 21. ${p.incident_id} opened. JPRC notified; PRCC activated.`);
          w.event({ precedence: 'FLASH', category: 'PR', title: `PR INCIDENT ${p.incident_id} OPENED`, text: `Personnel recovery incident opened for 2x isolated personnel (NOMAD 21). PRCC activated, JPRC notified. PR task: REPORT. ISOPREP requested.`, source: 'PRCC', related: [p.incident_id] });
          w.say('#pr_coord', 'PRCC_DO', `${p.incident_id} open. 2x ISOP, NOMAD 21, DUSTWUN. LKP ${mg(geom(w).lkp)}. pulling ISOPREPs now. all PR traffic this room`);
          w.say('#pr_coord', 'JPRC_DESK', `JPRC copies ${p.incident_id}, tracking. advise when located`);
        },
      },
      {
        id: 'p2_fpcon',
        at: 38,
        do(w) {
          w.state.fpcon = 'CHARLIE';
          w.state.fpcon_set_at = new Date(w.now()).toISOString();
          w.state.installation_status = 'HEIGHTENED - ACTIVE PR INCIDENT';
          w.state.ecp['ECP-1'] = { status: 'RESTRICTED', lanes_open: 1, posture: 'FPCON C - 100% ID + VEHICLE INSPECTION' };
          w.state.ecp['ECP-2'] = { status: 'CLOSED', lanes_open: 0, posture: 'CLOSED BY FPCON C' };
          w.state.mass_notification = { last_message: 'ATTENTION ALL PERSONNEL. FPCON CHARLIE IS NOW IN EFFECT. CARRY IDENTIFICATION AND PPE. REPORT TO YOUR WORK CENTER FOR ACCOUNTABILITY.', sent_at: new Date(w.now()).toISOString(), zones: ['ALL'] };
          w.event({ precedence: 'IMMEDIATE', category: 'FORCE PROTECTION', title: 'FPCON CHARLIE DIRECTED', text: 'Installation CDR directed FPCON CHARLIE. ECP-2 closed. ECP-1 single lane, 100% ID and vehicle inspection. Towers at 100% manning. Giant Voice notification sent. Unit accountability due in 30 min.', source: 'INSTALLATION CDR' });
          w.say('#simba_bdoc', 'BDOC_BWO', 'FPCON CHARLIE in effect. ECP-2 closed, ECP-1 one lane. towers 4/4. GV sent');
          w.say('#simba_bdoc', 'BDOC_SF_DESK', 'DEFENDER 3 continuing perimeter, DEFENDER 4 moving to ECP-1 overwatch');
        },
      },
      {
        id: 'p2_pedro_alert7',
        at: 55,
        do(w) {
          w.state.pr_alert.posture = 'ALERT 7';
          ['PEDRO 83', 'PEDRO 84'].forEach((id) => (w.get(id).status = 'ALERT 7 - APU ON'));
          w.event({ precedence: 'PRIORITY', category: 'PR', title: 'PEDRO 83/84 ALERT 7', text: 'PEDRO 83/84 at ALERT 7 (APU on, Guardian Angel team loaded). Awaiting location and launch authority.', source: 'PRCC' });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO 83/84 ALERT 7, GA team loaded, need a grid');
        },
      },
      {
        id: 'p2_hasty_neg',
        at: 70,
        do(w) {
          w.say('#simba_joc', 'JOC_RTO', '[TACSAT 2] NOMAD 21: hasty search 300m W negative. sporadic SAF from NW. cannot push further without support, holding security on 21A and WIA');
        },
      },
      {
        id: 'p2_isoprep',
        at: 85,
        do(w) {
          const p = pr(w);
          if (!p) return;
          p.coordination.isoprep_retrieved = new Date(w.now()).toISOString();
          prLog(w, 'ISOPREPs retrieved for both ISOPs; authentication data loaded at PRCC.');
          w.event({ precedence: 'PRIORITY', category: 'PR', title: 'ISOPREP RETRIEVED - 2X ISOP', text: `ISOPREPs on file and retrieved for ${ISOLATED_PERSONNEL.map((x) => `${x.isop_id} (BR# ${x.battle_roster})`).join(' and ')}. ISOP-01 carries CSEL; ISOP-02 carries 406 MHz PLB. Authentication data loaded.`, source: 'PRCC', related: [p.incident_id] });
          w.say('#pr_coord', 'PRCC_DO', 'ISOPREPs in hand for both. ISOP-01 has CSEL, ISOP-02 has a 406 PLB. auth data loaded');
        },
      },
      {
        id: 'p2_d51_on_station',
        at: 100,
        do(w) {
          const g = geom(w);
          const d = w.get('DAGGER 51');
          if (distanceM(d.lat, d.lon, g.ap.lat, g.ap.lon) > 9000) {
            const p = destination(g.ap.lat, g.ap.lon, bearingDeg(g.ap.lat, g.ap.lon, d.lat, d.lon), 3600);
            Object.assign(d, p);
          }
          d.status = 'ON STATION';
          d.beh = { type: 'orbit', lat: g.ap.lat, lon: g.ap.lon, r: 3500, speed: 75, alt: 15000 * FT, dir: 1 };
          isrObs(w, `ON STATION NOMAD 21. 21A burning (IR hot), 2x M-ATV in 360 security. No visual on DUSTWUN PAX.`);
          w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'DAGGER 51 ON STATION - NOMAD 21', text: 'DAGGER 51 on station FL150 over NOMAD 21. FMV: 21A burning, 21B/21C in 360 security with 3 WIA at CCP. No visual on DUSTWUN PAX. Beginning expanding-square search W of road from LKP.', source: 'DAGGER 51' });
          w.say('#isr_dagger51', 'D51_SO', 'on station. 21A burning, 2 trucks in 360, ccp on the S side. no visual on the 2 pax. starting expanding square from LKP');
          w.state.isr.spi_target = 'SEARCH';
          w.state.isr.tasking = 'DUSTWUN SEARCH / TIC OVERWATCH';
        },
      },
      {
        id: 'p2_accountability',
        at: 125,
        do(w) {
          const n = 638 + w.rng.int(-12, 12);
          w.event({ precedence: 'ROUTINE', category: 'FORCE PROTECTION', title: 'INSTALLATION ACCOUNTABILITY', text: `Installation accountability 100% (${n} of ${n} on installation). Off-installation: NOMAD 21 10 of 12; 2 DUSTWUN.`, source: 'BDOC' });
        },
      },
    ],
    settle(w) {
      const g = geom(w);
      [0, 1].forEach((i) => {
        const e = isop(w, i);
        Object.assign(e, offsetM(g.hide.lat, g.hide.lon, i * 3, -i * 2));
        e.beh = { type: 'hold' };
      });
    },
  },

  // ================================================================== 3
  {
    id: 'LOCATE',
    name: 'Locate: CSEL + SARSAT + ISR',
    summary: 'ISOP-01 activates CSEL (GPS fix). COSPAS-SARSAT alert from ISOP-02 PLB corroborates. DAGGER 51 gains PID of 2x PAX; GMTI detects 7-9 dismount movers closing from the NW. Convective cell intensifying toward the OA.',
    pr_task: 'LOCATE',
    dwell: 240,
    watch: [
      'personnel_recovery: ISOP-01 CSEL becomes ACTIVE with GPS best_position; ISOP-02 position via SARSAT',
      'satellite.sarsat: MEOSAR DOA alert (+/-5 km) then ENCODED GNSS update (+/-120 m), status CONFIRMED',
      'isr: SPI on ISOPs (NARROW FOV), GMTI goes ACTIVE with hostile dismount movers closing from NW',
      'satellite.thermal_anomalies: geostationary fire pixel on the burning vehicle; SAR collection request ACCEPTED',
      'weather.objective_area: rotary_wing_assessment trending from GO toward MARGINAL',
    ],
    enter(w) {
      setPrTask(w, 'LOCATE');
      prLog(w, 'PR task LOCATE initiated: ISR search, SARSAT monitoring, CSEL net guard.');
    },
    beats: [
      {
        id: 'p3_csel',
        at: 6,
        do(w) {
          const e = isop(w, 0);
          const g = geom(w);
          Object.assign(e, offsetM(g.hide.lat, g.hide.lon, 0, 0));
          e.beh = { type: 'hold' };
          Object.assign(isop(w, 1), offsetM(g.hide.lat, g.hide.lon, 3, -2));
          isop(w, 1).beh = { type: 'hold' };
          e.meta.csel = { active: true, mode: 'SATCOM BURST', battery_pct: 71, last_burst: new Date(w.now()).toISOString(), message: '2 PAX / 1 WIA / CANNOT MOVE FAST / NEED PICKUP', gps: 'FIX 3D' };
          w.state.incident.cselFirst = new Date(w.now()).toISOString();
          prLog(w, `CSEL activation ISOP-01 at ${mg(e)} (GPS 3D fix). Message: "${e.meta.csel.message}".`);
          w.event({ precedence: 'FLASH', category: 'PR', title: 'CSEL ACTIVATION - ISOP-01', text: `CSEL burst received from ISOP-01 (BR# KM4417): ${mg(e)}, GPS 3D fix, CEP ~12 m. ${Math.round(distanceM(g.ap.lat, g.ap.lon, e.lat, e.lon))} m ${compass(bearingDeg(g.ap.lat, g.ap.lon, e.lat, e.lon))} of 21A. Canned msg: "${e.meta.csel.message}".`, source: 'PRCC (CSEL GROUND STATION)', lat: e.lat, lon: e.lon, related: ['ISOP-01'] });
          w.say('#pr_coord', 'PRCC_DO', `CSEL burst ISOP-01 KM4417 at ${mg(e)} GPS fix CEP 12m. msg "2 PAX / 1 WIA / CANNOT MOVE FAST / NEED PICKUP". passing to D51`);
          w.say('#isr_dagger51', 'JOC_ISR_MGR', `D51 slew to ${mg(e)}, CSEL grid, report what you see`);
        },
      },
      {
        id: 'p3_sarsat',
        at: 24,
        do(w) {
          const g = geom(w);
          const a = {
            alert_id: `SIT185-${w.rng.int(10000, 99999)}`,
            beacon_hex_id: `ADCD${w.rng.hex(11)}`,
            beacon_type: 'PLB',
            protocol: 'STANDARD LOCATION - GNSS (PLB)',
            country_code: '366 (USA)',
            registration: 'DOD ASSET - REFER TO JPRC / ISOPREP',
            first_detection: new Date(w.now()).toISOString(),
            detection_system: 'MEOSAR',
            status: 'UNLOCATED - DOA ONLY',
            positions: [{ source: 'DOA', lat: round(g.sarsat1.lat, 4), lon: round(g.sarsat1.lon, 4), mgrs: mg(g.sarsat1), error_radius_km: 5.0, satellites: 4, ts: new Date(w.now()).toISOString() }],
            route: 'USMCC -> JPRC -> PRCC SIMBA',
            correlated_isop: null,
          };
          w.state.sarsat.push(a);
          pr(w).coordination.sarsat_mcc_notified = new Date(w.now()).toISOString();
          prLog(w, `COSPAS-SARSAT MEOSAR alert ${a.alert_id}: 406 MHz PLB ${a.beacon_hex_id}, DOA position ${mg(g.sarsat1)} +/-5 km.`);
          w.event({ precedence: 'PRIORITY', category: 'SARSAT', title: '406 MHz BEACON ALERT (MEOSAR)', text: `${a.alert_id}: PLB hex ${a.beacon_hex_id}, MEOSAR DOA ${mg(g.sarsat1)} (+/-5 km, 4 sats). Registration: DOD asset. USMCC relayed via JPRC. Checking correlation with ISOP-02 ISOPREP.`, source: 'USMCC / JPRC', lat: g.sarsat1.lat, lon: g.sarsat1.lon, related: [a.alert_id] });
          w.say('#pr_coord', 'JPRC_DESK', `USMCC relay: 406 PLB ${a.beacon_hex_id} DOA ${mg(g.sarsat1)} +/-5km. checking against ISOP-02 PLB reg`);
        },
      },
      {
        id: 'p3_d51_pid',
        at: 40,
        do(w) {
          const e = isop(w, 0);
          w.state.isr.spi_target = 'ISOP';
          w.state.isr.fov = 'NARROW';
          w.state.isr.tasking = 'PR SUPPORT - ISOP OVERWATCH / THREAT WATCH';
          isrObs(w, `CSEL GRID: 2x PAX in heavy brush. 1x prone (not moving), 1x kneeling beside. Both in multicam. No IR strobe.`);
          w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'DAGGER 51 - 2X PAX AT CSEL GRID', text: `DAGGER 51 FMV at ${mg(e)}: 2x PAX in heavy brush, 1x prone/not moving, 1x kneeling alongside. Uniform consistent with friendly. PID pending authentication.`, source: 'DAGGER 51', lat: e.lat, lon: e.lon });
          w.say('#isr_dagger51', 'D51_SO', 'eyes on 2 pax at CSEL grid. 1 prone, not moving. 1 kneeling next to him. multicam. no strobe');
          w.say('#pr_coord', 'DAGGER51_MC', 'D51 has 2 pax at the CSEL grid, 1 appears injured. holding on them');
        },
      },
      {
        id: 'p3_sarsat_refine',
        at: 58,
        do(w) {
          const a = w.state.sarsat[w.state.sarsat.length - 1];
          const e = isop(w, 1);
          if (!a || !e) return;
          const enc = offsetM(e.lat, e.lon, w.rng.range(-60, 60), w.rng.range(-60, 60));
          a.positions.push({ source: 'ENCODED (GNSS)', lat: round(enc.lat, 4), lon: round(enc.lon, 4), mgrs: mg(enc), error_radius_km: 0.12, satellites: 6, ts: new Date(w.now()).toISOString() });
          a.status = 'LOCATED - CONFIRMED';
          a.correlated_isop = 'ISOP-02';
          e.meta.plb = { active: true, hex: a.beacon_hex_id, last_detect: new Date(w.now()).toISOString() };
          prLog(w, `SARSAT ${a.alert_id} updated with encoded GNSS position ${mg(enc)}; correlated to ISOP-02 (JD2290). Co-located with ISOP-01 CSEL.`);
          w.event({ precedence: 'PRIORITY', category: 'SARSAT', title: 'SARSAT ALERT CONFIRMED - ISOP-02 PLB', text: `${a.alert_id} updated: encoded GNSS position ${mg(enc)} (+/-120 m). Beacon registration correlates to ISOP-02 (BR# JD2290). Co-located with ISOP-01 CSEL.`, source: 'USMCC / JPRC', lat: enc.lat, lon: enc.lon, related: [a.alert_id, 'ISOP-02'] });
        },
      },
      {
        id: 'p3_gmti',
        at: 75,
        do(w) {
          const g = geom(w);
          const h = hostile(w);
          const e = isop(w, 0);
          // If the group never made it to the rally point, place it there now.
          if (distanceM(h.lat, h.lon, e.lat, e.lon) < 1200) Object.assign(h, g.hostileRally);
          h.affiliation = 'SUSPECT';
          h.sidc = 'SSGPUCI--------';
          h.meta.gmti_seen = true;
          h.meta.count = 8;
          h.beh = { type: 'goto', targetId: 'ISOP-01', speed: 1.5, arriveR: 260 };
          w.state.isr.gmti = true;
          const d = distanceM(h.lat, h.lon, e.lat, e.lon);
          isrObs(w, `GMTI: 7-9 dismount movers ${Math.round(d)} m ${compass(bearingDeg(e.lat, e.lon, h.lat, h.lon))} of ISOPs, heading SE ~5 km/h.`);
          w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'GMTI - DISMOUNT MOVERS CLOSING ON ISOP', text: `DAGGER 51 GMTI: 7-9 dismount movers ${Math.round(d)} m ${compass(bearingDeg(e.lat, e.lon, h.lat, h.lon))} of ISOP position, moving SE ~5 km/h toward ISOPs. Assessed SUSPECT pending FMV cross-cue.`, source: 'DAGGER 51', lat: h.lat, lon: h.lon, related: ['UNK-GRP-1'] });
          w.say('#isr_dagger51', 'D51_SO', `gmti: 7-9 dismount movers ${Math.round(d)}m ${compass(bearingDeg(e.lat, e.lon, h.lat, h.lon))} of the isops, heading SE. cross-cueing FMV`);
          w.say('#pr_coord', 'PRCC_DO', 'copy movers closing. this drives timeline, need recovery COA fast');
        },
      },
      {
        id: 'p3_pid_hostile',
        at: 100,
        do(w) {
          const h = hostile(w);
          h.affiliation = 'HOSTILE';
          h.sidc = 'SHGPUCI--------';
          isrObs(w, 'FMV on movers: at least 3x long guns, 1x PKM-type, 1x RPG-type launcher. Single file, moving with purpose.');
          w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'MOVERS ASSESSED HOSTILE', text: 'DAGGER 51 FMV cross-cue on GMTI movers: min 3x long guns, 1x PKM-type MG, 1x RPG-type launcher; single file, tactical spacing. Assessed HOSTILE (same element that attacked NOMAD 21).', source: 'DAGGER 51', lat: h.lat, lon: h.lon, related: ['UNK-GRP-1'] });
          w.say('#isr_dagger51', 'D51_SO', 'at least 3 long guns, 1 pkm, 1 rpg. single file, moving with purpose');
        },
      },
      {
        id: 'p3_fire_detect',
        at: 120,
        do(w) {
          const g = geom(w);
          w.state.thermal_anomalies_incident = [{
            id: `FRP-${w.rng.int(100000, 999999)}`,
            source: 'MSG-IODC SEVIRI (FRP-PIXEL)',
            acq_time: new Date(w.now() - 4 * 60000).toISOString(),
            lat: round(g.ap.lat + 0.004, 4),
            lon: round(g.ap.lon - 0.003, 4),
            mgrs: mg(g.ap),
            pixel_km: 3.3,
            frp_mw: 11.6,
            confidence: 'NOMINAL',
            note: 'Correlates with burning vehicle NOMAD 21A',
          }];
          w.event({ precedence: 'ROUTINE', category: 'SATELLITE', title: 'GEOSTATIONARY FIRE DETECTION AT NOMAD 21', text: `Meteosat IODC FRP pixel (3.3 km) at ${mg(g.ap)}, FRP 11.6 MW. Correlates with burning 21A.`, source: 'OVERHEAD / FIRE', lat: g.ap.lat, lon: g.ap.lon });
        },
      },
      {
        id: 'p3_sar_task',
        at: 145,
        do(w) {
          const passAt = new Date(w.now() + 47 * 60000);
          w.state.overhead_tasking.push({ request_id: `CR-${w.rng.int(2000, 9999)}`, platform: 'COMMERCIAL X-BAND SAR (SPOTLIGHT)', target: 'PR OA / NOMAD 21', priority: 'URGENT', reason: 'Cloud cover > 70% forecast over OA; EO collection unlikely', window_start: passAt.toISOString(), status: 'ACCEPTED' });
          w.event({ precedence: 'ROUTINE', category: 'SATELLITE', title: 'SAR COLLECTION TASKED OVER PR OA', text: `Urgent SAR spotlight collection accepted over PR OA; pass ${hhmmZ(w, 47)}. EO tasking declined by planner due to forecast cloud cover.`, source: 'JOC ISR' });
        },
      },
      {
        id: 'p3_wx_warning',
        at: 170,
        do(w) {
          setStorm(w, { growth: 0.0012, max: 0.95 });
          const wx = weatherAt(w, geom(w).ap.lat, geom(w).ap.lon);
          w.event({ precedence: 'PRIORITY', category: 'WEATHER', title: 'WEATHER ADVISORY - OA / AIRFIELD', text: `Convective cell intensifying and tracking W. Expect TSRA over PR OA and airfield within 20-30 min: ceilings BKN010-015, vis 3000-5000 m, gusts 30-35 kt, lightning. OA now: wind ${wx.wind_dir_deg}/${wx.wind_speed_kt}${wx.wind_gust_kt ? `G${wx.wind_gust_kt}` : ''} vis ${wx.visibility_m}.`, source: 'WEATHER FLIGHT' });
          w.say('#pr_coord', 'JOC_WX', 'heads up, cell is intensifying. TS over the OA and the field in 20-30. rotary window is closing');
        },
      },
      {
        id: 'p3_located',
        at: 200,
        do(w) {
          const p = pr(w);
          prLog(w, 'ISOPs LOCATED: CSEL GPS + SARSAT encoded + ISR visual. Pending authentication.');
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'ISOPs LOCATED', text: `${p.incident_id}: both ISOPs located (CSEL GPS, SARSAT encoded, ISR visual). Transitioning to SUPPORT: authentication and recovery COA.`, source: 'PRCC', related: [p.incident_id] });
        },
      },
    ],
    settle(w) {
      const h = hostile(w);
      const e = isop(w, 0);
      const brg = bearingDeg(e.lat, e.lon, h.lat, h.lon);
      Object.assign(h, destination(e.lat, e.lon, brg, 1500));
    },
  },

  // ================================================================== 4
  {
    id: 'SUPPORT',
    name: 'Support: authenticate, plan, launch',
    summary: 'ISOP-01 authenticates via CSEL. ISOP-02 has a GSW (TQ applied). HLZ KUDU designated; ISOPs directed to move. PEDRO 83/84 launch; QRF departs ECP-1. Storm brings SATCOM rain fade and a DAGGER 51 lost-link. A COTS UAS probes the installation during the launch.',
    pr_task: 'SUPPORT',
    dwell: 240,
    watch: [
      'personnel_recovery: authentication -> AUTHENTICATED, medical categories, HLZ/IP/LZ populated, ISOPs moving to HLZ',
      'air_surveillance / blue_force: PEDRO 83/84 airborne (IFF-M5) toward IP ORYX; LION 6 departs ECP-1',
      'satellite.satcom: SATCOM-1 Ku margin collapses (rain fade); base_status.network fails over to X-band',
      'isr.link: LOST LINK (no FMV/GMTI) then DEGRADED',
      'air_surveillance: C-UAS track DETECTED -> TRACKING -> ENGAGED north of the fence during the launch',
    ],
    enter(w) {
      setPrTask(w, 'SUPPORT');
    },
    beats: [
      {
        id: 'p4_auth_challenge',
        at: 4,
        do(w) {
          w.say('#pr_coord', 'PRCC_DO', 'sending auth challenge to ISOP-01 via CSEL, ISOPREP Q2');
          prLog(w, 'Authentication challenge sent to ISOP-01 via CSEL (ISOPREP).');
          pr(w).coordination.authentication = 'CHALLENGE SENT';
        },
      },
      {
        id: 'p4_authenticated',
        at: 28,
        do(w) {
          const p = pr(w);
          p.coordination.authentication = 'AUTHENTICATED';
          const e0 = isop(w, 0);
          const e1 = isop(w, 1);
          e0.status = 'AUTHENTICATED';
          e1.status = 'AUTHENTICATED';
          e0.meta.medical = { category: 'ROUTINE', injury: 'Minor lacerations, dehydration', ambulatory: true };
          e1.meta.medical = { category: 'URGENT', injury: 'GSW left thigh, tourniquet applied (TQ time ' + hhmmZ(w, -24) + ')', ambulatory: false, note: 'Mobile with assistance only' };
          e0.meta.csel.message = 'AUTH OK / ISOP-02 GSW L THIGH TQ ON / CAN MOVE W ASSIST';
          e0.meta.csel.last_burst = new Date(w.now()).toISOString();
          prLog(w, 'ISOP-01 AUTHENTICATED (ISOPREP). ISOP-02 GSW L thigh, TQ applied, mobile with assist.');
          w.event({ precedence: 'FLASH', category: 'PR', title: 'ISOP-01 AUTHENTICATED', text: 'ISOP-01 correctly answered ISOPREP challenge via CSEL: AUTHENTICATED. Reports ISOP-02 GSW left thigh, tourniquet applied, mobile only with assistance. ISOP-01 minor injuries.', source: 'PRCC', related: ['ISOP-01', 'ISOP-02', p.incident_id] });
          w.say('#pr_coord', 'PRCC_DO', 'AUTHENTICATED. ISOP-01 good. ISOP-02 GSW L thigh, TQ on, can move with help');
          w.state.medical.incoming.push({ source: 'PR ISOPs', count: 2, precedence: 'A-1 (ISOP-02), C-1 (ISOP-01)', status: 'AWAITING RECOVERY' });
        },
      },
      {
        id: 'p4_coa',
        at: 42,
        do(w) {
          const g = geom(w);
          const p = pr(w);
          p.objective_area.hlz = { name: G.hlz.name, lat: round(g.hlz.lat, 6), lon: round(g.hlz.lon, 6), mgrs: mg(g.hlz), size: 'SINGLE-SHIP, 60M CLEARING', surface: 'GRASS / SAND, SLOPE < 5%', approach: 'FROM SE, DEPART S' };
          p.objective_area.ip = { name: G.ip.name, lat: round(g.ip.lat, 6), lon: round(g.ip.lon, 6), mgrs: mg(g.ip) };
          p.objective_area.casevac_lz = { name: 'LZ HORNBILL', lat: round(g.casevacLz.lat, 6), lon: round(g.casevacLz.lon, 6), mgrs: mg(g.casevacLz), secured_by: 'NOMAD 21' };
          p.coordination.recovery_coa = 'COA 1: PEDRO 83 recovers ISOPs at HLZ KUDU; PEDRO 84 CASEVAC 3 WIA from LZ HORNBILL; DAGGER 51 overwatch; LION 6 ground reinforce NOMAD 21.';
          p.recovery_force = [
            { callsign: 'PEDRO 83', role: 'RECOVERY VEHICLE (HLZ KUDU)', status: 'ALERT 7' },
            { callsign: 'PEDRO 84', role: 'CASEVAC (LZ HORNBILL) / WING', status: 'ALERT 7' },
            { callsign: 'DAGGER 51', role: 'ISR OVERWATCH / OSC SUPPORT', status: 'ON STATION' },
            { callsign: 'LION 6', role: 'GROUND QRF - REINFORCE NOMAD 21', status: 'REDCON-2' },
          ];
          prLog(w, `Recovery COA 1 approved. HLZ KUDU ${mg(g.hlz)}; IP ORYX ${mg(g.ip)}; CASEVAC LZ HORNBILL ${mg(g.casevacLz)}.`);
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'RECOVERY COA APPROVED', text: `${p.coordination.recovery_coa} HLZ KUDU ${mg(g.hlz)} (${Math.round(distanceM(g.hide.lat, g.hide.lon, g.hlz.lat, g.hlz.lon))} m ${compass(bearingDeg(g.hide.lat, g.hide.lon, g.hlz.lat, g.hlz.lon))} of ISOPs, away from threat axis).`, source: 'PRCC', lat: g.hlz.lat, lon: g.hlz.lon, related: [p.incident_id] });
          w.say('#pr_coord', 'PRCC_DO', `COA 1 approved. HLZ KUDU ${mg(g.hlz)}. IP ORYX ${mg(g.ip)}. PEDRO 84 takes WIA at LZ HORNBILL ${mg(g.casevacLz)}`);
        },
      },
      {
        id: 'p4_isops_move',
        at: 55,
        do(w) {
          const g = geom(w);
          [0, 1].forEach((i) => {
            const e = isop(w, i);
            e.status = 'MOVING TO HLZ';
            e.beh = { type: 'goto', ...offsetM(g.hlz.lat, g.hlz.lon, i * 3, i * 2), speed: 0.55, arriveR: 6, tag: 'at_hlz' };
          });
          isop(w, 0).meta.csel.last_rx = 'MOVE TO HLZ KUDU 240M SW. STROBE ON WHEN A/C CALLS. ACK';
          prLog(w, 'CSEL tasking to ISOP-01: move to HLZ KUDU; IR strobe on call.');
          w.say('#pr_coord', 'PRCC_DO', 'CSEL to ISOP-01: move to HLZ KUDU, strobe on call. ISOP-01 ACK, moving slow w/ ISOP-02');
        },
      },
      {
        id: 'p4_launch',
        at: 62,
        do(w) {
          const g = geom(w);
          const p = pr(w);
          p.coordination.launch_authority = new Date(w.now()).toISOString();
          w.state.pr_alert.posture = 'LAUNCHED';
          w.state.pr_alert.status = 'COMMITTED';
          w.state.airfield.status = 'OPEN - PR LAUNCH IN PROGRESS';
          w.state.airfield.pr_launch = true;
          const wp1 = destination(B.lat, B.lon, bearingDeg(B.lat, B.lon, g.ip.lat, g.ip.lon), 4000);
          heloLaunch(w, 'PEDRO 83', [wp1, g.ip], 'at_ip');
          heloLaunch(w, 'PEDRO 84', [offsetM(wp1.lat, wp1.lon, 250, -250), offsetM(g.ip.lat, g.ip.lon, 400, -400)], 'at_ip');
          p.recovery_force.forEach((rf) => {
            if (rf.callsign.startsWith('PEDRO')) rf.status = 'AIRBORNE';
          });
          const dist = distanceM(B.lat, B.lon, g.ip.lat, g.ip.lon);
          prLog(w, `Launch authority given. PEDRO 83/84 airborne ${hhmmZ(w)}. ETA IP ORYX ${Math.round(dist / HELO_CRUISE / 60)} min.`);
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'PEDRO 83/84 AIRBORNE', text: `Launch authority received. PEDRO 83/84 airborne from PAD-1/PAD-2 at ${hhmmZ(w)}, 140 KIAS / 500 ft AGL to IP ORYX (${round(dist / 1852, 1)} NM, ETA ${Math.round(dist / HELO_CRUISE / 60)} min).`, source: 'PRCC', lat: B.lat, lon: B.lon });
          w.say('#pr_coord', 'PEDRO_OPS', `PEDRO 83/84 wheels up ${hhmmZ(w)}. IP ORYX ETA ${Math.round(dist / HELO_CRUISE / 60)} mikes`);
          w.say('#simba_bdoc', 'BDOC_BWO', 'PR launch complete from PAD-1/2. airfield remains open for PR recovery only. LAU tower advised of rotary traffic N of field');
        },
      },
      {
        id: 'p4_qrf_depart',
        at: 66,
        do(w) {
          const g = geom(w);
          w.state.qrf.redcon = 1;
          w.state.qrf.tasking = 'REINFORCE NOMAD 21 / RECOVER 21A';
          w.state.qrf.location = 'EN ROUTE MSR TUSKER';
          const along = projectOnRoute(ROUTE_MSR_TUSKER, g.ap.lat, g.ap.lon).along;
          const pts = [];
          for (const wp of ROUTE_MSR_TUSKER) {
            if (projectOnRoute(ROUTE_MSR_TUSKER, wp.lat, wp.lon).along < along - 50) pts.push(wp);
          }
          pts.push(offsetM(g.ap.lat, g.ap.lon, 0, -200));
          ['LION 11', 'LION 12', 'LION 13'].forEach((id, i) => {
            const e = w.get(id);
            e.status = 'MOVING';
            e.beh = { type: 'route', i: 0, pts: [offsetM(SITES.ecp1.lat, SITES.ecp1.lon, 40 + i * 30, 0), ...pts], speed: 13 - i * 0.4, onEnd: 'hold', tag: 'qrf_linkup', arriveR: 30 };
          });
          w.event({ precedence: 'PRIORITY', category: 'QRF', title: 'LION 6 (QRF) DEPARTED ECP-1', text: 'QRF LION 6 (3 VEH / 10 PAX incl. wrecker) SP ECP-1 north on MSR TUSKER to reinforce NOMAD 21 and recover 21A. Route clearance posture: 360 / 5-25 checks at CPs 5-6.', source: 'BDOC', lat: SITES.ecp1.lat, lon: SITES.ecp1.lon });
        },
      },
      {
        id: 'p4_threat_update',
        at: 95,
        do(w) {
          const h = hostile(w);
          const e = isop(w, 0);
          const d = distanceM(h.lat, h.lon, e.lat, e.lon);
          isrObs(w, `Hostile element ${Math.round(d)} m ${compass(bearingDeg(e.lat, e.lon, h.lat, h.lon))} of ISOPs, still closing.`);
          w.event({ precedence: 'PRIORITY', category: 'ISR', title: 'THREAT UPDATE - HOSTILE ELEMENT', text: `Hostile element now ${Math.round(d)} m ${compass(bearingDeg(e.lat, e.lon, h.lat, h.lon))} of ISOPs, continuing SE ~5 km/h. ISOPs moving SW to HLZ KUDU (opening distance).`, source: 'DAGGER 51', lat: h.lat, lon: h.lon, related: ['UNK-GRP-1'] });
        },
      },
      {
        id: 'p4_oa_wx',
        at: 120,
        do(w) {
          const g = geom(w);
          setStorm(w, { intensity: Math.max(w.state.storm?.intensity ?? 0, 0.7) });
          const wx = weatherAt(w, g.hlz.lat, g.hlz.lon);
          w.event({ precedence: 'IMMEDIATE', category: 'WEATHER', title: 'OA WEATHER DETERIORATING', text: `OA (HLZ KUDU): wind ${wx.wind_dir_deg}/${wx.wind_speed_kt}${wx.wind_gust_kt ? `G${wx.wind_gust_kt}` : ''} KT, vis ${wx.visibility_m} m ${wx.weather.join(' ')}, ceiling ${wx.ceiling_ft ?? 'NONE'} ft. PEDRO lead: within limits, continuing; will reassess at IP.`, source: 'WEATHER FLIGHT / PEDRO 83', lat: g.hlz.lat, lon: g.hlz.lon });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO lead says wx is ugly but inside limits. pressing to IP');
        },
      },
      {
        id: 'p4_satcom_fade',
        at: 150,
        do(w) {
          w.state.satcom.rain_fade_db = 3.5;
          w.event({ precedence: 'PRIORITY', category: 'COMMS', title: 'SATCOM-1 (Ku) RAIN FADE', text: 'SATCOM-1 Ku-band terminal in rain fade (convective rain shaft on the satellite look angle, E), Eb/No down ~4 dB, link margin < 2 dB. NIPR degraded; SIPR and voice failed over to SATCOM-2 (X-band). Expect FMV latency on Ku relay.', source: 'COMM FOCAL POINT' });
          w.say('#simba_bdoc', 'BDOC_CFP', 'ku terminal fading hard in the rain. sipr + voip moved to x-band. nipr slow');
        },
      },
      {
        id: 'p4_lost_link',
        at: 172,
        do(w) {
          w.state.isr.link = 'LOST LINK';
          const d = w.get('DAGGER 51');
          d.status = 'LOST LINK - EXECUTING LL PROFILE';
          isrObs(w, 'LOST LINK. Aircraft executing lost-link orbit. FMV unavailable.');
          w.event({ precedence: 'IMMEDIATE', category: 'ISR', title: 'DAGGER 51 LOST LINK', text: 'DAGGER 51 lost Ku SATCOM command link (rain attenuation at GCS relay). Aircraft executing pre-planned lost-link orbit over OA. FMV and GMTI unavailable. Crew attempting C-band LOS reacquire.', source: 'DAGGER 51' });
          w.say('#isr_dagger51', 'D51_MC', 'LOST LINK. aircraft in LL orbit. working reacquire');
          w.say('#pr_coord', 'PRCC_DO', 'we are blind on the OA until D51 reacquires. PEDRO hold at IP until we have eyes back');
        },
      },
      {
        id: 'p4_link_restored',
        at: 218,
        do(w) {
          w.state.isr.link = 'DEGRADED';
          const d = w.get('DAGGER 51');
          d.status = 'ON STATION';
          const h = hostile(w);
          const e = isop(w, 0);
          const dh = distanceM(h.lat, h.lon, e.lat, e.lon);
          isrObs(w, `LINK RESTORED (degraded). Reacquired ISOPs moving SW. Hostile element ${Math.round(dh)} m NW of ISOPs.`);
          w.event({ precedence: 'PRIORITY', category: 'ISR', title: 'DAGGER 51 LINK RESTORED', text: `DAGGER 51 command link and FMV restored (degraded, +1.2 s latency). Reacquired ISOPs en route to HLZ KUDU; hostile element ${Math.round(dh)} m NW of ISOPs.`, source: 'DAGGER 51' });
          w.say('#isr_dagger51', 'D51_SO', `link back. isops moving SW, hostiles ${Math.round(dh)}m NW of them`);
        },
      },
      {
        id: 'p4_uas',
        at: 196,
        do(w) {
          spawnUas(w, { fromBrg: 350, dist: 3900, alt: 110, controllerDist: 2400 });
          w.say('#simba_bdoc', 'BDOC_BWO', 'C-UAS has a pop-up N of the fence. could be eyes on our launch');
        },
      },
    ],
    settle(w) {
      const g = geom(w);
      ['PEDRO 83', 'PEDRO 84'].forEach((id, i) => {
        const e = w.get(id);
        Object.assign(e, offsetM(g.ip.lat, g.ip.lon, i * 400, -i * 400), { alt_m: HELO_LOW_ALT, spd: 45 });
        heloOrbit(w, id, g.ip, 1500);
      });
      [0, 1].forEach((i) => {
        const e = isop(w, i);
        const d = distanceM(e.lat, e.lon, g.hlz.lat, g.hlz.lon);
        Object.assign(e, destination(e.lat, e.lon, bearingDeg(e.lat, e.lon, g.hlz.lat, g.hlz.lon), d * 0.55));
      });
      ['LION 11', 'LION 12', 'LION 13'].forEach((id, i) => {
        const e = w.get(id);
        const p = pointAlong(ROUTE_MSR_TUSKER, 7000 - i * 90);
        Object.assign(e, { lat: p.lat, lon: p.lon, hdg: p.hdg });
        if (e.beh?.type === 'route') e.beh.i = Math.min(e.beh.pts.length - 1, p.i + 1);
      });
      w.state.isr.link = 'DEGRADED';
      w.get('DAGGER 51').status = 'ON STATION';
      // hostile element keeps closing during the support phase
      const h = hostile(w);
      const e0 = isop(w, 0);
      if (h && e0 && h.beh?.type === 'goto') {
        const d = distanceM(e0.lat, e0.lon, h.lat, h.lon);
        if (d > 950) Object.assign(h, destination(e0.lat, e0.lon, bearingDeg(e0.lat, e0.lon, h.lat, h.lon), 950));
      }
    },
  },

  // ================================================================== 5
  {
    id: 'RECOVER',
    name: 'Recover: PEDRO at HLZ KUDU',
    summary: 'PEDRO 83 holds at IP until ISOPs reach HLZ KUDU, then is cleared in. Hostiles engage on short final; DAGGER 51 talks the crew through. ISOPs recovered. PEDRO 84 CASEVACs NOMAD 21 WIA. Both aircraft RTB.',
    pr_task: 'RECOVER',
    dwell: 300,
    watch: [
      'personnel_recovery.recovery_force: PEDRO 83 HOLDING at IP, then ON APPROACH with distance/ETA to HLZ KUDU',
      'personnel_recovery.isolated_personnel[].nearest_threat: hostile distance shrinking while ISOPs reach the HLZ',
      'events: FLASH "PEDRO 83 TAKING FIRE ON FINAL", then FLASH "ISOPs RECOVERED"',
      'blue_force / personnel_recovery: ISOP best_position source becomes "ABOARD PEDRO 83"; CSEL/PLB OFF; SARSAT RESOLVED',
      'PEDRO 84 lands at LZ HORNBILL for the NOMAD 21 WIA, then both aircraft RTB',
    ],
    enter(w) {
      setPrTask(w, 'RECOVER');
      const g = geom(w);
      // PEDRO 84 to the CASEVAC LZ (secured by NOMAD 21)
      heloLand(w, 'PEDRO 84', g.casevacLz, 'p84_landed_lz');
      const p83 = w.get('PEDRO 83');
      if (distanceM(p83.lat, p83.lon, g.ip.lat, g.ip.lon) < 2500 || p83.arrived === 'at_ip') heloOrbit(w, 'PEDRO 83', g.ip, 1500);
    },
    beats: [
      {
        id: 'p5_at_ip',
        at: 2,
        do(w) {
          w.event({ precedence: 'PRIORITY', category: 'PR', title: 'PEDRO 83 HOLDING AT IP ORYX', text: 'PEDRO 83 holding at IP ORYX pending ISOPs at HLZ KUDU. PEDRO 84 detached to LZ HORNBILL for NOMAD 21 CASEVAC (LZ secured by NOMAD 21).', source: 'PRCC' });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO 83 holding at ORYX. 84 pressing to HORNBILL for the WIA');
        },
      },
      {
        id: 'p5_p83_hold',
        at: 3,
        when: (w) => w.get('PEDRO 83').arrived === 'at_ip',
        do(w) {
          heloOrbit(w, 'PEDRO 83', geom(w).ip, 1500);
        },
      },
      {
        id: 'p5_at_hlz',
        at: 10,
        when: (w) => isop(w, 0)?.arrived === 'at_hlz' && isop(w, 1)?.arrived === 'at_hlz',
        do(w) {
          const g = geom(w);
          [0, 1].forEach((i) => {
            const e = isop(w, i);
            Object.assign(e, offsetM(g.hlz.lat, g.hlz.lon, i * 3, i * 2));
            e.status = 'AT HLZ';
            e.beh = { type: 'hold' };
          });
          isop(w, 0).meta.csel.strobe = 'IR STROBE ON';
          prLog(w, 'ISOPs at HLZ KUDU; IR strobe on. PEDRO 83 cleared in.');
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'ISOPs AT HLZ KUDU - PEDRO 83 CLEARED IN', text: 'DAGGER 51 confirms both ISOPs at HLZ KUDU with IR strobe. PEDRO 83 cleared from IP ORYX to HLZ KUDU; approach from SE, depart S.', source: 'PRCC', lat: g.hlz.lat, lon: g.hlz.lon });
          w.say('#pr_coord', 'DAGGER51_MC', 'isops at KUDU, strobe visible. hostiles still NW. PEDRO 83 you are cleared in from the SE');
          heloLand(w, 'PEDRO 83', g.hlz, 'p83_landed_hlz');
        },
      },
      {
        id: 'p5_saf_on_final',
        at: 15,
        when: (w) => {
          const e = w.get('PEDRO 83');
          const g = geom(w);
          return e.beh?.tag === 'p83_landed_hlz' && distanceM(e.lat, e.lon, g.hlz.lat, g.hlz.lon) < 1600;
        },
        do(w) {
          const h = hostile(w);
          const g = geom(w);
          h.affiliation = 'HOSTILE';
          h.status = 'ENGAGING';
          h.beh = { type: 'hold' };
          isrObs(w, `Muzzle flashes from hostile element ${Math.round(distanceM(h.lat, h.lon, g.hlz.lat, g.hlz.lon))} m NW of HLZ, directed at PEDRO 83.`);
          w.event({ precedence: 'FLASH', category: 'PR', title: 'PEDRO 83 TAKING FIRE ON FINAL', text: `PEDRO 83 reports SAF from NW on short final to HLZ KUDU, no hits. DAGGER 51 observes muzzle flashes ${Math.round(distanceM(h.lat, h.lon, g.hlz.lat, g.hlz.lon))} m NW of HLZ. PEDRO 83 continuing; door gunners suppressing.`, source: 'PEDRO 83', lat: h.lat, lon: h.lon, related: ['UNK-GRP-1'] });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO 83 taking fire on final from the NW, no hits, continuing');
          w.say('#isr_dagger51', 'D51_SO', 'muzzle flashes from the group NW of KUDU');
        },
      },
      {
        id: 'p5_p83_wheels_down',
        at: 20,
        when: (w) => w.get('PEDRO 83').arrived === 'p83_landed_hlz',
        do(w) {
          const e = w.get('PEDRO 83');
          e.status = 'ON DECK - HLZ KUDU';
          e.alt_m = 0;
          prLog(w, 'PEDRO 83 wheels down HLZ KUDU. Guardian Angel team off aircraft.');
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'PEDRO 83 WHEELS DOWN HLZ KUDU', text: 'PEDRO 83 on deck HLZ KUDU. Guardian Angel team off the aircraft moving to ISOPs.', source: 'PEDRO 83', lat: e.lat, lon: e.lon });
          w.state.incident.p83DownAt = w.now();
        },
      },
      {
        id: 'p5_hostiles_disperse',
        at: 24,
        after: 'p5_p83_wheels_down',
        delay: 8,
        do(w) {
          const h = hostile(w);
          const g = geom(w);
          const away = destination(h.lat, h.lon, bearingDeg(g.hlz.lat, g.hlz.lon, h.lat, h.lon), 2500);
          h.beh = { type: 'goto', ...away, speed: 2.6 };
          h.status = 'WITHDRAWING';
          isrObs(w, 'Hostile element broke contact, splitting into 2 groups moving NW.');
          w.say('#isr_dagger51', 'D51_SO', 'hostiles breaking contact, split into 2 groups NW');
        },
      },
      {
        id: 'p5_isops_aboard',
        at: 60,
        after: 'p5_p83_wheels_down',
        delay: 40,
        do(w) {
          const p = pr(w);
          isopsFollow(w, 'PEDRO 83');
          [0, 1].forEach((i) => (isop(w, i).status = 'RECOVERED'));
          p.duty_status = 'RECOVERED';
          w.state.accountability.nomad21 = { assigned: 12, accounted: 12 };
          const e = w.get('PEDRO 83');
          e.meta.pax_onboard = 2;
          const c = isop(w, 0)?.meta?.csel;
          if (c) {
            c.active = false;
            c.mode = 'OFF (RECOVERED)';
            c.strobe = 'OFF';
          }
          const plb = isop(w, 1)?.meta?.plb;
          if (plb) plb.active = false;
          for (const a of w.state.sarsat) {
            if (a.correlated_isop) a.status = 'RESOLVED - PERSONNEL RECOVERED';
          }
          prLog(w, '2x ISOP on board PEDRO 83. ISOPs RECOVERED. CSEL and PLB secured by PJs; SARSAT alert resolved via JPRC. Accountability NOMAD 21 12/12.');
          w.event({ precedence: 'FLASH', category: 'PR', title: 'ISOPs RECOVERED', text: `2x ISOP on board PEDRO 83 at ${hhmmZ(w)}. ISOP-02 under PJ care (TQ re-assessed, TXA given). Accountability NOMAD 21 12 of 12. ${p.incident_id} transitioning to REINTEGRATE on arrival.`, source: 'PEDRO 83', lat: e.lat, lon: e.lon, related: [p.incident_id, 'ISOP-01', 'ISOP-02'] });
          w.say('#pr_coord', 'PEDRO_OPS', 'PEDRO 83: 2 ISOP ON BOARD. lifting');
          w.say('#simba_joc', 'JOC_BC', 'ALL STATIONS: 2 ISOPs recovered on PEDRO 83. accountability NOMAD 21 12/12');
        },
      },
      {
        id: 'p5_p83_rtb',
        at: 70,
        after: 'p5_isops_aboard',
        delay: 8,
        do(w) {
          const e = w.get('PEDRO 83');
          e.status = 'RTB';
          e.beh = { type: 'goto', lat: SITES.pad1.lat, lon: SITES.pad1.lon, speed: HELO_CRUISE, alt: HELO_LOW_ALT, climb: 6, slowWithin: 1500, arriveR: 900, tag: 'p83_near_base', then: { type: 'goto', lat: SITES.pad1.lat, lon: SITES.pad1.lon, speed: 20, alt: 0, climb: 4, arriveR: 15, snap: true, tag: 'p83_on_pad' } };
          const d = distanceM(e.lat, e.lon, SITES.pad1.lat, SITES.pad1.lon);
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: 'PEDRO 83 RTB WITH 2X ISOP', text: `PEDRO 83 lifted from HLZ KUDU, RTB Camp Simba PAD-1, ETA ${Math.round(d / HELO_CRUISE / 60)} min. Role 2 notified: 1x URGENT (GSW), 1x ROUTINE.`, source: 'PRCC' });
          w.state.medical.status = 'AMBER - RECEIVING';
        },
      },
      {
        id: 'p5_p84_lz',
        at: 30,
        when: (w) => w.get('PEDRO 84').arrived === 'p84_landed_lz',
        do(w) {
          const e = w.get('PEDRO 84');
          e.status = 'ON DECK - LZ HORNBILL';
          e.alt_m = 0;
          w.event({ precedence: 'PRIORITY', category: 'MEDEVAC', title: 'PEDRO 84 ON DECK LZ HORNBILL', text: 'PEDRO 84 on deck LZ HORNBILL; loading 3x NOMAD 21 WIA (1 URGENT, 2 PRIORITY).', source: 'PEDRO 84', lat: e.lat, lon: e.lon });
          w.state.incident.p84DownAt = w.now();
        },
      },
      {
        id: 'p5_p84_rtb',
        at: 90,
        after: 'p5_p84_lz',
        delay: 75,
        do(w) {
          const e = w.get('PEDRO 84');
          e.status = 'RTB';
          e.meta.pax_onboard = 3;
          e.beh = { type: 'goto', lat: SITES.pad2.lat, lon: SITES.pad2.lon, speed: HELO_CRUISE, alt: HELO_LOW_ALT, climb: 6, slowWithin: 1500, arriveR: 900, tag: 'p84_near_base', then: { type: 'goto', lat: SITES.pad2.lat, lon: SITES.pad2.lon, speed: 20, alt: 0, climb: 4, arriveR: 15, snap: true, tag: 'p84_on_pad' } };
          w.state.accountability.nomad21_wia_evacuated = 3;
          w.event({ precedence: 'PRIORITY', category: 'MEDEVAC', title: 'PEDRO 84 RTB WITH 3X WIA', text: 'PEDRO 84 lifted LZ HORNBILL with 3x WIA, RTB Camp Simba PAD-2.', source: 'PEDRO 84' });
          w.state.medical.incoming = w.state.medical.incoming.map((x) => (x.source === 'NOMAD 21' ? { ...x, status: 'EN ROUTE - PEDRO 84' } : x));
        },
      },
    ],
    ready(w, s) {
      return s.fired.has('p5_p83_rtb') && s.fired.has('p5_p84_rtb');
    },
    settle(w) {
      const g = geom(w);
      const mid = (a, b, t) => ({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
      Object.assign(w.get('PEDRO 83'), mid(g.hlz, SITES.pad1, 0.5), { alt_m: HELO_LOW_ALT });
      Object.assign(w.get('PEDRO 84'), mid(g.casevacLz, SITES.pad2, 0.45), { alt_m: HELO_LOW_ALT });
      const h = hostile(w);
      Object.assign(h, destination(g.hlz.lat, g.hlz.lon, 315, 2600));
      isopsFollow(w, 'PEDRO 83');
    },
  },

  // ================================================================== 6
  {
    id: 'REINTEGRATE',
    name: 'Reintegrate: Role 2 / close-out',
    summary: 'PEDRO 83/84 land; ISOPs and WIA into Role 2 (ISOP-02 to OR). DUSTWUN rescinded. Storm decays, SATCOM recovers. QRF links up with NOMAD 21 for vehicle recovery. FPCON CHARLIE remains pending threat assessment.',
    pr_task: 'REINTEGRATE',
    dwell: 300,
    watch: [
      'base_status.airfield.helipads: PAD-1/PAD-2 occupied by PEDRO 84 then PEDRO 83',
      'base_status.medical: beds_occupied +5, OR IN USE, whole blood issued, incoming[] cleared',
      'personnel_recovery: pr_task REINTEGRATE; duty_status -> PRESENT FOR DUTY (HOSPITALIZED)',
      'satellite.satcom recovers; weather: lightning warning as the cell drifts over the airfield',
      'blue_force: LION 6 links up with NOMAD 21; FPCON CHARLIE sustained',
    ],
    enter(w) {
      if (w.state.storm) w.state.storm.decay = 0.0011;
      if (w.state.storm) w.state.storm.growth = 0;
    },
    beats: [
      {
        id: 'p6_p84_on_pad',
        at: 5,
        when: (w) => w.get('PEDRO 84').arrived === 'p84_on_pad',
        do(w) {
          const e = w.get('PEDRO 84');
          e.status = 'ON DECK - PAD-2';
          e.meta.pax_onboard = 0;
          w.state.medical.beds_occupied += 3;
          w.state.medical.patients.push({ id: 'NOMAD21-WIA-1', precedence: 'URGENT', injury: 'Blast injury / TBI eval' }, { id: 'NOMAD21-WIA-2', precedence: 'PRIORITY', injury: 'Fragmentation R arm' }, { id: 'NOMAD21-WIA-3', precedence: 'PRIORITY', injury: 'Fragmentation / burns L hand' });
          w.state.medical.incoming = w.state.medical.incoming.filter((x) => x.source !== 'NOMAD 21');
          w.event({ precedence: 'PRIORITY', category: 'MEDICAL', title: '3X NOMAD 21 WIA AT ROLE 2', text: 'PEDRO 84 on deck PAD-2. 3x WIA transferred to Role 2 (1 URGENT, 2 PRIORITY).', source: 'ROLE 2' });
        },
      },
      {
        id: 'p6_p83_on_pad',
        at: 8,
        when: (w) => w.get('PEDRO 83').arrived === 'p83_on_pad',
        do(w) {
          const e = w.get('PEDRO 83');
          e.status = 'ON DECK - PAD-1';
          e.meta.pax_onboard = 0;
          const p = pr(w);
          setPrTask(w, 'REINTEGRATE');
          [0, 1].forEach((i) => {
            const ip = isop(w, i);
            ip.status = 'REINTEGRATION - ROLE 2';
            ip.beh = { type: 'hold' };
            Object.assign(ip, offsetM(SITES.role2.lat, SITES.role2.lon, i * 4, 0));
            ip.meta.aboard = null;
          });
          w.state.medical.beds_occupied += 2;
          w.state.medical.or_status = 'IN USE - ISOP-02';
          w.state.medical.whole_blood_units -= 4;
          w.state.medical.patients.push({ id: 'ISOP-02', precedence: 'URGENT SURGICAL', injury: 'GSW L thigh - to OR' }, { id: 'ISOP-01', precedence: 'ROUTINE', injury: 'Lacerations / dehydration' });
          w.state.medical.incoming = [];
          prLog(w, 'ISOPs delivered to Role 2. PR task REINTEGRATE (Phase I) begun. ISOP-02 to OR.');
          w.event({ precedence: 'IMMEDIATE', category: 'PR', title: `${p.incident_id} - REINTEGRATION PHASE I`, text: 'PEDRO 83 on deck PAD-1. Both ISOPs delivered to Role 2; ISOP-02 to OR (4 units whole blood issued). Reintegration Phase I initiated; debrief team notified.', source: 'PRCC', related: [p.incident_id] });
          w.say('#pr_coord', 'PRCC_DO', 'both ISOPs at Role 2. 02 in OR. starting reintegration phase I. great work all');
          w.state.airfield.status = 'OPEN';
          w.state.airfield.pr_launch = false;
          w.state.pr_alert = { posture: 'RECOCKING', aircraft: ['PEDRO 83', 'PEDRO 84'], status: 'REFUEL / RECONFIGURE' };
          w.state.incident.p83PadAt = w.now();
        },
      },
      {
        id: 'p6_dustwun_rescind',
        at: 40,
        after: 'p6_p83_on_pad',
        delay: 30,
        do(w) {
          const p = pr(w);
          p.duty_status = 'PRESENT FOR DUTY (HOSPITALIZED)';
          w.event({ precedence: 'PRIORITY', category: 'DUSTWUN', title: 'DUSTWUN RESCINDED - 2X', text: `DUSTWUN status rescinded for BR# ${ISOLATED_PERSONNEL.map((x) => x.battle_roster).join(', ')}. Duty status: present for duty (hospitalized). Installation accountability 100%.`, source: 'JOC' });
        },
      },
      {
        id: 'p6_satcom_ok',
        at: 60,
        do(w) {
          w.state.satcom.rain_fade_db = 0;
          w.state.isr.link = 'NOMINAL';
          w.event({ precedence: 'ROUTINE', category: 'COMMS', title: 'SATCOM-1 RESTORED', text: 'SATCOM-1 Ku-band Eb/No recovered; NIPR restored to primary path. SIPR/voice remain on X-band until end of shift.', source: 'COMM FOCAL POINT' });
        },
      },
      {
        id: 'p6_pedro_recock',
        at: 150,
        after: 'p6_p83_on_pad',
        delay: 120,
        do(w) {
          w.state.pr_alert = { posture: 'ALERT 30', aircraft: ['PEDRO 83', 'PEDRO 84'], status: 'AVAILABLE' };
          ['PEDRO 83', 'PEDRO 84'].forEach((id) => (w.get(id).status = 'ALERT 30'));
          w.event({ precedence: 'ROUTINE', category: 'PR', title: 'PR ALERT RE-ESTABLISHED', text: 'PEDRO 83/84 refueled and reconfigured; PR alert re-established at ALERT 30.', source: 'PRCC' });
        },
      },
      {
        id: 'p6_qrf_linkup',
        at: 90,
        when: (w) => w.get('LION 11')?.arrived === 'qrf_linkup',
        do(w) {
          const g = geom(w);
          w.state.qrf.location = 'LINKED UP W/ NOMAD 21';
          ['LION 11', 'LION 12', 'LION 13'].forEach((id) => (w.get(id).status = 'HALTED - SECURITY / RECOVERY'));
          w.event({ precedence: 'PRIORITY', category: 'QRF', title: 'LION 6 LINK-UP WITH NOMAD 21', text: `LION 6 linked up with NOMAD 21 at ${mg(g.ap)}. Wrecker recovering 21A. Site exploitation of IED seat pending EOD.`, source: 'LION 6', lat: g.ap.lat, lon: g.ap.lon });
        },
      },
      {
        id: 'p6_fpcon_note',
        at: 200,
        do(w) {
          w.say('#simba_bdoc', 'BDOC_BWO', 'CDR says FPCON CHARLIE stays until S2 threat assessment on the UAS + the attack. revisit at 2100L');
          w.event({ precedence: 'ROUTINE', category: 'FORCE PROTECTION', title: 'FPCON CHARLIE SUSTAINED', text: 'Installation CDR directs FPCON CHARLIE remain in effect pending S2 threat assessment (complex attack on NOMAD 21 and UAS overflight during PR launch).', source: 'INSTALLATION CDR' });
        },
      },
    ],
    settle() {},
  },
];

// ------------------------------------------------------------ UAS / probe / skiff spawners (also used by injects)

export function spawnUas(w, { fromBrg = 350, dist = 3800, alt = 110, controllerDist = 2400, loiter = true } = {}) {
  const start = destination(B.lat, B.lon, fromBrg, dist);
  const controller = destination(B.lat, B.lon, fromBrg + w.rng.range(-10, 10), controllerDist);
  const loiterPt = destination(B.lat, B.lon, fromBrg, 900);
  return w.spawn({
    kind: 'uas',
    domain: 'AIR',
    label: 'SMALL UAS',
    affiliation: 'SUSPECT',
    sidc: 'SSAPMFQ--------',
    lat: start.lat,
    lon: start.lon,
    alt_m: alt,
    hdg: wrap(fromBrg + 180),
    spd: 11,
    turnRate: 30,
    accel: 4,
    meta: { controller, rcs_m2: 0.02, rf_band: '2.4 GHz / 5.8 GHz', rf_protocol: 'COTS QUADCOPTER C2 LINK (FHSS)', defeat_after: 45 },
    beh: { type: 'goto', lat: loiterPt.lat, lon: loiterPt.lon, speed: 11, alt, arriveR: 30, then: loiter ? { type: 'orbit', lat: loiterPt.lat, lon: loiterPt.lon, r: 250, speed: 6, alt } : { type: 'hold', alt } },
  });
}

const wrap = (x) => ((x % 360) + 360) % 360;

export function spawnProbe(w, { edge = 1 } = {}) {
  const a = PERIMETER[edge];
  const b = PERIMETER[(edge + 1) % PERIMETER.length];
  const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
  const out = bearingDeg(B.lat, B.lon, mid.lat, mid.lon);
  const start = destination(mid.lat, mid.lon, out, 1300);
  const fence = destination(mid.lat, mid.lon, out, 5);
  const e = w.spawn({
    kind: 'dismount',
    domain: 'GROUND',
    label: 'UNIDENTIFIED PERSONNEL',
    affiliation: 'UNKNOWN',
    lat: start.lat,
    lon: start.lon,
    hdg: out + 180,
    spd: 1.1,
    meta: { count: 2, probe: true, rcs_m2: 0.8 },
    beh: { type: 'goto', lat: fence.lat, lon: fence.lon, speed: 1.1, arriveR: 3, tag: 'probe_at_fence' },
  });
  e.meta.onArrive = { withdrawAfter: 70, withdrawTo: start };
  return e;
}

export function tickProbes(w, dt) {
  for (const e of w.list((x) => x.meta?.probe)) {
    if (e.arrived === 'probe_at_fence' && e.meta.onArrive) {
      e.meta.onArrive.withdrawAfter -= dt;
      if (e.meta.onArrive.withdrawAfter <= 0) {
        const to = e.meta.onArrive.withdrawTo;
        e.meta.onArrive = null;
        e.arrived = null;
        e.beh = { type: 'goto', lat: to.lat, lon: to.lon, speed: 1.8, tag: 'probe_gone' };
      }
    }
    if (e.arrived === 'probe_gone') e.removeMe = true;
  }
}

// ------------------------------------------------------------ history seed (events before the session began)

function seedHistory(w, nomadAlongM) {
  const now = Date.now();
  const push = (minsAgo, fn) => {
    w.backdateMs = minsAgo * 60000 + (w.state.historyOffsetMs ?? 0);
    fn();
  };
  const nomadMins = Math.round(nomadAlongM / 11 / 60);
  push(182, () => w.event({ precedence: 'ROUTINE', category: 'ADMIN', title: 'BDOC SHIFT CHANGE', text: 'BDOC shift change complete. All sensors FMC except UGS-07B (low battery / intermittent mesh, work order submitted). FPCON BRAVO. No significant activity last 12 hrs.', source: 'BDOC' }));
  push(176, () => w.say('#simba_bdoc', 'BDOC_BWO', 'shift change complete. UGS-07B still intermittent, WO in'));
  push(150, () => w.event({ precedence: 'ROUTINE', category: 'ISR', title: 'DAGGER 51 ON STATION NAI 4', text: 'DAGGER 51 (MQ-9A) on station NAI 4 (Boni forest / MSR TUSKER north), FL180. Planned overwatch of NOMAD 21 route recon.', source: 'JOC ISR' }));
  push(128, () => w.event({ precedence: 'ROUTINE', category: 'PERIMETER', title: 'UGS ALARM UGS-02A (NORTH)', text: 'UGS-02A SEISMIC/PIR alarm: MULTIPLE FOOTFALL. Assessed via EOIR-1: NUISANCE - WILDLIFE (OLIVE BABOON TROOP). Cleared.', source: 'PERIMETER IDS' }));
  push(96, () => w.event({ precedence: 'ROUTINE', category: 'MARITIME', title: 'KN P31 ON PATROL', text: 'Kenya Navy patrol craft KN P31 on patrol Manda Bay approaches; coordination via liaison, channel 16/72.', source: 'COASTAL RADAR' }));
  push(nomadMins + 6, () => w.event({ precedence: 'ROUTINE', category: 'PATROL', title: 'NOMAD 21 SP', text: `NOMAD 21 SP ECP-1: 3x M-ATV / 12 PAX. Route recon MSR TUSKER to CP 9 (BASUBA) and return. Comms: TACSAT 2 primary, HF secondary. RTB NLT ${hhmmL(w, 300)}.`, source: 'NOMAD 21', lat: ROUTE_MSR_TUSKER[0].lat, lon: ROUTE_MSR_TUSKER[0].lon }));
  push(nomadMins + 5, () => w.say('#simba_joc', 'JOC_RTO', '[TACSAT 2] NOMAD 21: SP time now, 12 pax 3 veh, radio check lima charlie'));
  push(62, () => w.event({ precedence: 'ROUTINE', category: 'PERIMETER', title: 'FENCE ALARM FZ-04 (EAST)', text: 'Fence intrusion detection FZ-04: FENCE DISTURBANCE - CLIMB SIGNATURE. Assessed via EOIR-2: NUISANCE - WILDLIFE (VERVET MONKEYS). Cleared.', source: 'PERIMETER IDS' }));
  push(41, () => w.say('#simba_bdoc', 'BDOC_SF_DESK', 'DEFENDER 3 perimeter check complete, nsta. 2 fishing skiffs just outside the WEZ as usual'));
  push(33, () => w.event({ precedence: 'ROUTINE', category: 'AIR', title: 'LAU TRAFFIC', text: 'Manda (HKLU) traffic normal; scheduled arrivals/departures on time. No airspace restrictions in effect.', source: 'AIRFIELD OPS' }));
  // CP reports already passed
  const along0 = 0;
  let acc = along0;
  for (let i = 1; i < ROUTE_MSR_TUSKER.length; i++) {
    const wp = ROUTE_MSR_TUSKER[i];
    acc += distanceM(ROUTE_MSR_TUSKER[i - 1].lat, ROUTE_MSR_TUSKER[i - 1].lon, wp.lat, wp.lon);
    if (acc >= nomadAlongM) break;
    const minsAgo = (nomadAlongM - acc) / 11 / 60;
    push(minsAgo, () => w.say('#simba_joc', 'JOC_RTO', `[TACSAT 2] NOMAD 21: ${wp.name} time now, 12 pax 3 veh, no change`));
  }
  w.backdateMs = w.state.historyOffsetMs ?? 0;
  // keep the log strictly chronological
  w.events.sort((a, b) => a.ts.localeCompare(b.ts));
  w.events.forEach((ev, i) => {
    ev.seq = i + 1;
    ev.event_id = `EV-${ev.dtg.slice(0, 6)}-${String(i + 1).padStart(4, '0')}`;
  });
  w.eventSeq = w.events.length;
  w.chat.sort((a, b) => a.ts.localeCompare(b.ts));
  w.chat.forEach((m, i) => (m.id = i + 1));
  w.chatSeq = w.chat.length;
  void now;
}

// ------------------------------------------------------------ controller

export class Storyline {
  constructor(world) {
    this.w = world;
    this.s = null;
  }

  /** Reset the world and begin at phase 0. */
  start(seed, historyOffsetMs = 0) {
    this.w.reset(seed ?? this.w.seed);
    this.w.state.historyOffsetMs = historyOffsetMs;
    this.s = { phase: 0, phaseTime: 0, fired: new Set(), firedAt: {}, startedAt: Date.now() };
    PHASES[0].enter?.(this.w, this.s);
    this.w.emit('phase', this.status());
  }

  status() {
    const s = this.s;
    const p = PHASES[s.phase];
    return {
      phase_index: s.phase,
      phase_id: p.id,
      phase_name: p.name,
      summary: p.summary,
      watch: p.watch ?? [],
      phase_time_s: Math.round(s.phaseTime),
      dwell_s: p.dwell,
      autoplay: this.w.knobs.autoplay,
      tempo: this.w.knobs.tempo,
      ready: p.ready ? !!p.ready(this.w, s) : true,
      beats: p.beats.map((b) => ({ id: b.id, at: b.at, conditional: !!b.when || !!b.after, fired: s.fired.has(b.id) })),
      phases: PHASES.map((x, i) => ({ index: i, id: x.id, name: x.name, current: i === s.phase, done: i < s.phase })),
    };
  }

  fireBeat(b) {
    const { w, s } = this;
    if (s.fired.has(b.id)) return;
    s.fired.add(b.id);
    s.firedAt[b.id] = s.phaseTime;
    try {
      b.do(w, s);
    } catch (err) {
      w.emit('error', err);
    }
  }

  tick(dtScn) {
    const { w, s } = this;
    if (!s) return;
    s.phaseTime += dtScn;
    const p = PHASES[s.phase];
    for (const b of p.beats) {
      if (s.fired.has(b.id)) continue;
      if (b.after) {
        if (!s.fired.has(b.after)) continue;
        if (s.phaseTime < s.firedAt[b.after] + (b.delay ?? 0)) continue;
      } else if (b.at != null && s.phaseTime < b.at) continue;
      if (b.when && !b.when(w, s)) continue;
      this.fireBeat(b);
    }
    if (w.knobs.autoplay && s.phase < PHASES.length - 1 && s.phaseTime >= p.dwell && (!p.ready || p.ready(w, s))) {
      this.advance();
    }
  }

  /** Move to the next phase. Any beats not yet fired in the current phase fire first. */
  advance() {
    const { w, s } = this;
    if (s.phase >= PHASES.length - 1) return this.status();
    const cur = PHASES[s.phase];
    const pending = cur.beats.filter((b) => !s.fired.has(b.id)).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (pending.length) {
      for (const b of pending) this.fireBeat(b);
      cur.settle?.(w, s);
    }
    s.phase += 1;
    s.phaseTime = 0;
    PHASES[s.phase].enter?.(w, s);
    w.emit('phase', this.status());
    return this.status();
  }

  /** Rebuild the world and fast-forward to the start of phase n with a back-dated log. */
  jumpTo(n) {
    n = Math.max(0, Math.min(PHASES.length - 1, n));
    let remaining = PHASES.slice(0, n).reduce((acc, p) => acc + p.dwell, 0);
    this.start(this.w.seed, remaining * 1000);
    const { w, s } = this;
    w.quiet = true;
    for (let i = 0; i < n; i++) {
      const p = PHASES[i];
      const beats = [...p.beats].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
      for (const b of beats) {
        w.backdateMs = Math.max(0, (remaining - (b.at ?? 0)) * 1000);
        s.phaseTime = b.at ?? 0;
        this.fireBeat(b);
      }
      w.backdateMs = Math.max(0, (remaining - p.dwell) * 1000);
      p.settle?.(w, s);
      advanceStorm(w, p.dwell);
      remaining -= p.dwell;
      s.phase = i + 1;
      s.phaseTime = 0;
      w.backdateMs = Math.max(0, remaining * 1000);
      PHASES[s.phase].enter?.(w, s);
    }
    w.backdateMs = 0;
    w.quiet = false;
    w.emit('phase', this.status());
    w.emit('rebuilt');
    return this.status();
  }
}
