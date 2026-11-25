// Background activity around the installation: civil aviation, maritime traffic,
// wildlife, local population, and the standing friendly force laydown.
import {
  distanceM, bearingDeg, destination, offsetM, KT, FT, NM, round,
} from '../geo.js';
import {
  INSTALLATION as B, AIRPORTS, CIVIL_OPERATORS, OVERFLIGHT_OPERATORS, MARITIME_ZONES,
  MARITIME_LANES, PERIMETER, PERIMETER_ROAD, SITES, UNITS, ROUTE_MSR_TUSKER,
} from '../config.js';

const LAU = AIRPORTS.HKLU;

export function localHour(w) {
  const d = w.nowDate();
  return (d.getUTCHours() + 3 + d.getUTCMinutes() / 60) % 24;
}

const isDaylightOps = (h) => h >= 6.4 && h <= 18.6;

function squawk(w) {
  return `${w.rng.int(2, 6)}${w.rng.int(0, 7)}${w.rng.int(0, 7)}${w.rng.int(0, 7)}`;
}

const TYPE_PERF = {
  DH8D: { cruise_kt: 300, app_kt: 130, fl: [200, 250] },
  DH8C: { cruise_kt: 260, app_kt: 115, fl: [170, 220] },
  DH8B: { cruise_kt: 250, app_kt: 110, fl: [170, 210] },
  DH8A: { cruise_kt: 250, app_kt: 110, fl: [170, 210] },
  C208: { cruise_kt: 165, app_kt: 90, fl: [95, 115] },
  C206: { cruise_kt: 140, app_kt: 80, fl: [75, 95] },
  BE20: { cruise_kt: 260, app_kt: 115, fl: [200, 240] },
};

// ------------------------------------------------------------ civil aviation

function spawnArrival(w, partial = null) {
  const r = w.rng;
  const op = r.pick(CIVIL_OPERATORS);
  const type = r.pick(op.types);
  const perf = TYPE_PERF[type] ?? TYPE_PERF.DH8C;
  const originCode = r.pick(op.from);
  const origin = AIRPORTS[originCode];
  const brgFromLau = bearingDeg(LAU.lat, LAU.lon, origin.lat, origin.lon);
  const startDist = Math.min(95 * NM, distanceM(LAU.lat, LAU.lon, origin.lat, origin.lon));
  const dist = partial ? startDist * partial : startDist;
  const start = destination(LAU.lat, LAU.lon, brgFromLau + r.range(-4, 4), dist);
  const final = destination(LAU.lat, LAU.lon, 215, 8 * NM);
  const cruiseFt = r.int(perf.fl[0], perf.fl[1]) * 100;
  const cs = op.prefix === '5Y' ? `5Y${r.pick(['C', 'B', 'S', 'H', 'J'])}${String.fromCharCode(65 + r.int(0, 25))}${String.fromCharCode(65 + r.int(0, 25))}` : `${op.prefix}${r.int(100, 989)}`;
  const altAt = (e) => {
    const dnm = distanceM(e.lat, e.lon, LAU.lat, LAU.lon) / NM;
    return Math.min(cruiseFt, 80 + dnm * 310) * FT;
  };
  const e = w.spawn({
    kind: 'aircraft',
    domain: 'AIR',
    callsign: cs,
    affiliation: 'NEUTRAL',
    sidc: 'SNAPCF---------',
    lat: start.lat,
    lon: start.lon,
    hdg: bearingDeg(start.lat, start.lon, LAU.lat, LAU.lon),
    spd: perf.cruise_kt * KT,
    alt_m: 0,
    meta: {
      icao24: (op.hexBase + r.int(0, 0xff)).toString(16).padStart(6, '0').toUpperCase(),
      squawk: squawk(w),
      type,
      operator: op.name,
      origin: originCode,
      destination: 'HKLU',
      flight_rules: 'IFR',
      adsb: true,
      rcs_m2: type === 'C208' || type === 'C206' ? 3 : 12,
    },
    beh: {
      type: 'route',
      i: 0,
      pts: [final, { lat: LAU.lat, lon: LAU.lon }],
      speed: perf.cruise_kt * KT,
      speedFn: (ent) => {
        const dnm = distanceM(ent.lat, ent.lon, LAU.lat, LAU.lon) / NM;
        if (dnm < 12) return perf.app_kt * KT;
        if (dnm < 30) return (perf.app_kt + (perf.cruise_kt - perf.app_kt) * ((dnm - 12) / 18)) * KT;
        return perf.cruise_kt * KT;
      },
      altFn: altAt,
      climb: 7,
      onEnd: 'remove',
      arriveR: 400,
    },
  });
  e.alt_m = altAt(e);
  return e;
}

