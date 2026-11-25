// Feed builders. Each feed turns current world state into the payload a real
// sensor / system gateway would publish. Envelope is added by the hub.
import {
  distanceM, bearingDeg, destination, offsetM, toMgrs, pos, round, clamp, wrap360, KT, FT, NM,
  sunPosition, moonIllumination, sunTimes, pointInPolygon, distanceToPolygonEdge, enu,
} from './geo.js';
import {
  INSTALLATION as B, TOWERS, AIR_SENSORS, PERIMETER, SITES, ISOLATED_PERSONNEL, WATERSIDE_EXCLUSION_M,
  FEED_RATES_MS, UNITS,
} from './config.js';
import {
  weatherAt, flightCategory, metar, wbgt, heatCategory, densityAltitude, tideAt, seaState, stormFactor, ouGet,
} from './engine/environment.js';
import { localHour } from './engine/ambient.js';
import { compass } from './engine/sensors.js';

const iso = (ms) => new Date(ms).toISOString();
const ageS = (w, isoTs) => (isoTs ? Math.max(0, Math.round((w.now() - Date.parse(isoTs)) / 1000)) : null);
const kt = (mps) => round(mps / KT, 0);
const kph = (mps) => round(mps * 3.6, 1);
const ft = (m) => Math.round(m / FT);

function trackNo(w, e, prefix, start) {
  e.meta.tns ??= {};
  e.meta.tns[prefix] ??= w.nextId(prefix, start);
  return e.meta.tns[prefix];
}

function noisy(w, lat, lon, sigmaM) {
  if (!sigmaM) return { lat, lon };
  return destination(lat, lon, w.rng.range(0, 360), Math.abs(w.rng.gauss(0, sigmaM)));
}

function lightCondition(el) {
  if (el > 0) return 'DAY';
  if (el > -6) return 'CIVIL TWILIGHT';
  if (el > -12) return 'NAUTICAL TWILIGHT';
  return 'NIGHT';
}

// ====================================================================== AIR

function airSurveillance(w) {
  const asr = AIR_SENSORS.asr;
  const cu = AIR_SENSORS.cuas_radar;
  const tracks = [];
  for (const e of w.entities.values()) {
    if (e.domain !== 'AIR') continue;
    const d = distanceM(asr.lat, asr.lon, e.lat, e.lon);
    const airborne = e.alt_m > 8 || e.kind === 'uas';
    if (!airborne) continue;
    let sources = [];
    let err = 0;
    if (e.kind === 'uas') {
      if (!e.meta.cuas_state || e.meta.cuas_state === 'LOST') continue;
      sources = ['CUAS-RADAR'];
      if (e.meta.cuas_state !== 'DETECTED') sources.push('CUAS-RF', 'EO/IR');
      err = 6;
    } else {
      const inAsr = d < asr.range_nm * NM;
      if (inAsr) sources.push('PSR');
      if (e.meta.adsb && d < 250000) sources.push('ADS-B');
      if (inAsr && e.meta.squawk) sources.push('SSR');
      if (e.affiliation === 'FRIEND') sources.push(e.id.startsWith('DAGGER') ? 'C2-LINK' : 'IFF-M5');
      if (!sources.length) continue;
      err = sources.includes('ADS-B') || sources.includes('C2-LINK') ? 8 : 90 + d * 0.0015;
    }
    const p = noisy(w, e.lat, e.lon, err);
    const t = {
      track_number: trackNo(w, e, e.kind === 'uas' ? 'TN7' : 'TN4', e.kind === 'uas' ? 1001 : 1201),
      identity: e.affiliation,
      sidc: e.sidc,
      callsign: e.callsign ?? null,
      sources,
      position: pos(p.lat, p.lon),
      alt_ft: e.kind === 'uas' ? null : Math.round(ft(e.alt_m) / 100) * 100,
      alt_agl_m: e.kind === 'uas' ? Math.round(e.alt_m) : undefined,
      ground_speed_kt: kt(e.spd),
      track_deg: Math.round(e.hdg),
      vertical_rate_fpm: Math.round((e.vs / FT) * 60 / 50) * 50,
      range_nm: round(d / NM, 1),
      bearing_deg: Math.round(bearingDeg(B.lat, B.lon, e.lat, e.lon)),
      position_error_m: Math.round(err),
      last_update_s: sources.includes('PSR') && !sources.includes('ADS-B') ? round(w.rng.range(0, asr.rotation_s), 1) : round(w.rng.range(0, 1.2), 1),
    };
    if (e.kind === 'aircraft' && e.affiliation === 'NEUTRAL') {
      Object.assign(t, {
        icao24: e.meta.icao24,
        squawk: e.meta.squawk,
        aircraft_type: e.meta.type,
        operator: e.meta.operator,
        origin: e.meta.origin,
        destination: e.meta.destination,
        flight_rules: e.meta.flight_rules,
        category: e.meta.type?.startsWith('C2') || e.meta.type === 'C206' ? 'A1 (LIGHT)' : 'A3 (LARGE)',
      });
    }
    if (e.affiliation === 'FRIEND' && e.kind === 'aircraft') {
      Object.assign(t, { platform: e.meta.platform, mission: e.meta.mission ?? null, status: e.status, mode5: 'VALID', squawk: e.id.startsWith('PEDRO') ? '4' + (e.id.endsWith('3') ? '621' : '622') : null });
    }
    if (e.kind === 'uas') {
      Object.assign(t, {
        classification: e.meta.cuas_state === 'DETECTED' ? 'SMALL UAS (UNCLASSIFIED TYPE)' : 'GROUP 1 UAS - COTS QUADCOPTER',
        cuas_state: e.meta.cuas_state,
        rcs_dbsm: round(10 * Math.log10(e.meta.rcs_m2), 1),
        range_from_cuas_m: Math.round(distanceM(cu.lat, cu.lon, e.lat, e.lon)),
        distance_to_perimeter_m: Math.round(pointInPolygon(e.lat, e.lon, PERIMETER) ? 0 : distanceToPolygonEdge(e.lat, e.lon, PERIMETER).d),
        rf: e.meta.rf ?? null,
      });
    }
    tracks.push(t);
  }
  tracks.sort((a, b) => a.range_nm - b.range_nm);
  const cuasState = w.state.cuas;
  return {
    source: { system: 'INSTALLATION AIR PICTURE (FUSED)', sensors: [asr.id, cu.id, AIR_SENSORS.cuas_rf.id, 'ADS-B GS-1'] },
    data: {
      sensors: [
        { id: asr.id, type: 'AIRFIELD SURVEILLANCE RADAR', status: 'OPERATIONAL', rotation_s: asr.rotation_s, range_nm: asr.range_nm, position: pos(asr.lat, asr.lon) },
        { id: 'ADS-B GS-1', type: 'ADS-B 1090ES GROUND STATION', status: 'OPERATIONAL', range_nm: 135 },
        { id: cu.id, type: 'C-UAS 3D RADAR', status: 'OPERATIONAL', range_m: cu.range_m, position: pos(cu.lat, cu.lon) },
        { id: AIR_SENSORS.cuas_rf.id, type: 'C-UAS RF DETECT / DF', status: 'OPERATIONAL', range_m: AIR_SENSORS.cuas_rf.range_m },
        { id: AIR_SENSORS.cuas_effector.id, type: 'C-UAS RF DEFEAT', status: 'READY', posture: cuasState.posture },
      ],
      cuas_posture: cuasState.posture,
      cuas_engagements: cuasState.engagements.slice(-10),
      airspace: {
        lau_status: w.state.airfield.pr_launch ? 'ACTIVE - MIL ROTARY TRAFFIC ADVISORY N OF HKLU' : 'NORMAL',
        restrictions: w.state.airfield.pr_launch ? ['TEMPORARY ROTARY CORRIDOR MANDA BAY - MSR TUSKER SFC-1500FT'] : [],
      },
      track_count: tracks.length,
      tracks,
    },
  };
}

// ====================================================================== GROUND RADAR

