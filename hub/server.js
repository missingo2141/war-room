#!/usr/bin/env node
// ---------------------------------------------------------------
// War Room Hub — one server, many wall iPads.
//
// Zero dependencies: only Node's built-in modules (Node 18+).
//
// iPads open  http://<server>:8080/d/<id>   (e.g. /d/1 ... /d/6)
// You open    http://<server>:8080/admin    to change what they show.
//
// Displays hold a Server-Sent Events connection open. Every change
// you make in the admin is pushed to them instantly; a heartbeat
// every 15s lets them notice a dead connection and reconnect.
// ---------------------------------------------------------------
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Keep the last few hundred log lines in memory so the admin page can show them (Settings → Server log)
const logTail = [];
const STARTED_AT = Date.now();
for (const lvl of ['log', 'error', 'warn']) {
  const orig = console[lvl].bind(console);
  console[lvl] = (...a) => {
    try {
      const line = new Date().toLocaleString('en-AU', { hour12: false }) + '  ' + a.map(x => typeof x === 'string' ? x : x instanceof Error ? (x.stack || x.message) : JSON.stringify(x)).join(' ');
      logTail.push(line); if (logTail.length > 400) logTail.shift();
    } catch (e) { /* never break logging */ }
    orig(...a);
  };
}
// One bad request or timer should not take the whole wall down: log it and keep running
process.on('uncaughtException', e => { console.error('[hub] unexpected error (kept running):', e && e.stack || e); if (e && e.code === 'EADDRINUSE') process.exit(1); });
process.on('unhandledRejection', e => { console.error('[hub] unhandled promise error (kept running):', e && e.stack || e); });

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PIN = process.env.ADMIN_PIN || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
// Drop pictures here (subfolders = albums). Default: a "photos" folder next to "data".
const PHOTOS_DIR = path.resolve(process.env.PHOTOS_DIR || path.join(DATA_DIR, '..', 'photos'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const HEARTBEAT_MS = 15000;
const SCHEMA = 3; // panel migrations below take it to 4

// ---------- Version: hash of the display files ----------
function computeVersion() {
  const h = crypto.createHash('sha1');
  for (const f of ['display.html', 'display.js', 'display.css']) {
    try { h.update(fs.readFileSync(path.join(PUBLIC_DIR, f))); } catch (e) { /* ignore */ }
  }
  return h.digest('hex').slice(0, 10);
}
const VERSION = computeVersion();
// The human version number (package.json); bump it for every release, see CHANGELOG.md
let APP_VERSION = '0.0.0';
// Set by the Windows start script, the Docker image and the systemd unit: something restarts us if we exit
const SUPERVISED = !!process.env.WARROOM_SUPERVISED || (process.platform === 'win32' && fs.existsSync(path.join(__dirname, 'start.cmd')));
try { APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version; } catch (e) { /* ignore */ }

// ---------- Starter layouts ----------
const clockP = (label, tz, extra) => Object.assign({ type: 'clock', label, tz, color: 'red', showSeconds: true, dateFormat: 'daydate', dateLarge: false, hour12: false, chime: 'none' }, extra || {});
function presetLayouts() {
  const nextYear = new Date().getFullYear() + 1;
  return [
    { id: 'single', name: 'Single clock', direction: 'auto', panels: [clockP('Sydney', 'Australia/Sydney')] },
    { id: 'double', name: 'Double clock', direction: 'auto', panels: [clockP('Sydney', 'Australia/Sydney'), clockP('London', 'Europe/London')] },
    { id: 'world', name: 'Triple clock', direction: 'auto', panels: [clockP('Sydney', 'Australia/Sydney'), clockP('London', 'Europe/London'), clockP('New York', 'America/New_York')] },
    { id: 'zulu', name: 'Zulu + Epoch', direction: 'auto', panels: [clockP('Zulu', 'UTC', { color: 'green', dateFormat: 'none' }), clockP('Epoch', 'EPOCH', { color: 'green', dateFormat: 'none' })] },
    { id: 'analog', name: 'Analog clock', direction: 'auto', panels: [{ type: 'analog', label: 'Sydney', tz: 'Australia/Sydney', color: 'red', showSeconds: true }] },
    { id: 'analog-trio', name: 'Analog trio', direction: 'row', panels: [
      { type: 'analog', label: 'Sydney', tz: 'Australia/Sydney', color: 'red', showSeconds: true },
      { type: 'analog', label: 'London', tz: 'Europe/London', color: 'red', showSeconds: true },
      { type: 'analog', label: 'New York', tz: 'America/New_York', color: 'red', showSeconds: true }] },
    { id: 'today', name: 'Today', direction: 'auto', panels: [{ type: 'date', tz: '', color: 'red', showCalendar: true }] },
    { id: 'progress', name: 'Day / week / year progress', direction: 'auto', panels: [{ type: 'progress', tz: '', color: 'amber', bars: ['day', 'week', 'month', 'year'] }] },
    { id: 'new-year', name: 'Countdown to New Year', direction: 'auto', panels: [{ type: 'countdown', label: 'New Year ' + nextYear, target: nextYear + '-01-01T00:00', tz: '', format: 'auto', color: 'green', sound: 'chime', flash: true }] },
    { id: 'age', name: 'Age', direction: 'auto', panels: [{ type: 'age', label: 'Age', birth: '1990-01-01T00:00', tz: '', format: 'ymd', color: 'amber' }] },
    { id: 'alarm-clock', name: 'Alarm clock', direction: 'auto', panels: [{ type: 'alarm', alarmId: '', color: 'red', showSeconds: false }] },
    { id: 'todo', name: 'To-do list', direction: 'auto', panels: [{ type: 'tasks', listId: 'todo', color: 'amber', showDone: true }] },
    { id: 'weather', name: 'Weather', direction: 'auto', panels: [{ type: 'weather', label: 'Sydney', lat: -33.87, lon: 151.21, units: 'C', color: 'auto', showHiLo: true, showCondition: true, showDetails: true, showForecast: true, days: 3 }] },
    { id: 'dashboard', name: 'Dashboard', direction: 'grid', panels: [
      clockP('Sydney', 'Australia/Sydney'), { type: 'date', tz: '', color: 'red', showCalendar: false },
      { type: 'weather', label: 'Sydney', lat: -33.87, lon: 151.21, units: 'C', color: 'auto', showHiLo: true, showCondition: true, showDetails: false, showForecast: false, days: 3 }, { type: 'tasks', listId: 'todo', color: 'amber', showDone: false }] },
    { id: 'photos', name: 'Photo slideshow', direction: 'auto', panels: [{ type: 'photos', album: '', interval: 20, order: 'random', fit: 'cover', caption: false, color: 'white' }] },
    { id: 'game', name: 'Game timer', direction: 'auto', panels: [{ type: 'timer', timerId: 'game' }] },
    { id: 'droid', name: 'Droid Tycoon spawns', direction: 'auto', panels: [
      { type: 'spawn', label: 'Beskar', marks: [0, 15, 30, 45], urgentAt: 30, color: 'white', sound: 'none', tz: '' },
      { type: 'spawn', label: 'Galactic', marks: [45], urgentAt: 30, color: 'blue', sound: 'none', tz: '' },
      { type: 'spawn', label: 'Mythic', marks: [55], urgentAt: 30, color: 'orange', sound: 'none', tz: '' }] }
  ];
}

function defaultState() {
  return {
    schema: SCHEMA,
    settings: {
      timezone: 'Australia/Sydney',
      schedule: { enabled: false, sleepAt: '23:00', wakeAt: '07:00' }
    },
    layouts: presetLayouts(),
    timers: [
      { id: 'game', name: 'Game', mode: 'countdown', duration: 600, running: false, startedAt: 0, accumulated: 0, urgentAt: 30, color: 'red', sound: 'klaxon', flash: true, alertScope: 'showing' }
    ],
    alarms: [
      { id: 'wake', label: 'Wake up', time: '07:00', days: [1, 2, 3, 4, 5], enabled: false, sound: 'bell', color: 'amber', duration: 300, displays: [], snoozeUntil: 0 }
    ],
    lists: [
      { id: 'todo', name: 'To do', items: [
        { id: 'a1', text: 'Mount the iPads', done: true },
        { id: 'a2', text: 'Set Guided Access on each iPad', done: false },
        { id: 'a3', text: 'Map the wall for the screensaver', done: false }] }
    ],
    displays: [],
    scenes: [],
    cameras: [],
    streams: [],
    users: [],
    reminders: [],
    // 2 across x 3 down; iPads 1-6 numbered left to right, top to bottom
    wall: { cols: 2, rows: 3, orientation: 'landscape', gap: 0.15, cells: { 1: [0, 0], 2: [1, 0], 3: [0, 1], 4: [1, 1], 5: [0, 2], 6: [1, 2] } },
    screensaver: { active: false, mode: 'cycle', text: 'WAR ROOM', color: 'red', speed: 1, startedAt: 0, endAt: 0,
      auto: { enabled: false, every: 30, duration: 60 }, lastEnd: 0 },
    _lastScheduleFire: ''
  };
}

// ---------- Persistence (atomic writes) ----------
let state;
function loadState() {
  try {
    state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (e) {
    state = defaultState();
    saveState();
    return;
  }
  const d = defaultState();
  state.settings = Object.assign({}, d.settings, state.settings || {});
  state.settings.schedule = Object.assign({}, d.settings.schedule, state.settings.schedule || {});
  for (const k of ['layouts', 'timers', 'displays', 'scenes', 'alarms', 'lists', 'cameras', 'streams', 'users']) if (!Array.isArray(state[k])) state[k] = d[k];
  // Alarms stay up for at least 15 minutes (older alarms were set in seconds, 5 minutes by default)
  for (const a of state.alarms) {
    if (!(a.duration >= 900)) a.duration = 900;
    if (a.soundFor === undefined) a.soundFor = 300;
  }
  state.wall = Object.assign({}, d.wall, state.wall || {});
  state.screensaver = Object.assign({}, d.screensaver, state.screensaver || {});
  if (state.wall.cols === 3 && state.wall.rows === 2 && !Object.keys(state.wall.cells || {}).length) state.wall = d.wall;
  state.screensaver.auto = Object.assign({}, d.screensaver.auto, state.screensaver.auto || {});
  // Upgrade from v1: add the new starter layouts and migrate old fields
  if ((state.schema || 1) < SCHEMA) {
    for (const l of presetLayouts()) if (!byId(state.layouts, l.id)) state.layouts.push(l);
    for (const t of state.timers) {
      if (typeof t.sound === 'boolean') t.sound = t.sound ? 'chime' : 'none';
      if (t.flash === undefined) t.flash = true;
      if (!t.alertScope) t.alertScope = 'showing';
    }
    for (const l of state.layouts) for (const p of l.panels) if (p.type === 'spawn' && typeof p.sound === 'boolean') p.sound = p.sound ? 'chime' : 'none';
    if (!byId(state.lists, 'todo')) state.lists.push(d.lists[0]);
    state.schema = SCHEMA;
  }
  if (state.schema < 4) {
    for (const l of state.layouts) l.panels = l.panels.map(p => cleanPanel(p));
    state.schema = 4;
  }
  if (!Array.isArray(state.reminders)) state.reminders = [];
  saveState();
}
let saveTimer = null;
function saveState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeStateNow, 150);
}
function writeStateNow() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

// ---------- Helpers ----------
function byId(arr, id) { return arr.find(x => x.id === id); }
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const rid = () => crypto.randomBytes(4).toString('hex');
function uniqueId(arr, base) {
  let id = slug(base) || 'item';
  let n = 2;
  const orig = id;
  while (byId(arr, id)) id = orig + '-' + (n++);
  return id;
}

// UTC offset (minutes) for an IANA zone at a moment.
function tzOffsetMinutes(tz, at) {
  if (!tz || tz === 'EPOCH') return 0;
  try {
    const d = at || new Date();
    const parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(d).forEach(p => { parts[p.type] = p.value; });
    const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
    return Math.round((asUTC - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  } catch (e) { return 0; }
}
function validTz(tz) {
  if (tz === 'EPOCH') return true;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}
// Wall-clock parts in a timezone
function zonedParts(tz, ms) {
  const d = new Date((ms || Date.now()) + tzOffsetMinutes(tz, new Date(ms || Date.now())) * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: d.getUTCDay() };
}
const hhmm = p => String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0');
// "2027-01-01T00:00" in a timezone -> epoch ms
// "FRI 05 DEC 2026 13:20 EST" for a moment in a given timezone
function whenIn(ms, tz) {
  try {
    const parts = {};
    for (const x of new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZoneName: 'short' }).formatToParts(new Date(ms))) parts[x.type] = x.value;
    let zone = parts.timeZoneName || '';
    if (/^GMT[+-]/.test(zone)) { // en-AU spells out few zones: ask en-US (EST, PDT, …) and fall back to the offset
      const us = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName');
      if (us && !/^GMT[+-]/.test(us.value)) zone = us.value;
    }
    return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute} ${zone}`.toUpperCase().replace(/\./g, '');
  } catch (e) { return ''; }
}
function localToEpoch(str, tz) {
  const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0));
  let ep = guess - tzOffsetMinutes(tz, new Date(guess)) * 60000;
  ep = guess - tzOffsetMinutes(tz, new Date(ep)) * 60000;
  return ep;
}
const homeTz = () => state.settings.timezone;

// ---------- Displays ----------
function ensureDisplay(id) {
  let d = byId(state.displays, id);
  if (!d) {
    d = {
      id, name: 'Display ' + id,
      layoutId: (byId(state.layouts, 'world') || state.layouts[0] || {}).id || null,
      sleep: false, lastSeen: 0, info: {},
      shuffle: { enabled: false, layouts: [], interval: 60, random: false, index: 0, at: 0 }
    };
    state.displays.push(d);
    state.displays.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    saveState();
  }
  if (!d.shuffle) d.shuffle = { enabled: false, layouts: [], interval: 60, random: false, index: 0, at: 0 };
  return d;
}
// Layout rotation settings for one screen (the admin calls it "Rotate"; stored as d.shuffle)
function applyRotation(d, b, now) {
  const s = d.shuffle || (d.shuffle = { enabled: false, layouts: [], interval: 60, random: false, index: 0, at: 0 });
  if (b.enabled !== undefined) s.enabled = !!b.enabled;
  if (Array.isArray(b.layouts)) s.layouts = b.layouts.map(String).slice(0, 50);
  if (b.interval !== undefined) s.interval = Math.max(5, Math.min(86400, parseInt(b.interval, 10) || 60));
  if (b.times && typeof b.times === 'object') {
    s.times = {};
    for (const [k, v] of Object.entries(b.times)) if (s.layouts.includes(k)) s.times[k] = Math.max(5, Math.min(86400, parseInt(v, 10) || s.interval));
  }
  if (b.random !== undefined) s.random = !!b.random;
  if (b.restart || (b.enabled && !s.at)) { s.index = 0; s.at = now; } // start from the first layout, now
}
function effectiveLayoutId(d) {
  const sh = d.shuffle;
  if (sh && sh.enabled) {
    const ids = sh.layouts.filter(id => byId(state.layouts, id));
    if (ids.length) return ids[sh.index % ids.length];
  }
  return d.layoutId;
}

// ---------- Guess a place's coordinates from a clock's name (for its mini weather) ----------
const geoCache = {};
function geoGuess(name) {
  const key = String(name || '').trim().toLowerCase();
  if (key.length < 2) return null;
  const g = geoCache[key];
  if (g && (g.lat != null || Date.now() - g.at < 3600000)) return g.lat != null ? g : null;
  if (!g || !g.busy) {
    geoCache[key] = { at: Date.now(), busy: true };
    fetch('https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=' + encodeURIComponent(key), { signal: AbortSignal.timeout(8000) })
      .then(r => r.json()).then(j => {
        const x = (j.results || [])[0];
        geoCache[key] = x ? { lat: x.latitude, lon: x.longitude, at: Date.now() } : { at: Date.now() };
        if (x) broadcast();
      }).catch(() => { geoCache[key] = { at: Date.now() }; });
  }
  return null;
}

// ---------- Live flights (ADS-B, free community feeds, no key) ----------
// Fetched only while a screen is showing the flight radar.
const flights = { at: 0, ac: [], error: '', busy: false, wantedAt: 0, key: '', source: '' };
function flightConf() {
  const f = state.screensaver.flights || {};
  return { lat: Number.isFinite(+f.lat) ? +f.lat : -33.9461, lon: Number.isFinite(+f.lon) ? +f.lon : 151.1772,
    label: f.label || 'Sydney Airport', rangeKm: Math.max(5, Math.min(450, +f.rangeKm || 60)), labels: f.labels !== false };
}
async function refreshFlights() {
  const f = flightConf(), key = [f.lat, f.lon, f.rangeKm].join(',');
  if (flights.busy || (key === flights.key && Date.now() - flights.at < 5000)) return;
  flights.busy = true;
  const nm = Math.min(250, Math.ceil(f.rangeKm / 1.852 * 1.15)); // a little over the range so planes slide in from the edge
  const urls = [['adsb.lol', `https://api.adsb.lol/v2/point/${f.lat}/${f.lon}/${nm}`],
                ['adsb.fi', `https://opendata.adsb.fi/api/v2/lat/${f.lat}/lon/${f.lon}/dist/${nm}`]];
  let err = '';
  for (const [name, u] of urls) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'WarRoomHub/' + APP_VERSION } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), list = j.ac || j.aircraft || [], now = Date.now();
      flights.ac = list.filter(a => Number.isFinite(a.lat) && Number.isFinite(a.lon)).slice(0, 400).map(a => ({
        hex: a.hex, cs: String(a.flight || a.r || a.hex || '').trim(), lat: a.lat, lon: a.lon,
        alt: a.alt_baro === 'ground' ? 0 : (a.alt_baro || a.alt_geom || 0), gnd: a.alt_baro === 'ground',
        gs: a.gs || 0, trk: a.track != null ? a.track : (a.true_heading || 0), type: a.t || '', reg: a.r || '',
        vr: a.baro_rate || 0, sq: a.squawk || '', t: now - (a.seen_pos != null ? a.seen_pos : (a.seen || 0)) * 1000
      }));
      flights.at = now; flights.key = key; flights.error = ''; flights.source = name;
      flights.busy = false;
      return;
    } catch (e) { err = name + ': ' + e.message; }
  }
  flights.error = err; flights.at = Date.now() - 2000; flights.busy = false;
  console.log('[flights] fetch failed:', err);
}
function flightsPublic() {
  const f = flightConf();
  if (Date.now() - flights.at > 4000) refreshFlights();
  return { at: flights.at, now: Date.now(), center: { lat: f.lat, lon: f.lon, label: f.label }, rangeKm: f.rangeKm, labels: f.labels,
    ac: flights.key === [f.lat, f.lon, f.rangeKm].join(',') ? flights.ac : [], error: flights.error, source: flights.source };
}

// ---------- Sydney Trains live map (Transport for NSW open data, free API key) ----------
// Tiny protobuf reader: just enough of GTFS-realtime to get each train's position.
function pbRead(buf, onField) {
  let i = 0;
  const varint = () => { let r = 0, mul = 1, b; do { b = buf[i++]; r += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80); return r; };
  while (i < buf.length) {
    const tag = varint(), f = Math.floor(tag / 8), w = tag & 7;
    if (w === 0) onField(f, 'v', varint());
    else if (w === 1) { onField(f, 'd', buf.readDoubleLE(i)); i += 8; }
    else if (w === 2) { const n = varint(); onField(f, 'b', buf.subarray(i, i + n)); i += n; }
    else if (w === 5) { onField(f, 'f', buf.readFloatLE(i)); i += 4; }
    else throw new Error('bad protobuf');
  }
}
function parseVehiclePositions(buf) {
  const out = [];
  pbRead(buf, (f, w, v) => {
    if (f !== 2 || w !== 'b') return; // FeedMessage.entity
    const e = { id: '' };
    pbRead(v, (f2, w2, v2) => {
      if (f2 === 1 && w2 === 'b') e.id = v2.toString();
      if (f2 !== 4 || w2 !== 'b') return; // FeedEntity.vehicle
      pbRead(v2, (f3, w3, v3) => {
        if (f3 === 1 && w3 === 'b') pbRead(v3, (a, b, c) => { if (b === 'b' && a === 1) e.trip = c.toString(); if (b === 'b' && a === 5) e.route = c.toString(); });
        else if (f3 === 2 && w3 === 'b') pbRead(v3, (a, b, c) => { if (a === 1) e.lat = c; if (a === 2) e.lon = c; if (a === 3) e.brg = c; if (a === 5) e.spd = c; });
        else if (f3 === 8 && w3 === 'b') pbRead(v3, (a, b, c) => { if (b === 'b' && a === 1) e.vid = c.toString(); if (b === 'b' && a === 2) e.label = c.toString(); });
        else if (f3 === 5 && w3 === 'v') e.ts = v3;
      });
    });
    if (Number.isFinite(e.lat) && Number.isFinite(e.lon) && (e.lat || e.lon)) out.push(e);
  });
  return out;
}
// Read chosen files out of a zip without any extra packages
function unzipEntries(buf, wanted) {
  const zlib = require('zlib');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip');
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10), out = {};
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), nlen = buf.readUInt16LE(p + 28),
      xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen).split('/').pop();
    if (wanted.includes(name)) {
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28), data = buf.subarray(start, start + csize);
      out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    }
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
function csvRows(text, onRow) {
  // GTFS CSV: header row, quoted fields allowed
  const lines = text.split(/\r?\n/);
  const split = l => { if (l.indexOf('"') < 0) return l.split(','); const r = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"') { if (l[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { r.push(cur); cur = ''; } else cur += ch; } r.push(cur); return r; };
  const head = split(lines[0].replace(/^﻿/, '')), idx = {};
  head.forEach((h, i) => { idx[h.trim()] = i; });
  for (let i = 1; i < lines.length; i++) if (lines[i]) onRow(split(lines[i]), idx);
}
function simplify(pts, tol) {
  // Douglas-Peucker on [lat, lon] pairs
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1e-12;
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - ay) * dy) / L));
      const ex = ax + t * dx - pts[i][0], ey = ay + t * dy - pts[i][1], d = ex * ex + ey * ey;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol * tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const TRAIN_NET_V = 3; // bump when the map format changes: the cached timetable is re-read, not re-downloaded
const MAJOR_STATIONS = new Set(['Central', 'Town Hall', 'Wynyard', 'Circular Quay', 'Martin Place', 'Museum', 'St James', 'Kings Cross', 'Bondi Junction',
  'Redfern', 'Strathfield', 'Parramatta', 'Chatswood', 'North Sydney', 'Hornsby', 'Epping', 'Lidcombe', 'Granville', 'Blacktown', 'Penrith',
  'Liverpool', 'Sydenham', 'Wolli Creek', 'Hurstville', 'Sutherland', 'International Airport', 'Domestic Airport', 'Mascot', 'Burwood',
  'Bankstown', 'Cabramatta', 'Glenfield', 'Campbelltown', 'Macarthur', 'Olympic Park', 'Clyde', 'Westmead', 'Seven Hills', 'Richmond',
  'Leppington', 'Cronulla', 'Waterfall', 'Berowra', 'Macquarie Park', 'Tallawong', 'Sydenham', 'Ashfield', 'Homebush', 'Revesby', 'Panania']);