function spawnDeparture(w) {
  const r = w.rng;
  const op = r.pick(CIVIL_OPERATORS);
  const type = r.pick(op.types);
  const perf = TYPE_PERF[type] ?? TYPE_PERF.DH8C;
  const destCode = r.pick(op.from);
  const dest = AIRPORTS[destCode];
  const brg = bearingDeg(LAU.lat, LAU.lon, dest.lat, dest.lon);
  const end = destination(LAU.lat, LAU.lon, brg, 100 * NM);
  const cruiseFt = r.int(perf.fl[0], perf.fl[1]) * 100;
  const cs = op.prefix === '5Y' ? `5Y${r.pick(['C', 'B', 'S', 'H', 'J'])}${String.fromCharCode(65 + r.int(0, 25))}${String.fromCharCode(65 + r.int(0, 25))}` : `${op.prefix}${r.int(100, 989)}`;
  return w.spawn({
    kind: 'aircraft',
    domain: 'AIR',
    callsign: cs,
    affiliation: 'NEUTRAL',
    sidc: 'SNAPCF---------',
    lat: LAU.lat,
    lon: LAU.lon,
    hdg: 320,
    spd: perf.app_kt * KT,
    alt_m: 15,
    meta: {
      icao24: (op.hexBase + r.int(0, 0xff)).toString(16).padStart(6, '0').toUpperCase(),
      squawk: squawk(w),
      type,
      operator: op.name,
      origin: 'HKLU',
      destination: destCode,
      flight_rules: 'IFR',
      adsb: true,
      rcs_m2: type === 'C208' || type === 'C206' ? 3 : 12,
    },
    beh: {
      type: 'route',
      i: 0,
      pts: [destination(LAU.lat, LAU.lon, 320, 3 * NM), end],
      speed: perf.cruise_kt * KT,
      alt: cruiseFt * FT,
      climb: 7.5,
      onEnd: 'remove',
    },
  });
}

function spawnOverflight(w, partial = null) {
  const r = w.rng;
  const op = r.pick(OVERFLIGHT_OPERATORS);
  const type = r.pick(op.types);
  // Predominantly N-S traffic along the coast (Gulf <-> southern Africa) plus some E-W.
  const northbound = r.chance(0.5);
  const baseBrg = northbound ? r.range(10, 30) : r.range(190, 210);
  const entryBrgFromBase = (baseBrg + 180 + r.range(-25, 25)) % 360;
  const start = destination(B.lat, B.lon, entryBrgFromBase, 230000);
  const end = destination(start.lat, start.lon, baseBrg, 460000);
  const fl = r.pick([330, 350, 370, 390, 410]);
  const spd = r.range(455, 495) * KT;
  const e = w.spawn({
    kind: 'aircraft',
    domain: 'AIR',
    callsign: `${op.prefix}${r.int(10, 899)}`,
    affiliation: 'NEUTRAL',
    sidc: 'SNAPCF---------',
    lat: start.lat,
    lon: start.lon,
    hdg: baseBrg,
    spd,
    alt_m: fl * 100 * FT,
    meta: {
      icao24: (op.hexBase + r.int(0, 0xfff)).toString(16).padStart(6, '0').toUpperCase(),
      squawk: squawk(w),
      type,
      operator: op.prefix,
      origin: northbound ? r.pick(['FAOR', 'HTDA', 'FIMP', 'FMMI']) : r.pick(['OMDB', 'OTHH', 'OERK', 'HAAB']),
      destination: northbound ? r.pick(['OMDB', 'OTHH', 'OERK', 'HAAB']) : r.pick(['FAOR', 'HTDA', 'FIMP', 'FMMI']),
      flight_rules: 'IFR',
      adsb: true,
      rcs_m2: 40,
    },
    beh: { type: 'route', i: 0, pts: [end], speed: spd, alt: fl * 100 * FT, onEnd: 'remove', arriveR: 2000 },
  });
  if (partial) {
    const p = destination(start.lat, start.lon, baseBrg, 460000 * partial);
    e.lat = p.lat;
    e.lon = p.lon;
  }
  return e;
}

