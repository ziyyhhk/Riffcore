// Streak bar UI. Vanilla JS, no deps. Consumes a [data-streak-slot]
// element when present, otherwise inserts above the "Jump back in" section.
// API: RiffStreakUI.mount({ streakCore, historyProvider, nowFn }), refresh(), render(state).
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var FLAME_PATH = 'M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67zM11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z';

  var STATUS_TEXT = {
    'active': 'Keep it burning',
    'at-risk': 'Listen to a full song to keep your streak',
    'dead': 'Streak ended, play a full song to start again',
    'none': 'Finish a full song to start a streak'
  };

  var config = { streakCore: null, historyProvider: null, nowFn: null, tzOffsetMin: undefined, onRecap: null };
  var els = null;
  var gradSeq = 0;
  var warnedMissingCore = false;
  var warnedNoTarget = false;
  var warnedCompute = false;

  function getDoc() {
    if (typeof document !== 'undefined' && document) return document;
    if (global && global.document) return global.document;
    if (typeof window !== 'undefined' && window.document) return window.document;
    return null;
  }

  function warn(message) {
    if (typeof console !== 'undefined' && console && typeof console.warn === 'function') {
      console.warn(message);
    }
  }

  function warnMissingCore() {
    if (warnedMissingCore) return;
    warnedMissingCore = true;
    warn('[RiffStreakUI] streak core not found; streak bar not rendered. Pass { streakCore } to mount().');
  }

  function isThenable(value) {
    return !!value && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
  }

  function svgEl(doc, tag) {
    if (typeof doc.createElementNS === 'function') return doc.createElementNS(SVG_NS, tag);
    return doc.createElement(tag);
  }

  function makeGradient(doc, id, stops) {
    var grad = svgEl(doc, 'linearGradient');
    grad.setAttribute('id', id);
    grad.setAttribute('x1', '0');
    grad.setAttribute('y1', '1');
    grad.setAttribute('x2', '0');
    grad.setAttribute('y2', '0');
    for (var i = 0; i < stops.length; i++) {
      var stop = svgEl(doc, 'stop');
      stop.setAttribute('offset', stops[i][0]);
      stop.setAttribute('stop-color', stops[i][1]);
      grad.appendChild(stop);
    }
    return grad;
  }

  function makeSpark(doc, size) {
    var svg = svgEl(doc, 'svg');
    svg.setAttribute('viewBox', '0 0 48 48');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var path = svgEl(doc, 'path');
    path.setAttribute('d', 'M24 4c1.2 8.5 4.8 13.8 15 16-10.2 2.2-13.8 7.5-15 16-1.2-8.5-4.8-13.8-15-16C19.2 17.8 22.8 12.5 24 4Z');
    svg.appendChild(path);
    return svg;
  }

  function buildBar(doc) {
    gradSeq += 1;
    var hotId = 'rs-flame-hot-' + gradSeq;
    var amberId = 'rs-flame-amber-' + gradSeq;

    var bar = doc.createElement('section');
    bar.className = 'rs-bar rs--none rs-none';
    bar.setAttribute('role', 'status');
    bar.setAttribute('aria-label', '0 day streak. ' + STATUS_TEXT.none);
    bar.setAttribute('data-state', 'none');
    bar.setAttribute('data-today-qualified', 'false');

    var row = doc.createElement('div');
    row.className = 'rs-row';

    var flame = doc.createElement('span');
    flame.className = 'rs-flame';
    flame.setAttribute('aria-hidden', 'true');

    var svg = svgEl(doc, 'svg');
    svg.setAttribute('class', 'rs-flame-svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');

    var defs = svgEl(doc, 'defs');
    defs.appendChild(makeGradient(doc, hotId, [
      ['0%', '#E64A19'], ['55%', '#FB8C00'], ['100%', '#FFCA28']
    ]));
    defs.appendChild(makeGradient(doc, amberId, [
      ['0%', '#EF6C00'], ['60%', '#FFA726'], ['100%', '#FFD54F']
    ]));
    svg.appendChild(defs);

    var flamePath = svgEl(doc, 'path');
    flamePath.setAttribute('class', 'rs-flame-path');
    flamePath.setAttribute('d', FLAME_PATH);
    flamePath.setAttribute('fill', 'none');
    flamePath.setAttribute('stroke', '#9AA0A6');
    flamePath.setAttribute('stroke-width', '1.7');
    flamePath.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(flamePath);
    flame.appendChild(svg);

    var countLine = doc.createElement('span');
    countLine.className = 'rs-count-line';

    var countEl = doc.createElement('span');
    countEl.className = 'rs-count';
    countEl.textContent = '0';

    var labelEl = doc.createElement('span');
    labelEl.className = 'rs-label';
    labelEl.textContent = ' day streak';

    countLine.appendChild(countEl);
    countLine.appendChild(labelEl);

    var statusEl = doc.createElement('span');
    statusEl.className = 'rs-status';
    statusEl.textContent = STATUS_TEXT.none;

    row.appendChild(flame);
    row.appendChild(countLine);
    row.appendChild(statusEl);

    var recapBtn = null;
    if (typeof config.onRecap === 'function') {
      recapBtn = doc.createElement('button');
      recapBtn.type = 'button';
      recapBtn.className = 'rs-recap-btn';
      recapBtn.setAttribute('aria-label', 'Open your listening recap');
      recapBtn.appendChild(makeSpark(doc, 13));
      var recapLabel = doc.createElement('span');
      recapLabel.textContent = 'Recap';
      recapBtn.appendChild(recapLabel);
      recapBtn.addEventListener('click', function () {
        try { config.onRecap(); } catch (err) { warn('[RiffStreakUI] onRecap failed: ' + (err && err.message ? err.message : err)); }
      });
      row.appendChild(recapBtn);
    }

    var track = doc.createElement('div');
    track.className = 'rs-track';
    track.setAttribute('aria-hidden', 'true');

    var trackFill = doc.createElement('span');
    trackFill.className = 'rs-track-fill';
    track.appendChild(trackFill);

    bar.appendChild(row);
    bar.appendChild(track);

    els = {
      bar: bar,
      flamePath: flamePath,
      hotId: hotId,
      amberId: amberId,
      countEl: countEl,
      statusEl: statusEl,
      recapBtn: recapBtn,
      trackFill: trackFill
    };
  }

  function closestSection(el) {
    var node = el;
    while (node) {
      if (node.tagName && String(node.tagName).toUpperCase() === 'SECTION') return node;
      node = node.parentNode;
    }
    return null;
  }

  function findTarget(doc) {
    if (typeof doc.querySelector === 'function') {
      var slot = doc.querySelector('[data-streak-slot]');
      if (slot) return { slot: slot };
    }
    if (typeof doc.getElementById === 'function') {
      var byId = doc.getElementById('sp-quick-sec') || doc.getElementById('section-jump-back');
      if (byId) return { before: byId };
    }
    if (typeof doc.querySelectorAll === 'function') {
      var headings = doc.querySelectorAll('h1, h2, h3, h4');
      for (var i = 0; i < headings.length; i++) {
        var headingText = String(headings[i].textContent || '').trim().toLowerCase();
        if (headingText.indexOf('jump back in') !== -1) {
          return { before: closestSection(headings[i]) || headings[i] };
        }
      }
      var labels = doc.querySelectorAll('span, div');
      for (var j = 0; j < labels.length; j++) {
        var labelText = String(labels[j].textContent || '').trim().toLowerCase();
        if (labelText === 'jump back in') {
          return { before: closestSection(labels[j]) || labels[j] };
        }
      }
    }
    return null;
  }

  function ensureBar() {
    var doc = getDoc();
    if (!doc) return false;
    if (!els) buildBar(doc);
    var target = findTarget(doc);
    if (!target) {
      if (!warnedNoTarget) {
        warnedNoTarget = true;
        warn('[RiffStreakUI] no [data-streak-slot] or "Jump back in" heading found; streak bar not inserted.');
      }
      return false;
    }
    warnedNoTarget = false;
    var bar = els.bar;
    if (target.slot) {
      if (bar.parentNode !== target.slot) target.slot.appendChild(bar);
    } else if (target.before && target.before.parentNode) {
      if (bar.parentNode !== target.before.parentNode || bar.nextSibling !== target.before) {
        target.before.parentNode.insertBefore(bar, target.before);
      }
    } else {
      return false;
    }
    return true;
  }

  function globalCore() {
    if (!global) return null;
    return global.RiffStreakCore || global.RiffStreak || global.StreakCore || global.streakCore || null;
  }

  function resolveCore() {
    return config.streakCore || globalCore();
  }

  function pickCompute(core) {
    if (!core) return null;
    var names = ['computeStreak', 'compute', 'getStreak', 'calculateStreak', 'calculate'];
    for (var i = 0; i < names.length; i++) {
      if (typeof core[names[i]] === 'function') return { fn: core[names[i]], ctx: core };
    }
    if (typeof core === 'function') return { fn: core, ctx: null };
    return null;
  }

  function resolveNow() {
    if (typeof config.nowFn === 'function') return config.nowFn();
    if (config.nowFn !== null && config.nowFn !== undefined) return config.nowFn;
    return new Date();
  }

  function extractHistory(value) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
      if (Array.isArray(value.history)) return value.history;
      if (Array.isArray(value.events)) return value.events;
      if (Array.isArray(value.plays)) return value.plays;
    }
    return [];
  }

  function resolveHistory() {
    var provider = config.historyProvider;
    if (provider === null || provider === undefined) return [];
    if (Array.isArray(provider)) return provider;
    if (typeof provider === 'function') {
      var produced = provider();
      return produced === null || produced === undefined ? [] : produced;
    }
    if (typeof provider === 'object') {
      if (Array.isArray(provider.history)) return provider.history;
      if (typeof provider.getHistory === 'function') {
        var got = provider.getHistory();
        return got === null || got === undefined ? [] : got;
      }
      if (typeof provider.toArray === 'function') return provider.toArray();
    }
    return [];
  }

  function isStateResult(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return ('count' in value) || ('state' in value) || ('status' in value) ||
      ('todayQualified' in value) || ('currentStreak' in value) || ('streak' in value);
  }

  function computeCandidates(history, now) {
    // streak-core signature is computeStreak(history, { now, tzOffsetMin }), so
    // the options-object form goes first; a bare (history, now) core that throws
    // on options is caught by runCandidates and retried with the next form.
    var opts = (now && typeof now === 'object' && !(now instanceof Date))
      ? now
      : { now: now, history: history };
    if (config.tzOffsetMin !== undefined && opts.tzOffsetMin === undefined) {
      opts = { now: opts.now, history: history, tzOffsetMin: config.tzOffsetMin };
    }
    var candidates = [
      [history, opts],
      [history, now],
      [{ history: history, now: now }],
      [history],
      [now],
      []
    ];
    if (typeof config.nowFn === 'function') {
      candidates.push([history, { now: config.nowFn }]);
      candidates.push([history, config.nowFn]);
    }
    return candidates;
  }

  function runCandidates(picked, candidates, index) {
    var i = index;
    while (i < candidates.length) {
      var result;
      try {
        result = picked.fn.apply(picked.ctx, candidates[i]);
      } catch (err) {
        i += 1;
        continue;
      }
      if (isThenable(result)) {
        return result.then(function (resolved) {
          if (isStateResult(resolved)) return resolved;
          return runCandidates(picked, candidates, i + 1);
        }, function () {
          return runCandidates(picked, candidates, i + 1);
        });
      }
      if (isStateResult(result)) return result;
      i += 1;
    }
    return null;
  }

  function firstDefined(obj, keys) {
    for (var i = 0; i < keys.length; i++) {
      if (obj[keys[i]] !== undefined && obj[keys[i]] !== null) return obj[keys[i]];
    }
    return undefined;
  }

  function toBool(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'string') {
      var lowered = value.trim().toLowerCase();
      if (lowered === 'true' || lowered === '1' || lowered === 'yes') return true;
      if (lowered === 'false' || lowered === '0' || lowered === 'no' || lowered === '') return false;
    }
    return Boolean(value);
  }

  function normalizeState(state) {
    var source = (state && typeof state === 'object' && !Array.isArray(state)) ? state : {};

    var rawCount = firstDefined(source, ['count', 'currentStreak', 'current', 'streak', 'days', 'dayStreak']);
    var count = Math.floor(Number(rawCount) || 0);
    if (!Number.isFinite(count) || count < 0) count = 0;

    var todayQualified = toBool(firstDefined(source, [
      'todayQualified', 'qualifiedToday', 'isTodayQualified', 'todayDone', 'today'
    ]));

    var rawState = firstDefined(source, ['state', 'status', 'phase']);
    var key = (typeof rawState === 'string') ? rawState.trim().toLowerCase() : '';
    var canonical = null;
    if (key === 'active' || key === 'alive' || key === 'burning' || key === 'qualified' ||
        key === 'today-qualified' || key === 'today_qualified') {
      canonical = 'active';
    } else if (key === 'at-risk' || key === 'at_risk' || key === 'atrisk' || key === 'at risk' ||
        key === 'risk' || key === 'pending' || key === 'pending-today') {
      canonical = 'at-risk';
    } else if (key === 'dead' || key === 'ended' || key === 'broken' || key === 'lost' || key === 'expired') {
      canonical = 'dead';
    } else if (key === 'none' || key === 'empty' || key === 'new' || key === 'idle') {
      canonical = 'none';
    }

    if (!canonical) {
      var previous = Number(firstDefined(source, ['previousCount', 'lastStreak']));
      if (count > 0 && todayQualified === true) {
        canonical = 'active';
      } else if (count > 0) {
        canonical = 'at-risk';
      } else if (source.hadStreak || source.hasHadStreak || source.wasActive || source.streakEnded ||
          (Number.isFinite(previous) && previous > 0)) {
        canonical = 'dead';
      } else {
        canonical = 'none';
      }
    }

    if (canonical === 'dead' || canonical === 'none') count = 0;
    if (todayQualified === null) todayQualified = (canonical === 'active');

    return { count: count, state: canonical, todayQualified: todayQualified };
  }

  function applyFlame(state) {
    if (!els || !els.flamePath) return;
    var path = els.flamePath;
    if (state === 'active') {
      path.setAttribute('fill', 'url(#' + els.hotId + ')');
      path.setAttribute('stroke', 'none');
      path.setAttribute('stroke-width', '0');
    } else if (state === 'at-risk') {
      // 24h+ without a listen: the flame goes grey until the next full song.
      path.setAttribute('fill', '#9AA0A6');
      path.setAttribute('stroke', 'none');
      path.setAttribute('stroke-width', '0');
    } else if (state === 'dead') {
      path.setAttribute('fill', '#878B91');
      path.setAttribute('stroke', 'none');
      path.setAttribute('stroke-width', '0');
    } else {
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', '#9AA0A6');
      path.setAttribute('stroke-width', '1.7');
      path.setAttribute('stroke-linejoin', 'round');
    }
  }

  function render(state) {
    var normalized = normalizeState(state);
    if (!ensureBar() && !els) return normalized;
    if (!els) return normalized;

    els.bar.className = 'rs-bar rs--' + normalized.state + ' rs-' + normalized.state;
    els.bar.setAttribute('data-state', normalized.state);
    els.bar.setAttribute('data-today-qualified', normalized.todayQualified ? 'true' : 'false');
    if (els.bar.dataset && typeof els.bar.dataset === 'object') {
      els.bar.dataset.state = normalized.state;
      els.bar.dataset.todayQualified = normalized.todayQualified ? 'true' : 'false';
    }
    els.countEl.textContent = String(normalized.count);
    els.statusEl.textContent = STATUS_TEXT[normalized.state];
    els.bar.setAttribute('aria-label', normalized.count + ' day streak. ' + STATUS_TEXT[normalized.state]);
    if (els.trackFill && els.trackFill.style) {
      els.trackFill.style.width = normalized.todayQualified ? '100%' : '0%';
    }
    applyFlame(normalized.state);
    return normalized;
  }

  function renderNoneFallback() {
    if (!warnedCompute) {
      warnedCompute = true;
      warn('[RiffStreakUI] computeStreak returned no usable state; rendering empty streak.');
    }
    return render(null);
  }

  function computeAndRender(history) {
    var picked = pickCompute(resolveCore());
    if (!picked) {
      warnMissingCore();
      return null;
    }
    warnedMissingCore = false;

    var now;
    try {
      now = resolveNow();
    } catch (err) {
      now = new Date();
    }

    var result = runCandidates(picked, computeCandidates(history, now), 0);
    if (isThenable(result)) {
      return result.then(function (resolved) {
        if (isStateResult(resolved)) {
          warnedCompute = false;
          return render(resolved);
        }
        return renderNoneFallback();
      }, function () {
        return renderNoneFallback();
      });
    }
    if (isStateResult(result)) {
      warnedCompute = false;
      return render(result);
    }
    return renderNoneFallback();
  }

  function refresh(arg) {
    if (arg && typeof arg === 'object' && !Array.isArray(arg) && isStateResult(arg)) {
      return render(arg);
    }
    if (Array.isArray(arg)) {
      return computeAndRender(arg);
    }

    var picked = pickCompute(resolveCore());
    if (!picked) {
      warnMissingCore();
      return null;
    }

    var history;
    try {
      history = resolveHistory();
    } catch (err) {
      warn('[RiffStreakUI] historyProvider failed; rendering empty streak.');
      history = [];
    }

    if (isThenable(history)) {
      return history.then(function (resolved) {
        return computeAndRender(extractHistory(resolved));
      }, function () {
        return computeAndRender([]);
      });
    }
    return computeAndRender(extractHistory(history));
  }

  function mount(options) {
    var opts = (options && typeof options === 'object') ? options : {};
    if ('streakCore' in opts) {
      config.streakCore = opts.streakCore;
    } else if (pickCompute(opts)) {
      config.streakCore = opts;
    }
    if ('historyProvider' in opts) config.historyProvider = opts.historyProvider;
    if ('nowFn' in opts) {
      config.nowFn = opts.nowFn;
    } else if ('now' in opts) {
      config.nowFn = opts.now;
    }
    if ('tzOffsetMin' in opts) config.tzOffsetMin = opts.tzOffsetMin;
    if ('onRecap' in opts) config.onRecap = typeof opts.onRecap === 'function' ? opts.onRecap : null;

    if (!pickCompute(resolveCore())) {
      warnMissingCore();
      return null;
    }
    warnedMissingCore = false;
    ensureBar();
    return refresh();
  }

  var RiffStreakUI = {
    mount: mount,
    refresh: refresh,
    render: render
  };

  if (typeof window !== 'undefined' && window) window.RiffStreakUI = RiffStreakUI;
  if (global) global.RiffStreakUI = RiffStreakUI;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RiffStreakUI;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
