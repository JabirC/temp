// Installation geography, sensor laydown and unit configuration.
// All positions are WGS84 decimal degrees. Adjust to match your own GIS layers.
import { offsetM } from './geo.js';

export const INSTALLATION = {
  name: 'Camp Simba',
  site: 'Manda Bay, Lamu County, Kenya',
  bdoc_callsign: 'SIMBA BDOC',
  lat: -2.1565,
  lon: 40.914,
  elevation_ft: 23,
  timezone: 'Africa/Nairobi',
  utc_offset_hours: 3,
  magnetic_variation_deg: -2.6, // ~2.6° W
};

const B = INSTALLATION;
const o = (e, n) => offsetM(B.lat, B.lon, e, n);

// Perimeter fence (clockwise from NW corner). South side is the shoreline.
export const PERIMETER = [
  o(-980, 520),
  o(-420, 640),
  o(380, 620),
  o(930, 330),
  o(1010, -210),
  o(620, -560),
  o(-260, -600),
  o(-900, -420),
  o(-1060, 40),
];

// Fence zones used by the fence intrusion detection system (one per perimeter edge).
export const FENCE_ZONES = [
  { id: 'FZ-01', name: 'NORTH-WEST', edge: 0 },
  { id: 'FZ-02', name: 'NORTH', edge: 1 },
  { id: 'FZ-03', name: 'NORTH-EAST', edge: 2 },
  { id: 'FZ-04', name: 'EAST', edge: 3 },
  { id: 'FZ-05', name: 'SOUTH-EAST (SHORE)', edge: 4 },
  { id: 'FZ-06', name: 'SOUTH (SHORE)', edge: 5 },
  { id: 'FZ-07', name: 'SOUTH-WEST (SHORE)', edge: 6 },
  { id: 'FZ-08', name: 'WEST', edge: 7 },
  { id: 'FZ-09', name: 'WEST / ECP APPROACH', edge: 8 },
];

export const SITES = {
  ecp1: { id: 'ECP-1', name: 'ECP-1 (MAIN GATE)', ...o(-1060, 60) },
  ecp2: { id: 'ECP-2', name: 'ECP-2 (SERVICE / CARGO)', ...o(-300, 630) },
  pad1: { id: 'PAD-1', name: 'RESCUE HELIPAD 1', ...o(-180, -120) },
  pad2: { id: 'PAD-2', name: 'RESCUE HELIPAD 2', ...o(-110, -140) },
  rwy_thr_08: { id: 'RWY08', name: 'RWY 08 THR', ...o(-720, -60) },
  rwy_thr_26: { id: 'RWY26', name: 'RWY 26 THR', ...o(760, 60) },
  role2: { id: 'MED', name: 'ROLE 2 MEDICAL FACILITY', ...o(-430, 180) },
  toc: { id: 'BDOC', name: 'BDOC / JOC', ...o(-300, 250) },
  powerplant: { id: 'PWR', name: 'POWER PLANT', ...o(200, 400) },
  fuel: { id: 'FUEL', name: 'BULK FUEL POINT', ...o(600, 250) },
};

// Towers: each hosts an EO/IR turret and some host ground surveillance radar.
export const TOWERS = [
  { id: 'T1', name: 'TOWER 1 (NW)', ...o(-960, 480), gsr: 'GSR-1', eoir: 'EOIR-1', sector: [250, 30] },
  { id: 'T2', name: 'TOWER 2 (NE)', ...o(880, 300), gsr: 'GSR-2', eoir: 'EOIR-2', sector: [320, 110] },
  { id: 'T3', name: 'TOWER 3 (SE SHORE)', ...o(640, -520), gsr: 'GSR-3', eoir: 'EOIR-3', sector: [70, 250] },
  { id: 'T4', name: 'TOWER 4 (SW / ECP)', ...o(-880, -380), gsr: null, eoir: 'EOIR-4', sector: [160, 340] },
];

export const AIR_SENSORS = {
  asr: { id: 'ASR-1', name: 'Airfield surveillance radar', ...o(80, 40), range_nm: 60, rotation_s: 4.8 },
  cuas_radar: { id: 'CUAS-R1', name: 'C-UAS 3D radar', ...o(-40, 100), range_m: 5000 },
  cuas_rf: { id: 'CUAS-RF1', name: 'C-UAS RF detector/DF', ...o(-40, 110), range_m: 4000 },
  cuas_effector: { id: 'CUAS-E1', name: 'C-UAS RF defeat', ...o(-30, 120) },
  coastal_radar: { id: 'CSR-1', name: 'Coastal surveillance radar', ...o(700, -560), range_nm: 24 },
};