function gsrClass(w, e) {
  if (e.meta.gsr) return e.meta.gsr;
  const r = w.rng();
  let cls;
  let conf;
  if (e.kind === 'animal' || e.kind === 'herd') {
    if (e.kind === 'herd') [cls, conf] = r < 0.8 ? ['ANIMAL (LARGE) / PERSON MIX', 0.62] : ['UNKNOWN', 0.4];
    else [cls, conf] = r < 0.7 ? ['ANIMAL', round(w.rng.range(0.6, 0.9), 2)] : r < 0.9 ? ['PERSON', round(w.rng.range(0.45, 0.6), 2)] : ['UNKNOWN', 0.35];
  } else if (e.kind === 'dismount' || e.kind === 'group') [cls, conf] = r < 0.88 ? ['PERSON', round(w.rng.range(0.78, 0.96), 2)] : ['UNKNOWN', 0.5];
  else if (e.kind === 'vehicle') [cls, conf] = ['VEHICLE', round(w.rng.range(0.85, 0.99), 2)];
  else if (e.kind === 'vessel') [cls, conf] = ['VESSEL (SMALL)', round(w.rng.range(0.7, 0.95), 2)];
  else [cls, conf] = ['UNKNOWN', 0.3];
  e.meta.gsr = { cls, conf };
  return e.meta.gsr;
}

function groundRadar(w) {
  const radars = TOWERS.filter((t) => t.gsr);
  const dets = [];
  const wx = weatherAt(w);
  const rainLoss = clamp(1 - wx.precip_rate_mm_hr / 80, 0.55, 1);
  for (const e of w.entities.values()) {
    if (e.domain === 'AIR') continue;
    if (e.domain === 'SEA' && e.meta.length_m > 40) continue;
    if (e.meta?.aboard) continue;
    let best = null;
    for (const r of radars) {
      const d = distanceM(r.lat, r.lon, e.lat, e.lon);
      const maxR = (e.kind === 'vehicle' ? 8000 : e.domain === 'SEA' ? 6000 : 4500) * rainLoss;
      if (d < maxR && (!best || d < best.d)) best = { r, d };
    }
    if (!best) continue;
    if (e.spd < 0.15 && !e.meta.gsr_seen) continue; // stationary clutter is filtered until first motion
    e.meta.gsr_seen = true;
    if (e.spd < 0.15 && w.rng.chance(0.5)) continue; // intermittent on stationary targets
    const c = gsrClass(w, e);
    const err = 6 + best.d * 0.004;
    const p = noisy(w, e.lat, e.lon, err);
    const inside = pointInPolygon(e.lat, e.lon, PERIMETER);
    const fenceD = inside ? 0 : distanceToPolygonEdge(e.lat, e.lon, PERIMETER).d;
    const zone = inside ? 'INSIDE PERIMETER' : fenceD < 300 ? 'INNER (<300 M)' : fenceD < 1000 ? 'MIDDLE (300-1000 M)' : 'OUTER (>1000 M)';
    const correlated = e.affiliation === 'FRIEND' ? `${e.callsign ?? e.id} (PLI)` : e.domain === 'SEA' && e.meta.ais ? `AIS ${e.meta.mmsi}` : null;
    const alarm = !correlated && !inside && fenceD < 300 && (c.cls === 'PERSON' || c.cls === 'VEHICLE' || c.cls === 'UNKNOWN');
    dets.push({
      detection_id: trackNo(w, e, 'G', 3001),
      radar_id: best.r.gsr,
      range_m: Math.round(best.d),
      azimuth_deg: round(bearingDeg(best.r.lat, best.r.lon, e.lat, e.lon), 1),
      position: pos(p.lat, p.lon),
      speed_mps: round(e.spd, 1),
      heading_deg: Math.round(e.hdg),
      radial_velocity_mps: round(-e.spd * Math.cos(((e.hdg - bearingDeg(e.lat, e.lon, best.r.lat, best.r.lon)) * Math.PI) / 180), 1),
      rcs_dbsm: round(10 * Math.log10(e.meta.rcs_m2 ?? 1) + w.rng.gauss(0, 1.2), 1),
      classification: c.cls,
      class_confidence: c.conf,
      count_estimate: !e.meta.count ? '1' : e.meta.count > 6 ? 'MULTIPLE (6+)' : e.meta.count > 2 ? `${e.meta.count - 1}-${e.meta.count + 1}` : String(e.meta.count),
      zone,
      distance_to_fence_m: Math.round(fenceD),
      correlated_with: correlated,
      alarm,
      position_error_m: Math.round(err),
    });
  }
  dets.sort((a, b) => a.distance_to_fence_m - b.distance_to_fence_m);
  return {
    source: { system: 'GROUND SURVEILLANCE RADAR NETWORK', sensors: radars.map((r) => r.gsr) },
    data: {
      radars: radars.map((r) => ({ radar_id: r.gsr, tower: r.id, status: 'OPERATIONAL', mode: 'WIDE AREA SURVEILLANCE', sector_deg: r.sector, instrumented_range_m: 5000, rain_attenuation_factor: round(rainLoss, 2), position: pos(r.lat, r.lon), detections: dets.filter((d) => d.radar_id === r.gsr).length })),
      detection_count: dets.length,
      alarms: dets.filter((d) => d.alarm).length,
      detections: dets,
    },
  };
}

// ====================================================================== PERIMETER IDS

function perimeterIds(w) {
  const st = w.state;
  const open = st.alarms.filter((a) => a.state !== 'CLEARED');
  const recent = st.alarms.filter((a) => a.state === 'CLEARED').slice(-15).reverse();
  const fmt = (a) => ({
    alarm_id: a.alarm_id,
    source: a.source,
    sensor_id: a.sensor_id,
    zone: a.zone,
    zone_name: a.zone_name,
    state: a.state,
    classification: a.classification,
    opened_at: a.opened_at,
    age_s: ageS(w, a.opened_at),
    assessment: a.assessment,
    assessed_by: a.assessed_by,
    assessing_camera: a.camera,
    cleared_at: a.cleared_at,
    position: pos(a.lat, a.lon),
  });
  return {
    source: { system: 'PERIMETER INTRUSION DETECTION (UGS MESH + FENCE IDS)' },
    data: {
      summary: {
        ugs_nodes_total: st.ugs.length,
        ugs_in_alarm: st.ugs.filter((n) => n.state === 'ALARM').length,
        ugs_faulted: st.ugs.filter((n) => n.state === 'FAULT').length,
        fence_zones_in_alarm: st.fence.filter((z) => z.state === 'ALARM').length,
        open_alarms: open.length,
        nuisance_alarms_last_hr: st.alarms.filter((a) => a.state === 'CLEARED' && /NUISANCE/.test(a.assessment ?? '') && w.now() - a.opened_ms < 3600e3).length,
      },
      ugs_nodes: st.ugs.map((n) => ({
        node_id: n.node_id,
        type: n.type,
        zone: n.zone,
        state: n.state,
        battery_pct: round(n.battery_pct, 1),
        rssi_dbm: n.rssi_dbm + Math.round(w.rng.gauss(0, 1.5)),
        last_alarm: n.last_alarm,
        alarms_24h: n.alarms_24h,
        fault: n.fault ? n.fault_text : null,
        position: pos(n.lat, n.lon),
      })),
      fence_zones: st.fence.map((z) => ({ zone: z.zone, name: z.name, state: z.state, last_event: z.last_event, alarms_24h: z.alarms_24h })),
      alarms_open: open.map(fmt),
      alarms_recent: recent.map(fmt),
    },
  };
}

// ====================================================================== EO/IR