const trains = { at: 0, list: [], error: '', busy: false, net: null, netBusy: false, netError: '', netTried: 0, routes: {}, tripRoute: {} };
const TRAIN_NET_FILE = path.join(DATA_DIR, 'sydneytrains-network.json');
const TRAIN_ZIP_FILE = path.join(DATA_DIR, 'sydneytrains-gtfs.zip');
function tfnswHeaders() { return { Authorization: 'apikey ' + (state.settings.tfnswKey || ''), 'User-Agent': 'WarRoomHub/' + APP_VERSION }; }
function buildTrainNetwork(zipBuf) {
  const f = unzipEntries(zipBuf, ['routes.txt', 'trips.txt', 'shapes.txt', 'stops.txt']);
  const routes = {};
  csvRows(f['routes.txt'] || '', (r, x) => {
    routes[r[x.route_id]] = { short: (r[x.route_short_name] || '').trim(), name: (r[x.route_long_name] || '').trim(), color: '#' + ((r[x.route_color] || '').trim() || '888888') };
  });
  const shapeRoute = {}, tripRoute = {};
  csvRows(f['trips.txt'] || '', (r, x) => { const rid = r[x.route_id]; tripRoute[r[x.trip_id]] = rid; if (r[x.shape_id] && !shapeRoute[r[x.shape_id]]) shapeRoute[r[x.shape_id]] = rid; });
  const shapes = {};
  csvRows(f['shapes.txt'] || '', (r, x) => { const id = r[x.shape_id]; (shapes[id] || (shapes[id] = [])).push([+r[x.shape_pt_sequence], +r[x.shape_pt_lat], +r[x.shape_pt_lon]]); });
  // Simplify each shape, then drop ones that only retrace track already drawn in the same colour
  const seen = new Set(), lines = [];
  const ids = Object.keys(shapes).sort((a, b) => shapes[b].length - shapes[a].length);
  for (const id of ids) {
    const rt = routes[shapeRoute[id]] || { color: '#888888', short: '' };
    const pts = simplify(shapes[id].sort((a, b) => a[0] - b[0]).map(p => [p[1], p[2]]), 0.00025);
    let fresh = 0;
    const q = p => Math.round(p[0] * 800) + ':' + Math.round(p[1] * 800);
    for (let i = 1; i < pts.length; i++) { const k = rt.color + q(pts[i - 1]) + '>' + q(pts[i]); const k2 = rt.color + q(pts[i]) + '>' + q(pts[i - 1]); if (!seen.has(k) && !seen.has(k2)) { fresh++; seen.add(k); } }
    if (fresh < 2) continue;
    lines.push({ c: rt.color, r: rt.short, p: pts.map(p => [Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]) });
  }
  const stations = [];
  csvRows(f['stops.txt'] || '', (r, x) => {
    if (String(r[x.location_type]) === '1') stations.push({ n: (r[x.stop_name] || '').replace(/ Station$/, ''), lat: +r[x.stop_lat], lon: +r[x.stop_lon] });
  });
  // Which lines stop at (pass within ~250 m of) each station, and which are the big interchanges
  const KM = 111.32 * Math.cos(-33.87 * Math.PI / 180);
  for (const st of stations) {
    const set = new Set();
    for (const ln of lines) {
      if (!ln.r || set.has(ln.r)) continue;
      for (let i = 1; i < ln.p.length; i++) {
        const ax = (ln.p[i - 1][1] - st.lon) * KM, ay = (ln.p[i - 1][0] - st.lat) * 110.57, bx = (ln.p[i][1] - st.lon) * KM, by = (ln.p[i][0] - st.lat) * 110.57;
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1e-9, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
        const ex = ax + t * dx, ey = ay + t * dy;
        if (ex * ex + ey * ey < 0.0625) { set.add(ln.r); break; }
      }
    }
    st.l = [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    st.l.sort((a, b) => (/^T\d/.test(b) ? 1 : 0) - (/^T\d/.test(a) ? 1 : 0) || a.localeCompare(b, undefined, { numeric: true }));
    if (MAJOR_STATIONS.has(st.n)) st.m = 1;
  }
  const lineRoutes = {};
  for (const [id, r] of Object.entries(routes)) if (r.short && !lineRoutes[r.short]) lineRoutes[r.short] = { c: r.color, n: r.name };
  return { v: TRAIN_NET_V, builtAt: Date.now(), lines, stations, routes, legend: lineRoutes, tripRoute };
}
async function refreshTrainNetwork() {
  if (trains.netBusy || !state.settings.tfnswKey) return;
  if (trains.net && Date.now() - trains.net.builtAt < 7 * 86400000) return;
  if (Date.now() - trains.netTried < 10 * 60000) return;
  trains.netBusy = true; trains.netTried = Date.now();
  try {
    if (!trains.net && fs.existsSync(TRAIN_NET_FILE)) {
      const cached = JSON.parse(fs.readFileSync(TRAIN_NET_FILE, 'utf8'));
      if (fs.existsSync(TRAIN_ZIP_FILE)) {
        const fresh = buildTrainNetwork(fs.readFileSync(TRAIN_ZIP_FILE));
        fresh.builtAt = cached.builtAt; // the timetable itself is no newer
        trains.net = fresh;
        if (cached.v !== TRAIN_NET_V) { const { tripRoute, ...save } = fresh; fs.writeFileSync(TRAIN_NET_FILE, JSON.stringify(save)); }
      } else trains.net = cached;
      if (Date.now() - trains.net.builtAt < 7 * 86400000) return;
    }
    console.log('[trains] downloading the Sydney Trains timetable bundle (track map)…');
    const r = await fetch('https://api.transport.nsw.gov.au/v1/gtfs/schedule/sydneytrains', { headers: tfnswHeaders(), signal: AbortSignal.timeout(180000) });
    if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (check the API key)' : ''));
    const buf = Buffer.from(await r.arrayBuffer());
    const net = buildTrainNetwork(buf);
    fs.writeFileSync(TRAIN_ZIP_FILE, buf);
    const { tripRoute, ...save } = net;
    fs.writeFileSync(TRAIN_NET_FILE, JSON.stringify(save));
    trains.net = net; trains.netError = '';
    console.log(`[trains] track map ready: ${net.lines.length} lines, ${net.stations.length} stations`);
  } catch (e) { trains.netError = e.message; console.log('[trains] network failed:', e.message); }
  finally { trains.netBusy = false; }
}
async function refreshTrains() {
  if (trains.busy || !state.settings.tfnswKey || Date.now() - trains.at < 12000) return;
  trains.busy = true;
  refreshTrainNetwork();
  try {
    const r = await fetch('https://api.transport.nsw.gov.au/v2/gtfs/vehiclepos/sydneytrains', { headers: tfnswHeaders(), signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('HTTP ' + r.status + (r.status === 401 || r.status === 403 ? ' (check the API key)' : ''));
    const now = Date.now();
    trains.list = parseVehiclePositions(Buffer.from(await r.arrayBuffer())).map(e => ({ id: e.vid || e.id, lat: Math.round(e.lat * 1e5) / 1e5, lon: Math.round(e.lon * 1e5) / 1e5,
      brg: e.brg || 0, route: e.route || '', trip: e.trip || '', label: (e.label || '').slice(0, 60), t: e.ts ? e.ts * 1000 : now }));
    trains.at = now; trains.error = '';
  } catch (e) { trains.error = e.message; trains.at = Date.now() - 6000; console.log('[trains] fetch failed:', e.message); }
  finally { trains.busy = false; }
}
function trainConf() {
  const t = state.screensaver.trains || {};
  return { view: ['network', 'inner', 'city', 'custom'].includes(t.view) ? t.view : 'inner', lat: +t.lat || -33.8832, lon: +t.lon || 151.2070,
    label: t.label || 'Central', rangeKm: Math.max(3, Math.min(150, +t.rangeKm || 20)), stations: t.stations !== false };
}
function trainsPublic() {
  if (!state.settings.tfnswKey) return { error: 'Add your free Transport for NSW API key in Settings to see live trains.', nokey: true, trains: [], conf: trainConf() };
  refreshTrains();
  const net = trains.net || {};
  const list = trains.list.map(e => {
    // which line: from the live feed, or looked up from the timetable once the track map is loaded
    const rid = e.route || (net.tripRoute && net.tripRoute[e.trip]) || '', rt = (net.routes && net.routes[rid]) || null;
    return { id: e.id, lat: e.lat, lon: e.lon, brg: e.brg, line: rt ? rt.short : '', c: rt ? rt.color : '#cccccc', label: e.label, t: e.t };
  });
  return { at: trains.at, now: Date.now(), trains: list, error: trains.error, netReady: !!trains.net, netError: trains.netError,
    netBuiltAt: trains.net ? trains.net.builtAt : 0, conf: trainConf(), legend: trains.net ? trains.net.legend : {} };
}

// ---------- Red alert (whole wall) ----------
let redAlert = null; // { level: 'red'|'yellow', text, sound: 'repeat'|'once'|'off', since }
function setRedAlert(b) {
  if (!b || b.level === 'off') { if (redAlert) dcLog('alerts', '✅ Red alert: stand down'); redAlert = null; console.log('[red alert] stand down'); }
  else {
    redAlert = { level: b.level === 'yellow' ? 'yellow' : 'red', text: str(b.text || '', 60), sound: ['repeat', 'once', 'off'].includes(b.sound) ? b.sound : 'once', since: Date.now() };
    console.log('[red alert]', redAlert.level);
    dcLog('alerts', (redAlert.level === 'yellow' ? '🟡 **YELLOW ALERT**' : '🚨 **RED ALERT**') + (redAlert.text ? ' - ' + redAlert.text : ''));
  }
  broadcast();
}

// ---------- People: each person signs in with their name + a PIN and has their own things ----------
// state.users: [{ id, name, color, admin, pinSalt, pinHash, screens: [display ids they run], alertScreens: [], twitch: [{ login, star, sound, seconds }] }]
// Sessions live in their own file so they never show up in the admin's state.
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8').replace(/^﻿/, '')) || {}; } catch (e) { sessions = {}; }
let sessTimer = null;
const saveSessions = () => { clearTimeout(sessTimer); sessTimer = setTimeout(() => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(SESSIONS_FILE, JSON.stringify(sessions)); } catch (e) { console.log('[people] could not save sessions:', e.message); } }, 300); };
const SESSION_DAYS = 180;
const pinHash = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const pinOk = pin => /^\d{4,8}$/.test(String(pin || ''));
function setPin(u, pin) { u.pinSalt = crypto.randomBytes(12).toString('hex'); u.pinHash = pinHash(pin, u.pinSalt); }
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function currentUser(req) {
  const auth = String(req.headers.authorization || ''), bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const tok = cookies(req).wr_user || req.headers['x-user'] || bearer;
  const s = tok && sessions[tok];
  if (!s || s.exp < Date.now()) return null;
  return byId(state.users, s.userId) || null;
}
const loginFails = {}; // userId -> { n, until }: 5 wrong PINs locks that name for 5 minutes
function userPublic(u) { return { id: u.id, name: u.name, color: u.color || 'blue', admin: !!u.admin, screens: u.screens || [], alertScreens: u.alertScreens || [], hasPin: !!u.pinHash, channels: (u.twitch || []).length }; }
function userOwn(u) { return Object.assign(userPublic(u), { twitch: u.twitch || [] }); }
function cleanChannel(c) {
  const login = String(c.login || '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?twitch\.tv\//, '').replace(/[^a-z0-9_]/g, '').slice(0, 25);
  if (login.length < 2) return null;
  const snd = String(c.sound || 'chime');
  return { login, star: !!c.star, sound: SOUNDS.includes(snd) || (snd.startsWith('file:') && soundFileOk(snd.slice(5))) ? snd : 'chime', seconds: Math.max(10, Math.min(900, parseInt(c.seconds, 10) || 60)),
    soundSecs: [-1, 0, 5, 10, 30, 60].includes(parseInt(c.soundSecs, 10)) ? parseInt(c.soundSecs, 10) : -1 };
}
// How long a Twitch alert's sound plays: -1 the whole time it's up, 0 once, else that many seconds
const twitchSoundFields = (secs, now) => (secs === 0 ? { soundOnce: true } : secs > 0 ? { soundUntil: now + secs * 1000 } : {});

// ---------- Uploaded sounds (data/sounds): usable for Twitch alerts and anywhere a sound is picked ----------
const SOUNDS_DIR = path.join(DATA_DIR, 'sounds');
const SOUND_EXT = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac' };
function soundFiles() { try { return fs.readdirSync(SOUNDS_DIR).filter(f => SOUND_EXT[path.extname(f).toLowerCase()]).sort(); } catch (e) { return []; } }
function soundFileOk(name) { return !!name && !/[\\/]|\.\./.test(name) && SOUND_EXT[path.extname(name).toLowerCase()] && fs.existsSync(path.join(SOUNDS_DIR, name)); }

// ---------- Twitch: who's live, polled every 30 s with the app's own token (no Twitch sign-in needed) ----------
const twitch = { token: '', tokenExp: 0, live: {}, users: {}, at: 0, error: '', busy: false, polledLogins: '' };
function twitchReady() { return !!(state.settings.twitchClientId && state.settings.twitchSecret); }
function allTwitchLogins() { const s = new Set(); for (const u of state.users) for (const c of u.twitch || []) s.add(c.login); return [...s]; }
async function twitchToken(force) {
  if (!force && twitch.token && Date.now() < twitch.tokenExp) return twitch.token;
  const r = await fetch('https://id.twitch.tv/oauth2/token', { method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: state.settings.twitchClientId, client_secret: state.settings.twitchSecret, grant_type: 'client_credentials' }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Twitch sign-in failed (' + (j.message || 'HTTP ' + r.status) + ') - check the Client ID and Secret');
  twitch.token = j.access_token; twitch.tokenExp = Date.now() + Math.max(60, (j.expires_in || 3600) - 3600) * 1000;
  return twitch.token;
}
async function helix(pathQ) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const tok = await twitchToken(attempt > 0);
    const r = await fetch('https://api.twitch.tv/helix/' + pathQ, { signal: AbortSignal.timeout(10000), headers: { Authorization: 'Bearer ' + tok, 'Client-Id': state.settings.twitchClientId } });
    if (r.status === 401 && attempt === 0) continue; // token expired: get a new one and retry once
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Twitch ' + r.status + ': ' + (j.message || ''));
    return j.data || [];
  }
}
async function pollTwitch() {
  if (twitch.busy || !twitchReady()) return;
  const logins = allTwitchLogins();
  if (!logins.length) { twitch.live = {}; return; }
  twitch.busy = true;
  try {
    const chunks = []; for (let i = 0; i < logins.length; i += 100) chunks.push(logins.slice(i, i + 100));
    // names and profile pictures, refreshed daily
    const stale = logins.filter(l => !twitch.users[l] || Date.now() - twitch.users[l].at > 86400000);
    for (let i = 0; i < stale.length; i += 100) {
      const got = await helix('users?' + stale.slice(i, i + 100).map(l => 'login=' + encodeURIComponent(l)).join('&'));
      for (const u of got) twitch.users[u.login] = { name: u.display_name, image: u.profile_image_url, id: u.id, at: Date.now() };
      for (const l of stale.slice(i, i + 100)) if (!twitch.users[l]) twitch.users[l] = { name: l, image: '', id: '', at: Date.now(), missing: true };
    }
    const live = {};
    for (const c of chunks) {
      const got = await helix('streams?first=100&' + c.map(l => 'user_login=' + encodeURIComponent(l)).join('&'));
      for (const s of got) live[s.user_login] = { id: s.id, title: s.title, game: s.game_name, viewers: s.viewer_count, startedAt: Date.parse(s.started_at) || 0, thumb: s.thumbnail_url };
    }
    // newly live (a new stream id) → alerts for everyone who starred that channel. Only channels that were
    // already being checked last time count, so a restart (or adding someone who's already live) doesn't set off alerts.
    const prevPolled = new Set(twitch.polledLogins ? twitch.polledLogins.split(',') : []);
    const nm = l => (twitch.users[l] || {}).name || l;
    for (const [login, s] of Object.entries(live)) {
      const was = twitch.live[login];
      if (was && was.id === s.id && prevPolled.has(login)) {
        if (was.title !== s.title) dcLog('twitch', `✏️ **${nm(login)}** changed title: ${s.title}`);
        if (was.game !== s.game) dcLog('twitch', `🎮 **${nm(login)}** switched to ${s.game || 'no category'}`);
      }
      if ((was && was.id === s.id) || !prevPolled.has(login)) continue;
      dcLog('twitch', `🟣 **${nm(login)}** is live${s.game ? ' - ' + s.game : ''}: ${s.title || ''} <https://twitch.tv/${login}>`);
      announceLive(login, s);
    }
    for (const login of Object.keys(twitch.live)) if (!live[login] && prevPolled.has(login) && logins.includes(login)) dcLog('twitch', `⚫ **${nm(login)}** went offline`);
    twitch.live = live; twitch.at = Date.now(); twitch.error = ''; twitch.polledLogins = logins.slice().sort().join(',');
  } catch (e) {
    if (twitch.error !== e.message) console.log('[twitch]', e.message);
    twitch.error = e.message; twitch.at = Date.now();
  } finally { twitch.busy = false; }
}
function announceLive(login, s, onlyUser) {
  const who = twitch.users[login] || { name: login };
  console.log(`[twitch] ${who.name} went live: ${s.title || ''}`);
  // one alert per set of screens (two people starring the same channel for the same screens get one alert)
  const groups = {};
  for (const u of state.users) {
    if (onlyUser && u.id !== onlyUser) continue;
    const c = (u.twitch || []).find(x => x.login === login && x.star);
    if (!c) continue;
    const scr = (u.alertScreens || []).slice().sort(), key = scr.join(',');
    if (!groups[key]) groups[key] = { displays: scr, sound: c.sound, seconds: c.seconds, soundSecs: c.soundSecs === undefined ? -1 : c.soundSecs };
  }
  notifyPeople('twitch', { title: '🟣 ' + (who.name || login) + ' is live', text: (s.game ? s.game + ' · ' : '') + (s.title || ''), priority: 3, tags: 'tv', click: 'https://twitch.tv/' + login },
    u => (!onlyUser || u.id === onlyUser) && (u.twitch || []).some(x => x.login === login && x.star));
  for (const [key, g] of Object.entries(groups)) {
    raiseAlert({ title: who.name || login, sub: 'IS LIVE' + (s.game ? '  ·  ' + s.game : '') + (s.title ? '  ·  ' + s.title.slice(0, 70) : ''),
      color: 'purple', sound: g.sound, displays: g.displays, until: Date.now() + g.seconds * 1000, image: '/avatar/' + login,
      source: 'twitch:' + login + ':' + key, kind: 'twitch', ...twitchSoundFields(g.soundSecs, Date.now()) });
  }
}
setInterval(pollTwitch, 30000);
setTimeout(pollTwitch, 5000);
function twitchStatusFor(logins) {
  const out = {};
  for (const l of logins) {
    const u = twitch.users[l] || {}, s = twitch.live[l];
    out[l] = { name: u.name || l, missing: !!u.missing, avatar: u.image ? '/avatar/' + l : '', live: !!s,
      title: s ? s.title : '', game: s ? s.game : '', viewers: s ? s.viewers : 0, startedAt: s ? s.startedAt : 0 };
  }
  return out;
}
// Profile pictures: fetched once from Twitch and kept in data/avatars, so the iPads load them from the hub
const AVATAR_DIR = path.join(DATA_DIR, 'avatars');
const avatarBusy = {};
async function serveAvatar(res, login) {
  login = String(login).toLowerCase().replace(/[^a-z0-9_]/g, '');
  const file = path.join(AVATAR_DIR, login + '.img');
  const send = () => fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': buf[0] === 0x89 ? 'image/png' : 'image/jpeg', 'Cache-Control': 'public, max-age=3600' }); res.end(buf);
  });
  let fresh = false; try { fresh = Date.now() - fs.statSync(file).mtimeMs < 7 * 86400000; } catch (e) { /* not cached yet */ }
  const u = twitch.users[login];
  if (fresh || !u || !u.image) return send();
  try {
    if (!avatarBusy[login]) avatarBusy[login] = fetch(u.image, { signal: AbortSignal.timeout(10000) }).then(r => r.ok ? r.arrayBuffer() : null)
      .then(b => { if (b) { fs.mkdirSync(AVATAR_DIR, { recursive: true }); fs.writeFileSync(file, Buffer.from(b)); } }).finally(() => { delete avatarBusy[login]; });
    await avatarBusy[login];
  } catch (e) { /* fall back to whatever is cached */ }
  send();
}

// ---------- The /api/me endpoints: what a signed-in person can do ----------
async function meApi(req, res, parts, user) {
  const kind = parts[2] || '', method = req.method, now = Date.now();
  const body = method === 'GET' || kind === 'photos' || kind === 'sound' ? {} : await readBody(req).catch(() => ({})) || {};
  const done = (extra) => { saveState(); broadcast(); return json(res, 200, Object.assign({ ok: true }, extra || {})); };
  const canRun = id => user.admin || (user.screens || []).includes(id); // screens assigned to them
  if (!kind && method === 'GET') {
    return json(res, 200, { user: userOwn(user), twitchReady: twitchReady(), twitchError: twitch.error, twitchAt: twitch.at,
      status: twitchStatusFor((user.twitch || []).map(c => c.login)),
      displays: state.displays.map(d => ({ id: d.id, name: d.name || d.id, online: [...clients].some(c => c.id === d.id && !c.preview), mine: canRun(d.id),
        layoutId: d.layoutId, cast: !!d.cast, rotating: !!(d.shuffle && d.shuffle.enabled) })),
      layouts: state.layouts.filter(l => !l.hidden).map(l => ({ id: l.id, name: l.name })),
      sounds: SOUNDS.filter(s => s !== 'none').concat(soundFiles().map(f => 'file:' + f)), timezone: homeTz(), serverNow: now, version: APP_VERSION });
  }
  if (kind === 'settings' && method === 'PUT') {
    if (Array.isArray(body.twitch)) {
      const seen = new Set(); user.twitch = [];
      for (const c of body.twitch.slice(0, 200)) { const x = cleanChannel(c); if (x && !seen.has(x.login)) { seen.add(x.login); user.twitch.push(x); } }
      setTimeout(pollTwitch, 300); // pick up new channels straight away
    }
    if (Array.isArray(body.alertScreens)) user.alertScreens = body.alertScreens.map(String).filter(id => byId(state.displays, id));
    if (body.color && COLORS.concat(['pink', 'cyan']).includes(body.color)) user.color = body.color;
    return done({ user: userOwn(user) });
  }
  if (kind === 'pin' && method === 'POST') {
    if (user.pinHash && pinHash(body.old || '', user.pinSalt) !== user.pinHash) return json(res, 403, { error: 'Your current PIN is wrong' });
    if (!pinOk(body.pin)) return json(res, 400, { error: 'A PIN is 4 to 8 digits' });
    setPin(user, body.pin); return done();
  }
  if (kind === 'test' && method === 'POST') { // a test alert for one of their channels (or a sample)
    const login = String(body.login || '').toLowerCase(), c = (user.twitch || []).find(x => x.login === login) || { sound: 'chime', seconds: 20 };
    const who = twitch.users[login] || { name: login || 'Test streamer' };
    raiseAlert({ title: who.name || login, sub: 'IS LIVE  ·  TEST ALERT FROM ' + user.name.toUpperCase(), color: 'purple', sound: c.sound,
      displays: user.alertScreens || [], until: now + Math.min(c.seconds, 30) * 1000, image: login ? '/avatar/' + login : '', source: 'twitch-test:' + user.id, kind: 'twitch',
      ...twitchSoundFields(c.soundSecs === undefined ? -1 : c.soundSecs, now) });
    return json(res, 200, { ok: true });
  }
  if (kind === 'push' && method === 'POST') { // put something on any screens (it doesn't change their layouts)
    const ids = (Array.isArray(body.displays) ? body.displays : []).map(String).filter(id => byId(state.displays, id));
    if (body.type === 'alert') {
      raiseAlert({ title: str(body.title || 'Alert', 40), sub: str((body.sub || '') + '  ·  FROM ' + user.name.toUpperCase(), 120), color: color(body.color), sound: SOUNDS.includes(body.sound) || String(body.sound || '').startsWith('file:') ? body.sound : 'chime',
        displays: ids, until: now + Math.max(5, Math.min(900, +body.seconds || 30)) * 1000, source: 'push:' + user.id + ':' + now });
      return json(res, 200, { ok: true });
    }
    if (!ids.length) return json(res, 400, { error: 'Pick at least one screen' });
    let panel = null;
    if (body.type === 'stream') panel = cleanPanel({ type: 'media', source: 'twitch', channel: String(body.channel || '').toLowerCase(), muted: true });
    if (body.type === 'countdown') panel = cleanPanel(Object.assign({}, body.panel, { type: 'countdown' }));
    if (!panel) return json(res, 400, { error: 'Unknown push' });
    for (const d of state.displays) if (ids.includes(d.id)) d.cast = panel;
    dcLog('screens', `📺 **${user.name}** put ${body.type === 'stream' ? 'Twitch: ' + panel.channel : 'a countdown: ' + (panel.label || '')} on${dcScreens(ids) || ' the wall'}`);
    return done();
  }
  if (kind === 'screen' && method === 'POST') { // run one of their assigned screens
    const d = byId(state.displays, parts[3]);
    if (!d) return json(res, 404, { error: 'No such screen' });
    if (body.stop) { if (d.cast) dcLog('screens', `⏹️ **${user.name}** cleared ${d.name || d.id}`); delete d.cast; return done(); } // anyone may clear what they pushed
    if (!canRun(d.id)) return json(res, 403, { error: 'That screen isn\'t assigned to you' });
    if (body.layoutId && byId(state.layouts, body.layoutId)) { d.layoutId = String(body.layoutId); delete d.cast; if (d.shuffle) d.shuffle.enabled = false;
      dcLog('screens', `🖥️ **${user.name}** set ${d.name || d.id} to ${byId(state.layouts, body.layoutId).name}`); }
    return done();
  }
  if (APP_KINDS.includes(kind)) return appApi(req, res, parts, user, body, done);
  if (kind === 'sound' && method === 'POST') { // upload a sound (raw body; ?name=bell.mp3)
    const name = String(new URL(req.url, 'http://x').searchParams.get('name') || '').replace(/[^\w .-]/g, '').trim().slice(0, 60);
    if (!SOUND_EXT[path.extname(name).toLowerCase()]) return json(res, 400, { error: 'Use an MP3, WAV or M4A file' });
    const chunks = []; let size = 0, tooBig = false;
    await new Promise(r => { req.on('data', c => { size += c.length; if (size > 4e6) tooBig = true; else chunks.push(c); }); req.on('end', r); req.on('error', r); });
    if (tooBig) return json(res, 400, { error: 'Sounds must be under 4 MB' });
    fs.mkdirSync(SOUNDS_DIR, { recursive: true });
    fs.writeFileSync(path.join(SOUNDS_DIR, name), Buffer.concat(chunks));
    console.log(`[people] ${user.name} added the sound ${name}`);
    return json(res, 200, { ok: true, sound: 'file:' + name });
  }
  return json(res, 404, { error: 'Not found' });
}


