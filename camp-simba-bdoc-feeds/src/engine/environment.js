// Environment models: weather (incl. convective cells), sea/tide, SATCOM, GNSS,
// and installation utilities. Continuous values are driven by Ornstein-Uhlenbeck
// processes so they drift smoothly rather than jump.
import {
  clamp, lerp, round, wrap360, distanceM, bearingDeg, offsetM, sunPosition, moonIllumination, FT,
} from '../geo.js';
import { INSTALLATION as B } from '../config.js';
import { localHour } from './ambient.js';

// ------------------------------------------------------------ OU noise

export function ou(w, key, { mean = 0, sigma = 1, tau = 120 }, dt) {
  w.state.ou ??= {};
  let v = w.state.ou[key];
  if (v == null) v = mean + w.rng.gauss(0, sigma * 0.5);
  const theta = 1 / tau;
  v += theta * (mean - v) * dt + sigma * Math.sqrt(2 * theta * dt) * w.rng.gauss(0, 1);
  w.state.ou[key] = v;
  return v;
}

export function ouGet(w, key, fallback = 0) {
  return w.state.ou?.[key] ?? fallback;
}

// ------------------------------------------------------------ storm cell

/** Intensity factor (0..1) of the convective cell at a location. */
export function stormFactor(w, lat, lon) {
  const s = w.state.storm;
  if (!s || s.intensity <= 0) return 0;
  const d = distanceM(lat, lon, s.lat, s.lon);
  // gust front leads the precipitation core
  const core = clamp(1 - d / s.r_m, 0, 1);
  return clamp(core ** 0.8 * s.intensity, 0, 1);
}

/** Advance the convective cell by a block of storyline time (used when fast-forwarding). */
export function advanceStorm(w, seconds) {
  for (let t = 0; t < seconds; t += 10) tickStorm(w, Math.min(10, seconds - t));
}

function tickStorm(w, dtScn) {
  const s = w.state.storm;
  if (!s) return;
  const p = offsetM(s.lat, s.lon, s.vel_e * dtScn, s.vel_n * dtScn);
  s.lat = p.lat;
  s.lon = p.lon;
  if (s.decay) s.intensity = Math.max(0, s.intensity - s.decay * dtScn);
  if (s.growth && s.intensity < s.max) s.intensity = Math.min(s.max, s.intensity + s.growth * dtScn);
  if (s.intensity <= 0.001 && s.decay) w.state.storm = null;
}

// ------------------------------------------------------------ weather

function monsoon(date) {
  const m = date.getUTCMonth() + 1;
  return m >= 11 || m <= 3 ? 'NE' : 'SE';
}