function eoIr(w) {
  const sun = sunPosition(w.nowDate(), B.lat, B.lon);
  const light = lightCondition(sun.elevation);
  const wx = weatherAt(w);
  const faults = w.state.cameraFaults ?? {};
  return {
    source: { system: 'EO/IR TOWER CAMERA NETWORK' },
    data: {
      light_condition: light,
      visibility_m: wx.visibility_m,
      cameras: w.state.cameras.map((c) => {
        const t = TOWERS.find((x) => x.id === c.tower);
        const fault = faults[c.camera_id];
        const mode = fault ? null : light === 'DAY' && wx.visibility_m > 4000 ? 'DAY-TV (HD)' : 'MWIR (WHITE-HOT)';
        const nfov = c.target && c.target.range_m > 1200;
        return {
          camera_id: c.camera_id,
          tower: c.tower,
          tower_name: t.name,
          status: fault ? fault : 'OPERATIONAL',
          stream_id: `${c.camera_id.toLowerCase()}-main`,
          mode,
          fov: fault ? null : c.task === 'SCAN' ? 'WFOV' : nfov ? 'NFOV' : 'MFOV',
          azimuth_deg: fault ? null : round(c.az, 1),
          elevation_deg: fault ? null : c.el,
          task: fault ? 'OFFLINE' : c.task,
          cue_source: c.cue_source,
          target: fault || !c.target
            ? null
            : {
                ref: c.target.id,
                range_m: c.target.range_m,
                position: pos(c.target.lat, c.target.lon),
                classification: c.target.cls,
                tracker: c.task === 'TRACK' ? 'LOCKED' : 'ACQUIRING',
              },
          housing_temp_c: round(38 + ouGet(w, 'temp') + (c.camera_id === 'EOIR-2' ? 4 : 0), 1),
          position: pos(t.lat, t.lon),
        };
      }),
    },
  };
}

// ====================================================================== MARITIME

function maritime(w) {
  const csr = AIR_SENSORS.coastal_radar;
  const tracks = [];
  for (const e of w.entities.values()) {
    if (e.domain !== 'SEA') continue;
    const d = distanceM(csr.lat, csr.lon, e.lat, e.lon);
    const radar = d < csr.range_nm * NM && (e.meta.rcs_m2 ?? 1) * 1e8 / d ** 2 > 0.2;
    const ais = e.meta.ais && d < 40 * NM;
    if (!radar && !ais) continue;
    const sources = [ais && 'AIS', radar && 'COASTAL RADAR'].filter(Boolean);
    const err = ais ? 10 : 25 + d * 0.004;
    const p = noisy(w, e.lat, e.lon, err);
    tracks.push({
      track_number: trackNo(w, e, 'M', 5001),
      sources,
      fused: sources.length > 1,
      identity: e.affiliation,
      sidc: e.sidc,
      name: e.callsign ?? null,
      description: e.label,
      mmsi: e.meta.mmsi ?? null,
      imo: e.meta.imo ?? null,
      radio_callsign: e.meta.radio_callsign ?? null,
      ais_class: e.meta.ais_class ?? null,
      ship_type: e.meta.ship_type ?? null,
      ship_type_text: e.meta.ship_type_text ?? null,
      nav_status: e.meta.nav_status ?? null,
      destination: e.meta.destination ?? null,
      length_m: e.meta.length_m ?? null,
      draught_m: e.meta.draught_m ?? null,
      position: pos(p.lat, p.lon),
      sog_kt: round(e.spd / KT, 1),
      cog_deg: Math.round(e.hdg),
      true_heading_deg: ais ? Math.round(wrap360(e.hdg + w.rng.gauss(0, 2))) : null,
      range_nm: round(d / NM, 2),
      bearing_deg: Math.round(bearingDeg(B.lat, B.lon, e.lat, e.lon)),
      distance_to_shore_fence_m: e.meta.dist_to_shore_fence_m ?? null,
      in_waterside_exclusion_zone: !!e.meta.in_exclusion,
      partner_force: !!e.meta.partner,
      position_error_m: Math.round(err),
    });
  }
  tracks.sort((a, b) => (a.distance_to_shore_fence_m ?? 1e9) - (b.distance_to_shore_fence_m ?? 1e9));
  const wx = weatherAt(w);
  return {
    source: { system: 'COASTAL SURVEILLANCE (RADAR + AIS)', sensors: [csr.id, 'AIS-RX-1'] },
    data: {
      sensors: [
        { id: csr.id, type: 'X-BAND COASTAL SURVEILLANCE RADAR', status: 'OPERATIONAL', range_nm: csr.range_nm, sea_clutter: wx.wind_speed_kt > 18 ? 'HIGH' : 'MODERATE', rain_clutter: wx.precip_rate_mm_hr > 2 ? 'HIGH' : 'LOW' },
        { id: 'AIS-RX-1', type: 'AIS RECEIVER (CLASS A/B)', status: 'OPERATIONAL', range_nm: 40 },
      ],
      waterside_exclusion_zone: { standoff_m: WATERSIDE_EXCLUSION_M, violations_active: tracks.filter((t) => t.in_waterside_exclusion_zone).length },
      track_count: tracks.length,
      tracks,
    },
  };
}

// ====================================================================== BLUE FORCE

function blueForce(w) {
  const units = [];
  for (const e of w.entities.values()) {
    if (e.affiliation !== 'FRIEND') continue;
    if (e.meta.aboard) continue;
    const isIsop = !!e.meta.isop;
    const pliUp = e.meta.pli !== false;
    if (isIsop && !pliUp) {
      units.push({
        uid: trackNo(w, e, 'BFT-', 2101),
        callsign: e.callsign,
        unit: e.meta.unit,
        platform: 'DISMOUNT',
        sidc: e.sidc,
        pli_source: 'DISMOUNT EUD',
        pli_status: 'STALE - NO REPORT',
        position: pos(e.meta.pli_last?.lat ?? e.lat, e.meta.pli_last?.lon ?? e.lon),
        pli_age_s: ageS(w, e.meta.pli_lost_at),
        status: 'PLI LOST',
      });
      continue;
    }
    const air = e.domain === 'AIR';
    const sea = e.domain === 'SEA';
    units.push({
      uid: trackNo(w, e, 'BFT-', 2101),
      callsign: e.callsign ?? e.id,
      unit: e.meta.unit ?? (air ? e.meta.role : sea ? 'KENYA NAVY (PARTNER)' : null),
      platform: e.meta.platform ?? (isIsop ? 'DISMOUNT' : sea ? 'PATROL CRAFT' : null),
      role: e.meta.role ?? null,
      sidc: e.sidc,
      pli_source: air ? (e.id.startsWith('DAGGER') ? 'C2 LINK' : 'BFT-AIR / IFF') : sea ? 'PARTNER LIAISON' : isIsop ? 'DISMOUNT EUD' : 'BFT-2',
      pli_status: 'CURRENT',
      position: pos(e.lat, e.lon),
      alt_ft: air ? Math.round(ft(e.alt_m) / 10) * 10 : undefined,
      speed_kph: kph(e.spd),
      heading_deg: Math.round(e.hdg),
      status: e.status,
      pax: e.meta.pax ?? (air && e.meta.crew ? e.meta.crew + (e.meta.pj ?? 0) + (e.meta.pax_onboard ?? 0) : null),
      fuel_pct: e.meta.fuel_pct != null ? round(e.meta.fuel_pct, 0) : undefined,
      fuel_lbs: e.meta.fuel_lbs ?? undefined,
      last_waypoint: e.lastWaypoint ?? undefined,
      damage: e.meta.damage ?? undefined,
      pli_age_s: round(w.rng.range(0.5, air ? 3 : 9), 1),
    });
  }
  // QRF readiness detail
  return {
    source: { system: 'BLUE FORCE TRACKING / PLI AGGREGATOR' },
    data: {
      unit_count: units.length,
      qrf: { ...w.state.qrf },
      accountability: {
        nomad21: w.state.accountability.nomad21,
      },
      units,
    },
  };
}

// ====================================================================== ISR

