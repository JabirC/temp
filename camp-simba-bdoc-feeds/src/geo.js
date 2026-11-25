// Geodesy, astronomy and formatting helpers.
import mgrs from 'mgrs';

const R_EARTH = 6371008.8; // metres
export const DEG = Math.PI / 180;
export const KT = 0.514444; // m/s per knot
export const FT = 0.3048; // m per foot
export const NM = 1852; // m per nautical mile

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const wrap360 = (d) => ((d % 360) + 360) % 360;
export const round = (v, n = 0) => {
  const f = 10 ** n;
  return Math.round(v * f) / f;
};

export function distanceM(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dp = (lat2 - lat1) * DEG;
  const dl = (lon2 - lon1) * DEG;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * DEG;
  const p2 = lat2 * DEG;
  const dl = (lon2 - lon1) * DEG;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return wrap360(Math.atan2(y, x) / DEG);
}

export function destination(lat, lon, brgDeg, distM) {
  const d = distM / R_EARTH;
  const b = brgDeg * DEG;
  const p1 = lat * DEG;
  const l1 = lon * DEG;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: p2 / DEG, lon: ((l2 / DEG + 540) % 360) - 180 };
}

/** Offset a point by metres east / north (flat-earth, fine for < 50 km). */
export function offsetM(lat, lon, eastM, northM) {
  const dLat = northM / 111320;
  const dLon = eastM / (111320 * Math.cos(lat * DEG));
  return { lat: lat + dLat, lon: lon + dLon };
}

/** Metres east / north of a point relative to an origin. */
export function enu(originLat, originLon, lat, lon) {
  return {
    e: (lon - originLon) * 111320 * Math.cos(originLat * DEG),
    n: (lat - originLat) * 111320,
  };
}

export function toMgrs(lat, lon, precision = 5) {
  try {
    const s = mgrs.forward([lon, lat], precision);
    // 37MGT1287061506 -> 37M GT 12870 61506
    const m = s.match(/^(\d{1,2}[C-X])([A-Z]{2})(\d+)$/);
    if (!m) return s;
    const half = m[3].length / 2;
    return `${m[1]} ${m[2]} ${m[3].slice(0, half)} ${m[3].slice(half)}`;
  } catch {
    return null;
  }
}

export function pointInPolygon(lat, lon, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = [poly[i].lat, poly[i].lon];
    const [yj, xj] = [poly[j].lat, poly[j].lon];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Distance (m) from a point to the closest edge of a polygon, plus closest edge index. */
export function distanceToPolygonEdge(lat, lon, poly) {
  let best = { d: Infinity, idx: -1 };
  const o = poly[0];
  const p = enu(o.lat, o.lon, lat, lon);
  for (let i = 0; i < poly.length; i++) {
    const a = enu(o.lat, o.lon, poly[i].lat, poly[i].lon);
    const b = enu(o.lat, o.lon, poly[(i + 1) % poly.length].lat, poly[(i + 1) % poly.length].lon);
    const abx = b.e - a.e;
    const aby = b.n - a.n;
    const t = clamp(((p.e - a.e) * abx + (p.n - a.n) * aby) / (abx * abx + aby * aby || 1), 0, 1);
    const cx = a.e + t * abx;
    const cy = a.n + t * aby;
    const d = Math.hypot(p.e - cx, p.n - cy);
    if (d < best.d) best = { d, idx: i };
  }
  return best;
}

// ---------------------------------------------------------------- astronomy

/** Solar elevation / azimuth (NOAA simplified). */
export function sunPosition(date, lat, lon) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = wrap360(280.46 + 0.9856474 * n);
  const g = wrap360(357.528 + 0.9856003 * n) * DEG;
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda));
  const gmst = wrap360(280.46061837 + 360.98564736629 * n);
  const lst = wrap360(gmst + lon) * DEG;
  const ha = lst - ra;
  const phi = lat * DEG;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(ha));
  return { elevation: el / DEG, azimuth: wrap360(az / DEG) };
}

/** Approximate lunar phase and illumination fraction. */
export function moonIllumination(date) {
  const synodic = 29.530588853;
  const ref = Date.UTC(2000, 0, 6, 18, 14) / 86400000;
  const age = (((date.getTime() / 86400000 - ref) % synodic) + synodic) % synodic;
  const phaseAngle = (age / synodic) * 2 * Math.PI;
  const illum = (1 - Math.cos(phaseAngle)) / 2;
  const names = ['NEW', 'WAXING CRESCENT', 'FIRST QUARTER', 'WAXING GIBBOUS', 'FULL', 'WANING GIBBOUS', 'LAST QUARTER', 'WANING CRESCENT'];
  const idx = Math.floor(((age / synodic) * 8 + 0.5)) % 8;
  return { age_days: round(age, 1), illumination_pct: Math.round(illum * 100), phase: names[idx] };
}

/** Find today's sunrise/sunset (UTC ISO) by scanning solar elevation at 1-min resolution. */
export function sunTimes(date, lat, lon) {
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0) - 3 * 3600 * 1000; // local midnight EAT
  let prev = sunPosition(new Date(start), lat, lon).elevation;
  const out = { sunrise: null, sunset: null, bmnt: null, eent: null };
  for (let m = 1; m <= 1440; m++) {
    const t = new Date(start + m * 60000);
    const el = sunPosition(t, lat, lon).elevation;
    if (prev < -12 && el >= -12 && !out.bmnt) out.bmnt = t.toISOString();
    if (prev < -0.833 && el >= -0.833 && !out.sunrise) out.sunrise = t.toISOString();
    if (prev >= -0.833 && el < -0.833 && !out.sunset) out.sunset = t.toISOString();
    if (prev >= -12 && el < -12 && !out.eent) out.eent = t.toISOString();
    prev = el;
  }
  return out;
}

// ---------------------------------------------------------------- formatting

/** Military date-time group, e.g. 141530ZJUN25 */
export function dtg(date = new Date()) {
  const mon = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][date.getUTCMonth()];
  const p = (v) => String(v).padStart(2, '0');
  return `${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}Z${mon}${String(date.getUTCFullYear()).slice(2)}`;
}

export function isoNow(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, (m) => m); // keep ms
}

export function fmtLatLon(lat, lon) {
  const f = (v, pos, neg) => {
    const a = Math.abs(v);
    const d = Math.floor(a);
    const m = (a - d) * 60;
    return `${String(d).padStart(pos === 'E' ? 3 : 2, '0')}°${m.toFixed(3).padStart(6, '0')}'${v >= 0 ? pos : neg}`;
  };
  return `${f(lat, 'N', 'S')} ${f(lon, 'E', 'W')}`;
}

/** Standard position block used in every feed. */
export function pos(lat, lon, extra = {}) {
  return { lat: round(lat, 6), lon: round(lon, 6), mgrs: toMgrs(lat, lon), ...extra };
}

// ---------------------------------------------------------------- deterministic RNG

export function makeRng(seed = 1) {
  let a = seed >>> 0;
  const rnd = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  rnd.range = (lo, hi) => lo + (hi - lo) * rnd();
  rnd.int = (lo, hi) => Math.floor(lo + (hi - lo + 1) * rnd());
  rnd.pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  rnd.chance = (p) => rnd() < p;
  rnd.gauss = (mu = 0, sigma = 1) => {
    const u = 1 - rnd();
    const v = rnd();
    return mu + sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  rnd.hex = (n) => Array.from({ length: n }, () => '0123456789ABCDEF'[Math.floor(rnd() * 16)]).join('');
  return rnd;
}