/** Weather at a point (defaults to the installation). */
export function weatherAt(w, lat = B.lat, lon = B.lon) {
  const date = w.nowDate();
  const h = localHour(w);
  const k = w.knobs;
  const ms = monsoon(date);

  // Diurnal baseline
  const T0 = 27.6 + 3.1 * Math.cos((2 * Math.PI * (h - 14.5)) / 24) + ouGet(w, 'temp');
  const Td0 = 23.4 + ouGet(w, 'dew');
  const baseDir = ms === 'NE' ? 45 : 160;
  const seaBreeze = 4 * Math.max(0, Math.cos((2 * Math.PI * (h - 15)) / 24));
  let dir = wrap360(baseDir + ouGet(w, 'wdir'));
  let spd = Math.max(2, (ms === 'NE' ? 10 : 14) + seaBreeze - (h < 6 || h > 21 ? 4 : 0) + ouGet(w, 'wspd'));
  let gust = spd > 16 && ouGet(w, 'gusty') > 0.5 ? spd + 9 : 0;
  let vis = 9999;
  let clouds = [{ cover: ouGet(w, 'cloud') > 0.8 ? 'SCT' : 'FEW', base_ft: Math.round((1800 + ouGet(w, 'cbase') * 300) / 100) * 100 }];
  if (ouGet(w, 'cloud') > 0.3) clouds.push({ cover: 'SCT', base_ft: 9000 });
  let wx = [];
  let precip = 0;
  let T = T0;
  let Td = Math.min(Td0, T0 - 1.5);
  let qnh = 1011.6 + 1.15 * Math.cos((2 * Math.PI * (h - 10)) / 12) + ouGet(w, 'qnh');

  const f = stormFactor(w, lat, lon);
  if (f > 0.02) {
    const s = w.state.storm;
    const outflow = bearingDeg(s.lat, s.lon, lat, lon);
    dir = wrap360(lerp(dir, outflow, clamp(f * 1.5, 0, 1)));
    spd = spd + 22 * f;
    gust = Math.max(gust, spd + 16 * f);
    vis = Math.round(lerp(9999, 1800, f ** 0.7) / 100) * 100;
    T = T0 - 5.5 * f;
    Td = Math.min(Td0 + 0.5, T - 0.4);
    qnh += 2.2 * f;
    const base = Math.round(lerp(2200, 700, f) / 100) * 100;
    clouds = [
      { cover: f > 0.5 ? 'BKN' : 'SCT', base_ft: base, cb: f > 0.3 },
      { cover: f > 0.35 ? 'OVC' : 'BKN', base_ft: Math.round(lerp(8000, 3500, f) / 100) * 100 },
    ];
    precip = round(60 * f ** 1.6, 1);
    if (f > 0.7) wx = ['+TSRA'];
    else if (f > 0.45) wx = ['TSRA'];
    else if (f > 0.25) wx = ['RA'];
    else if (f > 0.08) wx = ['-RA'];
    if (s && distanceM(s.lat, s.lon, lat, lon) < s.r_m * 2.2 && !wx.some((x) => x.includes('TS'))) wx.push('VCTS');
  }

  if (k.weather_mode === 'manual' && lat === B.lat && lon === B.lon) {
    const m = k.weather_manual;
    dir = m.wind_dir;
    spd = m.wind_kt;
    gust = m.gust_kt || 0;
    vis = m.vis_m;
    T = m.temp_c ?? T;
    Td = Math.min(Td, T - 0.5);
    wx = m.precip && m.precip !== 'NONE' ? [m.precip] : [];
    precip = { NONE: 0, '-RA': 1.5, RA: 6, '+RA': 18, TSRA: 22, '+TSRA': 45 }[m.precip] ?? 0;
    clouds = m.ceiling_ft > 0 ? [{ cover: 'BKN', base_ft: m.ceiling_ft, cb: String(m.precip).includes('TS') }] : [{ cover: 'FEW', base_ft: 2000 }];
  }

  const rh = clamp(100 * Math.exp((17.625 * Td) / (243.04 + Td)) / Math.exp((17.625 * T) / (243.04 + T)), 5, 100);
  const ceiling = clouds.filter((c) => c.cover === 'BKN' || c.cover === 'OVC').map((c) => c.base_ft).sort((a, b) => a - b)[0] ?? null;
  return {
    wind_dir_deg: Math.round(dir / 10) * 10 || 360,
    wind_speed_kt: Math.round(spd),
    wind_gust_kt: gust > spd + 5 ? Math.round(gust) : null,
    visibility_m: Math.min(9999, vis),
    weather: wx,
    clouds,
    ceiling_ft: ceiling,
    temp_c: round(T, 1),
    dewpoint_c: round(Td, 1),
    rh_pct: Math.round(rh),
    qnh_hpa: round(qnh, 1),
    precip_rate_mm_hr: precip,
    storm_factor: round(f, 2),
  };
}

export function flightCategory(ceilingFt, visM) {
  const visSm = visM / 1609;
  const c = ceilingFt ?? 99999;
  if (c < 500 || visSm < 1) return 'LIFR';
  if (c < 1000 || visSm < 3) return 'IFR';
  if (c <= 3000 || visSm <= 5) return 'MVFR';
  return 'VFR';
}

