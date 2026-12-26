// Pure daily-streak rules: one FULL song per day keeps a streak alive.
// Full song = durationSec >= 30 AND (endedNaturally === true OR playedSec >= 90% of durationSec).
// Kept separate from app.js so it can be unit-tested with node --test without a DOM.
//
// Entry shape (canonical): { ts, durationSec, playedSec, endedNaturally }
//   ts: ms epoch (or Date / ISO string). Aliases playedAt/timestamp/endedAt/time are also read.
//   Entries with a valid `dayKey` ('YYYY-MM-DD') and no timestamp use that day directly.
//   durationSec/listenedSec aliases: `duration` for durationSec, `listenedSec` for playedSec.
//
// Timezone: tzOffsetMin is minutes to ADD to UTC to get local wall time
//   (UTC+2 => 120, UTC-5 => -300, i.e. the opposite sign of Date#getTimezoneOffset()).
//   All day math happens in that fixed-offset frame via UTC getters, never the host timezone.
//
// States returned by computeStreak():
//   'active'   qualified today; count = consecutive days ending today.
//   'at-risk'  not yet today, but qualified yesterday; count = consecutive days ending yesterday.
//   'dead'     missed >= 1 full day (last qualified before yesterday); count 0.
//   'none'     no qualifying day in history at all; count 0.
// expiresDayKey / nextDeadlineTs describe a live streak only (null for dead/none):
//   expiresDayKey  = last day the user can still qualify to keep the count intact
//                    (tomorrow when active, today when at-risk).
//   nextDeadlineTs = first instant after that day ends, in the same tz frame
//                    (start of expiresDayKey + 1 day).
(function (global) {
  'use strict';

  var MIN_FULL_SONG_SEC = 30;
  var FULL_SONG_FRACTION = 0.9;
  var DAY_MS = 86400000;

  function toOffsetMinutes(tzOffsetMin) {
    var n = Number(tzOffsetMin);
    return Number.isFinite(n) ? n : 0;
  }

  function toMs(ts) {
    if (ts instanceof Date) return ts.getTime();
    if (typeof ts === 'number') return ts;
    if (typeof ts === 'string') {
      var s = ts.trim();
      if (s === '') return NaN;
      if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
      return Date.parse(s);
    }
    if (ts != null) return Number(ts);
    return NaN;
  }

  function pad(n, width) {
    var s = String(Math.abs(n));
    while (s.length < width) s = '0' + s;
    return (n < 0 ? '-' : '') + s;
  }

  function formatUtcDay(ms) {
    var d = new Date(ms);
    return pad(d.getUTCFullYear(), 4) + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2);
  }

  // 'YYYY-MM-DD' in the fixed-offset frame; null for an invalid timestamp.
  function dayKey(ts, tzOffsetMin) {
    if (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ts.trim())) {
      return parseDayKey(ts.trim()) != null ? ts.trim() : null;
    }
    var ms = toMs(ts);
    if (!Number.isFinite(ms)) return null;
    return formatUtcDay(ms + toOffsetMinutes(tzOffsetMin) * 60000);
  }

  // UTC-midnight ms for a dayKey in the shifted frame, or null if not a real calendar day.
  function parseDayKey(key) {
    if (typeof key !== 'string') return null;
    var m = key.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var ms = Date.UTC(y, mo - 1, d);
    var check = new Date(ms);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
    return ms;
  }

  function isValidDayKey(key) {
    return parseDayKey(key) != null;
  }

  function addDaysToDayKey(key, delta) {
    var ms = parseDayKey(key);
    if (ms == null) return null;
    return formatUtcDay(ms + delta * DAY_MS);
  }

  function dayStartTs(key, tzOffsetMin) {
    var ms = parseDayKey(key);
    if (ms == null) return null;
    return ms - toOffsetMinutes(tzOffsetMin) * 60000;
  }

  function numOrNull(v) {
    if (v == null || v === '') return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function qualifies(entry) {
    if (!entry || typeof entry !== 'object') return false;
    var durationSec = numOrNull(entry.durationSec != null ? entry.durationSec : entry.duration);
    if (durationSec == null || durationSec < MIN_FULL_SONG_SEC) return false;
    if (entry.endedNaturally === true) return true;
    var playedSec = numOrNull(entry.playedSec != null ? entry.playedSec : entry.listenedSec);
    if (playedSec == null) return false;
    // Small epsilon so an exact 90% listen is not lost to binary floating point.
    return playedSec >= FULL_SONG_FRACTION * durationSec - 1e-9;
  }

  function entryTimestamp(entry) {
    if (!entry || typeof entry !== 'object') return null;
    var fields = ['ts', 'playedAt', 'timestamp', 'endedAt', 'played_at', 'time', 'at'];
    for (var i = 0; i < fields.length; i++) {
      var v = entry[fields[i]];
      if (v != null && !(typeof v === 'string' && v.trim() === '')) return v;
    }
    if (entry.date instanceof Date) return entry.date;
    return null;
  }

  function entryDayKey(entry, tzOffsetMin) {
    var ts = entryTimestamp(entry);
    if (ts != null) return dayKey(ts, tzOffsetMin);
    if (entry && isValidDayKey(entry.dayKey)) return entry.dayKey;
    if (entry && typeof entry.date === 'string' && isValidDayKey(entry.date.trim())) return entry.date.trim();
    return null;
  }

  function tzFromOpts(opts) {
    if (typeof opts === 'number') return toOffsetMinutes(opts);
    return opts ? toOffsetMinutes(opts.tzOffsetMin) : 0;
  }

  // Set of dayKeys (in opts.tzOffsetMin frame) with >= 1 full song. Non-array history => empty Set.
  function qualifyingDays(history, opts) {
    var tz = tzFromOpts(opts);
    var days = new Set();
    if (!Array.isArray(history)) return days;
    for (var i = 0; i < history.length; i++) {
      var entry = history[i];
      if (!qualifies(entry)) continue;
      var day = entryDayKey(entry, tz);
      if (day) days.add(day);
    }
    return days;
  }

  function computeStreak(history, opts) {
    var o = opts || {};
    var tz = tzFromOpts(o);
    var nowMs = toMs(o.now != null ? o.now : Date.now());
    if (!Number.isFinite(nowMs)) nowMs = Date.now();
    var today = dayKey(nowMs, tz);
    var yesterday = addDaysToDayKey(today, -1);

    // Future-dated days (clock skew / bad data) never count toward today's streak.
    var days = new Set();
    qualifyingDays(history, { tzOffsetMin: tz }).forEach(function (d) {
      if (d <= today) days.add(d);
    });

    if (days.size === 0) {
      return {
        count: 0,
        state: 'none',
        todayQualified: false,
        lastQualifiedDayKey: null,
        yesterdayQualified: false,
        expiresDayKey: null,
        nextDeadlineTs: null
      };
    }

    var last = null;
    days.forEach(function (d) {
      if (last == null || d > last) last = d;
    });

    var todayQualified = days.has(today);
    var yesterdayQualified = days.has(yesterday);

    function runEndingAt(anchor) {
      var count = 0;
      var cur = anchor;
      while (cur && days.has(cur)) {
        count++;
        cur = addDaysToDayKey(cur, -1);
      }
      return count;
    }

    var result;
    if (todayQualified) {
      var expiresActive = addDaysToDayKey(today, 1);
      result = {
        count: runEndingAt(today),
        state: 'active',
        todayQualified: true,
        lastQualifiedDayKey: last,
        yesterdayQualified: yesterdayQualified,
        expiresDayKey: expiresActive,
        nextDeadlineTs: dayStartTs(expiresActive, tz) + DAY_MS
      };
    } else if (yesterdayQualified) {
      result = {
        count: runEndingAt(yesterday),
        state: 'at-risk',
        todayQualified: false,
        lastQualifiedDayKey: last,
        yesterdayQualified: true,
        expiresDayKey: today,
        nextDeadlineTs: dayStartTs(today, tz) + DAY_MS
      };
    } else {
      result = {
        count: 0,
        state: 'dead',
        todayQualified: false,
        lastQualifiedDayKey: last,
        yesterdayQualified: false,
        expiresDayKey: null,
        nextDeadlineTs: null
      };
    }

    // Hour-based grace window: the streak stays lit for 24h after the last
    // full song, turns grey ("listen to keep it") from 24h to 48h, and dies
    // after 48h without a listen. Future-dated entries never count.
    var lastTs = null;
    if (Array.isArray(history)) {
      for (var j = 0; j < history.length; j++) {
        var entry = history[j];
        if (!qualifies(entry)) continue;
        var ts = toMs(entryTimestamp(entry));
        if (!Number.isFinite(ts) || ts > nowMs) continue;
        if (lastTs == null || ts > lastTs) lastTs = ts;
      }
    }
    if (lastTs != null) {
      var elapsed = nowMs - lastTs;
      if (elapsed >= 48 * 3600000) {
        result.state = 'dead';
        result.count = 0;
        result.expiresDayKey = null;
        result.nextDeadlineTs = null;
      } else if (elapsed >= 24 * 3600000) {
        result.state = 'at-risk';
        result.count = runEndingAt(last);
      } else {
        result.state = 'active';
      }
    }
    return result;
  }

  // Pure: never mutates `state`, the history, or `entry`; returns a fresh computeStreak() result.
  // `state` may be a history array (exact recompute), a { history: [...] } wrapper,
  // a previous computeStreak() result (its consecutive run is rebuilt from
  // count + lastQualifiedDayKey, then `entry` is applied), or null/undefined (empty).
  // opts: { now, tzOffsetMin }; now defaults to the entry's timestamp, then Date.now().
  function applyPlay(state, entry, opts) {
    var o = opts || {};
    var tz = tzFromOpts(o);
    var entryTs = entryTimestamp(entry);
    var now = o.now != null ? o.now : (entryTs != null ? entryTs : Date.now());

    if (state == null || Array.isArray(state) || Array.isArray(state.history)) {
      var history = Array.isArray(state) ? state : (state && state.history) || [];
      return computeStreak(history.concat([entry]), { now: now, tzOffsetMin: tz });
    }

    var pseudo = [];
    var count = state.count;
    if (isValidDayKey(state.lastQualifiedDayKey) && Number.isFinite(count) && count > 0) {
      for (var i = count - 1; i >= 0; i--) {
        var day = addDaysToDayKey(state.lastQualifiedDayKey, -i);
        pseudo.push({
          ts: dayStartTs(day, tz) + 3600000,
          durationSec: 60,
          playedSec: 60,
          endedNaturally: true
        });
      }
    }
    return computeStreak(pseudo.concat([entry]), { now: now, tzOffsetMin: tz });
  }

  var api = {
    dayKey: dayKey,
    qualifies: qualifies,
    qualifyingDays: qualifyingDays,
    computeStreak: computeStreak,
    applyPlay: applyPlay,
    MIN_FULL_SONG_SEC: MIN_FULL_SONG_SEC,
    FULL_SONG_FRACTION: FULL_SONG_FRACTION
  };

  global.RiffStreakCore = api;
  if (typeof window !== 'undefined') window.RiffStreakCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
