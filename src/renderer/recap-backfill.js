// One-time recap backfill for people who used Riff before the recap recorder
// existed. The recorder in modules/audio.js only logs plays from the moment it
// ships (and only listens over 15s). Existing installs already have months of
// listening in riff_track_stats / devsize_history, but no riff_recap_log, so
// the recap banner stayed empty. This module rebuilds recap entries from the
// local listening stats exactly once.
//
// Rules:
// - Only tracks that can be identified (title + id from history, favorites,
//   playlists, the last playback queue, my-wave/daily mixes) are included.
// - Play counts and listened milliseconds come from riff_track_stats, which is
//   the same data the app already used for "most played".
// - Timestamps are spread inside the window covered by the stats (between the
//   oldest lastPlayed and each track's lastPlayed). Entries are tagged
//   `estimated: true` so the UI can say so.
// - Real recorder entries win: a track's stats are reduced by the plays that
//   riff_recap_log already holds, so nothing is double counted.
// - Writes nothing unless at least 5 plays exist. Sets a one-shot flag after a
//   successful backfill, so it never runs twice.
(function (global) {
  'use strict';

  var FLAG_KEY = 'riff_recap_backfill_v1';
  var STATS_KEY = 'riff_track_stats';
  var HISTORY_KEY = 'devsize_history';
  var RECAP_KEY = 'riff_recap_log';
  var MAX_AGE_MS = 400 * 24 * 3600 * 1000;
  var MAX_ENTRIES = 10000;
  var DAY_MS = 24 * 3600 * 1000;

  function safeParse(raw, fallback) {
    if (raw === null || raw === undefined) return fallback;
    try {
      var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function normalizePlatform(value) {
    var p = String(value || '').trim().toLowerCase();
    if (p === 'youtube' || p === 'yt' || p === 'ytm' || p === 'ytmusic') return 'ytmusic';
    if (p === 'sc' || p === 'soundcloud') return 'soundcloud';
    return p || 'ytmusic';
  }

  function bareId(value) {
    var id = String(value || '').trim();
    if (!id) return '';
    var m = id.match(/^[a-z]+:(.+)$/i);
    if (m && /^(ytmusic|youtube|yt|soundcloud|sc|local|tiktok)$/i.test(id.split(':')[0])) {
      id = m[1];
    }
    return id;
  }

  function idOf(track) {
    if (!track || typeof track !== 'object') return '';
    var raw = track.id || track.videoId || track.youtubeId || track.resolvedYtId || track.video_id;
    return bareId(raw);
  }

  function canonicalId(track) {
    var id = idOf(track);
    if (!id) return '';
    return normalizePlatform(track.platform || track.source) + ':' + id;
  }

  function collectMetadata(sources) {
    var byCanonical = new Map();
    var byBare = new Map();
    var visited = 0;

    function visit(track) {
      if (!track || typeof track !== 'object' || Array.isArray(track)) return;
      var id = idOf(track);
      var title = track.title || track.name;
      if (!id || !title) return;
      var platform = normalizePlatform(track.platform || track.source);
      var meta = {
        id: id,
        trackId: platform + ':' + id,
        title: String(title),
        artist: String(track.artist || track.author || track.channel || ''),
        album: String(track.album || ''),
        cover: String(track.thumbnail || track.cover || track.albumArt || track.image || ''),
        duration: Number(track.duration) > 0 ? Number(track.duration) : 0,
        platform: platform
      };
      if (!byCanonical.has(meta.trackId)) byCanonical.set(meta.trackId, meta);
      if (!byBare.has(id)) byBare.set(id, meta);
    }

    function walk(node, depth) {
      if (!node || depth > 12 || visited > 60000) return;
      visited++;
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) walk(node[i], depth + 1);
        return;
      }
      if (typeof node !== 'object') return;
      // A node can be both a track and a container (a playlist has an id and a
      // title plus its own tracks), so record it and keep walking instead of
      // returning early.
      if (node.title && (node.id || node.videoId || node.resolvedYtId)) {
        visit(node);
      }
      for (var key in node) {
        if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
        if (key === '_preloadedStreamUrl' || key === '_preloadedRawStreamUrl' || key === 'url' ||
            key === 'thumbnail' || key === 'cover' || key === 'webpage_url') continue;
        walk(node[key], depth + 1);
      }
    }

    walk(sources, 0);
    return { byCanonical: byCanonical, byBare: byBare };
  }

  function metadataFor(meta, statsKey) {
    if (!meta) return null;
    if (meta.byCanonical.has(statsKey)) return meta.byCanonical.get(statsKey);
    var id = bareId(statsKey);
    if (id && meta.byBare.has(id)) return meta.byBare.get(id);
    var prefixed = statsKey.match(/^([a-z]+):(.+)$/i);
    if (prefixed) {
      var canonical = normalizePlatform(prefixed[1]) + ':' + prefixed[2];
      if (meta.byCanonical.has(canonical)) return meta.byCanonical.get(canonical);
    }
    return null;
  }

  function totalStatsPlays(stats) {
    var total = 0;
    if (!stats || typeof stats !== 'object') return 0;
    for (var key in stats) {
      if (!Object.prototype.hasOwnProperty.call(stats, key)) continue;
      total += Math.max(0, Math.floor(Number(stats[key] && stats[key].plays) || 0));
    }
    return total;
  }

  function buildEntries(options) {
    var opts = options || {};
    var stats = opts.stats && typeof opts.stats === 'object' ? opts.stats : {};
    var history = Array.isArray(opts.history) ? opts.history : [];
    var existingLog = Array.isArray(opts.existingLog) ? opts.existingLog : [];
    var now = Number(opts.now) > 0 ? Number(opts.now) : Date.now();
    var cutoff = now - MAX_AGE_MS;

    var meta = opts.metadata && opts.metadata.byCanonical
      ? opts.metadata
      : collectMetadata(opts.sources || {});

    // Real recorder entries already in the log, keyed by bare video id.
    var existingByBare = new Map();
    existingLog.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var id = bareId(entry.trackId || entry.id);
      if (!id) return;
      var current = existingByBare.get(id) || { count: 0, seconds: 0 };
      current.count += 1;
      current.seconds += Math.max(0, Number(entry.playedSec != null ? entry.playedSec : entry.sec) || 0);
      existingByBare.set(id, current);
    });

    var statsLast = [];
    Object.keys(stats).forEach(function (key) {
      var t = Number(stats[key] && stats[key].lastPlayed);
      if (Number.isFinite(t) && t > 0) statsLast.push(t);
    });
    var windowStart = statsLast.length ? Math.min.apply(null, statsLast) : now - 30 * DAY_MS;

    var entries = [];
    var includedTracks = 0;
    var skippedTracks = 0;
    var statsPlays = 0;
    var estimatedPlays = 0;

    Object.keys(stats).forEach(function (key) {
      var row = stats[key] || {};
      var plays = Math.floor(Number(row.plays) || 0);
      var totalMs = Number(row.totalMs) || 0;
      if (plays <= 0 || totalMs <= 0) return;
      statsPlays += plays;
      var info = metadataFor(meta, key);
      if (!info) { skippedTracks++; return; }

      var real = existingByBare.get(info.id) || null;
      var realPlays = real ? real.count : 0;
      var realSeconds = real ? real.seconds : 0;
      var remainPlays = Math.max(0, plays - realPlays);
      var remainMs = Math.max(0, totalMs - realSeconds * 1000);
      if (remainPlays <= 0 || remainMs <= 0) return;

      var avgSec = remainMs / remainPlays / 1000;
      var durationSec = info.duration > 0 ? Math.round(info.duration) : 0;
      var playedSec = Math.max(15, Math.round(avgSec));
      if (durationSec > 0 && playedSec > durationSec) playedSec = durationSec;
      var lastPlayed = Number(row.lastPlayed) || now;
      var span = Math.max(0, lastPlayed - windowStart);
      var step = remainPlays > 1
        ? Math.max(60 * 1000, Math.min(span / (remainPlays - 1), 6 * 3600 * 1000))
        : 0;
      var addedForTrack = 0;

      for (var i = 0; i < remainPlays; i++) {
        var ts = Math.round(lastPlayed - (remainPlays - 1 - i) * step);
        if (ts < cutoff || ts > now + 60 * 1000) continue;
        entries.push({
          ts: ts,
          startedAt: ts,
          trackId: key,
          id: key,
          title: info.title,
          artist: info.artist,
          album: info.album,
          cover: info.cover,
          durationSec: durationSec || Math.max(30, playedSec),
          duration: durationSec || Math.max(30, playedSec),
          playedSec: playedSec,
          sec: playedSec,
          endedNaturally: true,
          source: info.platform,
          preset: 'Normal',
          estimated: true
        });
        addedForTrack++;
        estimatedPlays++;
      }
      if (addedForTrack > 0) includedTracks++;
    });

    // History rows for tracks the stats map never saw (first play of a track
    // can be recorded in history before the stats threshold is reached).
    var statsBare = new Set();
    Object.keys(stats).forEach(function (key) { statsBare.add(bareId(key)); });
    var historySeen = new Set();
    history.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var id = bareId(entry.id || entry.videoId);
      if (!id || statsBare.has(id) || historySeen.has(id)) return;
      var ts = Number(entry.playedAt || entry.ts);
      if (!Number.isFinite(ts) || ts < cutoff || ts > now + 60 * 1000) return;
      historySeen.add(id);
      var duration = Number(entry.duration) > 0 ? Math.round(Number(entry.duration)) : 0;
      var playedSec = duration > 0 ? duration : 30;
      var platform = normalizePlatform(entry.platform || entry.source);
      entries.push({
        ts: ts,
        startedAt: ts,
        trackId: platform + ':' + id,
        id: platform + ':' + id,
        title: String(entry.title || ''),
        artist: String(entry.artist || ''),
        album: String(entry.album || ''),
        cover: String(entry.thumbnail || entry.cover || ''),
        durationSec: duration || playedSec,
        duration: duration || playedSec,
        playedSec: playedSec,
        sec: playedSec,
        endedNaturally: true,
        source: platform,
        preset: 'Normal',
        estimated: true
      });
      estimatedPlays++;
    });

    entries.sort(function (a, b) { return a.ts - b.ts; });
    return {
      entries: entries,
      added: entries.length,
      estimatedPlays: estimatedPlays,
      statsPlays: statsPlays,
      includedTracks: includedTracks,
      skippedTracks: skippedTracks
    };
  }

  function mergeWithExisting(existingLog, built, now) {
    var cutoff = now - MAX_AGE_MS;
    var merged = [];
    (Array.isArray(existingLog) ? existingLog : []).forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var ts = Number(entry.ts);
      if (Number.isFinite(ts) && ts < cutoff) return;
      merged.push(entry);
    });
    (built && Array.isArray(built.entries) ? built.entries : []).forEach(function (entry) {
      merged.push(entry);
    });
    merged.sort(function (a, b) { return (Number(a.ts) || 0) - (Number(b.ts) || 0); });
    if (merged.length > MAX_ENTRIES) merged.splice(0, merged.length - MAX_ENTRIES);
    return merged;
  }

  function readJson(storage, key, fallback) {
    try { return safeParse(storage.getItem(key), fallback); } catch (_) { return fallback; }
  }

  function ensure(storage, options) {
    var store = storage || (typeof global !== 'undefined' ? global.localStorage : null);
    if (!store) return null;
    try {
      if (store.getItem(FLAG_KEY) === '1') return null;
      var stats = readJson(store, STATS_KEY, {});
      if (!stats || typeof stats !== 'object') return null;
      if (totalStatsPlays(stats) < 5) return null;

      var existingLog = readJson(store, RECAP_KEY, []);
      if (!Array.isArray(existingLog)) existingLog = [];
      var history = readJson(store, HISTORY_KEY, []);
      if (!Array.isArray(history)) history = [];

      var sources = {
        history: history,
        favorites: readJson(store, 'devsize_favorites', []),
        playlists: readJson(store, 'devsize_playlists', []),
        localTracks: readJson(store, 'devsize_local_tracks', []),
        lastPlayback: readJson(store, 'riff_last_playback_state', null),
        myWave: readJson(store, 'riff_my_wave_cache', null),
        dailyMixes: readJson(store, 'riff_daily_mixes', null),
        recapLog: existingLog
      };

      var now = options && options.now ? Number(options.now) : Date.now();
      var built = buildEntries({
        stats: stats,
        history: history,
        existingLog: existingLog,
        sources: sources,
        now: now
      });
      if (!built || built.added <= 0) return null;

      var merged = mergeWithExisting(existingLog, built, now);
      store.setItem(RECAP_KEY, JSON.stringify(merged));
      store.setItem(FLAG_KEY, '1');
      api.lastResult = built;
      try {
        if (global && typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
          global.dispatchEvent(new global.CustomEvent('riff-recap-logged'));
        }
      } catch (_) {}
      return built;
    } catch (_) {
      return null;
    }
  }

  var api = {
    FLAG_KEY: FLAG_KEY,
    buildEntries: buildEntries,
    mergeWithExisting: mergeWithExisting,
    collectMetadata: collectMetadata,
    totalStatsPlays: totalStatsPlays,
    ensure: ensure
  };

  global.RiffRecapBackfill = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  // Runs at script load, before modules/audio.js caches riff_recap_log.
  if (typeof window !== 'undefined' && window && window.localStorage) {
    try { ensure(window.localStorage); } catch (_) {}
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
