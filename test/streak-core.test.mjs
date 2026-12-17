import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';

// streak-core.js is a plain (classic) script like next-track.js/scrubber.js:
// it attaches window/globalThis.RiffStreakCore and also sets module.exports.
const require = createRequire(import.meta.url);
const coreViaRequire = require('../src/renderer/streak-core.js');

const { dayKey, qualifies, qualifyingDays, computeStreak, applyPlay } = globalThis.RiffStreakCore;

const T = (iso) => Date.parse(iso);
// A full song by default (180s, played in full), timestamped midday UTC on the given date.
const fullOn = (date, over = {}) => ({
  ts: T(`${date}T12:00:00.000Z`),
  durationSec: 180,
  playedSec: 180,
  endedNaturally: false,
  ...over
});
const NOW = T('2026-03-15T12:00:00.000Z'); // 2026-03-15 midday UTC

test('browser global and Node export are the same API object', () => {
  assert.equal(coreViaRequire, globalThis.RiffStreakCore);
  for (const name of ['dayKey', 'qualifies', 'qualifyingDays', 'computeStreak', 'applyPlay']) {
    assert.equal(typeof coreViaRequire[name], 'function', name);
  }
});

test('qualifies: >=90% played, or ended naturally, on a >=30s song', () => {
  assert.equal(qualifies(fullOn('2026-03-15')), true);
  assert.equal(qualifies(fullOn('2026-03-15', { playedSec: 162 })), true); // exactly 90% of 180
  assert.equal(qualifies(fullOn('2026-03-15', { playedSec: 161 })), false);
  assert.equal(qualifies(fullOn('2026-03-15', { playedSec: 10, endedNaturally: true })), true);
  assert.equal(qualifies(fullOn('2026-03-15', { durationSec: 30, playedSec: 27 })), true); // boundary both rules
});

test('qualifies: partial listens and short clips do not count', () => {
  assert.equal(qualifies(fullOn('2026-03-15', { playedSec: 54 })), false); // 30% listened
  assert.equal(qualifies(fullOn('2026-03-15', { durationSec: 20, playedSec: 20, endedNaturally: true })), false);
  assert.equal(qualifies(fullOn('2026-03-15', { durationSec: 29, playedSec: 29 })), false);
  assert.equal(qualifies(null), false);
  assert.equal(qualifies(undefined), false);
  assert.equal(qualifies({}), false);
  assert.equal(qualifies(fullOn('2026-03-15', { durationSec: undefined, duration: undefined })), false);
});

test('dayKey: fixed-offset frame, no host timezone surprises', () => {
  assert.equal(dayKey(T('2026-03-15T12:00:00.000Z')), '2026-03-15');
  assert.equal(dayKey(T('2026-03-15T00:00:00.000Z')), '2026-03-15');
  assert.equal(dayKey(T('2026-03-15T23:59:59.999Z')), '2026-03-15');
  // UTC+2 pushes 23:30Z over midnight into the next local day.
  assert.equal(dayKey(T('2026-03-15T23:30:00.000Z'), 120), '2026-03-16');
  assert.equal(dayKey(T('2026-03-15T23:30:00.000Z'), 0), '2026-03-15');
  // UTC-5 pulls 01:00Z back into the previous local day.
  assert.equal(dayKey(T('2026-03-16T01:00:00.000Z'), -300), '2026-03-15');
  assert.equal(dayKey('not-a-date'), null);
  assert.equal(dayKey(NaN), null);
  assert.equal(dayKey(null), null);
});

test('qualifyingDays: Set of days with a full song, deduped, partials ignored', () => {
  const days = qualifyingDays([
    fullOn('2026-03-14'),
    fullOn('2026-03-14', { playedSec: 200 }), // same day again
    fullOn('2026-03-15', { playedSec: 54 }), // partial: ignored
    fullOn('2026-03-15', { durationSec: 20, playedSec: 20, endedNaturally: true }), // short: ignored
    { dayKey: '2026-03-10', durationSec: 100, playedSec: 95, endedNaturally: false }
  ]);
  assert.ok(days instanceof Set);
  assert.deepEqual([...days].sort(), ['2026-03-10', '2026-03-14']);
  assert.deepEqual([...qualifyingDays(null)], []);
  assert.deepEqual([...qualifyingDays('nope')], []);
});

