// Riff Rust wiring: mounts Monthly/Yearly Recap + listening Streak on the
// upstream home layout, fed by the riff_recap_log recorder (modules/audio.js).
// Upstream gating: yearly in Dec (and Jan 1-10 for last year), monthly on
// days 1-5 for the previous month. Everything is guarded: if a core UI is
// missing this file is a no-op.
(function () {
  'use strict';

  function readRecapLog() {
    try {
      if (typeof window.getRecapLogEntries === 'function') return window.getRecapLogEntries();
    } catch (_) {}
    try {
      const raw = localStorage.getItem('riff_recap_log');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function upstreamPeriod(now) {
    const month = now.getMonth();
    const date = now.getDate();
    if (month === 11) return { type: 'year', year: now.getFullYear(), month: null };
    if (month === 0 && date <= 10) return { type: 'year', year: now.getFullYear() - 1, month: null };
    if (date <= 5) {
      const target = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      return { type: 'month', year: target.getFullYear(), month: target.getMonth() + 1 };
    }
    return null;
  }

  function markUpstreamSeen(period) {
    if (!period) return;
    try {
      let key = null;
      if (period.type === 'year') key = 'riff_recap_seen_yearly_' + period.year;
      else key = 'riff_recap_seen_monthly_' + period.year + '_' + (period.month - 1);
      if (key) localStorage.setItem(key, '1');
    } catch (_) {}
  }

  function playRecapTrack(entry) {
    try {
      const track = entry && entry.trackId ? { id: entry.trackId, title: entry.title, artist: entry.artist, album: entry.album, duration: entry.durationSec, thumbnail: entry.cover, platform: entry.source || undefined } : entry;
      if (typeof window.playTrack === 'function' && track) window.playTrack(track, [track], 0, 'recap');
    } catch (_) {}
  }

  var mounted = false;
  function mount() {
    if (mounted) return true;
    var hasRecap = typeof window.RiffRecapUI === 'object' && window.RiffRecapUI;
    var hasStreak = typeof window.RiffStreakUI === 'object' && window.RiffStreakUI;
    if (!hasRecap && !hasStreak) return false;
    mounted = true;
    var tzOffsetMin = -new Date().getTimezoneOffset();
    if (hasStreak) {
      try {
        window.RiffStreakUI.mount({
          streakCore: window.RiffStreakCore,
          historyProvider: readRecapLog,
          tzOffsetMin: tzOffsetMin,
          nowFn: function () { return new Date(); }
        });
      } catch (e) { console.warn('[RiffWiring] streak mount failed', e); }
    }
    if (hasRecap) {
      var period = upstreamPeriod(new Date());
      try {
        window.RiffRecapUI.mount({
          recapCore: window.RiffRecapCore,
          streakCore: window.RiffStreakCore,
          historyProvider: readRecapLog,
          tzOffsetMin: tzOffsetMin,
          period: period,
          minPlays: 3,
          autoShow: Boolean(period),
          onPlayTrack: playRecapTrack,
          onDismiss: function (dismissedPeriod) { markUpstreamSeen(dismissedPeriod || period); }
        });
      } catch (e) { console.warn('[RiffWiring] recap mount failed', e); }
    }
    return true;
  }

  function refresh() {
    try { if (window.RiffStreakUI && window.RiffStreakUI.refresh) window.RiffStreakUI.refresh(); } catch (_) {}
  }

  var attempts = 0;
  var timer = setInterval(function () {
    attempts++;
    if (mount() || attempts >= 40) clearInterval(timer);
  }, 500);

  window.addEventListener('riff-recap-logged', function () { setTimeout(refresh, 300); });
  document.addEventListener('ended', function () { setTimeout(refresh, 600); }, true);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  setInterval(refresh, 60000);

  window.RiffWiring = { mount: mount, refresh: refresh, readRecapLog: readRecapLog, upstreamPeriod: upstreamPeriod };
})();