// ------------------------------------------------------------ maritime

const DHOW_NAMES = ['BAHARI NJEMA', 'MWANA SALAMA', 'TAUSI', 'NEEMA', 'RAHMA', 'JAHAZI LAMU', 'SITI', 'FAIDA', 'BISMILLAHI', 'AMANI', 'UPEPO'];

function mmsi(w) {
  return `634${w.rng.int(100000, 999999)}`;
}

function spawnDhow(w, zoneKey) {
  const r = w.rng;
  const z = MARITIME_ZONES[zoneKey];
  const p = destination(z.lat, z.lon, r.range(0, 360), r.range(0, z.r * 0.8));
  const hasAis = r.chance(0.25);
  const fishing = zoneKey === 'base_waterfront' || r.chance(0.4);
  return w.spawn({
    kind: 'vessel',
    domain: 'SEA',
    label: fishing ? 'SMALL FISHING CRAFT' : 'DHOW',
    callsign: hasAis ? r.pick(DHOW_NAMES) : null,
    affiliation: 'NEUTRAL',
    sidc: fishing ? 'SNSPXF---------' : 'SNSPXM---------',
    lat: p.lat,
    lon: p.lon,
    hdg: r.range(0, 360),
    spd: r.range(0.5, 2.5),
    accel: 0.3,
    turnRate: 12,
    meta: {
      ais: hasAis,
      ais_class: hasAis ? 'B' : null,
      mmsi: hasAis ? mmsi(w) : null,
      ship_type: fishing ? 30 : 37,
      ship_type_text: fishing ? 'Fishing' : 'Pleasure craft / dhow',
      length_m: fishing ? r.int(6, 9) : r.int(11, 19),
      rcs_m2: fishing ? 1.5 : 8,
      nav_status: fishing ? 'ENGAGED IN FISHING' : 'UNDER WAY USING ENGINE',
      zone: zoneKey,
    },
    beh: { type: 'wander', lat: z.lat, lon: z.lon, r: z.r, speed: fishing ? r.range(0.6, 1.4) : r.range(2, 3.2), minLeg: 30, maxLeg: 180, pauseProb: fishing ? 0.5 : 0.15 },
  });
}

const CARGO_NAMES = ['AFRICAN KESTREL', 'CAPE MANDA', 'OCEAN NGAMI', 'OCEAN HARMONY', 'LAMU TRADER', 'TANA STAR', 'BLUE ORYX'];

