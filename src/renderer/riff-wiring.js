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
      if (!entry) return;
      var rawId = String(entry.trackId || entry.id || '');
      var prefixed = rawId.match(/^([a-z]+):(.+)$/i);
      var platform = String(entry.source || (prefixed ? prefixed[1] : 'ytmusic')).toLowerCase();
      if (platform === 'youtube' || platform === 'yt') platform = 'ytmusic';
      var id = prefixed && /^(ytmusic|youtube|yt|soundcloud|sc|local|tiktok)$/i.test(prefixed[1]) ? prefixed[2] : rawId;
      var track = {
        id: id,
        resolvedYtId: platform === 'ytmusic' ? id : undefined,
        title: entry.title || '',
        artist: entry.artist || '',
        album: entry.album || '',
        duration: Number(entry.durationSec || entry.duration) || 0,
        thumbnail: entry.cover || entry.thumbnail || '',
        platform: platform || 'ytmusic',
        source: platform || 'ytmusic'
      };
      if (typeof window.playTrack === 'function' && track.id) window.playTrack(track, [track], 0, 'recap');
    } catch (_) {}
  }

  function recapPeriodForButton(now) {
    var period = upstreamPeriod(now);
    if (period && period.type === 'year') return period;
    return { type: 'year', year: now.getFullYear() };
  }

  function openRecap() {
    try {
      if (!window.RiffRecapUI) return false;
      var period = recapPeriodForButton(new Date());
      if (typeof window.RiffRecapUI.open === 'function') return window.RiffRecapUI.open(period);
      if (typeof window.RiffRecapUI.showRecap === 'function') return window.RiffRecapUI.showRecap(period);
    } catch (e) { console.warn('[RiffWiring] open recap failed', e); }
    return false;
  }

  function ensureRecapButton() {
    try {
      if (document.getElementById('btn-riff-recap')) return true;
      var host = document.getElementById('top-nav-profile-actions');
      if (!host || typeof document.createElement !== 'function') return false;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'btn-riff-recap';
      btn.className = 'top-recap-btn';
      btn.title = 'Your listening recap';
      btn.setAttribute('aria-label', 'Open your listening recap');
      btn.innerHTML = '<svg viewBox="0 0 48 48" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M24 4c1.2 8.5 4.8 13.8 15 16-10.2 2.2-13.8 7.5-15 16-1.2-8.5-4.8-13.8-15-16C19.2 17.8 22.8 12.5 24 4Z"/></svg><span>Recap</span>';
      btn.addEventListener('click', openRecap);
      host.insertBefore(btn, host.firstChild);
      return true;
    } catch (_) { return false; }
  }

  var mounted = false;
  function mount() {
    if (mounted) return true;
    var hasRecap = typeof window.RiffRecapUI === 'object' && window.RiffRecapUI;
    var hasStreak = typeof window.RiffStreakUI === 'object' && window.RiffStreakUI;
    if (!hasRecap && !hasStreak) return false;
    mounted = true;
    try {
      if (window.RiffRecapBackfill && typeof window.RiffRecapBackfill.ensure === 'function') {
        window.RiffRecapBackfill.ensure();
      }
    } catch (_) {}
    // If this install just got history backfilled, forget any earlier "Later"
    // for the current period so the banner can actually appear once.
    try {
      var backfill = window.RiffRecapBackfill;
      if (backfill && backfill.lastResult) {
        var backfillPeriod = upstreamPeriod(new Date());
        if (backfillPeriod) {
          var backfillKey = backfillPeriod.type === 'month'
            ? backfillPeriod.year + '-' + String(backfillPeriod.month).padStart(2, '0')
            : String(backfillPeriod.year);
          localStorage.removeItem('riff_recap_dismissed_' + backfillKey);
        }
      }
    } catch (_) {}
    var tzOffsetMin = -new Date().getTimezoneOffset();
    if (hasStreak) {
      try {
        window.RiffStreakUI.mount({
          streakCore: window.RiffStreakCore,
          historyProvider: readRecapLog,
          tzOffsetMin: tzOffsetMin,
          nowFn: function () { return new Date(); },
          onRecap: hasRecap ? openRecap : null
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
          minPlays: 1,
          autoShow: Boolean(period),
          onPlayTrack: playRecapTrack,
          onDismiss: function (dismissedPeriod) { markUpstreamSeen(dismissedPeriod || period); }
        });
      } catch (e) { console.warn('[RiffWiring] recap mount failed', e); }
    }
    ensureRecapButton();
    setTimeout(refresh, 800);
    return true;
  }

  function refresh() {
    ensureRecapButton();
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

  window.RiffWiring = { mount: mount, refresh: refresh, openRecap: openRecap, readRecapLog: readRecapLog, upstreamPeriod: upstreamPeriod };
})();