// Points of interest (approximate; adjust against imagery).
export const POIS = [
  { id: 'LAU', name: 'Manda Airport (HKLU)', lat: -2.2524, lon: 40.9131, type: 'airport' },
  { id: 'LAMU', name: 'Lamu Town', lat: -2.2696, lon: 40.9006, type: 'town' },
  { id: 'SHELA', name: 'Shela', lat: -2.2935, lon: 40.9175, type: 'village' },
  { id: 'MOKOWE', name: 'Mokowe', lat: -2.235, lon: 40.855, type: 'town' },
  { id: 'HINDI', name: 'Hindi', lat: -2.208, lon: 40.808, type: 'town' },
  { id: 'MPEKETONI', name: 'Mpeketoni', lat: -2.39, lon: 40.695, type: 'town' },
  { id: 'PATE', name: 'Pate Island (Faza)', lat: -2.053, lon: 41.09, type: 'village' },
  { id: 'MILIMANI', name: 'Milimani', lat: -1.921, lon: 40.986, type: 'village' },
  { id: 'BODHEI', name: 'Bodhei', lat: -1.866, lon: 41.035, type: 'village' },
  { id: 'BASUBA', name: 'Basuba', lat: -1.772, lon: 41.15, type: 'village' },
  { id: 'KIUNGA', name: 'Kiunga', lat: -1.745, lon: 41.487, type: 'village' },
  { id: 'BONI', name: 'Boni Forest (central)', lat: -1.78, lon: 41.06, type: 'area' },
];

// Main supply route used by mounted patrols (ECP-1 north toward Kiunga).
export const ROUTE_MSR_TUSKER = [
  { ...o(-1060, 60), name: 'SP / ECP-1' },
  { lat: -2.142, lon: 40.897, name: 'CP 1' },
  { lat: -2.104, lon: 40.889, name: 'CP 2' },
  { lat: -2.052, lon: 40.903, name: 'CP 3' },
  { lat: -2.0, lon: 40.932, name: 'CP 4' },
  { lat: -1.955, lon: 40.962, name: 'CP 5' },
  { lat: -1.921, lon: 40.986, name: 'CP 6 (MILIMANI)' },
  { lat: -1.866, lon: 41.035, name: 'CP 7 (BODHEI)' },
  { lat: -1.818, lon: 41.085, name: 'CP 8' },
  { lat: -1.772, lon: 41.15, name: 'CP 9 (BASUBA)' },
  { lat: -1.752, lon: 41.26, name: 'CP 10' },
  { lat: -1.742, lon: 41.39, name: 'CP 11' },
  { lat: -1.745, lon: 41.487, name: 'RP (KIUNGA)' },
];

// Default incident point if the sequence is started without a patrol on the route.
export const DEFAULT_INCIDENT_POINT = { lat: -1.9385, lon: 40.9745 };

// Base perimeter patrol road (inside fence).
export const PERIMETER_ROAD = PERIMETER.map((p) => {
  const dLat = (B.lat - p.lat) * 0.07;
  const dLon = (B.lon - p.lon) * 0.07;
  return { lat: p.lat + dLat, lon: p.lon + dLon };
});

// Maritime operating areas (centres + radius in metres). Keep these over water.
export const MARITIME_ZONES = {
  lamu_channel: { lat: -2.2665, lon: 40.9075, r: 500 },
  shela_bar: { lat: -2.3, lon: 40.935, r: 1200 },
  offshore_south: { lat: -2.36, lon: 41.0, r: 6000 },
  offshore_east: { lat: -2.22, lon: 41.12, r: 7000 },
  manda_bay_approach: { lat: -2.17, lon: 41.02, r: 1500 },
  port_anchorage: { lat: -2.175, lon: 40.985, r: 600 },
  base_waterfront: { ...o(300, -1650), r: 450 },
};

export const MARITIME_LANES = {
  port_inbound: [
    { lat: -2.33, lon: 41.35 },
    { lat: -2.24, lon: 41.16 },
    { lat: -2.19, lon: 41.05 },
    { lat: -2.175, lon: 40.985 },
  ],
  lamu_water_taxi: [
    { lat: -2.2692, lon: 40.9036 },
    { lat: -2.2635, lon: 40.9118 },
  ],
};

// Water-borne security exclusion zone off the shoreline (metres from shore fence).
export const WATERSIDE_EXCLUSION_M = 800;

export const AIRPORTS = {
  HKLU: { lat: -2.2524, lon: 40.9131, elev_ft: 20, name: 'Manda (Lamu)' },
  HKML: { lat: -3.2293, lon: 40.1017, name: 'Malindi' },
  HKNW: { lat: -1.3217, lon: 36.8148, name: 'Nairobi Wilson' },
  HKJK: { lat: -1.3192, lon: 36.9278, name: 'Nairobi JKIA' },
  HKMO: { lat: -4.0348, lon: 39.5942, name: 'Mombasa' },
};