function spawnCargo(w, partial = 0) {
  const r = w.rng;
  const lane = MARITIME_LANES.port_inbound;
  const start = lane[0];
  const e = w.spawn({
    kind: 'vessel',
    domain: 'SEA',
    label: 'CARGO VESSEL',
    callsign: r.pick(CARGO_NAMES),
    affiliation: 'NEUTRAL',
    sidc: 'SNSPXMC--------',
    lat: start.lat,
    lon: start.lon,
    hdg: bearingDeg(start.lat, start.lon, lane[1].lat, lane[1].lon),
    spd: 12 * KT,
    accel: 0.05,
    turnRate: 1.5,
    meta: {
      ais: true,
      ais_class: 'A',
      mmsi: `${r.pick(['636', '538', '563', '477', '356'])}${r.int(100000, 999999)}`,
      imo: `9${r.int(100000, 899999)}`,
      radio_callsign: `${r.pick(['D5', 'V7', '9V', 'VR', '3E'])}${r.pick(['A', 'B', 'C', 'K', 'Q'])}${r.int(10, 99)}`,
      ship_type: 70,
      ship_type_text: 'Cargo',
      length_m: r.int(140, 229),
      beam_m: r.int(22, 32),
      draught_m: round(r.range(7.5, 11.2), 1),
      destination: 'KE LAU',
      rcs_m2: 2500,
      nav_status: 'UNDER WAY USING ENGINE',
    },
    beh: {
      type: 'route',
      i: 1,
      pts: lane,
      speed: 12 * KT,
      speedFn: (ent) => {
        const d = distanceM(ent.lat, ent.lon, lane[3].lat, lane[3].lon);
        return (d < 6000 ? Math.max(3, 12 * (d / 6000)) : 12) * KT;
      },
      onEnd: 'hold',
      tag: 'anchored',
      arriveR: 200,
    },
  });
  if (partial) {
    const p = destination(start.lat, start.lon, e.hdg, distanceM(start.lat, start.lon, lane[1].lat, lane[1].lon) * partial);
    e.lat = p.lat;
    e.lon = p.lon;
  }
  return e;
}

function spawnWaterTaxi(w, idx) {
  const r = w.rng;
  const lane = MARITIME_LANES.lamu_water_taxi;
  const start = lane[idx % 2];
  return w.spawn({
    kind: 'vessel',
    domain: 'SEA',
    label: 'WATER TAXI',
    callsign: null,
    affiliation: 'NEUTRAL',
    sidc: 'SNSPXR---------',
    lat: start.lat,
    lon: start.lon,
    hdg: 0,
    spd: 0,
    accel: 1,
    turnRate: 30,
    meta: { ais: false, ship_type: 60, ship_type_text: 'Passenger (water taxi)', length_m: r.int(8, 12), rcs_m2: 2, nav_status: 'UNDER WAY USING ENGINE' },
    beh: { type: 'route', i: (idx + 1) % 2, pts: [...lane], speed: r.range(6, 8), onEnd: 'loop', arriveR: 40 },
  });
}

function spawnNavyPatrol(w) {
  const z = MARITIME_ZONES.manda_bay_approach;
  return w.spawn({
    id: 'KN-P31',
    kind: 'vessel',
    domain: 'SEA',
    label: 'KENYA NAVY PATROL CRAFT',
    callsign: 'KN P31',
    affiliation: 'FRIEND',
    sidc: 'SFSPCP---------',
    lat: z.lat,
    lon: z.lon,
    hdg: 90,
    spd: 4,
    accel: 0.5,
    turnRate: 6,
    meta: { ais: false, ship_type: 35, ship_type_text: 'Military ops', length_m: 30, rcs_m2: 150, nav_status: 'UNDER WAY USING ENGINE', partner: true },
    beh: { type: 'wander', lat: z.lat, lon: z.lon, r: 5000, speed: 4.5, minLeg: 120, maxLeg: 400, pauseProb: 0.2 },
  });
}

// ------------------------------------------------------------ land

const WILDLIFE = [
  { species: 'OLIVE BABOON TROOP', count: [14, 26], speed: 0.7, diurnal: true, edge: 1, out: 220 },
  { species: 'VERVET MONKEYS', count: [5, 11], speed: 0.6, diurnal: true, edge: 3, out: 150 },
  { species: 'BUSHPIG', count: [3, 6], speed: 0.9, diurnal: false, edge: 7, out: 260 },
  { species: 'DIK-DIK (PAIR)', count: [2, 2], speed: 0.8, diurnal: false, edge: 2, out: 120 },
  { species: 'CATTLE HERD W/ HERDERS', count: [18, 35], speed: 0.4, diurnal: true, edge: 8, out: 900, herders: 2 },
];

function edgeMidpointOutward(edgeIdx, outM) {
  const a = PERIMETER[edgeIdx];
  const b = PERIMETER[(edgeIdx + 1) % PERIMETER.length];
  const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
  const brgOut = bearingDeg(B.lat, B.lon, mid.lat, mid.lon);
  return destination(mid.lat, mid.lon, brgOut, outM);
}

