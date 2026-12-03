// Shared by the admin and people's pages: turn "Fortnite event 12/5/26 @ 1:20pm ET" into a date, time and timezone.
const TZ_WORDS = {
  et: 'America/New_York', est: 'America/New_York', edt: 'America/New_York', eastern: 'America/New_York',
  ct: 'America/Chicago', cst: 'America/Chicago', cdt: 'America/Chicago', central: 'America/Chicago',
  mt: 'America/Denver', mst: 'America/Denver', mdt: 'America/Denver', mountain: 'America/Denver',
  pt: 'America/Los_Angeles', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles', pacific: 'America/Los_Angeles',
  akt: 'America/Anchorage', hst: 'Pacific/Honolulu', utc: 'UTC', gmt: 'UTC', z: 'UTC', bst: 'Europe/London', uk: 'Europe/London',
  cet: 'Europe/Paris', cest: 'Europe/Paris', eet: 'Europe/Athens', ist: 'Asia/Kolkata', sgt: 'Asia/Singapore', hkt: 'Asia/Hong_Kong',
  jst: 'Asia/Tokyo', kst: 'Asia/Seoul', aest: 'Australia/Sydney', aedt: 'Australia/Sydney', aet: 'Australia/Sydney',
  acst: 'Australia/Adelaide', acdt: 'Australia/Adelaide', awst: 'Australia/Perth', nzst: 'Pacific/Auckland', nzdt: 'Pacific/Auckland', nzt: 'Pacific/Auckland',
  brt: 'America/Sao_Paulo'
};
const US_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
const MON = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const WDAY = ['sun','mon','tue','wed','thu','fri','sat'];
function tzOffsetMs(tz, ms){
  const p = {}; for (const x of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(ms))) p[x.type] = +x.value;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
function wallToMs(y, mo, d, h, mi, tz){ // a wall-clock time in a timezone -> a moment
  let ms = Date.UTC(y, mo, d, h, mi); ms -= tzOffsetMs(tz, ms); ms = Date.UTC(y, mo, d, h, mi) - tzOffsetMs(tz, ms); return ms;
}
function nowIn(tz){ const o = tzOffsetMs(tz, Date.now()); const d = new Date(Date.now() + o); return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay() }; }
function parseEvent(text, swap, local){
  local = local || (typeof S !== 'undefined' && S && S.settings && S.settings.timezone) || 'UTC';
  let t = ' ' + String(text || '') + ' ', tz = '', h = null, mi = 0, y = null, mo = null, d = null, ambiguous = false;
  const cut = re => { const m = t.match(re); if (m) t = t.replace(m[0], ' '); return m; };
  // timezone: IANA name, abbreviation, or Eastern/Pacific…
  let m = cut(/\b([A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/);
  if (m) tz = m[1];
  else {
    m = cut(/\b(eastern|central|mountain|pacific)(\s+(standard|daylight))?(\s+time)?\b/i) || cut(/\b(et|est|edt|ct|cst|cdt|mt|mst|mdt|pt|pst|pdt|akt|hst|utc|gmt|bst|uk|cet|cest|eet|ist|sgt|hkt|jst|kst|aest|aedt|aet|acst|acdt|awst|nzst|nzdt|nzt|brt|z)\b/i);
    if (m) tz = TZ_WORDS[m[1].toLowerCase()];
  }
  if (!tz) tz = local;
  // time: 1:20pm, 1pm, 13:20, noon, midnight
  if ((m = cut(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\b/i))) { h = (+m[1] % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0); mi = +(m[2] || 0); }
  else if ((m = cut(/\b([01]?\d|2[0-3])[:h.]([0-5]\d)\b(?![\/.-]\d)/))) { h = +m[1]; mi = +m[2]; }
  else if ((m = cut(/\bnoon\b/i))) h = 12;
  else if ((m = cut(/\bmidnight\b/i))) h = 0;
  // date
  const today = nowIn(local); // "tomorrow", "Friday": counted from your day
  if ((m = cut(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/))) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; }
  else if ((m = cut(/\b(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?\b/))) {
    let a = +m[1], b = +m[2];
    const usFirst = US_ZONES.includes(tz); // Americans write month first
    let monthFirst = a > 12 ? false : b > 12 ? true : usFirst;
    ambiguous = a <= 12 && b <= 12 && a !== b;
    if (ambiguous && swap) monthFirst = !monthFirst;
    if (monthFirst) { mo = a - 1; d = b; } else { d = a; mo = b - 1; }
    if (m[3]) y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
  }
  else if ((m = cut(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(' + MON.join('|') + ')[a-z]*\\.?(?:,?\\s+(\\d{4}))?\\b', 'i')))) { d = +m[1]; mo = MON.indexOf(m[2].toLowerCase().slice(0, 3)); if (m[3]) y = +m[3]; }
  else if ((m = cut(new RegExp('\\b(' + MON.join('|') + ')[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b', 'i')))) { mo = MON.indexOf(m[1].toLowerCase().slice(0, 3)); d = +m[2]; if (m[3]) y = +m[3]; }
  else if ((m = cut(/\btoday\b/i))) { y = today.y; mo = today.mo; d = today.d; }
  else if ((m = cut(/\btomorrow\b/i))) { const x = new Date(Date.UTC(today.y, today.mo, today.d + 1)); y = x.getUTCFullYear(); mo = x.getUTCMonth(); d = x.getUTCDate(); }
  else if ((m = cut(new RegExp('\\b(next\\s+)?(' + WDAY.join('|') + ')[a-z]*\\b', 'i')))) {
    let add = (WDAY.indexOf(m[2].toLowerCase().slice(0, 3)) - today.wd + 7) % 7; if (add === 0 || m[1]) add += add === 0 ? 7 : 0;
    const x = new Date(Date.UTC(today.y, today.mo, today.d + add)); y = x.getUTCFullYear(); mo = x.getUTCMonth(); d = x.getUTCDate();
  }
  if (mo == null || !(d >= 1 && d <= 31) || !(mo >= 0 && mo <= 11)) return { error: 'No date found — try something like 12/5/26, 5 Dec or tomorrow.' };
  if (h == null) h = 0;
  if (y == null) { y = today.y; if (wallToMs(y, mo, d, h, mi, tz) < Date.now()) y++; } // no year: the next one coming up
  const label = t.replace(/[@,]|\b(at|on|@)\b/gi, ' ').replace(/\s+/g, ' ').trim() || 'Countdown';
  const ms = wallToMs(y, mo, d, h, mi, tz);
  return { label, tz, ms, ambiguous, target: `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
}
function fmtIn(ms, tz){
  const base = new Intl.DateTimeFormat('en-AU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
  let zone = (new Intl.DateTimeFormat('en-AU', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName') || {}).value || '';
  if (/^GMT[+-]/.test(zone)) { const us = (new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(ms)).find(x => x.type === 'timeZoneName') || {}).value; if (us && !/^GMT[+-]/.test(us)) zone = us; }
  return base + ' ' + zone;
}
const zoneName = tz => tz === 'UTC' ? 'UTC' : tz.split('/').pop().replace(/_/g, ' ');
function untilText(ms){
  let s = Math.round((ms - Date.now()) / 1000); if (s <= 0) return 'that time has already passed';
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return 'in ' + [d ? d + (d === 1 ? ' day' : ' days') : '', h ? h + (h === 1 ? ' hour' : ' hours') : '', !d && m ? m + ' min' : ''].filter(Boolean).join(' ');
}