export const CIVIL_OPERATORS = [
  { prefix: 'JMA', name: 'Jambojet', types: ['DH8D'], from: ['HKJK'], hexBase: 0x506100 },
  { prefix: 'SLK', name: 'Safarilink', types: ['C208', 'DH8B'], from: ['HKNW', 'HKML'], hexBase: 0x506300 },
  { prefix: 'SKW', name: 'Skyward Express', types: ['DH8C', 'DH8A'], from: ['HKNW', 'HKMO'], hexBase: 0x506500 },
  { prefix: '5Y', name: 'General aviation (charter)', types: ['C208', 'BE20', 'C206'], from: ['HKML', 'HKNW', 'HKMO'], hexBase: 0x506800 },
];

export const OVERFLIGHT_OPERATORS = [
  { prefix: 'UAE', types: ['B77W', 'A388'], hexBase: 0x896100 },
  { prefix: 'QTR', types: ['B788', 'A359'], hexBase: 0x06a100 },
  { prefix: 'ETH', types: ['B789', 'A35K'], hexBase: 0x040100 },
  { prefix: 'KQA', types: ['B788', 'E190'], hexBase: 0x506a00 },
  { prefix: 'FDB', types: ['B38M'], hexBase: 0x896900 },
];

// Friendly units with fixed identity data.
export const UNITS = {
  nomad21: {
    callsign: 'NOMAD 21',
    type: 'MOUNTED PATROL',
    vehicles: [
      { id: 'NOMAD 21A', platform: 'M-ATV', pax: 4, role: 'LEAD' },
      { id: 'NOMAD 21B', platform: 'M-ATV', pax: 4, role: 'PL / C2' },
      { id: 'NOMAD 21C', platform: 'M-ATV', pax: 4, role: 'TRAIL' },
    ],
    pax: 12,
    net: 'TACSAT 2 / PR NET',
    sidc: 'SFGPUCIM---C---',
  },
  lion: {
    callsign: 'LION 6',
    type: 'QUICK REACTION FORCE',
    vehicles: [
      { id: 'LION 11', platform: 'M-ATV', pax: 4, role: 'LEAD' },
      { id: 'LION 12', platform: 'M-ATV', pax: 4, role: 'QRF CDR' },
      { id: 'LION 13', platform: 'MRAP WRECKER', pax: 2, role: 'RECOVERY' },
    ],
    pax: 10,
    sidc: 'SFGPUCIM---C---',
  },
  defender: {
    callsign: 'DEFENDER 3',
    type: 'SECURITY FORCES PATROL',
    platform: 'M1151',
    pax: 3,
    sidc: 'SFGPUUMSE--B---',
  },
  pedro83: { callsign: 'PEDRO 83', platform: 'HH-60W', role: 'PR RECOVERY (LEAD)', sidc: 'SFAPMHH--------', pax_crew: 4, pj: 3 },
  pedro84: { callsign: 'PEDRO 84', platform: 'HH-60W', role: 'PR RECOVERY (WING) / CASEVAC', sidc: 'SFAPMHH--------', pax_crew: 4, pj: 3 },
  dagger51: { callsign: 'DAGGER 51', platform: 'MQ-9A', role: 'ISR / OVERWATCH', sidc: 'SFAPMFQ--------' },
};

export const ISOLATED_PERSONNEL = [
  {
    isop_id: 'ISOP-01',
    battle_roster: 'KM4417',
    grade: 'E-6',
    role: 'Dismount team leader, NOMAD 21C',
    unit: 'NOMAD 21',
    blood_type: 'O POS',
    devices: { primary: 'CSEL (AN/PRQ-7)', secondary: 'Dismount PLI device' },
  },
  {
    isop_id: 'ISOP-02',
    battle_roster: 'JD2290',
    grade: 'E-4',
    role: 'Dismount rifleman, NOMAD 21C',
    unit: 'NOMAD 21',
    blood_type: 'A NEG',
    devices: { primary: '406 MHz PLB', secondary: 'Dismount PLI device' },
  },
];

// Geometry of the incident area relative to the incident point (metres east, north).
export const INCIDENT_GEOMETRY = {
  isopLastKnownPli: { e: -320, n: 140 },
  isopHide: { e: -1020, n: 360 },
  hlz: { e: -1180, n: 190, name: 'HLZ KUDU' },
  hostileContact: { e: 60, n: 420 },
  hostileRally: { e: -1900, n: 1650 },
  sarsatFirstFix: { e: -2700, n: -900 },
  ip: { brg_from_base_offset: -8, dist_before_m: 7000, name: 'IP ORYX' },
};

export const FEED_RATES_MS = {
  air_surveillance: 2000,
  ground_surveillance_radar: 1000,
  perimeter_ids: 2000,
  eo_ir: 2000,
  maritime: 5000,
  blue_force: 3000,
  isr: 2000,
  satellite: 5000,
  weather: 15000,
  base_status: 10000,
  personnel_recovery: 3000,
  comms: 5000,
};