// ---------- iPhone app: notes, tasks, photos, reminders, timers and phone alerts (ntfy) ----------
// The app signs in like /me (name + PIN) and sends the token as "Authorization: Bearer <token>".
// It keeps its own copy of everything and syncs whenever it can reach the hub, so edits made away from
// home are sent when the phone is back on the home Wi-Fi. Notes use "newest edit wins" (updatedAt).
const APP_KINDS = ['sync', 'notes', 'tasks', 'photos', 'reminders', 'ntfy', 'message', 'timers', 'alerts'];
const NOTES_FILE = path.join(DATA_DIR, 'notes.json');
let notes = [];
try { notes = JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')).notes || []; } catch (e) { notes = []; }
let notesTimer = null;
const saveNotes = () => { clearTimeout(notesTimer); notesTimer = setTimeout(() => { try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(NOTES_FILE + '.tmp', JSON.stringify({ notes })); fs.renameSync(NOTES_FILE + '.tmp', NOTES_FILE); } catch (e) { console.log('[notes] could not save:', e.message); } }, 300); };
const cleanId = v => String(v || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
const NTFY_EVENTS = ['alarms', 'timers', 'reminders', 'twitch', 'messages', 'hub'];
function ntfyOf(u) {
  const n = u.ntfy || {};
  const on = {}; for (const k of NTFY_EVENTS) on[k] = !n.on || n.on[k] !== false;
  return { server: n.server || 'https://ntfy.sh', topic: n.topic || '', on };
}
function notePublic(n) {
  const o = byId(state.users, n.owner);
  return { id: n.id, owner: n.owner, ownerName: o ? o.name : '?', title: n.title, body: n.body, shared: !!n.shared, pinned: !!n.pinned, updatedAt: n.updatedAt, deleted: !!n.deleted };
}
function albumList() { return Object.keys(photoIndex.albums).map(a => ({ name: a, count: photoIndex.albums[a].length })); }

// ntfy: one small HTTP POST per message to <server>/<topic>; the ntfy app on the phone shows it, even when our app is closed
const hdr = v => /^[\x20-\x7e]*$/.test(v) ? v : '=?UTF-8?B?' + Buffer.from(v, 'utf8').toString('base64') + '?=';
async function ntfySend(u, msg) {
  const n = ntfyOf(u);
  if (!n.topic) return { ok: false, error: 'No ntfy topic set' };
  try {
    const r = await fetch(n.server.replace(/\/+$/, '') + '/' + encodeURIComponent(n.topic), { method: 'POST', signal: AbortSignal.timeout(10000),
      headers: Object.assign({ Title: hdr(str(msg.title || 'War Room', 120)), Priority: String(msg.priority || 3), Tags: msg.tags || 'bell' }, msg.click ? { Click: msg.click } : {}),
      body: str(msg.text || '', 2000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { ok: true };
  } catch (e) { console.log(`[ntfy] could not reach ${u.name}'s phone: ${e.message}`); return { ok: false, error: e.message }; }
}
function notifyPeople(event, msg, filter) {
  for (const u of state.users) {
    const n = ntfyOf(u);
    if (!n.topic || !n.on[event] || (filter && !filter(u))) continue;
    ntfySend(u, msg);
  }
}
// What goes to phones when the wall raises an alert
function phoneForAlert(a) {
  const src = String(a.source || '');
  if (src.startsWith('alarm:')) notifyPeople('alarms', { title: '⏰ ' + a.title, text: 'Alarm ringing on the wall' + (a.sub ? ' (' + a.sub + ')' : ''), priority: 5, tags: 'alarm_clock' });
  else if (src.startsWith('timer:')) notifyPeople('timers', { title: '⏱ ' + a.title, text: "Time's up", priority: 4, tags: 'stopwatch' });
  else if (src.startsWith('push:')) { const from = src.split(':')[1]; notifyPeople('messages', { title: a.title, text: a.sub || 'Alert on the wall', priority: 4, tags: 'loudspeaker' }, u => u.id !== from); }
}
// iPads going missing: one message after 3 minutes offline, and one when it's back
const offlineSince = {};
function displayGone(id) {
  offlineSince[id] = { at: Date.now(), told: false };
  setTimeout(() => {
    const o = offlineSince[id], d = byId(state.displays, id);
    if (!o || o.told || [...clients].some(c => !c.preview && c.id === id) || (d && d.sleep)) return;
    o.told = true;
    dcLog('screens', `📴 **${(d && d.name) || 'Display ' + id}** has been offline for 3 minutes`);
    notifyPeople('hub', { title: '📴 ' + ((d && d.name) || 'Display ' + id) + ' is offline', text: 'It hasn\'t been connected for 3 minutes.', priority: 3, tags: 'warning' });
  }, 3 * 60000);
}
function displayBack(id) {
  const o = offlineSince[id]; delete offlineSince[id];
  if (o && o.told) { const d = byId(state.displays, id); dcLog('screens', `✅ **${(d && d.name) || 'Display ' + id}** is back online`); notifyPeople('hub', { title: '✅ ' + ((d && d.name) || 'Display ' + id) + ' is back', text: 'Back online after ' + Math.round((Date.now() - o.at) / 60000) + ' min.', priority: 2, tags: 'white_check_mark' }); }
}
setTimeout(() => {
  const updated = state._lastAppVersion && state._lastAppVersion !== APP_VERSION;
  dcLog('hub', updated ? `⬆️ Hub updated to ${APP_VERSION} (was ${state._lastAppVersion})` : `🔄 Hub restarted (${APP_VERSION})`);
  notifyPeople('hub', updated ? { title: '⬆️ War Room hub updated', text: 'Now on ' + APP_VERSION + ' (was ' + state._lastAppVersion + ').', priority: 2, tags: 'arrow_up' }
    : { title: '🔄 War Room hub restarted', text: 'Running ' + APP_VERSION + '.', priority: 2, tags: 'arrows_counterclockwise' });
  state._lastAppVersion = APP_VERSION; saveState();
}, 20000);
// Reminders: due ones go to the owner's phone and/or chosen screens; daily/weekly ones come back
function checkReminders(now) {
  let changed = false;
  if (!Array.isArray(state.reminders)) state.reminders = [];
  for (const r of state.reminders) {
    if (r.done || r.deleted || !r.at || r.at > now || r.firedAt >= r.at) continue;
    r.firedAt = r.at; changed = true;
    const u = byId(state.users, r.owner);
    dcLog('reminders', `🔔 Reminder${u ? ' for **' + u.name + '**' : ''}: ${r.text}${dcScreens(r.displays)}`);
    if (r.displays && r.displays.length) raiseAlert({ title: str(r.text, 40), sub: 'REMINDER' + (u ? '  ·  ' + u.name.toUpperCase() : ''), color: color(r.color || 'amber'),
      sound: sound(r.sound || 'chime'), flash: true, displays: r.displays, until: now + 5 * 60000, source: 'reminder:' + r.id });
    if (r.phone !== false && u && ntfyOf(u).on.reminders) ntfySend(u, { title: '🔔 Reminder', text: r.text, priority: 4, tags: 'bell' });
    if (r.repeat === 'daily' || r.repeat === 'weekly') { const step = (r.repeat === 'daily' ? 1 : 7) * 86400000; while (r.at <= now) r.at += step; }
    else r.done = true;
    r.updatedAt = now;
  }
  // forget finished/deleted ones after 30 days
  const keep = state.reminders.filter(r => !((r.done || r.deleted) && now - (r.updatedAt || 0) > 30 * 86400000));
  if (keep.length !== state.reminders.length) { state.reminders = keep; changed = true; }
  return changed;
}
setInterval(() => { if (checkReminders(Date.now())) { saveState(); broadcast(); } }, 5000);

const dcPhotos = {};
async function appApi(req, res, parts, user, body, done) {
  const kind = parts[2], id = cleanId(parts[3]), sub = cleanId(parts[4]), method = req.method, now = Date.now();
  const q = new URL(req.url, 'http://x').searchParams;
  const listSummary = l => ({ id: l.id, name: l.name, items: l.items.map(it => ({ id: it.id, text: it.text, done: !!it.done, by: it.by || '' })) });
  if (kind === 'sync' && method === 'GET') {
    const online = id2 => [...clients].some(c => c.id === id2 && !c.preview);
    return json(res, 200, {
      serverNow: now, version: APP_VERSION, timezone: homeTz(), user: Object.assign(userOwn(user), { ntfy: ntfyOf(user) }),
      people: state.users.map(u => ({ id: u.id, name: u.name, color: u.color || 'blue' })),
      notes: notes.filter(n => n.owner === user.id || (n.shared && !n.deleted)).map(notePublic),
      lists: state.lists.map(listSummary),
      reminders: state.reminders.filter(r => r.owner === user.id),
      displays: state.displays.map(d => ({ id: d.id, name: d.name || d.id, online: online(d.id), sleep: !!d.sleep, mine: user.admin || (user.screens || []).includes(d.id),
        layoutId: d.layoutId || '', cast: d.cast ? (d.cast.label || d.cast.channel || d.cast.type) : '' })),
      layouts: state.layouts.filter(l => !l.hidden).map(l => ({ id: l.id, name: l.name })),
      timers: state.timers.map(t => ({ id: t.id, name: t.name, mode: t.mode, duration: t.duration, running: !!t.running, startedAt: t.startedAt, accumulated: t.accumulated })),
      alerts: alerts.filter(a => a.until > now).map(a => ({ id: a.id, title: a.title, sub: a.sub, color: a.color, until: a.until })),
      albums: albumList(), sounds: SOUNDS.filter(x => x !== 'none').concat(soundFiles().map(f => 'file:' + f)) });
  }
  // ----- Notes (private unless "shared"; only the owner edits) -----
  if (kind === 'notes' && id && (method === 'PUT' || method === 'DELETE')) {
    let n = notes.find(x => x.id === id);
    if (n && n.owner !== user.id) return json(res, 403, { error: 'That note belongs to someone else' });
    const when = Math.min(now + 60000, Number(body.updatedAt) || now);
    if (n && (n.updatedAt || 0) > when) return json(res, 200, { ok: true, note: notePublic(n), stale: true }); // the hub has a newer edit
    if (!n) { n = { id, owner: user.id, createdAt: now }; notes.push(n); }
    if (method === 'DELETE' || body.deleted) Object.assign(n, { deleted: true, title: '', body: '' });
    else Object.assign(n, { title: str(body.title || '', 200), body: str(body.body || '', 100000), shared: !!body.shared, pinned: !!body.pinned, deleted: false });
    n.updatedAt = when; saveNotes();
    return json(res, 200, { ok: true, note: notePublic(n) });
  }
  // ----- Tasks (the shared lists the wall's Tasks panels show) -----
  if (kind === 'tasks') {
    if (method === 'POST' && !id) {
      const l = { id: uniqueId(state.lists, body.name || 'list'), name: str(body.name || 'List'), items: [] };
      state.lists.push(l); return done({ list: listSummary(l) });
    }
    const l = byId(state.lists, id);
    if (!l) return json(res, 404, { error: 'No such list' });
    if (method === 'POST' && !sub) {
      const text = str(body.text, 120).trim(), iid = cleanId(body.id) || rid();
      if (!text) return json(res, 400, { error: 'Empty task' });
      if (!byId(l.items, iid)) l.items.push({ id: iid, text, done: false, by: user.name });
      return done();
    }
    const it = sub && byId(l.items, sub);
    if (!it) return json(res, method === 'DELETE' ? 200 : 404, method === 'DELETE' ? { ok: true, gone: true } : { error: 'No such task' });
    if (method === 'PUT') { if (body.text !== undefined) it.text = str(body.text, 120); if (body.done !== undefined) { it.done = !!body.done; it.doneBy = user.name; } return done(); }
    if (method === 'DELETE') { l.items = l.items.filter(x => x !== it); return done(); }
  }
  // ----- Photos: raw JPEG/PNG upload into an album (sub-folder of the photos folder) -----
  if (kind === 'photos' && method === 'POST') {
    const album = String(q.get('album') || '').replace(/[\\/:*?"<>|]/g, '').replace(/^\.+/, '').trim().slice(0, 60);
    let name = String(q.get('name') || '').replace(/[^\w .()-]/g, '').replace(/^\.+/, '').trim().slice(0, 80);
    const ext = path.extname(name).toLowerCase();
    if (!['.jpg', '.jpeg', '.png'].includes(ext)) return json(res, 400, { error: 'Send JPEG or PNG' });
    const dir = album ? path.join(PHOTOS_DIR, album) : PHOTOS_DIR;
    if (!path.resolve(dir).startsWith(PHOTOS_DIR)) return json(res, 400, { error: 'Bad album' });
    const expect = parseInt(req.headers['content-length'], 10) || 0;
    if (expect > 60e6) return json(res, 413, { error: 'Photos must be under 60 MB' });
    fs.mkdirSync(dir, { recursive: true });
    let dest = path.join(dir, name);
    if (fs.existsSync(dest)) {
      if (expect && fs.statSync(dest).size === expect) { req.resume(); return json(res, 200, { ok: true, skipped: true, album, name }); } // already sent
      const base = path.basename(name, ext); let i = 2;
      while (fs.existsSync(path.join(dir, `${base} (${i})${ext}`))) i++;
      name = `${base} (${i})${ext}`; dest = path.join(dir, name);
    }
    const tmp = dest + '.part';
    const ok = await new Promise(resolve => {
      const out = fs.createWriteStream(tmp); let size = 0;
      req.on('data', c => { size += c.length; if (size > 60e6) { req.destroy(); out.destroy(); resolve(false); } });
      req.pipe(out); out.on('finish', () => resolve(!expect || size === expect)); out.on('error', () => resolve(false)); req.on('aborted', () => resolve(false));
    });
    if (!ok) { try { fs.unlinkSync(tmp); } catch (e) { /* gone */ } return json(res, 400, { error: 'Upload was cut short' }); }
    fs.renameSync(tmp, dest);
    clearTimeout(appApi.scanT); appApi.scanT = setTimeout(scanPhotos, 1500);
    const pk = user.name + '|' + album; dcPhotos[pk] = (dcPhotos[pk] || 0) + 1;
    if (!dcPhotos._t) dcPhotos._t = setTimeout(() => { for (const [k, n] of Object.entries(dcPhotos)) if (k !== '_t') { const [who, alb] = k.split('|'); dcLog('photos', `🖼️ **${who}** uploaded ${n} photo${n === 1 ? '' : 's'} to ${alb || 'the main folder'}`); } for (const k of Object.keys(dcPhotos)) delete dcPhotos[k]; }, 60000);
    if (!appApi.lastLog || now - appApi.lastLog > 10000) { appApi.lastLog = now; console.log(`[photos] ${user.name} is uploading to ${album || 'the main folder'}`); }
    return json(res, 200, { ok: true, album, name });
  }
  // ----- Reminders -----
  if (kind === 'reminders' && id && (method === 'PUT' || method === 'DELETE')) {
    let r = state.reminders.find(x => x.id === id);
    if (r && r.owner !== user.id) return json(res, 403, { error: 'Not yours' });
    if (!r) { r = { id, owner: user.id, createdAt: now, firedAt: 0 }; state.reminders.push(r); }
    if (method === 'DELETE' || body.deleted) r.deleted = true;
    else {
      const at = Number(body.at) || 0;
      if (at !== r.at) r.firedAt = 0;
      Object.assign(r, { text: str(body.text || 'Reminder', 200), at, phone: body.phone !== false, done: !!body.done,
        displays: (Array.isArray(body.displays) ? body.displays : []).map(String).filter(x => byId(state.displays, x)),
        repeat: ['daily', 'weekly'].includes(body.repeat) ? body.repeat : 'none', sound: sound(body.sound || 'chime'), color: color(body.color || 'amber'), deleted: false });
    }
    r.updatedAt = now;
    return done({ reminder: r });
  }
  // ----- Phone alerts (ntfy) -----
  if (kind === 'ntfy' && method === 'PUT') {
    const n = user.ntfy = user.ntfy || {};
    if (body.server !== undefined) { const sv = String(body.server || '').trim().replace(/\/+$/, ''); n.server = /^https?:\/\/[^\s]+$/.test(sv) ? sv.slice(0, 200) : 'https://ntfy.sh'; }
    if (body.topic !== undefined) n.topic = String(body.topic || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    if (body.on && typeof body.on === 'object') { n.on = {}; for (const k of NTFY_EVENTS) n.on[k] = body.on[k] !== false; }
    return done({ ntfy: ntfyOf(user) });
  }
  if (kind === 'ntfy' && method === 'POST' && id === 'test') {
    const r = await ntfySend(user, { title: '👋 War Room test', text: 'Phone alerts from the hub are working.', tags: 'tada' });
    return json(res, r.ok ? 200 : 502, r);
  }
  // A message to someone's phone (or everyone's): the other way round from pushing to the wall
  if (kind === 'message' && method === 'POST') {
    const to = String(body.to || 'all'), text = str(body.text || '', 1000);
    if (!text) return json(res, 400, { error: 'Write a message' });
    const targets = state.users.filter(u => u.id !== user.id && (to === 'all' || u.id === to));
    let sent = 0;
    for (const u of targets) { const n = ntfyOf(u); if (n.topic && n.on.messages) { ntfySend(u, { title: '💬 ' + user.name + (body.title ? ': ' + str(body.title, 60) : ''), text, priority: 4, tags: 'speech_balloon' }); sent++; } }
    return json(res, 200, { ok: true, sent });
  }
  // ----- Timers (anyone signed in can run them, like the buttons on the wall's admin page) -----
  if (kind === 'timers' && method === 'POST') {
    const t = byId(state.timers, id);
    if (!t) return json(res, 404, { error: 'No such timer' });
    if (sub === 'start' && !t.running) { t.running = true; t.startedAt = now; }
    else if (sub === 'pause' && t.running) { t.accumulated = timerElapsed(t, now); t.running = false; }
    else if (sub === 'reset') { t.running = false; t.accumulated = 0; t.startedAt = 0; alerts = alerts.filter(a => a.source !== 'timer:' + t.id); }
    else if (sub === 'restart') { t.running = true; t.accumulated = 0; t.startedAt = now; }
    else if (sub === 'add') { const sec = Number(body.seconds) || 0; t.accumulated += (t.mode === 'countdown' ? -sec : sec) * 1000; }
    else return json(res, 400, { error: 'start, pause, reset, restart or add' });
    dcLog('timers', `⏱️ **${user.name}** ${{ start: 'started', pause: 'paused', reset: 'reset', restart: 'restarted', add: 'changed' }[sub]} the timer **${t.name}**`);
    return done();
  }
  if (kind === 'alerts' && id && method === 'POST' && sub === 'dismiss') { dismissAlert(id); return json(res, 200, { ok: true }); }
  return json(res, 404, { error: 'Not found' });
}


// ---------- Discord: a requests channel that becomes a checklist (one thread per request), and a log channel ----------
// The hub runs a small Discord bot using only Discord's web API (no extra software): every few seconds it looks
// for new messages in the requests channel, turns each into an item on the "Requests" task list (so it shows on
// the wall and in the app) plus a thread for talking about it, and keeps the two in step. Everything that happens
// on the wall can also be posted to a log channel.
const DC_EVENTS = [
  ['requests', 'Requests (new, started, stopped, done)'], ['alarms', 'Alarms'], ['timers', 'Timers'], ['alerts', 'Alerts on the wall & red alert'],
  ['twitch', 'Twitch (live, offline, title/game changes)'], ['reminders', 'Reminders'], ['screens', 'Screens (offline/back, what people put on them)'],
  ['people', 'People signing in'], ['photos', 'Photo uploads'], ['hub', 'Hub restarts & updates']];
const DC_STATUS = { new: { icon: '🆕', word: 'New' }, started: { icon: '▶️', word: 'Started' }, stopped: { icon: '⏸️', word: 'Stopped' },
  done: { icon: '✅', word: 'Done' }, removed: { icon: '🗑️', word: 'Removed' } };
const dcCfg = () => { if (!state.discord) state.discord = { token: '', requestsChannel: '', logChannel: '', after: '', on: {} }; if (!state.discord.on) state.discord.on = {}; return state.discord; };
const dcReqs = () => { if (!Array.isArray(state.discordRequests)) state.discordRequests = []; return state.discordRequests; };
const dc = { me: null, app: '', error: '', logError: '', channels: {}, busy: false, logQ: [], patches: {}, lastThreadPoll: {}, warnedEmpty: false };
const snowflakeNow = () => ((BigInt(Date.now()) - 1420070400000n) << 22n).toString();
const sfMax = (a, b) => (!a ? b : !b ? a : (BigInt(a) > BigInt(b) ? a : b));
const dcSleep = ms => new Promise(r => setTimeout(r, ms));
let dcChain = Promise.resolve();
// One request at a time; waits politely when Discord says "slow down" (unless told not to, e.g. thread renames that can be held for minutes)
function dcApi(method, p, body, opts) {
  const run = async () => {
    const token = dcCfg().token;
    if (!token) throw new Error('No Discord bot token');
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch((process.env.DISCORD_API || 'https://discord.com/api/v10') + p, { method, signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json', 'User-Agent': `DiscordBot (https://github.com/missingo2141/war-room, ${APP_VERSION})` },
        body: body ? JSON.stringify(body) : undefined });
      const txt = await r.text(); let j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) { /* not JSON */ }
      if (r.status === 429) {
        const wait = Math.max(0.5, Number((j && j.retry_after) || r.headers.get('retry-after') || 2));
        if (opts && opts.noWait && wait > 5) { const e = new Error('rate limited'); e.retryAfter = wait; throw e; }
        await dcSleep(Math.min(wait, 30) * 1000 + 150); continue;
      }
      if (!r.ok) {
        const code = j && j.code, msg = (j && j.message) || txt.slice(0, 120);
        const hint = r.status === 401 ? ' - the bot token is wrong (Discord Developer Portal → your app → Bot → Reset Token)'
          : code === 50001 || code === 50013 ? ' - the bot can\'t see or post in that channel: invite it with the link in the admin, and check the channel\'s permissions'
          : code === 10003 ? ' - no channel with that ID (right-click the channel → Copy Channel ID)' : '';
        const e = new Error(`Discord ${r.status}: ${msg}${hint}`); e.status = r.status; e.code = code; throw e;
      }
      return j;
    }
    throw new Error('Discord kept saying slow down');
  };
  const out = dcChain.then(run, run);
  dcChain = out.catch(() => {});
  return out;
}
const dcSend = (channel, content) => dcApi('POST', `/channels/${channel}/messages`, { content: String(content).slice(0, 1990), allowed_mentions: { parse: [] } });
const dcReact = (channel, msg, emoji, remove) => dcApi(remove ? 'DELETE' : 'PUT', `/channels/${channel}/messages/${msg}/reactions/${encodeURIComponent(emoji)}/@me`).catch(() => {});

// ----- log channel: lines are collected and sent a few at a time -----
const dcScreens = ids => (ids && ids.length ? ' (' + ids.map(i => { const d = byId(state.displays, i); return d ? d.name || i : i; }).join(', ') + ')' : '');
function dcForAlert(a) {
  const src = String(a.source || ''), t = '**' + a.title + '**', where = dcScreens(a.displays);
  if (src.startsWith('twitch') || src.startsWith('reminder:')) return;
  if (src.startsWith('alarm:')) dcLog('alarms', `⏰ Alarm ${t} ringing${a.sub === 'TEST' ? ' (test)' : ''}${where}`);
  else if (src.startsWith('timer:')) dcLog('timers', `⏱️ Timer ${t}: time's up${where}`);
  else dcLog('alerts', `⚠️ Alert on the wall: ${t}${a.sub ? ' - ' + a.sub : ''}${where}`);
}
const dcCatFor = a => { const s0 = String(a.source || ''); return s0.startsWith('alarm:') ? 'alarms' : s0.startsWith('timer:') ? 'timers' : s0.startsWith('reminder:') ? 'reminders' : s0.startsWith('twitch') ? 'twitch' : 'alerts'; };
function dcLog(cat, line) {
  const c = dcCfg();
  if (!c.token || !c.logChannel || c.on[cat] === false) return;
  dc.logQ.push(String(line).replace(/@(everyone|here)/g, '@​$1').slice(0, 500));
  if (dc.logQ.length > 200) dc.logQ.splice(0, dc.logQ.length - 200);
}
async function dcFlushLog() {
  const c = dcCfg();
  if (!dc.logQ.length || !c.token || !c.logChannel || dc.flushing) return;
  dc.flushing = true;
  try {
    while (dc.logQ.length) {
      let msg = '';
      while (dc.logQ.length && (msg + dc.logQ[0]).length < 1900) msg += (msg ? '\n' : '') + dc.logQ.shift();
      if (!msg) msg = dc.logQ.shift().slice(0, 1900);
      await dcSend(c.logChannel, msg);
      dc.logError = '';
    }
  } catch (e) { dc.logError = e.message; if (!dc.logErrShown) { console.log('[discord] log channel:', e.message); dc.logErrShown = true; } }
  finally { dc.flushing = false; }
}
setInterval(dcFlushLog, 3000);

// ----- requests -----
function dcList() {
  let l = byId(state.lists, 'requests');
  if (!l) { l = { id: 'requests', name: 'Requests', items: [] }; state.lists.push(l); }
  return l;
}
const dcItemText = r => (r.status === 'started' ? '▶ ' : r.status === 'stopped' ? '⏸ ' : '') + r.text;
const dcThreadName = r => (DC_STATUS[r.status].icon + ' ' + r.text).slice(0, 95);
function dcSyncItem(r) {
  const l = dcList(), it = byId(l.items, 'dc-' + r.id);
  if (r.status === 'removed') { if (it) l.items = l.items.filter(x => x !== it); return; }
  if (it) { it.text = dcItemText(r).slice(0, 120); it.done = r.status === 'done'; }
  else l.items.push({ id: 'dc-' + r.id, text: dcItemText(r).slice(0, 120), done: r.status === 'done', by: r.by });
}
// Thread renames are limited by Discord to 2 per 10 minutes, so they're queued: the newest wins
function dcPatchThread(r, wasClosed) {
  if (!r.threadId) return;
  const prev = dc.patches[r.threadId] || {};
  dc.patches[r.threadId] = { name: dcThreadName(r), archived: r.status === 'done' || r.status === 'removed', reopen: !!(wasClosed || prev.reopen), notBefore: prev.notBefore || 0 };
}
async function dcRunPatches() {
  for (const [tid, p] of Object.entries(dc.patches)) {
    if (p.notBefore > Date.now()) continue;
    try {
      if (!p.archived && p.reopen) await dcApi('PATCH', `/channels/${tid}`, { archived: false }, { noWait: true }).catch(e => { if (e.retryAfter) throw e; });
      await dcApi('PATCH', `/channels/${tid}`, p.archived ? { name: p.name, archived: true } : { name: p.name }, { noWait: true });
      if (dc.patches[tid] === p) delete dc.patches[tid];
    } catch (e) {
      if (e.retryAfter) { p.notBefore = Date.now() + e.retryAfter * 1000 + 1000; continue; }
      if (e.status === 404 || e.status === 403) delete dc.patches[tid];
      console.log('[discord] thread update:', e.message);
    }
  }
}
async function dcSetStatus(r, status, by, quiet) {
  if (!DC_STATUS[status] || r.status === status) return;
  const old = r.status;
  r.status = status; r.updatedAt = Date.now();
  dcSyncItem(r); saveState(); broadcast();
  const s = DC_STATUS[status], c = dcCfg();
  dcLog('requests', `${s.icon} **${r.text}** - ${s.word.toLowerCase()}${by ? ' by ' + by : ''}`);
  if (!c.token) return;
  try {
    if (r.threadId && !quiet) await dcSend(r.threadId, `${s.icon} **${s.word}**${by ? ' by ' + by : ''}`);
    await dcReact(c.requestsChannel, r.id, DC_STATUS[old].icon, true);
    if (status !== 'removed') await dcReact(c.requestsChannel, r.id, s.icon);
  } catch (e) { dc.error = e.message; }
  dcPatchThread(r, old === 'done' || old === 'removed');
}
async function dcNote(r, text, by) {
  r.note = str(text, 300); r.noteBy = by || ''; r.updatedAt = Date.now(); saveState(); broadcast();
  dcLog('requests', `📝 **${r.text}** - ${by ? by + ': ' : ''}${r.note}`);
  if (r.threadId) await dcSend(r.threadId, `📝 ${by ? '**' + by + ':** ' : ''}${r.note}`).catch(e => { dc.error = e.message; });
}
async function dcNewRequest(m) {
  const c = dcCfg();
  const content = String(m.content || '').trim();
  const first = content.split('\n').map(x => x.trim()).find(Boolean) || (m.attachments && m.attachments.length ? '(picture)' : '');
  const by = (m.member && m.member.nick) || m.author.global_name || m.author.username;
  const r = { id: m.id, text: first.replace(/\s+/g, ' ').slice(0, 110), full: content.slice(0, 1500), by, status: 'new', threadId: '', after: '',
    createdAt: Date.parse(m.timestamp) || Date.now(), updatedAt: Date.now(), note: '', guild: dc.channels[c.requestsChannel] && dc.channels[c.requestsChannel].guild };
  dcReqs().push(r); dcSyncItem(r); saveState(); broadcast();
  console.log(`[discord] new request from ${by}: ${r.text}`);
  dcLog('requests', `🆕 New request from **${by}**: ${r.text}`);
  try {
    if (m.thread && m.thread.id) r.threadId = m.thread.id;   // someone already made a thread on it
    else {
      const t = await dcApi('POST', `/channels/${c.requestsChannel}/messages/${m.id}/threads`, { name: dcThreadName(r), auto_archive_duration: 10080 });
      r.threadId = t.id;
    }
    r.after = snowflakeNow();
    await dcSend(r.threadId, '📋 Added to the War Room checklist.\nReply here with **!start**, **!stop**, **!done** or **!reopen**. Anything else you write is kept as the latest update.');
    await dcReact(c.requestsChannel, m.id, DC_STATUS.new.icon);
  } catch (e) { dc.error = e.message; console.log('[discord] could not make a thread:', e.message); }
  saveState();
}
// Commands typed in a request's thread
async function dcThreadMessage(r, m) {
  const by = (m.member && m.member.nick) || m.author.global_name || m.author.username;
  const t = String(m.content || '').trim(), cmd = t.toLowerCase().split(/\s+/)[0];
  if (cmd === '!start' || cmd === '!resume') return dcSetStatus(r, 'started', by);
  if (cmd === '!stop' || cmd === '!pause') return dcSetStatus(r, 'stopped', by);
  if (cmd === '!done' || cmd === '!close' || cmd === '!finish') return dcSetStatus(r, 'done', by);
  if (cmd === '!reopen' || cmd === '!new') return dcSetStatus(r, 'new', by);
  if (cmd === '!rename' && t.slice(7).trim()) { r.text = t.slice(7).trim().slice(0, 110); dcSyncItem(r); dcPatchThread(r); saveState(); broadcast(); return; }
  if (t && !t.startsWith('!')) { r.note = t.slice(0, 300); r.noteBy = by; r.updatedAt = Date.now(); saveState(); broadcast(); }
}
async function dcChannelInfo(id) {
  if (!id) return null;
  if (dc.channels[id] && Date.now() - dc.channels[id].at < 3600000) return dc.channels[id];
  const ch = await dcApi('GET', `/channels/${id}`);
  dc.channels[id] = { name: ch.name, guild: ch.guild_id, at: Date.now() };
  return dc.channels[id];
}
async function dcTick() {
  const c = dcCfg();
  if (!c.token || dc.busy) return;
  dc.busy = true;
  try {
    if (!dc.me) {
      dc.me = await dcApi('GET', '/users/@me');
      try { dc.app = (await dcApi('GET', '/oauth2/applications/@me')).id; } catch (e) { dc.app = dc.me.id; }
      console.log(`[discord] signed in as ${dc.me.username}`);
    }
    if (c.logChannel) await dcChannelInfo(c.logChannel).catch(e => { dc.logError = e.message; });
    if (c.requestsChannel) {
      await dcChannelInfo(c.requestsChannel);
      if (!c.after) { c.after = snowflakeNow(); saveState(); }   // start from now: older messages aren't imported
      const got = await dcApi('GET', `/channels/${c.requestsChannel}/messages?after=${c.after}&limit=50`) || [];
      got.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
      for (const m of got) {
        c.after = sfMax(c.after, m.id);
        if (m.author && m.author.bot) continue;
        if (![0, 19].includes(m.type)) continue;
        if (!String(m.content || '').trim() && !(m.attachments || []).length) {
          dc.error = 'Messages arrive empty: in the Discord Developer Portal → your app → Bot, turn on MESSAGE CONTENT INTENT';
          continue;
        }
        if (String(m.content || '').trim().startsWith('!')) continue;
        if (dcReqs().some(r => r.id === m.id)) continue;
        await dcNewRequest(m);
      }
      saveState();
      // threads: open ones every ~20 s, finished ones every ~2 min for a week (so !reopen works)
      const now = Date.now();
      for (const r of dcReqs()) {
        if (!r.threadId || r.status === 'removed') continue;
        const every = r.status === 'done' ? 120000 : 20000;
        if (r.status === 'done' && now - r.updatedAt > 7 * 86400000) continue;
        if (now - (dc.lastThreadPoll[r.id] || 0) < every) continue;
        dc.lastThreadPoll[r.id] = now;
        try {
          const msgs = await dcApi('GET', `/channels/${r.threadId}/messages?after=${r.after || r.threadId}&limit=20`) || [];
          msgs.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
          for (const m of msgs) {
            r.after = sfMax(r.after, m.id);
            if (m.author && !m.author.bot) await dcThreadMessage(r, m);
          }
        } catch (e) { if (e.status === 404) { r.threadId = ''; } }
      }
    }
    // the checklist on the wall/app/admin changed? (ticked, unticked, deleted)
    const l = byId(state.lists, 'requests');
    if (l) for (const r of dcReqs()) {
      if (r.status === 'removed') continue;
      const it = byId(l.items, 'dc-' + r.id);
      if (!it) await dcSetStatus(r, 'removed', 'the checklist');
      else if (it.done && r.status !== 'done') await dcSetStatus(r, 'done', it.doneBy || 'the checklist');
      else if (!it.done && r.status === 'done') await dcSetStatus(r, 'new', 'the checklist');
    }
    await dcRunPatches();
    // forget finished requests after 30 days
    const keep = dcReqs().filter(r => !((r.status === 'done' || r.status === 'removed') && Date.now() - r.updatedAt > 30 * 86400000));
    if (keep.length !== dcReqs().length) { state.discordRequests = keep; saveState(); }
    if (!/MESSAGE CONTENT/.test(dc.error)) dc.error = '';
  } catch (e) {
    if (dc.error !== e.message) console.log('[discord]', e.message);
    dc.error = e.message;
    if (e.status === 401) dc.me = null;
  } finally { dc.busy = false; }
}
setInterval(dcTick, 8000);
setTimeout(dcTick, 4000);
function dcPublic() {
  const c = dcCfg();
  const perms = (1n << 10n) | (1n << 11n) | (1n << 6n) | (1n << 16n) | (1n << 14n) | (1n << 34n) | (1n << 35n) | (1n << 38n);
  return { hasToken: !!c.token, tokenHint: c.token ? '••••••••' + c.token.slice(-4) : '', requestsChannel: c.requestsChannel, logChannel: c.logChannel, on: c.on,
    events: DC_EVENTS, bot: dc.me ? (dc.me.global_name || dc.me.username) : '', error: dc.error, logError: dc.logError,
    channelNames: { requests: (dc.channels[c.requestsChannel] || {}).name || '', log: (dc.channels[c.logChannel] || {}).name || '' },
    invite: dc.app ? `https://discord.com/oauth2/authorize?client_id=${dc.app}&scope=bot&permissions=${perms}` : '',
    requests: dcReqs().filter(r => r.status !== 'removed').slice(-100).reverse().map(r => ({ id: r.id, text: r.text, full: r.full, by: r.by, status: r.status,
      note: r.note, noteBy: r.noteBy, createdAt: r.createdAt, updatedAt: r.updatedAt,
      url: r.threadId && r.guild ? `https://discord.com/channels/${r.guild}/${r.threadId}` : '' })) };
}
async function discordApi(req, res, parts, body) {
  const c = dcCfg(), sub = parts[3], id = parts[4];
  if (req.method === 'PUT' && !sub) {
    if (body.token !== undefined && !/^•/.test(body.token)) { c.token = String(body.token || '').trim().replace(/^Bot\s+/i, '').slice(0, 200); dc.me = null; dc.error = ''; }
    const chan = v => String(v || '').replace(/[^0-9]/g, '').slice(0, 25);
    if (body.requestsChannel !== undefined && chan(body.requestsChannel) !== c.requestsChannel) { c.requestsChannel = chan(body.requestsChannel); c.after = ''; }
    if (body.logChannel !== undefined) { c.logChannel = chan(body.logChannel); dc.logError = ''; dc.logErrShown = false; }
    if (body.on && typeof body.on === 'object') for (const [k] of DC_EVENTS) c.on[k] = body.on[k] !== false;
    saveState(); setTimeout(dcTick, 300);
    return json(res, 200, { ok: true, discord: dcPublic() });
  }
  if (req.method === 'POST' && sub === 'test') {
    try {
      dc.me = null; await dcTick();
      if (!dc.me) throw new Error(dc.error || 'Could not sign in');
      if (c.logChannel) await dcSend(c.logChannel, '👋 War Room hub connected - this channel gets the log.');
      if (c.requestsChannel) await dcApi('GET', `/channels/${c.requestsChannel}/messages?limit=1`);
      return json(res, 200, { ok: true, discord: dcPublic() });
    } catch (e) { return json(res, 200, { ok: false, error: e.message, discord: dcPublic() }); }
  }
  if (sub === 'requests' && id && req.method === 'POST') {
    const r = dcReqs().find(x => x.id === id);
    if (!r) return json(res, 404, { error: 'No such request' });
    const cu = currentUser(req), by = (cu && cu.name) || 'the admin';
    if (body.status) await dcSetStatus(r, String(body.status), by);
    if (body.note) await dcNote(r, body.note, by);
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'Not found' });
}


// ---------- Star Wars: Droid Tycoon (Fortnite) timers ----------
// World Missions start every 35 minutes on one clock shared by every server and run for 5 minutes.
// Blueprints land at fixed UTC minutes (Kyber :15, Mythic :55, Stellar :05 and :35).
// Events have no public feed, so the schedule is a list kept here (editable in the admin) and seeded with the known one.
const DT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function droidDefaults() {
  return {
    every: 35, length: 5,
    anchor: Date.UTC(2026, 11, 31, 1, 55),   // a mission started at 01:55 UTC on 31 Dec 2026 (checked against droidtycoonhelper.com)
    mission: null,                            // { type, until } - which mission is up, set from the admin when it appears
    events: [
      { id: 'newyear27', name: "New Year's Event", main: true, repeat: 'once', start: '2027-01-01T00:00', hours: 24, bonus: 'Hourly ball drop: 5-min Stellar/Kyber/Scourge surge, New Year 2027 Paint', on: true, every: 60, offset: 0, everyLabel: 'Ball drop', tickSound: 'arcade' },
      { id: 'scourgefri', name: 'Scourge Friday', main: true, repeat: 'weekly', day: 5, time: '05:00', hours: 24, bonus: 'Scourge droids spawn, Scourge Prime returns', on: true },
      { id: 'advent26', name: 'Advent Calendar', main: false, repeat: 'once', start: '2026-12-04T21:00', hours: 720, bonus: 'Daily gift at the Winter Station', on: true },
      { id: 'megathu', name: 'Mega Crate', main: false, repeat: 'weekly', day: 4, time: '15:00', hours: 3, bonus: 'Mega Crate every 10 min', on: true, every: 10, offset: 0, everyLabel: 'Mega Crate', tickSound: 'bell' },
      { id: 'megafri', name: 'Mega Crate', main: false, repeat: 'weekly', day: 5, time: '01:00', hours: 3, bonus: 'Mega Crate every 10 min', on: true, every: 10, offset: 0, everyLabel: 'Mega Crate', tickSound: 'bell' },
      { id: 'dancetue', name: 'Dance Party', main: false, repeat: 'weekly', day: 2, time: '15:00', hours: 3, bonus: '', on: true },
      { id: 'dancewed', name: 'Dance Party', main: false, repeat: 'weekly', day: 3, time: '01:00', hours: 3, bonus: '', on: true }
    ]
  };
}
function droidCfg() {
  if (!state.droid || !Array.isArray(state.droid.events)) state.droid = droidDefaults();
  if (!state.droid.v2) {   // 1.19.1: fill in what happens during the built-in events, once
    state.droid.v2 = true;
    for (const d of droidDefaults().events) { const e = state.droid.events.find(x => x.id === d.id); if (e && e.every === undefined && d.every) Object.assign(e, { every: d.every, offset: d.offset, everyLabel: d.everyLabel, tickSound: d.tickSound }); }
  }
  return state.droid;
}
const DT_MISSIONS = ['Sarlacc Fishing', 'Destroy Rocks', 'Eliminate Stormtroopers', 'Defend the Base', 'Scourge Mission'];
function cleanDroidEvent(e) {
  const repeat = e.repeat === 'weekly' ? 'weekly' : 'once';
  const out = { id: String(e.id || '').replace(/[^\w-]/g, '').slice(0, 30) || rid(), name: str(e.name || 'Event', 50), main: !!e.main, repeat,
    hours: Math.max(0.25, Math.min(2000, Number(e.hours) || 24)), bonus: str(e.bonus || '', 160), on: e.on !== false,
    // something that happens again and again while it runs (a crate drop, a dance, a ball drop): every N minutes from the start + offset
    every: Math.max(0, Math.min(720, Number(e.every) || 0)), offset: Math.max(0, Math.min(720, Number(e.offset) || 0)),
    everyLabel: str(e.everyLabel || '', 30), tickSound: e.tickSound ? sound(e.tickSound) : 'none', startSound: e.startSound ? sound(e.startSound) : '' };
  if (repeat === 'weekly') { out.day = Math.max(0, Math.min(6, parseInt(e.day, 10) || 0)); out.time = /^\d{1,2}:\d{2}$/.test(e.time || '') ? e.time.padStart(5, '0') : '00:00'; }
  else out.start = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(e.start || '') ? e.start : new Date().toISOString().slice(0, 16);
  return out;
}
// Every run of every event that's on now or starts in the next `days` days (UTC times)
function droidOccurrences(now, days) {
  const out = [], horizon = now + days * 86400000;
  for (const ev of droidCfg().events) {
    if (ev.on === false) continue;
    const dur = ev.hours * 3600000, bonus = String(ev.bonus || '').split(/\s*,\s*/).filter(Boolean);
    const add = s => { if (s + dur > now && s < horizon) out.push({ id: ev.id, n: ev.name, main: !!ev.main, s, e: s + dur, bonus,
      every: (ev.every || 0) * 60000, offset: (ev.offset || 0) * 60000, lbl: ev.everyLabel || '', tick: ev.tickSound || 'none', snd: ev.startSound || '' }); };
    if (ev.repeat === 'weekly') {
      const [h, m] = String(ev.time || '00:00').split(':').map(Number), d = new Date(now);
      let s = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m) - ((d.getUTCDay() - ev.day + 7) % 7) * 86400000;
      for (s -= 7 * 86400000; s < horizon; s += 7 * 86400000) add(s);
    } else add(Date.parse(ev.start + ':00Z'));
  }
  return out.sort((a, b) => a.s - b.s);
}
function droidPayload(now) {
  const c = droidCfg();
  return { every: c.every * 60000, len: c.length * 60000, anchor: c.anchor, mission: c.mission && c.mission.until > now ? c.mission : null, occ: droidOccurrences(now, 21) };
}
// the next / current mission window
function droidMissionAt(now) {
  const c = droidCfg(), every = c.every * 60000, len = c.length * 60000;
  const start = c.anchor + Math.floor((now - c.anchor) / every) * every;
  return now < start + len ? { start, end: start + len, live: true } : { start: start + every, end: start + every + len, live: false };
}
async function droidApi(req, res, parts, body) {
  const c = droidCfg(), sub = parts[3];
  if (req.method === 'GET') return json(res, 200, { droid: c, missions: DT_MISSIONS, next: droidMissionAt(Date.now()), occ: droidOccurrences(Date.now(), 21) });
  if (req.method === 'PUT' && !sub) {
    if (body.every !== undefined) c.every = Math.max(5, Math.min(240, parseInt(body.every, 10) || 35));
    if (body.length !== undefined) c.length = Math.max(1, Math.min(60, parseInt(body.length, 10) || 5));
    if (body.nextIn !== undefined) {   // "the next mission starts in mm:ss" from the game, to line the clock up
      const sec = Math.max(0, Math.min(c.every * 60, Number(body.nextIn) || 0));
      c.anchor = Date.now() + sec * 1000;
      console.log(`[droid] world mission clock set: next one in ${Math.round(sec)} s`);
    }
    if (Array.isArray(body.events)) c.events = body.events.slice(0, 60).map(cleanDroidEvent);
    if (body.reset) Object.assign(c, droidDefaults());
    saveState(); broadcast();
    return json(res, 200, { ok: true, droid: c, next: droidMissionAt(Date.now()), occ: droidOccurrences(Date.now(), 21) });
  }
  if (req.method === 'POST' && sub === 'mission') {   // which mission is up (the one running now, or the next one)
    const type = str(body.type || '', 40), w = droidMissionAt(Date.now());
    c.mission = type ? { type, until: w.end } : null;
    if (type) dcLog('alerts', `🤖 Droid Tycoon world mission: **${type}**${w.live ? ' (on now)' : ''}`);
    saveState(); broadcast();
    return json(res, 200, { ok: true });
  }
  return json(res, 404, { error: 'Not found' });
}
// events start and end on their own, so give the screens a fresh schedule every few hours
setInterval(() => { if (state.layouts.some(l => l.panels.some(p => p.type === 'droid')) || state.displays.some(d => d.cast && d.cast.type === 'droid')) broadcast(); }, 3 * 3600000);

// ---------- Pokémon GO events (from LeekDuck.com, via the ScrapedDuck feed) ----------
// Fetched every 2 hours (only while a screen has the panel) and kept on disk, so a short internet drop doesn't empty it.
const POGO_URL = 'https://raw.githubusercontent.com/bigfoott/ScrapedDuck/data/events.min.json';
const POGO_FILE = path.join(DATA_DIR, 'pogo-events.json');
const pogo = { list: null, at: 0, error: '', busy: false, tried: 0 };
try { const c = JSON.parse(fs.readFileSync(POGO_FILE, 'utf8')); if (Array.isArray(c.list)) { pogo.list = c.list; pogo.at = c.at || 0; } } catch (e) { /* not fetched yet */ }
async function refreshPogo(force) {
  if (pogo.busy || (!force && (Date.now() - pogo.at < 2 * 3600000 || Date.now() - pogo.tried < 5 * 60000))) return;
  pogo.busy = true; pogo.tried = Date.now();
  try {
    const r = await fetch(POGO_URL, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'WarRoomHub/' + APP_VERSION } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = await r.json();
    if (!Array.isArray(list)) throw new Error('unexpected data');
    pogo.list = list; pogo.at = Date.now(); pogo.error = '';
    fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(POGO_FILE, JSON.stringify({ at: pogo.at, list }));
    console.log(`[pogo] ${list.length} events from LeekDuck`);
    broadcast();
  } catch (e) { pogo.error = e.message; console.log('[pogo] fetch failed:', e.message); }
  finally { pogo.busy = false; }
}
const POGO_CATS = ['cday', 'spot', 'raid', 'research', 'event', 'bonus', 'rocket', 'gbl', 'season'];
function pogoCat(t) {
  t = String(t || '');
  if (t === 'community-day') return 'cday';
  if (t === 'pokemon-spotlight-hour') return 'spot';
  if (t === 'bonus-hour') return 'bonus';
  if (/^(raid-|elite-raids|max-)/.test(t)) return 'raid';
  if (/research/.test(t) && t !== 'giovanni-special-research') return 'research';
  if (/rocket|giovanni/.test(t)) return 'rocket';
  if (t === 'go-battle-league') return 'gbl';
  if (t === 'season' || t === 'update' || t === 'go-pass') return 'season';
  return 'event';
}
// Times with no zone are local time (the same clock time everywhere), so they're read in the wall's timezone; "...Z" is worldwide (UTC)
function pogoTime(s, tz) {
  if (!s) return null;
  if (/(Z|[+-]\d\d:?\d\d)$/.test(s)) return Date.parse(s) || null;
  return localToEpoch(String(s).slice(0, 16), tz);
}
const pogoImg = u => u && /^https:\/\/(www\.)?leekduck\.com\//.test(u) ? '/pogo-img?u=' + encodeURIComponent(u) : '';
function pogoFor(p, tz) {
  if (!pogo.list) return [];
  const now = Date.now(), until = now + p.days * 86400000, hide = p.hide || [], out = [];
  for (const ev of pogo.list) {
    const c = pogoCat(ev.eventType);
    if (hide.includes(c)) continue;
    const s = pogoTime(ev.start, tz), e = pogoTime(ev.end, tz);
    if (!s || !e || e <= now || s > until) continue;
    const x = ev.extraData || {}, sp = x.spotlight, cd = x.communityday, rb = x.raidbattles || ev.raidbattles, bt = x.breakthrough;
    let detail = '', pic = '';
    if (sp && sp.name) { detail = sp.name + (sp.bonus ? '  ·  ' + sp.bonus : ''); pic = sp.image; }
    else if (cd && cd.spawns && cd.spawns.length) { detail = cd.spawns.map(z => z.name).slice(0, 3).join(', '); pic = cd.spawns[0].image; }
    else if (rb && rb.bosses && rb.bosses.length) { detail = rb.bosses.map(z => z.name).slice(0, 4).join(', '); pic = rb.bosses[0].image; }
    else if (bt && bt.name) { detail = bt.name; pic = bt.image; }
    out.push({ id: ev.eventID, n: ev.name, h: ev.heading || '', c, s, e, d: detail, pic: pogoImg(pic), img: pogoImg(ev.image) });
  }
  // what's on now first (ending soonest), then the rest by start
  out.sort((a, b) => ((a.s <= now) === (b.s <= now) ? (a.s <= now ? a.e - b.e : a.s - b.s) : (a.s <= now ? -1 : 1)));
  return out.slice(0, 80);
}
// Event and Pokémon pictures, fetched once from LeekDuck and served from the hub (smaller load on old iPads and on LeekDuck)
const POGO_IMG_DIR = path.join(DATA_DIR, 'pogo-img');
const pogoImgBusy = {};
async function servePogoImg(res, u) {
  if (!/^https:\/\/(www\.)?leekduck\.com\/[\w\-./%]+$/.test(u || '')) { res.writeHead(400); return res.end(); }
  const file = path.join(POGO_IMG_DIR, crypto.createHash('sha1').update(u).digest('hex').slice(0, 20) + '.img');
  if (!fs.existsSync(file)) {
    try {
      if (!pogoImgBusy[file]) pogoImgBusy[file] = fetch(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'WarRoomHub/' + APP_VERSION } })
        .then(r => r.ok ? r.arrayBuffer() : null).then(b => { if (b && b.byteLength < 3e6) { fs.mkdirSync(POGO_IMG_DIR, { recursive: true }); fs.writeFileSync(file, Buffer.from(b)); } })
        .finally(() => { delete pogoImgBusy[file]; });
      await pogoImgBusy[file];
    } catch (e) { /* not available */ }
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end(); }
    const type = buf[0] === 0x89 ? 'image/png' : buf[0] === 0xff ? 'image/jpeg' : buf.slice(0, 4).toString() === 'RIFF' ? 'image/webp' : 'image/gif';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' }); res.end(buf);
  });
}