test('computeStreak: no qualifying history is none/0', () => {
  const empty = {
    count: 0,
    state: 'none',
    todayQualified: false,
    lastQualifiedDayKey: null,
    yesterdayQualified: false,
    expiresDayKey: null,
    nextDeadlineTs: null
  };
  assert.deepEqual(computeStreak([], { now: NOW }), empty);
  // Partial-only history has never qualified, so it is still 'none', not 'dead'.
  assert.deepEqual(computeStreak([fullOn('2026-03-15', { playedSec: 54 })], { now: NOW }), empty);
});

test('computeStreak: full song today is active, count 1', () => {
  assert.deepEqual(computeStreak([fullOn('2026-03-15')], { now: NOW }), {
    count: 1,
    state: 'active',
    todayQualified: true,
    lastQualifiedDayKey: '2026-03-15',
    yesterdayQualified: false,
    expiresDayKey: '2026-03-16',
    nextDeadlineTs: T('2026-03-17T00:00:00.000Z')
  });
});

test('computeStreak: five consecutive days ending today count 5', () => {
  const history = ['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14', '2026-03-15'].map((d) => fullOn(d));
  const s = computeStreak(history, { now: NOW });
  assert.equal(s.state, 'active');
  assert.equal(s.count, 5);
  assert.equal(s.yesterdayQualified, true);
});

test('computeStreak: qualified yesterday, not today, is at-risk with count preserved', () => {
  const history = ['2026-03-11', '2026-03-12', '2026-03-13', '2026-03-14'].map((d) => fullOn(d));
  assert.deepEqual(computeStreak(history, { now: NOW }), {
    count: 4,
    state: 'at-risk',
    todayQualified: false,
    lastQualifiedDayKey: '2026-03-14',
    yesterdayQualified: true,
    expiresDayKey: '2026-03-15',
    nextDeadlineTs: T('2026-03-16T00:00:00.000Z')
  });
});

test('computeStreak: missed yesterday (a full day) is dead/0; next full song revives at 1', () => {
  const deadHistory = [fullOn('2026-03-13')];
  assert.deepEqual(computeStreak(deadHistory, { now: NOW }), {
    count: 0,
    state: 'dead',
    todayQualified: false,
    lastQualifiedDayKey: '2026-03-13',
    yesterdayQualified: false,
    expiresDayKey: null,
    nextDeadlineTs: null
  });
  const revived = computeStreak([...deadHistory, fullOn('2026-03-15')], { now: NOW });
  assert.equal(revived.state, 'active');
  assert.equal(revived.count, 1); // gap on 03-14 breaks the run
});

test('computeStreak: a partial or short song today does not qualify', () => {
  const yesterday = [fullOn('2026-03-14')];
  const partial = computeStreak([...yesterday, fullOn('2026-03-15', { playedSec: 54 })], { now: NOW });
  assert.equal(partial.state, 'at-risk');
  assert.equal(partial.todayQualified, false);
  assert.equal(partial.count, 1);
  const short = computeStreak(
    [...yesterday, fullOn('2026-03-15', { durationSec: 20, playedSec: 20, endedNaturally: true })],
    { now: NOW }
  );
  assert.equal(short.state, 'at-risk');
  assert.equal(short.count, 1);
});

test('computeStreak: consecutive days across a month boundary', () => {
  const nowMar1 = T('2026-03-01T12:00:00.000Z');
  const active = computeStreak([fullOn('2026-02-27'), fullOn('2026-02-28'), fullOn('2026-03-01')], { now: nowMar1 });
  assert.equal(active.state, 'active');
  assert.equal(active.count, 3);
  const atRisk = computeStreak([fullOn('2026-02-27'), fullOn('2026-02-28')], { now: nowMar1 });
  assert.equal(atRisk.state, 'at-risk');
  assert.equal(atRisk.count, 2);
  assert.equal(atRisk.lastQualifiedDayKey, '2026-02-28');
  assert.equal(atRisk.expiresDayKey, '2026-03-01');
});