function isr(w) {
  const d = w.get('DAGGER 51');
  if (!d) return { source: { system: 'ISR' }, data: { status: 'NO ISR ON STATION' } };
  const st = w.state.isr;
  const link = st.link;
  const lost = link === 'LOST LINK';
  const inc = w.state.incident;
  // Sensor point of interest
  let spi = null;
  let spiDesc = null;
  const isop1 = w.get('ISOP-01');
  if (st.spi_target === 'AP' && inc) {
    spi = inc.ap;
    spiDesc = 'NOMAD 21 CONTACT AREA';
  } else if (st.spi_target === 'SEARCH' && inc) {
    const t = (w.now() / 1000) % 240;
    const ring = 150 + (t / 240) * 600;
    const lkp = offsetM(inc.ap.lat, inc.ap.lon, -320, 140);
    spi = destination(lkp.lat, lkp.lon, (t * 6) % 360, ring);
    spiDesc = 'EXPANDING SQUARE SEARCH FROM LKP';
  } else if (st.spi_target === 'ISOP' && isop1) {
    const p83 = w.get('PEDRO 83');
    spi = { lat: isop1.lat, lon: isop1.lon };
    spiDesc = isop1.meta.aboard ? 'PEDRO 83 EGRESS' : p83 && p83.beh?.tag === 'p83_landed_hlz' ? 'HLZ KUDU / PEDRO 83 APPROACH' : 'ISOP POSITION';
  } else {
    spi = { lat: d.beh?.lat ?? d.lat, lon: d.beh?.lon ?? d.lon };
    spiDesc = 'NAI 4 - MSR TUSKER NORTH';
  }
  const slant = spi ? Math.hypot(distanceM(d.lat, d.lon, spi.lat, spi.lon), d.alt_m) : null;
  const sun = sunPosition(w.nowDate(), d.lat, d.lon);
  const wxAc = weatherAt(w, d.lat, d.lon);
  const movers = [];
  if (st.gmti && !lost) {
    for (const e of w.entities.values()) {
      if (e.domain !== 'GROUND' || e.meta?.aboard) continue;
      if (distanceM(d.lat, d.lon, e.lat, e.lon) > 15000) continue;
      if (e.spd < 0.45) continue;
      const n = e.kind === 'group' ? Math.max(1, Math.round(e.meta.count / 3)) : 1;
      for (let i = 0; i < n; i++) {
        const p = noisy(w, ...Object.values(offsetM(e.lat, e.lon, i * 18 - 18, i * 12)), 15);
        movers.push({
          mover_id: `${trackNo(w, e, 'MTI-', 601)}${n > 1 ? `.${i + 1}` : ''}`,
          position: pos(p.lat, p.lon),
          speed_kph: kph(e.spd + w.rng.gauss(0, 0.1)),
          heading_deg: Math.round(e.hdg),
          class: e.kind === 'vehicle' ? 'WHEELED VEHICLE' : 'DISMOUNT',
          count_est: e.kind === 'group' ? `${Math.max(2, Math.round(e.meta.count / n) - 1)}-${Math.round(e.meta.count / n) + 1}` : e.meta.isop ? '1' : undefined,
          correlation: e.affiliation === 'FRIEND' ? `FRIENDLY (${e.callsign ?? e.id})` : e.affiliation,
        });
      }
    }
  }
  const fuelHrs = round((d.meta.fuel_lbs ?? 2150) / (d.meta.burn_pph ?? 118), 2);
  return {
    source: { system: 'ISR PLATFORM GATEWAY', platform: 'DAGGER 51 (MQ-9A)' },
    data: {
      callsign: 'DAGGER 51',
      platform: 'MQ-9A',
      mission_number: d.meta.mission,
      tasking: st.tasking,
      status: d.status,
      position: pos(d.lat, d.lon),
      alt_ft: Math.round(ft(d.alt_m) / 10) * 10,
      ktas: kt(d.spd),
      heading_deg: Math.round(d.hdg),
      fuel_lbs: Math.round(d.meta.fuel_lbs),
      endurance_remaining: `${Math.floor(fuelHrs)}+${String(Math.round((fuelHrs % 1) * 60)).padStart(2, '0')}`,
      weather_at_aircraft: { icing: wxAc.storm_factor > 0.4 ? 'LIGHT-MOD IN CLOUD' : 'NONE', turbulence: wxAc.storm_factor > 0.3 ? 'MODERATE' : 'LIGHT' },
      link: {
        state: link,
        primary: 'Ku SATCOM (BLOS)',
        secondary: 'C-BAND LOS',
        latency_ms: lost ? null : link === 'DEGRADED' ? 2900 + Math.round(w.rng.range(0, 400)) : 1650 + Math.round(w.rng.range(0, 200)),
        margin_db: lost ? null : link === 'DEGRADED' ? round(1.1 + w.rng.range(-0.3, 0.3), 1) : round(5.6 + w.rng.range(-0.4, 0.4), 1),
      },
      sensor: lost
        ? { payload: 'MTS-B', state: 'NO VIDEO (LOST LINK)' }
        : {
            payload: 'MTS-B',
            state: 'STREAMING',
            fmv_stream_id: 'dagger51-fmv-1',
            mode: sun.elevation > 5 && wxAc.storm_factor < 0.5 ? st.mode.replace('IR WHT-HOT', 'EO (DAYTV)') : st.mode,
            fov: st.fov,
            laser: 'SAFE',
            spi: spi ? { ...pos(spi.lat, spi.lon), description: spiDesc } : null,
            slant_range_m: slant ? Math.round(slant) : null,
          },
      klv_0601: lost || !spi
        ? null
        : {
            precision_time_stamp: w.now() * 1000,
            platform_tail_number: 'DAGGER51',
            platform_heading_angle: round(d.hdg, 2),
            platform_pitch_angle: round(w.rng.gauss(0, 0.4), 2),
            platform_roll_angle: round(d.beh?.type === 'orbit' ? 18 + w.rng.gauss(0, 0.6) : w.rng.gauss(0, 1), 2),
            sensor_latitude: round(d.lat, 7),
            sensor_longitude: round(d.lon, 7),
            sensor_true_altitude: round(d.alt_m, 1),
            sensor_horizontal_fov: st.fov === 'NARROW' ? 0.58 : st.fov === 'MEDIUM' ? 2.4 : 8.1,
            sensor_vertical_fov: st.fov === 'NARROW' ? 0.33 : st.fov === 'MEDIUM' ? 1.35 : 4.6,
            sensor_relative_azimuth_angle: round(wrap360(bearingDeg(d.lat, d.lon, spi.lat, spi.lon) - d.hdg), 3),
            sensor_relative_elevation_angle: round(-(Math.atan2(d.alt_m, distanceM(d.lat, d.lon, spi.lat, spi.lon)) * 180) / Math.PI, 3),
            slant_range: round(slant, 1),
            frame_center_latitude: round(spi.lat, 7),
            frame_center_longitude: round(spi.lon, 7),
            frame_center_elevation: 18,
            target_width: st.fov === 'NARROW' ? round(slant * 0.0101, 1) : round(slant * 0.14, 1),
          },
      gmti: {
        state: lost ? 'NO DATA (LOST LINK)' : st.gmti ? 'ACTIVE - DISMOUNT MTI' : 'STANDBY',
        mover_count: movers.length,
        movers,
      },
      observations: st.observations.slice(-20).reverse(),
    },
  };
}

// ====================================================================== SATELLITE

const OVERHEAD_PLATFORMS = [
  { name: 'WORLDVIEW-3', type: 'EO', gsd_m: 0.31, localHour: 10.5 },
  { name: 'SENTINEL-2B', type: 'EO (MULTISPECTRAL)', gsd_m: 10, localHour: 10.4, everyDays: 5 },
  { name: 'SENTINEL-1A', type: 'SAR (C-BAND)', gsd_m: 5, localHour: 18.2, everyDays: 6 },
  { name: 'NOAA-21 (VIIRS)', type: 'THERMAL / FIRE', gsd_m: 375, localHour: 13.5 },
  { name: 'SUOMI-NPP (VIIRS)', type: 'THERMAL / FIRE', gsd_m: 375, localHour: 1.5 },
  { name: 'COMMERCIAL SAR CONSTELLATION', type: 'SAR (X-BAND)', gsd_m: 0.5, localHour: null },
];