// ---------- Alerts (full-screen flash + sound on the iPads) ----------
let alerts = [];
function raiseAlert(a) {
  const alert = Object.assign({
    id: rid(), title: 'Alert', sub: '', color: 'red', sound: 'chime', displays: [],
    createdAt: Date.now(), until: Date.now() + 60000, source: ''
  }, a);
  // Replace an existing alert from the same source
  if (alert.source) alerts = alerts.filter(x => x.source !== alert.source);
  alerts.push(alert);
  console.log(`[alert] ${alert.title}`);
  try { phoneForAlert(alert); } catch (e) { console.log('[ntfy]', e.message); }
  try { dcForAlert(alert); } catch (e) { console.log('[discord]', e.message); }
  broadcast();
  return alert;
}
function dismissAlert(id) {
  const gone = alerts.find(a => a.id === id);
  if (gone && !String(gone.source || '').startsWith('twitch')) { try { dcLog(dcCatFor(gone), `✋ Dismissed: **${gone.title}**`); } catch (e) { /* not ready */ } }
  const before = alerts.length;
  alerts = alerts.filter(a => a.id !== id);
  if (alerts.length !== before) broadcast();
}
function alertsFor(displayId) {
  const now = Date.now();
  return alerts.filter(a => a.until > now && (!a.displays.length || a.displays.includes(displayId)));
}