test('computeStreak: tz offset pushes a play over midnight into today', () => {
  const entry = { ts: T('2026-03-15T23:30:00.000Z'), durationSec: 180, playedSec: 180, endedNaturally: false };
  const now = T('2026-03-16T01:00:00.000Z');
  // At UTC+2 both are local 2026-03-16; at UTC they fall on different days.
  const shifted = computeStreak([entry], { now, tzOffsetMin: 120 });
  assert.equal(shifted.state, 'active');
  assert.equal(shifted.todayQualified, true);
  assert.equal(shifted.lastQualifiedDayKey, '2026-03-16');
  assert.equal(shifted.nextDeadlineTs, T('2026-03-18T00:00:00.000Z') - 120 * 60000);
  // Same 1.5h-old play: inside the 24h grace window, so the streak stays lit
  // even though it is a different calendar day in UTC.
  const utc = computeStreak([entry], { now });
  assert.equal(utc.state, 'active');
  assert.equal(utc.lastQualifiedDayKey, '2026-03-15');
});

test('computeStreak: hour-based grace window (24h grey, 48h dead)', () => {
  const history = [fullOn('2026-03-14')]; // last full song at 12:00Z
  // 23h later: still lit.
  assert.equal(computeStreak(history, { now: T('2026-03-15T11:00:00.000Z') }).state, 'active');
  // Exactly 24h: grey, run count preserved.
  const grey = computeStreak(history, { now: T('2026-03-15T12:00:00.000Z') });
  assert.equal(grey.state, 'at-risk');
  assert.equal(grey.count, 1);
  // 47h: still grey (needs a full song to re-light).
  assert.equal(computeStreak(history, { now: T('2026-03-16T11:00:00.000Z') }).state, 'at-risk');
  // 48h: dead.
  const dead = computeStreak(history, { now: T('2026-03-16T12:00:00.000Z') });
  assert.equal(dead.state, 'dead');
  assert.equal(dead.count, 0);
  // A new full song re-lights it.
  const relit = computeStreak([...history, fullOn('2026-03-16')], { now: T('2026-03-16T12:30:00.000Z') });
  assert.equal(relit.state, 'active');
});

test('computeStreak: future-dated entries do not count', () => {
  const s = computeStreak([fullOn('2026-03-16')], { now: NOW });
  assert.equal(s.state, 'none');
  assert.equal(s.count, 0);
});

test('applyPlay: history mode is pure and extends a run', () => {
  const history = [fullOn('2026-03-14')];
  const before = JSON.stringify(history);
  const next = applyPlay(history, fullOn('2026-03-15'), { now: NOW });
  assert.equal(next.state, 'active');
  assert.equal(next.count, 2);
  assert.equal(history.length, 1);
  assert.equal(JSON.stringify(history), before);

  const partial = applyPlay(history, fullOn('2026-03-15', { playedSec: 54 }), { now: NOW });
  assert.equal(partial.state, 'at-risk');
  assert.equal(partial.count, 1);
});

test('applyPlay: streak-state mode revives, extends at-risk, and ignores non-qualifying plays', () => {
  const dead = computeStreak([fullOn('2026-03-10')], { now: NOW });
  assert.equal(dead.state, 'dead');
  const revived = applyPlay(dead, fullOn('2026-03-15'), { now: NOW });
  assert.equal(revived.state, 'active');
  assert.equal(revived.count, 1);

  const atRisk = computeStreak([fullOn('2026-03-13'), fullOn('2026-03-14')], { now: NOW });
  assert.equal(atRisk.state, 'at-risk');
  const extended = applyPlay(atRisk, fullOn('2026-03-15'), { now: NOW });
  assert.equal(extended.state, 'active');
  assert.equal(extended.count, 3);

  // Another full song later the same day does not double-count.
  const again = applyPlay(extended, fullOn('2026-03-15', { ts: T('2026-03-15T18:00:00.000Z') }), { now: NOW });
  assert.equal(again.count, 3);

  // A partial play leaves an at-risk streak at-risk.
  const stillAtRisk = applyPlay(atRisk, fullOn('2026-03-15', { playedSec: 54 }), { now: NOW });
  assert.equal(stillAtRisk.state, 'at-risk');
  assert.equal(stillAtRisk.count, 2);

  // Original state object untouched.
  assert.equal(atRisk.count, 2);
  assert.equal(atRisk.state, 'at-risk');
});

test('applyPlay: null state starts a streak at 1', () => {
  const s = applyPlay(null, fullOn('2026-03-15'), { now: NOW });
  assert.equal(s.state, 'active');
  assert.equal(s.count, 1);
});