function overheadPasses(w) {
  const now = w.now();
  const out = [];
  const day0 = Date.UTC(w.nowDate().getUTCFullYear(), w.nowDate().getUTCMonth(), w.nowDate().getUTCDate());
  const wx = weatherAt(w);
  for (const p of OVERHEAD_PLATFORMS) {
    for (let dd = 0; dd < 3 && out.filter((x) => x.platform === p.name).length < 2; dd++) {
      const dayMs = day0 + dd * 86400e3;
      const dayNum = Math.floor(dayMs / 86400e3);
      if (p.everyDays && dayNum % p.everyDays !== 0) continue;
      const seedJitter = ((dayNum * 9301 + p.name.length * 49297) % 233280) / 233280;
      const lh = p.localHour ?? 2 + seedJitter * 20;
      const t = dayMs + (lh - 3) * 3600e3 + (seedJitter - 0.5) * 40 * 60e3;
      if (t < now - 10 * 60e3) continue;
      out.push({
        platform: p.name,
        sensor_type: p.type,
        pass_start: iso(t),
        pass_end: iso(t + (p.type.startsWith('SAR') ? 60e3 : 420e3)),
        max_elevation_deg: Math.round(45 + seedJitter * 40),
        est_gsd_m: p.gsd_m,
        cloud_cover_forecast_pct: p.type.startsWith('EO') ? clamp(Math.round((wx.clouds.some((c) => c.cover === 'BKN' || c.cover === 'OVC') ? 75 : 20) + seedJitter * 15), 0, 100) : null,
        tasking_status: 'NOT TASKED',
      });
    }
  }
  for (const r of w.state.overhead_tasking) {
    out.push({ platform: r.platform, sensor_type: 'SAR (X-BAND)', pass_start: r.window_start, pass_end: iso(Date.parse(r.window_start) + 60e3), max_elevation_deg: 62, est_gsd_m: 0.5, cloud_cover_forecast_pct: null, tasking_status: r.status, request_id: r.request_id });
  }
  return out.sort((a, b) => a.pass_start.localeCompare(b.pass_start)).slice(0, 10);
}

function ambientFires(w) {
  if (w.state.thermal_anomalies) return w.state.thermal_anomalies;
  const r = w.rng;
  const n = r.int(1, 4);
  const list = [];
  for (let i = 0; i < n; i++) {
    const p = offsetM(-2.35, 40.7, r.range(-15000, 15000), r.range(-12000, 12000));
    list.push({
      id: `VIIRS-${r.int(100000, 999999)}`,
      source: r.pick(['NOAA-21 VIIRS (I-BAND)', 'NOAA-20 VIIRS (I-BAND)', 'SUOMI-NPP VIIRS (I-BAND)']),
      acq_time: iso(w.now() - r.int(2, 11) * 3600e3),
      lat: round(p.lat, 4),
      lon: round(p.lon, 4),
      mgrs: toMgrs(p.lat, p.lon),
      pixel_km: 0.375,
      bright_ti4_k: round(r.range(320, 345), 1),
      frp_mw: round(r.range(1.2, 9.5), 1),
      confidence: r.pick(['NOMINAL', 'NOMINAL', 'LOW']),
      note: 'Agricultural burning (Mpeketoni / Witu belt)',
    });
  }
  w.state.thermal_anomalies = list;
  return list;
}

function satellite(w) {
  const st = w.state;
  const sf = stormFactor(w, B.lat, B.lon);
  const fadeKu = 8 * sf ** 1.5 + (st.satcom.rain_fade_db ?? 0);
  const fadeX = 1.4 * sf ** 1.5 + (st.satcom.rain_fade_db ?? 0) * 0.15;
  const k = w.knobs;
  const term = (id, band, sat, ebno0, req, fade, ouKey, outage, util) => {
    const ebno = outage ? null : round(ebno0 + ouGet(w, ouKey) - fade + k.satcom_ebno_offset_db, 1);
    const margin = ebno == null ? null : round(ebno - req, 1);
    const state = outage || margin <= 0 ? 'DOWN' : margin < 1.5 ? 'MARGINAL' : margin < 3 ? 'DEGRADED' : 'NOMINAL';
    return { terminal_id: id, band, satellite: sat, state, ebno_db: ebno, required_ebno_db: req, link_margin_db: margin, rain_fade_db: round(fade, 1), tx_power_pct: ebno == null ? 0 : Math.round(clamp(55 + fade * 6, 0, 100)), utilization_pct: ebno == null ? 0 : Math.round(clamp(util, 3, 99)) };
  };
  const s1Degraded = st.satcom.outage || 8 * sf ** 1.5 + (st.satcom.rain_fade_db ?? 0) > 4.5;
  const s1 = term('SATCOM-1', 'Ku', 'COMMERCIAL GEO (IOR)', 10.2, 4.8, fadeKu, 'sat1', st.satcom.outage, 46 + ouGet(w, 'satUtil') + (st.pr ? 18 : 0) - (s1Degraded ? 20 : 0));
  const s2 = term('SATCOM-2', 'X', 'WGS (IOR)', 8.6, 4.2, fadeX, 'sat2', false, 31 + ouGet(w, 'satUtil') * 0.6 + (st.pr ? 14 : 0) + (s1Degraded ? 28 : 0));
  const jnBase = 1.5 + (k.gnss_jn_base_db ?? 0) + Math.abs(ouGet(w, 'gnssCn0')) * 0.3;
  const cn0 = round(44.5 + ouGet(w, 'gnssCn0') - Math.max(0, jnBase - 6) * 0.8, 1);
  const gnssState = jnBase > 20 ? 'DENIED' : jnBase > 10 ? 'DEGRADED' : 'NOMINAL';
  const oaJn = k.gnss_jn_incident_db ?? 0;
  const sarsat = st.sarsat.map((a) => ({ ...a, age_s: ageS(w, a.first_detection) }));
  const fires = [...ambientFires(w), ...(st.thermal_anomalies_incident ?? [])];
  return {
    source: { system: 'SPACE SUPPORT CELL AGGREGATOR' },
    data: {
      satcom: {
        terminals: [
          s1,
          s2,
          { terminal_id: 'BGAN-1', band: 'L', satellite: 'INMARSAT (IOR)', state: 'STANDBY', ebno_db: null, link_margin_db: null, utilization_pct: 0 },
        ],
        tacsat: [
          { net: 'TACSAT 1 - JOC/BDOC C2', band: 'UHF SATCOM (DAMA)', state: 'UP' },
          { net: 'TACSAT 2 - NOMAD 21 / PR NET', band: 'UHF SATCOM (25 kHz dedicated)', state: 'UP' },
          { net: 'MUOS - PEDRO', band: 'UHF MUOS', state: w.get('PEDRO 83')?.status?.includes('ALERT') ? 'STANDBY' : 'UP' },
        ],
      },
      gnss: {
        base_monitor: {
          receiver_id: 'GNSS-MON-1',
          state: gnssState,
          jamming_to_noise_db: round(jnBase, 1),
          spoofing_detected: false,
          avg_cn0_dbhz: cn0,
          satellites_tracked: { GPS: 10 + (Math.floor(w.now() / 600000) % 3), GALILEO: 8, GLONASS: 7, BEIDOU: 11 },
          pdop: round(1.3 + Math.max(0, jnBase - 8) * 0.12 + Math.abs(ouGet(w, 'gnssCn0')) * 0.05, 2),
          position_residual_m: round(0.6 + Math.max(0, jnBase - 8) * 0.4, 1),
        },
        field_reports: oaJn > 0
          ? [{ area: 'PR OA (MSR TUSKER / MILIMANI)', reported_by: 'PEDRO 83 / CSEL GS', jamming_to_noise_db: oaJn, effect: oaJn > 20 ? 'GPS DENIED - INS ONLY' : 'GPS DEGRADED', ts: iso(w.now() - 60e3) }]
          : [],
      },
      sarsat: { mcc: 'USMCC', active_alerts: sarsat.filter((a) => !a.status.startsWith('RESOLVED')).length, alerts: sarsat },
      overhead: { next_passes: overheadPasses(w), collection_requests: st.overhead_tasking },
      thermal_anomalies: fires,
    },
  };
}

// ====================================================================== WEATHER

