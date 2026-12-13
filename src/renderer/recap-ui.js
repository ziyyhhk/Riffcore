// Riff Recap banner + overlay (additive, self-contained). Vanilla JS, no deps.
// Styles live in recap-ui.css; every class here is prefixed "rr-".
// Contract: window.RiffRecapUI = { mount(opts), showRecap(period), hide(), shouldShow(period, storage) }
//   open(period) is the manual entry point used by the "Recap" button: it opens
//   the overlay even when the banner was dismissed or minPlays is not met.
//   mount({ recapCore, streakCore, historyProvider, onPlayTrack, onDismiss,
//           period?, minPlays?, storage?, autoShow? })
//   recapCore       RiffRecapCore (or window.RiffRecapCore): computeRecap(history, period, opts?)
//                   -> { totalMinutes, totalPlays, uniqueTracks, uniqueArtists,
//                        topTracks:[{title,artist,album,plays,minutes,trackId}],
//                        topArtists:[{artist,plays}], topAlbums:[{album,artist,plays}],
//                        bestDay:{date:'YYYY-MM-DD',plays}|null }
//   streakCore      optional RiffStreakCore: computeStreak(history) -> { count, ... }
//   historyProvider function | array | { getHistory()/history/playHistory/... }
//   onPlayTrack     (track, { recap, period, entry }) => void; track is the full
//                   history entry matching trackId when found, else the top-track entry.
//   period          'yearly' | 'monthly' | '2026' | '2026-11' |
//                   { type:'year', year } | { type:'month', year, month } (month 1-12)
//                   Omitted = yearly for the current year.
//   minPlays        banner shows only when recap.totalPlays >= minPlays (default 10).
//   Later           dismisses for that period: riff_recap_dismissed_<periodKey>
//                   (yearly: "2026", monthly: "2026-11") in storage (default localStorage).
// If RiffRecapCore is absent everything is an inert no-op with one console.warn.
// All user/history text is assigned via textContent only.
(() => {
  'use strict';

  const root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  if (!root || root.RiffRecapUI) return;

  const doc = typeof document !== 'undefined' && document ? document
    : (root && root.document ? root.document : null);

  const noopApi = {
    mount() {
      try { console.warn('[RiffRecapUI] No DOM available; recap UI disabled.'); } catch (_) {}
      return noopApi;
    },
    showRecap() { return Promise.resolve(false); },
    hide() {},
    shouldShow() { return false; }
  };
  if (!doc || typeof doc.createElement !== 'function') { root.RiffRecapUI = noopApi; return; }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DISMISS_PREFIX = 'riff_recap_dismissed_';
  const DEFAULT_MIN_PLAYS = 10;
  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const MONTH_LOOKUP = {};
  MONTH_NAMES.forEach((name, i) => {
    MONTH_LOOKUP[name.toLowerCase()] = i + 1;
    MONTH_LOOKUP[name.slice(0, 3).toLowerCase()] = i + 1;
  });
  MONTH_LOOKUP.sept = 9;

  // ------------------------------------------------------------------ state
  const cfg = {
    recapCore: null,
    streakCore: null,
    historyProvider: null,
    onPlayTrack: null,
    onDismiss: null,
    storage: null,
    mountTarget: null,
    recapOpts: null,
    tzOffsetMin: null,
    minPlays: DEFAULT_MIN_PLAYS
  };
  let bannerEl = null;
  let overlayEl = null;
  let overlayRefs = null;
  let overlayOpen = false;
  let current = null; // { norm, recap (normalized), raw, history }
  let lastFocused = null;
  let warnedCoreMissing = false;
  let bannerSeq = 0;

  // ---------------------------------------------------------------- helpers
  function warnCoreMissing() {
    if (warnedCoreMissing) return;
    warnedCoreMissing = true;
    try {
      console.warn('[RiffRecapUI] RiffRecapCore not found (window.RiffRecapCore); recap banner disabled. Load recap-core.js before recap-ui.js or pass { recapCore } to mount().');
    } catch (_) {}
  }
  function warn(message) {
    try { console.warn('[RiffRecapUI] ' + message); } catch (_) {}
  }

  function el(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }
  function svgEl(tag, attrs) {
    const node = doc.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach((key) => node.setAttribute(key, String(attrs[key])));
    }
    return node;
  }
  function sparkIcon(size) {
    const svg = svgEl('svg', { viewBox: '0 0 48 48', width: size, height: size, fill: 'currentColor', 'aria-hidden': 'true', focusable: 'false' });
    const main = svgEl('path', { d: 'M24 4c1.2 8.5 4.8 13.8 15 16-10.2 2.2-13.8 7.5-15 16-1.2-8.5-4.8-13.8-15-16C19.2 17.8 22.8 12.5 24 4Z' });
    const small1 = svgEl('path', { d: 'M38 7c.5 3.6 2 5.8 6.3 6.7-4.3.9-5.8 3.1-6.3 6.7-.5-3.6-2-5.8-6.3-6.7 4.3-.9 5.8-3.1 6.3-6.7Z' });
    const small2 = svgEl('path', { d: 'M9.5 29c.35 2.5 1.4 4 4.4 4.6-3 .6-4.05 2.1-4.4 4.6-.35-2.5-1.4-4-4.4-4.6 3-.6 4.05-2.1 4.4-4.6Z' });
    const dot1 = svgEl('circle', { cx: 39, cy: 34, r: 1.7 });
    const dot2 = svgEl('circle', { cx: 6, cy: 12, r: 1.3 });
    svg.appendChild(main); svg.appendChild(small1); svg.appendChild(small2);
    svg.appendChild(dot1); svg.appendChild(dot2);
    return svg;
  }
  function closeIcon(size) {
    const svg = svgEl('svg', { viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(svgEl('line', { x1: 5, y1: 5, x2: 19, y2: 19 }));
    svg.appendChild(svgEl('line', { x1: 19, y1: 5, x2: 5, y2: 19 }));
    return svg;
  }

  function toFiniteNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
  }
  function pickNumber(obj, keys) {
    if (!obj || typeof obj !== 'object') return null;
    for (let i = 0; i < keys.length; i++) {
      const n = toFiniteNumber(obj[keys[i]]);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }
  function pickValue(obj, keys) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (let i = 0; i < keys.length; i++) {
      if (obj[keys[i]] != null && obj[keys[i]] !== '') return obj[keys[i]];
    }
    return undefined;
  }
  function asText(v) {
    if (v == null) return '';
    if (Array.isArray(v)) {
      return v.map((part) => {
        if (part == null) return '';
        return typeof part === 'object' ? String(part.name || part.artist || part.title || '') : String(part);
      }).filter(Boolean).join(', ');
    }
    if (typeof v === 'object') return String(v.name || v.artist || v.title || v.album || '');
    return String(v);
  }
  function fmtNum(n) {
    if (n == null || !Number.isFinite(n)) return '\u2014';
    return Math.round(n).toLocaleString();
  }
  function fmtPlays(n) {
    if (n == null || !Number.isFinite(n)) return '';
    const rounded = Math.round(n);
    return rounded.toLocaleString() + (rounded === 1 ? ' play' : ' plays');
  }
  function pad2(n) { return String(n).padStart(2, '0'); }

  // ---------------------------------------------------------------- storage
  function safeLocalStorage() {
    try {
      const ls = root.localStorage;
      return ls && typeof ls.getItem === 'function' ? ls : null;
    } catch (_) { return null; }
  }
  function effectiveStorage(explicit) {
    if (explicit) return explicit;
    if (cfg.storage) return cfg.storage;
    return safeLocalStorage();
  }
  function storageGet(storage, key) {
    if (!storage) return null;
    try {
      if (typeof storage.getItem === 'function') return storage.getItem(key);
      if (typeof storage.get === 'function') {
        const v = storage.get(key);
        return v == null ? null : v;
      }
      if (typeof storage === 'object') {
        const v = storage[key];
        return v == null ? null : v;
      }
    } catch (_) { return null; }
    return null;
  }
  function storageSet(storage, key, value) {
    if (!storage) return;
    try {
      if (typeof storage.setItem === 'function') { storage.setItem(key, value); return; }
      if (typeof storage.set === 'function') { storage.set(key, value); return; }
      if (typeof storage === 'object') storage[key] = value;
    } catch (_) {}
  }
  function isStorageLike(v) {
    return !!v && typeof v === 'object' &&
      (typeof v.getItem === 'function' || typeof v.get === 'function');
  }
  function isDismissed(periodKey, storage) {
    const raw = storageGet(effectiveStorage(storage), DISMISS_PREFIX + periodKey);
    if (raw == null) return false;
    const s = String(raw).trim();
    return s !== '' && s !== '0' && s.toLowerCase() !== 'false';
  }
  function dismissPeriod(periodKey, storage) {
    storageSet(effectiveStorage(storage), DISMISS_PREFIX + periodKey, '1');
  }

  // ----------------------------------------------------------------- period
  function finalizePeriod(type, year, month) {
    const now = new Date();
    let y = toFiniteNumber(year);
    y = Number.isFinite(y) ? Math.trunc(y) : now.getFullYear();
    let m = null;
    if (type === 'month') {
      const rawMonth = toFiniteNumber(month);
      const monthValue = Number.isFinite(rawMonth) ? Math.trunc(rawMonth) : now.getMonth() + 1;
      const total = y * 12 + (monthValue - 1);
      const ny = Math.floor(total / 12);
      y = ny;
      m = total - ny * 12 + 1;
    }
    return {
      type: type === 'month' ? 'month' : 'year',
      year: y,
      month: type === 'month' ? m : null,
      key: type === 'month' ? y + '-' + pad2(m) : String(y)
    };
  }

  function parsePeriodString(text, now) {
    const s = String(text).trim();
    const lower = s.toLowerCase();
    if (lower === 'yearly' || lower === 'year' || lower === 'annual' || lower === 'wrapped') {
      return finalizePeriod('year', now.getFullYear(), null);
    }
    if (lower === 'monthly' || lower === 'month') {
      return finalizePeriod('month', now.getFullYear(), now.getMonth() + 1);
    }
    let match = s.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?/);
    if (match) return finalizePeriod('month', Number(match[1]), Number(match[2]));
    match = s.match(/^(\d{4})$/);
    if (match) return finalizePeriod('year', Number(match[1]), null);
    const monthNameMatch = s.match(/([a-z]+)\s+(\d{4})/i) || s.match(/(\d{4})[\s-]+([a-z]+)/i);
    if (monthNameMatch) {
      const words = [monthNameMatch[1], monthNameMatch[2]];
      for (let i = 0; i < words.length; i++) {
        const month = MONTH_LOOKUP[String(words[i]).toLowerCase()];
        const yearWord = words[1 - i];
        if (month && /^\d{4}$/.test(yearWord)) {
          return finalizePeriod('month', Number(yearWord), month);
        }
      }
    }
    const anyYear = s.match(/(\d{4})/);
    if (anyYear) return finalizePeriod('year', Number(anyYear[1]), null);
    return finalizePeriod('year', now.getFullYear(), null);
  }

  function normalizePeriod(input, core) {
    const now = new Date();
    if (input == null) return finalizePeriod('year', now.getFullYear(), null);
    if (typeof input === 'number' && Number.isFinite(input)) {
      return finalizePeriod('year', Math.trunc(input), null);
    }
    if (input instanceof Date && Number.isFinite(input.getTime())) {
      return finalizePeriod('month', input.getFullYear(), input.getMonth() + 1);
    }
    if (typeof input === 'string') return parsePeriodString(input, now);
    if (typeof input === 'object') {
      // Prefer the core's own normalization for core-shaped objects.
      if (core && typeof core.normalizePeriod === 'function' &&
          (input.year != null || input.type != null || input.kind != null)) {
        try {
          const r = core.normalizePeriod(input);
          if (r && Number.isFinite(toFiniteNumber(r.year))) {
            return finalizePeriod(r.type === 'year' ? 'year' : 'month', r.year, r.month);
          }
        } catch (_) {}
      }
      if (typeof input.period === 'string' && input.year == null && input.type == null && input.month == null) {
        return parsePeriodString(input.period, now);
      }
      if (input.period && typeof input.period === 'object') {
        return normalizePeriod(input.period, core);
      }
      const typeRaw = String(pickValue(input, ['type', 'kind', 'periodType']) || '').toLowerCase();
      let type = '';
      if (typeRaw.indexOf('year') !== -1 || typeRaw.indexOf('annual') !== -1 || typeRaw.indexOf('wrap') !== -1) type = 'year';
      else if (typeRaw.indexOf('month') !== -1) type = 'month';

      let year = pickNumber(input, ['year', 'y']);
      if (year == null) {
        const keyText = String(pickValue(input, ['periodKey', 'key']) || '');
        const keyYear = keyText.match(/(\d{4})/);
        if (keyYear) year = Number(keyYear[1]);
      }
      if (year == null && input.start != null) {
        const d = new Date(input.start);
        if (Number.isFinite(d.getTime())) year = d.getFullYear();
      }
      let month = pickNumber(input, ['month', 'm']);
      if (month == null && input.monthIndex != null) {
        const mi = toFiniteNumber(input.monthIndex);
        if (Number.isFinite(mi)) month = Math.trunc(mi) + 1;
      }
      if (!type) {
        if (month != null) type = 'month';
        else if (input.start != null && input.end != null) {
          const span = Math.abs(new Date(input.end).getTime() - new Date(input.start).getTime());
          type = Number.isFinite(span) && span > 300 * 86400000 ? 'year' : 'month';
        } else type = 'year';
      }
      return finalizePeriod(type, year, month);
    }
    return finalizePeriod('year', now.getFullYear(), null);
  }

  function periodCopy(norm) {
    return norm.type === 'year'
      ? { type: 'year', year: norm.year, month: null }
      : { type: 'month', year: norm.year, month: norm.month };
  }
  function periodTexts(norm) {
    if (norm.type === 'month') {
      const monthName = MONTH_NAMES[norm.month - 1] || '';
      return {
        eyebrow: (monthName + ' ' + norm.year + ' monthly recap').toUpperCase(),
        title: 'Your Monthly Recap is here'
      };
    }
    return {
      eyebrow: norm.year + ' YEARLY RECAP',
      title: 'Your Riff Recap is here'
    };
  }

  function resolveCore(explicit) {
    if (explicit) return explicit;
    if (cfg.recapCore) return cfg.recapCore;
    if (root.RiffRecapCore) return root.RiffRecapCore;
    if (root.RiffRecap) return root.RiffRecap;
    return null;
  }
  function resolvePeriodKey(norm, rawRecap, core) {
    if (rawRecap && typeof rawRecap === 'object') {
      const fromRecap = pickValue(rawRecap, ['periodKey', 'period_key']);
      if (typeof fromRecap === 'string' && fromRecap.trim()) return fromRecap.trim();
      if (rawRecap.period && typeof rawRecap.period === 'object') {
        const nested = rawRecap.period.periodKey;
        if (typeof nested === 'string' && nested.trim()) return nested.trim();
      }
    }
    if (core && typeof core === 'object') {
      const fns = ['periodKey', 'getPeriodKey', 'keyForPeriod'];
      for (let i = 0; i < fns.length; i++) {
        if (typeof core[fns[i]] !== 'function') continue;
        try {
          const v = core[fns[i]](periodCopy(norm));
          if (typeof v === 'string' && v.trim()) return v.trim();
        } catch (_) {}
      }
    }
    return norm.key;
  }

  // ---------------------------------------------------------------- history
  async function resolveHistory() {
    const provider = cfg.historyProvider;
    const unwrap = (v) => {
      if (Array.isArray(v)) return v;
      if (v && typeof v === 'object') {
        if (Array.isArray(v.history)) return v.history;
        if (Array.isArray(v.playHistory)) return v.playHistory;
        if (Array.isArray(v.plays)) return v.plays;
        if (Array.isArray(v.items)) return v.items;
      }
      return null;
    };
    try {
      if (typeof provider === 'function') {
        const out = unwrap(await provider());
        if (out) return out;
      } else if (Array.isArray(provider)) {
        return provider;
      } else if (provider && typeof provider === 'object') {
        if (typeof provider.getHistory === 'function') {
          const out = unwrap(await provider.getHistory());
          if (out) return out;
        }
        if (typeof provider.getPlayHistory === 'function') {
          const out = unwrap(await provider.getPlayHistory());
          if (out) return out;
        }
        if (typeof provider.list === 'function') {
          const out = unwrap(await provider.list());
          if (out) return out;
        }
        const direct = unwrap(provider);
        if (direct) return direct;
        if (typeof provider.history === 'function') {
          const out = unwrap(await provider.history());
          if (out) return out;
        }
      }
    } catch (_) { /* fall through to globals */ }
    try {
      const st = root.state;
      if (st && Array.isArray(st.playHistory)) return st.playHistory;
      if (st && Array.isArray(st.history)) return st.history;
    } catch (_) {}
    return null;
  }

  // ------------------------------------------------------- recap normalize
  const TRACK_PLAY_KEYS = ['plays', 'playCount', 'count', 'timesPlayed', 'play_count'];
  const NAME_KEYS = ['artist', 'name', 'title'];

  function normalizeTrackEntry(entry) {
    if (entry == null) return null;
    if (typeof entry === 'string') {
      return { title: entry, artist: '', album: '', plays: null, minutes: null, trackId: null, raw: entry };
    }
    if (typeof entry !== 'object') return null;
    const trackObj = entry.track && typeof entry.track === 'object' ? entry.track : entry;
    const title = asText(pickValue(entry, ['title', 'trackTitle', 'name', 'song']) ||
      pickValue(trackObj, ['title', 'name', 'trackTitle', 'song']));
    const artist = asText(pickValue(entry, ['artist', 'artistName']) ||
      pickValue(trackObj, ['artist', 'artistName', 'artists']));
    const album = asText(pickValue(entry, ['album', 'albumTitle']) ||
      pickValue(trackObj, ['album', 'albumTitle']));
    const plays = pickNumber(entry, TRACK_PLAY_KEYS);
    const minutes = pickNumber(entry, ['minutes', 'totalMinutes', 'minutesPlayed']);
    const trackId = pickValue(entry, ['trackId', 'id', 'videoId']) ||
      pickValue(trackObj, ['trackId', 'id', 'videoId']);
    return {
      title: title || 'Unknown Title',
      artist,
      album,
      plays,
      minutes,
      trackId: trackId == null ? null : trackId,
      raw: entry
    };
  }

  function normalizeNamedEntry(entry, nameKeys) {
    if (entry == null) return null;
    if (typeof entry === 'string' || typeof entry === 'number') {
      return { name: String(entry), sub: '', plays: null, raw: entry };
    }
    if (typeof entry !== 'object') return null;
    const name = asText(pickValue(entry, nameKeys));
    if (!name) return null;
    return {
      name,
      sub: asText(pickValue(entry, ['artist', 'artistName', 'byline'])),
      plays: pickNumber(entry, TRACK_PLAY_KEYS),
      raw: entry
    };
  }

  function normalizeRecap(raw) {
    if (!raw || typeof raw !== 'object') return null;
    let totalMinutes = pickNumber(raw, ['totalMinutes', 'total_minutes', 'minutes', 'listeningMinutes', 'totalListeningMinutes', 'durationMinutes', 'totalDurationMinutes', 'listeningDurationMinutes']);
    if (totalMinutes == null) {
      const secs = pickNumber(raw, ['totalSeconds', 'totalDurationSeconds', 'durationSeconds', 'listenedSeconds', 'secondsListened']);
      if (secs != null) totalMinutes = secs / 60;
    }
    if (totalMinutes == null) {
      const ms = pickNumber(raw, ['totalMs', 'totalDurationMs', 'durationMs']);
      if (ms != null) totalMinutes = ms / 60000;
    }
    const rawTracks = pickValue(raw, ['topTracks', 'top_tracks', 'mostPlayedTracks', 'topSongs', 'tracks']);
    const rawArtists = pickValue(raw, ['topArtists', 'top_artists', 'mostPlayedArtists', 'artists']);
    const rawAlbums = pickValue(raw, ['topAlbums', 'top_albums', 'mostPlayedAlbums', 'albums']);
    const topTracks = (Array.isArray(rawTracks) ? rawTracks : [])
      .map(normalizeTrackEntry).filter(Boolean).slice(0, 25);
    return {
      totalMinutes,
      totalPlays: pickNumber(raw, ['totalPlays', 'total_plays', 'playCount', 'totalPlayCount', 'plays', 'play_count', 'count']),
      uniqueTracks: pickNumber(raw, ['uniqueTracks', 'uniqueTrackCount', 'distinctTracks', 'distinctTrackCount', 'uniqueSongs']),
      uniqueArtists: pickNumber(raw, ['uniqueArtists', 'uniqueArtistCount', 'distinctArtists', 'distinctArtistCount', 'uniqueArtist']),
      topTracks,
      topArtists: (Array.isArray(rawArtists) ? rawArtists : [])
        .map((e) => normalizeNamedEntry(e, NAME_KEYS)).filter(Boolean).slice(0, 25),
      topAlbums: (Array.isArray(rawAlbums) ? rawAlbums : [])
        .map((e) => normalizeNamedEntry(e, ['album', 'albumTitle', 'name', 'title'])).filter(Boolean).slice(0, 25),
      bestDay: pickValue(raw, ['bestDay', 'best_day', 'topDay', 'busiestDay']) || null,
      raw
    };
  }

  function isPlausibleRecap(raw) {
    if (!raw || typeof raw !== 'object') return false;
    const numericKeys = ['totalPlays', 'totalMinutes', 'uniqueTracks', 'uniqueArtists', 'totalSeconds', 'playCount', 'plays', 'minutes'];
    for (let i = 0; i < numericKeys.length; i++) {
      if (Number.isFinite(toFiniteNumber(raw[numericKeys[i]]))) return true;
    }
    const arrayKeys = ['topTracks', 'topArtists', 'topAlbums', 'tracks', 'artists', 'albums'];
    for (let i = 0; i < arrayKeys.length; i++) {
      if (Array.isArray(raw[arrayKeys[i]])) return true;
    }
    return raw.bestDay != null || raw.period != null;
  }

  // Fallback only: used when a core object is present but none of its known
  // builders returned a recap. Keeps the UI useful if the core surface grows.
  function computeFromHistoryFallback(history, norm) {
    const list = Array.isArray(history) ? history : [];
    const tsOf = (entry, trackObj) => {
      const sources = [entry, trackObj];
      const keys = ['ts', 'playedAt', 'timestamp', 'played_at', 'time', 'date', 'at', 'listenedAt'];
      for (let s = 0; s < sources.length; s++) {
        const src = sources[s];
        if (!src || typeof src !== 'object') continue;
        for (let i = 0; i < keys.length; i++) {
          const v = src[keys[i]];
          if (v instanceof Date && Number.isFinite(v.getTime())) return v.getTime();
          const n = toFiniteNumber(v);
          if (Number.isFinite(n) && n > 0) return n;
          if (typeof v === 'string' && v.trim()) {
            const parsed = Date.parse(v);
            if (Number.isFinite(parsed)) return parsed;
          }
        }
      }
      return NaN;
    };
    const secondsOf = (entry, trackObj) => {
      const played = pickNumber(entry, ['playedSec', 'listenedSec']) ?? pickNumber(trackObj, ['playedSec', 'listenedSec']);
      if (played != null) return played;
      const durMs = pickNumber(entry, ['durationMs']) ?? pickNumber(trackObj, ['durationMs']);
      if (durMs != null) return durMs / 1000;
      const dur = pickNumber(entry, ['durationSec']) ?? pickNumber(trackObj, ['durationSec']) ??
        pickNumber(entry, ['duration']) ?? pickNumber(trackObj, ['duration']);
      if (dur == null) return 0;
      return dur > 21600 ? dur / 1000 : dur;
    };
    const qualifies = (entry, trackObj, seconds) => {
      if (entry.endedNaturally || (trackObj && trackObj.endedNaturally)) return true;
      const played = pickNumber(entry, ['playedSec', 'listenedSec']) ?? pickNumber(trackObj, ['playedSec', 'listenedSec']);
      const dur = pickNumber(entry, ['durationSec']) ?? pickNumber(trackObj, ['durationSec']) ??
        pickNumber(entry, ['duration']) ?? pickNumber(trackObj, ['duration']);
      if (played != null && played >= 30) return true;
      if (played != null && dur != null && dur > 0 && played >= dur * 0.5) return true;
      if (played == null && seconds === 0) return true;
      return false;
    };

    const prepared = list.map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const trackObj = entry.track && typeof entry.track === 'object' ? entry.track : entry;
      return { entry, trackObj, ts: tsOf(entry, trackObj) };
    }).filter(Boolean);
    const anyTs = prepared.some((p) => Number.isFinite(p.ts));

    const trackMap = new Map();
    const artistMap = new Map();
    const albumMap = new Map();
    const dayMap = new Map();
    let totalPlays = 0;
    let totalSeconds = 0;

    prepared.forEach((p) => {
      if (anyTs) {
        if (!Number.isFinite(p.ts)) return;
        const d = new Date(p.ts);
        if (norm.type === 'year' && d.getFullYear() !== norm.year) return;
        if (norm.type === 'month' && (d.getFullYear() !== norm.year || d.getMonth() + 1 !== norm.month)) return;
      }
      const seconds = secondsOf(p.entry, p.trackObj);
      if (!qualifies(p.entry, p.trackObj, seconds)) return;
      const title = asText(pickValue(p.trackObj, ['title', 'name']) || pickValue(p.entry, ['title', 'name'])) || 'Unknown Title';
      const artist = asText(pickValue(p.trackObj, ['artist', 'artistName']) || pickValue(p.entry, ['artist', 'artistName']));
      const album = asText(pickValue(p.trackObj, ['album', 'albumTitle']) || pickValue(p.entry, ['album', 'albumTitle']));
      const trackId = pickValue(p.trackObj, ['trackId', 'id']) ?? pickValue(p.entry, ['trackId', 'id']) ?? null;

      totalPlays += 1;
      totalSeconds += seconds;

      const trackKey = String(trackId != null ? 'id:' + trackId : (title + '|' + artist + '|' + album).toLowerCase());
      let track = trackMap.get(trackKey);
      if (!track) {
        track = { title, artist, album, plays: 0, seconds: 0, trackId };
        trackMap.set(trackKey, track);
      }
      track.plays += 1;
      track.seconds += seconds;
      track.title = title; track.artist = artist; track.album = album;

      if (artist) {
        const key = artist.toLowerCase();
        const group = artistMap.get(key) || { name: artist, plays: 0 };
        group.plays += 1;
        group.name = artist;
        artistMap.set(key, group);
      }
      if (album) {
        const key = (album + '|' + artist).toLowerCase();
        const group = albumMap.get(key) || { name: album, sub: artist, plays: 0 };
        group.plays += 1;
        group.sub = artist;
        albumMap.set(key, group);
      }
      if (Number.isFinite(p.ts)) {
        const d = new Date(p.ts);
        const dayKey = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
        dayMap.set(dayKey, (dayMap.get(dayKey) || 0) + 1);
      }
    });

    const byPlays = (a, b) => b.plays - a.plays;
    let bestDay = null;
    dayMap.forEach((plays, date) => {
      if (!bestDay || plays > bestDay.plays) bestDay = { date, plays };
    });
    return {
      period: periodCopy(norm),
      totalMinutes: Math.round((totalSeconds / 60) * 100) / 100,
      totalPlays,
      uniqueTracks: trackMap.size,
      uniqueArtists: artistMap.size,
      topTracks: Array.from(trackMap.values()).sort(byPlays).slice(0, 10)
        .map((g) => ({ title: g.title, artist: g.artist, album: g.album, plays: g.plays, minutes: Math.round((g.seconds / 60) * 100) / 100, trackId: g.trackId })),
      topArtists: Array.from(artistMap.values()).sort(byPlays).slice(0, 10)
        .map((g) => ({ artist: g.name, plays: g.plays })),
      topAlbums: Array.from(albumMap.values()).sort(byPlays).slice(0, 10)
        .map((g) => ({ album: g.name, artist: g.sub, plays: g.plays })),
      bestDay
    };
  }

  async function obtainRecap(norm, rawPeriodArg, core) {
    const history = await resolveHistory();
    const periodObj = periodCopy(norm);
    const opts = {};
    if (cfg.tzOffsetMin != null && Number.isFinite(cfg.tzOffsetMin)) opts.tzOffsetMin = cfg.tzOffsetMin;
    if (cfg.recapOpts && typeof cfg.recapOpts === 'object') Object.assign(opts, cfg.recapOpts);

    const staticRecap = core && typeof core === 'object'
      ? (isPlausibleRecap(core.recap) ? core.recap
        : (isPlausibleRecap(core.currentRecap) ? core.currentRecap
          : (isPlausibleRecap(core.lastRecap) ? core.lastRecap : null)))
      : null;
    if (staticRecap) return { raw: staticRecap, history };

    const builders = [];
    if (typeof core === 'function') builders.push(core);
    if (core && typeof core === 'object') {
      const names = ['computeRecap', 'buildRecap', 'compute', 'getRecap', 'build', 'generateRecap', 'createRecap', 'summarize', 'getSummary'];
      names.forEach((name) => { if (typeof core[name] === 'function') builders.push(core[name]); });
    }

    const argSets = [];
    argSets.push([history, periodObj, opts]);
    if (rawPeriodArg != null) argSets.push([history, rawPeriodArg, opts]);
    argSets.push([history, periodObj]);
    argSets.push([periodObj]);
    argSets.push([history]);
    argSets.push([]);

    for (let b = 0; b < builders.length; b++) {
      for (let a = 0; a < argSets.length; a++) {
        try {
          const result = await builders[b].apply(null, argSets[a]);
          if (isPlausibleRecap(result)) return { raw: result, history };
        } catch (_) { /* try next convention */ }
      }
    }
    if (Array.isArray(history) && history.length) {
      return { raw: computeFromHistoryFallback(history, norm), history };
    }
    return { raw: null, history };
  }

  function resolveStreakDays(history, rawRecap) {
    const fromRecap = rawRecap && typeof rawRecap === 'object'
      ? pickNumber(rawRecap, ['currentStreak', 'streakDays', 'dayStreak', 'streak'])
      : null;
    if (fromRecap != null && fromRecap > 0) return fromRecap;
    const core = cfg.streakCore || root.RiffStreakCore || null;
    if (!core) return null;
    const historyArg = Array.isArray(history) ? history : [];
    const tzOpts = cfg.tzOffsetMin != null && Number.isFinite(cfg.tzOffsetMin)
      ? { tzOffsetMin: cfg.tzOffsetMin } : undefined;
    const attempts = [];
    if (typeof core === 'function') attempts.push(() => core(historyArg));
    ['computeStreak', 'getStreak', 'compute', 'getCurrentStreak'].forEach((name) => {
      if (core && typeof core[name] === 'function') {
        attempts.push(tzOpts ? () => core[name](historyArg, tzOpts) : () => core[name](historyArg));
      }
    });
    for (let i = 0; i < attempts.length; i++) {
      try {
        const result = attempts[i]();
        if (result && typeof result.then === 'function') continue;
        if (typeof result === 'number' && Number.isFinite(result)) return result;
        if (result && typeof result === 'object') {
          const n = pickNumber(result, ['count', 'currentStreak', 'streak', 'days', 'length', 'currentDays']);
          if (n != null) return n;
        }
      } catch (_) {}
    }
    return null;
  }

  // ------------------------------------------------------------------- DOM
  function domReady() {
    if (doc.readyState !== 'loading' || doc.body) return Promise.resolve();
    return new Promise((resolve) => {
      doc.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
    });
  }

  function resolveMountPoint() {
    const explicit = cfg.mountTarget;
    if (explicit) {
      try {
        if (typeof explicit === 'string') {
          const found = doc.querySelector(explicit);
          if (found) return { parent: found, before: null, append: true };
        } else if (explicit && explicit.nodeType === 1) {
          return { parent: explicit, before: null, append: true };
        }
      } catch (_) {}
    }
    try {
      const slot = doc.querySelector('[data-recap-slot]');
      if (slot) return { parent: slot, before: null, append: true };
    } catch (_) {}
    try {
      const knownIds = ['sp-quick-sec', 'section-jump-back'];
      for (let i = 0; i < knownIds.length; i++) {
        const section = doc.getElementById(knownIds[i]);
        if (section && section.parentNode) return { parent: section.parentNode, before: section, append: false };
      }
      const headings = doc.querySelectorAll('h2, .home-pane-label');
      for (let i = 0; i < headings.length; i++) {
        const heading = headings[i];
        const text = String(heading.textContent || '').trim().toLowerCase();
        if (text !== 'jump back in' && text.indexOf('jump back in') !== 0) continue;
        const section = (heading.closest ? heading.closest('section') : null) ||
          (heading.closest ? heading.closest('.section-block') : null) || heading;
        if (section && section.parentNode) return { parent: section.parentNode, before: section, append: false };
      }
    } catch (_) {}
    try {
      const main = doc.querySelector('main');
      if (main) return { parent: main, before: main.firstChild || null, append: false };
    } catch (_) {}
    if (doc.body) return { parent: doc.body, before: doc.body.firstChild || null, append: false };
    return null;
  }

  function removeBanner() {
    if (bannerEl) {
      try { bannerEl.remove(); } catch (_) {
        try { if (bannerEl.parentNode) bannerEl.parentNode.removeChild(bannerEl); } catch (_) {}
      }
      bannerEl = null;
    }
  }

  function buildBanner(norm) {
    bannerSeq += 1;
    const texts = periodTexts(norm);
    const banner = el('section', 'rr-banner');
    banner.setAttribute('aria-labelledby', 'rr-banner-title-' + bannerSeq);

    const icon = el('span', 'rr-banner-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.appendChild(sparkIcon(30));
    banner.appendChild(icon);

    const textWrap = el('div', 'rr-banner-text');
    textWrap.appendChild(el('p', 'rr-eyebrow', texts.eyebrow));
    const title = el('h2', 'rr-banner-title', texts.title);
    title.id = 'rr-banner-title-' + bannerSeq;
    textWrap.appendChild(title);
    textWrap.appendChild(el('p', 'rr-banner-sub', 'See your top tracks, artists, and presets.'));
    banner.appendChild(textWrap);

    const actions = el('div', 'rr-banner-actions');
    const laterBtn = el('button', 'rr-btn rr-btn-ghost', 'Later');
    laterBtn.type = 'button';
    laterBtn.addEventListener('click', () => dismissCurrent());
    const watchBtn = el('button', 'rr-btn rr-btn-light', 'Watch');
    watchBtn.type = 'button';
    watchBtn.addEventListener('click', () => openOverlay());
    actions.appendChild(laterBtn);
    actions.appendChild(watchBtn);
    banner.appendChild(actions);
    return banner;
  }

  function formatBestDay(bestDay) {
    if (bestDay == null) return '';
    let label = '';
    let plays = null;
    if (typeof bestDay === 'string' || typeof bestDay === 'number') {
      label = String(bestDay);
    } else if (typeof bestDay === 'object') {
      plays = pickNumber(bestDay, TRACK_PLAY_KEYS);
      const rawDate = pickValue(bestDay, ['date', 'day', 'label', 'name', 'dayKey']);
      if (rawDate != null) {
        const text = String(rawDate).trim();
        const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (match) {
          const monthName = MONTH_NAMES[Number(match[2]) - 1] || '';
          label = monthName ? monthName + ' ' + Number(match[3]) + ', ' + match[1] : text;
        } else {
          const parsed = new Date(text);
          label = Number.isFinite(parsed.getTime())
            ? parsed.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
            : text;
        }
      }
      if (!label) label = asText(pickValue(bestDay, ['title', 'text']));
    }
    if (!label) return '';
    return plays != null && plays > 0 ? label + ' \u00b7 ' + fmtPlays(plays) : label;
  }

  function addStat(container, value, label) {
    const card = el('div', 'rr-stat');
    card.appendChild(el('div', 'rr-stat-value', value));
    card.appendChild(el('div', 'rr-stat-label', label));
    container.appendChild(card);
  }

  function addEmpty(listEl, message) {
    const li = el('li', 'rr-empty', message);
    listEl.appendChild(li);
  }

  function resolvePlayable(entry, history) {
    const rawEntry = entry ? entry.raw : null;
    if (Array.isArray(history) && entry && entry.trackId != null) {
      for (let i = history.length - 1; i >= 0; i--) {
        const h = history[i];
        if (!h || typeof h !== 'object') continue;
        const nested = h.track && typeof h.track === 'object' ? h.track : null;
        const id = pickValue(h, ['trackId', 'id', 'videoId']) ||
          (nested ? pickValue(nested, ['trackId', 'id', 'videoId']) : undefined);
        if (id != null && String(id) === String(entry.trackId)) return nested || h;
      }
    }
    if (rawEntry && typeof rawEntry === 'object' && rawEntry.track && typeof rawEntry.track === 'object') {
      return rawEntry.track;
    }
    if (rawEntry != null) return rawEntry;
    return {
      title: entry.title, artist: entry.artist, album: entry.album,
      plays: entry.plays, minutes: entry.minutes, trackId: entry.trackId
    };
  }

  function fillTrackList(listEl, recap, history) {
    listEl.textContent = '';
    if (!recap.topTracks.length) { addEmpty(listEl, 'No plays yet in this period.'); return; }
    recap.topTracks.forEach((entry, index) => {
      const li = el('li', null);
      const clickable = typeof cfg.onPlayTrack === 'function';
      const row = el(clickable ? 'button' : 'div', 'rr-row rr-track-row');
      if (clickable) row.type = 'button';
      row.appendChild(el('span', 'rr-rank', String(index + 1)));

      const main = el('span', 'rr-row-main');
      main.appendChild(el('span', 'rr-row-title', entry.title));
      const subParts = [entry.artist, entry.album].filter(Boolean);
      if (subParts.length) main.appendChild(el('span', 'rr-row-sub', subParts.join(' \u00b7 ')));
      row.appendChild(main);

      const countText = entry.plays != null && entry.plays > 0
        ? fmtPlays(entry.plays)
        : (entry.minutes != null && entry.minutes > 0 ? fmtNum(entry.minutes) + ' min' : '');
      if (countText) row.appendChild(el('span', 'rr-row-count', countText));

      if (clickable) {
        const playable = resolvePlayable(entry, history);
        row.addEventListener('click', () => {
          try {
            const result = cfg.onPlayTrack(playable, {
              recap: current ? current.raw : null,
              period: current ? periodCopy(current.norm) : null,
              entry: entry.raw
            });
            if (result && typeof result.catch === 'function') {
              result.catch((err) => warn('onPlayTrack failed: ' + (err && err.message ? err.message : err)));
            }
          } catch (err) {
            warn('onPlayTrack failed: ' + (err && err.message ? err.message : err));
          }
          closeOverlay();
        });
      }
      li.appendChild(row);
      listEl.appendChild(li);
    });
  }

  function fillNamedList(listEl, entries, emptyMessage) {
    listEl.textContent = '';
    if (!entries.length) { addEmpty(listEl, emptyMessage); return; }
    entries.forEach((entry, index) => {
      const li = el('li', null);
      const row = el('div', 'rr-row');
      row.appendChild(el('span', 'rr-rank', String(index + 1)));
      const main = el('span', 'rr-row-main');
      main.appendChild(el('span', 'rr-row-title', entry.name));
      const sub = entry.name && entry.sub && entry.sub !== entry.name ? entry.sub : '';
      if (sub) main.appendChild(el('span', 'rr-row-sub', sub));
      row.appendChild(main);
      if (entry.plays != null && entry.plays > 0) {
        row.appendChild(el('span', 'rr-row-count', fmtPlays(entry.plays)));
      }
      li.appendChild(row);
      listEl.appendChild(li);
    });
  }

  function buildOverlay() {
    const overlay = el('div', 'rr-overlay');
    const panel = el('div', 'rr-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'rr-panel-title');
    panel.tabIndex = -1;

    const hero = el('header', 'rr-panel-hero');
    const heroText = el('div', 'rr-panel-hero-text');
    const eyebrow = el('p', 'rr-eyebrow', '');
    const title = el('h2', 'rr-panel-title', '');
    title.id = 'rr-panel-title';
    const sub = el('p', 'rr-panel-sub', 'See your top tracks, artists, and presets.');
    heroText.appendChild(eyebrow);
    heroText.appendChild(title);
    heroText.appendChild(sub);
    hero.appendChild(heroText);
    const closeBtn = el('button', 'rr-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close recap');
    closeBtn.appendChild(closeIcon(18));
    closeBtn.addEventListener('click', () => closeOverlay());
    hero.appendChild(closeBtn);
    panel.appendChild(hero);

    const body = el('div', 'rr-panel-body');
    const stats = el('div', 'rr-stats');
    body.appendChild(stats);

    const tracksSection = el('section', 'rr-section');
    tracksSection.appendChild(el('h3', 'rr-section-title', 'Top Tracks'));
    const tracksList = el('ol', 'rr-list rr-track-list');
    tracksSection.appendChild(tracksList);
    body.appendChild(tracksSection);

    const artistsSection = el('section', 'rr-section');
    artistsSection.appendChild(el('h3', 'rr-section-title', 'Top Artists'));
    const artistsList = el('ol', 'rr-list');
    artistsSection.appendChild(artistsList);
    body.appendChild(artistsSection);

    const albumsSection = el('section', 'rr-section');
    albumsSection.appendChild(el('h3', 'rr-section-title', 'Top Albums'));
    const albumsList = el('ol', 'rr-list');
    albumsSection.appendChild(albumsList);
    body.appendChild(albumsSection);

    const bestSection = el('section', 'rr-section');
    bestSection.appendChild(el('h3', 'rr-section-title', 'Best day'));
    const bestDay = el('p', 'rr-best-day', '');
    bestSection.appendChild(bestDay);
    body.appendChild(bestSection);

    const note = el('p', 'rr-note', '');
    body.appendChild(note);

    panel.appendChild(body);

    const footer = el('footer', 'rr-panel-footer');
    const doneBtn = el('button', 'rr-btn rr-btn-light', 'Done');
    doneBtn.type = 'button';
    doneBtn.addEventListener('click', () => closeOverlay());
    footer.appendChild(doneBtn);
    panel.appendChild(footer);

    overlay.appendChild(panel);
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) closeOverlay();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !overlayOpen) return;
      const focusable = panel.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])');
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    overlayRefs = { panel, eyebrow, title, sub, closeBtn, stats, tracksList, artistsList, albumsList, bestDay, note };
    return overlay;
  }

  function fillOverlay() {
    if (!overlayRefs || !current) return;
    const { norm, recap, raw, history } = current;
    const texts = periodTexts(norm);
    overlayRefs.eyebrow.textContent = texts.eyebrow;
    overlayRefs.title.textContent = texts.title;
    overlayRefs.sub.textContent = 'See your top tracks, artists, and presets.';

    overlayRefs.stats.textContent = '';
    addStat(overlayRefs.stats, fmtNum(recap.totalMinutes), 'Total minutes');
    addStat(overlayRefs.stats, fmtNum(recap.totalPlays), 'Total plays');
    addStat(overlayRefs.stats, fmtNum(recap.uniqueTracks), 'Unique tracks');
    addStat(overlayRefs.stats, fmtNum(recap.uniqueArtists), 'Unique artists');
    const streakDays = resolveStreakDays(history, raw);
    if (streakDays != null && streakDays > 0) {
      addStat(overlayRefs.stats, fmtNum(streakDays), 'Day streak');
    }

    fillTrackList(overlayRefs.tracksList, recap, history);
    fillNamedList(overlayRefs.artistsList, recap.topArtists, 'No artists yet in this period.');
    fillNamedList(overlayRefs.albumsList, recap.topAlbums, 'No albums yet in this period.');
    overlayRefs.bestDay.textContent = formatBestDay(recap.bestDay) || 'No plays yet in this period.';
    if (overlayRefs.note) {
      const estimated = Array.isArray(history) && history.some((entry) => entry && entry.estimated);
      overlayRefs.note.textContent = estimated
        ? 'Earlier plays are estimated from your local listening stats; new plays are recorded exactly.'
        : '';
    }
  }

  function openOverlay() {
    if (!current) return;
    if (!overlayEl) {
      overlayEl = buildOverlay();
      if (doc.body) doc.body.appendChild(overlayEl);
    }
    if (!overlayEl.parentNode && doc.body) doc.body.appendChild(overlayEl);
    fillOverlay();
    lastFocused = doc.activeElement || null;
    overlayEl.classList.add('rr-open');
    overlayOpen = true;
    try {
      if (overlayRefs && overlayRefs.panel) overlayRefs.panel.focus();
    } catch (_) {}
  }

  function closeOverlay() {
    if (!overlayOpen) return;
    overlayOpen = false;
    if (overlayEl) overlayEl.classList.remove('rr-open');
    if (lastFocused && typeof lastFocused.focus === 'function') {
      try { lastFocused.focus(); } catch (_) {}
    }
    lastFocused = null;
  }

  function dismissCurrent() {
    if (!current) { removeBanner(); return; }
    const periodKey = current.periodKey;
    dismissPeriod(periodKey, null);
    closeOverlay();
    removeBanner();
    if (typeof cfg.onDismiss === 'function') {
      try {
        cfg.onDismiss(periodCopy(current.norm), periodKey);
      } catch (err) {
        warn('onDismiss failed: ' + (err && err.message ? err.message : err));
      }
    }
  }

  // -------------------------------------------------------------- public API
  function parseShouldShowArgs(periodArg, storageArg) {
    let period = periodArg;
    let storage = storageArg;
    let minPlaysOverride = null;
    if (isStorageLike(period) && !isStorageLike(storage)) {
      const periodLike = typeof period === 'string' || typeof period === 'number' ||
        period instanceof Date ||
        (period && typeof period === 'object' &&
          ('year' in period || 'type' in period || 'month' in period || 'periodKey' in period));
      if (!periodLike) { storage = period; period = undefined; }
    }
    if (storage && typeof storage === 'object' && !isStorageLike(storage) &&
        ('storage' in storage || 'minPlays' in storage || 'minPlayCount' in storage)) {
      const opts = storage;
      const n = toFiniteNumber(opts.minPlays != null ? opts.minPlays : opts.minPlayCount);
      if (Number.isFinite(n) && n >= 0) minPlaysOverride = n;
      storage = opts.storage || null;
    }
    return { period, storage: storage || null, minPlaysOverride };
  }

  function shouldShow(periodArg, storageArg) {
    try {
      const core = resolveCore(null);
      if (!core) { warnCoreMissing(); return false; }
      const parsed = parseShouldShowArgs(periodArg, storageArg);
      const norm = normalizePeriod(parsed.period, core);
      const periodKey = resolvePeriodKey(norm, null, core);
      if (isDismissed(periodKey, parsed.storage)) return false;
      const minPlays = parsed.minPlaysOverride != null ? parsed.minPlaysOverride : cfg.minPlays;
      if (current && current.periodKey === periodKey && current.recap &&
          current.recap.totalPlays != null && current.recap.totalPlays < minPlays) {
        return false;
      }
      if (current && current.periodKey === periodKey && current.recap &&
          current.recap.totalPlays != null && current.recap.totalPlays >= minPlays) {
        return true;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  // Manual "Recap" entry point: opens the overlay even when the period was
  // dismissed with Later or has fewer than minPlays. Banners stay gated by
  // showRecap; a user who explicitly asked for the recap should always see it.
  async function open(periodArg) {
    const core = resolveCore(null);
    if (!core) { warnCoreMissing(); return false; }
    try {
      let norm = normalizePeriod(periodArg, core);
      const obtained = await obtainRecap(norm, periodArg, core);
      if (!obtained || !obtained.raw) {
        warn('Recap unavailable: RiffRecapCore returned no recap for this period.');
        return false;
      }
      const raw = obtained.raw;
      if (periodArg == null && raw.period != null) {
        const fromRecap = normalizePeriod(raw.period, core);
        if (fromRecap) norm = fromRecap;
      }
      const recap = normalizeRecap(raw);
      if (!recap) return false;
      current = {
        norm,
        recap,
        raw,
        history: obtained.history,
        periodKey: resolvePeriodKey(norm, raw, core)
      };
      await domReady();
      openOverlay();
      return true;
    } catch (err) {
      warn('Failed to open recap: ' + (err && err.message ? err.message : err));
      return false;
    }
  }

  async function showRecap(periodArg) {
    const core = resolveCore(null);
    if (!core) { warnCoreMissing(); return false; }
    try {
      let norm = normalizePeriod(periodArg, core);
      let periodKey = resolvePeriodKey(norm, null, core);
      if (isDismissed(periodKey, null)) { removeBanner(); closeOverlay(); return false; }

      const obtained = await obtainRecap(norm, periodArg, core);
      if (!obtained || !obtained.raw) {
        warn('Recap unavailable: RiffRecapCore returned no recap for this period.');
        removeBanner();
        return false;
      }
      const raw = obtained.raw;
      // A recap for a specific period wins over our default when no period was asked for.
      if (periodArg == null && raw.period != null) {
        const fromRecap = normalizePeriod(raw.period, core);
        if (fromRecap && (fromRecap.year !== norm.year || fromRecap.type !== norm.type || fromRecap.month !== norm.month)) {
          norm = fromRecap;
        }
      }
      periodKey = resolvePeriodKey(norm, raw, core);
      if (isDismissed(periodKey, null)) { removeBanner(); closeOverlay(); return false; }

      const recap = normalizeRecap(raw);
      if (!recap) { removeBanner(); return false; }
      current = { norm, recap, raw, history: obtained.history, periodKey };

      const totalPlays = recap.totalPlays != null ? recap.totalPlays : 0;
      if (totalPlays < cfg.minPlays) { removeBanner(); closeOverlay(); return false; }

      await domReady();
      const banner = buildBanner(norm);
      const point = resolveMountPoint();
      if (!point || !point.parent) {
        warn('No mount point found for the recap banner.');
        return false;
      }
      removeBanner();
      if (point.append) point.parent.appendChild(banner);
      else point.parent.insertBefore(banner, point.before || null);
      bannerEl = banner;
      return true;
    } catch (err) {
      warn('Failed to show recap: ' + (err && err.message ? err.message : err));
      return false;
    }
  }

  function hide() {
    closeOverlay();
    removeBanner();
  }

  function mount(opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    warnedCoreMissing = false;

    const minPlaysRaw = toFiniteNumber(options.minPlays != null ? options.minPlays : options.minPlayCount);
    cfg.minPlays = Number.isFinite(minPlaysRaw) && minPlaysRaw >= 0 ? minPlaysRaw : DEFAULT_MIN_PLAYS;
    cfg.recapCore = options.recapCore || null;
    cfg.streakCore = options.streakCore || null;
    cfg.historyProvider = options.historyProvider != null ? options.historyProvider
      : (options.getHistory != null ? options.getHistory
        : (options.history != null ? options.history : null));
    cfg.onPlayTrack = typeof options.onPlayTrack === 'function' ? options.onPlayTrack
      : (typeof options.onPlay === 'function' ? options.onPlay : null);
    cfg.onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss
      : (typeof options.onHide === 'function' ? options.onHide : null);
    cfg.storage = options.storage || null;
    cfg.mountTarget = options.mountPoint || options.target || options.slot || options.element || options.mountEl || null;
    cfg.recapOpts = options.recapOptions || options.recapOpts || options.coreOptions || null;
    const tz = toFiniteNumber(options.tzOffsetMin);
    cfg.tzOffsetMin = Number.isFinite(tz) ? tz : null;

    closeOverlay();
    removeBanner();
    current = null;

    const core = resolveCore(null);
    if (!core) { warnCoreMissing(); return api; }

    if (options.autoShow !== false) {
      const period = options.period != null ? options.period : options.defaultPeriod;
      // Fire and forget: failures are warned inside showRecap, never thrown.
      Promise.resolve(showRecap(period)).catch(() => {});
    }
    return api;
  }

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('keydown', (event) => {
      if (overlayOpen && (event.key === 'Escape' || event.key === 'Esc')) {
        event.preventDefault();
        closeOverlay();
      }
    });
  }

  const api = { mount, showRecap, open, hide, shouldShow };
  root.RiffRecapUI = api;
})();