// ---------- Demo mode: a self-running show across the wall ----------
// Kept in memory only: it never changes saved layouts, timers or alarms, and a restart ends it.
let demo = { active: false };
let demoTimer = null;
// every wall screensaver; the photo ones join in when there are photos
function demoSavers() {
  const m = ['bigclock', 'starfield', 'xmas', 'rain', 'fireplace', 'marquee', 'fps', 'radar', 'bounce', 'wave'];
  if ((photoIndex.albums[state.screensaver.album || ''] || []).length) m.push('photowall', 'bigphoto');
  m.push('flights');
  if (state.settings.tfnswKey) m.push('trains');
  for (let i = m.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [m[i], m[j]] = [m[j], m[i]]; } // a different order every lap
  return m;
}
function demoDisplays() {
  // Number the screens by their place on the wall (left to right, top to bottom)
  return state.displays.map((d, i) => {
    const c = state.wall.cells[d.id];
    return { d, order: c ? c[1] * state.wall.cols + c[0] : 100 + i };
  }).sort((a, b) => a.order - b.order).map(x => x.d);
}
function demoPanel(p) { return cleanPanel(p); }
// One fast reel, about a minute: clocks, dashboard, your layouts, timer, time's up, alarm, then every screensaver
function demoScenes(lap) {
  const home = homeTz();
  const cities = [[home, home.split('/').pop().replace(/_/g, ' ')], ['Europe/London', 'London'], ['America/New_York', 'New York'],
    ['Asia/Tokyo', 'Tokyo'], ['America/Los_Angeles', 'Los Angeles'], ['Asia/Dubai', 'Dubai']];
  const cols = ['red', 'green', 'amber', 'blue', 'orange', 'purple'];
  const today = zonedParts(home, Date.now()), xmas = today.mo === 11 && today.d > 25 ? today.y + 1 : today.y;
  // weather: use the first place from your own layouts, else Sydney
  let wx = { label: 'Sydney', lat: -33.87, lon: 151.21, units: 'C' };
  for (const l of state.layouts) for (const p of l.panels) if (p.type === 'weather' && Number.isFinite(+p.lat)) { wx = p; break; }
  const mixed = [
    { type: 'analog', label: cities[0][1], tz: home, color: 'amber', showSeconds: true },
    { type: 'date', color: 'green', showCalendar: true },
    { type: 'weather', label: wx.label, lat: wx.lat, lon: wx.lon, units: wx.units || 'C', color: 'auto', showHiLo: true, showCondition: true, showDetails: true, showForecast: true, days: 3 },
    { type: 'countdown', label: 'Christmas', target: xmas + '-12-25T00:00', color: 'red' },
    { type: 'progress', color: 'blue', bars: ['day', 'week', 'month', 'year'] },
    { type: 'message', text: 'DEMO', color: 'green', blink: true }
  ];
  const own = state.layouts.filter(l => !l.hidden && l.panels.length && !l.panels.some(p => ['camera', 'media', 'timer', 'alarm'].includes(p.type)));
  const clockAt = i => [{ type: 'clock', label: cities[i % 6][1], tz: cities[i % 6][0], color: cols[i % 6], showSeconds: true, dateFormat: 'daydate' }];
  const steps = [
    { name: 'World clocks', seconds: 3, panels: clockAt },
    { name: 'Dashboard', seconds: 3, panels: i => [mixed[i % mixed.length]] }
  ];
  if (own.length) steps.push({ name: 'Your layouts', seconds: 3, layout: i => own[(i + lap * 6) % own.length] });
  steps.push(
    { name: 'Countdown timer', seconds: 4, timer: true, panels: i => [{ type: 'timer', timerId: i < 4 ? '__demo' : '__demo_sw', style: i < 2 ? 'hazard' : 'led' }] },
    { name: "Time's up", seconds: 3, timer: true, panels: i => [{ type: 'timer', timerId: i < 4 ? '__demo' : '__demo_sw', style: i < 2 ? 'hazard' : 'led' }],
      alert: { title: "TIME'S UP", sub: 'Demo timer', color: 'red', sound: 'klaxon' } },
    { name: 'Alarm clock', seconds: 2, alarmSoon: true, panels: i => [{ type: 'alarm', alarmId: '', color: cols[i % 6], showSeconds: true }] },
    { name: 'Alarm', seconds: 3, alarmText: 'RINGING  ·  Morning briefing', panels: i => [{ type: 'alarm', alarmId: '', color: cols[i % 6], showSeconds: true }],
      alert: { title: 'ALARM', sub: 'Morning briefing', color: 'amber', sound: 'bell' } },
    { name: 'Red alert', seconds: 3, redAlert: { level: 'red', text: 'DEMO' }, panels: clockAt }
  );
  for (const mode of demoSavers()) steps.push({ name: 'Screensaver: ' + mode, seconds: mode === 'flights' || mode === 'trains' ? 4 : 2.5, saver: mode, panels: clockAt });
  return steps;
}
function hhmmIn(tz, ms) { const p = zonedParts(tz, ms); return String(p.h).padStart(2, '0') + ':' + String(p.mi).padStart(2, '0'); }
function demoStep() {
  if (!demo.active) return;
  if (demo.steps && demo.idx >= demo.steps.length && !demo.loop) return stopDemo(); // reel finished: hand the wall back
  if (!demo.steps || demo.idx >= demo.steps.length) { demo.lap = demo.steps ? demo.lap + 1 : 0; demo.steps = demoScenes(demo.lap); demo.idx = 0; }
  const st = demo.steps[demo.idx++], now = Date.now();
  if (st.alarmSoon) st.alarmText = 'ALARM ' + hhmmIn(homeTz(), now + st.seconds * 1000 + 59000) + '  ·  Morning briefing';
  demo.step = st; demo.stepStart = now; demo.stepEnd = now + st.seconds * 1000;
  // fresh timers for the timer scene; frozen at the end for "time's up"
  if (st.timer && !st.alert) {
    demo.timers = {
      __demo: { id: '__demo', name: 'Demo countdown', mode: 'countdown', duration: st.seconds, running: true, startedAt: now, accumulated: 0, urgentAt: 3, color: 'red', sound: 'none', flash: true },
      __demo_sw: { id: '__demo_sw', name: 'Stopwatch', mode: 'stopwatch', duration: 60, running: true, startedAt: now, accumulated: 0, urgentAt: 0, color: 'green', sound: 'none', flash: false }
    };
  }
  if (st.alert && st.timer) {
    const t = demo.timers.__demo; t.running = false; t.accumulated = t.duration * 1000; t.startedAt = 0;
    demo.timers.__demo_sw.accumulated = now - demo.timers.__demo_sw.startedAt; demo.timers.__demo_sw.running = false;
  }
  alerts = alerts.filter(a => a.source !== 'demo');
  if (st.alert) raiseAlert(Object.assign({}, st.alert, { sound: demo.sound ? st.alert.sound : 'none', source: 'demo', until: demo.stepEnd }));
  else broadcast();
  clearTimeout(demoTimer);
  demoTimer = setTimeout(demoStep, st.seconds * 1000);
}
function startDemo(opts) {
  clearTimeout(demoTimer);
  demo = { active: true, loop: !!opts.loop, sound: opts.sound !== false, lap: 0, steps: null, idx: 0, startedAt: Date.now() };
  console.log('[demo] started');
  refreshFlights(); if (state.settings.tfnswKey) refreshTrains(); // so the map scenes have data when they come up
  demoStep();
}
function stopDemo() {
  if (!demo.active) return;
  clearTimeout(demoTimer);
  demo = { active: false };
  alerts = alerts.filter(a => a.source !== 'demo');
  console.log('[demo] stopped');
  broadcast();
}
function demoPublic() {
  return demo.active ? { active: true, loop: demo.loop, sound: demo.sound, step: demo.step && demo.step.name, n: demo.idx, of: demo.steps ? demo.steps.length : 0,
    length: demo.steps ? Math.round(demo.steps.reduce((a, x) => a + x.seconds, 0)) : 0, stepEnd: demo.stepEnd, startedAt: demo.startedAt } : { active: false };
}
function demoLayoutFor(display) {
  const st = demo.step;
  const i = Math.max(0, demoDisplays().indexOf(display));
  if (st.layout) return st.layout(i);
  return { id: 'demo', name: 'Demo: ' + st.name, direction: 'column', panels: st.panels(i).map(demoPanel) };
}

// ---------- Alarms ----------
function nextAlarmFire(al, from) {
  // Next time this alarm will fire, as epoch ms (searches 8 days ahead)
  if (!al.enabled) return null;
  const tz = homeTz();
  const [H, M] = al.time.split(':').map(Number);
  const p = zonedParts(tz, from);
  for (let i = 0; i < 8; i++) {
    const day = new Date(Date.UTC(p.y, p.mo, p.d + i));
    const wd = day.getUTCDay();
    if (al.days.length && !al.days.includes(wd)) continue;
    const str = day.toISOString().slice(0, 10) + 'T' + al.time;
    const ep = localToEpoch(str, tz);
    if (ep > from) return ep;
  }
  return null;
}
const DAYN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
function alarmSummary(alarmId) {
  const now = Date.now();
  const list = state.alarms.filter(a => (!alarmId || a.id === alarmId));
  let best = null;
  for (const a of list) {
    const t = a.snoozeUntil > now ? a.snoozeUntil : nextAlarmFire(a, now);
    if (t && (!best || t < best.t)) best = { a, t };
  }
  if (!best) return { text: list.length ? 'ALARM OFF' : 'NO ALARM', ringing: false };
  const p = zonedParts(homeTz(), best.t);
  const today = zonedParts(homeTz(), now);
  const sameDay = p.d === today.d && p.mo === today.mo;
  return { text: (best.a.snoozeUntil > now ? 'SNOOZED ' : 'ALARM ') + hhmm(p) + (sameDay ? '' : ' ' + DAYN[p.wd]) + (best.a.label ? '  ·  ' + best.a.label : ''), at: best.t };
}

// ---------- Weather (open-meteo.com, free, no key) ----------
const weatherCache = {};
const WMO = { 0: 'CLEAR', 1: 'MOSTLY CLEAR', 2: 'PARTLY CLOUDY', 3: 'OVERCAST', 45: 'FOG', 48: 'FOG', 51: 'DRIZZLE', 53: 'DRIZZLE', 55: 'DRIZZLE',
  56: 'FREEZING DRIZZLE', 57: 'FREEZING DRIZZLE', 61: 'LIGHT RAIN', 63: 'RAIN', 65: 'HEAVY RAIN', 66: 'FREEZING RAIN', 67: 'FREEZING RAIN',
  71: 'LIGHT SNOW', 73: 'SNOW', 75: 'HEAVY SNOW', 77: 'SNOW', 80: 'SHOWERS', 81: 'SHOWERS', 82: 'HEAVY SHOWERS', 85: 'SNOW SHOWERS', 86: 'SNOW SHOWERS',
  95: 'THUNDERSTORM', 96: 'STORM + HAIL', 99: 'STORM + HAIL' };
const wKey = (lat, lon) => Number(lat).toFixed(2) + ',' + Number(lon).toFixed(2);
async function refreshWeather(lat, lon) {
  const key = wKey(lat, lon);
  const c = weatherCache[key] || (weatherCache[key] = { fetchedAt: 0, data: null, busy: false });
  if (c.busy || Date.now() - c.fetchedAt < 15 * 60000) return;
  c.busy = true;
  try {
    const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
      '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day' +
      '&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&timezone=auto&forecast_days=5';
    const r = await fetch(u, { signal: AbortSignal.timeout(10000) });
    const j = await r.json();
    c.data = {
      temp: Math.round(j.current.temperature_2m), feels: Math.round(j.current.apparent_temperature),
      hum: j.current.relative_humidity_2m, wind: Math.round(j.current.wind_speed_10m), isDay: j.current.is_day !== 0,
      text: WMO[j.current.weather_code] || '', code: j.current.weather_code,
      tempC: j.current.temperature_2m, feelsC: j.current.apparent_temperature,
      days: j.daily.time.map((t, i) => ({ date: t, hi: Math.round(j.daily.temperature_2m_max[i]), lo: Math.round(j.daily.temperature_2m_min[i]),
        code: j.daily.weather_code[i], text: WMO[j.daily.weather_code[i]] || '', rain: j.daily.precipitation_probability_max ? j.daily.precipitation_probability_max[i] : null })),
      updated: Date.now()
    };
    c.fetchedAt = Date.now();
    broadcast();
  } catch (e) {
    c.fetchedAt = Date.now() - 13 * 60000; // retry in ~2 minutes
    console.log('[weather] fetch failed:', e.message);
  } finally { c.busy = false; }
}

// ---------- Photos (slideshow panel) ----------
// Scans PHOTOS_DIR and one level of subfolders (albums) every 30s.
const PHOTO_EXT = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' };
let photoIndex = { albums: { '': [] }, skipped: 0, sig: '' };
function scanPhotos() {
  const albums = { '': [] };
  let skipped = 0;
  try { fs.mkdirSync(PHOTOS_DIR, { recursive: true }); } catch (e) { /* ignore */ }
  const scan = (dir, album) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory() && album === '') { albums[e.name] = []; scan(path.join(dir, e.name), e.name); continue; }
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (PHOTO_EXT[ext]) albums[album].push(e.name);
      else if (ext === '.heic' || ext === '.heif') skipped++;
    }
    albums[album].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  };
  scan(PHOTOS_DIR, '');
  const sig = JSON.stringify(albums);
  const changed = sig !== photoIndex.sig;
  photoIndex = { albums, skipped, sig };
  if (changed && typeof broadcast === 'function' && clients.size) broadcast();
}
function photoPath(rel) {
  // "album/file.jpg" or "file.jpg" -> absolute path inside PHOTOS_DIR, or null
  const parts = String(rel || '').split('/').filter(Boolean);
  if (!parts.length || parts.length > 2 || parts.some(x => x === '..' || x.startsWith('.') || /[\\:]/.test(x))) return null;
  const abs = path.resolve(PHOTOS_DIR, ...parts);
  if (!abs.startsWith(PHOTOS_DIR + path.sep)) return null;
  if (!PHOTO_EXT[path.extname(abs).toLowerCase()]) return null;
  return abs;
}

// ---------- Videos (media panel) ----------
// The folder is chosen in the admin (Settings), else VIDEOS_DIR, else a "videos"
// folder next to "data". Scanned 4 levels deep every minute.
const VIDEO_EXT = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.avi': 'video/x-msvideo' };
const IPAD_OK = { '.mp4': 1, '.m4v': 1, '.mov': 1, '.m3u8': 1 };
const defaultVideosDir = path.resolve(process.env.VIDEOS_DIR || path.join(DATA_DIR, '..', 'videos'));
const videosDir = () => path.resolve((state && state.settings.videosDir) || defaultVideosDir);
let videoIndex = { dir: '', files: [], folders: [''], error: '' };
function scanVideos() {
  const root = videosDir(), files = [], folders = [''];
  let error = '';
  if (root === defaultVideosDir) { try { fs.mkdirSync(root, { recursive: true }); } catch (e) { /* ignore */ } }
  const walk = (dir, rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (!rel) error = 'Cannot read ' + root + ' (' + e.code + ')'; return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || files.length >= 5000) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory() && depth < 4) { folders.push(r); walk(path.join(dir, e.name), r, depth + 1); continue; }
      const ext = path.extname(e.name).toLowerCase();
      if (!e.isFile() || !VIDEO_EXT[ext] || ext === '.ts') continue;
      let size = 0; try { size = fs.statSync(path.join(dir, e.name)).size; } catch (x) { /* ignore */ }
      files.push({ path: r, size, ok: !!IPAD_OK[ext] });
    }
  };
  walk(root, '', 0);
  files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
  const changed = JSON.stringify(files) !== JSON.stringify(videoIndex.files) || root !== videoIndex.dir;
  videoIndex = { dir: root, files, folders, error };
  if (changed && clients.size) broadcast();
}
function videoPath(rel) {
  const root = videosDir();
  const parts = String(rel || '').split('/').filter(Boolean);
  if (!parts.length || parts.some(x => x === '..' || /[\\:]/.test(x))) return null;
  const abs = path.resolve(root, ...parts);
  if (!abs.startsWith(root + path.sep) || !VIDEO_EXT[path.extname(abs).toLowerCase()]) return null;
  return abs;
}
// Byte-range streaming: iOS refuses to play video from a server without it
function serveVideo(req, res, abs) {
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end(); }
    const type = VIDEO_EXT[path.extname(abs).toLowerCase()];
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (!m) {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(abs).pipe(res);
    }
    let start = m[1] ? parseInt(m[1], 10) : st.size - parseInt(m[2], 10);
    let end = m[1] && m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (isNaN(start) || start < 0 || start >= st.size || end < start) { res.writeHead(416, { 'Content-Range': 'bytes */' + st.size }); return res.end(); }
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}`,
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs, { start, end }).pipe(res);
  });
}
// youtube.com/watch?v=ID, youtu.be/ID, /live/ID, /shorts/ID, /embed/ID, a bare ID, or a playlist link
function parseYouTube(u) {
  u = String(u || '').trim();
  const list = (u.match(/[?&]list=([\w-]+)/) || [])[1] || '';
  const id = (u.match(/(?:v=|youtu\.be\/|\/live\/|\/shorts\/|\/embed\/)([\w-]{11})/) || [])[1] || (/^[\w-]{11}$/.test(u) ? u : '');
  return { videoId: id, listId: id ? '' : list };
}

// ---------- Cameras ----------
// Every camera becomes a stream of JPEG frames that the iPads fetch from
// /cam/<id>.jpg. A camera only runs while something is looking at it, and
// stops 20 seconds after the last viewer. Sources:
//   bambu (P1/A1)  - the printer's own JPEG-over-TLS protocol on port 6000 (built in)
//   bambu (X1/H2)  - RTSPS on port 322, converted by ffmpeg
//   unifi          - Protect Integration API snapshots (API key), or its RTSP URL via ffmpeg
//   rtsp / mjpeg / snapshot - any other camera
const tls = require('tls');
const { spawn } = require('child_process');
const IDLE_MS = 20000;
const cams = {}; // id -> runtime
function findFfmpeg() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const tries = [process.env.FFMPEG_PATH, path.join(__dirname, 'bin', exe)]
    .concat(String(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, exe)));
  for (const t of tries) { try { if (t && fs.statSync(t).isFile()) return t; } catch (e) { /* next */ } }
  return null;
}
const redact = s => String(s || '').replace(/\/\/[^@\s/]*@/g, '//***@').replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
function camRt(id) {
  return cams[id] || (cams[id] = { frame: null, frameAt: 0, error: '', lastView: 0, running: false, stop: null, waiters: [], count: 0, fps: 0, fpsMark: Date.now(), retry: null });
}
function camFrame(rt, buf) {
  rt.frame = buf; rt.frameAt = Date.now(); rt.error = ''; rt.count++; rt.failStreak = 0;
  const w = rt.waiters; rt.waiters = []; w.forEach(f => f());
}
// Split a byte stream into JPEG images (ffmpeg output, MJPEG streams)
function jpegSplitter(onFrame) {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      const s = buf.indexOf(Buffer.from([0xff, 0xd8]));
      if (s < 0) { buf = buf.subarray(Math.max(0, buf.length - 1)); return; }
      const e = buf.indexOf(Buffer.from([0xff, 0xd9]), s + 2);
      if (e < 0) { buf = buf.subarray(s); if (buf.length > 20e6) buf = Buffer.alloc(0); return; }
      onFrame(Buffer.from(buf.subarray(s, e + 2)));
      buf = buf.subarray(e + 2);
    }
  };
}
function httpGet(url, headers, onResponse, onError) {
  const u = new URL(url);
  const mod = u.protocol === 'https:' ? require('https') : http;
  const req = mod.request(u, { headers: Object.assign({ 'User-Agent': 'war-room-hub' }, headers || {}), rejectUnauthorized: false, timeout: 12000 }, onResponse);
  req.on('timeout', () => req.destroy(new Error('Timed out')));
  req.on('error', onError);
  req.end();
  return req;
}
function getBuffer(url, headers) {
  return new Promise((resolve, reject) => {
    httpGet(url, headers, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => (res.statusCode === 200 ? resolve(Buffer.concat(parts)) : reject(new Error('HTTP ' + res.statusCode + (res.statusCode === 401 ? ' (check the API key)' : '')))));
    }, reject);
  });
}
// Bambu P1/A1: TLS to port 6000, an 80-byte login (bblp + access code), then
// frames of a 16-byte header (JPEG length in the first 3 bytes) + the JPEG.
function bambuSource(cam, onFrame, onErr, onEnd) {
  const sock = tls.connect({ host: cam.host, port: 6000, rejectUnauthorized: false }, () => {
    const auth = Buffer.alloc(80);
    auth.writeUInt32LE(0x40, 0); auth.writeUInt32LE(0x3000, 4);
    auth.write('bblp', 16, 'ascii'); auth.write(String(cam.accessCode || ''), 48, 'ascii');
    sock.write(auth);
  });
  let buf = Buffer.alloc(0), need = 0, gotFrame = false, failed = false;
  sock.on('data', d => {
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    for (;;) {
      if (!need) {
        if (buf.length < 16) return;
        need = buf.readUIntLE(0, 3); buf = buf.subarray(16);
        if (!need || need > 8e6) { onErr('Unexpected data from the printer'); sock.destroy(); return; }
      }
      if (buf.length < need) return;
      const jpg = Buffer.from(buf.subarray(0, need)); buf = buf.subarray(need); need = 0;
      if (jpg[0] === 0xff && jpg[1] === 0xd8) { gotFrame = true; onFrame(jpg); }
    }
  });
  sock.setTimeout(20000, () => { onErr('No picture from the printer for 20s — check the access code, and that its camera is on'); sock.destroy(); });
  sock.on('error', e => { failed = true; onErr(e.code === 'ECONNREFUSED' ? 'The printer refused the connection on port 6000' : e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT' ? 'Printer not reachable at ' + cam.host : e.message); });
  // The printer simply hangs up when the access code is wrong
  sock.on('close', () => { if (!gotFrame && !failed) onErr('The printer closed the connection — check the access code, and that LAN liveview/camera is on'); onEnd(); });
  return () => sock.destroy();
}
// UniFi Protect hands out "rtsps://<ip>:7441/<token>?enableSrtp", which ffmpeg can't open
// ("Invalid argument"). The same stream is on plain RTSP at port 7447, so use that.
function fixRtspUrl(u) {
  u = String(u || '').replace(/\s+/g, '');   // stray spaces/line breaks from copy-paste
  if (/^[\w.-]+:\d+\//.test(u)) u = 'rtsp://' + u;   // pasted without rtsp://
  if (/^rtsp:\/\/[^\/]+:7441\//i.test(u)) u = 'rtsps' + u.slice(4);
  const m = u.match(/^rtsps:\/\/([^\/]+?):7441\/([^?#\s]+)/i);
  if (m) return `rtsp://${m[1]}:7447/${m[2]}`;
  return u.replace(/[?&]enableSrtp\b/i, '');
}
// For error messages: the address with its secret parts hidden, e.g. rtsp://192.168.0.1:7447/…(16 chars)
function urlShape(u) {
  const m = String(u || '').match(/^(\w+):\/\/(?:[^@\/]*@)?([^\/?#]+)(\/[^?#]*)?(\?[^#]*)?/);
  if (!m) return 'not a valid address: "' + String(u || '').slice(0, 12) + '…" (' + String(u || '').length + ' chars)';
  const pth = m[3] || '', odd = /[^\x21-\x7e]/.test(u) ? ' - CONTAINS SPACES OR ODD CHARACTERS' : '';
  return `${m[1]}://${m[2]}/…(${Math.max(0, pth.length - 1)} chars)` + (m[4] ? m[4].replace(/=[^&]*/g, '=…') : '') + odd;
}
function ffmpegSource(url, fps, onFrame, onErr, onEnd) {
  url = fixRtspUrl(url);
  const exe = findFfmpeg();
  if (!exe) { onErr('ffmpeg is needed for this camera — run install-windows.ps1 -Ffmpeg on the server'); setTimeout(onEnd, 0); return () => {}; }
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (/^rtsps?:/i.test(url)) args.push('-rtsp_transport', 'tcp');
  args.push('-i', url, '-an', '-vf', `fps=${fps},scale='min(1280,iw)':-2`, '-q:v', '5', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1');
  const p = spawn(exe, args, { windowsHide: true });
  let err = '';
  p.stderr.on('data', d => { err = (err + d).slice(-600); });
  p.stdout.on('data', jpegSplitter(onFrame));
  p.on('error', e => onErr(e.message));
  p.on('close', () => { if (err) onErr('ffmpeg: ' + redact(err) + ' [tried ' + urlShape(url) + ', hub ' + APP_VERSION + ']'); onEnd(); });
  return () => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } };
}
function pollSource(getter, everyMs, onFrame, onErr, onEnd) {
  let stopped = false;
  (async () => {
    while (!stopped) {
      const t = Date.now();
      try { onFrame(await getter()); } catch (e) { onErr(redact(e.message)); await new Promise(r => setTimeout(r, 4000)); }
      await new Promise(r => setTimeout(r, Math.max(150, everyMs - (Date.now() - t))));
    }
    onEnd();
  })();
  return () => { stopped = true; };
}
function mjpegSource(url, onFrame, onErr, onEnd) {
  const req = httpGet(url, {}, res => {
    if (res.statusCode !== 200) { onErr('HTTP ' + res.statusCode); res.resume(); return; }
    res.on('data', jpegSplitter(onFrame));
  }, e => onErr(redact(e.message)));
  req.on('close', onEnd);
  return () => req.destroy();
}
// RTSP cameras can also play as smooth video: one ffmpeg process repackages the
// camera's own H.264 into HLS (which iPads play natively, in hardware) without
// re-encoding, and also writes small JPEGs for thumbnails - one connection to the
// camera, because Bambu printers only allow one local stream at a time.
const camRtspUrl = c => (c.type === 'bambu' && c.model === 'x1') ? `rtsps://bblp:${encodeURIComponent(c.accessCode || '')}@${c.host}:322/streaming/live/1`
  : (c.type === 'unifi' && c.mode === 'rtsp') || c.type === 'rtsp' ? fixRtspUrl(c.url) : null;
const camUsesVideo = c => !!camRtspUrl(c) && c.video !== false;
const hlsDir = id => path.join(DATA_DIR, 'hls', String(id).replace(/[^\w-]/g, ''));
function hlsSource(cam, onFrame, onErr, onEnd) {
  const exe = findFfmpeg();
  if (!exe) { onErr('ffmpeg is needed for this camera — run install-windows.ps1 -Ffmpeg on the server'); setTimeout(onEnd, 0); return () => {}; }
  const dir = hlsDir(cam.id);
  try { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  const url = camRtspUrl(cam);
  const video = cam.reencode
    ? ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-g', '30', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-vf', "scale='min(1920,iw)':-2"]
    : ['-c:v', 'copy'];
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (/^rtsps?:/i.test(url)) args.push('-rtsp_transport', 'tcp');
  args.push('-i', url,
    '-map', '0:v:0', '-an', ...video, '-f', 'hls', '-hls_time', '1', '-hls_list_size', '8',
    '-hls_flags', 'delete_segments+omit_endlist+independent_segments', '-hls_segment_filename', path.join(dir, 'seg%05d.ts'), path.join(dir, 'index.m3u8'),
    '-map', '0:v:0', '-an', '-vf', 'fps=2,scale=640:-2', '-q:v', '6', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1');
  const p = spawn(exe, args, { windowsHide: true });
  let err = '';
  p.stderr.on('data', d => { err = (err + d).slice(-600); });
  p.stdout.on('data', jpegSplitter(onFrame));
  p.on('error', e => onErr(e.message));
  p.on('close', () => { if (err) onErr('ffmpeg: ' + redact(err) + ' [tried ' + urlShape(url) + ', hub ' + APP_VERSION + ']'); onEnd(); });
  return () => { try { p.kill('SIGKILL'); } catch (e) { /* gone */ } setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ } }, 500); };
}