function weather(w) {
  const date = w.nowDate();
  const wx = weatherAt(w);
  const sun = sunPosition(date, B.lat, B.lon);
  const moon = moonIllumination(date);
  const times = (w.state.sunCache?.day === date.getUTCDate() && w.state.sunCache) || (w.state.sunCache = { day: date.getUTCDate(), ...sunTimes(date, B.lat, B.lon) });
  const wb = wbgt(wx.temp_c, wx.rh_pct);
  const s = w.state.storm;
  const lightning = (() => {
    if (!s || s.intensity < 0.3) return { strikes_30nm_15min: 0, nearest_nm: null, nearest_bearing_deg: null, warning_in_effect: w.state.airfield.lightning_warning };
    const dC = distanceM(B.lat, B.lon, s.lat, s.lon);
    const nearest = Math.max(0, dC - s.r_m * 0.55);
    return {
      strikes_30nm_15min: nearest < 30 * NM ? Math.round(s.intensity * 60 + w.rng.range(0, 10)) : 0,
      nearest_nm: round(nearest / NM, 1),
      nearest_bearing_deg: Math.round(bearingDeg(B.lat, B.lon, s.lat, s.lon)),
      warning_in_effect: w.state.airfield.lightning_warning,
    };
  })();
  const inc = w.state.incident;
  const oa = inc ? weatherAt(w, inc.ap.lat, inc.ap.lon) : null;
  const fc = flightCategory(wx.ceiling_ft, wx.visibility_m);
  return {
    source: { system: 'AUTOMATED WEATHER OBSERVING SYSTEM + WEATHER FLIGHT', station: 'MANDA BAY AWOS' },
    data: {
      station: 'MANDA BAY AWOS',
      observed_at: date.toISOString(),
      current: { ...wx, flight_category: fc },
      metar_hklu: metar('HKLU', date, weatherAt(w, -2.2524, 40.9131)),
      local_obs: metar('SIMBA', date, wx).replace(/^(METAR|SPECI) SIMBA/, 'LOCAL'),
      density_altitude_ft: densityAltitude(B.elevation_ft, wx.qnh_hpa, wx.temp_c),
      heat_stress: { wbgt_c: round(wb, 1), wbgt_f: round((wb * 9) / 5 + 32, 1), heat_category: heatCategory(wb), flag: ['NONE', 'WHITE', 'GREEN', 'YELLOW', 'RED', 'BLACK'][heatCategory(wb)] },
      lightning,
      convection: s
        ? [{
            cell_id: s.id,
            source: 'METEOSAT IODC (10.8um) + LIGHTNING NETWORK',
            position: pos(s.lat, s.lon),
            radius_km: round(s.r_m / 1000, 0),
            cloud_top_temp_c: Math.round(-48 - 30 * s.intensity),
            intensity: s.intensity > 0.7 ? 'STRONG' : s.intensity > 0.4 ? 'MODERATE' : 'WEAK',
            trend: s.decay ? 'DISSIPATING' : s.growth ? 'INTENSIFYING' : 'STEADY',
            motion_deg: Math.round(wrap360((Math.atan2(s.vel_e, s.vel_n) * 180) / Math.PI)),
            motion_kt: round(Math.hypot(s.vel_e, s.vel_n) / KT * w.knobs.tempo, 0),
            distance_from_airfield_nm: round(distanceM(B.lat, B.lon, s.lat, s.lon) / NM, 1),
          }]
        : [],
      astronomy: {
        sun_elevation_deg: round(sun.elevation, 1),
        sun_azimuth_deg: round(sun.azimuth, 1),
        light_condition: lightCondition(sun.elevation),
        bmnt: times.bmnt,
        sunrise: times.sunrise,
        sunset: times.sunset,
        eent: times.eent,
        moon_phase: moon.phase,
        moon_illumination_pct: moon.illumination_pct,
      },
      sea: { ...seaState(w, wx), tide: tideAt(w) },
      objective_area: oa
        ? {
            name: 'PR OA / MSR TUSKER (MILIMANI)',
            position: pos(inc.ap.lat, inc.ap.lon),
            wind: `${String(oa.wind_dir_deg).padStart(3, '0')}/${oa.wind_speed_kt}${oa.wind_gust_kt ? `G${oa.wind_gust_kt}` : ''}KT`,
            visibility_m: oa.visibility_m,
            weather: oa.weather,
            ceiling_ft: oa.ceiling_ft,
            flight_category: flightCategory(oa.ceiling_ft, oa.visibility_m),
            rotary_wing_assessment: oa.visibility_m < 1600 || (oa.ceiling_ft ?? 9999) < 500 ? 'BELOW MINIMUMS' : oa.visibility_m < 5000 || (oa.ceiling_ft ?? 9999) < 1500 ? 'MARGINAL' : 'GO',
          }
        : null,
      forecast_3h: s && !s.decay
        ? `Isolated TSRA moving W across Lamu archipelago. Intermittent BKN010-015CB, vis 3000-5000 m in heavy showers, gusts 30-35 kt. Improving after ${new Date(w.now() + 2.5 * 3600e3 + 3 * 3600e3).toISOString().slice(11, 16).replace(':', '')}L.`
        : 'FEW-SCT020 SCT090, vis > 10 km, winds per monsoon regime. No significant weather.',
    },
  };
}

// ====================================================================== BASE STATUS