function spawnWildlife(w, def) {
  const r = w.rng;
  const home = edgeMidpointOutward(def.edge, def.out);
  const count = r.int(def.count[0], def.count[1]);
  return w.spawn({
    kind: def.herders ? 'herd' : 'animal',
    domain: 'GROUND',
    label: def.species,
    affiliation: 'NEUTRAL',
    sidc: null,
    lat: home.lat,
    lon: home.lon,
    hdg: r.range(0, 360),
    spd: 0,
    meta: { species: def.species, count, diurnal: def.diurnal, herders: def.herders ?? 0, rcs_m2: def.herders ? 6 : count > 5 ? 1.5 : 0.4 },
    beh: { type: 'wander', lat: home.lat, lon: home.lon, r: def.herders ? 600 : Math.max(def.out + 30, 260), speed: def.speed, minLeg: 20, maxLeg: 120, pauseProb: 0.45, baseSpeed: def.speed },
  });
}

function spawnPedestrians(w) {
  const r = w.rng;
  const ecp = SITES.ecp1;
  const home = offsetM(ecp.lat, ecp.lon, -650, r.range(-200, 250));
  return w.spawn({
    kind: 'dismount',
    domain: 'GROUND',
    label: 'CIVILIAN PEDESTRIANS',
    affiliation: 'NEUTRAL',
    lat: home.lat,
    lon: home.lon,
    hdg: 90,
    spd: 1.2,
    meta: { count: r.int(1, 3), rcs_m2: 0.5, local: true },
    beh: { type: 'wander', lat: home.lat, lon: home.lon, r: 350, speed: 1.2, minLeg: 30, maxLeg: 150, pauseProb: 0.3 },
  });
}

function spawnShoreFishermen(w) {
  const r = w.rng;
  const home = offsetM(B.lat, B.lon, r.range(-1700, -1300), r.range(-900, -700));
  return w.spawn({
    kind: 'dismount',
    domain: 'GROUND',
    label: 'SHORELINE FISHERMEN',
    affiliation: 'NEUTRAL',
    lat: home.lat,
    lon: home.lon,
    hdg: 0,
    spd: 0,
    meta: { count: r.int(2, 4), rcs_m2: 0.6, local: true },
    beh: { type: 'wander', lat: home.lat, lon: home.lon, r: 220, speed: 0.5, minLeg: 40, maxLeg: 200, pauseProb: 0.6 },
  });
}

function spawnRoadVehicle(w) {
  const r = w.rng;
  const ecp = SITES.ecp1;
  const start = ROUTE_MSR_TUSKER[2];
  const isBoda = r.chance(0.45);
  const stopShort = offsetM(ecp.lat, ecp.lon, -120, 0);
  const e = w.spawn({
    kind: 'vehicle',
    domain: 'GROUND',
    label: isBoda ? 'MOTORCYCLE (BODA BODA)' : r.pick(['LIGHT TRUCK', 'PICKUP', 'CONTRACTOR FUEL TANKER', 'MINIBUS (MATATU)', 'WATER BOWSER']),
    affiliation: 'NEUTRAL',
    lat: start.lat,
    lon: start.lon,
    hdg: 180,
    spd: isBoda ? 13 : 11,
    meta: { rcs_m2: isBoda ? 1 : 10, local: true, ecp_bound: !isBoda && r.chance(0.6) },
    beh: {
      type: 'route',
      i: 0,
      pts: [ROUTE_MSR_TUSKER[1], stopShort],
      speed: isBoda ? 13 : 11,
      onEnd: 'hold',
      tag: 'at_ecp',
    },
  });
  e.meta.dwell = r.range(60, 240);
  return e;
}

// ------------------------------------------------------------ standing friendly laydown