function protectUrl(cam, p) { return 'https://' + String(cam.host).replace(/^https?:\/\//, '').replace(/\/+$/, '') + '/proxy/protect/integration/v1' + p; }
function bambuHint(cam, m) {
  return /refused/i.test(m) ? 'Nothing answering on port 322 — on the printer turn on LAN Mode Liveview (Settings; LAN Only mode is NOT needed)'
    : /401|unauthori[sz]ed|authentication/i.test(m) ? 'The printer rejected the access code — re-check it on the printer'
    : /timed out|no route|unreachable/i.test(m) ? 'Printer not reachable at ' + cam.host + ' — check the IP address'
    : /reset|end of file|invalid data|10054|i\/o error/i.test(m) ? 'The printer closed the stream — it allows ONE local viewer: point OBS at the hub\'s OBS link instead of the printer, or turn LAN Mode Liveview off and on'
    : m;
}
// UniFi Protect can hand out a camera's RTSP address itself (Integration API), so nothing needs copying.
const validRtsp = u => /^rtsps?:\/\/[^\/?#]+\/[^?#\s]+/i.test(fixRtspUrl(u));
function protectJson(cam, method, p, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(protectUrl(cam, p)), data = body ? JSON.stringify(body) : null;
    const req = require('https').request(u, { method, rejectUnauthorized: false, timeout: 12000,
      headers: Object.assign({ 'X-API-KEY': cam.apiKey, Accept: 'application/json', 'User-Agent': 'war-room-hub' }, data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) }, res => {
      const parts = []; res.on('data', d => parts.push(d));
      res.on('end', () => {
        const txt = Buffer.concat(parts).toString();
        if (res.statusCode >= 300) return reject(new Error('Protect said HTTP ' + res.statusCode + (res.statusCode === 401 ? ' (check the API key)' : '') + ': ' + txt.slice(0, 120)));
        try { resolve(txt ? JSON.parse(txt) : {}); } catch (e) { reject(new Error('Protect sent something unexpected')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Protect timed out')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
async function protectRtsp(cam) {
  const p = '/cameras/' + encodeURIComponent(cam.cameraId) + '/rtsps-stream';
  const pick = r => r && (r.high || r.medium || r.low || r.package || '');
  let url = '';
  try { url = pick(await protectJson(cam, 'GET', p)); } catch (e) { /* none yet, or older Protect */ }
  if (!url) url = pick(await protectJson(cam, 'POST', p, { qualities: ['high'] }));   // switch RTSP on for this camera
  if (!url) throw new Error('Protect gave no RTSP address for this camera');
  return url;
}
async function fillProtectRtsp(c) {
  if (c.type !== 'unifi' || c.mode !== 'rtsp' || validRtsp(c.url) || !c.apiKey || !c.cameraId || !c.host) return;
  try { c.url = await protectRtsp(c); console.log(`[camera] ${c.name}: got its RTSP address from Protect`); }
  catch (e) { console.log(`[camera] ${c.name}: could not get the RTSP address from Protect: ${e.message}`); throw e; }
}
function camOpen(cam, rt) {
  const onFrame = b => camFrame(rt, b);
  const onErr = m => { rt.error = cam.type === 'bambu' ? bambuHint(cam, m) : m; };
  const fps = Math.max(1, Math.min(15, cam.fps || 4));
  if (cam.type === 'unifi' && cam.mode === 'rtsp' && !validRtsp(cam.url)) {
    // no usable address saved: ask Protect for it, then start again
    let stopped = false;
    onErr('Asking UniFi Protect for this camera\'s stream address…');
    fillProtectRtsp(cam).then(() => { saveState(); if (!stopped) setTimeout(() => camEnded(cam, rt), 0); })
      .catch(e => { onErr('No RTSP address saved, and Protect didn\'t give one: ' + e.message + ' - check the console address and API key, or paste the address from Protect (camera → Settings → Advanced → RTSP)'); if (!stopped) setTimeout(() => camEnded(cam, rt), 0); });
    return () => { stopped = true; };
  }
  if (camUsesVideo(cam)) return hlsSource(cam, onFrame, onErr, () => camEnded(cam, rt));
  switch (cam.type) {
    case 'bambu':
      if (cam.model === 'x1') {
        // X1 / H2 / X2 / P2S: RTSPS on port 322. Turn ffmpeg's errors into what to change on the printer.
        const hint = m => /refused/i.test(m) ? 'Nothing answering on port 322 — on the printer turn on LAN Mode Liveview (Settings; LAN Only mode is NOT needed)'
          : /401|unauthori[sz]ed|authentication/i.test(m) ? 'The printer rejected the access code — re-check it on the printer (it can change when you switch modes)'
          : /timed out|no route|unreachable/i.test(m) ? 'Printer not reachable at ' + cam.host + ' — check the IP address'
          : /reset|end of file|invalid data|error number -10054|i\/o error/i.test(m) ? 'The printer closed the stream — it allows ONE local viewer: point OBS at the hub\'s OBS link instead of the printer, or turn LAN Mode Liveview off and on'
          : m;
        return ffmpegSource(`rtsps://bblp:${encodeURIComponent(cam.accessCode || '')}@${cam.host}:322/streaming/live/1`, fps, onFrame, m => onErr(hint(m)), () => camEnded(cam, rt));
      }
      return bambuSource(cam, onFrame, onErr, () => camEnded(cam, rt));
    case 'unifi':
      if (cam.mode === 'rtsp') return ffmpegSource(cam.url, fps, onFrame, onErr, () => camEnded(cam, rt));
      return pollSource(() => getBuffer(protectUrl(cam, '/cameras/' + encodeURIComponent(cam.cameraId) + '/snapshot'), { 'X-API-KEY': cam.apiKey }),
        1000 / Math.min(fps, 2), onFrame, onErr, () => camEnded(cam, rt));
    case 'mjpeg': return mjpegSource(cam.url, onFrame, onErr, () => camEnded(cam, rt));
    case 'snapshot': return pollSource(() => getBuffer(cam.url), 1000 / Math.min(fps, 4), onFrame, onErr, () => camEnded(cam, rt));
    default: return ffmpegSource(cam.url, fps, onFrame, onErr, () => camEnded(cam, rt)); // rtsp and anything ffmpeg can open
  }
}
function camEnded(cam, rt) {
  rt.stop = null;
  if (!rt.running) return;
  // Still being watched: try again in a few seconds
  clearTimeout(rt.retry);
  rt.failStreak = (rt.failStreak || 0) + 1; // 4s, 8s, 16s... up to a minute while it keeps failing
  rt.retry = setTimeout(() => { if (rt.running && !rt.stop) { const c = byId(state.cameras, cam.id); if (c) rt.stop = camOpen(c, rt); } },
    Math.min(60000, 4000 * Math.pow(2, Math.min(4, rt.failStreak - 1))));
}
function camWatch(id) {
  const cam = byId(state.cameras || [], id);
  if (!cam) return null;
  const rt = camRt(id);
  rt.lastView = Date.now();
  if (!rt.running) { rt.running = true; rt.error = ''; rt.stop = camOpen(cam, rt); }
  return rt;
}
function camStop(id) {
  const rt = cams[id]; if (!rt) return;
  rt.running = false; clearTimeout(rt.retry);
  if (rt.stop) { try { rt.stop(); } catch (e) { /* ignore */ } rt.stop = null; }
}
setInterval(() => {
  const now = Date.now();
  for (const [id, rt] of Object.entries(cams)) {
    if (rt.running && now - rt.lastView > IDLE_MS) camStop(id);
    if (!byId(state.cameras || [], id)) { camStop(id); delete cams[id]; }
    rt.fps = Math.round(rt.count / ((now - rt.fpsMark) / 1000) * 10) / 10; rt.count = 0; rt.fpsMark = now;
  }
}, 5000);
// Secrets (access codes, API keys) never go back to the browser
const camPublic = c => Object.assign({}, c, { accessCode: undefined, apiKey: undefined, hasSecret: !!(c.accessCode || c.apiKey),
  url: c.url ? redact(c.url) : '' });
function cleanCamera(b, old) {
  const type = ['bambu', 'unifi', 'rtsp', 'mjpeg', 'snapshot'].includes(b.type) ? b.type : 'rtsp';
  const keep = (k) => (b[k] !== undefined && b[k] !== '' ? str(b[k], 300) : (old && old[k]) || '');
  const c = { name: str(b.name || 'Camera', 60), type, fps: Math.max(1, Math.min(15, parseInt(b.fps, 10) || 4)), video: b.video !== false && b.video !== 'false', reencode: !!b.reencode && b.reencode !== 'false' };
  if (type === 'bambu') Object.assign(c, { host: str(b.host, 100).trim(), model: b.model === 'x1' ? 'x1' : 'p1', accessCode: keep('accessCode') });
  else if (type === 'unifi') Object.assign(c, { host: str(b.host, 100).trim(), apiKey: keep('apiKey'), cameraId: str(b.cameraId, 80),
    mode: b.mode === 'rtsp' ? 'rtsp' : 'snapshot', url: b.mode === 'rtsp' ? keep('url') : '' });
  else c.url = keep('url');
  // a URL shown back to the admin is redacted; don't save the redacted copy over the real one
  if (c.url && c.url.includes('//***@') && old && old.url) c.url = old.url;
  return c;
}

// ---------- What each iPad gets ----------
function payloadFor(client) {
  let display, layout;
  if (client.preview) {
    layout = byId(state.layouts, client.preview) || null;
    display = { id: client.previewCell ? client.previewCell.id : 'preview', name: 'Preview', sleep: false };
  } else {
    display = client.mirror ? byId(state.displays, client.id) : ensureDisplay(client.id);
    // "Play on…" from the admin temporarily replaces the layout
    layout = demo.active && demo.step ? demoLayoutFor(display)
      : display.cast ? { id: 'cast', name: 'Now playing', direction: 'column', panels: [display.cast] }
      : byId(state.layouts, effectiveLayoutId(display)) || null;
  }
  const timers = {}, zones = {}, lists = {}, weather = {};
  let alarm = null;
  const tz = homeTz();
  zones[tz] = tzOffsetMinutes(tz);
  if (layout) {
    layout = JSON.parse(JSON.stringify(layout));
    for (const p of layout.panels) {
      const ptz = p.tz || tz;
      if (p.tz !== undefined || ['clock', 'analog'].includes(p.type)) zones[ptz] = tzOffsetMinutes(ptz);
      if (p.type === 'timer') { const t = byId(state.timers, p.timerId) || (demo.active && demo.timers && demo.timers[p.timerId]); if (t) timers[t.id] = t; }
      if (p.type === 'tasks') { const l = byId(state.lists, p.listId); if (l) lists[l.id] = l; }
      if (p.type === 'countdown') {
        p.targetMs = localToEpoch(p.target, ptz);
        // the event's own time (with its zone), and the same moment in this wall's home time
        p.whenText = whenIn(p.targetMs, ptz);
        if (p.showLocal !== false && ptz !== tz && tzOffsetMinutes(ptz) !== tzOffsetMinutes(tz)) p.localText = whenIn(p.targetMs, tz) + ' HERE';
      }
      if (p.type === 'age') p.birthMs = localToEpoch(p.birth, ptz);
      if (p.type === 'alarm') alarm = demo.active && demo.step && demo.step.alarmText ? { text: demo.step.alarmText } : alarmSummary(p.alarmId);
      if (p.type === 'camera') { const c = byId(state.cameras, p.cameraId); p.cameraName = c ? c.name : ''; p.cameraVideo = !!(c && camUsesVideo(c)); }
      if (p.type === 'media' && p.source === 'folder') {
        const pre = p.folder ? p.folder + '/' : '';
        p.files = videoIndex.files.filter(f => f.ok && f.path.startsWith(pre)).slice(0, 2000).map(f => f.path);
      }
      if (p.type === 'photos') {
        const list = photoIndex.albums[p.album || ''] || [];
        p.photos = list.slice(0, 3000).map(n => (p.album ? p.album + '/' : '') + n);
      }
      if (p.type === 'clock' && p.miniWx && p.miniWx !== 'off') {
        // where: the place picked for it, else look up the clock's own name (or timezone city) once
        let at = p.wxLat != null && p.wxLon != null ? { lat: p.wxLat, lon: p.wxLon } : null;
        if (!at) at = geoGuess(p.wxPlace || p.label || String(p.tz).split('/').pop().replace(/_/g, ' '));
        if (at) {
          const k = wKey(at.lat, at.lon);
          refreshWeather(at.lat, at.lon);
          p.wkey = k;
          if (weatherCache[k] && weatherCache[k].data) weather[k] = weatherCache[k].data;
        }
      }
      if (p.type === 'droid') p.dt = droidPayload(Date.now());
      if (p.type === 'pogo') { refreshPogo(); p.events = pogoFor(p, ptz); p.pogoAt = pogo.at; p.pogoError = pogo.list ? '' : (pogo.error || 'loading'); }
      if (p.type === 'weather' && Number.isFinite(+p.lat)) {
        const k = wKey(p.lat, p.lon);
        refreshWeather(p.lat, p.lon);
        p.wkey = k;
        if (weatherCache[k] && weatherCache[k].data) weather[k] = weatherCache[k].data;
      }
    }
  }
  // Wall position + screensaver
  let wall = null;
  const cell = client.previewCell || (state.wall.cells[display.id] ? { col: state.wall.cells[display.id][0], row: state.wall.cells[display.id][1] } : null);
  if (cell) wall = { cols: state.wall.cols, rows: state.wall.rows, orientation: state.wall.orientation, gap: state.wall.gap, col: cell.col, row: cell.row };
  const ss = state.screensaver;
  const saver = client.previewSaver
    ? { active: true, mode: client.previewSaver, text: ss.text, color: ss.color, speed: ss.speed, startedAt: SERVER_START }
    : { active: !!(ss.active && wall), mode: ss.mode, text: ss.text, color: ss.color, speed: ss.speed, startedAt: ss.startedAt };
  if (!client.previewSaver && demo.active && demo.step && demo.step.saver) {
    saver.active = !!wall; saver.mode = demo.step.saver; saver.startedAt = demo.stepStart; saver.text = ss.text || 'WAR ROOM';
  } else if (!client.previewSaver && demo.active) saver.active = false;
  saver.photoInterval = ss.photoInterval || 12;
  saver.trainsOk = !!state.settings.tfnswKey;
  saver.photo = client.previewSaver ? (client.previewPhoto || ss.photo || '') : (ss.photo || '');
  if (saver.active && ['cycle', 'photowall', 'bigphoto'].includes(saver.mode)) {
    const album = ss.album || '';
    saver.photos = (photoIndex.albums[album] || []).slice(0, 2000).map(n => (album ? album + '/' : '') + n);
  }
  return {
    version: VERSION,
    appVersion: APP_VERSION,
    serverNow: Date.now(),
    defaultTz: tz,
    https: httpsInfo,
    display: { id: display.id, name: display.name, sleep: !!display.sleep, muted: !!display.muted, volume: display.volume == null ? 80 : display.volume },
    dailyRefresh: !!state.settings.dailyRefresh,
    layout, timers, lists, weather, alarm,
    tzOffsets: zones,
    alerts: client.preview && !client.mirror ? [] : alertsFor(display.id),
    redAlert: client.preview && !client.mirror ? null : (demo.active && demo.step && demo.step.redAlert ? Object.assign({ since: demo.stepStart }, demo.step.redAlert, { sound: demo.sound ? 'once' : 'off' }) : redAlert),
    wall, saver
  };
}
const SERVER_START = Date.now();

// ---------- SSE clients ----------
const clients = new Set();
let clientSeq = 0;
setTimeout(scanPhotos, 0);
setInterval(scanPhotos, 30000);
setTimeout(scanVideos, 0);
setInterval(scanVideos, 60000);

function send(client, event, data) {
  try { client.res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'); } catch (e) { /* cleaned up on close */ }
}
const configErrors = {}; // displays whose screen the hub couldn't build (shown in the admin)
function pushConfig(client) {
  let payload;
  try {
    payload = payloadFor(client);
    if (client.id) delete configErrors[client.id];
  } catch (e) {
    const where = String(e.stack || '').split('\n').slice(0, 3).join(' | ');
    if (!configErrors[client.id] || configErrors[client.id].msg !== e.message) console.log(`[ipad ${client.id}] couldn't build its screen: ${where}`);
    configErrors[client.id] = { msg: e.message, at: Date.now() };
    // send a plain screen that says what went wrong, rather than leaving the iPad on CONNECTING
    payload = { version: VERSION, serverNow: Date.now(), display: { id: client.id, name: client.id }, alerts: [], timers: {}, weather: {},
      saver: { active: false }, layout: { id: 'error', name: 'Error', direction: 'column', panels: [{ type: 'message', text: ('SCREEN ERROR: ' + e.message).slice(0, 120), color: 'red', blink: false }] } };
  }
  send(client, 'config', payload);
}
let bcTimer = null;
function broadcast() {
  // Coalesce bursts of changes into one push
  if (bcTimer) return;
  bcTimer = setTimeout(() => { bcTimer = null; for (const c of clients) pushConfig(c); }, 30);
}
function clientsFor(displayId) { return [...clients].filter(c => !c.preview && c.id === displayId); }
function displaysShowingTimer(timerId) {
  return state.displays.filter(d => {
    const l = byId(state.layouts, effectiveLayoutId(d));
    return l && l.panels.some(p => p.type === 'timer' && p.timerId === timerId);
  }).map(d => d.id);
}

setInterval(() => {
  const now = Date.now();
  for (const c of clients) {
    send(c, 'ping', { serverNow: now, tzOffsets: payloadFor(c).tzOffsets });
    if (!c.preview) { const d = byId(state.displays, c.id); if (d) d.lastSeen = now; }
  }
}, HEARTBEAT_MS);

// ---------- The 1-second engine: timers, alarms, shuffle, screensaver ----------
const firedAlarms = new Set();
setInterval(() => {
  const now = Date.now();
  let changed = false;

  // Countdown timers reaching zero
  for (const t of state.timers) {
    if (t.mode !== 'countdown' || !t.running) { t._fired = false; continue; }
    const remaining = t.duration * 1000 - (t.accumulated + now - t.startedAt);
    if (remaining <= 0 && !t._fired) {
      t._fired = true;
      if (t.flash || (t.sound && t.sound !== 'none')) {
        raiseAlert({ title: t.name, sub: "TIME'S UP", color: t.color, sound: t.sound || 'none', flash: !!t.flash,
          displays: t.alertScope === 'all' ? [] : displaysShowingTimer(t.id), until: now + 30000, source: 'timer:' + t.id });
      }
    } else if (remaining > 0) t._fired = false;
  }

  // Alarms
  const p = zonedParts(homeTz(), now);
  const today = `${p.y}-${p.mo}-${p.d}`;
  for (const al of state.alarms) {
    let fire = false;
    if (al.enabled && al.time === hhmm(p) && (!al.days.length || al.days.includes(p.wd))) {
      const key = al.id + '@' + today + ' ' + al.time;
      if (!firedAlarms.has(key)) { firedAlarms.add(key); fire = true; }
    }
    if (al.snoozeUntil && now >= al.snoozeUntil) { al.snoozeUntil = 0; fire = true; changed = true; }
    if (fire) raiseAlert({ title: al.label || 'Alarm', sub: hhmm(p), color: al.color, sound: al.sound, flash: true,
      displays: al.displays || [], until: now + Math.max(900, al.duration || 900) * 1000, source: 'alarm:' + al.id, alarmId: al.id, ringingSince: now,
      soundUntil: al.soundFor ? now + al.soundFor * 1000 : 0 });
  }
  if (firedAlarms.size > 500) firedAlarms.clear();

  // Shuffle
  for (const d of state.displays) {
    const sh = d.shuffle;
    if (!sh || !sh.enabled) continue;
    const ids = sh.layouts.filter(id => byId(state.layouts, id));
    if (ids.length < 2) continue;
    const cur = ids[sh.index % ids.length], dur = (sh.times && sh.times[cur]) || sh.interval;
    if (now - (sh.at || 0) >= Math.max(5, dur) * 1000) {
      if (sh.random) { let n; do { n = Math.floor(Math.random() * ids.length); } while (n === sh.index % ids.length); sh.index = n; }
      else sh.index = (sh.index + 1) % ids.length;
      sh.at = now;
      changed = true;
    }
  }

  // Screensaver: timed runs and the auto schedule
  const ss = state.screensaver;
  if (ss.active && ss.endAt && now >= ss.endAt) { ss.active = false; ss.endAt = 0; ss.lastEnd = now; changed = true; }
  if (!ss.active && ss.auto.enabled && now - (ss.lastEnd || 0) >= ss.auto.every * 60000) {
    ss.active = true; ss.startedAt = now; ss.endAt = now + ss.auto.duration * 1000; changed = true;
  }

  // Expired alerts
  const before = alerts.length;
  alerts = alerts.filter(a => a.until > now);
  if (alerts.length !== before) changed = true;

  if (changed) { saveState(); broadcast(); }
}, 1000);

// ---------- Sleep / wake schedule ----------
setInterval(() => {
  const s = state.settings.schedule;
  if (!s.enabled) return;
  const now = hhmm(zonedParts(homeTz()));
  const key = new Date().toISOString().slice(0, 10) + ' ' + now;
  if (state._lastScheduleFire === key) return;
  let sleep = null;
  if (now === s.sleepAt) sleep = true;
  if (now === s.wakeAt) sleep = false;
  if (sleep === null) return;
  state._lastScheduleFire = key;
  for (const d of state.displays) if (!d.scheduleExempt) d.sleep = sleep;
  saveState();
  broadcast();
  console.log(`[schedule] ${sleep ? 'sleeping' : 'waking'} displays at ${now}`);
}, 5000);

// ---------- HTTP plumbing ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.ttf': 'font/ttf', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
function serveFile(res, file, cache) {
  fs.readFile(path.join(PUBLIC_DIR, file), (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': cache ? 'public, max-age=86400' : 'no-cache'
    });
    res.end(buf);
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
const authed = req => !ADMIN_PIN || req.headers['x-pin'] === ADMIN_PIN || !!((u => u && u.admin)(currentUser(req)));

// ---------- Validation ----------
const COLORS = ['red', 'green', 'amber', 'blue', 'white', 'orange', 'purple'];
const SOUNDS = ['none', 'chime', 'beep', 'bell', 'siren', 'klaxon', 'pips', 'arcade', 'whoop'];
const color = c => (COLORS.includes(c) ? c : 'red');
const sound = s => (SOUNDS.includes(s) || (typeof s === 'string' && s.startsWith('file:') && soundFileOk(s.slice(5))) ? s : 'none');
// How a clock's name is shown: size, colour and style (to tell clocks apart at a glance)
const LABEL_COLORS = ['dim', 'white', 'match', 'red', 'green', 'amber', 'blue', 'orange', 'purple', 'pink', 'cyan', 'yellow', 'lime'];
const labelLook = p => ({
  labelSize: ['normal', 'large', 'huge', 'giant'].includes(p.labelSize) ? p.labelSize : 'normal',
  labelColor: LABEL_COLORS.includes(p.labelColor) ? p.labelColor : 'dim',
  labelStyle: ['plain', 'glow', 'tag', 'bar'].includes(p.labelStyle) ? p.labelStyle : 'plain'
});
// A small weather readout beside a clock (left or right)
const miniWx = p => {
  const lat = p.wxLat === '' || p.wxLat == null ? null : +p.wxLat, lon = p.wxLon === '' || p.wxLon == null ? null : +p.wxLon;
  return { miniWx: ['off', 'left', 'right'].includes(p.miniWx) ? p.miniWx : 'off', wxPlace: str(p.wxPlace || '', 60),
    wxLat: Number.isFinite(lat) && Math.abs(lat) <= 90 ? lat : null, wxLon: Number.isFinite(lon) && Math.abs(lon) <= 180 ? lon : null,
    wxUnits: p.wxUnits === 'F' ? 'F' : 'C', wxHiLo: p.wxHiLo !== false, wxCond: !!p.wxCond };
};
const tzOr = (tz, dflt) => (tz && validTz(tz) ? tz : dflt);
const str = (v, n) => String(v == null ? '' : v).slice(0, n || 60);
const DATE_FORMATS = ['none', 'day', 'date', 'daydate', 'full', 'numeric', 'iso'];
const dateFmt = (v, dflt) => (DATE_FORMATS.includes(v) ? v : dflt);
const dt = v => (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v || '') ? v : null);
function cleanPanel(p) {
  p = p || {};
  switch (p.type) {
    case 'clock': {
      const tz = tzOr(p.tz, 'UTC');
      return { type: 'clock', label: str(p.label || tz, 40), tz, color: color(p.color),
        showSeconds: p.showSeconds !== false, dateFormat: dateFmt(p.dateFormat, p.showDay ? 'daydate' : 'none'), dateLarge: !!p.dateLarge,
        hour12: !!p.hour12, chime: sound(p.chime), ...labelLook(p), ...miniWx(p) };
    }
    case 'analog':
      return { type: 'analog', label: str(p.label, 40), tz: tzOr(p.tz, 'UTC'), color: color(p.color), showSeconds: p.showSeconds !== false,
        dateFormat: dateFmt(p.dateFormat, 'day'), dateLarge: !!p.dateLarge, showDigital: p.showDigital !== false, ...labelLook(p) };
    case 'timer':
      return { type: 'timer', timerId: str(p.timerId), style: p.style === 'hazard' ? 'hazard' : 'led' };
    case 'spawn': {
      const marks = (Array.isArray(p.marks) ? p.marks : String(p.marks || '0').split(/[ ,]+/))
        .map(Number).filter(n => Number.isFinite(n) && n >= 0 && n < 60);
      return { type: 'spawn', label: str(p.label || 'Spawn', 40), marks: marks.length ? marks : [0],
        urgentAt: Math.max(0, parseInt(p.urgentAt, 10) || 30), color: color(p.color),
        tz: p.tz && validTz(p.tz) ? p.tz : '', sound: sound(p.sound), flash: !!p.flash };
    }
    case 'countdown':
      return { type: 'countdown', label: str(p.label || 'Countdown', 50), target: dt(p.target) || '2030-01-01T00:00',
        tz: p.tz && validTz(p.tz) ? p.tz : '', format: ['auto', 'days', 'weeks', 'ymd', 'hours'].includes(p.format) ? p.format : 'auto',
        color: color(p.color), sound: sound(p.sound), flash: !!p.flash, showLocal: p.showLocal !== false, ...labelLook(p) };
    case 'age':
      return { type: 'age', label: str(p.label || 'Age', 50), birth: dt(p.birth) || '1990-01-01T00:00',
        tz: p.tz && validTz(p.tz) ? p.tz : '', format: ['ymd', 'years', 'days', 'seconds'].includes(p.format) ? p.format : 'ymd', color: color(p.color), ...labelLook(p) };
    case 'alarm':
      return { type: 'alarm', alarmId: str(p.alarmId), color: color(p.color), showSeconds: !!p.showSeconds,
        dateFormat: dateFmt(p.dateFormat, 'daydate'), dateLarge: !!p.dateLarge };
    case 'tasks':
      return { type: 'tasks', listId: str(p.listId), color: color(p.color), showDone: p.showDone !== false };
    case 'date':
      return { type: 'date', tz: p.tz && validTz(p.tz) ? p.tz : '', color: color(p.color), showCalendar: p.showCalendar !== false };
    case 'progress': {
      const bars = (Array.isArray(p.bars) ? p.bars : []).filter(b => ['day', 'week', 'month', 'year'].includes(b));
      return { type: 'progress', tz: p.tz && validTz(p.tz) ? p.tz : '', color: color(p.color), bars: bars.length ? bars : ['day', 'week', 'month', 'year'] };
    }
    case 'weather':
      return { type: 'weather', label: str(p.label, 40), lat: Math.max(-90, Math.min(90, +p.lat || 0)), lon: Math.max(-180, Math.min(180, +p.lon || 0)),
        units: ['C', 'F', 'CF', 'FC'].includes(p.units) ? p.units : 'C', color: p.color === 'auto' ? 'auto' : color(p.color),
        showHiLo: p.showHiLo !== false, showCondition: p.showCondition !== false, showDetails: p.showDetails !== false,
        showForecast: p.showForecast !== false, days: Math.max(1, Math.min(4, parseInt(p.days, 10) || 3)), ...labelLook(p) };
    case 'photos':
      return { type: 'photos', album: str(p.album, 80).replace(/[\\/]/g, ''), interval: Math.max(3, Math.min(3600, parseInt(p.interval, 10) || 20)),
        order: p.order === 'name' ? 'name' : 'random', fit: p.fit === 'contain' ? 'contain' : 'cover', caption: !!p.caption, color: color(p.color) };
    case 'camera':
      return { type: 'camera', cameraId: str(p.cameraId, 60), fit: p.fit === 'contain' ? 'contain' : 'cover', showLabel: p.showLabel !== false,
        fps: Math.max(1, Math.min(15, parseInt(p.fps, 10) || 4)) };
    case 'media': {
      const source = ['file', 'folder', 'youtube', 'twitch', 'url'].includes(p.source) ? p.source : 'file';
      const out = { type: 'media', source, file: str(p.file, 400), folder: str(p.folder, 400), url: '', channel: '', videoId: '', listId: '', youtube: '',
        loop: p.loop !== false, shuffle: !!p.shuffle, muted: !!p.muted, fit: p.fit === 'contain' ? 'contain' : 'cover', showTitle: !!p.showTitle };
      if (source === 'url') out.url = /^https?:\/\//i.test(p.url || '') ? str(p.url, 800) : '';
      if (source === 'twitch') out.channel = str(String(p.channel || '').replace(/^.*twitch\.tv\//i, '').replace(/[^\w]/g, ''), 40);
      if (source === 'youtube') { out.youtube = str(p.youtube, 300); Object.assign(out, parseYouTube(p.youtube)); }
      return out;
    }
    case 'droid':
      return { type: 'droid', title: str(p.title === undefined ? 'DROID TYCOON' : p.title, 40), color: color(p.color || 'amber'),
        showMission: p.showMission !== false, showEvent: p.showEvent !== false, showMinis: p.showMinis !== false, showBonuses: p.showBonuses !== false,
        showBlueprints: !!p.showBlueprints, hour12: p.hour12 !== false,
        sounds: p.sounds !== false, flash: p.flash !== false, tickSounds: p.tickSounds !== false, tickFlash: !!p.tickFlash, warnSecs: [0, 30, 60, 120, 300].includes(+p.warnSecs) ? +p.warnSecs : 60,
        warnSound: sound(p.warnSound || 'beep'), startSound: sound(p.startSound || 'klaxon'), eventSound: sound(p.eventSound || 'arcade') };
    case 'pogo':
      return { type: 'pogo', title: str(p.title === undefined ? 'POKÉMON GO EVENTS' : p.title, 40), days: [3, 7, 14].includes(+p.days) ? +p.days : 7,
        hide: (Array.isArray(p.hide) ? p.hide : ['season']).filter(c => POGO_CATS.includes(c)), hour12: p.hour12 !== false, images: p.images !== false,
        pageSecs: Math.max(4, Math.min(60, parseInt(p.pageSecs, 10) || 10)), color: color(p.color || 'green') };
    case 'message':
    default:
      return { type: 'message', text: str(p.text, 200), color: color(p.color), blink: !!p.blink };
  }
}
function cleanLayout(l) {
  return {
    name: str(l.name || 'Layout'),
    direction: ['auto', 'column', 'row', 'grid'].includes(l.direction) ? l.direction : 'auto',
    hidden: !!l.hidden,
    panels: (Array.isArray(l.panels) ? l.panels : []).slice(0, 9).map(cleanPanel)
  };
}
function applyTimerFields(t, b) {
  if (b.name !== undefined) t.name = str(b.name, 40);
  if (b.mode !== undefined) t.mode = b.mode === 'stopwatch' ? 'stopwatch' : 'countdown';
  if (b.duration !== undefined) t.duration = Math.max(1, Math.min(359999, parseInt(b.duration, 10) || 60));
  if (b.urgentAt !== undefined) t.urgentAt = Math.max(0, parseInt(b.urgentAt, 10) || 0);
  if (b.color !== undefined) t.color = color(b.color);
  if (b.sound !== undefined) t.sound = sound(b.sound);
  if (b.flash !== undefined) t.flash = !!b.flash;
  if (b.alertScope !== undefined) t.alertScope = b.alertScope === 'all' ? 'all' : 'showing';
}
function applyAlarmFields(a, b) {
  if (b.label !== undefined) a.label = str(b.label, 40);
  if (b.time !== undefined && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) a.time = b.time;
  if (Array.isArray(b.days)) a.days = [...new Set(b.days.map(Number).filter(n => n >= 0 && n <= 6))].sort();
  if (b.enabled !== undefined) a.enabled = !!b.enabled;
  if (b.sound !== undefined) a.sound = sound(b.sound);
  if (b.color !== undefined) a.color = color(b.color);
  if (b.duration !== undefined) a.duration = Math.max(900, Math.min(86400, parseInt(b.duration, 10) || 900)); // 15 min minimum; 86400 = until dismissed
  if (b.soundFor !== undefined) a.soundFor = Math.max(0, Math.min(86400, parseInt(b.soundFor, 10) || 0)); // 0 = the whole time
  if (Array.isArray(b.displays)) a.displays = b.displays.map(String);
}
const timerElapsed = (t, now) => t.accumulated + (t.running ? now - t.startedAt : 0);

// ---------- Public endpoints (no PIN): what an iPad tap can do ----------
const soundStatus = {};
const jsErrors = {}; // last page error each iPad reported (shown on its admin card)
async function publicApi(req, res, parts) {
  const [, , , kind, id, sub, iid, action] = parts; // /api/public/<kind>/...
  if (req.method === 'GET' && kind === 'mirror' && id) {
    // Admin thumbnails poll this instead of holding a live connection
    if (!byId(state.displays, id)) return json(res, 404, {});
    return json(res, 200, payloadFor({ id, mirror: true }));
  }
  if (req.method === 'GET' && kind === 'people') return json(res, 200, { people: state.users.map(u => ({ id: u.id, name: u.name, color: u.color || 'blue' })) });
  if (req.method === 'POST' && kind === 'login') {
    const body = await readBody(req).catch(() => ({})) || {};
    const u = byId(state.users, String(body.id || ''));
    if (!u || !u.pinHash) return json(res, 403, { error: 'Unknown person' });
    const f = loginFails[u.id];
    if (f && f.n >= 5 && Date.now() < f.until) return json(res, 429, { error: `Too many wrong PINs, try again in ${Math.ceil((f.until - Date.now()) / 60000)} min` });
    if (pinHash(body.pin || '', u.pinSalt) !== u.pinHash) {
      const g = loginFails[u.id] = { n: (f && Date.now() < f.until ? f.n : 0) + 1, until: Date.now() + 5 * 60000 };
      console.log(`[people] wrong PIN for ${u.name} (${g.n})`);
      return json(res, 403, { error: 'Wrong PIN' });
    }
    delete loginFails[u.id];
    const tok = crypto.randomBytes(24).toString('hex');
    const device = str(body.device || '', 40);
    sessions[tok] = { userId: u.id, exp: Date.now() + SESSION_DAYS * 86400000, device }; saveSessions();
    res.setHeader('Set-Cookie', `wr_user=${tok}; Path=/; Max-Age=${SESSION_DAYS * 86400}; SameSite=Lax; HttpOnly`);
    console.log(`[people] ${u.name} signed in` + (device ? ' on ' + device : ''));
    dcLog('people', `👤 **${u.name}** signed in` + (device ? ' on ' + device : ''));
    return json(res, 200, { ok: true, token: tok, user: userPublic(u) });
  }
  if (req.method === 'POST' && kind === 'logout') {
    const a0 = String(req.headers.authorization || ''), tok = cookies(req).wr_user || (a0.startsWith('Bearer ') ? a0.slice(7).trim() : '');
    if (tok) { delete sessions[tok]; saveSessions(); }
    res.setHeader('Set-Cookie', 'wr_user=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly');
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && kind === 'flights') return json(res, 200, flightsPublic());
  if (req.method === 'GET' && kind === 'trains') {
    if (id === 'network') return trains.net ? json(res, 200, { v: trains.net.v, builtAt: trains.net.builtAt, lines: trains.net.lines, stations: trains.net.stations, legend: trains.net.legend }) : json(res, 404, { error: 'not ready' });
    return json(res, 200, trainsPublic());
  }
  if (req.method !== 'POST') return json(res, 405, {});
  if (kind === 'alerts' && id) { dismissAlert(id); return json(res, 200, { ok: true }); }
  if (kind === 'jserror') {
    const body = await readBody(req).catch(() => ({})) || {};
    const m = String(body.path || '').match(/^\/d\/([^/?#]+)/), did = m ? decodeURIComponent(m[1]) : '?';
    const e = { msg: str(body.msg || '', 300), line: +body.line || 0, src: str(body.src || '', 60), at: Date.now(), ua: String(req.headers['user-agent'] || '').slice(0, 200) };
    if (!body.info && (!jsErrors[did] || Date.now() - jsErrors[did].at > 5000 || jsErrors[did].msg !== e.msg)) console.log(`[ipad ${did}] page error: ${e.msg} (${e.src} line ${e.line}) — ${e.ua}`);
    if (body.info) { console.log(`[ipad ${did}] ${e.msg}`); return json(res, 200, { ok: true }); } // a note, not an error
    jsErrors[did] = e;
    return json(res, 200, { ok: true });
  }
  if (kind === 'status' && id) {
    // Each iPad reports whether iOS is letting it play sound (it needs one tap after loading)
    const d = byId(state.displays, id);
    const snd = new URL(req.url, 'http://x').searchParams.get('sound');
    const v = new URL(req.url, 'http://x').searchParams.get('v');
    if (d && ['ready', 'locked'].includes(snd)) { soundStatus[id] = { sound: snd, at: Date.now(), v: v ? String(v).slice(0, 20) : '' }; }
    return json(res, 200, { ok: true });
  }
  if (kind === 'lists' && sub === 'items' && action === 'toggle') {
    const l = byId(state.lists, id); const it = l && byId(l.items, iid);
    if (!it) return json(res, 404, {});
    it.done = !it.done; saveState(); broadcast();
    return json(res, 200, { ok: true });
  }
  json(res, 404, {});
}

// ---------- Admin API ----------
async function api(req, res, parts) {
  if (parts[2] === 'public') return publicApi(req, res, parts);
  if (!authed(req)) return json(res, 401, { error: 'PIN required' });
  const method = req.method;
  const [, , kind, id, action, sub] = parts;
  const isUpload = (kind === 'photos' && id === 'upload') || kind === 'sounds';
  const body = (method === 'POST' || method === 'PUT') && !isUpload ? await readBody(req) : {};
  const done = (obj) => { saveState(); broadcast(); json(res, 200, obj || { ok: true }); };
  const now = Date.now();
  if (kind === 'discord') return discordApi(req, res, parts, body);
  if (kind === 'droid') return droidApi(req, res, parts, body);
  if (kind === 'sounds' && method === 'POST') {
    const name = String(new URL(req.url, 'http://x').searchParams.get('name') || '').replace(/[^\w .-]/g, '').trim().slice(0, 60);
    if (!SOUND_EXT[path.extname(name).toLowerCase()]) return json(res, 400, { error: 'Use an MP3, WAV or M4A file' });
    const chunks = []; let size = 0, tooBig = false;
    await new Promise(r => { req.on('data', c => { size += c.length; if (size > 4e6) tooBig = true; else chunks.push(c); }); req.on('end', r); req.on('error', r); });
    if (tooBig) return json(res, 400, { error: 'Sounds must be under 4 MB' });
    fs.mkdirSync(SOUNDS_DIR, { recursive: true });
    fs.writeFileSync(path.join(SOUNDS_DIR, name), Buffer.concat(chunks));
    console.log(`[sounds] added ${name}`);
    broadcast();
    return json(res, 200, { ok: true, sound: 'file:' + name });
  }

  if (kind === 'state' && method === 'GET') {
    const online = {};
    for (const c of clients) if (!c.preview) online[c.id] = (online[c.id] || 0) + 1;
    const showing = {};
    for (const d of state.displays) showing[d.id] = effectiveLayoutId(d);
    const nextAlarms = {};
    for (const a of state.alarms) nextAlarms[a.id] = a.snoozeUntil > now ? a.snoozeUntil : nextAlarmFire(a, now);
    for (const d of state.displays) if (d.cast) showing[d.id] = 'cast';
    if (demo.active) for (const d of state.displays) showing[d.id] = 'demo';
    const cameras = state.cameras.map(c => Object.assign(camPublic(c), { live: cams[c.id] ? { running: cams[c.id].running, error: cams[c.id].error, fps: cams[c.id].fps, frameAt: cams[c.id].frameAt } : null }));
    const mask = v => v ? '••••••••' + String(v).slice(-4) : '';
    const settings = { ...state.settings, tfnswKey: mask(state.settings.tfnswKey), twitchSecret: mask(state.settings.twitchSecret) };
    const allLogins = allTwitchLogins();
    return json(res, 200, { ...state, discord: dcPublic(), discordRequests: undefined, users: state.users.map(userOwn), soundFiles: soundFiles(), twitchInfo: { ready: twitchReady(), error: twitch.error, at: twitch.at, channels: allLogins.length, live: Object.keys(twitch.live).length },
      settings, cameras, redAlert, live: { trainsError: trains.error, trainsNet: trains.net ? trains.net.lines.length : 0, trainsNetError: trains.netError, trainsCount: trains.list.length, trainsAt: trains.at, flightsError: flights.error, flightsCount: flights.ac.length, flightsAt: flights.at, flightsSource: flights.source }, ffmpeg: !!findFfmpeg(), supervised: SUPERVISED, online, showing, alerts, nextAlarms, soundStatus, jsErrors, configErrors, demo: demoPublic(), serverNow: now, version: VERSION, appVersion: APP_VERSION, pinRequired: !!ADMIN_PIN,
      https: httpsInfo });
  }

  // ---- Red alert ----
  if (kind === 'redalert' && (method === 'POST' || method === 'DELETE')) {
    setRedAlert(method === 'DELETE' ? null : body);
    return json(res, 200, { ok: true, redAlert });
  }

  // ---- People ----
  if (kind === 'users') {
    if (method === 'POST' && !id) {
      const name = str(body.name || '', 40).trim();
      if (!name) return json(res, 400, { error: 'Give them a name' });
      if (state.users.some(u => u.name.toLowerCase() === name.toLowerCase())) return json(res, 400, { error: 'Someone already has that name' });
      if (!pinOk(body.pin)) return json(res, 400, { error: 'A PIN is 4 to 8 digits' });
      const u = { id: uniqueId(state.users, name), name, color: body.color || 'blue', admin: !!body.admin, screens: [], alertScreens: [], twitch: [] };
      setPin(u, body.pin); state.users.push(u);
      return done({ ok: true, id: u.id });
    }
    const u = id && byId(state.users, id);
    if (!u) return json(res, 404, { error: 'No such person' });
    if (method === 'PUT') {
      if (body.name) u.name = str(body.name, 40).trim() || u.name;
      if (body.color) u.color = String(body.color);
      if (body.admin !== undefined) u.admin = !!body.admin;
      if (Array.isArray(body.screens)) u.screens = body.screens.map(String).filter(x => byId(state.displays, x));
      if (body.pin) { if (!pinOk(body.pin)) return json(res, 400, { error: 'A PIN is 4 to 8 digits' }); setPin(u, body.pin); delete loginFails[u.id]; }
      return done();
    }
    if (method === 'DELETE') {
      state.users = state.users.filter(x => x !== u);
      for (const [t, s] of Object.entries(sessions)) if (s.userId === u.id) delete sessions[t];
      saveSessions(); return done();
    }
  }

  // ---- Start the same layout rotation on several screens at once (so they change in step) ----
  if (kind === 'rotation' && method === 'POST') {
    const ids = Array.isArray(body.displays) ? body.displays.map(String) : [];
    for (const d of state.displays) if (ids.includes(d.id)) { delete d.cast; applyRotation(d, Object.assign({}, body.shuffle, { restart: true }), now); }
    return done({ ok: true });
  }

  // ---- Demo mode ----
  if (kind === 'log' && method === 'GET') return json(res, 200, { lines: logTail });

  if (kind === 'demo' && method === 'POST') {
    if (id === 'start') startDemo(body || {}); else if (id === 'stop') stopDemo(); else return json(res, 404, { error: 'start or stop' });
    return json(res, 200, { ok: true, demo: demoPublic() });
  }

  // ---- Saved streams (YouTube, Twitch, stream URLs) ----
  if (kind === 'streams') {
    const clean = b => {
      const m = cleanPanel(Object.assign({}, b, { type: 'media', source: ['youtube', 'twitch', 'url'].includes(b.source) ? b.source : 'youtube' }));
      return { name: str(b.name || (m.source === 'twitch' ? m.channel : 'Stream'), 60), source: m.source, youtube: m.youtube, videoId: m.videoId,
        listId: m.listId, channel: m.channel, url: m.url, muted: !!b.muted };
    };
    if (method === 'POST' && !id) { const st = Object.assign({ id: uniqueId(state.streams, body.name || 'stream') }, clean(body)); state.streams.push(st); return done({ ok: true, id: st.id }); }
    const st = id && byId(state.streams, id);
    if (!st) return json(res, 404, { error: 'No such stream' });
    if (method === 'PUT') { Object.assign(st, clean(body)); return done(); }
    if (method === 'DELETE') { state.streams = state.streams.filter(x => x !== st); return done(); }
  }

  // ---- Cameras ----
  if (kind === 'cameras') {
    if ((method === 'POST' && !id) || method === 'PUT') {
      // UniFi in RTSP mode without a usable address: fetch it from Protect while saving
      const draft = cleanCamera(body, id && byId(state.cameras, id));
      if (draft.type === 'unifi' && draft.mode === 'rtsp' && !validRtsp(draft.url)) {
        try { await fillProtectRtsp(draft); body.url = draft.url; } catch (e) { /* camOpen will say why */ }
      }
    }
    if (method === 'POST' && id === 'unifi-list') {
      // List the cameras on a UniFi Protect console (API key from the form, or the saved one)
      const saved = body.cameraRef && byId(state.cameras, body.cameraRef);
      const host = body.host || (saved && saved.host), key = body.apiKey || (saved && saved.apiKey);
      if (!host || !key) return json(res, 400, { error: 'Enter the console address and API key' });
      try {
        const list = JSON.parse((await getBuffer(protectUrl({ host }, '/cameras'), { 'X-API-KEY': key, Accept: 'application/json' })).toString());
        return json(res, 200, { cameras: (Array.isArray(list) ? list : list.data || []).map(c => ({ id: c.id, name: c.name, state: c.state, model: c.modelKey || c.type || '' })) });
      } catch (e) { return json(res, 200, { error: 'Could not list cameras: ' + redact(e.message) }); }
    }
    if (method === 'POST' && !id) {
      const c = Object.assign({ id: uniqueId(state.cameras, body.name || 'camera') }, cleanCamera(body));
      state.cameras.push(c);
      return done({ ok: true, id: c.id });
    }
    const c = id && byId(state.cameras, id);
    if (!c) return json(res, 404, { error: 'No such camera' });
    if (method === 'PUT') { Object.assign(c, cleanCamera(body, c)); camStop(c.id); return done(); }
    if (method === 'DELETE') { state.cameras = state.cameras.filter(x => x !== c); camStop(c.id); return done(); }
  }

  // ---- Restart the server (it comes straight back when run by the installer, Docker or systemd) ----
  if (kind === 'restart' && method === 'POST') {
    json(res, 200, { ok: true, supervised: SUPERVISED });
    console.log('[restart] requested from the admin');
    setTimeout(() => { clearTimeout(saveTimer); try { writeStateNow(); } catch (e) { /* ignore */ } process.exit(0); }, 400);
    return;
  }

  // ---- Updates from GitHub (Windows install: update.ps1 next to server.js) ----
  if (kind === 'update') {
    const script = path.join(__dirname, 'update.ps1'), confFile = path.join(__dirname, 'update.json');
    // (PowerShell 5 writes JSON with a byte-order mark, which JSON.parse rejects)
    const readJson = f => JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8').replace(/^﻿/, ''));
    let conf = {}; try { conf = readJson('update.json'); } catch (e) { /* not configured */ }
    let current = {}; try { current = readJson('VERSION.json'); } catch (e) { /* first install */ }
    const supported = process.platform === 'win32' && fs.existsSync(script) && !!conf.repo;
    const gh = (u) => fetch(u, { headers: { 'User-Agent': 'war-room-hub', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
    if (method === 'PUT') {
      // Choose the branch updates come from (e.g. a pull-request branch before it is merged)
      if (!conf.repo) return json(res, 400, { error: 'Updates are not set up: run install-windows.ps1 on the server first' });
      if (body.branch) conf.branch = String(body.branch).replace(/[^\w./-]/g, '').slice(0, 100);
      fs.writeFileSync(confFile, JSON.stringify(conf, null, 2));
      return json(res, 200, { ok: true, branch: conf.branch });
    }
    if (method === 'GET' && !id) {
      const branch = conf.branch || 'main';
      let onDisk = APP_VERSION; try { onDisk = readJson('package.json').version || APP_VERSION; } catch (e) { /* ignore */ }
      const out = { supported, repo: conf.repo || '', branch, current, autoUpdate: !!conf.autoUpdate, version: VERSION, appVersion: APP_VERSION,
        onDisk, needsRestart: onDisk !== APP_VERSION, startedAt: STARTED_AT };
      if (conf.repo && new URL(req.url, 'http://x').searchParams.get('check')) {
        try {
          const [c, pk, br] = await Promise.all([
            gh(`https://api.github.com/repos/${conf.repo}/commits/${encodeURIComponent(branch)}`).then(r => r.json()),
            fetch(`https://raw.githubusercontent.com/${conf.repo}/${encodeURIComponent(branch)}/hub/package.json`, { signal: AbortSignal.timeout(8000) })
              .then(r => (r.ok ? r.json() : null)).catch(() => null),
            gh(`https://api.github.com/repos/${conf.repo}/branches?per_page=50`).then(r => r.json()).catch(() => [])
          ]);
          if (c.sha) out.latest = { sha: c.sha, date: c.commit && c.commit.committer && c.commit.committer.date, message: c.commit && c.commit.message, appVersion: pk && pk.version };
          else out.error = c.message || 'GitHub said no';
          if (c.sha && !pk) out.error = `The "${branch}" branch has no hub folder yet. Merge the pull request on GitHub, or pick the branch that has it below.`;
          out.branches = Array.isArray(br) ? br.map(x => x.name) : [];
        } catch (e) { out.error = 'Could not reach GitHub from the server'; }
      }
      return json(res, 200, out);
    }
    if (method === 'POST' && id === 'run') {
      if (!supported) return json(res, 400, { error: 'Update now works on the Windows install (run install-windows.ps1 first)' });
      const logFile = path.join(DATA_DIR, 'update.log');
      const log = m => { try { fs.appendFileSync(logFile, `[${new Date().toISOString().replace('T', ' ').slice(0, 19)}] ${m}\r\n`); } catch (e) { /* ignore */ } };
      log('Update requested from the admin');
      // Ask Task Scheduler to run it (update.ps1 registers the "WarRoomHub-UpdateNow" task).
      // Starting it directly from this process can be blocked, because we run inside a
      // scheduled task ourselves.
      const cp = require('child_process');
      cp.execFile('schtasks.exe', ['/Run', '/TN', 'WarRoomHub-UpdateNow'], { windowsHide: true }, (err, out, errOut) => {
        if (!err) { log('Started the WarRoomHub-UpdateNow task'); return; }
        log('Task not available (' + String(errOut || err.message).trim().slice(0, 120) + '); starting update.ps1 directly');
        try {
          const child = cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Force'],
            { detached: true, stdio: 'ignore', windowsHide: true });
          child.on('error', e => log('Could not start the update: ' + e.message));
          child.unref();
        } catch (e) { log('Could not start the update: ' + e.message); }
      });
      return json(res, 200, { ok: true });
    }
    if (method === 'GET' && id === 'log') {
      let log = ''; try { log = fs.readFileSync(path.join(DATA_DIR, 'update.log'), 'utf8').split('\n').slice(-15).join('\n'); } catch (e) { /* none */ }
      return json(res, 200, { log });
    }
  }

  // ---- City / country search (open-meteo geocoding; gives the timezone too) ----
  if (kind === 'geocode' && method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    if (q.trim().length < 2) return json(res, 200, { results: [] });
    try {
      const r = await fetch('https://geocoding-api.open-meteo.com/v1/search?count=10&language=en&format=json&name=' + encodeURIComponent(q.trim()),
        { signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      return json(res, 200, { results: (j.results || []).map(x => ({ name: x.name, admin1: x.admin1 || '', country: x.country || '',
        timezone: x.timezone || '', lat: x.latitude, lon: x.longitude, population: x.population || 0, code: x.feature_code || '' })) });
    } catch (e) {
      return json(res, 200, { results: [], offline: true });
    }
  }

  // ---- Photos ----
  if (kind === 'photos') {
    if (method === 'GET') {
      scanPhotos();
      return json(res, 200, { dir: PHOTOS_DIR, albums: photoIndex.albums, skipped: photoIndex.skipped });
    }
    if (method === 'PUT' && id === 'upload') {
      const q = new URL(req.url, 'http://x').searchParams;
      const album = String(q.get('album') || '').replace(/[^\w .-]/g, '').trim();
      let name = path.basename(String(q.get('name') || 'photo.jpg')).replace(/[^\w .()-]/g, '_');
      if (!PHOTO_EXT[path.extname(name).toLowerCase()]) name += '.jpg';
      const dir = album ? path.join(PHOTOS_DIR, album) : PHOTOS_DIR;
      fs.mkdirSync(dir, { recursive: true });
      let target = path.join(dir, name), n = 2;
      while (fs.existsSync(target)) { const ext = path.extname(name); target = path.join(dir, path.basename(name, ext) + '-' + (n++) + ext); }
      let size = 0, failed = false;
      const out = fs.createWriteStream(target);
      await new Promise(resolve => {
        req.on('data', c => { size += c.length; if (size > 40e6 && !failed) { failed = true; req.destroy(); } });
        req.pipe(out);
        out.on('finish', resolve); out.on('error', () => { failed = true; resolve(); }); req.on('close', resolve);
      });
      if (failed) { try { fs.unlinkSync(target); } catch (e) { /* ignore */ } return json(res, 400, { error: 'Upload failed or over 40 MB' }); }
      scanPhotos();
      return json(res, 200, { ok: true, name: path.basename(target) });
    }
    if (method === 'DELETE') {
      const abs = photoPath(new URL(req.url, 'http://x').searchParams.get('file'));
      if (!abs) return json(res, 400, { error: 'Bad file' });
      try { fs.unlinkSync(abs); } catch (e) { return json(res, 404, { error: 'Not found' }); }
      scanPhotos();
      return json(res, 200, { ok: true });
    }
  }

  // ---- Displays ----
  if (kind === 'displays') {
    const d = id && byId(state.displays, id);
    if (method === 'POST' && id && !action) {
      const disp = d || ensureDisplay(slug(id) || id);
      if (body.name !== undefined) disp.name = str(body.name);
      if (body.layoutId !== undefined) { disp.layoutId = body.layoutId; if (disp.shuffle) disp.shuffle.enabled = false; }
      if (body.sleep !== undefined) disp.sleep = !!body.sleep;
      if (body.scheduleExempt !== undefined) disp.scheduleExempt = !!body.scheduleExempt;
      if (body.muted !== undefined) disp.muted = !!body.muted;
      if (body.volume !== undefined) disp.volume = Math.max(0, Math.min(100, parseInt(body.volume, 10) || 0));
      if (body.shuffle) applyRotation(disp, body.shuffle, now);
      return done();
    }
    if (method === 'DELETE' && d && !action) {
      state.displays = state.displays.filter(x => x !== d);
      delete state.wall.cells[d.id];
      return done();
    }
    if (method === 'POST' && d && (action === 'identify' || action === 'reload' || action === 'gohttps')) {
      clientsFor(d.id).forEach(c => send(c, action, { name: d.name, id: d.id }));
      return json(res, 200, { ok: true, sent: clientsFor(d.id).length });
    }
    if (method === 'POST' && d && action === 'test-sound') {
      clientsFor(d.id).forEach(c => send(c, 'testsound', { sound: body.sound || 'chime' }));
      return json(res, 200, { ok: true, sent: clientsFor(d.id).length });
    }
    if (method === 'DELETE' && d && action === 'cast') { delete d.cast; return done(); }
    if (method === 'POST' && d && action === 'next') {
      if (d.shuffle && d.shuffle.enabled) { d.shuffle.index++; d.shuffle.at = now; }
      return done();
    }
  }
  if (kind === 'mute-all' && method === 'POST') {
    for (const d of state.displays) d.muted = !!body.muted;
    return done();
  }
  // ---- "Play on…": push a video / YouTube / Twitch / stream to some displays ----
  if (kind === 'cast' && method === 'POST') {
    const panel = cleanPanel(Object.assign({}, body.panel, { type: body.panel && ['camera', 'countdown'].includes(body.panel.type) ? body.panel.type : 'media' }));
    const ids = Array.isArray(body.displays) ? body.displays.map(String) : [];
    for (const d of state.displays) if (ids.includes(d.id)) d.cast = panel;
    return done({ ok: true, sent: ids.length });
  }
  if (kind === 'videos' && method === 'GET') {
    scanVideos();
    return json(res, 200, { dir: videoIndex.dir, files: videoIndex.files, folders: videoIndex.folders, error: videoIndex.error, isDefault: videoIndex.dir === defaultVideosDir });
  }
  if (kind === 'sleep-all' && method === 'POST') {
    for (const d of state.displays) d.sleep = !!body.sleep;
    return done();
  }

  // ---- Layouts ----
  if (kind === 'layouts') {
    if (method === 'POST' && id === 'add-presets') {
      let n = 0;
      for (const l of presetLayouts()) if (!byId(state.layouts, l.id)) { state.layouts.push(l); n++; }
      return done({ ok: true, added: n });
    }
    if (method === 'POST' && !id) {
      const l = cleanLayout(body);
      l.id = uniqueId(state.layouts, l.name);
      state.layouts.push(l);
      return done({ ok: true, id: l.id });
    }
    const l = id && byId(state.layouts, id);
    if (!l) return json(res, 404, { error: 'No such layout' });
    if (method === 'PUT') { Object.assign(l, cleanLayout(body)); return done(); }
    if (method === 'DELETE') {
      state.layouts = state.layouts.filter(x => x !== l);
      for (const d of state.displays) {
        if (d.layoutId === l.id) d.layoutId = state.layouts[0] ? state.layouts[0].id : null;
        if (d.shuffle) d.shuffle.layouts = d.shuffle.layouts.filter(x => x !== l.id);
      }
      return done();
    }
  }

  // ---- Timers ----
  if (kind === 'timers') {
    if (method === 'POST' && !id) {
      const t = { id: uniqueId(state.timers, body.name || 'timer'), name: 'Timer', mode: 'countdown', duration: 600,
        running: false, startedAt: 0, accumulated: 0, urgentAt: 30, color: 'red', sound: 'klaxon', flash: true, alertScope: 'showing' };
      applyTimerFields(t, body);
      state.timers.push(t);
      return done({ ok: true, id: t.id });
    }
    const t = id && byId(state.timers, id);
    if (!t) return json(res, 404, { error: 'No such timer' });
    if (method === 'PUT') { applyTimerFields(t, body); return done(); }
    if (method === 'DELETE') { state.timers = state.timers.filter(x => x !== t); return done(); }
    if (method === 'POST' && action) {
      if (action === 'start' && !t.running) { t.running = true; t.startedAt = now; }
      else if (action === 'pause' && t.running) { t.accumulated = timerElapsed(t, now); t.running = false; }
      else if (action === 'toggle') { if (t.running) { t.accumulated = timerElapsed(t, now); t.running = false; } else { t.running = true; t.startedAt = now; } }
      else if (action === 'reset') { t.running = false; t.accumulated = 0; t.startedAt = 0; alerts = alerts.filter(a => a.source !== 'timer:' + t.id); }
      else if (action === 'restart') { t.running = true; t.accumulated = 0; t.startedAt = now; }
      else if (action === 'add') { const s = Number(body.seconds) || 0; t.accumulated += (t.mode === 'countdown' ? -s : s) * 1000; }
      return done();
    }
  }

  // ---- Alarms ----
  if (kind === 'alarms') {
    if (method === 'POST' && !id) {
      const a = { id: uniqueId(state.alarms, body.label || 'alarm'), label: 'Alarm', time: '07:00', days: [], enabled: true,
        sound: 'bell', color: 'amber', duration: 900, soundFor: 300, displays: [], snoozeUntil: 0 };
      applyAlarmFields(a, body);
      state.alarms.push(a);
      return done({ ok: true, id: a.id });
    }
    const a = id && byId(state.alarms, id);
    if (!a) return json(res, 404, { error: 'No such alarm' });
    if (method === 'PUT') { applyAlarmFields(a, body); return done(); }
    if (method === 'DELETE') { state.alarms = state.alarms.filter(x => x !== a); return done(); }
    if (method === 'POST' && action === 'test') {
      raiseAlert({ title: a.label || 'Alarm', sub: 'TEST', color: a.color, sound: a.sound, flash: true, displays: a.displays, until: now + 15000, source: 'alarm:' + a.id, alarmId: a.id });
      return json(res, 200, { ok: true });
    }
    if (method === 'POST' && action === 'snooze') {
      a.snoozeUntil = now + (Number(body.minutes) || 9) * 60000;
      alerts = alerts.filter(x => x.source !== 'alarm:' + a.id);
      return done();
    }
    if (method === 'POST' && action === 'stop') {
      a.snoozeUntil = 0;
      alerts = alerts.filter(x => x.source !== 'alarm:' + a.id);
      return done();
    }
  }

  // ---- Alerts ----
  if (kind === 'alerts') {
    if (method === 'POST' && !id) {
      const a = raiseAlert({ title: str(body.title || 'Alert', 60), sub: str(body.sub, 80), color: color(body.color), sound: sound(body.sound || 'chime'),
        flash: body.flash !== false, displays: Array.isArray(body.displays) ? body.displays.map(String) : [],
        until: now + Math.max(3, Math.min(3600, Number(body.seconds) || 20)) * 1000 });
      return json(res, 200, { ok: true, id: a.id });
    }
    if (method === 'POST' && id === 'dismiss-all') { alerts = []; broadcast(); return json(res, 200, { ok: true }); }
    if (method === 'DELETE' && id) { dismissAlert(id); return json(res, 200, { ok: true }); }
  }

  // ---- Task lists ----
  if (kind === 'lists') {
    if (method === 'POST' && !id) {
      const l = { id: uniqueId(state.lists, body.name || 'list'), name: str(body.name || 'List'), items: [] };
      state.lists.push(l);
      return done({ ok: true, id: l.id });
    }
    const l = id && byId(state.lists, id);
    if (!l) return json(res, 404, { error: 'No such list' });
    if (method === 'PUT' && !action) { if (body.name !== undefined) l.name = str(body.name); return done(); }
    if (method === 'DELETE' && !action) { state.lists = state.lists.filter(x => x !== l); return done(); }
    if (action === 'items') {
      if (method === 'POST' && !sub) {
        const text = str(body.text, 120).trim();
        if (!text) return json(res, 400, { error: 'Empty task' });
        l.items.push({ id: rid(), text, done: false });
        return done();
      }
      const it = sub && byId(l.items, sub);
      if (!it) return json(res, 404, { error: 'No such task' });
      if (method === 'PUT') { if (body.text !== undefined) it.text = str(body.text, 120); if (body.done !== undefined) it.done = !!body.done; return done(); }
      if (method === 'DELETE') { l.items = l.items.filter(x => x !== it); return done(); }
      if (method === 'POST' && parts[6] === 'move') {
        const i = l.items.indexOf(it), j = i + (Number(body.dir) || 0);
        if (j >= 0 && j < l.items.length) { l.items.splice(i, 1); l.items.splice(j, 0, it); }
        return done();
      }
    }
    if (method === 'POST' && action === 'clear-done') { l.items = l.items.filter(x => !x.done); return done(); }
  }

  // ---- Scenes ----
  if (kind === 'scenes') {
    if (method === 'POST' && !id) {
      const assign = {};
      for (const d of state.displays) assign[d.id] = d.layoutId;
      const sc = { id: uniqueId(state.scenes, body.name || 'scene'), name: str(body.name || 'Scene'), assign };
      state.scenes.push(sc);
      return done({ ok: true, id: sc.id });
    }
    const sc = id && byId(state.scenes, id);
    if (!sc) return json(res, 404, { error: 'No such scene' });
    if (method === 'POST' && action === 'apply') {
      for (const d of state.displays) if (sc.assign[d.id] && byId(state.layouts, sc.assign[d.id])) { d.layoutId = sc.assign[d.id]; if (d.shuffle) d.shuffle.enabled = false; }
      return done();
    }
    if (method === 'DELETE') { state.scenes = state.scenes.filter(x => x !== sc); return done(); }
  }

  // ---- Wall map ----
  if (kind === 'wall' && method === 'PUT') {
    const w = state.wall;
    w.cols = Math.max(1, Math.min(8, parseInt(body.cols, 10) || w.cols));
    w.rows = Math.max(1, Math.min(6, parseInt(body.rows, 10) || w.rows));
    if (body.orientation) w.orientation = body.orientation === 'portrait' ? 'portrait' : 'landscape';
    if (body.gap !== undefined) w.gap = Math.max(0, Math.min(2, Number(body.gap) || 0));
    if (body.cells && typeof body.cells === 'object') {
      w.cells = {};
      for (const [did, pos] of Object.entries(body.cells)) {
        if (Array.isArray(pos) && pos[0] < w.cols && pos[1] < w.rows) w.cells[did] = [+pos[0], +pos[1]];
      }
    }
    return done();
  }

  // ---- Screensaver ----
  if (kind === 'screensaver' && method === 'PUT') {
    const ss = state.screensaver;
    const MODES = ['cycle', 'bigclock', 'marquee', 'bounce', 'radar', 'starfield', 'rain', 'wave', 'photowall', 'bigphoto', 'fps', 'xmas', 'fireplace', 'flights', 'trains'];
    if (body.flights && typeof body.flights === 'object') {
      const f = body.flights, o = ss.flights || (ss.flights = {});
      if (Number.isFinite(+f.lat) && Math.abs(+f.lat) <= 90 && f.lat !== '') o.lat = +f.lat;
      if (Number.isFinite(+f.lon) && Math.abs(+f.lon) <= 180 && f.lon !== '') o.lon = +f.lon;
      if (f.label !== undefined) o.label = str(f.label, 40);
      if (f.rangeKm !== undefined) o.rangeKm = Math.max(5, Math.min(450, parseInt(f.rangeKm, 10) || 60));
      if (f.labels !== undefined) o.labels = !!f.labels;
    }
    if (body.trains && typeof body.trains === 'object') {
      const t = body.trains, o = ss.trains || (ss.trains = {});
      if (['network', 'inner', 'city', 'custom'].includes(t.view)) o.view = t.view;
      if (Number.isFinite(+t.lat) && t.lat !== '') o.lat = +t.lat;
      if (Number.isFinite(+t.lon) && t.lon !== '') o.lon = +t.lon;
      if (t.label !== undefined) o.label = str(t.label, 40);
      if (t.rangeKm !== undefined) o.rangeKm = Math.max(3, Math.min(150, parseInt(t.rangeKm, 10) || 20));
      if (t.stations !== undefined) o.stations = !!t.stations;
    }
    // Big picture: one chosen photo across the wall ('' = a random one from the album)
    if (body.photo !== undefined) ss.photo = body.photo && photoPath(body.photo) ? String(body.photo) : '';
    if (body.album !== undefined) ss.album = str(body.album, 80).replace(/[\\/]/g, '');
    if (body.photoInterval !== undefined) ss.photoInterval = Math.max(4, Math.min(600, parseInt(body.photoInterval, 10) || 12));
    if (MODES.includes(body.mode)) ss.mode = body.mode;
    if (body.text !== undefined) ss.text = str(body.text, 120);
    if (body.color !== undefined) ss.color = color(body.color);
    if (body.speed !== undefined) ss.speed = Math.max(0.2, Math.min(4, Number(body.speed) || 1));
    if (body.auto) {
      if (body.auto.enabled !== undefined) { ss.auto.enabled = !!body.auto.enabled; ss.lastEnd = now; }
      if (body.auto.every !== undefined) ss.auto.every = Math.max(1, Math.min(1440, parseInt(body.auto.every, 10) || 30));
      if (body.auto.duration !== undefined) ss.auto.duration = Math.max(10, Math.min(3600, parseInt(body.auto.duration, 10) || 60));
    }
    if (body.active !== undefined) {
      ss.active = !!body.active;
      if (ss.active) { ss.startedAt = now; ss.endAt = body.seconds ? now + Number(body.seconds) * 1000 : 0; }
      else { ss.endAt = 0; ss.lastEnd = now; }
    }
    return done();
  }

  // ---- Settings ----
  if (kind === 'settings' && method === 'PUT') {
    if (body.dailyRefresh !== undefined) state.settings.dailyRefresh = !!body.dailyRefresh;
    if (body.twitchClientId !== undefined) { state.settings.twitchClientId = str(body.twitchClientId, 100).trim(); twitch.token = ''; twitch.error = ''; setTimeout(pollTwitch, 500); }
    if (body.twitchSecret !== undefined && !/^•/.test(body.twitchSecret)) { state.settings.twitchSecret = str(body.twitchSecret, 100).trim(); twitch.token = ''; twitch.error = ''; setTimeout(pollTwitch, 500); }
    if (body.tfnswKey !== undefined && !/^•/.test(body.tfnswKey)) { state.settings.tfnswKey = str(body.tfnswKey, 400).trim(); trains.at = 0; trains.netTried = 0; trains.error = ''; }
    if (body.videosDir !== undefined) {
      const dir = String(body.videosDir || '').trim();
      if (dir) {
        let ok = false; try { ok = fs.statSync(dir).isDirectory(); } catch (e) { /* missing */ }
        if (!ok) return json(res, 400, { error: 'The server cannot see that folder: ' + dir });
      }
      state.settings.videosDir = dir;
      setTimeout(scanVideos, 0);
    }
    if (body.timezone && validTz(body.timezone) && body.timezone !== 'EPOCH') state.settings.timezone = body.timezone;
    if (body.schedule) {
      const s = state.settings.schedule;
      const hm = v => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
      if (body.schedule.enabled !== undefined) s.enabled = !!body.schedule.enabled;
      if (hm(body.schedule.sleepAt)) s.sleepAt = body.schedule.sleepAt;
      if (hm(body.schedule.wakeAt)) s.wakeAt = body.schedule.wakeAt;
    }
    return done();
  }

  json(res, 404, { error: 'Unknown endpoint' });
}

// Load saved state now that every helper above exists (migrations use cleanPanel)
loadState();

// ---------- Server ----------
async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const parts = p.split('/');

  try {
    if (p === '/') { res.writeHead(302, { Location: '/admin' }); return res.end(); }
    if (p === '/ping') { res.setHeader('Access-Control-Allow-Origin', '*'); return json(res, 200, { ok: true, version: VERSION, appVersion: APP_VERSION, startedAt: STARTED_AT, serverNow: Date.now() }); }
    if (p === '/admin' || p === '/admin/') return serveFile(res, 'admin.html');
    if (p === '/me' || p === '/me/') return serveFile(res, 'me.html');
    if (parts[1] === 'api' && parts[2] === 'me') {
      const u = currentUser(req);
      if (!u) return json(res, 401, { error: 'Sign in first' });
      return meApi(req, res, parts.slice(1), u);
    }
    let am;
    if ((am = p.match(/^\/avatar\/([A-Za-z0-9_]{1,25})$/))) return serveAvatar(res, am[1]);
    if (p === '/pogo-img') return servePogoImg(res, url.searchParams.get('u'));
    if ((am = p.match(/^\/sounds\/([^/]+)$/))) {
      const f = decodeURIComponent(am[1]);
      if (!soundFileOk(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': SOUND_EXT[path.extname(f).toLowerCase()], 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(path.join(SOUNDS_DIR, f)).pipe(res);
    }
    if (/^\/d\/[A-Za-z0-9_-]{1,40}\/?$/.test(p) || p === '/preview') return serveFile(res, 'display.html');
    if (p === '/digital.ttf') return serveFile(res, 'digital.ttf', true);
    if (p === '/warroom-ca.cer') {
      // The certificate iPads install to trust the hub's HTTPS address (see README)
      return fs.readFile(path.join(DATA_DIR, 'warroom-ca.cer'), (err, buf) => {
        if (err) { res.writeHead(404); return res.end('HTTPS is not set up. Run install-windows.ps1 -Https on the server.'); }
        res.writeHead(200, { 'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="warroom-ca.cer"' });
        res.end(buf);
      });
    }
    if (p === '/favicon.ico') return serveFile(res, 'favicon.ico', true);
    // Camera frames for the iPads: /cam/<id>.jpg?after=<server ms> waits (up to 5s) for a newer frame
    let cm;
    if ((cm = p.match(/^\/cam\/([\w-]+)\.jpg$/))) {
      const rt = camWatch(cm[1]);
      if (!rt) { res.writeHead(404); return res.end('No such camera'); }
      const after = Number(url.searchParams.get('after')) || 0;
      const reply = () => {
        if (res.writableEnded) return;
        if (!rt.frame) { res.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(rt.error || 'Starting camera…'); }
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': rt.frame.length, 'Cache-Control': 'no-store', 'X-Frame-At': String(rt.frameAt) });
        res.end(rt.frame);
      };
      if (rt.frame && rt.frameAt > after) return reply();
      const t = setTimeout(() => { rt.waiters = rt.waiters.filter(f => f !== wake); reply(); }, rt.frame ? 5000 : 8000);
      const wake = () => { clearTimeout(t); reply(); };
      rt.waiters.push(wake);
      return;
    }
    // Smooth video for RTSP cameras: /hls/<id>/index.m3u8 (starts the camera) and its segments
    if ((cm = p.match(/^\/hls\/([\w-]+)\/(index\.m3u8|seg\d+\.ts)$/))) {
      const rt = camWatch(cm[1]);
      if (!rt) { res.writeHead(404); return res.end(); }
      const file = path.join(hlsDir(cm[1]), cm[2]), isList = cm[2] === 'index.m3u8';
      const send = () => fs.readFile(file, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': isList ? 'application/vnd.apple.mpegurl' : 'video/mp2t', 'Cache-Control': isList ? 'no-cache' : 'max-age=60', 'Content-Length': buf.length });
        res.end(buf);
      });
      if (!isList || fs.existsSync(file)) return send();
      // The camera is just starting: wait (up to 15s) for the first segments
      const started = Date.now();
      const wait = setInterval(() => {
        if (fs.existsSync(file)) { clearInterval(wait); return send(); }
        if (Date.now() - started > 15000 || res.destroyed) { clearInterval(wait); if (!res.writableEnded) { res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(rt.error || 'Camera starting'); } }
        else rt.lastView = Date.now();
      }, 300);
      return;
    }
    if ((cm = p.match(/^\/cam\/([\w-]+)\/status$/))) {
      const rt = cams[cm[1]];
      return json(res, 200, rt ? { running: rt.running, error: rt.error, fps: rt.fps, frameAt: rt.frameAt } : { running: false });
    }
    if (p.startsWith('/video/')) {
      let rel; try { rel = decodeURIComponent(p.slice(7)); } catch (e) { rel = ''; }
      const abs = videoPath(rel);
      if (!abs) { res.writeHead(404); return res.end(); }
      return serveVideo(req, res, abs);
    }
    if (p.startsWith('/photo/')) {
      let rel; try { rel = decodeURIComponent(p.slice(7)); } catch (e) { rel = ''; }
      const abs = photoPath(rel);
      if (!abs) { res.writeHead(404); return res.end(); }
      return fs.stat(abs, (err, st) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': PHOTO_EXT[path.extname(abs).toLowerCase()], 'Content-Length': st.size, 'Cache-Control': 'public, max-age=604800' });
        fs.createReadStream(abs).pipe(res);
      });
    }
    if (/^\/[a-z]+\.(js|css|png|svg|ico)$/.test(p)) return serveFile(res, p.slice(1));

    if (p === '/events') {
      const q = url.searchParams;
      const preview = q.get('preview');
      const id = slug(q.get('id') || '');
      if (!preview && !id) { res.writeHead(400); return res.end('id required'); }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write('retry: 3000\n\n');
      res.write(':' + ' '.repeat(2048) + '\n\n'); // old Safari buffers small SSE responses
      req.socket.setKeepAlive(true, 10000);
      req.socket.setNoDelay(true);
      const client = { seq: ++clientSeq, id, preview, res };
      if (preview && q.get('saver')) {
        client.previewSaver = q.get('saver');
        client.previewCell = { col: +q.get('col') || 0, row: +q.get('row') || 0, id: 'p' + q.get('col') + q.get('row') };
        client.previewPhoto = q.get('photo') || '';
      }
      if (!preview) {
        const d = ensureDisplay(id);
        d.lastSeen = Date.now();
        d.info = { ua: String(req.headers['user-agent'] || '').slice(0, 200), ip: req.socket.remoteAddress,
          screen: String(q.get('screen') || '').slice(0, 20) };
        saveState();
      }
      clients.add(client);
      if (!preview) {
        const ua = String(req.headers['user-agent'] || ''), v = ua.match(/OS (\d+)[_.](\d+)(?:[_.](\d+))?/);
        const others = [...clients].filter(c => c !== client && !c.preview && c.id === id).length;
        console.log(`[ipad ${id}] connected` + (others ? ' (again)' : '') + ` from ${String(req.socket.remoteAddress || '').replace('::ffff:', '')}` +
          (v ? ` · iOS ${v[1]}.${v[2]}${v[3] ? '.' + v[3] : ''}` : ''));
      }
      if (!preview) displayBack(id);
      pushConfig(client);
      req.on('close', () => {
        clients.delete(client);
        if (!preview && ![...clients].some(c => !c.preview && c.id === id)) { console.log(`[ipad ${id}] disconnected`); displayGone(id); }
        if (!preview) { const d = byId(state.displays, id); if (d) { d.lastSeen = Date.now(); saveState(); } }
      });
      return;
    }

    if (parts[1] === 'api') return await api(req, res, parts);

    res.writeHead(404); res.end('Not found');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: String(e.message || e) });
  }
}
const server = http.createServer(handler);
server.keepAliveTimeout = 65000;
server.requestTimeout = 0; // SSE connections stay open indefinitely

// Optional HTTPS listener (needed only for Twitch, which refuses to play on http pages).
// The Windows installer's -Https switch creates data\https.pfx and the CA file iPads trust.
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '8443', 10);
const PFX = path.join(DATA_DIR, 'https.pfx');
let httpsInfo = null;
if (fs.existsSync(PFX)) {
  try {
    const secure = require('https').createServer({ pfx: fs.readFileSync(PFX), passphrase: process.env.HTTPS_PASSPHRASE || 'warroom' }, handler);
    secure.keepAliveTimeout = 65000; secure.requestTimeout = 0;
    secure.listen(HTTPS_PORT, HOST, () => console.log(`  https:    https://<this-machine>:${HTTPS_PORT}/d/1 (for Twitch)`));
    let names = [];
    try { names = fs.readFileSync(path.join(DATA_DIR, 'https-names.txt'), 'utf8').split(/\r?\n/).map(x => x.trim()).filter(Boolean); } catch (e) { /* older certificate */ }
    httpsInfo = { port: HTTPS_PORT, names };
    if (names.some(n => /\.sslip\.io$/.test(n))) console.log(`  twitch:   https://${names.find(n => /\.sslip\.io$/.test(n))}:${HTTPS_PORT}/d/1`);
  } catch (e) {
    console.log('[https] could not start:', e.message);
    if (/unsupported|mac verify|pkcs12/i.test(e.message)) console.log('[https] the certificate file is in an old format: delete data\\https.pfx and run install-windows.ps1 -Https again');
  }
}

server.listen(PORT, HOST, () => {
  console.log(`War Room Hub v${VERSION} on http://${HOST}:${PORT}`);
  console.log(`  admin:    http://<this-machine>:${PORT}/admin`);
  console.log(`  displays: http://<this-machine>:${PORT}/d/1 ... /d/6`);
  console.log(`  photos:   ${PHOTOS_DIR}`);
  console.log(`  videos:   ${videosDir()}`);
  if (ADMIN_PIN) console.log('  admin PIN is set');
});

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  clearTimeout(saveTimer);
  try { writeStateNow(); } catch (e) { /* ignore */ }
  process.exit(0);
});