function baseStatus(w) {
  const st = w.state;
  const h = localHour(w);
  const u = st.utilities ?? { bulk_fuel_pct: 70, water_storage_pct: 75, gen_hours: [0, 0, 0, 0] };
  const load = Math.round(1120 + 380 * Math.max(0, Math.cos((2 * Math.PI * (h - 15)) / 24)) + ouGet(w, 'load') + (st.pr ? 60 : 0));
  const gf = st.genFault && w.now() - st.genFault.at < 40000 ? st.genFault : null;
  if (st.genFault && !gf && !st.genFault.recovered) {
    st.genFault.recovered = true;
    w.event({ precedence: 'ROUTINE', category: 'UTILITIES', title: 'G4 ONLINE - LOADS RESTORED', text: 'Standby generator G4 synchronized; shed loads restored. G2 locked out pending maintenance.', source: 'POWER PLANT' });
  }
  const g2Out = !!st.genFault;
  const gens = [
    { id: 'G1', rating_kw: 800, status: 'ONLINE' },
    { id: 'G2', rating_kw: 800, status: g2Out ? 'TRIPPED - LOCKED OUT' : 'ONLINE' },
    { id: 'G3', rating_kw: 800, status: 'ONLINE' },
    { id: 'G4', rating_kw: 800, status: g2Out ? (gf ? 'STARTING' : 'ONLINE') : 'STANDBY' },
  ];
  const online = gens.filter((g) => g.status === 'ONLINE');
  gens.forEach((g, i) => {
    g.load_kw = g.status === 'ONLINE' ? Math.round(load / online.length + (i - 1) * 4 + ouGet(w, 'lat') * 0.2 * (i % 2 ? 1 : -1)) : 0;
    g.load_pct = g.status === 'ONLINE' ? Math.round((g.load_kw / g.rating_kw) * 100) : 0;
    g.run_hours = Math.round(u.gen_hours[i] + (w.now() - w.startedAt) / 3600e3);
  });
  const ecpCounts = (st.ecpCounts?.['ECP-1'] ?? []).filter((t) => w.now() - t < 3600e3).length;
  const day = h >= 6.5 && h <= 18.5;
  const sf = stormFactor(w, B.lat, B.lon);
  const s1Down = st.satcom.outage || 8 * sf ** 1.5 + st.satcom.rain_fade_db > 4.5;
  const netLat = (base) => Math.round(base + ouGet(w, 'lat') + (s1Down ? 180 : 0));
  return {
    source: { system: 'INSTALLATION STATUS BOARD' },
    data: {
      installation: B.name,
      fpcon: st.fpcon,
      fpcon_set_at: st.fpcon_set_at,
      installation_status: st.installation_status,
      mass_notification: st.mass_notification,
      defense_posture: {
        towers_manned: `${st.towers.manned}/${st.towers.total}`,
        qrf: { ...st.qrf, redcon_label: `REDCON-${st.qrf.redcon}` },
        cuas_posture: st.cuas.posture,
        pr_alert: st.pr_alert,
      },
      ecps: Object.entries(st.ecp).map(([id, e]) => ({
        ecp_id: id,
        ...e,
        vehicles_last_hr: e.status === 'CLOSED' ? 0 : Math.max(0, (id === 'ECP-1' ? ecpCounts + (day ? 14 : 2) : day ? 6 : 0) - (st.fpcon === 'CHARLIE' ? 5 : 0)),
        pedestrians_last_hr: e.status === 'CLOSED' ? 0 : id === 'ECP-1' ? (day ? 31 : 4) : 0,
        avg_wait_min: e.status === 'CLOSED' ? null : st.fpcon === 'CHARLIE' ? 24 : 6,
        denials_24h: id === 'ECP-1' ? 2 : 0,
      })),
      airfield: {
        status: st.airfield.status,
        runway: { id: '08/26', length_ft: 5700, surface: 'ASPHALT', rsc: st.airfield.rsc },
        helipads: [
          { id: 'PAD-1', occupied_by: padOccupant(w, SITES.pad1) },
          { id: 'PAD-2', occupied_by: padOccupant(w, SITES.pad2) },
        ],
        arff: { category: 'CAT 6', status: 'AVAILABLE', vehicles: 3 },
        lightning_warning: st.airfield.lightning_warning,
        bird_watch_condition: day && (h < 8 || h > 17) ? 'MODERATE' : 'LOW',
        navaids: [{ id: 'TACAN', status: 'OPERATIONAL' }, { id: 'PAPI 26', status: 'OPERATIONAL' }, { id: 'AIRFIELD LIGHTING', status: day ? 'OFF' : 'ON' }],
      },
      power: {
        source: 'ISLANDED PRIME POWER',
        total_load_kw: gf ? Math.round(load * 0.72) : load,
        capacity_online_kw: online.length * 800,
        reserve_pct: Math.round(100 - ((gf ? load * 0.72 : load) / (online.length * 800 || 1)) * 100),
        load_shed: !!gf,
        generators: gens,
        ups: [{ id: 'UPS-BDOC', status: gf ? 'ON BATTERY' : 'ONLINE', runtime_min: gf ? 38 : 45 }, { id: 'UPS-ROLE2', status: gf ? 'ON BATTERY' : 'ONLINE', runtime_min: 60 }],
        bulk_fuel: { product: 'JP-8', capacity_gal: 210000, on_hand_gal: Math.round(210000 * (u.bulk_fuel_pct / 100)), pct: round(u.bulk_fuel_pct, 1), days_of_supply: round((210000 * (u.bulk_fuel_pct / 100)) / 9800, 1) },
      },
      water: { ro_plant: 'ONLINE', production_gal_day: 38500, storage_pct: round(u.water_storage_pct, 1), potable_days_of_supply: round(u.water_storage_pct / 14.5, 1) },
      network: [
        { enclave: 'NIPR', path: s1Down ? 'SATCOM-2 (X) - DEGRADED' : 'SATCOM-1 (Ku)', status: s1Down ? 'DEGRADED' : 'UP', latency_ms: netLat(s1Down ? 980 : 640), utilization_pct: Math.round(clamp(48 + ouGet(w, 'satUtil'), 5, 99)) },
        { enclave: 'SIPR', path: s1Down || st.pr ? 'SATCOM-2 (X)' : 'SATCOM-1 (Ku)', status: 'UP', latency_ms: netLat(660), utilization_pct: Math.round(clamp(36 + ouGet(w, 'satUtil') + (st.pr ? 25 : 0), 5, 99)) },
        { enclave: 'MISSION PARTNER (MPE)', path: 'SATCOM-2 (X)', status: 'UP', latency_ms: netLat(690), utilization_pct: 21 },
        { enclave: 'VoSIP / VoIP', path: 'SATCOM-2 (X)', status: 'UP', latency_ms: netLat(650), utilization_pct: st.pr ? 63 : 28 },
      ],
      medical: { facility: 'ROLE 2', ...st.medical, beds_available: st.medical.beds_total - st.medical.beds_occupied },
      accountability: { nomad21: st.accountability.nomad21 },
    },
  };
}

function padOccupant(w, pad) {
  for (const id of ['PEDRO 83', 'PEDRO 84']) {
    const e = w.get(id);
    if (e && e.alt_m < 5 && distanceM(e.lat, e.lon, pad.lat, pad.lon) < 40) return id;
  }
  return null;
}

// ====================================================================== PERSONNEL RECOVERY

