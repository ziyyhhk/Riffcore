// Pure monthly/yearly listening-recap core. No DOM, no dependencies.
// Browser: window.RiffRecapCore. Node (incl. ESM default import): module.exports.
// Play rule: an entry counts as a play iff playedSec >= minPlayedSec (default
// 30), or playedSec >= minFraction * durationSec (default 0.5), or
// endedNaturally. Minutes credit playedSec (fallback: durationSec when
// playedSec is missing and the track ended naturally), rounded to 2dp.
// Periods use UTC-safe shifted-time math: shifted = ts + tzOffsetMin*60000
// (default 0 = UTC; +120 is UTC+2, -300 is UTC-5), then UTC fields are read.
// Ties are deterministic: plays desc, then most-recent ts desc, then name asc.
(function (global) {
  'use strict';

  var MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  var DEFAULT_MIN_PLAYED_SEC = 30;
  var DEFAULT_MIN_FRACTION = 0.5;
  var DEFAULT_TOP_LIMIT = 10;

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function toFiniteNumber(v) {
    if (isFiniteNumber(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      var n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  }

  function toTs(v) {
    if (v instanceof Date) return v.getTime();
    return toFiniteNumber(v);
  }

  function pickOpt(opts, names) {
    if (!opts || typeof opts !== 'object') return undefined;
    for (var i = 0; i < names.length; i++) {
      if (Object.prototype.hasOwnProperty.call(opts, names[i]) && opts[names[i]] !== undefined) {
        return opts[names[i]];
      }
    }
    return undefined;
  }

  function resolveMinPlayedSec(opts) {
    var v = pickOpt(opts, ['minPlayedSec', 'minPlaySec', 'minSeconds', 'minPlaySeconds']);
    if (v === null) return Infinity; // explicit opt-out of the seconds rule
    var n = toFiniteNumber(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_PLAYED_SEC;
  }

  function resolveMinFraction(opts) {
    var v = pickOpt(opts, ['minFraction', 'minPlayFraction', 'fraction']);
    if (v === null) return Infinity; // explicit opt-out of the fraction rule
    var n = toFiniteNumber(v);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_MIN_FRACTION;
  }

  function resolveTzOffsetMin(opts) {
    var v = pickOpt(opts, ['tzOffsetMin', 'tzOffsetMinutes', 'timezoneOffsetMin', 'timezoneOffsetMinutes']);
    var n = toFiniteNumber(v);
    return Number.isFinite(n) ? n : 0;
  }

  function resolveTopLimit(opts, specificName) {
    var v = pickOpt(opts, [specificName, 'topLimit', 'limit']);
    if (v === Infinity) return Infinity;
    var n = toFiniteNumber(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : DEFAULT_TOP_LIMIT;
  }

  function resolveGeneratedAt(opts) {
    var v = pickOpt(opts, ['generatedAt', 'now']);
    if (v instanceof Date && Number.isFinite(v.getTime())) return v.toISOString();
    if (isFiniteNumber(v)) return new Date(v).toISOString();
    if (typeof v === 'string' && v.trim()) return v.trim();
    return new Date().toISOString();
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function cleanString(v) {
    if (v === null || v === undefined) return '';
    return String(v).trim();
  }

  function normalizeTrackId(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).trim();
    if (!s) return null;
    return typeof v === 'number' ? v : s;
  }

  function compareNameAsc(a, b) {
    var as = String(a);
    var bs = String(b);
    var al = as.toLowerCase();
    var bl = bs.toLowerCase();
    if (al < bl) return -1;
    if (al > bl) return 1;
    if (as < bs) return -1;
    if (as > bs) return 1;
    return 0;
  }

  // type: 'year'/'yearly' -> year, anything else (incl. missing) -> month.
  // month is 1-12 and rolls over (13 -> next January, 0 -> previous December).
  // Year periods always carry month:null. Missing year/month use current UTC.
  function normalizePeriod(input) {
    var p = input && typeof input === 'object' ? input : {};
    var rawType = typeof p.type === 'string' ? p.type.toLowerCase().trim() : '';
    var type = rawType === 'year' || rawType === 'yearly' ? 'year' : 'month';
    var now = new Date();
    var yearNum = toFiniteNumber(p.year);
    var year = Number.isFinite(yearNum) ? Math.trunc(yearNum) : now.getUTCFullYear();
    if (type === 'year') return { type: 'year', year: year, month: null };
    var monthNum = toFiniteNumber(p.month);
    var monthRaw = Number.isFinite(monthNum) ? Math.trunc(monthNum) : now.getUTCMonth() + 1;
    var total = year * 12 + (monthRaw - 1);
    var ny = Math.floor(total / 12);
    return { type: 'month', year: ny, month: total - ny * 12 + 1 };
  }

  function periodLabel(periodInput) {
    var p = normalizePeriod(periodInput);
    if (p.type === 'year') return 'Your ' + p.year + ' Yearly Recap';
    return MONTH_NAMES[p.month - 1] + ' ' + p.year + ' Monthly Recap';
  }

  function shiftPeriod(periodInput, delta) {
    var p = normalizePeriod(periodInput);
    if (p.type === 'year') return { type: 'year', year: p.year + delta, month: null };
    var total = p.year * 12 + (p.month - 1) + delta;
    var ny = Math.floor(total / 12);
    return { type: 'month', year: ny, month: total - ny * 12 + 1 };
  }

  function previousPeriod(periodInput) { return shiftPeriod(periodInput, -1); }
  function nextPeriod(periodInput) { return shiftPeriod(periodInput, 1); }

  function shiftedDate(ts, tzOffsetMin) {
    return new Date(ts + tzOffsetMin * 60000);
  }

  function periodContainsTs(ts, period, tzOffsetMin) {
    var d = shiftedDate(ts, tzOffsetMin);
    if (!Number.isFinite(d.getTime())) return false;
    if (period.type === 'year') return d.getUTCFullYear() === period.year;
    return d.getUTCFullYear() === period.year && d.getUTCMonth() + 1 === period.month;
  }

  function shiftedDateKey(ts, tzOffsetMin) {
    var d = shiftedDate(ts, tzOffsetMin);
    var y = d.getUTCFullYear();
    var ys = y >= 0 && y <= 9999 ? String(y).padStart(4, '0') : String(y);
    var m = String(d.getUTCMonth() + 1).padStart(2, '0');
    var day = String(d.getUTCDate()).padStart(2, '0');
    return ys + '-' + m + '-' + day;
  }

  function inPeriod(entry, periodInput, opts) {
    if (!entry || typeof entry !== 'object') return false;
    var ts = toTs(entry.ts);
    if (!Number.isFinite(ts)) return false;
    return periodContainsTs(ts, normalizePeriod(periodInput), resolveTzOffsetMin(opts));
  }

  function isQualifyingPlay(entry, opts) {
    if (!entry || typeof entry !== 'object') return false;
    if (entry.endedNaturally) return true;
    var playedNum = toFiniteNumber(entry.playedSec);
    var played = Number.isFinite(playedNum) && playedNum > 0 ? playedNum : 0;
    if (played >= resolveMinPlayedSec(opts)) return true;
    var duration = toFiniteNumber(entry.durationSec);
    var fraction = resolveMinFraction(opts);
    return Number.isFinite(fraction) && Number.isFinite(duration) && duration > 0 &&
      played >= duration * fraction;
  }

  function effectiveSeconds(entry) {
    var played = toFiniteNumber(entry.playedSec);
    if (Number.isFinite(played)) return played > 0 ? played : 0;
    var duration = toFiniteNumber(entry.durationSec);
    return entry.endedNaturally && Number.isFinite(duration) && duration > 0 ? duration : 0;
  }

  function compareTrackGroups(a, b) {
    if (b.plays !== a.plays) return b.plays - a.plays;
    if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
    var c = compareNameAsc(a.title, b.title);
    if (c) return c;
    c = compareNameAsc(a.artist, b.artist);
    if (c) return c;
    c = compareNameAsc(a.album, b.album);
    if (c) return c;
    return compareNameAsc(a.trackId === null ? '' : String(a.trackId), b.trackId === null ? '' : String(b.trackId));
  }

  function compareArtistGroups(a, b) {
    if (b.plays !== a.plays) return b.plays - a.plays;
    if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
    return compareNameAsc(a.artist, b.artist);
  }

  function compareAlbumGroups(a, b) {
    if (b.plays !== a.plays) return b.plays - a.plays;
    if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
    var c = compareNameAsc(a.album, b.album);
    if (c) return c;
    return compareNameAsc(a.artist, b.artist);
  }

  function compareDayGroups(a, b) {
    if (b.plays !== a.plays) return b.plays - a.plays;
    if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
    return compareNameAsc(a.date, b.date);
  }

  function emptyRecap(periodInput, opts) {
    var period = normalizePeriod(periodInput);
    return {
      period: period,
      type: period.type,
      label: periodLabel(period),
      totalMinutes: 0,
      totalPlays: 0,
      uniqueTracks: 0,
      uniqueArtists: 0,
      topTracks: [],
      topArtists: [],
      topAlbums: [],
      bestDay: null,
      activeDays: 0,
      generatedAt: resolveGeneratedAt(opts)
    };
  }

  // opts: {tzOffsetMin=0, minPlayedSec=30, minFraction=0.5, topLimit=10
  //        (or topTracksLimit/topArtistsLimit/topAlbumsLimit), now/generatedAt}
  // Only qualifying plays inside the period count toward anything below.
  // Display names are taken from the most recent qualifying play in a group;
  // blank artists/albums are excluded from topArtists/topAlbums/uniques.
  function computeRecap(history, periodInput, opts) {
    var options = opts && typeof opts === 'object' ? opts : {};
    var period = normalizePeriod(periodInput);
    var tzOffsetMin = resolveTzOffsetMin(options);
    var list = Array.isArray(history) ? history : [];

    var trackMap = new Map();
    var artistMap = new Map();
    var albumMap = new Map();
    var dayMap = new Map();
    var totalPlays = 0;
    var totalSeconds = 0;

    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || typeof entry !== 'object') continue;
      var ts = toTs(entry.ts);
      if (!Number.isFinite(ts)) continue;
      if (!periodContainsTs(ts, period, tzOffsetMin)) continue;
      if (!isQualifyingPlay(entry, options)) continue;

      var seconds = effectiveSeconds(entry);
      totalPlays += 1;
      totalSeconds += seconds;

      var title = cleanString(entry.title) || 'Unknown Title';
      var artistRaw = cleanString(entry.artist);
      var artist = artistRaw || 'Unknown Artist';
      var albumRaw = cleanString(entry.album);
      var album = albumRaw || 'Unknown Album';
      var trackId = normalizeTrackId(entry.trackId);

      var trackKey = trackId !== null
        ? 'id:' + String(trackId)
        : 'meta:' + title.toLowerCase() + '|' + artistRaw.toLowerCase() + '|' + albumRaw.toLowerCase();
      var track = trackMap.get(trackKey);
      if (!track) {
        track = { title: title, artist: artist, album: album, plays: 0, seconds: 0, trackId: trackId, lastTs: ts };
        trackMap.set(trackKey, track);
      }
      track.plays += 1;
      track.seconds += seconds;
      if (ts >= track.lastTs) {
        track.lastTs = ts;
        track.title = title;
        track.artist = artist;
        track.album = album;
        if (track.trackId === null && trackId !== null) track.trackId = trackId;
      }

      if (artistRaw) {
        var artistKey = artistRaw.toLowerCase();
        var artistGroup = artistMap.get(artistKey);
        if (!artistGroup) {
          artistGroup = { artist: artistRaw, plays: 0, lastTs: ts };
          artistMap.set(artistKey, artistGroup);
        }
        artistGroup.plays += 1;
        if (ts >= artistGroup.lastTs) {
          artistGroup.lastTs = ts;
          artistGroup.artist = artistRaw;
        }
      }

      if (albumRaw) {
        var albumKey = albumRaw.toLowerCase() + '|' + artistRaw.toLowerCase();
        var albumGroup = albumMap.get(albumKey);
        if (!albumGroup) {
          albumGroup = { album: albumRaw, artist: artist, plays: 0, lastTs: ts };
          albumMap.set(albumKey, albumGroup);
        }
        albumGroup.plays += 1;
        if (ts >= albumGroup.lastTs) {
          albumGroup.lastTs = ts;
          albumGroup.album = albumRaw;
          albumGroup.artist = artist;
        }
      }

      var dateKey = shiftedDateKey(ts, tzOffsetMin);
      var dayGroup = dayMap.get(dateKey);
      if (!dayGroup) {
        dayGroup = { date: dateKey, plays: 0, lastTs: ts };
        dayMap.set(dateKey, dayGroup);
      }
      dayGroup.plays += 1;
      if (ts > dayGroup.lastTs) dayGroup.lastTs = ts;
    }

    var topTracksLimit = resolveTopLimit(options, 'topTracksLimit');
    var topArtistsLimit = resolveTopLimit(options, 'topArtistsLimit');
    var topAlbumsLimit = resolveTopLimit(options, 'topAlbumsLimit');

    var topTracks = Array.from(trackMap.values())
      .sort(compareTrackGroups)
      .slice(0, topTracksLimit)
      .map(function (g) {
        return { title: g.title, artist: g.artist, album: g.album, plays: g.plays, minutes: round2(g.seconds / 60), trackId: g.trackId };
      });
    var topArtists = Array.from(artistMap.values())
      .sort(compareArtistGroups)
      .slice(0, topArtistsLimit)
      .map(function (g) { return { artist: g.artist, plays: g.plays }; });
    var topAlbums = Array.from(albumMap.values())
      .sort(compareAlbumGroups)
      .slice(0, topAlbumsLimit)
      .map(function (g) { return { album: g.album, artist: g.artist, plays: g.plays }; });

    var bestDay = null;
    if (dayMap.size > 0) {
      var best = Array.from(dayMap.values()).sort(compareDayGroups)[0];
      bestDay = { date: best.date, plays: best.plays };
    }

    return {
      period: period,
      type: period.type,
      label: periodLabel(period),
      totalMinutes: round2(totalSeconds / 60),
      totalPlays: totalPlays,
      uniqueTracks: trackMap.size,
      uniqueArtists: artistMap.size,
      topTracks: topTracks,
      topArtists: topArtists,
      topAlbums: topAlbums,
      bestDay: bestDay,
      activeDays: dayMap.size,
      generatedAt: resolveGeneratedAt(options)
    };
  }

  var api = {
    normalizePeriod: normalizePeriod,
    inPeriod: inPeriod,
    computeRecap: computeRecap,
    previousPeriod: previousPeriod,
    nextPeriod: nextPeriod,
    periodLabel: periodLabel,
    emptyRecap: emptyRecap,
    isQualifyingPlay: isQualifyingPlay,
    qualifiesAsPlay: isQualifyingPlay
  };

  global.RiffRecapCore = api;
  if (typeof window !== 'undefined') window.RiffRecapCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