export function metar(station, date, wx) {
  const p = (v, n = 2) => String(Math.round(v)).padStart(n, '0');
  const t = `${p(date.getUTCDate())}${p(date.getUTCHours())}${date.getUTCMinutes() < 30 ? '00' : '30'}Z`;
  let wind = `${p(wx.wind_dir_deg, 3)}${p(wx.wind_speed_kt)}${wx.wind_gust_kt ? `G${p(wx.wind_gust_kt)}` : ''}KT`;
  if (wx.wind_speed_kt < 3) wind = '00000KT';
  const vis = wx.visibility_m >= 9999 ? '9999' : p(Math.floor(wx.visibility_m / 100) * 100, 4);
  const cl = wx.clouds.map((c) => `${c.cover}${p(c.base_ft / 100, 3)}${c.cb ? 'CB' : ''}`).join(' ');
  const tt = (v) => (v < 0 ? `M${p(-v)}` : p(v));
  const rmk = wx.weather.length ? ` ${wx.weather.join(' ')}` : '';
  const cavok = wx.visibility_m >= 9999 && !wx.weather.length && (wx.ceiling_ft == null || wx.ceiling_ft >= 5000) && wx.clouds.every((c) => c.base_ft >= 5000);
  const body = cavok ? `${wind} CAVOK` : `${wind} ${vis}${rmk} ${cl}`;
  const trend = wx.storm_factor > 0.05 ? 'TEMPO 2000 TSRA BKN008CB' : 'NOSIG';
  return `${wx.storm_factor > 0.25 ? 'SPECI' : 'METAR'} ${station} ${t} ${body} ${tt(wx.temp_c)}/${tt(wx.dewpoint_c)} Q${p(wx.qnh_hpa, 4)} ${trend}=`;
}

export function wbgt(T, rh) {
  const e = (rh / 100) * 6.105 * Math.exp((17.27 * T) / (237.7 + T));
  return 0.567 * T + 0.393 * e + 3.94;
}

export function heatCategory(wbgtC) {
  const f = (wbgtC * 9) / 5 + 32;
  if (f >= 90) return 5;
  if (f >= 88) return 4;
  if (f >= 85) return 3;
  if (f >= 82) return 2;
  if (f >= 78) return 1;
  return 0;
}

export function densityAltitude(elevFt, qnh, T) {
  const pa = elevFt + (1013.25 - qnh) * 30;
  const isa = 15 - (2 * pa) / 1000;
  return Math.round(pa + 120 * (T - isa));
}

// ------------------------------------------------------------ sea / tide

export function tideAt(w, date = w.nowDate()) {
  const M2 = 12.4206 * 3600e3;
  const moon = moonIllumination(date);
  const spring = Math.abs(Math.cos((moon.age_days / 29.53) * 2 * Math.PI));
  const amp = 0.7 + 0.95 * spring; // half-range (m)
  const ref = Date.UTC(2024, 0, 1, 5, 12); // reference high water (UTC)
  const phase = (((date.getTime() - ref) % M2) + M2) % M2;
  const height = 1.95 + amp * Math.cos((2 * Math.PI * phase) / M2);
  const nextHigh = new Date(date.getTime() + (M2 - phase));
  const nextLow = new Date(date.getTime() + ((M2 / 2 - phase + M2) % M2));
  const rising = phase > M2 / 2;
  return {
    height_m: round(height, 2),
    trend: rising ? 'RISING' : 'FALLING',
    range_m: round(amp * 2, 1),
    cycle: spring > 0.75 ? 'SPRING' : spring < 0.35 ? 'NEAP' : 'MID',
    next_high: { ts: nextHigh.toISOString(), height_m: round(1.95 + amp, 2) },
    next_low: { ts: nextLow.toISOString(), height_m: round(1.95 - amp, 2) },
  };
}

export function seaState(w, wx) {
  const ms = monsoon(w.nowDate());
  let hs = (ms === 'SE' ? 1.6 : 0.8) + ouGet(w, 'swell') * 0.3 + Math.max(0, wx.wind_speed_kt - 15) * 0.08;
  hs = Math.max(0.2, hs);
  const douglas = hs < 0.1 ? 1 : hs < 0.5 ? 2 : hs < 1.25 ? 3 : hs < 2.5 ? 4 : hs < 4 ? 5 : 6;
  return {
    sig_wave_height_m: round(hs, 1),
    douglas_sea_state: douglas,
    swell_dir_deg: ms === 'SE' ? 150 : 60,
    swell_period_s: ms === 'SE' ? 9 : 7,
    sst_c: round(27.9 + ouGet(w, 'sst') * 0.3, 1),
    in_harbour_chop_m: round(Math.min(0.9, wx.wind_speed_kt * 0.03), 1),
  };
}