export function setupStandingForces(w) {
  // Security forces patrol on the perimeter road.
  const road = PERIMETER_ROAD;
  w.spawn({
    id: 'DEFENDER 3',
    kind: 'vehicle',
    domain: 'GROUND',
    callsign: UNITS.defender.callsign,
    affiliation: 'FRIEND',
    sidc: UNITS.defender.sidc,
    lat: road[0].lat,
    lon: road[0].lon,
    spd: 5,
    meta: { platform: UNITS.defender.platform, pax: UNITS.defender.pax, unit: 'SECURITY FORCES', pli: true, fuel_pct: 78 },
    beh: { type: 'route', i: 1, pts: road, speed: 5.5, onEnd: 'loop', arriveR: 20 },
  });

  // PR helicopters on the rescue pads.
  for (const [key, pad] of [['pedro83', SITES.pad1], ['pedro84', SITES.pad2]]) {
    const u = UNITS[key];
    w.spawn({
      id: u.callsign,
      kind: 'aircraft',
      domain: 'AIR',
      callsign: u.callsign,
      affiliation: 'FRIEND',
      sidc: u.sidc,
      lat: pad.lat,
      lon: pad.lon,
      hdg: 80,
      alt_m: 0,
      scripted: true,
      turnRate: 9,
      accel: 3,
      status: 'ALERT',
      meta: { platform: u.platform, role: u.role, crew: u.pax_crew, pj: u.pj, pax_onboard: 0, fuel_lbs: 4200, burn_pph: 1250, pli: true, squawk: null, adsb: false, rcs_m2: 8, pad: pad.id, c2: true },
      beh: { type: 'hold' },
    });
  }

  // QRF vehicles at staging.
  const staging = offsetM(SITES.toc.lat, SITES.toc.lon, -120, -40);
  UNITS.lion.vehicles.forEach((v, i) => {
    const p = offsetM(staging.lat, staging.lon, i * 12, 0);
    w.spawn({
      id: v.id,
      kind: 'vehicle',
      domain: 'GROUND',
      callsign: v.id,
      affiliation: 'FRIEND',
      sidc: UNITS.lion.sidc,
      lat: p.lat,
      lon: p.lon,
      hdg: 270,
      scripted: true,
      status: 'STAGED',
      meta: { platform: v.platform, pax: v.pax, role: v.role, unit: UNITS.lion.callsign, pli: true, fuel_pct: 96 },
      beh: { type: 'hold' },
    });
  });

  // MQ-9 on station over the Boni forest road corridor.
  const boni = { lat: -1.83, lon: 41.06 };
  const st = destination(boni.lat, boni.lon, 90, 6000);
  w.spawn({
    id: 'DAGGER 51',
    kind: 'aircraft',
    domain: 'AIR',
    callsign: UNITS.dagger51.callsign,
    affiliation: 'FRIEND',
    sidc: UNITS.dagger51.sidc,
    lat: st.lat,
    lon: st.lon,
    hdg: 0,
    spd: 85,
    alt_m: 18000 * FT,
    scripted: true,
    turnRate: 3,
    status: 'ON STATION',
    meta: { platform: UNITS.dagger51.platform, role: UNITS.dagger51.role, c2: true, adsb: false, rcs_m2: 1.2, fuel_lbs: 2150, burn_pph: 118, mission: 'M-2417' },
    beh: { type: 'orbit', lat: boni.lat, lon: boni.lon, r: 6000, speed: 85, alt: 18000 * FT, dir: 1 },
  });
}

// ------------------------------------------------------------ lifecycle