function personnelRecovery(w) {
  const p = w.state.pr;
  if (!p) {
    return {
      source: { system: 'PERSONNEL RECOVERY COORDINATION CELL (PRCC)' },
      data: { status: 'NO ACTIVE INCIDENT', pr_alert: w.state.pr_alert, active_incident: null },
    };
  }
  const inc = w.state.incident;
  const hlz = p.objective_area.hlz;
  const threats = w.list((e) => e.kind === 'group' && (e.affiliation === 'HOSTILE' || e.affiliation === 'SUSPECT'));
  const isops = ISOLATED_PERSONNEL.map((def) => {
    const e = w.get(def.isop_id);
    if (!e) return { ...def, status: 'UNKNOWN' };
    const csel = e.meta.csel;
    const plb = e.meta.plb;
    let best;
    if (e.meta.aboard) best = { source: `ABOARD ${e.meta.aboard}`, lat: e.lat, lon: e.lon, cep_m: 5, ts: iso(w.now()) };
    else if (csel?.reported) best = { source: 'CSEL (GPS)', lat: csel.reported.lat, lon: csel.reported.lon, cep_m: csel.cep_m ?? 12, ts: csel.reported.ts };
    else if (plb?.active) best = { source: 'SARSAT (ENCODED)', lat: e.lat, lon: e.lon, cep_m: 120, ts: plb.last_detect };
    else if (e.meta.pli_last) best = { source: 'LAST DISMOUNT PLI', lat: e.meta.pli_last.lat, lon: e.meta.pli_last.lon, cep_m: 30, ts: e.meta.pli_lost_at };
    else best = { source: 'UNIT REPORT', lat: e.lat, lon: e.lon, cep_m: 50, ts: iso(w.now()) };
    // ISR visual correlation adds a near-truth position when link is up
    const isrEyes = w.state.isr.spi_target === 'ISOP' && w.state.isr.link !== 'LOST LINK' && !e.meta.aboard;
    const nearestThreat = threats.map((t) => ({ t, d: distanceM(t.lat, t.lon, e.lat, e.lon) })).sort((a, b) => a.d - b.d)[0];
    return {
      isop_id: def.isop_id,
      battle_roster: def.battle_roster,
      grade: def.grade,
      role: def.role,
      unit: def.unit,
      blood_type: def.blood_type,
      status: e.status,
      isolated_for_min: inc ? Math.round((w.now() - Date.parse(inc.ts)) / 60000) : null,
      medical: e.meta.medical ?? { category: 'UNKNOWN', injury: null, ambulatory: null },
      best_position: { ...pos(best.lat, best.lon), source: best.source, cep_m: best.cep_m, age_s: ageS(w, best.ts) },
      isr_visual: isrEyes ? { ...pos(e.lat, e.lon), platform: 'DAGGER 51' } : null,
      movement: e.spd > 0.1 && !e.meta.aboard ? { speed_kph: kph(e.spd), heading_deg: Math.round(e.hdg), toward: e.beh?.tag === 'at_hlz' ? 'HLZ KUDU' : null } : null,
      devices: {
        primary: def.devices.primary,
        secondary: def.devices.secondary,
        csel: csel ? { state: csel.active ? 'ACTIVE' : 'OFF', mode: csel.mode, battery_pct: round(csel.battery_pct, 0), gps: csel.gps, last_burst: csel.last_burst, last_message_rx: csel.message, last_message_tx: csel.last_rx ?? null, burst_interval_s: csel.interval_s ?? 150, strobe: csel.strobe ?? 'OFF' } : null,
        plb: plb ? { state: plb.active ? 'TRANSMITTING' : 'OFF (RECOVERED)', hex_id: plb.hex, last_detection: plb.last_detect } : null,
        dismount_pli: e.meta.pli === false ? { state: 'LOST', last_report: e.meta.pli_lost_at } : { state: 'CURRENT' },
      },
      distance_to_hlz_m: hlz && !e.meta.aboard ? Math.round(distanceM(e.lat, e.lon, hlz.lat, hlz.lon)) : null,
      nearest_threat: nearestThreat && !e.meta.aboard ? { ref: nearestThreat.t.id, distance_m: Math.round(nearestThreat.d), bearing_deg: Math.round(bearingDeg(e.lat, e.lon, nearestThreat.t.lat, nearestThreat.t.lon)), direction: compass(bearingDeg(e.lat, e.lon, nearestThreat.t.lat, nearestThreat.t.lon)) } : null,
    };
  });
  const rf = p.recovery_force.map((r) => {
    const id = r.callsign === 'LION 6' ? 'LION 12' : r.callsign;
    const e = w.get(id);
    if (!e) return r;
    const target = r.callsign === 'PEDRO 83' ? hlz : r.callsign === 'PEDRO 84' ? p.objective_area.casevac_lz : inc?.ap;
    const dist = target ? distanceM(e.lat, e.lon, target.lat, target.lon) : null;
    const moving = e.spd > 1;
    return {
      ...r,
      status: e.status,
      position: pos(e.lat, e.lon),
      alt_ft: e.domain === 'AIR' ? Math.round(ft(e.alt_m)) : undefined,
      speed_kt: kt(e.spd),
      distance_to_objective_m: dist ? Math.round(dist) : null,
      eta_min: moving && dist && (e.beh?.type === 'goto' || e.beh?.type === 'route') ? round(dist / e.spd / 60 / w.knobs.tempo, 1) : null,
      pax_onboard: e.meta.pax_onboard ?? undefined,
    };
  });
  const oaWx = inc ? weatherAt(w, hlz?.lat ?? inc.ap.lat, hlz?.lon ?? inc.ap.lon) : null;
  return {
    source: { system: 'PERSONNEL RECOVERY COORDINATION CELL (PRCC)' },
    data: {
      status: p.status,
      incident_id: p.incident_id,
      opened_at: p.opened_at,
      pr_task: p.pr_task,
      task_history: p.task_history,
      duty_status: p.duty_status,
      isolating_event: p.isolating_event,
      isolated_personnel: isops,
      threat: {
        summary: threats.length ? threats.map((t) => `${t.meta.count}x ${t.label} (${t.affiliation})`).join('; ') : 'NO OBSERVED THREAT IN OA',
        elements: threats.map((t) => ({ ref: t.id, affiliation: t.affiliation, count_est: t.meta.count, weapons: t.meta.weapons ?? null, status: t.status, last_observed: w.state.isr.gmti && w.state.isr.link !== 'LOST LINK' ? pos(t.lat, t.lon) : t.meta.reported ? pos(t.meta.reported.lat, t.meta.reported.lon) : null, source: w.state.isr.gmti && w.state.isr.link !== 'LOST LINK' ? 'DAGGER 51 GMTI/FMV' : t.meta.reported?.source ?? null })),
      },
      objective_area: {
        ...p.objective_area,
        weather: oaWx ? { wind: `${oaWx.wind_dir_deg}/${oaWx.wind_speed_kt}${oaWx.wind_gust_kt ? `G${oaWx.wind_gust_kt}` : ''}KT`, visibility_m: oaWx.visibility_m, ceiling_ft: oaWx.ceiling_ft, weather: oaWx.weather, flight_category: flightCategory(oaWx.ceiling_ft, oaWx.visibility_m) } : null,
        illumination: { light: lightCondition(sunPosition(w.nowDate(), B.lat, B.lon).elevation), moon_illumination_pct: moonIllumination(w.nowDate()).illumination_pct },
      },
      recovery_force: rf,
      coordination: p.coordination,
      pr_alert: w.state.pr_alert,
      timeline: p.timeline.slice().reverse(),
    },
  };
}

// ====================================================================== COMMS

function comms(w) {
  const rooms = {};
  for (const m of w.chat) {
    rooms[m.room] ??= { room: m.room, participants: new Set(), last_message_at: null, messages_total: 0 };
    rooms[m.room].participants.add(m.from);
    rooms[m.room].last_message_at = m.ts;
    rooms[m.room].messages_total += 1;
  }
  const lastBy = (pred) => [...w.chat].reverse().find(pred);
  const tac2 = lastBy((m) => m.text.startsWith('[TACSAT 2]'));
  const pr = w.state.pr;
  const isrLost = w.state.isr.link === 'LOST LINK';
  return {
    source: { system: 'C2 COMMUNICATIONS STATUS / CHAT GATEWAY' },
    data: {
      nets: [
        { net: 'BDOC COMMAND NET', medium: 'VHF (SINCGARS)', status: 'UP', last_traffic: lastBy((m) => m.room === '#simba_bdoc')?.ts ?? null },
        { net: 'SECURITY FORCES NET', medium: 'LMR (P25 ENCRYPTED)', status: 'UP', last_traffic: lastBy((m) => m.from === 'BDOC_SF_DESK')?.ts ?? null },
        { net: 'TACSAT 1 - JOC/BDOC C2', medium: 'UHF SATCOM', status: 'UP', last_traffic: lastBy((m) => m.room === '#simba_joc' && m.from !== 'JOC_RTO')?.ts ?? null },
        { net: 'TACSAT 2 - NOMAD 21 / PR NET', medium: 'UHF SATCOM', status: 'UP', last_traffic: tac2?.ts ?? null, last_station: tac2 ? 'NOMAD 21' : null },
        { net: 'PR COMMON (CSEL)', medium: 'UHF SATCOM BURST / LOS', status: pr ? 'GUARDED' : 'MONITOR', last_traffic: w.get('ISOP-01')?.meta?.csel?.last_burst ?? null },
        { net: 'AIR-GROUND (PEDRO / DAGGER)', medium: 'UHF AM / MUOS', status: isrLost ? 'DEGRADED' : 'UP', last_traffic: lastBy((m) => m.from === 'PEDRO_OPS' || m.from.startsWith('D51') || m.from.startsWith('DAGGER'))?.ts ?? null },
        { net: 'MANDA (HKLU) TOWER', medium: 'VHF AM', status: 'MONITOR', last_traffic: null },
        { net: 'MARITIME CH16 / KN LIAISON', medium: 'VHF MARINE', status: 'MONITOR', last_traffic: null },
      ],
      chat_rooms: Object.values(rooms).map((r) => ({ ...r, participants: [...r.participants] })),
      recent_chat: w.chat.slice(-40).reverse(),
    },
  };
}

// ====================================================================== registry

export const FEEDS = {
  air_surveillance: { title: 'Air surveillance (ASR / ADS-B / C-UAS / IFF fused)', build: airSurveillance },
  ground_surveillance_radar: { title: 'Ground surveillance radar detections', build: groundRadar },
  perimeter_ids: { title: 'Perimeter intrusion detection (UGS + fence)', build: perimeterIds },
  eo_ir: { title: 'EO/IR tower cameras', build: eoIr },
  maritime: { title: 'Coastal surveillance (radar + AIS)', build: maritime },
  blue_force: { title: 'Blue force tracking / PLI', build: blueForce },
  isr: { title: 'ISR platform telemetry, FMV metadata and GMTI (DAGGER 51)', build: isr },
  satellite: { title: 'SATCOM, GNSS, COSPAS-SARSAT, overhead collection, thermal anomalies', build: satellite },
  weather: { title: 'Weather, sea state, astronomy, lightning, OA weather', build: weather },
  base_status: { title: 'Installation status (FPCON, ECPs, airfield, power, network, medical)', build: baseStatus },
  personnel_recovery: { title: 'Personnel recovery incident picture (PRCC)', build: personnelRecovery },
  comms: { title: 'C2 nets and chat', build: comms },
};

for (const [k, v] of Object.entries(FEEDS)) v.rate_ms = FEED_RATES_MS[k];

export { UNITS };