// ------------------------------------------------------------ tick

export function tickEnvironment(w, dtReal, dtScn) {
  ou(w, 'temp', { mean: 0, sigma: 0.35, tau: 900 }, dtReal);
  ou(w, 'dew', { mean: 0, sigma: 0.5, tau: 1200 }, dtReal);
  ou(w, 'wdir', { mean: 0, sigma: 12, tau: 240 }, dtReal);
  ou(w, 'wspd', { mean: 0, sigma: 1.6, tau: 180 }, dtReal);
  ou(w, 'gusty', { mean: 0.3, sigma: 0.35, tau: 200 }, dtReal);
  ou(w, 'cloud', { mean: 0.35, sigma: 0.4, tau: 1800 }, dtReal);
  ou(w, 'cbase', { mean: 0, sigma: 1, tau: 1800 }, dtReal);
  ou(w, 'qnh', { mean: 0, sigma: 0.25, tau: 1800 }, dtReal);
  ou(w, 'swell', { mean: 0, sigma: 1, tau: 3600 }, dtReal);
  ou(w, 'sst', { mean: 0, sigma: 1, tau: 7200 }, dtReal);
  ou(w, 'sat1', { mean: 0, sigma: 0.25, tau: 60 }, dtReal);
  ou(w, 'sat2', { mean: 0, sigma: 0.2, tau: 60 }, dtReal);
  ou(w, 'satUtil', { mean: 0, sigma: 6, tau: 120 }, dtReal);
  ou(w, 'gnssCn0', { mean: 0, sigma: 0.8, tau: 90 }, dtReal);
  ou(w, 'load', { mean: 0, sigma: 35, tau: 300 }, dtReal);
  ou(w, 'lat', { mean: 0, sigma: 18, tau: 30 }, dtReal);
  tickStorm(w, dtScn);

  // slow consumables
  const st = w.state;
  st.utilities ??= { bulk_fuel_pct: 68 + w.rng.range(-6, 6), water_storage_pct: 74 + w.rng.range(-5, 5), gen_hours: [4172, 3980, 4411, 2210] };
  st.utilities.bulk_fuel_pct = Math.max(5, st.utilities.bulk_fuel_pct - dtReal * 0.00012);
  st.utilities.water_storage_pct = clamp(st.utilities.water_storage_pct + dtReal * w.rng.gauss(0, 0.0008), 40, 96);

  // Lightning warning logic at the airfield (within 5 NM).
  const wx = weatherAt(w);
  const s = st.storm;
  const nearest = s ? Math.max(0, distanceM(B.lat, B.lon, s.lat, s.lon) - s.r_m * 0.55) : Infinity;
  const warn = s && s.intensity > 0.35 && nearest < 9260;
  if (warn && !st.airfield.lightning_warning) {
    st.airfield.lightning_warning = true;
    w.event({ precedence: 'PRIORITY', category: 'WEATHER', title: 'LIGHTNING WARNING - AIRFIELD', text: `Lightning observed within 5 NM of the airfield. Suspend refueling, arming and outdoor maintenance. ${wx.weather.join(' ')} vis ${wx.visibility_m} m.`, source: 'WEATHER FLIGHT' });
  } else if (!warn && st.airfield.lightning_warning && (!s || nearest > 12000)) {
    st.airfield.lightning_warning = false;
    w.event({ precedence: 'ROUTINE', category: 'WEATHER', title: 'LIGHTNING WARNING CANCELLED', text: 'No lightning within 5 NM for 15 minutes. Lightning warning cancelled; resume normal airfield operations.', source: 'WEATHER FLIGHT' });
  }
  st.airfield.rsc = wx.precip_rate_mm_hr > 0.5 ? 'WET' : st.airfield.rsc === 'WET' && w.rng.chance(dtReal / 900) ? 'DRY' : st.airfield.rsc;
}

export { sunPosition, moonIllumination, FT };