export function setupAmbient(w) {
  setupStandingForces(w);
  const h = localHour(w);
  const r = w.rng;

  // Airborne picture at start.
  if (isDaylightOps(h)) {
    spawnArrival(w, r.range(0.35, 0.8));
    if (r.chance(0.5)) spawnDeparture(w);
  }
  for (let i = 0; i < 3; i++) spawnOverflight(w, r.range(0.1, 0.85));

  // Sea.
  spawnCargo(w, r.range(0.2, 0.6));
  const moored = w.spawn({
    kind: 'vessel',
    domain: 'SEA',
    label: 'CARGO VESSEL',
    callsign: 'OCEAN NGAMI',
    affiliation: 'NEUTRAL',
    sidc: 'SNSPXMC--------',
    ...MARITIME_ZONES.port_anchorage,
    hdg: 248,
    spd: 0,
    meta: {
      ais: true, ais_class: 'A', mmsi: '636019874', imo: '9431226', radio_callsign: 'D5QK7', ship_type: 70, ship_type_text: 'Cargo', length_m: 196, beam_m: 30, draught_m: 9.6, destination: 'KE LAU', rcs_m2: 3000, nav_status: 'MOORED',
    },
    beh: { type: 'hold' },
  });
  delete moored.r;
  for (const z of ['offshore_south', 'offshore_south', 'offshore_east', 'offshore_east', 'shela_bar', 'manda_bay_approach']) spawnDhow(w, z);
  spawnDhow(w, 'base_waterfront');
  spawnDhow(w, 'base_waterfront');
  spawnWaterTaxi(w, 0);
  spawnWaterTaxi(w, 1);
  spawnNavyPatrol(w);

  // Land.
  for (const def of WILDLIFE) spawnWildlife(w, def);
  spawnPedestrians(w);
  spawnShoreFishermen(w);
  spawnRoadVehicle(w);

  w.state.ambient = { lastCargoSpawn: w.now() };
}

export function tickAmbient(w, dt) {
  const r = w.rng;
  const k = w.knobs;
  const h = localHour(w);

  // Civil aviation: LAU is a daylight operation.
  if (isDaylightOps(h)) {
    if (r.chance((dt * k.air_density) / 1100)) spawnArrival(w);
    if (r.chance((dt * k.air_density) / 1300)) spawnDeparture(w);
  }
  if (r.chance((dt * k.air_density) / 520)) spawnOverflight(w);

  // Maritime.
  const dhows = w.list((e) => e.kind === 'vessel' && (e.label === 'DHOW' || e.label === 'SMALL FISHING CRAFT')).length;
  if (dhows < Math.round(8 * k.sea_density) && r.chance(dt / 240)) {
    spawnDhow(w, r.pick(['offshore_south', 'offshore_east', 'shela_bar', 'manda_bay_approach', 'base_waterfront']));
  }
  const cargoUnderway = w.list((e) => e.label === 'CARGO VESSEL' && e.meta.nav_status !== 'MOORED').length;
  if (cargoUnderway < 1 && w.now() - w.state.ambient.lastCargoSpawn > 3600e3 && r.chance(dt / 1800)) {
    spawnCargo(w);
    w.state.ambient.lastCargoSpawn = w.now();
  }
  for (const e of w.entities.values()) {
    if (e.label === 'CARGO VESSEL' && e.arrived === 'anchored' && e.meta.nav_status !== 'AT ANCHOR' && e.meta.nav_status !== 'MOORED') {
      e.meta.nav_status = 'AT ANCHOR';
    }
  }

  // Wildlife activity follows the diurnal cycle.
  const day = h >= 6 && h <= 18.5;
  const crepuscular = (h >= 5.5 && h <= 7.5) || (h >= 17.5 && h <= 19.5);
  for (const e of w.entities.values()) {
    if (e.kind !== 'animal' && e.kind !== 'herd') continue;
    const active = crepuscular || (e.meta.diurnal ? day : !day);
    e.beh.speed = active ? e.beh.baseSpeed : 0;
    if (e.kind === 'herd' && !day) e.beh.speed = 0;
  }

  // Road traffic toward ECP-1 during the day; fewer at night.
  const roadRate = day ? 1 / 300 : 1 / 1500;
  if (r.chance(dt * roadRate)) spawnRoadVehicle(w);
  for (const e of w.list((x) => x.kind === 'vehicle' && x.meta.local)) {
    if (e.arrived === 'at_ecp') {
      e.meta.dwell -= dt;
      if (e.meta.dwell <= 0) {
        e.arrived = null;
        e.beh = { type: 'route', i: 0, pts: [ROUTE_MSR_TUSKER[1], ROUTE_MSR_TUSKER[2], ROUTE_MSR_TUSKER[3]], speed: e.spd || 11, onEnd: 'remove' };
        if (e.meta.ecp_bound) {
          w.state.ecpCounts ??= { 'ECP-1': [] };
          w.state.ecpCounts['ECP-1'].push(w.now());
        }
      }
    }
  }
}
