// Riff Rust wiring: mounts listening Streak on the upstream home layout, fed
// by the riff_recap_log recorder (modules/audio.js), and drives the upstream
// v0.8.2 Recap (modules/ui.js openRiffRecapStory/showRecapInvite +
// modules/audio.js computeRecapStats). The fork's custom RiffRecapUI is no
// longer mounted here.
// Upstream gating: yearly in Dec (and Jan 1-10 for last year), monthly on
// days 1-5 for the previous month. Everything is guarded: if a core UI is
// missing this file is a no-op for that feature.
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

  // Upstream seen keys are checked by modules/ui.js gating. After a one-time
  // backfill the user has data worth showing, so forget any earlier seen /
  // dismissed marker for the current period exactly that once (backfill's
  // lastResult is only set on the run that actually wrote entries).
  function clearSeenKeysAfterBackfill() {
    try {
      const now = new Date();
      const year = now.getFullYear();
      const month0 = now.getMonth();
      const prev = new Date(year, month0 - 1, 1);
      const keys = [
        // Upstream fixed yearly key (modules/ui.js getRecapSeenStorageKey)
        // plus per-year variants written by the old fork wiring.
        'riff_recap_seen_yearly_2026',
        'riff_recap_seen_yearly_' + year,
        'riff_recap_seen_yearly_' + (year - 1),
        'riff_recap_seen_year_' + year,
        'riff_recap_seen_yearly_' + prev.getFullYear(),
        // Upstream monthly key uses the current month (0-based).
        'riff_recap_seen_monthly_' + year + '_' + month0,
        'riff_recap_seen_monthly_' + prev.getFullYear() + '_' + prev.getMonth(),
        'riff_recap_seen_month_' + year + '_' + month0,
        'riff_recap_seen_month_' + prev.getFullYear() + '_' + prev.getMonth(),
        // Legacy fork recap-ui dismissal keys.
        'riff_recap_dismissed_' + year,
        'riff_recap_dismissed_' + prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0'),
        'riff_recap_dismissed_' + year + '-' + String(month0 + 1).padStart(2, '0')
      ];
      keys.forEach(function (key) { try { localStorage.removeItem(key); } catch (_) {} });
    } catch (_) {}
  }

  // Manual button always opens the yearly recap (previous fork behavior);
  // computeRecapStats falls back to all log entries when the target year
  // has none yet, so this stays populated year-round.
  function recapPeriodForButton() {
    return 'yearly';
  }

  function openRecap() {
    try {
      if (typeof window.openRiffRecapStory !== 'function') return false;
      return window.openRiffRecapStory(recapPeriodForButton());
    } catch (e) { console.warn('[RiffWiring] open recap failed', e); }
    return false;
  }

  // Upstream-style auto invite: Dec / Jan 1-10 -> yearly, days 1-5 ->
  // previous month monthly, only when not already seen and log data exists.
  // modules/ui.js runs the same check itself at 3.5s; showRecapInvite marks
  // seen immediately, so whichever runs first shows the single banner.
  function maybeShowRecapInvite() {
    try {
      if (typeof window.showRecapInvite !== 'function') return false;
      var period = upstreamPeriod(new Date());
      if (!period) return false;
      if (readRecapLog().length === 0) return false;
      var now = new Date();
      var seen = false;
      if (period.type === 'year') {
        seen = Boolean(
          localStorage.getItem('riff_recap_seen_yearly_2026') ||
          localStorage.getItem('riff_recap_seen_yearly_' + period.year) ||
          localStorage.getItem('riff_recap_seen_year_' + now.getFullYear())
        );
      } else {
        seen = Boolean(
          localStorage.getItem('riff_recap_seen_monthly_' + now.getFullYear() + '_' + now.getMonth()) ||
          localStorage.getItem('riff_recap_seen_month_' + now.getFullYear() + '_' + now.getMonth())
        );
      }
      if (seen) return false;
      window.showRecapInvite(period.type === 'year' ? 'yearly' : 'monthly');
      return true;
    } catch (_) { return false; }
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
    var hasRecap = typeof window.openRiffRecapStory === 'function' && typeof window.showRecapInvite === 'function';
    var hasStreak = typeof window.RiffStreakUI === 'object' && window.RiffStreakUI;
    if (!hasRecap && !hasStreak) return false;
    mounted = true;
    try {
      if (window.RiffRecapBackfill && typeof window.RiffRecapBackfill.ensure === 'function') {
        window.RiffRecapBackfill.ensure();
      }
    } catch (_) {}
    // If this install just got history backfilled, forget any earlier seen /
    // dismissed marker for the current period so the banner can appear once.
    try {
      var backfill = window.RiffRecapBackfill;
      if (backfill && backfill.lastResult) clearSeenKeysAfterBackfill();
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
      try { maybeShowRecapInvite(); } catch (e) { console.warn('[RiffWiring] recap invite failed', e); }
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
