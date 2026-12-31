/* War Room display — runs on each wall iPad.
 *
 * Deliberately plain ES5 (no arrow functions, let/const, template
 * strings, padStart, fetch...) so it works on old iPads stuck on
 * iOS 9/10/12 Safari.
 *
 * Resilience:
 *  - Clocks, countdowns and screensavers are computed locally, so they
 *    keep running through any network or server outage.
 *  - Heartbeat every 15s; if nothing arrives for 40s the page reconnects,
 *    backing off up to 30s between tries, forever.
 *  - The page only reloads itself after confirming the server answers
 *    /ping, so it can never get stuck on a Safari error page.
 */
(function () {
  'use strict';

  // ---------- Identity ----------
  var path = location.pathname;
  var m = path.match(/^\/d\/([A-Za-z0-9_-]+)/);
  var DISPLAY_ID = m ? m[1] : null;
  function qparam(k) { var r = location.search.match(new RegExp('[?&]' + k + '=([^&]+)')); return r ? decodeURIComponent(r[1]) : null; }
  var PREVIEW = path === '/preview' ? (qparam('layout') || '-') : null;
  // Admin's live thumbnail of a display: polls instead of holding a connection, never makes sound
  var MIRROR = path === '/preview' && qparam('mirror') ? qparam('mirror') : null;
  if (MIRROR) PREVIEW = null;
  var SILENT = !!(MIRROR || PREVIEW); // admin previews never make a sound

  var COLORS = {
    red:    { lit: '#ff3b30', glow: 'rgba(255,59,48,0.55)',  ghost: 'rgba(255,59,48,0.07)',  bg: 'rgba(255,59,48,0.04)',  rgb: '255,59,48' },
    green:  { lit: '#3dff8a', glow: 'rgba(61,255,138,0.5)',  ghost: 'rgba(61,255,138,0.07)', bg: 'rgba(61,255,138,0.04)', rgb: '61,255,138' },
    amber:  { lit: '#ffb000', glow: 'rgba(255,176,0,0.5)',   ghost: 'rgba(255,176,0,0.07)',  bg: 'rgba(255,176,0,0.04)',  rgb: '255,176,0' },
    blue:   { lit: '#4fc3ff', glow: 'rgba(79,195,255,0.5)',  ghost: 'rgba(79,195,255,0.07)', bg: 'rgba(79,195,255,0.04)', rgb: '79,195,255' },
    white:  { lit: '#e6edf5', glow: 'rgba(207,216,227,0.45)',ghost: 'rgba(207,216,227,0.07)',bg: 'rgba(207,216,227,0.03)',rgb: '230,237,245' },
    orange: { lit: '#ff9d2e', glow: 'rgba(255,157,46,0.5)',  ghost: 'rgba(255,157,46,0.07)', bg: 'rgba(255,157,46,0.04)', rgb: '255,157,46' },
    purple: { lit: '#b48cff', glow: 'rgba(180,140,255,0.5)', ghost: 'rgba(180,140,255,0.07)',bg: 'rgba(180,140,255,0.04)',rgb: '180,140,255' }
  };
  var PALETTE = ['red', 'green', 'amber', 'blue', 'purple', 'orange', 'white'];
  var DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  var DAYS_LONG = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  var MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  var MONTHS_LONG = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];

  // ---------- State ----------
  var cfg = null, bootVersion = null, serverOffset = 0, haveOffset = false;
  var serverTz = {}, panels = [], pageLoadedAt = Date.now();
  var board = document.getElementById('board');
  var body = document.body;

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function now() { return Date.now() + serverOffset; }
  function hasClass(el, c) { return (' ' + el.className + ' ').indexOf(' ' + c + ' ') >= 0; }
  function addClass(el, c) { if (!hasClass(el, c)) el.className += ' ' + c; }
  function removeClass(el, c) { el.className = (' ' + el.className + ' ').replace(' ' + c + ' ', ' ').replace(/^\s+|\s+$/g, ''); }
  function toggleClass(el, c, on) { if (on) addClass(el, c); else removeClass(el, c); }
  function each(arr, fn) { for (var i = 0; i < arr.length; i++) fn(arr[i], i); }
  function $(id) { return document.getElementById(id); }
  function setTxt(el, t) { el.innerHTML = ''; el.appendChild(document.createTextNode(t)); }
  function colorOf(name) { return COLORS[name] || COLORS.red; }
  function homeTz() { return (cfg && cfg.defaultTz) || 'UTC'; }

  // ---------- Timezones ----------
  var canIntl = false;
  try {
    canIntl = !!(window.Intl && Intl.DateTimeFormat && Intl.DateTimeFormat.prototype.formatToParts &&
      new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/London' }).formatToParts);
  } catch (e) { canIntl = false; }
  var tzCache = {};
  function tzOffset(tz, t) {
    if (!tz || tz === 'EPOCH') return 0;
    var minute = Math.floor(t / 60000);
    var c = tzCache[tz];
    if (c && c.minute === minute) return c.off;
    var off = null;
    if (canIntl) {
      try {
        var parts = {};
        var ps = new Intl.DateTimeFormat('en-US', {
          timeZone: tz, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit'
        }).formatToParts(new Date(t));
        for (var i = 0; i < ps.length; i++) parts[ps[i].type] = ps[i].value;
        var asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, (+parts.hour) % 24, +parts.minute, +parts.second);
        off = Math.round((asUTC - Math.floor(t / 1000) * 1000) / 60000);
      } catch (e) { off = null; }
    }
    if (off === null) off = serverTz[tz] || 0;
    tzCache[tz] = { minute: minute, off: off };
    return off;
  }
  function zoned(tz, t) { return new Date(t + tzOffset(tz, t) * 60000); } // read with getUTC*()
  function partsOf(d) { return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }; }
  function parseLocal(s) {
    var r = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
    return r ? { y: +r[1], mo: +r[2] - 1, d: +r[3], h: +(r[4] || 0), mi: +(r[5] || 0), s: 0 } : null;
  }
  function daysInMonth(y, mo) { return new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); }
  // Calendar difference a -> b (a earlier): years, months, days + leftover seconds
  function ymdDiff(a, b) {
    var y = b.y - a.y, mo = b.mo - a.mo, d = b.d - a.d;
    var rem = (b.h * 3600 + b.mi * 60 + b.s) - (a.h * 3600 + a.mi * 60 + a.s);
    if (rem < 0) { rem += 86400; d--; }
    if (d < 0) { mo--; d += daysInMonth(b.y, b.mo - 1); }
    if (mo < 0) { y--; mo += 12; }
    return { y: y, m: mo, d: d, rem: rem };
  }
  // Date line used by clocks: none | day | date | daydate | full | numeric (dd/mm/yyyy) | iso
  function fmtDate(d, f) {
    var day = d.getUTCDay(), dd = d.getUTCDate(), mo = d.getUTCMonth(), y = d.getUTCFullYear();
    switch (f) {
      case 'day': return DAYS_LONG[day];
      case 'date': return dd + ' ' + MONTHS[mo];
      case 'daydate': return DAYS[day] + ' ' + dd + ' ' + MONTHS[mo];
      case 'full': return DAYS_LONG[day] + ' ' + dd + ' ' + MONTHS_LONG[mo] + ' ' + y;
      case 'numeric': return pad2(dd) + '/' + pad2(mo + 1) + '/' + y;
      case 'iso': return y + '-' + pad2(mo + 1) + '-' + pad2(dd);
      default: return '';
    }
  }
  function hms(sec) { sec = Math.max(0, Math.floor(sec)); return pad2(Math.floor(sec / 3600)) + ':' + pad2(Math.floor(sec % 3600 / 60)) + ':' + pad2(sec % 60); }

  // ---------- Sounds ----------
  // Each sound is synthesised into a small WAV in memory and played through an
  // <audio> element, not Web Audio: iOS silences Web Audio whenever the iPad is
  // in silent mode, but still plays audio/video elements. iOS also needs one tap
  // on the screen after each page load before any sound may play; the tap
  // "unlocks" this element, and we report the state to the admin.
  var SR = 22050, soundUnlocked = false, soundState = 'locked', soundVolume = 80, soundMuted = false;
  var sndEl = document.createElement('audio');
  sndEl.setAttribute('preload', 'auto');
  var URLAPI = window.URL || window.webkitURL;
  function tone(list, f, start, dur, type, vol, f2) { list.push({ f: f, s: start, d: dur, type: type || 'sine', v: vol || 0.3, f2: f2 }); }
  var SOUNDS = {
    chime: function (c) { each([523.25, 659.25, 783.99, 1046.5], function (f, i) { tone(c, f, i * 0.14, 0.6, 'sine', 0.4); }); },
    beep: function (c) { for (var i = 0; i < 3; i++) tone(c, 880, i * 0.22, 0.13, 'square', 0.2); },
    bell: function (c) {
      each([0, 0.9], function (dt) { tone(c, 880, dt, 1.6, 'sine', 0.35); tone(c, 1760, dt, 0.9, 'sine', 0.14); tone(c, 2640, dt, 0.5, 'sine', 0.07); });
    },
    siren: function (c) { for (var i = 0; i < 2; i++) { tone(c, 600, i, 0.5, 'triangle', 0.4, 1300); tone(c, 1300, i + 0.5, 0.5, 'triangle', 0.4, 600); } },
    klaxon: function (c) { for (var i = 0; i < 3; i++) { tone(c, 220, i * 0.55, 0.4, 'sawtooth', 0.25); tone(c, 277, i * 0.55, 0.4, 'square', 0.14); } },
    pips: function (c) { for (var i = 0; i < 5; i++) tone(c, 1000, i, 0.1, 'sine', 0.4); tone(c, 1000, 5, 0.5, 'sine', 0.4); },
    arcade: function (c) { each([523, 659, 784, 1047, 1319, 1568, 2093], function (f, i) { tone(c, f, i * 0.06, 0.09, 'square', 0.18); }); },
    whoop: function (c) { for (var i = 0; i < 2; i++) { tone(c, 380, i * 1.1, 0.75, 'sawtooth', 0.22, 1150); tone(c, 760, i * 1.1, 0.75, 'square', 0.08, 2300); } },
    silence: function (c) { tone(c, 1, 0, 0.05, 'sine', 0.0001); }
  };
  var samplesCache = {}, urlCache = {};
  function synth(name) {
    if (samplesCache[name]) return samplesCache[name];
    var notes = [], end = 0;
    SOUNDS[name](notes);
    each(notes, function (n) { end = Math.max(end, n.s + n.d); });
    var out = new Float32Array(Math.ceil((end + 0.05) * SR));
    each(notes, function (n) {
      var s0 = Math.floor(n.s * SR), len = Math.floor(n.d * SR), phase = 0, decay = Math.log(0.0001 / n.v);
      for (var i = 0; i < len && s0 + i < out.length; i++) {
        var t = i / SR, f = n.f2 ? n.f + (n.f2 - n.f) * t / n.d : n.f;
        phase += f / SR; var fr = phase - Math.floor(phase), w;
        if (n.type === 'square') w = fr < 0.5 ? 1 : -1;
        else if (n.type === 'sawtooth') w = 2 * fr - 1;
        else if (n.type === 'triangle') w = 1 - 4 * Math.abs(fr - 0.5);
        else w = Math.sin(2 * Math.PI * fr);
        var env = t < 0.015 ? n.v * t / 0.015 : n.v * Math.exp(decay * (t - 0.015) / Math.max(0.001, n.d - 0.015));
        out[s0 + i] += w * env;
      }
    });
    // Normalise so every sound is loud: the volume setting then scales from full
    var peak = 0;
    for (var k = 0; k < out.length; k++) peak = Math.max(peak, Math.abs(out[k]));
    if (peak > 0.001 && name !== 'silence') for (var m = 0; m < out.length; m++) out[m] *= 0.95 / peak;
    samplesCache[name] = out;
    return out;
  }
  function wavUrl(name, vol) {
    var key = name + '@' + vol;
    if (urlCache[key]) return urlCache[key];
    var smp = synth(name), gain = Math.pow(vol / 100, 1.5), n = smp.length;
    var buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
    function str(o, s) { for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, SR, true);
    v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
    for (var i = 0; i < n; i++) { var x = Math.max(-1, Math.min(1, smp[i] * gain)); v.setInt16(44 + i * 2, x * 32767, true); }
    var url;
    try { url = URLAPI.createObjectURL(new Blob([buf], { type: 'audio/wav' })); }
    catch (e) { // very old Safari: fall back to a data: URL
      var bin = '', bytes = new Uint8Array(buf);
      for (var j = 0; j < bytes.length; j++) bin += String.fromCharCode(bytes[j]);
      url = 'data:audio/wav;base64,' + btoa(bin);
    }
    urlCache[key] = url;
    return url;
  }
  function setSoundState(s) {
    if (s === soundState && reportedSound) return;
    soundState = s; reportedSound = true;
    soundUnlocked = s === 'ready';
    // also tells the admin which version of this page the iPad is running
    if (DISPLAY_ID && !MIRROR) xhr('POST', '/api/public/status/' + encodeURIComponent(DISPLAY_ID) + '?sound=' + s + '&v=' + encodeURIComponent((cfg && cfg.appVersion) || ''), function () {}, function () {});
  }
  var reportedSound = false;
  function tryPlay(el, ok, fail) {
    try {
      var p = el.play();
      if (p && p.then) p.then(ok, fail); else ok(); // old iOS: play() returns nothing
    } catch (e) { fail(); }
  }
  // Called inside a tap: plays silence so iOS lets this element make sound later
  function unlockSound() {
    sndEl.src = wavUrl('silence', 100);
    tryPlay(sndEl, function () { setSoundState('ready'); }, function () { setSoundState('locked'); });
  }
  function playSound(name) {
    if (!name || name === 'none' || soundMuted || SILENT) return;
    var file = String(name).indexOf('file:') === 0;
    if (!file && !SOUNDS[name]) return;
    sndEl.src = file ? '/sounds/' + encodeURIComponent(name.slice(5)) : wavUrl(name, soundVolume); // uploaded sounds play as they are
    tryPlay(sndEl, function () { setSoundState('ready'); }, function () { setSoundState('locked'); });
  }
  function audioReady() { return soundUnlocked; }
  function getAudio() { unlockSound(); } // kept for older call sites (tap handlers)

  // ---------- Alerts (full-screen flash + sound) ----------
  // Server alerts: alarms, timers hitting zero, ones you send from the admin.
  // Local alerts: countdowns reaching zero, spawn flashes on this iPad.
  var localAlerts = [], dismissed = {}, alertShown = null, lastAlertSound = 0;
  function localAlert(a) {
    a.id = 'local-' + Math.random();
    a.until = now() + (a.seconds || 15) * 1000;
    a.local = true;
    localAlerts.push(a);
    updateAlert();
  }
  function activeAlert() {
    var t = now(), list = [];
    each(localAlerts, function (a) { if (a.until > t && !dismissed[a.id]) list.push(a); });
    if (cfg && cfg.alerts) each(cfg.alerts, function (a) { if (a.until > t && !dismissed[a.id]) list.push(a); });
    list.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    return list[0] || null;
  }
  function updateAlert() {
    var a = activeAlert(), el = $('alert');
    if (!a) {
      if (alertShown) { removeClass(body, 'alerting'); alertShown = null; }
      return;
    }
    if (!alertShown || alertShown.id !== a.id) {
      alertShown = a;
      var c = colorOf(a.color);
      setTxt($('alert-title'), a.title || '');
      setTxt($('alert-sub'), a.sub || '');
      $('alert-title').style.color = c.lit;
      $('alert-title').style.textShadow = '0 0 20px ' + c.glow + ', 0 0 50px ' + c.glow;
      // Solid black overlay; only the tint layer and the text flash
      $('alert-tint').style.backgroundColor = 'rgba(' + c.rgb + ',0.3)';
      toggleClass(el, 'flash', a.flash !== false);
      var img = $('alert-img');
      if (a.image) { img.src = a.image; addClass(el, 'has-img'); } else { img.removeAttribute('src'); removeClass(el, 'has-img'); }
      addClass(body, 'alerting');
      lastAlertSound = 0;
      fitAlert();
    }
    // Repeat the sound every few seconds while the alert is up
    var t = Date.now();
    var quiet = (a.soundUntil && now() > a.soundUntil) || (a.soundOnce && lastAlertSound); // sound stops after its time (or after one play) but the alert stays
    if (a.sound && a.sound !== 'none' && !quiet && t - lastAlertSound > (a.sound === 'pips' ? 7000 : 3000)) { lastAlertSound = t; playSound(a.sound); }
    if (a.ringingSince) { var mins = Math.floor((now() - a.ringingSince) / 60000); setTxt($('alert-sub'), (a.sub || '') + (mins >= 1 ? '  \u00B7  ' + mins + ' MIN AGO' : '')); }
  }
  function fitAlert() {
    var w = window.innerWidth, h = window.innerHeight;
    var title = $('alert-title');
    title.style.fontSize = '100px';
    var tw = title.offsetWidth || 1;
    title.style.fontSize = Math.max(20, Math.min(100 * (w * 0.9) / tw, h * 0.35)) + 'px';
    $('alert-sub').style.fontSize = Math.max(14, Math.min(w * 0.05, h * 0.08)) + 'px';
    if (alertShown && alertShown.image) {
      var side = Math.min(w * 0.3, h * 0.32), img = $('alert-img');
      img.style.width = img.style.height = side + 'px';
      title.style.fontSize = Math.min(parseFloat(title.style.fontSize), h * 0.2) + 'px';
      $('alert-sub').style.fontSize = Math.max(12, Math.min(w * 0.032, h * 0.05)) + 'px';
    }
  }
  function dismissCurrentAlert() {
    var a = alertShown; if (!a) return;
    dismissed[a.id] = true;
    if (!a.local) xhr('POST', '/api/public/alerts/' + encodeURIComponent(a.id), function () {}, function () {});
    updateAlert();
  }

  // ---------- Red / yellow alert across the whole wall ----------
  var raShown = null, raLastSound = 0, raSounds = 0;
  function updateRedAlert() {
    var ra = cfg && cfg.redAlert, el = $('redalert');
    if (!ra) { if (raShown) { removeClass(body, 'redalert'); raShown = null; } return; }
    var key = ra.level + '|' + ra.since + '|' + ra.text;
    if (raShown !== key) {
      raShown = key; raSounds = 0; raLastSound = 0;
      el.className = ra.level === 'yellow' ? 'yellow' : '';
      el.querySelector('.ra-title').innerHTML = ra.level === 'yellow' ? 'YELLOW ALERT' : 'RED ALERT';
      setTxt(el.querySelector('.ra-sub'), ra.text || '');
      // every iPad pulses in step (from the shared server clock); each row a beat later so the light rolls down the wall
      var row = cfg.wall ? cfg.wall.row : 0, delay = -(((now() - row * 150) % 2000) / 1000) + 's';
      each(el.querySelectorAll('.ra-glow, .ra-bar, .ra-side, .ra-title'), function (x) { x.style.webkitAnimationDelay = delay; x.style.animationDelay = delay; });
      addClass(body, 'redalert');
      fitRedAlert();
    }
    setTxt(el.querySelector('.ra-time'), hms((now() - ra.since) / 1000));
    var t = Date.now(), maxPlays = ra.sound === 'repeat' ? 1e9 : ra.sound === 'once' ? 3 : 0;
    if (raSounds < maxPlays && t - raLastSound > 2600) { raLastSound = t; raSounds++; playSound(ra.level === 'yellow' ? 'beep' : 'whoop'); }
  }
  function fitRedAlert() {
    var el = $('redalert'), w = window.innerWidth, h = window.innerHeight, title = el.querySelector('.ra-title');
    title.style.fontSize = '100px';
    var tw = title.offsetWidth || 1;
    title.style.fontSize = Math.max(24, Math.min(100 * (w * 0.84) / tw, h * 0.3)) + 'px';
    var small = Math.max(11, Math.min(w * 0.032, h * 0.05)) + 'px';
    each(el.querySelectorAll('.ra-kicker, .ra-sub, .ra-time'), function (x) { x.style.fontSize = small; });
  }

  // ---------- Panels ----------
  function layoutMode(layout) {
    var n = layout.panels.length;
    var landscape = window.innerWidth > window.innerHeight;
    var d = layout.direction || 'auto';
    if (d === 'grid') return n > 2 ? 'grid' : (landscape ? 'row' : 'column');
    if (d !== 'auto') return d;
    if (n >= 4) return 'grid';
    var sideBySide = true;
    each(layout.panels, function (p) { if (p.type !== 'timer' && p.type !== 'spawn' && p.type !== 'analog') sideBySide = false; });
    return landscape && sideBySide && n > 1 ? 'row' : 'column';
  }

  // Each panel type: build(o) creates DOM, render(o, t) updates and returns
  // true if the size of the content changed, fit(o) sizes it to the panel.
  var TYPES = {};

  // --- The classic LED readout used by most panel types ---
  // ---------- Clock names: bigger, coloured, tagged ----------
  var LABEL_EXTRA = { pink: '#ff6ad5', cyan: '#2ff3e0', yellow: '#ffe84a', lime: '#b6ff3a' };
  var LABEL_SCALE = { normal: 1, large: 1.6, huge: 2.3, giant: 3.2 };
  function labelHex(o) {
    var c = o.cfg.labelColor || 'dim';
    if (c === 'dim') return null;
    if (c === 'match') return o.col.lit;
    if (COLORS[c]) return COLORS[c].lit;
    return LABEL_EXTRA[c] || null;
  }
  function styleLabel(o) {
    var el = o.label, hex = labelHex(o), st = o.cfg.labelStyle || 'plain';
    if (!el) return;
    el.style.color = hex || ''; el.style.textShadow = ''; el.style.background = ''; el.style.padding = ''; el.style.borderRadius = ''; el.style.fontWeight = '';
    o.el.style.boxShadow = '';
    var big = (o.cfg.labelSize || 'normal') !== 'normal';
    if (big) el.style.fontWeight = '800';
    if (st === 'glow') el.style.textShadow = '0 0 10px ' + (hex || '#ffffff') + ', 0 0 24px ' + (hex || '#ffffff');
    if (st === 'tag') { el.style.background = hex || 'rgba(255,255,255,0.85)'; el.style.color = '#05070a'; el.style.padding = '0.18em 0.5em 0.18em 0.85em'; el.style.borderRadius = '0.3em'; el.style.fontWeight = '800'; }
    if (st === 'bar') o.el.style.boxShadow = 'inset 0 ' + Math.max(6, Math.round(o.el.clientHeight * 0.035)) + 'px 0 ' + (hex || o.col.lit);
    toggleClass(el, 'lbl-tag', st === 'tag');
  }
  function labelScale(o) { return LABEL_SCALE[o.cfg.labelSize] || 1; }

  function buildDigits(o) {
    var inner = '<div class="digits"><div class="ghost"></div><div class="lit"></div></div>' +
      '<div class="label"></div><div class="sub"></div><div class="sub2"></div>';
    var side = o.cfg.miniWx === 'left' || o.cfg.miniWx === 'right' ? o.cfg.miniWx : '';
    if (side) {
      addClass(o.el, 'mwx-row'); if (side === 'right') addClass(o.el, 'mwx-right');
      o.el.innerHTML = '<div class="mwx"><div class="mwx-icon"></div><div class="mwx-temp"></div><div class="mwx-cond"></div><div class="mwx-hilo"></div></div><div class="dstack">' + inner + '</div>';
      o.stack = o.el.querySelector('.dstack'); o.mwx = o.el.querySelector('.mwx');
    } else o.el.innerHTML = inner;
    o.digits = o.el.querySelector('.digits');
    o.ghost = o.el.querySelector('.ghost');
    o.lit = o.el.querySelector('.lit');
    o.label = o.el.querySelector('.label');
    o.sub = o.el.querySelector('.sub');
    o.sub2 = o.el.querySelector('.sub2');
    o.ghost.style.color = o.col.ghost;
    o.lit.style.color = o.col.lit;
    o.lit.style.textShadow = '0 0 12px ' + o.col.glow + ', 0 0 28px ' + o.col.glow;
    styleLabel(o);
  }
  function setText(o, key, el, txt) {
    if (o[key] === txt) return false;
    o[key] = txt;
    setTxt(el, txt);
    return true;
  }
  function ghostFor(txt) { return txt.replace(/[0-9]/g, '8'); }
  function showDigits(o, txt, label, sub, sub2, ghost) {
    var g = setText(o, 'ghostText', o.ghost, ghost != null ? ghost : ghostFor(txt));
    setText(o, 'litText', o.lit, txt);
    var l = setText(o, 'labelText', o.label, label || '');
    setText(o, 'subText', o.sub, sub || '');
    var s2 = setText(o, 'sub2Text', o.sub2, sub2 || '');
    return g || l || s2;
  }
  function fitDigits(o) {
    if (o.mwx) fitMiniWx(o);
    var host = o.stack || o.el, pw = host.clientWidth, ph = host.clientHeight;
    if (!pw || !ph) return;
    var lines = (o.labelText ? 1 : 0) + (o.subText ? 0.7 : 0) + (o.sub2Text ? 0.7 : 0);
    var ls = labelScale(o), labelSize = Math.max(10, Math.min(pw * 0.055, ph * 0.075, 44)) * ls;
    labelSize = Math.min(labelSize, ph * 0.2);
    o.label.style.fontSize = labelSize + 'px';
    if (o.cfg.labelStyle === 'bar') styleLabel(o);
    o.sub.style.fontSize = (labelSize * (o.cfg.dateLarge ? 1.05 : 0.62)) + 'px';
    toggleClass(o.sub, 'big', !!o.cfg.dateLarge);
    o.sub2.style.fontSize = (labelSize * 0.62) + 'px';
    o.label.style.display = o.labelText ? '' : 'none';
    each([o.label, o.sub, o.sub2], function (el) {
      if (el.scrollWidth > pw * 0.94) el.style.fontSize = (parseFloat(el.style.fontSize) * pw * 0.94 / el.scrollWidth) + 'px';
    });
    var probe = 100;
    o.digits.style.fontSize = probe + 'px';
    var ref = o.ghost.style.display === 'none' ? o.lit : o.ghost;
    var w = ref.offsetWidth, h = ref.offsetHeight;
    if (!w || !h) return;
    var availW = pw * 0.9;
    var availH = ph * (lines ? 0.66 : 0.8) - lines * labelSize * (ls > 1 ? 1.6 : 2) - (o.subText ? (labelSize / ls) * 0.7 : 0);
    var scale = Math.min(availW / w, Math.max(availH, ph * 0.2) / h);
    o.digits.style.fontSize = Math.max(8, Math.floor(probe * scale)) + 'px';
  }
  function digitType(render) { return { build: buildDigits, render: render, fit: fitDigits }; }

  // --- Clock ---
  var lastChime = {};
  TYPES.clock = digitType(function (o, t) {
    var p = o.cfg;
    if (p.tz === 'EPOCH') return showDigits(o, String(Math.floor(t / 1000)), p.label, '');
    var d = zoned(p.tz, t);
    var h = d.getUTCHours(), mi = d.getUTCMinutes(), s = d.getUTCSeconds();
    var hs = p.hour12 ? (function (x) { return x < 10 ? ' ' + x : '' + x; })(h % 12 || 12) : pad2(h);
    var txt = hs + ':' + pad2(mi) + (p.showSeconds !== false ? ':' + pad2(s) : '');
    var bits = [];
    if (p.hour12) bits.push(h < 12 ? 'AM' : 'PM');
    var df = fmtDate(d, p.dateFormat || (p.showDay ? 'daydate' : 'none'));
    if (df) bits.push(df);
    // Hourly chime; the pips start at :59:55 so the long pip lands on the hour
    if (p.chime && p.chime !== 'none') {
      var key = p.tz + d.getUTCHours();
      if (p.chime === 'pips' ? (mi === 59 && s === 55) : (mi === 0 && s === 0)) {
        if (!lastChime[key] || Date.now() - lastChime[key] > 10000) { lastChime[key] = Date.now(); playSound(p.chime); }
      }
    }
    var wxChanged = o.mwx ? updateMiniWx(o) : false; // true makes the panel refit
    return showDigits(o, txt, p.label, bits.join('  \u00B7  '), '', txt.replace(/[0-9 ]/g, '8')) || wxChanged;
  });
  // Mini weather beside a clock: icon, temperature, today's high / low
  function updateMiniWx(o) {
    var p = o.cfg, w = cfg.weather && p.wkey && cfg.weather[p.wkey];
    var sig = w ? JSON.stringify([w.tempC != null ? w.tempC : w.temp, w.code, w.isDay, w.days && w.days[0], w.text]) + p.wxUnits : 'none';
    if (sig === o.mwxSig) return false;
    o.mwxSig = sig;
    var q = function (c) { return o.mwx.querySelector('.mwx-' + c); }, u = p.wxUnits || 'C';
    if (!w) { q('icon').innerHTML = ''; setTxt(q('temp'), '--\u00B0'); setTxt(q('cond'), ''); setTxt(q('hilo'), ''); return true; }
    var kind = wxKind(w.code, w.isDay), accent = WX_COLOR[kind], tC = w.tempC != null ? w.tempC : w.temp, today = w.days && w.days[0];
    q('icon').innerHTML = wxSvg(kind, accent);
    setTxt(q('temp'), toUnit(tC, u) + '\u00B0' + u);
    q('temp').style.color = accent; q('temp').style.textShadow = '0 0 10px ' + accent;
    setTxt(q('cond'), p.wxCond ? w.text : '');
    q('hilo').innerHTML = p.wxHiLo !== false && today ? '<span class="hi">' + toUnit(today.hi, u) + '\u00B0</span> <span class="lo">' + toUnit(today.lo, u) + '\u00B0</span>' : '';
    return true;
  }
  function fitMiniWx(o) {
    var ph = o.el.clientHeight, pw = o.el.clientWidth;
    var w = Math.min(pw * 0.24, ph * 0.9);
    o.mwx.style.width = w + 'px';
    o.mwx.style.fontSize = Math.max(8, Math.min(w * 0.14, ph * 0.09)) + 'px';
    var ic = o.mwx.querySelector('.mwx-icon');
    ic.style.width = ic.style.height = Math.min(w * 0.72, ph * 0.42) + 'px';
    // shrink until the temperature fits the column and everything fits the height
    var temp = o.mwx.querySelector('.mwx-temp'), fs = parseFloat(o.mwx.style.fontSize);
    for (var k = 0; k < 8; k++) {
      var used = 0; each(o.mwx.children, function (ch) { used += ch.offsetHeight; });
      var tooWide = temp.scrollWidth > w * 0.94, tooTall = used > ph * 0.92;
      if (!tooWide && !tooTall) break;
      fs *= 0.88; o.mwx.style.fontSize = fs + 'px';
      if (tooTall) { var isz = parseFloat(ic.style.width) * 0.85; ic.style.width = ic.style.height = isz + 'px'; }
    }
  }

  // --- Shared game timer ---
  TYPES.timer = digitType(function (o, t) {
    var tm = cfg.timers && cfg.timers[o.cfg.timerId];
    if (!tm) return showDigits(o, '--:--', 'NO TIMER', '', '', '88:88');
    var elapsed = tm.accumulated + (tm.running ? t - tm.startedAt : 0);
    var txt, status = '', urgent = false, done = false;
    if (tm.mode === 'stopwatch') {
      txt = fmtDuration(Math.floor(Math.max(0, elapsed) / 1000), false);
    } else {
      var remainingMs = tm.duration * 1000 - elapsed;
      var remaining = Math.ceil(remainingMs / 1000);
      txt = fmtDuration(remaining, tm.duration >= 3600);
      done = remainingMs <= 0;
      urgent = tm.running && !done && remaining <= tm.urgentAt;
    }
    if (!tm.running) status = elapsed === 0 ? 'READY' : (done ? 'TIME' : 'PAUSED');
    else if (done) status = 'TIME';
    toggleClass(o.el, 'urgent', urgent);
    toggleClass(o.el, 'done', done);
    return showDigits(o, txt, tm.name, status);
  });
  function fmtDuration(totalSec, forceHours) {
    var s = Math.max(0, totalSec);
    var h = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
    if (h > 0 || forceHours) return h + ':' + pad2(mm) + ':' + pad2(ss);
    return pad2(mm) + ':' + pad2(ss);
  }

  // ---------- Hazard-style countdown (a timer panel with style: hazard) ----------
  var hzPanels = [];
  TYPES.hazard = {
    build: function (o) {
      addClass(o.el, 'hz');
      var segs = '';
      for (var i = 0; i < 24; i++) segs += '<i></i>';
      o.el.innerHTML = '<div class="hz-frame"><div class="hz-stripe"></div><div class="hz-head"><span class="hz-name"></span><span class="hz-state"></span></div>' +
        '<div class="hz-main"><div class="hz-digits"><span class="hz-ghost"></span><span class="hz-lit"></span></div></div>' +
        '<div class="hz-bar">' + segs + '</div><div class="hz-stripe"></div></div>';
      o.hzName = o.el.querySelector('.hz-name'); o.hzState = o.el.querySelector('.hz-state');
      o.hzGhost = o.el.querySelector('.hz-ghost'); o.hzLit = o.el.querySelector('.hz-lit');
      o.hzSegs = o.el.querySelectorAll('.hz-bar i'); o.hzDigits = o.el.querySelector('.hz-digits');
      hzPanels.push(o); hzLoop();
    },
    render: function (o, t) {
      var tm = cfg.timers && cfg.timers[o.cfg.timerId];
      if (!tm) { o.hzLit.innerHTML = '--:--<span class="hz-cs">:--</span>'; setTxt(o.hzName, 'NO TIMER'); return false; }
      var elapsed = tm.accumulated + (tm.running ? t - tm.startedAt : 0), ms, done = false, urgent = false, frac = 1;
      if (tm.mode === 'stopwatch') ms = Math.max(0, elapsed);
      else {
        ms = Math.max(0, tm.duration * 1000 - elapsed); done = ms <= 0;
        urgent = tm.running && !done && ms <= tm.urgentAt * 1000;
        frac = tm.duration ? ms / (tm.duration * 1000) : 0;
      }
      var cs = Math.floor(ms / 10) % 100, s = Math.floor(ms / 1000), h = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
      var main = (h > 0 ? h + ':' + pad2(mm) : pad2(mm)) + ':' + pad2(ss), ghost = (h > 0 ? '8:88' : '88') + ':88';
      var html = main + '<span class="hz-cs">:' + pad2(cs) + '</span>';
      if (o.hzHtml !== html) { o.hzLit.innerHTML = html; o.hzHtml = html; }
      if (o.hzGhostT !== ghost) { o.hzGhost.innerHTML = ghost + '<span class="hz-cs">:88</span>'; o.hzGhostT = ghost; o.hzFitted = false; }
      setTxt(o.hzName, (tm.name || 'TIMER').toUpperCase());
      setTxt(o.hzState, !tm.running ? (elapsed === 0 ? 'STANDBY' : done ? 'LIMIT' : 'HOLD') : done ? 'LIMIT' : urgent ? 'WARNING' : tm.mode === 'stopwatch' ? 'RUNNING' : 'ACTIVE');
      toggleClass(o.el, 'urgent', urgent); toggleClass(o.el, 'done', done);
      var lit = Math.ceil(frac * o.hzSegs.length);
      if (o.hzLitSegs !== lit) { o.hzLitSegs = lit; for (var i = 0; i < o.hzSegs.length; i++) o.hzSegs[i].className = i < lit ? '' : 'off'; }
      return !o.hzFitted;
    },
    fit: function (o) {
      var main = o.el.querySelector('.hz-main'), w = main.clientWidth, h = main.clientHeight;
      if (!w || !h) return;
      o.hzDigits.style.fontSize = '100px';
      var dw = o.hzDigits.offsetWidth || 1;
      o.hzDigits.style.fontSize = Math.max(20, Math.min(100 * w * 0.92 / dw, h * 0.92)) + 'px';
      var head = Math.max(10, Math.min(o.el.clientWidth * 0.035, o.el.clientHeight * 0.06));
      o.el.querySelector('.hz-head').style.fontSize = head + 'px';
      o.hzFitted = true;
    }
  };
  // Hundredths need more than the normal 10 updates a second
  var hzRunning = false;
  function hzLoop() {
    if (hzRunning) return;
    hzRunning = true;
    var last = 0;
    (function frame() {
      hzPanels = hzPanels.filter(function (o) { return o.el.parentNode; });
      if (!hzPanels.length) { hzRunning = false; return; }
      raf(frame);
      var t = Date.now();
      if (t - last < 40) return;
      last = t;
      var n = now();
      each(hzPanels, function (o) { try { if (o.type.render(o, n)) o.type.fit(o); } catch (e) { /* keep going */ } });
    })();
  }

  // --- Repeating spawn (fires at fixed minutes each hour) ---
  TYPES.spawn = digitType(function (o, t) {
    var p = o.cfg;
    var d = zoned(p.tz || homeTz(), t);
    var into = d.getUTCMinutes() * 60 + d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
    var best = Infinity;
    each(p.marks, function (mk) { var diff = mk * 60 - into; if (diff <= 0) diff += 3600; if (diff < best) best = diff; });
    if (o.prev != null && best > o.prev + 5) {
      if (p.flash) localAlert({ title: p.label, sub: 'SPAWNED', color: p.color, sound: p.sound, seconds: 6 });
      else playSound(p.sound);
    }
    o.prev = best;
    var remaining = Math.ceil(best);
    toggleClass(o.el, 'urgent', remaining <= p.urgentAt);
    return showDigits(o, fmtDuration(remaining, false), p.label, cadenceText(p.marks), '', '88:88');
  });
  function cadenceText(marks) {
    var ms = marks.slice().sort(function (a, b) { return a - b; });
    if (ms.length > 1) {
      var step = ms[1] - ms[0], even = true;
      for (var i = 1; i < ms.length; i++) if (ms[i] - ms[i - 1] !== step) even = false;
      if (even && step * ms.length === 60) return 'EVERY ' + step + ' MIN';
    }
    var out = [];
    each(ms, function (x) { out.push(':' + pad2(x)); });
    return 'AT ' + out.join(' ');
  }

  // --- Countdown to a date (days / weeks / years) ---
  TYPES.countdown = digitType(function (o, t) {
    var p = o.cfg;
    if (!p.targetMs) return showDigits(o, '--', p.label, 'NO DATE');
    var tz = p.tz || homeTz();
    var ms = p.targetMs - t;
    if (o.prev != null && o.prev > 0 && ms <= 0 && (p.flash || p.sound !== 'none')) {
      if (p.flash) localAlert({ title: p.label, sub: 'NOW', color: p.color, sound: p.sound, seconds: 60 });
      else playSound(p.sound);
    }
    o.prev = ms;
    var reached = ms <= 0;
    toggleClass(o.el, 'done', reached && ms > -60000);
    var sec = Math.max(0, Math.ceil(ms / 1000));
    var days = Math.floor(sec / 86400), rest = sec % 86400;
    var tp = parseLocal(p.target);
    var when = p.whenText || (tp ? DAYS[new Date(Date.UTC(tp.y, tp.mo, tp.d)).getUTCDay()] + ' ' + pad2(tp.d) + ' ' + MONTHS[tp.mo] + ' ' + tp.y + (tp.h || tp.mi ? ' ' + pad2(tp.h) + ':' + pad2(tp.mi) : '') : '');
    var txt, sub = when;
    if (p.format === 'days') { txt = String(days); sub = (days === 1 ? 'DAY' : 'DAYS') + '  +  ' + hms(rest); }
    else if (p.format === 'weeks') { txt = Math.floor(days / 7) + 'w ' + (days % 7) + 'd'; sub = hms(rest) + '  \u00B7  ' + when; }
    else if (p.format === 'hours') { txt = Math.floor(sec / 3600) + ':' + pad2(Math.floor(sec % 3600 / 60)) + ':' + pad2(sec % 60); }
    else if (p.format === 'ymd') {
      var nowP = partsOf(zoned(tz, t));
      var dd = reached ? { y: 0, m: 0, d: 0, rem: 0 } : ymdDiff(nowP, tp);
      txt = (dd.y ? dd.y + 'y ' : '') + (dd.y || dd.m ? dd.m + 'm ' : '') + dd.d + 'd';
      sub = hms(dd.rem) + '  \u00B7  ' + when;
    } else { txt = days > 0 ? days + 'd ' + hms(rest) : hms(rest); }
    return showDigits(o, txt, p.label, reached ? 'REACHED  \u00B7  ' + when : sub, p.localText ? '= ' + p.localText : '');
  });

  // --- Age / time since a date ---
  TYPES.age = digitType(function (o, t) {
    var p = o.cfg;
    var bp = parseLocal(p.birth);
    if (!p.birthMs || !bp) return showDigits(o, '--', p.label, 'NO DATE');
    var tz = p.tz || homeTz();
    var nowP = partsOf(zoned(tz, t));
    var ms = Math.max(0, t - p.birthMs);
    var txt, sub = '';
    // Next birthday
    var ny = nowP.y, bday = Date.UTC(ny, bp.mo, bp.d), today = Date.UTC(nowP.y, nowP.mo, nowP.d);
    if (bday < today) bday = Date.UTC(ny + 1, bp.mo, bp.d);
    var until = Math.round((bday - today) / 86400000);
    var bdText = until === 0 ? 'HAPPY BIRTHDAY!' : 'NEXT BIRTHDAY IN ' + until + (until === 1 ? ' DAY' : ' DAYS');
    if (p.format === 'years') { txt = (ms / (365.2425 * 86400000)).toFixed(8); sub = 'YEARS  \u00B7  ' + bdText; }
    else if (p.format === 'days') { txt = String(Math.floor(ms / 86400000)); sub = 'DAYS  \u00B7  ' + bdText; }
    else if (p.format === 'seconds') { txt = String(Math.floor(ms / 1000)); sub = 'SECONDS'; }
    else {
      var dd = ymdDiff(bp, nowP);
      txt = dd.y + 'y ' + dd.m + 'm ' + dd.d + 'd';
      sub = bdText;
    }
    return showDigits(o, txt, p.label, sub);
  });

  // --- Alarm clock (big clock + next alarm) ---
  TYPES.alarm = digitType(function (o, t) {
    var p = o.cfg;
    var d = zoned(homeTz(), t);
    var txt = pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + (p.showSeconds ? ':' + pad2(d.getUTCSeconds()) : '');
    var a = cfg.alarm || { text: '' };
    return showDigits(o, txt, a.text, fmtDate(d, p.dateFormat || 'daydate'));
  });

  // --- Message ---
  TYPES.message = {
    build: function (o) { buildDigits(o); o.ghost.style.display = 'none'; addClass(o.digits, 'msg'); if (o.cfg.blink) addClass(o.el, 'blink'); },
    render: function (o) { return showDigits(o, o.cfg.text || '', '', '', '', ''); },
    fit: fitDigits
  };

  // --- Pokémon GO events (LeekDuck): what's on now and coming up, grouped by day, paging if it doesn't fit ---
  var POGO_LABEL = { cday: 'COMMUNITY DAY', spot: 'SPOTLIGHT', raid: 'RAIDS', research: 'RESEARCH', event: 'EVENT', bonus: 'BONUS', rocket: 'ROCKET', gbl: 'GO BATTLE', season: 'SEASON' };
  function esc(x) { return String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function pogoClock(ms, h12) {
    var d = zoned(homeTz(), ms), h = d.getUTCHours(), m = d.getUTCMinutes();
    if (!h12) return pad2(h) + ':' + pad2(m);
    return (h % 12 || 12) + (m ? ':' + pad2(m) : '') + (h < 12 ? 'AM' : 'PM');
  }
  function pogoDayKey(ms) { var d = zoned(homeTz(), ms); return d.getUTCFullYear() * 400 + d.getUTCMonth() * 32 + d.getUTCDate(); }
  function pogoDayName(ms, t) {
    var k = pogoDayKey(ms), today = pogoDayKey(t), d = zoned(homeTz(), ms);
    if (k === today) return 'TODAY';
    if (k === pogoDayKey(t + 86400000)) return 'TOMORROW';
    return DAYS_LONG[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
  }
  function pogoSpan(ms) {
    var s = Math.max(0, Math.floor(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m + 'm' : m + 'm';
  }
  function pogoWhen(ev, t, h12) {
    if (ev.s <= t) return '<b class="po-on">ON NOW</b> · ends ' + (ev.e - t < 86400000 ? pogoClock(ev.e, h12) + ' (' + pogoSpan(ev.e - t) + ')' : 'in ' + pogoSpan(ev.e - t));
    var sameDay = pogoDayKey(ev.s) === pogoDayKey(ev.e - 60000), dE = zoned(homeTz(), ev.e);
    var txt = pogoClock(ev.s, h12) + ' – ' + (sameDay ? pogoClock(ev.e, h12) : DAYS[dE.getUTCDay()] + ' ' + pogoClock(ev.e, h12));
    if (ev.s - t < 48 * 3600000) txt += ' · <b>in ' + pogoSpan(ev.s - t) + '</b>';
    return txt;
  }
  // --- Star Wars: Droid Tycoon (Fortnite): world missions, events, bonuses, blueprints ---
  function dyDur(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + ':' + pad2(m) + ':' + pad2(s % 60);
    return pad2(m) + ':' + pad2(s % 60);
  }
  function dyWhen(ms, t, h12) {
    var dd = zoned(homeTz(), ms), today = zoned(homeTz(), t), tomorrow = zoned(homeTz(), t + 86400000);
    var same = function (a, b) { return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate(); };
    var day = same(dd, today) ? 'TODAY' : same(dd, tomorrow) ? 'TOMORROW' : DAYS[dd.getUTCDay()] + ' ' + dd.getUTCDate() + ' ' + MONTHS[dd.getUTCMonth()];
    return day + ' ' + pogoClock(ms, h12);
  }
  // the next repeat inside a running event (a crate drop, a dance, a ball drop), or 0
  function dyTickAt(ev, t) {
    if (!ev.every || t < ev.s || t >= ev.e) return 0;
    var first = ev.s + (ev.offset || 0), k = Math.max(0, Math.ceil((t - first) / ev.every)), at = first + k * ev.every;
    return at < ev.e ? at : 0;
  }
  function dyTickText(ev, t) {
    var at = dyTickAt(ev, t);
    var same = !ev.lbl || String(ev.lbl).toLowerCase() === String(ev.n).toLowerCase();
    return at ? (same ? 'NEXT DROP' : esc(ev.lbl).toUpperCase()) + ' IN <b>' + dyDur(at - t) + '</b>' : '';
  }
  function dySet(el, html) { if (el && el.innerHTML !== html) el.innerHTML = html; }
  TYPES.droid = {
    build: function (o) {
      var p = o.cfg;
      o.el.innerHTML = '<div class="dy"><div class="dy-in"><div class="dy-title"></div>' +
        (p.showMission ? '<div class="dy-box dy-mission"><div class="dy-lbl"></div><div class="dy-big"></div><div class="dy-sub"></div></div>' : '') +
        (p.showEvent ? '<div class="dy-box dy-event"><div class="dy-lbl">GLOBAL EVENT</div><div class="dy-ename"></div><div class="dy-etime"></div></div>' : '') +
        (p.showBonuses ? '<div class="dy-bonus"></div>' : '') +
        (p.showMinis ? '<div class="dy-minis"></div>' : '') +
        (p.showBlueprints ? '<div class="dy-bp"></div>' : '') + '</div></div>';
      var c = colorOf(p.color), title = o.el.querySelector('.dy-title');
      title.style.color = c.lit; setTxt(title, p.title || '');
      if (!p.title) title.style.display = 'none';
      o.dyQ = function (s) { return o.el.querySelector(s); };
      o.dyLive = null; o.dyWarned = 0; o.dyEvStarted = {}; o.dyTicks = {};
    },
    render: function (o, t) {
      var p = o.cfg, dt = p.dt;
      if (!dt) return false;
      var q = o.dyQ;
      // World mission: one clock for every server
      var start = dt.anchor + Math.floor((t - dt.anchor) / dt.every) * dt.every;
      var live = t < start + dt.len, next = live ? start : start + dt.every, end = next + dt.len;
      var mType = dt.mission && dt.mission.until >= end - 1000 ? dt.mission.type : '';
      if (p.showMission) {
        toggleClass(q('.dy-mission'), 'dy-live', live);
        toggleClass(q('.dy-mission'), 'dy-soon', !live && next - t <= 60000);
        dySet(q('.dy-mission .dy-lbl'), live ? 'WORLD MISSION \u00B7 ON NOW' : 'NEXT WORLD MISSION');
        dySet(q('.dy-mission .dy-big'), dyDur(live ? start + dt.len - t : next - t));
        dySet(q('.dy-mission .dy-sub'), live ? esc(mType ? mType.toUpperCase() : 'GO GO GO') + ' \u00B7 LEFT'
          : (mType ? esc(mType.toUpperCase()) + ' \u00B7 ' : '') + 'AT ' + pogoClock(next, p.hour12) + ' \u00B7 EVERY ' + Math.round(dt.every / 60000) + ' MIN');
      }
      // sounds (and a flash) for missions
      if (p.sounds) {
        if (o.dyLive === false && live) {
          if (p.flash) localAlert({ title: 'WORLD MISSION', sub: mType ? mType.toUpperCase() : 'STARTING NOW', color: p.color, sound: p.startSound, seconds: 8 });
          else playSound(p.startSound);
        }
        if (!live && p.warnSecs && next - t <= p.warnSecs * 1000 && o.dyWarned !== next && o.dyLive !== null) { o.dyWarned = next; playSound(p.warnSound); }
      }
      if (!live && next - t > (p.warnSecs || 0) * 1000) o.dyWarned = 0;
      o.dyLive = live;
      // Events
      var occ = dt.occ || [], mains = [], minis = [], bonus = [], i, ev;
      for (i = 0; i < occ.length; i++) {
        ev = occ[i];
        if (ev.e <= t) continue;
        var on = ev.s <= t;
        if (on) for (var b = 0; b < ev.bonus.length; b++) if (bonus.indexOf(ev.bonus[b]) < 0) bonus.push(ev.bonus[b]);
        (ev.main ? mains : minis).push(ev);
        // an event starting: sound (+ flash) once
        var key = ev.id + ':' + ev.s;
        var startSnd = ev.snd || p.eventSound, justStarted = false;
        if (on && t - ev.s < 15000 && !o.dyEvStarted[key]) {
          o.dyEvStarted[key] = 1; justStarted = true;
          if (p.sounds && o.dyLive !== null) {
            if (p.flash && ev.main) localAlert({ title: ev.n, sub: 'EVENT STARTED', color: p.color, sound: startSnd, seconds: 10 });
            else playSound(startSnd);
          }
        }
        if (on && ev.every) {   // a crate / dance / ball drop just happened?
          var nt = dyTickAt(ev, t), was = o.dyTicks[key];
          if (was && nt !== was && was <= t && t - was < 15000 && !justStarted && was !== ev.s && p.sounds && p.tickSounds !== false && ev.tick && ev.tick !== 'none') {
            if (p.tickFlash) localAlert({ title: ev.lbl || ev.n, sub: 'NOW', color: p.color, sound: ev.tick, seconds: 6 });
            else playSound(ev.tick);
          }
          o.dyTicks[key] = nt;
        }
      }
      if (p.showEvent) {
        var cur = null, upc = null;
        for (i = 0; i < mains.length; i++) { if (mains[i].s <= t && !cur) cur = mains[i]; if (mains[i].s > t && !upc) upc = mains[i]; }
        var show = cur || upc;
        toggleClass(q('.dy-event'), 'dy-live', !!cur);
        dySet(q('.dy-event .dy-lbl'), cur ? 'GLOBAL EVENT \u00B7 ON NOW' : 'NEXT GLOBAL EVENT');
        dySet(q('.dy-ename'), show ? esc(show.n) : 'NONE SCHEDULED');
        dySet(q('.dy-etime'), cur ? (dyTickText(cur, t) ? dyTickText(cur, t) + ' \u00B7 ' : '') + 'ENDS IN <b>' + dyDur(cur.e - t) + '</b>' + (upc ? ' \u00B7 NEXT: ' + esc(upc.n) + ' ' + dyWhen(upc.s, t, p.hour12) : '')
          : upc ? 'STARTS IN <b>' + dyDur(upc.s - t) + '</b> \u00B7 ' + dyWhen(upc.s, t, p.hour12) : 'ADD EVENTS IN THE ADMIN \u2192 DROID TYCOON');
      }
      if (p.showBonuses) {
        var bh = '';
        for (i = 0; i < bonus.length; i++) bh += '<span class="dy-chip">' + esc(bonus[i]) + '</span>';
        dySet(q('.dy-bonus'), bh ? '<span class="dy-chip-lbl">BONUSES</span>' + bh : '');
      }
      if (p.showMinis) {
        var mh = '', shown = 0;
        for (i = 0; i < minis.length && shown < 3; i++) {
          ev = minis[i];
          if (mh.indexOf('>' + esc(ev.n) + '<') >= 0) continue;   // the next run of each only
          shown++;
          mh += '<div class="dy-mini' + (ev.s <= t ? ' dy-on' : '') + '"><span class="dy-mname">' + esc(ev.n) + '</span><span class="dy-mtime">' +
            (ev.s <= t ? (dyTickText(ev, t) ? dyTickText(ev, t) + ' \u00B7 ' : 'ON NOW \u00B7 ') + dyDur(ev.e - t) + ' LEFT' : dyDur(ev.s - t) + ' \u00B7 ' + dyWhen(ev.s, t, p.hour12)) + '</span></div>';
        }
        dySet(q('.dy-minis'), mh);
      }
      if (!o.dyChecked || t - o.dyChecked > 2000) {   // re-fit when the contents grow or shrink
        o.dyChecked = t;
        var bx = o.el.querySelector('.dy');
        if (bx && o.dyFitKey !== o.el.clientWidth + 'x' + o.el.clientHeight + ':' + bx.innerHTML.length && (bx.firstChild.offsetHeight > o.el.clientHeight - 2 || Math.abs(bx.innerHTML.length - +(String(o.dyFitKey || '').split(':')[1] || 0)) > 40)) dyFit(o);
      }
      if (p.showBlueprints) {
        var into = (t / 1000) % 3600, bp = [['KYBER', [15]], ['MYTHIC', [55]], ['STELLAR', [5, 35]]], bh2 = '';
        for (i = 0; i < bp.length; i++) {
          var best = 1e9;
          for (var k = 0; k < bp[i][1].length; k++) { var diff = bp[i][1][k] * 60 - into; if (diff <= 0) diff += 3600; if (diff < best) best = diff; }
          bh2 += '<span class="dy-bpi"><span>' + bp[i][0] + '</span> ' + dyDur(best * 1000) + '</span>';
        }
        dySet(q('.dy-bp'), bh2);
      }
      return false;
    },
    fit: function (o) { dyFit(o); }
  };
  // start from a size that suits the panel, then shrink until everything fits (bonus chips can add lines)
  function dyFit(o) {
    var w = o.el.clientWidth, h = o.el.clientHeight, box = o.el.querySelector('.dy');
    if (!w || !h || !box) return;
    var size = Math.max(9, Math.min(w * 0.045, h * 0.05, 34));
    box.style.fontSize = size + 'px';
    var inner = box.firstChild;
    for (var n = 0; n < 14 && inner.offsetHeight > h - 2 && size > 7; n++) { size *= 0.92; box.style.fontSize = size + 'px'; }
    o.dyFitKey = w + 'x' + h + ':' + box.innerHTML.length;
  }

  TYPES.pogo = {
    build: function (o) {
      o.el.innerHTML = '<div class="po"><div class="po-head"><span class="po-title"></span><span class="po-page"></span></div><div class="po-list"></div></div>';
      o.pgList = o.el.querySelector('.po-list'); o.pgPage = 0; o.pgFlip = 0; o.pgSig = '';
      var c = colorOf(o.cfg.color); o.el.querySelector('.po-title').style.color = c.lit;
      setTxt(o.el.querySelector('.po-title'), o.cfg.title || '');
    },
    render: function (o, t) {
      var p = o.cfg, list = p.events || [];
      var sig = JSON.stringify([list.length, list.length && list[0].id, list.length && list[list.length - 1].id, pogoDayKey(t), p.pogoError]);
      var rebuilt = false;
      if (sig !== o.pgSig || !o.pgRows) {
        o.pgSig = sig; rebuilt = true;
        if (!list.length) { o.pgList.innerHTML = '<div class="po-empty">' + (p.pogoError ? (p.pogoError === 'loading' ? 'Loading events from LeekDuck…' : 'Could not load events: ' + p.pogoError) : 'No events in the next ' + p.days + ' days') + '</div>'; o.pgRows = []; return true; }
        var html = '', lastGroup = '';
        for (var i = 0; i < list.length; i++) {
          var ev = list[i], group = ev.s <= t ? 'ON NOW' : pogoDayName(ev.s, t);
          if (group !== lastGroup) { html += '<div class="po-day">' + group + '</div>'; lastGroup = group; }
          var pic = p.images ? (ev.pic || ev.img) : '';
          html += '<div class="po-row po-' + ev.c + '">' + (pic ? '<div class="po-pic' + (ev.pic ? ' mon' : '') + '" style="background-image:url(' + pic + ')"></div>' : '<div class="po-bar"></div>') +
            '<div class="po-txt"><div class="po-name">' + esc(ev.n) + '</div><div class="po-when" data-i="' + i + '"></div>' + (ev.d ? '<div class="po-detail">' + esc(ev.d) + '</div>' : '') + '</div>' +
            '<div class="po-tag">' + (POGO_LABEL[ev.c] || '') + '</div></div>';
        }
        o.pgList.innerHTML = html;
        o.pgRows = o.pgList.children; o.pgPaged = false;
      }
      // times tick every second
      var whens = o.pgList.querySelectorAll('.po-when');
      for (var k = 0; k < whens.length; k++) { var w = whens[k], e2 = list[+w.getAttribute('data-i')]; if (e2) { var h = pogoWhen(e2, t, p.hour12); if (w.innerHTML !== h) w.innerHTML = h; } }
      // work the pages out again whenever the space or the rows change (layouts can settle after the first draw)
      if (!o.pgChecked || t - o.pgChecked > 2000 || rebuilt) {
        o.pgChecked = t;
        var key = o.pgList.clientWidth + 'x' + o.pgList.clientHeight + ':' + (o.pgRows ? o.pgRows.length : 0) + ':' + o.el.querySelector('.po').style.fontSize;
        if (key !== o.pgKey) { o.pgKey = key; pogoPaginate(o); }
      }
      // page through if it doesn't all fit
      if (o.pgPages > 1 && t - o.pgFlip > p.pageSecs * 1000) { o.pgFlip = t; o.pgPage = (o.pgPage + 1) % o.pgPages; pogoShowPage(o); }
      return rebuilt;
    },
    fit: function (o) {
      var w = o.el.clientWidth, h = o.el.clientHeight;
      if (!w || !h) return;
      o.el.querySelector('.po').style.fontSize = Math.max(10, Math.min(w * 0.03, h * 0.042, 30)) + 'px';
      pogoPaginate(o);
    }
  };
  function pogoPaginate(o) {
    var rows = o.pgRows || [], avail = o.pgList.clientHeight, page = 0, used = 0, i;
    for (i = 0; i < rows.length; i++) rows[i].style.display = '';
    for (i = 0; i < rows.length; i++) {
      var r = rows[i], isDay = r.className === 'po-day';
      var span = function (j) { return rows[j + 1] ? rows[j + 1].offsetTop - rows[j].offsetTop : rows[j].offsetHeight; }; // includes any spacing
      var hgt = span(i), need = hgt + (isDay && rows[i + 1] ? span(i + 1) : 0); // keep a day heading with its first event
      if (used > 0 && used + need > avail) { page++; used = 0; }
      r.setAttribute('data-page', page); used += hgt;
    }
    o.pgPages = page + 1; if (o.pgPage >= o.pgPages) o.pgPage = 0;
    o.pgFlip = now(); // a full turn on each page, starting now
    pogoShowPage(o);
  }
  function pogoShowPage(o) {
    var rows = o.pgRows || [];
    for (var i = 0; i < rows.length; i++) rows[i].style.display = +rows[i].getAttribute('data-page') === o.pgPage ? '' : 'none';
    setTxt(o.el.querySelector('.po-page'), o.pgPages > 1 ? (o.pgPage + 1) + ' / ' + o.pgPages : '');
  }

  // --- Weather: big temperature with its unit, icon, conditions, high/low, forecast ---
  var WX_ICONS = {
    sun: '<circle cx="32" cy="32" r="11"/><g stroke-linecap="round"><path d="M32 6v8M32 50v8M6 32h8M50 32h8M13.6 13.6l5.7 5.7M44.7 44.7l5.7 5.7M13.6 50.4l5.7-5.7M44.7 19.3l5.7-5.7"/></g>',
    moon: '<path d="M40 10a22 22 0 1 0 14 30A18 18 0 0 1 40 10z"/>',
    cloud: '<path d="M20 46h26a10 10 0 0 0 0-20 14 14 0 0 0-27-2A11 11 0 0 0 20 46z"/>',
    partly: '<g><circle cx="22" cy="22" r="8"/><path stroke-linecap="round" d="M22 6v4M6 22h4M10.7 10.7l2.8 2.8M33.3 10.7l-2.8 2.8"/></g><path d="M24 50h22a9 9 0 0 0 0-18 12 12 0 0 0-23-2A10 10 0 0 0 24 50z"/>',
    rain: '<path d="M20 38h26a10 10 0 0 0 0-20 14 14 0 0 0-27-2A11 11 0 0 0 20 38z"/><path stroke-linecap="round" d="M22 46l-3 8M33 46l-3 8M44 46l-3 8"/>',
    storm: '<path d="M20 36h26a10 10 0 0 0 0-20 14 14 0 0 0-27-2A11 11 0 0 0 20 36z"/><path stroke-linejoin="round" d="M34 38l-8 12h8l-5 10"/>',
    snow: '<path d="M20 36h26a10 10 0 0 0 0-20 14 14 0 0 0-27-2A11 11 0 0 0 20 36z"/><g stroke-linecap="round"><path d="M22 44v8M18 48h8M40 44v8M36 48h8M31 52v6M28 55h6"/></g>',
    fog: '<path stroke-linecap="round" d="M10 24h44M14 34h36M10 44h44M18 54h28"/>'
  };
  function wxKind(code, isDay) {
    if (code === 0 || code === 1) return isDay === false ? 'moon' : 'sun';
    if (code === 2) return 'partly';
    if (code === 3) return 'cloud';
    if (code === 45 || code === 48) return 'fog';
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
    if (code >= 95) return 'storm';
    if (code >= 51) return 'rain';
    return 'cloud';
  }
  var WX_COLOR = { sun: '#ffc23d', moon: '#b9c8ff', partly: '#ffd27a', cloud: '#cfd8e3', fog: '#aab4c0', rain: '#4fc3ff', snow: '#eef6ff', storm: '#c39bff' };
  function wxSvg(kind, color) {
    return '<svg viewBox="0 0 64 64" fill="none" stroke="' + color + '" stroke-width="4">' + WX_ICONS[kind] + '</svg>';
  }
  function toUnit(c, u) { return Math.round(u === 'F' ? c * 9 / 5 + 32 : c); }
  TYPES.weather = {
    build: function (o) {
      o.el.innerHTML = '<div class="wx"><div class="wx-main"><div class="wx-icon"></div><div class="wx-temp"><div class="wx-numline"><span class="wx-num"></span><span class="wx-unit"></span></div><div class="wx-alt"></div></div></div>' +
        '<div class="wx-cond"></div><div class="wx-hilo"></div><div class="wx-det"></div><div class="wx-label"></div><div class="wx-fc"></div></div>';
      o.box = o.el.querySelector('.wx');
      o.q = function (c) { return o.el.querySelector('.wx-' + c); };
      o.label = o.q('label');
      o.label.style.fontSize = (2 * labelScale(o)) + 'em';
    },
    render: function (o) {
      var p = o.cfg, w = cfg.weather && cfg.weather[p.wkey];
      var sig = w ? JSON.stringify(w) + p.units : 'none';
      if (sig === o.sig) return false;
      o.sig = sig;
      var label = (p.label || '').toUpperCase();
      if (!w) {
        o.q('icon').innerHTML = ''; setTxt(o.q('num'), '--'); setTxt(o.q('unit'), ''); setTxt(o.q('alt'), '');
        setTxt(o.q('cond'), 'WAITING FOR WEATHER'); setTxt(o.q('hilo'), ''); setTxt(o.q('det'), ''); setTxt(o.q('label'), label); o.q('fc').innerHTML = '';
        return true;
      }
      var u1 = p.units.charAt(0), u2 = p.units.charAt(1) || '';
      var kind = wxKind(w.code, w.isDay);
      var accent = p.color === 'auto' ? WX_COLOR[kind] : colorOf(p.color).lit;
      var tC = w.tempC != null ? w.tempC : w.temp, fC = w.feelsC != null ? w.feelsC : w.feels;
      o.q('icon').innerHTML = wxSvg(kind, accent);
      var num = o.q('num');
      setTxt(num, String(toUnit(tC, u1)));
      num.style.color = accent; num.style.textShadow = '0 0 14px ' + accent + ', 0 0 34px ' + accent;
      setTxt(o.q('unit'), '°' + u1);
      o.q('unit').style.color = accent;
      setTxt(o.q('alt'), u2 ? toUnit(tC, u2) + '°' + u2 : '');
      setTxt(o.q('cond'), p.showCondition !== false ? w.text : '');
      var today = w.days && w.days[0];
      o.q('hilo').innerHTML = p.showHiLo !== false && today
        ? '<span class="hi">H ' + toUnit(today.hi, u1) + '°' + u1 + '</span><span class="lo">L ' + toUnit(today.lo, u1) + '°' + u1 + '</span>' +
          (today.rain != null && today.rain >= 10 ? '<span class="rn">RAIN ' + today.rain + '%</span>' : '')
        : '';
      var wind = u1 === 'F' ? Math.round(w.wind * 0.621) + ' MPH' : w.wind + ' KM/H';
      setTxt(o.q('det'), p.showDetails !== false ? 'FEELS ' + toUnit(fC, u1) + '°' + u1 + '   \u00B7   HUMIDITY ' + w.hum + '%   \u00B7   WIND ' + wind : '');
      setTxt(o.q('label'), label);
      o.col = { lit: accent }; styleLabel(o);
      var fc = '';
      if (p.showForecast !== false && w.days) {
        each(w.days.slice(1, 1 + (p.days || 3)), function (dd) {
          var k = wxKind(dd.code, true), dt = new Date(dd.date + 'T00:00:00Z');
          fc += '<div class="wx-day"><div class="wx-dn">' + DAYS[dt.getUTCDay()] + '</div><div class="wx-di">' + wxSvg(k, p.color === 'auto' ? WX_COLOR[k] : accent) + '</div>' +
            '<div class="wx-dt"><b>' + toUnit(dd.hi, u1) + '°</b> ' + toUnit(dd.lo, u1) + '°</div>' +
            '<div class="wx-dr">' + (dd.rain != null && dd.rain >= 20 ? dd.rain + '% RAIN' : '&nbsp;') + '</div></div>';
        });
      }
      o.q('fc').innerHTML = fc;
      o.q('fc').style.display = fc ? '' : 'none';
      return true;
    },
    fit: function (o) {
      // Measure at a reference size, then scale the whole block to fill the panel
      var pw = o.el.clientWidth, ph = o.el.clientHeight;
      if (!pw || !ph) return;
      o.box.style.fontSize = '10px';
      var w = o.box.offsetWidth, h = o.box.offsetHeight;
      if (!w || !h) return;
      o.box.style.fontSize = Math.max(5, Math.min(10 * pw * 0.92 / w, 10 * ph * 0.9 / h)) + 'px';
    }
  };

  // --- Analog clock (canvas) ---
  TYPES.analog = {
    build: function (o) {
      o.el.innerHTML = '<canvas class="analog"></canvas><div class="label"></div><div class="sub"></div>';
      o.canvas = o.el.querySelector('canvas'); o.label = o.el.querySelector('.label'); o.sub = o.el.querySelector('.sub');
      setTxt(o.label, o.cfg.label || ''); styleLabel(o);
    },
    render: function (o, t) {
      var p = o.cfg, d = zoned(p.tz, t);
      var key = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
      if (key === o.lastKey) return false;
      o.lastKey = key;
      var bits = [], df = fmtDate(d, p.dateFormat || 'day');
      if (df) bits.push(df);
      if (p.showDigital !== false) bits.push(pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()));
      var sub = bits.join('  \u00b7  ');
      if (o.subText !== sub) { o.subText = sub; setTxt(o.sub, sub); }
      drawAnalog(o, d);
      return false;
    },
    fit: function (o) {
      var pw = o.el.clientWidth, ph = o.el.clientHeight;
      var labelSize = Math.min(Math.max(10, Math.min(pw * 0.055, ph * 0.06, 40)) * labelScale(o), ph * 0.16);
      o.label.style.fontSize = labelSize + 'px';
      if (o.cfg.labelStyle === 'bar') styleLabel(o);
      o.sub.style.fontSize = labelSize * (o.cfg.dateLarge ? 1.05 : 0.62) + 'px';
      toggleClass(o.sub, 'big', !!o.cfg.dateLarge);
      var base = labelSize / labelScale(o); // room for the name at its chosen size, plus the date line
      var size = Math.floor(Math.min(pw * 0.88, ph * 0.86 - labelSize * 1.5 - base * (o.cfg.dateLarge ? 2.4 : 1.6)));
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (size < 10 || o.canvas.width === size * dpr) return;
      o.canvas.style.width = o.canvas.style.height = size + 'px';
      o.canvas.width = o.canvas.height = size * dpr; // resizing clears it...
      o.lastKey = null;
      TYPES.analog.render(o, now());                 // ...so redraw straight away
    }
  };
  function drawAnalog(o, d) {
    var c = o.canvas.getContext('2d'), S = o.canvas.width, r = S / 2, col = o.col;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, S, S);
    c.translate(r, r);
    c.lineCap = 'round';
    c.strokeStyle = col.ghost.replace('0.07', '0.25'); c.lineWidth = S * 0.006;
    c.beginPath(); c.arc(0, 0, r * 0.97, 0, Math.PI * 2); c.stroke();
    for (var i = 0; i < 60; i++) {
      var a = i * Math.PI / 30, big = i % 5 === 0;
      c.strokeStyle = big ? col.lit : 'rgba(' + col.rgb + ',0.3)';
      c.lineWidth = S * (big ? 0.018 : 0.006);
      c.beginPath(); c.moveTo(Math.sin(a) * r * (big ? 0.78 : 0.86), -Math.cos(a) * r * (big ? 0.78 : 0.86));
      c.lineTo(Math.sin(a) * r * 0.92, -Math.cos(a) * r * 0.92); c.stroke();
    }
    var h = d.getUTCHours() % 12, mi = d.getUTCMinutes(), s = d.getUTCSeconds();
    function hand(angle, len, width, style) {
      c.strokeStyle = style; c.lineWidth = width;
      c.beginPath(); c.moveTo(-Math.sin(angle) * len * 0.15, Math.cos(angle) * len * 0.15);
      c.lineTo(Math.sin(angle) * len, -Math.cos(angle) * len); c.stroke();
    }
    c.shadowColor = col.glow; c.shadowBlur = S * 0.03;
    hand((h + mi / 60) * Math.PI / 6, r * 0.5, S * 0.035, col.lit);
    hand((mi + s / 60) * Math.PI / 30, r * 0.74, S * 0.022, col.lit);
    if (o.cfg.showSeconds !== false) hand(s * Math.PI / 30, r * 0.82, S * 0.008, o.cfg.color === 'red' ? '#ffffff' : '#ff3b30');
    c.shadowBlur = 0;
    c.fillStyle = col.lit; c.beginPath(); c.arc(0, 0, S * 0.03, 0, Math.PI * 2); c.fill();
  }

  // --- Task list (tap an item on the iPad to tick it) ---
  TYPES.tasks = {
    build: function (o) {
      o.el.innerHTML = '<div class="tasks"><div class="t-head"><span class="t-title"></span><span class="t-count"></span></div><div class="t-list"></div></div>';
      o.title = o.el.querySelector('.t-title'); o.count = o.el.querySelector('.t-count'); o.list = o.el.querySelector('.t-list');
      o.title.style.color = o.col.lit; o.title.style.textShadow = '0 0 12px ' + o.col.glow;
    },
    render: function (o) {
      var l = cfg.lists && cfg.lists[o.cfg.listId];
      var sig = l ? JSON.stringify(l) : 'none';
      if (sig === o.sig) return false;
      o.sig = sig;
      if (!l) { setTxt(o.title, 'NO LIST'); o.list.innerHTML = ''; return true; }
      setTxt(o.title, l.name);
      var open = [], done = [];
      each(l.items, function (it) { (it.done ? done : open).push(it); });
      setTxt(o.count, open.length ? open.length + ' TO DO' : 'ALL DONE');
      var items = o.cfg.showDone ? open.concat(done) : open;
      o.list.innerHTML = '';
      each(items, function (it) {
        var row = document.createElement('div');
        row.className = 't-item' + (it.done ? ' done' : '');
        row.setAttribute('data-list', l.id); row.setAttribute('data-item', it.id);
        row.innerHTML = '<span class="t-box"></span><span class="t-text"></span>';
        row.firstChild.style.borderColor = o.col.lit;
        if (it.done) row.firstChild.style.backgroundColor = o.col.lit;
        setTxt(row.lastChild, it.text);
        o.list.appendChild(row);
      });
      if (!items.length) { var e = document.createElement('div'); e.className = 't-empty'; setTxt(e, 'NOTHING TO DO'); o.list.appendChild(e); }
      o.n = Math.max(items.length, 1);
      return true;
    },
    fit: function (o) {
      var pw = o.el.clientWidth, ph = o.el.clientHeight;
      var n = o.n || 1;
      var fs = Math.max(11, Math.min((ph * 0.8) / (n + 1.6) / 1.45, pw * 0.06, 60));
      o.el.querySelector('.tasks').style.fontSize = fs + 'px';
    }
  };

  // --- Today: day, date and month calendar ---
  TYPES.date = {
    build: function (o) {
      o.el.innerHTML = '<div class="dt"><div class="dt-dow"></div><div class="dt-date"></div><div class="dt-sub"></div><div class="dt-cal"></div></div>';
      o.dow = o.el.querySelector('.dt-dow'); o.date = o.el.querySelector('.dt-date'); o.dsub = o.el.querySelector('.dt-sub'); o.cal = o.el.querySelector('.dt-cal');
      o.dow.style.color = o.col.lit; o.dow.style.textShadow = '0 0 14px ' + o.col.glow + ', 0 0 30px ' + o.col.glow;
      if (!o.cfg.showCalendar) o.cal.style.display = 'none';
    },
    render: function (o, t) {
      var d = zoned(o.cfg.tz || homeTz(), t);
      var key = d.getUTCFullYear() + '-' + d.getUTCMonth() + '-' + d.getUTCDate();
      if (key === o.key) return false;
      o.key = key;
      var y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate();
      setTxt(o.dow, DAYS_LONG[d.getUTCDay()]);
      setTxt(o.date, day + ' ' + MONTHS_LONG[mo] + ' ' + y);
      var doy = Math.floor((Date.UTC(y, mo, day) - Date.UTC(y, 0, 1)) / 86400000) + 1;
      setTxt(o.dsub, 'WEEK ' + isoWeek(y, mo, day) + '  \u00B7  DAY ' + doy + ' OF ' + (daysInMonth(y, 1) === 29 ? 366 : 365));
      // Month grid, Monday first
      var first = (new Date(Date.UTC(y, mo, 1)).getUTCDay() + 6) % 7, dim = daysInMonth(y, mo);
      var html = '<table><tr>';
      each(['M', 'T', 'W', 'T', 'F', 'S', 'S'], function (x) { html += '<th>' + x + '</th>'; });
      html += '</tr><tr>';
      for (var i = 0; i < first; i++) html += '<td></td>';
      for (var dd = 1; dd <= dim; dd++) {
        if ((first + dd - 1) % 7 === 0 && dd > 1) html += '</tr><tr>';
        html += dd === day ? '<td class="today" style="background:' + o.col.lit + ';box-shadow:0 0 12px ' + o.col.glow + '">' + dd + '</td>' : '<td>' + dd + '</td>';
      }
      html += '</tr></table>';
      o.cal.innerHTML = html;
      return true;
    },
    fit: function (o) {
      var pw = o.el.clientWidth, ph = o.el.clientHeight, cal = o.cfg.showCalendar;
      o.dow.style.fontSize = Math.min(pw * 0.15, ph * (cal ? 0.15 : 0.32)) + 'px';
      o.date.style.fontSize = Math.min(pw * 0.05, ph * (cal ? 0.05 : 0.09)) + 'px';
      o.dsub.style.fontSize = Math.min(pw * 0.028, ph * 0.04) + 'px';
      o.cal.style.fontSize = Math.min(pw * 0.035, ph * 0.042) + 'px';
    }
  };
  function isoWeek(y, mo, d) {
    var dt = new Date(Date.UTC(y, mo, d)), wd = (dt.getUTCDay() + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - wd + 3);
    var firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
    return 1 + Math.round(((dt - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  }

  // --- Progress bars: day / week / month / year ---
  var SEGMENTS = 24;
  TYPES.progress = {
    build: function (o) {
      var html = '<div class="pg">';
      each(o.cfg.bars, function (b) {
        html += '<div class="pg-row"><div class="pg-label">' + b.toUpperCase() + '</div><div class="pg-bar">';
        for (var i = 0; i < SEGMENTS; i++) html += '<span></span>';
        html += '</div><div class="pg-pct"></div><div class="pg-sub"></div></div>';
      });
      o.el.innerHTML = html + '</div>';
      o.rows = o.el.querySelectorAll('.pg-row');
    },
    render: function (o, t) {
      var d = zoned(o.cfg.tz || homeTz(), t);
      var y = d.getUTCFullYear(), mo = d.getUTCMonth(), day = d.getUTCDate();
      var sod = d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
      var key = Math.floor(sod / 10) + '-' + day;
      if (key === o.key) return false;
      o.key = key;
      var wd = (d.getUTCDay() + 6) % 7, dim = daysInMonth(y, mo);
      var yearDays = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86400000;
      var doy = (Date.UTC(y, mo, day) - Date.UTC(y, 0, 1)) / 86400000;
      var vals = {
        day: [sod / 86400, pad2(Math.floor((86400 - sod) / 3600)) + 'H ' + pad2(Math.floor((86400 - sod) % 3600 / 60)) + 'M LEFT'],
        week: [(wd + sod / 86400) / 7, DAYS[d.getUTCDay()]],
        month: [(day - 1 + sod / 86400) / dim, MONTHS[mo] + ' ' + day + '/' + dim],
        year: [(doy + sod / 86400) / yearDays, y + '  \u00B7  ' + Math.ceil(yearDays - doy - sod / 86400) + ' DAYS LEFT']
      };
      var col = o.col;
      each(o.cfg.bars, function (b, i) {
        var v = vals[b][0], row = o.rows[i], segs = row.querySelectorAll('.pg-bar span');
        var lit = Math.round(v * SEGMENTS);
        for (var k = 0; k < SEGMENTS; k++) {
          segs[k].style.backgroundColor = k < lit ? col.lit : col.ghost.replace('0.07', '0.12');
          segs[k].style.boxShadow = k < lit ? '0 0 8px ' + col.glow : 'none';
        }
        var pct = row.querySelector('.pg-pct');
        setTxt(pct, Math.floor(v * 100) + '%');
        pct.style.color = col.lit;
        setTxt(row.querySelector('.pg-sub'), vals[b][1]);
      });
      return false;
    },
    fit: function (o) {
      var pw = o.el.clientWidth, ph = o.el.clientHeight;
      var rowH = ph * 0.85 / o.cfg.bars.length;
      o.el.querySelector('.pg').style.fontSize = Math.max(10, Math.min(rowH * 0.24, pw * 0.04)) + 'px';
    }
  };

  // --- Photo slideshow (pictures from the server's photos folder) ---
  // Two stacked layers crossfade. Background images (not <img>) so old
  // iOS can do cover/contain; the hidden layer is emptied after each fade
  // so an old iPad only ever holds two decoded photos in memory.
  TYPES.photos = {
    build: function (o) {
      o.el.innerHTML = '<div class="ph"><div class="ph-layer"></div><div class="ph-layer"></div><div class="ph-cap"></div><div class="ph-empty"></div></div>';
      o.layers = o.el.querySelectorAll('.ph-layer');
      o.cap = o.el.querySelector('.ph-cap');
      o.empty = o.el.querySelector('.ph-empty');
      each(o.layers, function (l) { l.style.backgroundSize = o.cfg.fit === 'contain' ? 'contain' : 'cover'; });
      o.front = 0; o.nextAt = 0; o.bag = []; o.pos = -1; o.loading = false;
    },
    render: function (o) {
      var list = o.cfg.photos || [];
      o.empty.style.display = list.length ? 'none' : 'block';
      if (!list.length) { setTxt(o.empty, o.cfg.album ? 'NO PHOTOS IN "' + o.cfg.album.toUpperCase() + '"' : 'NO PHOTOS YET'); return false; }
      var t = Date.now();
      if (t < o.nextAt || o.loading) return false;
      o.loading = true;
      var name = nextPhoto(o, list), img = new Image(), done = false;
      var finish = function (ok) {
        if (done) return; done = true; o.loading = false;
        if (!ok) { o.nextAt = Date.now() + 2000; return; } // skip broken files quickly
        var back = o.layers[1 - o.front], front = o.layers[o.front];
        back.style.backgroundImage = 'url("' + img.src + '")';
        back.style.opacity = '1'; front.style.opacity = '0';
        o.front = 1 - o.front;
        setTimeout(function () { if (front.style.opacity === '0') front.style.backgroundImage = 'none'; }, 1800);
        if (o.cfg.caption) setTxt(o.cap, name.replace(/^.*\//, '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
        o.cap.style.display = o.cfg.caption ? '' : 'none';
        o.nextAt = Date.now() + (o.cfg.interval || 20) * 1000;
      };
      img.onload = function () { finish(true); };
      img.onerror = function () { finish(false); };
      setTimeout(function () { finish(false); }, 30000);
      img.src = '/photo/' + name.split('/').map(encodeURIComponent).join('/');
      return false;
    },
    fit: function (o) {
      o.cap.style.fontSize = Math.max(11, Math.min(o.el.clientWidth * 0.025, 28)) + 'px';
      o.empty.style.fontSize = Math.max(12, Math.min(o.el.clientWidth * 0.03, 32)) + 'px';
    }
  };
  function nextPhoto(o, list) {
    if (o.cfg.order === 'name') { o.pos = (o.pos + 1) % list.length; return list[o.pos]; }
    // Shuffle bag: every photo once before any repeats
    if (!o.bag.length || o.bagLen !== list.length) {
      o.bag = []; o.bagLen = list.length;
      for (var i = 0; i < list.length; i++) o.bag.push(i);
      for (var j = o.bag.length - 1; j > 0; j--) { var k = Math.floor(Math.random() * (j + 1)), x = o.bag[j]; o.bag[j] = o.bag[k]; o.bag[k] = x; }
      if (o.bag.length > 1 && list[o.bag[o.bag.length - 1]] === o.last) o.bag.unshift(o.bag.pop());
    }
    o.last = list[o.bag.pop()];
    return o.last;
  }

  // --- Media: local videos, a folder playlist, YouTube, Twitch, or a stream URL ---
  // One <video> element is reused for the whole page: iOS only lets an element
  // play WITH sound after a tap has "unlocked" it, and that permission stays
  // with the element, so we never throw it away. Videos start muted (iOS allows
  // that without a tap) and are unmuted once the iPad has been tapped.
  var vidEl = document.createElement('video'), vidOwner = null, vidUnlocked = false, ytFrames = [];
  vidEl.setAttribute('playsinline', ''); vidEl.setAttribute('webkit-playsinline', ''); vidEl.setAttribute('preload', 'auto');
  vidEl.muted = true;
  vidEl.className = 'md-video';
  function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  function niceName(p) { return String(p).replace(/^.*\//, '').replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '); }
  function mediaWantsSound(o) { return o && !SILENT && !soundMuted && !o.cfg.muted; }
  function applyMediaSound() {
    if (vidOwner) {
      var want = mediaWantsSound(vidOwner);
      // Unmuting without an unlocked element makes iOS pause the video, so only
      // unmute once a tap has unlocked it.
      if (!want) vidEl.muted = true;
      else if (vidUnlocked) vidEl.muted = false;
      try { vidEl.volume = soundVolume / 100; } catch (e) { /* iOS: hardware volume only */ }
    }
    each(ytFrames, function (o) {
      var want = mediaWantsSound(o);
      ytCommand(o, want ? 'unMute' : 'mute');
      ytCommand(o, 'setVolume', [soundVolume]);
    });
  }
  function ytCommand(o, func, args) {
    try { o.frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: func, args: args || [] }), '*'); } catch (e) { /* not ready */ }
  }
  function mediaMsg(o, text) { setTxt(o.msg, text); o.msg.style.display = text ? '' : 'none'; }
  function startVideo(o) {
    var item = o.list[o.idx];
    if (!item) return mediaMsg(o, 'NOTHING TO PLAY');
    var src = o.cfg.source === 'url' ? item : '/video/' + encPath(item);
    mediaMsg(o, '');
    if (o.cfg.showTitle) { setTxt(o.title, o.cfg.source === 'url' ? '' : niceName(item)); o.title.style.display = ''; }
    if (vidEl.getAttribute('data-src') !== src) { vidEl.setAttribute('data-src', src); vidEl.src = src; }
    vidEl.loop = o.list.length === 1 && o.cfg.loop !== false;
    applyMediaSound();
    tryPlay(vidEl, function () {}, function () { vidEl.muted = true; tryPlay(vidEl, function () {}, function () {}); });
  }
  function nextVideo(o) {
    if (o.list.length < 2) return;
    if (o.cfg.shuffle) { var n; do { n = Math.floor(Math.random() * o.list.length); } while (n === o.idx); o.idx = n; }
    else o.idx = (o.idx + 1) % o.list.length;
    startVideo(o);
  }
  vidEl.addEventListener('ended', function () { if (vidOwner) { if (vidOwner.list.length > 1) nextVideo(vidOwner); else if (vidOwner.cfg.loop !== false) startVideo(vidOwner); } }, false);
  vidEl.addEventListener('error', function () {
    var o = vidOwner; if (!o || !vidEl.getAttribute('data-src')) return;
    mediaMsg(o, "CAN'T PLAY THIS ON THE IPAD - USE MP4 (H.264)");
    setTimeout(function () { if (vidOwner === o) nextVideo(o); }, 6000);
  }, false);
  // Pause while the screen is hidden (asleep or screensaver) so it isn't heard behind it
  function mediaVisibility() {
    var hidden = hasClass(body, 'sleeping') || hasClass(body, 'saving');
    if (vidOwner) { if (hidden) vidEl.pause(); else tryPlay(vidEl, function () {}, function () {}); }
    each(ytFrames, function (o) { ytCommand(o, hidden ? 'pauseVideo' : 'playVideo'); });
  }
  TYPES.media = {
    build: function (o) {
      var p = o.cfg;
      o.el.innerHTML = '<div class="md"><div class="md-slot"></div><div class="md-title"></div><div class="md-msg"></div></div>';
      o.slot = o.el.querySelector('.md-slot'); o.title = o.el.querySelector('.md-title'); o.msg = o.el.querySelector('.md-msg');
      o.title.style.display = 'none'; mediaMsg(o, '');
      var label = p.source === 'youtube' ? 'YOUTUBE' : p.source === 'twitch' ? 'TWITCH \u00B7 ' + (p.channel || '').toUpperCase()
        : p.source === 'folder' ? 'VIDEOS \u00B7 ' + (p.folder || 'ALL') : p.source === 'url' ? 'STREAM' : niceName(p.file || '');
      if (MIRROR) { // admin thumbnail: show what's playing, don't play it
        o.slot.innerHTML = p.source === 'youtube' && p.videoId ? '<img class="md-thumb" src="https://i.ytimg.com/vi/' + p.videoId + '/hqdefault.jpg">' : '';
        mediaMsg(o, '▶ ' + label);
        return;
      }
      if (p.source === 'youtube') {
        if (!p.videoId && !p.listId) return mediaMsg(o, 'PASTE A YOUTUBE LINK IN THE ADMIN');
        var q = 'autoplay=1&mute=1&playsinline=1&controls=0&rel=0&modestbranding=1&enablejsapi=1&origin=' + encodeURIComponent(location.protocol + '//' + location.host);
        var url = p.listId ? 'https://www.youtube.com/embed/videoseries?list=' + encodeURIComponent(p.listId) + '&loop=1&' + q
          : 'https://www.youtube.com/embed/' + p.videoId + '?' + q + (p.loop !== false ? '&loop=1&playlist=' + p.videoId : '');
        o.slot.innerHTML = '<iframe class="md-frame" allow="autoplay; encrypted-media" allowfullscreen src="' + url + '"></iframe>';
        o.frame = o.slot.firstChild;
        o.frame.onload = function () { setTimeout(applyMediaSound, 1500); };
        ytFrames.push(o);
        return;
      }
      if (p.source === 'twitch') {
        if (!p.channel) return mediaMsg(o, 'ENTER A TWITCH CHANNEL IN THE ADMIN');
        if (location.protocol !== 'https:') return mediaMsg(o, 'TWITCH ONLY PLAYS ON HTTPS - PRESS HTTPS ON THIS SCREEN IN THE ADMIN');
        if (!twitchHostOk(location.hostname)) { // Twitch refuses IP addresses and local names: move to this hub's sslip.io name if it can
          goHttpsName(true);
          return mediaMsg(o, 'TWITCH WON\u2019T PLAY ON THIS ADDRESS - MOVING THIS SCREEN TO THE HUB\u2019S HTTPS NAME\u2026');
        }
        o.twMuted = !mediaWantsSound(o) || !soundUnlocked;
        o.slot.innerHTML = '<iframe class="md-frame" allow="autoplay; fullscreen" allowfullscreen src="https://player.twitch.tv/?channel=' + encodeURIComponent(p.channel) +
          '&parent=' + encodeURIComponent(location.hostname) + '&autoplay=true&muted=' + o.twMuted + '"></iframe>';
        return;
      }
      // Local file, folder playlist, or stream URL -> the shared <video>
      if (vidOwner && vidOwner !== o) return mediaMsg(o, 'ONE VIDEO PER SCREEN');
      o.list = p.source === 'folder' ? (p.files || []).slice() : p.source === 'url' ? [p.url] : [p.file];
      if (!o.list.length || !o.list[0]) return mediaMsg(o, p.source === 'folder' ? 'NO VIDEOS IN THIS FOLDER' : 'NO VIDEO CHOSEN');
      o.idx = p.shuffle ? Math.floor(Math.random() * o.list.length) : 0;
      vidEl.style.objectFit = p.fit === 'contain' ? 'contain' : 'cover';
      o.slot.appendChild(vidEl);
      vidOwner = o;
      startVideo(o);
    },
    render: function () { return false; },
    fit: function (o) {
      var w = o.el.clientWidth;
      o.msg.style.fontSize = Math.max(11, Math.min(w * 0.03, 28)) + 'px';
      o.title.style.fontSize = Math.max(11, Math.min(w * 0.025, 24)) + 'px';
    }
  };

  // --- Camera (printer, UniFi Protect, RTSP...) ---
  // The server turns each camera into JPEG frames. We ask for "a frame newer
  // than the last one", so the picture updates as fast as the camera allows,
  // capped by the panel's fps. A fresh <img> per frame is swapped in once
  // loaded, so there's never a half-drawn picture.
  var buildGen = 0;
  TYPES.camera = {
    build: function (o) {
      var p = o.cfg;
      o.el.innerHTML = '<div class="cam"><div class="cam-slot"></div><div class="cam-label"></div><div class="cam-msg"></div></div>';
      o.slot = o.el.querySelector('.cam-slot'); o.label = o.el.querySelector('.cam-label'); o.msg = o.el.querySelector('.cam-msg');
      setTxt(o.label, p.cameraName || ''); o.label.style.display = p.showLabel !== false && p.cameraName ? '' : 'none';
      o.gen = buildGen; o.after = 0; o.fails = 0;
      if (!p.cameraId) { setTxt(o.msg, 'CHOOSE A CAMERA IN THE ADMIN'); return; }
      setTxt(o.msg, 'CONNECTING\u2026');
      // Smooth video (HLS) where the camera offers it and this browser plays HLS (iPads do)
      if (p.cameraVideo && !MIRROR && canHls()) camVideo(o); else camNext(o);
    },
    render: function () { return false; },
    fit: function (o) {
      var w = o.el.clientWidth;
      o.label.style.fontSize = Math.max(10, Math.min(w * 0.025, 22)) + 'px';
      o.msg.style.fontSize = Math.max(11, Math.min(w * 0.028, 26)) + 'px';
    }
  };
  function canHls() { try { return !!document.createElement('video').canPlayType('application/vnd.apple.mpegurl'); } catch (e) { return false; } }
  function camVideo(o) {
    var p = o.cfg, v = document.createElement('video'), lastT = -1, stuck = 0;
    v.setAttribute('playsinline', ''); v.setAttribute('webkit-playsinline', ''); v.setAttribute('autoplay', '');
    v.muted = true; v.className = 'cam-img'; v.style.objectFit = p.fit === 'contain' ? 'contain' : 'cover';
    var start = function () { v.src = '/hls/' + encodeURIComponent(p.cameraId) + '/index.m3u8?t=' + Date.now(); tryPlay(v, function () {}, function () {}); };
    v.addEventListener('playing', function () { o.msg.style.display = 'none'; }, false);
    v.addEventListener('error', function () {
      if (o.gen !== buildGen) return;
      xhr('GET', '/cam/' + encodeURIComponent(p.cameraId) + '/status', function (txt) {
        var st = {}; try { st = JSON.parse(txt); } catch (e) { /* ignore */ }
        setTxt(o.msg, (st.error || 'CAMERA VIDEO STOPPED \u2014 RECONNECTING').toUpperCase()); o.msg.style.display = '';
      }, function () {});
      setTimeout(function () { if (o.gen === buildGen) start(); }, 4000);
    }, false);
    o.slot.appendChild(v);
    start();
    // Watchdog: if the picture freezes for 12s (camera restarted, Wi-Fi blip), reconnect
    var dog = setInterval(function () {
      if (o.gen !== buildGen) { clearInterval(dog); v.removeAttribute('src'); try { v.load(); } catch (e) { /* ignore */ } return; }
      if (hasClass(body, 'sleeping') || hasClass(body, 'saving')) { v.pause(); stuck = 0; return; }
      if (v.paused) tryPlay(v, function () {}, function () {});
      if (v.currentTime === lastT) { if (++stuck >= 6) { stuck = 0; start(); } } else { stuck = 0; lastT = v.currentTime; }
    }, 2000);
  }
  function camNext(o) {
    if (o.gen !== buildGen) return; // the layout changed; this panel is gone
    var hidden = hasClass(body, 'sleeping') || hasClass(body, 'saving');
    if (hidden) { setTimeout(function () { camNext(o); }, 2000); return; }
    var p = o.cfg, started = Date.now(), img = new Image();
    var maxFps = MIRROR ? 0.5 : (p.fps || 4);
    img.className = 'cam-img';
    img.style.objectFit = p.fit === 'contain' ? 'contain' : 'cover';
    img.onload = function () {
      if (o.gen !== buildGen) return;
      o.fails = 0; o.msg.style.display = 'none';
      if (o.cur) o.slot.replaceChild(img, o.cur); else o.slot.appendChild(img);
      o.cur = img;
      setTimeout(function () { camNext(o); }, Math.max(0, 1000 / maxFps - (Date.now() - started)));
    };
    img.onerror = function () {
      if (o.gen !== buildGen) return;
      o.fails++;
      // Ask why (wrong access code, printer off, ffmpeg missing...) and show it
      xhr('GET', '/cam/' + encodeURIComponent(p.cameraId) + '/status', function (txt) {
        var st = {}; try { st = JSON.parse(txt); } catch (e) { /* ignore */ }
        setTxt(o.msg, (o.cur ? 'RECONNECTING — ' : '') + (st.error || 'WAITING FOR THE CAMERA\u2026').toUpperCase());
        o.msg.style.display = '';
      }, function () {});
      setTimeout(function () { camNext(o); }, Math.min(10000, 1500 * o.fails));
    };
    o.after = now() - 50;
    img.src = '/cam/' + encodeURIComponent(p.cameraId) + '.jpg?after=' + Math.floor(o.after);
  }

  // ---------- Build / tick / fit ----------
  function build() {
    buildGen++; // stops camera loops of the old panels
    var hadVideo = vidOwner;
    vidOwner = null; ytFrames = [];
    board.innerHTML = '';
    panels = [];
    var layout = cfg && cfg.layout;
    if (!layout || !layout.panels || !layout.panels.length) layout = { panels: [{ type: 'message', text: cfg ? 'NO LAYOUT' : '', color: 'red' }], direction: 'column' };
    var mode = layoutMode(layout);
    board.className = mode + ' fade';
    var n = layout.panels.length;
    var rows = mode === 'grid' ? Math.ceil(n / 2) : 1;
    each(layout.panels, function (p) {
      var type = (p.type === 'timer' && p.style === 'hazard' ? TYPES.hazard : TYPES[p.type]) || TYPES.message;
      var el = document.createElement('div');
      var colName = p.color;
      if (p.type === 'timer') { var tm = cfg.timers && cfg.timers[p.timerId]; colName = tm ? tm.color : 'red'; }
      var col = colorOf(colName);
      el.className = 'panel p-' + p.type;
      el.style.background = '-webkit-linear-gradient(top, ' + col.bg + ', rgba(0,0,0,0))';
      el.style.background = 'linear-gradient(180deg, ' + col.bg + ', rgba(0,0,0,0))';
      if (mode === 'grid') el.style.height = (100 / rows) + '%';
      board.appendChild(el);
      var o = { cfg: p, el: el, col: col, type: type };
      type.build(o);
      panels.push(o);
    });
    if (hadVideo && !vidOwner) { vidEl.pause(); vidEl.removeAttribute('src'); vidEl.removeAttribute('data-src'); try { vidEl.load(); } catch (e) { /* ignore */ } }
    mediaVisibility();
    tick(true);
    fitAll();
    setTimeout(fitAll, 300); setTimeout(fitAll, 1200); setTimeout(fitAll, 4000);
    setTimeout(function () { removeClass(board, 'fade'); }, 700);
  }
  function tick(skipFit) {
    if (!cfg) return;
    var t = now(), needFit = false;
    each(panels, function (o) { if (o.type.render(o, t)) needFit = true; });
    if (needFit && !skipFit) fitAll();
    updateAlert();
    updateRedAlert();
    soundHint();
  }
  function fitAll() { each(panels, function (o) { try { o.type.fit(o); } catch (e) { /* ignore */ } }); if (alertShown) fitAlert(); if (raShown) fitRedAlert(); }

  var resizeT = null;
  function onResize() {
    clearTimeout(resizeT);
    resizeT = setTimeout(function () {
      if (cfg && cfg.layout && layoutMode(cfg.layout) !== board.className.split(' ')[0]) build(); else fitAll();
      sizeSaver();
    }, 120);
  }
  window.addEventListener('resize', onResize, false);
  window.addEventListener('orientationchange', function () { setTimeout(onResize, 300); }, false);

  // Small "tap for sound" hint when this screen has sounds but iOS hasn't unlocked audio yet
  function wantsSound() {
    if (!cfg || !cfg.layout) return false;
    var w = false;
    each(cfg.layout.panels, function (p) { if ((p.sound && p.sound !== 'none') || (p.chime && p.chime !== 'none') || p.type === 'alarm' || p.type === 'timer') w = true; });
    return w;
  }
  // Alarms and wall-wide alerts can ring on any iPad, so the hint shows whenever sound is still locked
  function soundHint() { toggleClass(body, 'mute', !!cfg && !MIRROR && !soundMuted && !audioReady()); }

  // ---------- Taps ----------
  function onTap(e) {
    if (MIRROR) return;
    unlockSound();
    // Unlock the shared video element too: unmute the current video, or play silence through it
    if (vidOwner) {
      if (mediaWantsSound(vidOwner)) { vidEl.muted = false; tryPlay(vidEl, function () { vidUnlocked = true; }, function () { vidEl.muted = true; }); }
    } else if (!vidUnlocked) {
      vidEl.src = wavUrl('silence', 100); vidEl.removeAttribute('data-src');
      tryPlay(vidEl, function () { vidUnlocked = true; }, function () {});
    }
    each(ytFrames, function (o) { if (mediaWantsSound(o)) ytCommand(o, 'unMute'); });
    if (alertShown) { dismissCurrentAlert(); e.preventDefault && e.preventDefault(); return; }
    var el = e.target;
    while (el && el !== document.body) {
      if (el.getAttribute && el.getAttribute('data-item')) {
        toggleClass(el, 'done', !hasClass(el, 'done'));
        xhr('POST', '/api/public/lists/' + encodeURIComponent(el.getAttribute('data-list')) + '/items/' + encodeURIComponent(el.getAttribute('data-item')) + '/toggle', function () {}, function () {});
        return;
      }
      el = el.parentNode;
    }
  }
  var touchMoved = false;
  document.addEventListener('touchstart', function () { touchMoved = false; }, false);
  document.addEventListener('touchmove', function () { touchMoved = true; }, false);
  document.addEventListener('touchend', function (e) { if (!touchMoved) { onTap(e); e.preventDefault(); } }, false);
  document.addEventListener('click', onTap, false);

  // ---------- Identify overlay ----------
  var identTimer = null;
  function identify(data) {
    setTxt($('ident-id'), data.id || DISPLAY_ID || '');
    setTxt($('ident-name'), (data.name || '') + ((cfg && cfg.appVersion) ? '  \u00b7  v' + cfg.appVersion : ''));
    addClass(body, 'identify');
    clearTimeout(identTimer);
    identTimer = setTimeout(function () { removeClass(body, 'identify'); }, 10000);
  }

  // =================================================================
  // Wall screensaver
  // Every iPad knows where it hangs on the wall (from the admin's wall
  // map) and the shared server time. Each animation is a pure function
  // of time, so each iPad draws only its own slice of one big picture,
  // with no per-frame network traffic.
  // =================================================================
  var saverCanvas = $('saver'), sctx = saverCanvas.getContext ? saverCanvas.getContext('2d') : null;
  var saverOn = false, saverRaf = null, saverLast = 0, sdpr = 1, saverGap = 32;
  var U = 100; // wall units per... a 4:3 iPad is 400 x 300 units
  var MODES = ['bigclock', 'marquee', 'bounce', 'radar', 'starfield', 'rain', 'wave'];
  var raf = window.requestAnimationFrame || window.webkitRequestAnimationFrame || function (f) { return setTimeout(f, 33); };

  function rnd(i) { var x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
  function tri(v, L) { if (L <= 0) return 0; var mm = v % (2 * L); return mm <= L ? mm : 2 * L - mm; }

  function wallGeom() {
    var w = cfg.wall, land = w.orientation !== 'portrait';
    var cw = (land ? 4 : 3) * U, ch = (land ? 3 : 4) * U, g = w.gap * cw;
    return { cw: cw, ch: ch, g: g, W: w.cols * cw + (w.cols - 1) * g, H: w.rows * ch + (w.rows - 1) * g,
      x0: w.col * (cw + g), y0: w.row * (ch + g), rows: w.rows, cols: w.cols, col: w.col, row: w.row };
  }
  function sizeSaver() {
    if (!saverOn) return;
    sdpr = Math.min(window.devicePixelRatio || 1, 1.5);
    saverCanvas.width = Math.round(window.innerWidth * sdpr);
    saverCanvas.height = Math.round(window.innerHeight * sdpr);
  }
  function startSaver() {
    if (saverOn || !sctx) return;
    saverOn = true; addClass(body, 'saving'); sizeSaver();
    saverRaf = raf(saverFrame);
  }
  function stopSaver() {
    if (!saverOn) return;
    saverOn = false; removeClass(body, 'saving');
  }
  function saverFrame() {
    if (!saverOn) return;
    raf(saverFrame);
    var t = Date.now();
    if (t - saverLast < saverGap) return; // ~30 fps is plenty, and kind to old iPads
    saverLast = t;
    try { drawSaver(); } catch (e) { /* keep going */ }
  }
  function drawSaver() {
    var G = wallGeom(), sv = cfg.saver, c = sctx;
    var cwp = window.innerWidth, chp = window.innerHeight;
    var s = Math.min(cwp / G.cw, chp / G.ch), ox = (cwp - G.cw * s) / 2, oy = (chp - G.ch * s) / 2;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#000'; c.fillRect(0, 0, saverCanvas.width, saverCanvas.height);
    c.setTransform(s * sdpr, 0, 0, s * sdpr, (ox - G.x0 * s) * sdpr, (oy - G.y0 * s) * sdpr);
    c.save();
    c.beginPath(); c.rect(G.x0, G.y0, G.cw, G.ch); c.clip();
    var real = (now() - sv.startedAt) / 1000;
    var T = real * (sv.speed || 1);
    var mode = sv.mode;
    if (mode === 'cycle' || !SAVERS[mode]) {
      // every screensaver, in a fresh shuffled order each round (the same on every iPad, so the wall stays in step)
      var cyc = MODES.concat(['fps', 'fireplace', 'xmas', 'flights']).concat(sv.trainsOk ? ['trains'] : []).concat(sv.photos && sv.photos.length ? ['photowall', 'bigphoto'] : []);
      var slot = Math.floor(Math.max(0, real) / 40), round = Math.floor(slot / cyc.length);
      var order = saverOrder(cyc, sv.startedAt, round);
      if (round > 0) { var before = saverOrder(cyc, sv.startedAt, round - 1); if (order[0] === before[before.length - 1]) { var sw = order[0]; order[0] = order[1]; order[1] = sw; } }
      mode = order[slot % cyc.length];
    }
    // photos change slowly and the 3D view is heavy: draw those less often
    saverGap = mode === 'photowall' || mode === 'bigphoto' ? (cfg.saver.photo ? 500 : 80) : mode === 'fps' || mode === 'xmas' ? 50 : mode === 'fireplace' ? 40 : mode === 'flights' || mode === 'trains' ? 66 : 32;
    G.T = T; G.real = real; G.s = s; G.colr = colorOf(sv.color); G.text = sv.text || 'WAR ROOM';
    SAVERS[mode](c, G);
    c.restore();
  }
  function saverOrder(list, seed, round) {
    var a = list.slice(), st = (hashInt((seed % 9999991) / 997 + round * 7.31) * 31 + hashInt(round * 53.7 + (seed % 7919)) + 1) % 2147483647;
    for (var w = 0; w < 12; w++) st = (st * 16807) % 2147483647; // stir before use so nearby seeds diverge
    for (var i = a.length - 1; i > 0; i--) { st = (st * 16807) % 2147483647; var j = Math.floor(st / 2147483647 * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function glow(c, color, blur) { c.shadowColor = color; c.shadowBlur = blur * sdpr; }

  var SAVERS = {
    // One giant clock across the entire wall. On a tall wall (like 2 across x 3 down)
    // the hours go on top and the minutes underneath, so it fills every screen.
    bigclock: function (c, G) {
      var d = zoned(homeTz(), now());
      var hh = pad2(d.getUTCHours()), mm = pad2(d.getUTCMinutes());
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = '100px digital, monospace';
      if (G.H > G.W * 0.8) {
        var w2 = c.measureText('88').width;
        var size2 = Math.min(100 * G.W * 0.95 / w2, G.H * 0.46);
        c.font = size2 + 'px digital, monospace';
        var y1 = G.H * 0.27, y2 = G.H * 0.73;
        c.fillStyle = G.colr.ghost; c.fillText('88', G.W / 2, y1); c.fillText('88', G.W / 2, y2);
        glow(c, G.colr.glow, 30); c.fillStyle = G.colr.lit;
        c.fillText(hh, G.W / 2, y1); c.fillText(mm, G.W / 2, y2);
        // blinking colon dots between the two lines
        if (d.getUTCSeconds() % 2 === 0) {
          var r = G.cw * 0.05;
          c.beginPath(); c.arc(G.W / 2 - r * 3, G.H / 2, r, 0, Math.PI * 2); c.arc(G.W / 2 + r * 3, G.H / 2, r, 0, Math.PI * 2); c.fill();
        }
      } else {
        var txt = hh + (d.getUTCSeconds() % 2 ? ' ' : ':') + mm;
        var w = c.measureText('88:88').width;
        var size = Math.min(100 * G.W * 0.92 / w, G.H * 0.85);
        c.font = size + 'px digital, monospace';
        c.fillStyle = G.colr.ghost; c.fillText('88:88', G.W / 2, G.H / 2);
        glow(c, G.colr.glow, 30); c.fillStyle = G.colr.lit; c.fillText(txt, G.W / 2, G.H / 2);
      }
      c.shadowBlur = 0;
    },
    // A ticker running along every row; each row offset so it reads like one long tape
    marquee: function (c, G) {
      var size = G.ch * 0.6;
      c.font = size + 'px digital, monospace';
      c.textBaseline = 'middle'; c.textAlign = 'left';
      var txt = G.text.toUpperCase(), tw = c.measureText(txt).width;
      var period = Math.max(tw + G.cw * 0.6, G.W * 0.6);
      var v = G.cw * 0.9;
      glow(c, G.colr.glow, 20); c.fillStyle = G.colr.lit;
      for (var r = 0; r < G.rows; r++) {
        var y = r * (G.ch + G.g) + G.ch / 2;
        var x = -((G.T * v + r * period * 0.5) % period);
        for (; x < G.W; x += period) {
          if (x + tw < G.x0 || x > G.x0 + G.cw) continue;
          c.fillText(txt, x, y);
        }
      }
      c.shadowBlur = 0;
    },
    // A logo bouncing around the whole wall, changing colour on each bounce
    bounce: function (c, G) {
      var bw = G.cw * 0.9, bh = G.ch * 0.36;
      var vx = G.cw * 0.55, vy = G.ch * 0.47;
      var x = tri(G.T * vx, G.W - bw), y = tri(G.T * vy, G.H - bh);
      var hits = Math.floor(G.T * vx / (G.W - bw)) + Math.floor(G.T * vy / (G.H - bh));
      var col = colorOf(PALETTE[hits % PALETTE.length]);
      c.lineWidth = G.cw * 0.015;
      glow(c, col.glow, 25);
      c.strokeStyle = col.lit; c.strokeRect(x, y, bw, bh);
      c.font = (bh * 0.5) + 'px digital, monospace';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      var txt = G.text.toUpperCase(), tw = c.measureText(txt).width;
      if (tw > bw * 0.9) c.font = (bh * 0.5 * bw * 0.9 / tw) + 'px digital, monospace';
      c.fillStyle = col.lit; c.fillText(txt, x + bw / 2, y + bh / 2);
      c.shadowBlur = 0;
    },
    // A radar sweep centred on the wall, with blips
    radar: function (c, G) {
      var cx = G.W / 2, cy = G.H / 2, R = Math.sqrt(G.W * G.W + G.H * G.H) / 2;
      var green = '61,255,138', a = (G.T * Math.PI * 2 / 6) % (Math.PI * 2), rev = Math.floor(G.T / 6);
      c.strokeStyle = 'rgba(' + green + ',0.25)'; c.lineWidth = G.cw * 0.006;
      for (var i = 1; i <= 6; i++) { c.beginPath(); c.arc(cx, cy, R * i / 6, 0, Math.PI * 2); c.stroke(); }
      c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.stroke();
      for (var k = 0; k < 36; k++) {
        c.fillStyle = 'rgba(' + green + ',' + (0.32 * (1 - k / 36)) + ')';
        c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, R, a - (k + 1) * 0.025 - Math.PI / 2, a - k * 0.025 - Math.PI / 2); c.closePath(); c.fill();
      }
      glow(c, 'rgba(' + green + ',0.9)', 20);
      for (var b = 0; b < 16; b++) {
        var seed = (rev - (rnd(b) > 0.5 ? 0 : 1)) * 100 + b;
        var ang = rnd(seed) * Math.PI * 2, rr = (0.15 + rnd(seed + 50) * 0.8) * R;
        var since = ((a - ang) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        var alpha = Math.max(0, 1 - since / (Math.PI * 1.6));
        if (alpha <= 0) continue;
        c.fillStyle = 'rgba(' + green + ',' + alpha + ')';
        c.beginPath(); c.arc(cx + Math.sin(ang) * rr, cy - Math.cos(ang) * rr, G.cw * 0.025, 0, Math.PI * 2); c.fill();
      }
      c.shadowBlur = 0;
    },
    // Warp-speed stars streaming out from the middle of the wall
    starfield: function (c, G) {
      var cx = G.W / 2, cy = G.H / 2, R = Math.sqrt(G.W * G.W + G.H * G.H) / 2 * 1.1;
      for (var i = 0; i < 320; i++) {
        var ang = rnd(i) * Math.PI * 2, spd = 0.04 + rnd(i + 999) * 0.12;
        var f = (G.T * spd + rnd(i + 5000)) % 1, r = f * f * R;
        var x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r;
        if (x < G.x0 - 40 || x > G.x0 + G.cw + 40 || y < G.y0 - 40 || y > G.y0 + G.ch + 40) continue;
        var sz = 2 + f * f * 14, tail = f * f * 60;
        c.strokeStyle = 'rgba(220,235,255,' + Math.min(1, f * 1.6) + ')';
        c.lineWidth = sz * 0.6;
        c.beginPath(); c.moveTo(x, y); c.lineTo(x - Math.cos(ang) * tail, y - Math.sin(ang) * tail); c.stroke();
      }
    },
    // Digital rain falling across all the screens
    rain: function (c, G) {
      var colW = G.cw / 16, chH = colW * 1.15, trail = 16;
      var first = Math.max(0, Math.floor(G.x0 / colW) - 1), last = Math.ceil((G.x0 + G.cw) / colW) + 1;
      var glyphs = '0123456789ABCDEF:+-=*';
      c.font = (colW * 0.95) + 'px digital, monospace';
      c.textAlign = 'center'; c.textBaseline = 'middle';
      for (var k = first; k <= last; k++) {
        var spd = (0.25 + rnd(k) * 0.55) * G.ch, span = G.H + trail * chH;
        var head = (G.T * spd + rnd(k + 77) * span) % span;
        var x = k * colW + colW / 2;
        for (var j = 0; j < trail; j++) {
          var y = head - j * chH;
          if (y < G.y0 - chH || y > G.y0 + G.ch + chH) continue;
          var gch = glyphs.charAt(Math.floor(rnd(k * 31 + Math.floor(y / chH) + Math.floor(G.T * 3)) * glyphs.length));
          c.fillStyle = j === 0 ? '#eaffef' : 'rgba(61,255,138,' + (1 - j / trail) + ')';
          c.fillText(gch, x, y);
        }
      }
    },
    // Coloured ripples rolling across the wall from a wandering source
    wave: function (c, G) {
      var ox = G.W / 2 + G.W * 0.42 * Math.sin(G.T * 0.21), oy = G.H / 2 + G.H * 0.42 * Math.cos(G.T * 0.17);
      var step = G.cw * 0.22, maxR = Math.sqrt(G.W * G.W + G.H * G.H);
      var shift = (G.T * G.cw * 0.5) % step;
      c.lineWidth = step * 0.55;
      for (var r = shift, i = 0; r < maxR; r += step, i++) {
        var hue = Math.round((r / step) * 18 - G.T * 40) % 360;
        c.strokeStyle = 'hsl(' + (hue < 0 ? hue + 360 : hue) + ',100%,55%)';
        c.beginPath(); c.arc(ox, oy, r, 0, Math.PI * 2); c.stroke();
      }
    }
  };
  // ---------- Photo screensavers ----------
  var photoCache = {}, photoCacheKeys = [];
  function getPhoto(name) {
    if (!name) return null;
    var c = photoCache[name];
    if (!c) {
      // keep at most 4 decoded photos around (old iPads have little memory)
      while (photoCacheKeys.length >= 4) { var old = photoCacheKeys.shift(); delete photoCache[old]; }
      c = photoCache[name] = { img: new Image(), ok: false };
      c.img.onload = function () { c.ok = true; };
      c.img.src = '/photo/' + name.split('/').map(encodeURIComponent).join('/');
      photoCacheKeys.push(name);
    }
    return c.ok ? c.img : null;
  }
  function hashInt(n) { var x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return Math.floor((x - Math.floor(x)) * 1000000); }
  function drawCover(c, img, x, y, w, h, zoom) {
    var ir = img.naturalWidth / img.naturalHeight, dw, dh;
    if (ir > w / h) { dh = h * zoom; dw = dh * ir; } else { dw = w * zoom; dh = dw / ir; }
    c.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  function noPhotos(c, G) {
    c.fillStyle = 'rgba(255,255,255,0.4)'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = (G.ch * 0.07) + 'px "Helvetica Neue", Arial, sans-serif';
    c.fillText('ADD PHOTOS IN THE ADMIN TO USE THIS SCREENSAVER', G.x0 + G.cw / 2, G.y0 + G.ch / 2);
  }
  function photoFrame(c, list, k, salt, x, y, w, h, frac, P) {
    var n = list.length;
    var cur = list[hashInt(k * 13 + salt) % n], prev = list[hashInt((k - 1) * 13 + salt) % n];
    getPhoto(list[hashInt((k + 1) * 13 + salt) % n]); // preload the next one
    var img = getPhoto(cur), pimg = getPhoto(prev);
    var a = Math.min(1, frac / 1.4);
    if (pimg && a < 1) drawCover(c, pimg, x, y, w, h, 1.06);
    if (img) { c.globalAlpha = pimg ? a : 1; drawCover(c, img, x, y, w, h, 1 + 0.06 * Math.min(1, frac / P)); c.globalAlpha = 1; }
    else if (pimg) drawCover(c, pimg, x, y, w, h, 1.06);
  }
  // A different photo on every screen, each changing at a staggered moment
  SAVERS.photowall = function (c, G) {
    var list = cfg.saver.photos || [];
    if (!list.length) return noPhotos(c, G);
    var P = cfg.saver.photoInterval || 12, cell = G.row * G.cols + G.col;
    var tt = Math.max(0, G.real) + cell * P / (G.cols * G.rows);
    photoFrame(c, list, Math.floor(tt / P), cell * 101, G.x0, G.y0, G.cw, G.ch, tt % P, P);
  };
  // One photo spread across the whole wall (each iPad shows its piece)
  SAVERS.bigphoto = function (c, G) {
    if (cfg.saver.photo) { // one chosen picture across all the screens
      var img = getPhoto(cfg.saver.photo);
      if (img) drawCover(c, img, 0, 0, G.W, G.H, 1);
      else noPhotos(c, G);
      return;
    }
    var list = cfg.saver.photos || [];
    if (!list.length) return noPhotos(c, G);
    var P = cfg.saver.photoInterval || 12, tt = Math.max(0, G.real);
    photoFrame(c, list, Math.floor(tt / P), 7, 0, 0, G.W, G.H, tt % P, P);
  };

  // ---------- Retro FPS (a Doom-style homage, all art drawn from scratch) ----------
  // One camera walks a looping route through a small maze. Every iPad
  // ray-casts only the pixels of its own slice of the shared view, at low
  // resolution, so the whole wall forms one chunky first-person picture.
  var FPS = null;
  function fpsInit() {
    var N = 16, map = [], x, y;
    for (y = 0; y < N; y++) for (x = 0; x < N; x++) map.push(x === 0 || y === 0 || x === N - 1 || y === N - 1 ? 1 : 0);
    function put(t, cells) { for (var i = 0; i < cells.length; i += 2) map[cells[i] * N + cells[i + 1]] = t; } // (row, col) pairs
    put(3, [3, 3, 3, 12, 5, 3, 5, 12, 12, 4, 12, 8, 12, 11]);                                       // pillars
    put(2, [3, 6, 3, 7, 3, 8, 3, 9, 4, 6, 4, 9, 5, 6, 5, 9]);                                      // small room, door at the bottom
    put(1, [10, 3, 10, 4, 10, 5, 10, 6, 10, 9, 10, 10, 10, 11, 10, 12]);                           // long walls
    put(2, [2, 10, 8, 6, 8, 7]);
    // Route: rows 1, 7, 14 and columns 1, 14 are kept clear for it
    var wp = [[1.5, 1.5], [14.5, 1.5], [14.5, 14.5], [1.5, 14.5], [1.5, 1.5], [14.5, 1.5], [14.5, 7.5], [1.5, 7.5]];
    var segs = [], total = 0;
    for (var i = 0; i < wp.length; i++) {
      var a = wp[i], b = wp[(i + 1) % wp.length], len = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
      segs.push({ a: a, b: b, len: len, start: total }); total += len;
    }
    var art = [
      '...d........d...', '...dd......dd...', '....dbbbbbbd....', '...bbbbbbbbbb...',
      '...bbrrbbrrbb...', '...bbrybbyrbb...', '...bbbbbbbbbb...', '....bkwkwkwb....',
      '....bbkkkkbb....', '..bbbbbbbbbbbb..', '.bb.bbbbbbbb.bb.', '.b..bbddddbb..b.',
      '.y..bbbbbbbb..y.', '....bbb..bbb....', '....bb....bb....', '...ddd....ddd...'];
    var gun = [
      '......dlld......', '......dlld......', '......dlld......', '......dlld......',
      '.....ddlldd.....', '.....dgllgd.....', '....ddgggddd....', '....dbbbbbbd....',
      '...sdbbbbbbds...', '..ssdbbbbbbdss..', '.sssdbbbbbbdsss.', 'sssssbbbbbbsssss'];
    FPS = { N: N, map: map, segs: segs, total: total, art: art, gun: gun,
      sprites: [[7.5, 4.5], [4.5, 2.5], [11.5, 9.5], [3.5, 11.5], [12.5, 12.5], [10.5, 5.5], [6.5, 12.5], [8.5, 13.5]],
      buf: document.createElement('canvas'), zbuf: [] };
  }
  function fpsPos(s) {
    s = ((s % FPS.total) + FPS.total) % FPS.total;
    for (var i = 0; i < FPS.segs.length; i++) {
      var g = FPS.segs[i];
      if (s <= g.start + g.len) { var f = (s - g.start) / g.len; return [g.a[0] + (g.b[0] - g.a[0]) * f, g.a[1] + (g.b[1] - g.a[1]) * f]; }
    }
    return FPS.segs[0].a;
  }
  function h2(x, y) { var n = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return n - Math.floor(n); }
  // Procedural textures -> packed 0xRRGGBB
  function rgb(r, g, b) { return ((r & 255) << 16) | ((g & 255) << 8) | (b & 255); }
  function texWall(t, u, v) {
    var n;
    if (t === 1) { // grey stone blocks
      var by = v * 5, row = Math.floor(by), bx = u * 2.5 + (row % 2) * 0.5;
      if (by - row < 0.09 || bx - Math.floor(bx) < 0.05) return rgb(38, 34, 30);
      n = h2(Math.floor(bx * 9), Math.floor(by * 9)) * 30;
      return rgb(105 + n, 98 + n, 88 + n);
    }
    if (t === 2) { // green metal panels with lights
      var pu = u * 2 - Math.floor(u * 2), pv = v * 3 - Math.floor(v * 3);
      if (pu < 0.06 || pv < 0.05) return rgb(20, 30, 22);
      if (pv > 0.42 && pv < 0.58 && pu > 0.3 && pu < 0.7 && Math.floor(v * 3) === 1) return rgb(120, 255, 190);
      n = h2(Math.floor(u * 24), Math.floor(v * 24)) * 18;
      return rgb(52 + n, 78 + n, 58 + n);
    }
    // 3: red rock
    n = h2(Math.floor(u * 14), Math.floor(v * 14)) * 40 + Math.sin(u * 20 + v * 9) * 14;
    return rgb(120 + n, 38 + n * 0.4, 28);
  }
  function texFloor(fx, fy, ceil) {
    var tx = fx - Math.floor(fx), ty = fy - Math.floor(fy);
    if (ceil) {
      var lamp = (Math.floor(fx) + Math.floor(fy) * 3) % 5 === 0 && tx > 0.3 && tx < 0.7 && ty > 0.3 && ty < 0.7;
      if (lamp) return rgb(255, 240, 200);
      return tx < 0.04 || ty < 0.04 ? rgb(25, 25, 28) : rgb(58, 56, 60);
    }
    if (tx < 0.05 || ty < 0.05) return rgb(30, 24, 18);
    var n = h2(Math.floor(fx * 8), Math.floor(fy * 8)) * 22;
    return (Math.floor(fx) + Math.floor(fy)) % 2 ? rgb(92 + n, 74 + n, 52 + n) : rgb(78 + n, 64 + n, 46 + n);
  }
  var SPRITE_PAL = { b: [150, 82, 48], d: [86, 44, 26], r: [255, 40, 20], y: [255, 220, 80], w: [240, 230, 210], k: [20, 10, 8] };
  var GUN_PAL = { d: '#1c1c1e', l: '#8d8f96', g: '#4a4b50', b: '#5a3a22', s: '#c98d64' };

  SAVERS.fps = function (c, G) {
    if (!FPS) fpsInit();
    var T = G.T, N = FPS.N, map = FPS.map;
    var s = T * 1.7;
    var pos = fpsPos(s), ahead = fpsPos(s + 1.6);
    var ang = Math.atan2(ahead[1] - pos[1], ahead[0] - pos[0]) + 0.22 * Math.sin(T * 0.45);
    var dirX = Math.cos(ang), dirY = Math.sin(ang), plX = -dirY, plY = dirX;
    var W = G.W, H = G.H, hudH = H * 0.085, viewH = H - hudH;
    var focal = (W / 2) / Math.tan(35 * Math.PI / 180);
    var focalV = focal * Math.max(1, (viewH / W) * 0.8), hz = viewH / 2;
    var shot = (T % 2.6) < 0.12;
    // low-res buffer for this iPad
    var RW = 128, RH = Math.round(128 * G.ch / G.cw), buf = FPS.buf;
    if (buf.width !== RW || buf.height !== RH) { buf.width = RW; buf.height = RH; FPS.img = buf.getContext('2d').createImageData(RW, RH); }
    var img = FPS.img, data = img.data, zb = FPS.zbuf;
    for (var px = 0; px < RW; px++) {
      var wx = G.x0 + (px + 0.5) * G.cw / RW;
      var cx = (wx - W / 2) / focal, rdx = dirX + plX * cx, rdy = dirY + plY * cx;
      // DDA ray cast
      var mx = Math.floor(pos[0]), my = Math.floor(pos[1]);
      var ddx = Math.abs(1 / rdx), ddy = Math.abs(1 / rdy), stx, sty, sdx, sdy, side = 0, hit = 0, guard = 0;
      if (rdx < 0) { stx = -1; sdx = (pos[0] - mx) * ddx; } else { stx = 1; sdx = (mx + 1 - pos[0]) * ddx; }
      if (rdy < 0) { sty = -1; sdy = (pos[1] - my) * ddy; } else { sty = 1; sdy = (my + 1 - pos[1]) * ddy; }
      while (!hit && guard++ < 64) {
        if (sdx < sdy) { sdx += ddx; mx += stx; side = 0; } else { sdy += ddy; my += sty; side = 1; }
        hit = map[my * N + mx];
      }
      var dist = side === 0 ? sdx - ddx : sdy - ddy;
      if (dist < 0.05) dist = 0.05;
      zb[px] = dist;
      var u = side === 0 ? pos[1] + dist * rdy : pos[0] + dist * rdx;
      u -= Math.floor(u);
      var lineH = focalV / dist, top = hz - lineH / 2, bot = hz + lineH / 2;
      var wallFog = Math.max(0.12, Math.min(1, 1.6 / (1 + dist * 0.28))) * (side ? 0.78 : 1);
      for (var py = 0; py < RH; py++) {
        var wy = G.y0 + (py + 0.5) * G.ch / RH, col, fog;
        if (wy >= viewH) { col = 0; fog = 0; }
        else if (wy < top || wy > bot) {
          var ceil = wy < hz, rowDist = (focalV * 0.5) / Math.abs(wy - hz);
          col = texFloor(pos[0] + rowDist * rdx, pos[1] + rowDist * rdy, ceil);
          fog = Math.max(0.1, Math.min(1, 1.5 / (1 + rowDist * 0.3)));
        } else { col = texWall(hit, u, (wy - top) / lineH); fog = wallFog; }
        if (shot) fog = Math.min(1.25, fog * 1.25);
        var k = (py * RW + px) * 4;
        data[k] = Math.min(255, ((col >> 16) & 255) * fog); data[k + 1] = Math.min(255, ((col >> 8) & 255) * fog);
        data[k + 2] = Math.min(255, (col & 255) * fog); data[k + 3] = 255;
      }
    }
    // Monsters (billboards), far to near, clipped against the wall depth
    var invDet = 1 / (plX * dirY - dirX * plY), list = [];
    each(FPS.sprites, function (sp, i) {
      var rx = sp[0] - pos[0], ry = sp[1] - pos[1];
      var tx = invDet * (dirY * rx - dirX * ry), ty = invDet * (-plY * rx + plX * ry);
      if (ty > 0.25) list.push({ tx: tx, ty: ty, i: i });
    });
    list.sort(function (a, b) { return b.ty - a.ty; });
    each(list, function (sp) {
      var sx = W / 2 + focal * (sp.tx / sp.ty), sh = focalV / sp.ty * 0.72, bob = Math.sin(T * 3 + sp.i) * sh * 0.03;
      var floorY = hz + focalV * 0.5 / sp.ty + bob, stop = floorY - sh, left = sx - sh / 2;
      var hitFlash = shot && Math.abs(sp.tx / sp.ty) < 0.12;
      var fog = Math.max(0.15, Math.min(1, 1.6 / (1 + sp.ty * 0.28)));
      for (var px = 0; px < RW; px++) {
        var wx = G.x0 + (px + 0.5) * G.cw / RW;
        if (wx < left || wx >= left + sh || sp.ty >= zb[px]) continue;
        var tu = Math.floor((wx - left) / sh * 16);
        for (var py = 0; py < RH; py++) {
          var wy = G.y0 + (py + 0.5) * G.ch / RH;
          if (wy < stop || wy >= floorY || wy >= viewH) continue;
          var ch = FPS.art[Math.floor((wy - stop) / sh * 16)].charAt(tu), pc = SPRITE_PAL[ch];
          if (!pc) continue;
          var k = (py * RW + px) * 4, f = hitFlash ? 1.6 : fog;
          data[k] = Math.min(255, pc[0] * f); data[k + 1] = Math.min(255, pc[1] * (hitFlash ? 1 : f)); data[k + 2] = Math.min(255, pc[2] * (hitFlash ? 1 : f));
        }
      }
    });
    buf.getContext('2d').putImageData(img, 0, 0);
    c.imageSmoothingEnabled = false; c.webkitImageSmoothingEnabled = false;
    c.drawImage(buf, G.x0, G.y0, G.cw, G.ch);
    c.imageSmoothingEnabled = true; c.webkitImageSmoothingEnabled = true;

    // Weapon, bobbing as it walks, with a muzzle flash
    // centred on a screen (not on the bezel between two), slightly right of the wall's middle
    var gunCol = Math.floor(G.cols / 2), gunCx = gunCol * (G.cw + G.g) + G.cw / 2 + Math.sin(T * 4) * W * 0.012;
    var gw = Math.min(W * 0.3, G.cw * 0.75), blk = gw / 16;
    var gx = gunCx - gw / 2, gy = viewH - 12 * blk + Math.abs(Math.cos(T * 4)) * H * 0.012;
    if (shot) {
      c.fillStyle = '#fff3b0'; c.beginPath();
      c.arc(gunCx, gy - blk * 1.5, blk * 2.6, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffb000'; c.beginPath(); c.arc(gunCx, gy - blk * 1.5, blk * 1.6, 0, Math.PI * 2); c.fill();
    }
    each(FPS.gun, function (row, r) {
      for (var i = 0; i < 16; i++) { var col = GUN_PAL[row.charAt(i)]; if (!col) continue; c.fillStyle = col; c.fillRect(gx + i * blk, gy + r * blk, blk + 0.5, blk + 0.5); }
    });
    // Status bar along the bottom of the wall
    var hy = viewH;
    c.fillStyle = '#4b4b4e'; c.fillRect(0, hy, W, hudH);
    c.fillStyle = '#6a6a6e'; c.fillRect(0, hy, W, hudH * 0.06);
    var shots = Math.floor(T / 2.6), ammo = 50 - (shots % 50), health = 100 - Math.floor(35 * (0.5 + 0.5 * Math.sin(T * 0.07)));
    var cells = [['AMMO', String(ammo)], ['HEALTH', health + '%'], ['ARMOR', '75%']];
    // spread the boxes over the bottom-row screens so none is cut by a bezel
        each(cells, function (cl, i) {
      var colI = Math.min(G.cols - 1, Math.floor(i * G.cols / cells.length)), firstInCol = Math.ceil(colI * cells.length / G.cols);
      var n = Math.ceil((colI + 1) * cells.length / G.cols) - firstInCol, bw = G.cw / n;
      var bx = colI * (G.cw + G.g) + (i - firstInCol) * bw, cxp = bx + bw / 2;
      c.fillStyle = '#2a2a2c'; c.fillRect(bx + bw * 0.06, hy + hudH * 0.14, bw * 0.88, hudH * 0.76);
      c.textAlign = 'center'; c.textBaseline = 'middle';
      c.font = (hudH * 0.5) + 'px digital, monospace'; c.fillStyle = '#ff2a1a';
      glow(c, 'rgba(255,40,20,0.7)', 10); c.fillText(cl[1], cxp, hy + hudH * 0.44); c.shadowBlur = 0;
      c.font = 'bold ' + (hudH * 0.15) + 'px "Helvetica Neue", Arial, sans-serif'; c.fillStyle = '#d8d8d8';
      c.fillText(cl[0], cxp, hy + hudH * 0.78);
    });
  };

  // ---------- Christmas tree (one tree across the whole wall) ----------
  var XMAS_LIGHTS = ['#ff4040', '#ffd23f', '#4fb6ff', '#ff7bd5', '#9dff7a', '#ffffff'];
  function xmasHalfWidth(v, tw) { return tw * 0.5 * (0.08 + 0.92 * v); } // tree half-width at height fraction v (0 = top)
  SAVERS.xmas = function (c, G) {
    var W = G.W, H = G.H, T = G.real, i;
    var sky = c.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#040817'); sky.addColorStop(1, '#0d1b38');
    c.fillStyle = sky; c.fillRect(G.x0, G.y0, G.cw, G.ch);
    var top = H * 0.07, bottom = H * 0.86, th = bottom - top, tw = Math.min(W * 0.96, th * 0.86), cx = W / 2;
    // snowy ground
    c.fillStyle = '#d8e4f3';
    c.beginPath(); c.moveTo(0, H * 0.9); c.quadraticCurveTo(W / 2, H * 0.84, W, H * 0.9); c.lineTo(W, H); c.lineTo(0, H); c.fill();
    // trunk
    c.fillStyle = '#4a2b16'; c.fillRect(cx - tw * 0.06, bottom - th * 0.02, tw * 0.12, th * 0.09);
    // five tiers, back to front, each with a scalloped bottom edge
    for (var t = 0; t < 5; t++) {
      var ty0 = top + th * t * 0.16, ty1 = top + th * (0.3 + t * 0.175), hw = xmasHalfWidth((ty1 - top) / th, tw);
      var g = c.createLinearGradient(0, ty0, 0, ty1);
      g.addColorStop(0, '#1f7a3a'); g.addColorStop(1, '#0c4a22');
      c.fillStyle = g;
      c.beginPath(); c.moveTo(cx, ty0);
      c.lineTo(cx + hw, ty1);
      for (var sc = 6; sc > 0; sc--) { var sx = cx - hw + (sc / 6) * 2 * hw; c.quadraticCurveTo(sx - hw / 6, ty1 + th * 0.035, sx - hw / 3, ty1); }
      c.closePath(); c.fill();
    }
    // gold garland swags
    c.strokeStyle = 'rgba(255,210,90,0.85)'; c.lineWidth = W * 0.006;
    for (var s2 = 0; s2 < 4; s2++) {
      var gy = top + th * (0.24 + s2 * 0.17), ghw = xmasHalfWidth((gy - top) / th, tw) * 0.85;
      c.beginPath(); c.moveTo(cx - ghw, gy - th * 0.03); c.quadraticCurveTo(cx, gy + th * 0.05, cx + ghw, gy - th * 0.03); c.stroke();
    }
    // baubles
    for (i = 0; i < 26; i++) {
      var bv = 0.15 + 0.8 * rnd(i + 900), by = top + th * bv, bx = cx + (rnd(i + 950) * 2 - 1) * xmasHalfWidth(bv, tw) * 0.8, br = W * 0.017;
      c.fillStyle = XMAS_LIGHTS[i % 5];
      c.beginPath(); c.arc(bx, by, br, 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.beginPath(); c.arc(bx - br * 0.35, by - br * 0.35, br * 0.3, 0, Math.PI * 2); c.fill();
    }
    // twinkling lights (a soft halo, then the bulb: cheaper than shadow blur on old iPads)
    for (i = 0; i < 110; i++) {
      var v = 0.1 + 0.88 * rnd(i), ly = top + th * v, lx = cx + (rnd(i + 300) * 2 - 1) * xmasHalfWidth(v, tw) * 0.9;
      if (lx < G.x0 - 30 || lx > G.x0 + G.cw + 30 || ly < G.y0 - 30 || ly > G.y0 + G.ch + 30) continue;
      var tw2 = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(T * (1.2 + rnd(i + 600) * 3) + i * 2.1)), col = XMAS_LIGHTS[i % XMAS_LIGHTS.length], r = W * 0.007;
      c.globalAlpha = 0.25 * tw2; c.fillStyle = col; c.beginPath(); c.arc(lx, ly, r * 3.2, 0, Math.PI * 2); c.fill();
      c.globalAlpha = 0.4 + 0.6 * tw2; c.beginPath(); c.arc(lx, ly, r, 0, Math.PI * 2); c.fill();
    }
    c.globalAlpha = 1;
    // star on top, gently pulsing
    var pulse = 0.85 + 0.15 * Math.sin(T * 2.2), sr = W * 0.13 * pulse;
    c.globalCompositeOperation = 'lighter';
    c.fillStyle = 'rgba(255,200,80,0.16)'; c.beginPath(); c.arc(cx, top, sr * 1.9, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(255,200,80,0.14)'; c.beginPath(); c.arc(cx, top, sr * 1.2, 0, Math.PI * 2); c.fill();
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = '#ffd84a';
    c.beginPath();
    for (var k = 0; k < 10; k++) { var a = -Math.PI / 2 + k * Math.PI / 5, rr = k % 2 ? sr * 0.45 : sr; c.lineTo(cx + Math.cos(a) * rr, top + Math.sin(a) * rr); }
    c.closePath(); c.fill();
    // presents
    var gifts = [[-0.34, 0.07, '#d62828', '#ffd23f'], [-0.2, 0.05, '#2a6fdb', '#ffffff'], [0.22, 0.06, '#7b2cbf', '#9dff7a'], [0.36, 0.045, '#e07a1f', '#ffffff']];
    each(gifts, function (gf) {
      var gw = W * gf[1] * 1.6, gh = W * gf[1], gx = cx + W * gf[0] - gw / 2, gy2 = H * 0.9 - gh;
      c.fillStyle = gf[2]; c.fillRect(gx, gy2, gw, gh);
      c.fillStyle = gf[3]; c.fillRect(gx + gw * 0.44, gy2, gw * 0.12, gh); c.fillRect(gx, gy2 + gh * 0.42, gw, gh * 0.14);
    });
    // falling snow across every screen
    c.fillStyle = 'rgba(255,255,255,0.85)';
    for (i = 0; i < 220; i++) {
      var spd = H * (0.025 + rnd(i + 70) * 0.05), fy = ((rnd(i + 50) * (H + 40)) + T * spd) % (H + 40) - 20;
      var fx = rnd(i + 20) * W + Math.sin(T * 0.6 + i) * W * 0.015, fr = W * (0.002 + rnd(i + 90) * 0.004);
      if (fx < G.x0 - 5 || fx > G.x0 + G.cw + 5 || fy < G.y0 - 5 || fy > G.y0 + G.ch + 5) continue;
      c.beginPath(); c.arc(fx, fy, fr, 0, Math.PI * 2); c.fill();
    }
  };

  // ---------- Fireplace (bricks, mantel with a clock, a fire across the lower screens) ----------
  SAVERS.fireplace = function (c, G) {
    var W = G.W, H = G.H, T = G.real, i;
    var fx0 = W * 0.16, fx1 = W * 0.84, fy0 = H * 0.44, fy1 = H * 0.9, fcx = W / 2;
    var flick = 0.8 + 0.1 * Math.sin(T * 7.3) + 0.07 * Math.sin(T * 13.1 + 1) + 0.05 * Math.sin(T * 3.1);
    // brick wall (only the bricks this screen can see)
    c.fillStyle = '#24120c'; c.fillRect(G.x0, G.y0, G.cw, G.ch);
    var bh = H / 24, bw = bh * 2.3;
    for (var row = Math.floor(G.y0 / bh); row * bh < G.y0 + G.ch; row++) {
      var off = (row % 2) * bw / 2;
      for (var col = Math.floor((G.x0 - off) / bw) - 1; col * bw + off < G.x0 + G.cw; col++) {
        var n = rnd(row * 97 + col * 13) * 30;
        c.fillStyle = 'rgb(' + Math.round(105 + n) + ',' + Math.round(42 + n / 2) + ',' + Math.round(30 + n / 3) + ')';
        c.fillRect(col * bw + off + bw * 0.04, row * bh + bh * 0.08, bw * 0.92, bh * 0.84);
      }
    }
    // warm firelight spilling over the bricks
    var light = c.createRadialGradient(fcx, fy1, H * 0.05, fcx, fy1 - H * 0.1, H * 0.85);
    light.addColorStop(0, 'rgba(255,140,40,' + (0.45 * flick) + ')'); light.addColorStop(1, 'rgba(255,90,20,0)');
    c.fillStyle = light; c.fillRect(G.x0, G.y0, G.cw, G.ch);
    // stone surround and hearth
    c.fillStyle = '#8f8578'; c.fillRect(fx0 - W * 0.05, fy0 - H * 0.035, (fx1 - fx0) + W * 0.1, (fy1 - fy0) + H * 0.035);
    c.fillStyle = '#7a7166'; c.fillRect(fx0 - W * 0.09, fy1, (fx1 - fx0) + W * 0.18, H * 0.05);
    // mantel
    c.fillStyle = '#5a3418'; c.fillRect(W * 0.08, fy0 - H * 0.075, W * 0.84, H * 0.04);
    c.fillStyle = '#7a4a24'; c.fillRect(W * 0.08, fy0 - H * 0.075, W * 0.84, H * 0.008);
    // a clock above the mantel, in the warm LED style
    var d = zoned(homeTz(), now()), tm = pad2(d.getUTCHours()) + (d.getUTCSeconds() % 2 ? ' ' : ':') + pad2(d.getUTCMinutes());
    c.font = (H * 0.15) + 'px digital, monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = 'rgba(255,150,60,0.1)'; c.fillText('88:88', fcx, H * 0.2);
    c.fillStyle = '#ffb35c'; c.fillText(tm, fcx, H * 0.2);
    // firebox
    var box = c.createLinearGradient(0, fy0, 0, fy1);
    box.addColorStop(0, '#050202'); box.addColorStop(1, 'rgb(' + Math.round(70 * flick) + ',15,5)');
    c.fillStyle = box; c.fillRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
    var base = fy1 - H * 0.06, fw = fx1 - fx0;
    // flames: three layers of swaying tongues, added together so they glow
    c.save();
    c.beginPath(); c.rect(fx0, fy0, fw, fy1 - fy0); c.clip();
    c.globalCompositeOperation = 'lighter';
    var bg = c.createRadialGradient(fcx, base, 0, fcx, base, fw * 0.5);
    bg.addColorStop(0, 'rgba(255,150,40,' + (0.5 * flick) + ')'); bg.addColorStop(1, 'rgba(255,60,10,0)');
    c.fillStyle = bg; c.fillRect(fx0, fy0, fw, fy1 - fy0);
    var layers = [[22, 1.0, 'rgba(200,40,10,0.55)', 'rgba(200,40,10,0)'], [18, 0.75, 'rgba(255,120,20,0.6)', 'rgba(255,100,10,0)'], [14, 0.45, 'rgba(255,230,150,0.75)', 'rgba(255,200,80,0)']];
    each(layers, function (L, li) {
      var K = L[0];
      for (var k = 0; k < K; k++) {
        var u = (k + 0.5) / K, centre = 1 - Math.abs(u - 0.5) * 1.5;
        var hgt = (fy1 - fy0) * L[1] * (0.45 + 0.8 * centre) * (0.7 + 0.18 * Math.sin(T * (3 + rnd(k + li * 40) * 4) + k * 1.7) + 0.12 * Math.sin(T * 9.7 + k));
        var x = fx0 + fw * (0.08 + 0.84 * u), half = fw / K * (1.1 - li * 0.15), sway = Math.sin(T * 2.3 + k * 0.9 + li) * half * 0.8;
        var gr = c.createLinearGradient(0, base, 0, base - hgt);
        gr.addColorStop(0, L[2]); gr.addColorStop(1, L[3]);
        c.fillStyle = gr;
        c.beginPath(); c.moveTo(x - half, base);
        c.quadraticCurveTo(x - half * 0.6 + sway * 0.3, base - hgt * 0.55, x + sway, base - hgt);
        c.quadraticCurveTo(x + half * 0.6 + sway * 0.3, base - hgt * 0.55, x + half, base);
        c.closePath(); c.fill();
      }
    });
    // embers drifting up
    for (i = 0; i < 45; i++) {
      var range = (fy1 - fy0) * 0.95, ey = base - ((T * (0.08 + rnd(i) * 0.12) * H + rnd(i + 5) * range) % range);
      var ex = fx0 + fw * (0.15 + 0.7 * rnd(i + 11)) + Math.sin(T * 1.3 + i) * fw * 0.03, life = (base - ey) / range;
      c.fillStyle = 'rgba(255,' + Math.round(160 - 80 * life) + ',40,' + (0.9 * (1 - life)) + ')';
      c.fillRect(ex, ey, W * 0.004, W * 0.004);
    }
    c.restore();
    // logs with glowing cracks
    var logs = [[0.18, 0.62, -0.06], [0.38, 0.84, 0.05], [0.28, 0.72, 0.0]];
    each(logs, function (lg, li) {
      var lx0 = fx0 + fw * lg[0], lx1 = fx0 + fw * lg[1], ly = fy1 - H * (0.03 + li * 0.012);
      c.save(); c.translate((lx0 + lx1) / 2, ly); c.rotate(lg[2]);
      c.fillStyle = '#3b2010'; c.fillRect(-(lx1 - lx0) / 2, -H * 0.018, lx1 - lx0, H * 0.036);
      c.fillStyle = 'rgba(255,' + Math.round(90 + 60 * flick) + ',20,' + (0.55 + 0.35 * Math.sin(T * 5 + li)) + ')';
      c.fillRect(-(lx1 - lx0) * 0.3, -H * 0.002, (lx1 - lx0) * 0.5, H * 0.004);
      c.restore();
    });
  };

  // ---------- Live data for the map screensavers (fetched from the hub, never straight from the internet) ----------
  var live = { flights: null, flightsAt: 0, flightsBusy: false, trails: {}, trains: null, trainsAt: 0, trainsBusy: false, pos: {}, net: null, netBusy: false, netAt: 0, netImg: null, netKey: '' };
  function pollJSON(kind, every, done) {
    var k = kind + 'At', b = kind + 'Busy';
    if (live[b] || Date.now() - live[k] < every) return;
    live[b] = true; live[k] = Date.now();
    xhr('GET', '/api/public/' + kind, function (txt) { live[b] = false; try { done(JSON.parse(txt)); } catch (e) { /* ignore */ } }, function () { live[b] = false; });
  }
  // flat-earth projection around a centre point, in km
  function kmXY(lat, lon, c) { return [(lon - c.lon) * 111.32 * Math.cos(c.lat * Math.PI / 180), -(lat - c.lat) * 110.57]; }
  function hudText(c, txt, x, y, size, color, align) {
    c.font = '700 ' + size + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
    c.textAlign = align || 'left'; c.textBaseline = 'top'; c.fillStyle = color; c.fillText(txt, x, y);
  }
  function ago(ms) { var s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? s + 's ago' : Math.round(s / 60) + 'm ago'; }
  function altColor(ft, gnd) {
    if (gnd || ft < 100) return '#9a9a9a';
    var stops = [[0, [255, 200, 40]], [5000, [120, 255, 90]], [15000, [40, 220, 255]], [30000, [90, 120, 255]], [42000, [220, 90, 255]]];
    for (var i = 1; i < stops.length; i++) if (ft <= stops[i][0]) {
      var a = stops[i - 1], b = stops[i], u = (ft - a[0]) / (b[0] - a[0]);
      return 'rgb(' + Math.round(a[1][0] + (b[1][0] - a[1][0]) * u) + ',' + Math.round(a[1][1] + (b[1][1] - a[1][1]) * u) + ',' + Math.round(a[1][2] + (b[1][2] - a[1][2]) * u) + ')';
    }
    return 'rgb(220,90,255)';
  }
  function planeShape(c, x, y, size, trk, color) {
    c.save(); c.translate(x, y); c.rotate(trk * Math.PI / 180); c.scale(size / 20, size / 20);
    c.fillStyle = color;
    c.beginPath();
    c.moveTo(0, -10); c.lineTo(1.6, -6); c.lineTo(1.6, -2); c.lineTo(10, 3); c.lineTo(10, 5); c.lineTo(1.6, 2.5); c.lineTo(1.2, 7);
    c.lineTo(4, 9); c.lineTo(4, 10.5); c.lineTo(0, 9.5); c.lineTo(-4, 10.5); c.lineTo(-4, 9); c.lineTo(-1.2, 7); c.lineTo(-1.6, 2.5);
    c.lineTo(-10, 5); c.lineTo(-10, 3); c.lineTo(-1.6, -2); c.lineTo(-1.6, -6); c.closePath(); c.fill();
    c.restore();
  }
  SAVERS.flights = function (c, G) {
    var W = G.W, H = G.H, i;
    pollJSON('flights', 5000, function (d) {
      live.flights = d; live.flightsOff = d.now - Date.now();
      // keep a short trail behind each plane
      var seen = {};
      each(d.ac, function (a) { seen[a.hex] = 1; var tr = live.trails[a.hex] || (live.trails[a.hex] = []); var l = tr[tr.length - 1]; if (!l || l[0] !== a.lat || l[1] !== a.lon) tr.push([a.lat, a.lon]); if (tr.length > 40) tr.shift(); });
      for (var h in live.trails) if (!seen[h]) delete live.trails[h];
    });
    var d = live.flights;
    c.fillStyle = '#01060a'; c.fillRect(G.x0, G.y0, G.cw, G.ch);
    var cx = W / 2, cy = H / 2, R = Math.min(W, H) / 2 * 0.94;
    // range rings, crosshair, compass
    var range = d ? d.rangeKm : 60, step = range > 200 ? 100 : range > 80 ? 50 : range > 30 ? 20 : range > 12 ? 5 : 2;
    var k = R / range;
    c.strokeStyle = 'rgba(60,255,140,0.22)'; c.lineWidth = W * 0.0012;
    for (var rr = step; rr <= range; rr += step) { c.beginPath(); c.arc(cx, cy, rr * k, 0, Math.PI * 2); c.stroke(); hudText(c, rr + ' km', cx + W * 0.012, cy - rr * k + 4, W * 0.011, 'rgba(60,255,140,0.45)'); }
    c.beginPath(); c.moveTo(cx - R, cy); c.lineTo(cx + R, cy); c.moveTo(cx, cy - R); c.lineTo(cx, cy + R); c.stroke();
    each([['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]], function (q) { hudText(c, q[0], cx + q[1] * (R + W * 0.012), cy + q[2] * (R + W * 0.012) - W * 0.009, W * 0.018, 'rgba(60,255,140,0.7)', 'center'); });
    // radar sweep
    var ang = (G.real * 0.6) % (Math.PI * 2);
    for (i = 0; i < 18; i++) {
      c.fillStyle = 'rgba(40,255,120,' + (0.11 * (1 - i / 18)) + ')';
      c.beginPath(); c.moveTo(cx, cy); c.arc(cx, cy, R, ang - (i + 1) * 0.035, ang - i * 0.035); c.closePath(); c.fill();
    }
    // home
    c.fillStyle = '#ff4040'; c.beginPath(); c.arc(cx, cy, W * 0.005, 0, Math.PI * 2); c.fill();
    if (d) hudText(c, d.center.label.toUpperCase(), cx + W * 0.008, cy + W * 0.004, W * 0.012, '#ff8080');
    if (!d) { hudText(c, 'LOADING FLIGHTS\u2026', cx, cy + H * 0.05, W * 0.025, '#3cff8c', 'center'); return; }
    var t = Date.now() + (live.flightsOff || 0), size = W * 0.022, near = [];
    each(d.ac, function (a) {
      // glide forward from the last report so planes move smoothly between updates
      var dt = Math.min(25, Math.max(0, (t - a.t) / 1000)), dist = (a.gnd ? 0 : a.gs) * 1.852 / 3600 * dt;
      var p = kmXY(a.lat, a.lon, d.center), rad = a.trk * Math.PI / 180;
      var px = p[0] + Math.sin(rad) * dist, py = p[1] - Math.cos(rad) * dist, r = Math.sqrt(px * px + py * py);
      if (r > range * 1.08) return;
      var x = cx + px * k, y = cy + py * k, col = altColor(a.alt, a.gnd);
      near.push({ a: a, r: r });
      if (x < G.x0 - 120 || x > G.x0 + G.cw + 120 || y < G.y0 - 120 || y > G.y0 + G.ch + 120) return;
      var tr = live.trails[a.hex];
      if (tr && tr.length > 1) {
        c.strokeStyle = col; c.lineWidth = W * 0.0015; c.globalAlpha = 0.45; c.beginPath();
        for (var j = 0; j < tr.length; j++) { var q = kmXY(tr[j][0], tr[j][1], d.center); if (j) c.lineTo(cx + q[0] * k, cy + q[1] * k); else c.moveTo(cx + q[0] * k, cy + q[1] * k); }
        c.lineTo(x, y); c.stroke(); c.globalAlpha = 1;
      }
      var emer = /^(7500|7600|7700)$/.test(a.sq);
      planeShape(c, x, y, size, a.trk, emer ? '#ff3030' : col);
      if (d.labels) {
        hudText(c, a.cs || a.hex, x + size * 0.7, y - size * 0.55, W * 0.0115, emer ? '#ff5050' : '#ffffff');
        hudText(c, (a.gnd ? 'GND' : a.alt >= 18000 ? 'FL' + Math.round(a.alt / 100) : Math.round(a.alt / 100) * 100 + 'ft') + (a.vr > 400 ? ' \u25B2' : a.vr < -400 ? ' \u25BC' : '') + '  ' + Math.round(a.gs) + 'kt' + (a.type ? '  ' + a.type : ''),
          x + size * 0.7, y - size * 0.55 + W * 0.0135, W * 0.0095, col);
      }
    });
    // header and the nearest planes (top-left and bottom-right corners of the wall)
    hudText(c, 'FLIGHT RADAR', W * 0.02, H * 0.015, W * 0.026, '#3cff8c');
    hudText(c, d.center.label.toUpperCase() + '  \u00B7  ' + range + ' KM  \u00B7  ' + near.length + ' AIRCRAFT', W * 0.02, H * 0.015 + W * 0.032, W * 0.013, 'rgba(255,255,255,0.75)');
    hudText(c, d.error ? 'DATA ERROR: ' + d.error : 'UPDATED ' + ago(Date.now() + (live.flightsOff || 0) - d.at).toUpperCase() + (d.source ? '  \u00B7  ' + d.source.toUpperCase() : ''), W * 0.02, H * 0.015 + W * 0.052, W * 0.01, d.error ? '#ff6060' : 'rgba(255,255,255,0.45)');
    near.sort(function (a, b) { return a.r - b.r; });
    var lx = W * 0.62, ly = H * 0.86, lh = W * 0.017;
    hudText(c, 'NEAREST', lx, ly - lh * 1.4, W * 0.012, '#3cff8c');
    each(near.slice(0, 6), function (n, ix) {
      var a = n.a;
      hudText(c, (a.cs || a.hex), lx, ly + ix * lh, W * 0.012, '#fff');
      hudText(c, (a.type || '') , lx + W * 0.1, ly + ix * lh, W * 0.012, 'rgba(255,255,255,0.6)');
      hudText(c, (a.gnd ? 'GND' : Math.round(a.alt) + ' ft'), lx + W * 0.17, ly + ix * lh, W * 0.012, altColor(a.alt, a.gnd));
      hudText(c, n.r.toFixed(1) + ' km', lx + W * 0.27, ly + ix * lh, W * 0.012, 'rgba(255,255,255,0.6)');
    });
  };

  function haloText(c, txt, x, y, size, color, weight, align) {
    c.font = (weight || 700) + ' ' + size + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
    c.textAlign = align || 'left'; c.textBaseline = 'middle';
    c.lineJoin = 'round'; c.lineWidth = size * 0.32; c.strokeStyle = 'rgba(4,7,13,0.92)'; c.strokeText(txt, x, y);
    c.fillStyle = color; c.fillText(txt, x, y);
    return c.measureText(txt).width;
  }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.arcTo(x + w, y, x + w, y + r, r); c.lineTo(x + w, y + h - r); c.arcTo(x + w, y + h, x + w - r, y + h, r);
    c.lineTo(x + r, y + h); c.arcTo(x, y + h, x, y + h - r, r); c.lineTo(x, y + r); c.arcTo(x, y, x + r, y, r); c.closePath();
  }
  var TRAIN_VIEWS = { city: { lat: -33.8735, lon: 151.1895, range: 3.4 }, inner: { lat: -33.8560, lon: 151.1400, range: 11.5 }, network: { lat: -33.80, lon: 151.00, range: 58 } };
  SAVERS.trains = function (c, G) {
    var W = G.W, H = G.H;
    pollJSON('trains', 8000, function (d) {
      var t = Date.now(), keep = {};
      // each train eases from where it's drawn now to its new position
      each(d.trains || [], function (tr) {
        keep[tr.id] = 1;
        var p = live.pos[tr.id];
        if (!p) live.pos[tr.id] = { lat: tr.lat, lon: tr.lon, flat: tr.lat, flon: tr.lon, t0: t, tr: tr };
        else { var cur = trainAt(p, t); p.flat = cur[0]; p.flon = cur[1]; p.lat = tr.lat; p.lon = tr.lon; p.t0 = t; p.tr = tr; }
      });
      for (var id in live.pos) if (!keep[id]) delete live.pos[id];
      live.trains = d;
      if (d.netReady && (!live.net || live.net.builtAt !== d.netBuiltAt) && !live.netBusy && Date.now() - live.netAt > 30000) {
        live.netBusy = true; live.netAt = Date.now();
        xhr('GET', '/api/public/trains/network', function (txt) { live.netBusy = false; try { live.net = JSON.parse(txt); live.netKey = ''; } catch (e) { /* ignore */ } }, function () { live.netBusy = false; });
      }
    });
    var d = live.trains;
    c.fillStyle = '#04070d'; c.fillRect(G.x0, G.y0, G.cw, G.ch);
    if (!d) { hudText(c, 'LOADING SYDNEY TRAINS\u2026', W / 2, H / 2, W * 0.025, '#ffffff', 'center'); return; }
    var conf = d.conf, v = conf.view === 'custom' ? { lat: conf.lat, lon: conf.lon, range: conf.rangeKm } : TRAIN_VIEWS[conf.view] || TRAIN_VIEWS.inner;
    var centre = { lat: v.lat, lon: v.lon }, range = v.range;
    var k = Math.min(W, H) / 2 / range, cx = W / 2, cy = H / 2;
    function XY(lat, lon) { var p = kmXY(lat, lon, centre); return [cx + p[0] * k, cy + p[1] * k]; }
    var close = range <= 6, mid = range <= 16;
    var net = live.net, legend = (net && net.legend) || d.legend || {};
    // the track map and station names are drawn once into an image, then reused every frame
    var nk = net ? [net.builtAt, centre.lat, centre.lon, range, G.col, G.row, saverCanvas.width, saverCanvas.height, conf.stations].join('|') : '';
    if (net && live.netKey !== nk) {
      var off = document.createElement('canvas'); off.width = saverCanvas.width; off.height = saverCanvas.height;
      var oc = off.getContext('2d');
      oc.setTransform(G.s * sdpr, 0, 0, G.s * sdpr, (window.innerWidth - G.cw * G.s) / 2 * sdpr - G.x0 * G.s * sdpr, (window.innerHeight - G.ch * G.s) / 2 * sdpr - G.y0 * G.s * sdpr);
      oc.lineCap = 'round'; oc.lineJoin = 'round';
      var lw = W * (close ? 0.006 : mid ? 0.0042 : 0.0032);
      each(net.lines, function (ln) {
        oc.strokeStyle = ln.c; oc.globalAlpha = 0.9; oc.lineWidth = lw; oc.beginPath();
        each(ln.p, function (pt, ix) { var q = XY(pt[0], pt[1]); if (ix) oc.lineTo(q[0], q[1]); else oc.moveTo(q[0], q[1]); });
        oc.stroke();
      });
      oc.globalAlpha = 1;
      if (conf.stations) {
        var placed = [], pad = W * 0.003;
        var fits = function (b) { for (var i = 0; i < placed.length; i++) { var o = placed[i]; if (b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) return false; } return true; };
        var list = net.stations.slice().sort(function (a, b) { return (b.m || 0) - (a.m || 0) || (b.l ? b.l.length : 0) - (a.l ? a.l.length : 0); });
        each(list, function (st) {
          var q = XY(st.lat, st.lon), major = !!st.m;
          if (q[0] < G.x0 - 300 || q[0] > G.x0 + G.cw + 300 || q[1] < G.y0 - 100 || q[1] > G.y0 + G.ch + 100) return;
          if (!major && !mid) { oc.fillStyle = '#fff'; oc.beginPath(); oc.arc(q[0], q[1], W * 0.0022, 0, Math.PI * 2); oc.fill(); return; }
          // marker: interchanges get a bold white capsule, other stations a ring
          var r = W * (major ? (close ? 0.007 : 0.0052) : (close ? 0.0038 : 0.0026));
          if (major) { oc.fillStyle = '#ffffff'; oc.strokeStyle = '#04070d'; oc.lineWidth = r * 0.45; roundRect(oc, q[0] - r * 1.3, q[1] - r, r * 2.6, r * 2, r); oc.fill(); oc.stroke(); }
          else { oc.fillStyle = '#04070d'; oc.strokeStyle = '#ffffff'; oc.lineWidth = r * 0.6; oc.beginPath(); oc.arc(q[0], q[1], r, 0, Math.PI * 2); oc.fill(); oc.stroke(); }
          var own = [q[0] - r * 1.4, q[1] - r * 1.1, q[0] + r * 1.4, q[1] + r * 1.1];
          // name (and line badges for interchanges), in the first free spot around the marker
          var size = W * (major ? (close ? 0.015 : mid ? 0.0118 : 0.0105) : (close ? 0.0105 : 0.0082));
          oc.font = (major ? 800 : 600) + ' ' + size + 'px "Helvetica Neue", Helvetica, Arial, sans-serif';
          var tw = oc.measureText(major ? st.n.toUpperCase() : st.n).width, bh = size * 0.95, badges = major && st.l && st.l.length && mid ? (st.l.length > 4 ? st.l.slice(0, 4).concat(['+' + (st.l.length - 4)]) : st.l) : [];
          var bw = 0; each(badges, function (b) { bw += size * 0.62 * (b.length * 0.62 + 0.7) + size * 0.15; });
          var boxW = Math.max(tw, bw), boxH = size + (badges.length ? bh + size * 0.25 : 0);
          var spots = [[r * 1.6, -size * 0.5], [-r * 1.6 - boxW, -size * 0.5], [-boxW / 2, -r - boxH - pad], [-boxW / 2, r + pad]];
          for (var si = 0; si < spots.length; si++) {
            var bx = q[0] + spots[si][0], by = q[1] + spots[si][1], box = [bx - pad, by - pad, bx + boxW + pad, by + boxH + pad];
            if (!fits(box)) continue;
            placed.push(box, own);
            haloText(oc, major ? st.n.toUpperCase() : st.n, bx, by + size * 0.5, size, major ? '#ffffff' : 'rgba(255,255,255,0.72)', major ? 800 : 600);
            var x = bx;
            each(badges, function (b) {
              var w = size * 0.62 * (b.length * 0.62 + 0.7), col = (legend[b] && legend[b].c) || '#555';
              oc.fillStyle = col; roundRect(oc, x, by + size + size * 0.2, w, bh * 0.85, bh * 0.2); oc.fill();
              oc.fillStyle = '#fff'; oc.font = '800 ' + (size * 0.6) + 'px "Helvetica Neue", Arial, sans-serif'; oc.textAlign = 'center'; oc.textBaseline = 'middle';
              oc.fillText(b, x + w / 2, by + size + size * 0.2 + bh * 0.43);
              x += w + size * 0.15;
            });
            own = null;
            break;
          }
          if (own) placed.push(own);
        });
      }
      live.netImg = off; live.netKey = nk;
    }
    if (net && live.netImg) { c.save(); c.setTransform(1, 0, 0, 1, 0, 0); c.drawImage(live.netImg, 0, 0); c.restore(); }
    // trains, and interchanges that have a train in the platform right now
    var t = Date.now(), counts = {}, n = 0, r = W * (close ? 0.0048 : mid ? 0.0036 : 0.003), drawn = [], tags = [];
    for (var id in live.pos) {
      var p = live.pos[id], at = trainAt(p, t), q = XY(at[0], at[1]), tr = p.tr;
      counts[tr.line || '?'] = (counts[tr.line || '?'] || 0) + 1; n++;
      drawn.push([at[0], at[1], tr]);
      if (q[0] < G.x0 - 60 || q[0] > G.x0 + G.cw + 60 || q[1] < G.y0 - 60 || q[1] > G.y0 + G.ch + 60) continue;
      c.save(); c.translate(q[0], q[1]); c.rotate((tr.brg || 0) * Math.PI / 180);
      c.fillStyle = tr.c; c.strokeStyle = '#ffffff'; c.lineWidth = W * 0.0011;
      roundRect(c, -r, -r * 2.4, r * 2, r * 4.8, r * 0.9); c.fill(); c.stroke();
      c.fillStyle = '#ffffff'; c.beginPath(); c.arc(0, -r * 1.5, r * 0.5, 0, Math.PI * 2); c.fill(); // headlight shows the direction
      c.restore();
      if (close && tr.line) {
        var dest = (tr.label.match(/ to (.+)$/) || [])[1];
        // skip a label that would land on another train's label
        var tag = tr.line + (dest ? ' \u2192 ' + dest : ''), ts = W * 0.0088, tx = q[0] + r * 2.2, ty = q[1] - r * 1.4;
        var tb = [tx, ty - ts * 0.6, tx + ts * 0.58 * tag.length, ty + ts * 0.6], clash = false;
        for (var ti = 0; ti < tags.length && !clash; ti++) { var o = tags[ti]; clash = tb[0] < o[2] && tb[2] > o[0] && tb[1] < o[3] && tb[3] > o[1]; }
        if (!clash) { tags.push(tb); haloText(c, tag, tx, ty, ts, '#ffffff', 700); }
      }
    }
    if (net && conf.stations) {
      var pulse = 0.5 + 0.5 * Math.sin(G.real * 4);
      each(net.stations, function (st) {
        if (!st.m) return;
        for (var i = 0; i < drawn.length; i++) {
          var dk = kmXY(drawn[i][0], drawn[i][1], st);
          if (dk[0] * dk[0] + dk[1] * dk[1] < 0.09) {
            var q = XY(st.lat, st.lon);
            c.strokeStyle = drawn[i][2].c; c.globalAlpha = 0.25 + 0.4 * pulse; c.lineWidth = W * 0.0016;
            c.beginPath(); c.arc(q[0], q[1], W * (close ? 0.013 : 0.0095) * (1 + 0.2 * pulse), 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
            return;
          }
        }
      });
    }
    // header and legend
    hudText(c, 'SYDNEY TRAINS  \u00B7  LIVE', W * 0.02, H * 0.015, W * 0.026, '#ffffff');
    var status = d.nokey ? d.error : d.error ? 'DATA ERROR: ' + d.error : n + ' TRAINS  \u00B7  UPDATED ' + ago(t - d.at).toUpperCase() + (d.netReady ? '' : d.netError ? '  \u00B7  TRACK MAP: ' + d.netError : '  \u00B7  TRACK MAP DOWNLOADING\u2026');
    hudText(c, status, W * 0.02, H * 0.015 + W * 0.032, W * 0.012, d.error ? '#ff7070' : 'rgba(255,255,255,0.7)');
    var keys = []; for (var ln in legend) if (counts[ln]) keys.push(ln);
    keys.sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true }); });
    var lx = W * 0.02, lh = W * 0.015, ly = H * 0.985 - Math.min(8, keys.length) * lh, colW = W * 0.12;
    c.fillStyle = 'rgba(4,7,13,0.75)'; c.fillRect(lx - W * 0.008, ly - W * 0.008, colW * Math.ceil(Math.min(24, keys.length) / 8) + W * 0.01, Math.min(8, keys.length) * lh + W * 0.012);
    each(keys.slice(0, 24), function (ln, ix) {
      var x = lx + Math.floor(ix / 8) * colW, y = ly + (ix % 8) * lh;
      c.fillStyle = legend[ln].c; roundRect(c, x, y + lh * 0.12, lh * 1.5, lh * 0.7, lh * 0.15); c.fill();
      c.fillStyle = '#fff'; c.font = '800 ' + (lh * 0.45) + 'px "Helvetica Neue", Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(ln, x + lh * 0.75, y + lh * 0.48);
      hudText(c, counts[ln] ? counts[ln] + ' running' : '', x + lh * 1.75, y + lh * 0.1, W * 0.0105, 'rgba(255,255,255,0.8)');
    });
  };
  function trainAt(p, t) {
    var u = Math.min(1, (t - p.t0) / 8000);
    return [p.flat + (p.lat - p.flat) * u, p.flon + (p.lon - p.flon) * u];
  }

  function updateSaver() {
    var want = !!(cfg && cfg.saver && cfg.saver.active && cfg.wall);
    var was = saverOn;
    if (want) startSaver(); else stopSaver();
    if (was !== saverOn) mediaVisibility();
  }

  // ---------- Server connection ----------
  var es = null, lastMsg = 0, backoff = 1000, reconnectT = null, pending = false;

  function xhr(method, url, ok, fail) {
    try {
      var x = new XMLHttpRequest();
      x.open(method, url + (url.indexOf('?') < 0 ? '?' : '&') + '_=' + Date.now(), true);
      x.timeout = 5000;
      x.onreadystatechange = function () { if (x.readyState === 4) { if (x.status === 200) ok(x.responseText); else fail(); } };
      x.ontimeout = fail;
      x.send();
    } catch (e) { fail(); }
  }
  // Never reload unless the server is definitely there.
  var reloading = false;
  // ---------- Move this screen to the hub's HTTPS name (Twitch won't play on an IP address) ----------
  // It first asks the https address for /ping from this iPad: that only works if this iPad trusts the hub's
  // certificate and the name resolves here, so it never moves somewhere it can't load.
  function twitchHostOk(h) { return !isIpHost(h) && /\.[a-z]{2,}$/i.test(h) && !/\.local$/i.test(h); }
  function isIpHost(h) { return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.indexOf(':') >= 0; }
  var httpsTried = 0;
  function httpsTarget() {
    var hs = cfg && cfg.https, names = (hs && hs.names) || [], h = location.hostname, want = h.replace(/\./g, '-') + '.sslip.io', i;
    if (!hs || !names.length) return '';
    var url = function (n) { return 'https://' + n + ':' + hs.port; };
    for (i = 0; i < names.length; i++) if (names[i] === want) return url(want);          // same IP, as a name
    for (i = 0; i < names.length; i++) if (/\.sslip\.io$/i.test(names[i])) return url(names[i]); // opened by server name (e.g. homer.local): use the hub's IP name
    for (i = 0; i < names.length; i++) if (/\.[a-z]{2,}$/i.test(names[i]) && !/\.local$/i.test(names[i])) return url(names[i]); // a name added with -HttpsName
    return '';
  }
  // Work out WHY the https name didn't open, without touching the iPad:
  //  A) http://<name>:8080/ping  -> does the name resolve on this network?
  //  B) https://<hub ip>:8443/ping -> is port 8443 reachable and the certificate trusted?
  function probe(url, cb) {
    var x = new XMLHttpRequest(), done = false;
    var fin = function (ok) { if (!done) { done = true; cb(ok); } };
    try { x.open('GET', url + '/ping?_=' + Date.now(), true); x.timeout = 8000; } catch (e) { return fin(false); }
    x.onreadystatechange = function () { if (x.readyState === 4) fin(x.status === 200); };
    x.ontimeout = function () { fin(false); };
    try { x.send(); } catch (e2) { fin(false); }
  }
  function httpsDiagnose(target) {
    var m = /^https:\/\/([^:\/]+):(\d+)/.exec(target), name = m[1], hport = m[2];
    var ipm = /^(\d+)-(\d+)-(\d+)-(\d+)\.sslip\.io$/.exec(name), ip = ipm ? ipm.slice(1).join('.') : '';
    var webPort = location.protocol === 'http:' ? (location.port || '80') : '8080';
    probe('http://' + name + ':' + webPort, function (dnsOk) {
      if (!ip) return report('HTTPS: could not reach ' + target + ' (name works on this network: ' + (dnsOk ? 'yes' : 'NO') + ') - staying on ' + location.host);
      probe('https://' + ip + ':' + hport, function (tlsOk) {
        var why = !dnsOk && tlsOk ? 'this network will not look up ' + name + ' (router/DNS blocks sslip.io names pointing at local addresses - allow sslip.io as a DNS rebind exception, or use -HttpsName)'
          : dnsOk && !tlsOk ? 'the name works, but https on port ' + hport + ' fails: this iPad does not trust the War Room Hub CA (Settings > General > About > Certificate Trust Settings) or port ' + hport + ' is blocked'
          : !dnsOk && !tlsOk ? 'BOTH the name lookup and https://' + ip + ':' + hport + ' fail (DNS blocked AND certificate not trusted / port blocked)'
          : 'the name and https by IP both work separately - try the HTTPS button again';
        report('HTTPS check from ' + location.host + ': ' + why + ' - staying put');
      });
    });
  }

  function goHttpsName(auto) {
    var target = httpsTarget();
    if (!target) { if (!auto) report('HTTPS: no usable name for ' + location.host + ' (hub names: ' + (((cfg && cfg.https && cfg.https.names) || []).join(', ') || 'none - run install-windows.ps1 -RenewHttps') + ')'); return; }
    if (location.protocol + '//' + location.host === target) return;
    if (auto && Date.now() - httpsTried < 10 * 60000) return;
    httpsTried = Date.now();
    var x = new XMLHttpRequest();
    x.open('GET', target + '/ping?_=' + Date.now(), true); x.timeout = 8000;
    x.onreadystatechange = function () {
      if (x.readyState !== 4) return;
      if (x.status === 200) { report('HTTPS: moving to ' + target + location.pathname, true); setTimeout(function () { location.replace(target + location.pathname); }, 600); }
      else httpsDiagnose(target);
    };
    try { x.send(); } catch (e) { report('HTTPS: ' + e.message); }
  }

  // Before reloading, make sure (1) the hub answers and (2) the code we'd reload into actually
  // compiles on THIS iPad's Safari. If it doesn't, stay on the working page and report it,
  // rather than reloading into a page that can't run (which would need someone to touch the iPad).
  var refusedAt = 0;
  function parseProblem(src) { try { new Function(src); return ''; } catch (e) { return String((e && e.message) || e); } }
  function safeReload() {
    if (reloading || (refusedAt && Date.now() - refusedAt < 30 * 60000)) return;
    reloading = true;
    var retry = function () { reloading = false; setTimeout(safeReload, 15000); };
    xhr('GET', '/ping', function () {
      xhr('GET', '/display.js', function (js) {
        var bad = parseProblem(js);
        if (bad) return refuse('display.js', bad);
        xhr('GET', location.pathname, function (html) {
          var m = html.match(/<script>([\s\S]*?)<\/script>/), bad2 = m ? parseProblem(m[1]) : '';
          if (bad2) return refuse('display.html', bad2);
          location.reload(true);
        }, retry);
      }, retry);
    }, retry);
  }
  function refuse(file, msg) {
    reloading = false; refusedAt = Date.now();
    report('The new ' + file + " won't run on this iPad, so it is staying on the current version: " + msg);
  }
  function report(msg, info) {
    try {
      var x = new XMLHttpRequest();
      x.open('POST', '/api/public/jserror', true); x.setRequestHeader('Content-Type', 'application/json');
      x.send(JSON.stringify({ path: location.pathname, msg: String(msg).slice(0, 300), src: 'display.js', line: 0, info: info ? 1 : 0 }));
    } catch (e) { /* ignore */ }
  }
  function updateClock(serverNow) {
    var off = serverNow - Date.now();
    if (!haveOffset || Math.abs(off - serverOffset) > 400) { serverOffset = off; haveOffset = true; }
  }

  function handle(evName, raw) {
    lastMsg = Date.now(); window.__wrLastMsg = lastMsg;
    removeClass(body, 'offline');
    backoff = 1000;
    var data;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (evName === 'config') {
      if (bootVersion === null) bootVersion = data.version;
      else if (data.version !== bootVersion) safeReload();
      updateClock(data.serverNow);
      if (data.tzOffsets) for (var k in data.tzOffsets) serverTz[k] = data.tzOffsets[k];
      var rebuild = !cfg || JSON.stringify(cfg.layout) !== JSON.stringify(data.layout) || timerColorKey(cfg) !== timerColorKey(data);
      cfg = data;
      var disp = data.display || {};
      soundMuted = !!disp.muted;
      soundVolume = disp.volume != null ? disp.volume : 80;
      applyMediaSound();
      if (!reportedSound) setSoundState(soundState);
      var wasSleeping = hasClass(body, 'sleeping');
      toggleClass(body, 'sleeping', !!disp.sleep);
      if (wasSleeping !== !!disp.sleep) mediaVisibility();
      addClass(body, 'ready');
      // already on https but by IP address: Twitch can't play here, so move to the hub's name (checks first)
      if (location.protocol === 'https:' && !twitchHostOk(location.hostname)) setTimeout(function () { goHttpsName(true); }, 3000);
      if (rebuild) build(); else tick();
      updateSaver();
      document.title = (data.display && data.display.name) || 'War Room';
    } else if (evName === 'ping') {
      updateClock(data.serverNow);
      if (data.tzOffsets) for (var z in data.tzOffsets) serverTz[z] = data.tzOffsets[z];
    } else if (evName === 'identify') {
      identify(data);
    } else if (evName === 'gohttps') {
      goHttpsName(false);
    } else if (evName === 'reload') {
      safeReload();
    } else if (evName === 'testsound') {
      // Admin's "Test sound": play a chime and show a speaker so you can see it arrived
      playSound(data.sound || 'chime');
      addClass(body, 'testing'); setTimeout(function () { removeClass(body, 'testing'); }, 2500);
    }
  }
  function timerColorKey(c) {
    var s = '';
    if (c && c.timers) for (var k in c.timers) s += k + c.timers[k].color + c.timers[k].name + ';';
    return s;
  }

  function connect() {
    clearTimeout(reconnectT);
    pending = false;
    if (es) { try { es.close(); } catch (e) { /* ignore */ } es = null; }
    if (MIRROR) { pollMirror(); return; }
    if (!window.EventSource) { $('boot').innerHTML = 'BROWSER TOO OLD'; return; }
    var url;
    if (PREVIEW) {
      url = '/events?preview=' + encodeURIComponent(PREVIEW);
      if (qparam('saver')) url += '&saver=' + encodeURIComponent(qparam('saver')) + '&col=' + (qparam('col') || 0) + '&row=' + (qparam('row') || 0);
    } else url = '/events?id=' + encodeURIComponent(DISPLAY_ID) + '&screen=' + screen.width + 'x' + screen.height;
    reportedSound = false; // tell the (possibly restarted) server our sound state again
    es = new EventSource(url);
    lastMsg = Date.now();
    each(['config', 'ping', 'identify', 'reload', 'testsound', 'gohttps'], function (name) {
      es.addEventListener(name, function (e) { handle(name, e.data); }, false);
    });
    es.onerror = function () {
      addClass(body, 'offline');
      if (es && es.readyState === 2) scheduleReconnect(); // Safari sometimes gives up on its own
    };
  }
  // Admin thumbnails poll every 2s: browsers allow only ~6 open connections per
  // server, so six live SSE previews would starve the admin page itself.
  function pollMirror() {
    xhr('GET', '/api/public/mirror/' + encodeURIComponent(MIRROR), function (txt) { handle('config', txt); setTimeout(pollMirror, 2000); },
      function () { addClass(body, 'offline'); setTimeout(pollMirror, 5000); });
  }
  function scheduleReconnect() {
    if (pending) return;
    pending = true;
    reconnectT = setTimeout(function () { pending = false; connect(); }, backoff);
    backoff = Math.min(backoff * 2, 30000);
  }
  // Watchdog: catches silent failures (common after Wi-Fi drops on iOS).
  setInterval(function () {
    if (!MIRROR && Date.now() - lastMsg > 40000) { addClass(body, 'offline'); scheduleReconnect(); }
  }, 5000);
  // Daily refresh around 4am (if the server is up) to keep old Safari tidy.
  setInterval(function () {
    // Off by default: every reload needs a tap on the iPad before sounds work again
    if (cfg && cfg.dailyRefresh && Date.now() - pageLoadedAt > 20 * 3600 * 1000 && new Date().getHours() === 4 && !saverOn) safeReload();
  }, 10 * 60 * 1000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && Date.now() - lastMsg > 20000) connect();
  }, false);
  window.addEventListener('pageshow', function (e) { if (e.persisted) connect(); }, false);
  window.addEventListener('online', function () { connect(); }, false);

  // Ticking: 10x a second; the DOM only changes when text changes.
  setInterval(function () { tick(); }, 100);

  if (MIRROR) addClass(body, 'mirror');
  if (!DISPLAY_ID && !PREVIEW && !MIRROR) $('boot').innerHTML = 'OPEN /d/1 ... /d/6';
  else connect();
})();
