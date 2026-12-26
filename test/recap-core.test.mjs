import test from 'node:test';
import assert from 'node:assert/strict';

// recap-core.js is a plain (non-ESM) script: default import receives its
// module.exports, exactly like the CommonJS require() used by other tests.
import recapCore from '../src/renderer/recap-core.js';

const {
  normalizePeriod,
  inPeriod,
  computeRecap,
  previousPeriod,
  nextPeriod,
  periodLabel,
  emptyRecap,
  isQualifyingPlay
} = recapCore;

const NOV_2026 = { type: 'month', year: 2026, month: 11 };

function at(year, month1to12, day, hour = 12, minute = 0, second = 0, ms = 0) {
  return Date.UTC(year, month1to12 - 1, day, hour, minute, second, ms);
}

function entry(overrides = {}) {
  return {
    trackId: 't1',
    title: 'Song One',
    artist: 'Artist A',
    album: 'Album X',
    durationSec: 200,
    playedSec: 60,
    endedNaturally: false,
    ts: at(2026, 11, 2),
    ...overrides
  };
}

test('module attaches RiffRecapCore globally and exports the API', () => {
  assert.equal(globalThis.RiffRecapCore, recapCore);
  for (const name of ['normalizePeriod', 'inPeriod', 'computeRecap', 'previousPeriod', 'periodLabel', 'emptyRecap']) {
    assert.equal(typeof recapCore[name], 'function', name);
  }
});

test('normalizePeriod normalizes month and year periods', () => {
  assert.deepEqual(normalizePeriod({ type: 'month', year: 2026, month: 11 }), NOV_2026);
  assert.deepEqual(normalizePeriod({ type: 'year', year: 2026 }), { type: 'year', year: 2026, month: null });
  // A stray month on a year period is dropped.
  assert.deepEqual(normalizePeriod({ type: 'year', year: 2026, month: 5 }), { type: 'year', year: 2026, month: null });
  // Months roll over instead of clamping.
  assert.deepEqual(normalizePeriod({ type: 'month', year: 2026, month: 13 }), { type: 'month', year: 2027, month: 1 });
  assert.deepEqual(normalizePeriod({ type: 'month', year: 2026, month: 0 }), { type: 'month', year: 2025, month: 12 });
  // Missing fields fall back to a valid current-UTC period, never throw.
  const fallback = normalizePeriod();
  assert.equal(fallback.type, 'month');
  assert.ok(Number.isInteger(fallback.year));
  assert.ok(fallback.month >= 1 && fallback.month <= 12);
  assert.equal(normalizePeriod(null).type, 'month');
});

test('periodLabel matches the documented examples', () => {
  assert.equal(periodLabel({ type: 'year', year: 2026 }), 'Your 2026 Yearly Recap');
  assert.equal(periodLabel(NOV_2026), 'November 2026 Monthly Recap');
  assert.equal(periodLabel({ type: 'month', year: 2026, month: 1 }), 'January 2026 Monthly Recap');
});

test('previousPeriod / nextPeriod step across year boundaries', () => {
  assert.deepEqual(previousPeriod(NOV_2026), { type: 'month', year: 2026, month: 10 });
  assert.deepEqual(previousPeriod({ type: 'month', year: 2026, month: 1 }), { type: 'month', year: 2025, month: 12 });
  assert.deepEqual(nextPeriod({ type: 'month', year: 2026, month: 12 }), { type: 'month', year: 2027, month: 1 });
  assert.deepEqual(previousPeriod({ type: 'year', year: 2026 }), { type: 'year', year: 2025, month: null });
  assert.deepEqual(nextPeriod({ type: 'year', year: 2026 }), { type: 'year', year: 2027, month: null });
});

test('inPeriod includes month start and excludes the next month start (UTC default)', () => {
  assert.equal(inPeriod(entry({ ts: at(2026, 11, 1, 0, 0, 0, 0) }), NOV_2026), true);
  assert.equal(inPeriod(entry({ ts: at(2026, 11, 30, 23, 59, 59, 999) }), NOV_2026), true);
  assert.equal(inPeriod(entry({ ts: at(2026, 12, 1, 0, 0, 0, 0) }), NOV_2026), false);
  assert.equal(inPeriod(entry({ ts: at(2026, 10, 31, 23, 59, 59, 999) }), NOV_2026), false);
  assert.equal(inPeriod(null, NOV_2026), false);
  assert.equal(inPeriod(entry({ ts: NaN }), NOV_2026), false);
  assert.equal(inPeriod({ title: 'no ts' }, NOV_2026), false);
});

test('tzOffsetMin shifts boundaries with UTC-safe day math', () => {
  // 2026-10-31T23:30Z is already November at UTC+1 (tzOffsetMin +60).
  const lateOctUtc = entry({ ts: at(2026, 10, 31, 23, 30) });
  assert.equal(inPeriod(lateOctUtc, NOV_2026), false); // default 0 = UTC
  assert.equal(inPeriod(lateOctUtc, NOV_2026, { tzOffsetMin: 60 }), true);
  assert.equal(inPeriod(lateOctUtc, NOV_2026, { tzOffsetMin: -60 }), false);

  // 2026-11-01T00:30Z is still October at UTC-1 (tzOffsetMin -60).
  const earlyNovUtc = entry({ ts: at(2026, 11, 1, 0, 30) });
  assert.equal(inPeriod(earlyNovUtc, NOV_2026), true);
  assert.equal(inPeriod(earlyNovUtc, NOV_2026, { tzOffsetMin: -60 }), false);
  assert.equal(inPeriod(earlyNovUtc, { type: 'month', year: 2026, month: 10 }, { tzOffsetMin: -60 }), true);

  // bestDay/activeDays use the same shifted calendar day.
  const recap = computeRecap([lateOctUtc], NOV_2026, { tzOffsetMin: 60, now: 0 });
  assert.equal(recap.totalPlays, 1);
  assert.deepEqual(recap.bestDay, { date: '2026-11-01', plays: 1 });
  const utcRecap = computeRecap([lateOctUtc], NOV_2026, { now: 0 });
  assert.equal(utcRecap.totalPlays, 0);
});

test('qualifying-play rule: >=30s, >=50% of duration, or endedNaturally', () => {
  assert.equal(isQualifyingPlay(entry({ playedSec: 29, durationSec: 200 })), false);
  assert.equal(isQualifyingPlay(entry({ playedSec: 30, durationSec: 200 })), true);
  // 50% rule qualifies below 30s for short tracks.
  assert.equal(isQualifyingPlay(entry({ playedSec: 20, durationSec: 40 })), true);
  assert.equal(isQualifyingPlay(entry({ playedSec: 19, durationSec: 40 })), false);
  assert.equal(isQualifyingPlay(entry({ playedSec: 100, durationSec: 200 })), true); // exactly 50%
  // endedNaturally qualifies regardless of playedSec.
  assert.equal(isQualifyingPlay(entry({ playedSec: 5, durationSec: 200, endedNaturally: true })), true);
  assert.equal(isQualifyingPlay(entry({ playedSec: 0, durationSec: 200, endedNaturally: true })), true);
  // Missing duration cannot satisfy the fraction rule; missing fields never qualify alone.
  assert.equal(isQualifyingPlay(entry({ playedSec: 29, durationSec: undefined })), false);
  assert.equal(isQualifyingPlay({}), false);
  assert.equal(isQualifyingPlay(null), false);
});

test('qualifying thresholds are configurable via opts', () => {
  const thirtySec = entry({ playedSec: 30, durationSec: 200 });
  assert.equal(isQualifyingPlay(thirtySec, { minPlayedSec: 60 }), false);
  assert.equal(isQualifyingPlay(thirtySec, { minPlayedSec: 60, minFraction: 0.1 }), true); // 30 >= 20

  const half = entry({ playedSec: 50, durationSec: 200 });
  assert.equal(isQualifyingPlay(half, { minPlayedSec: 300, minFraction: 0.9 }), false);
  assert.equal(isQualifyingPlay(half, { minPlayedSec: 300, minFraction: 0.25 }), true);
});

test('computeRecap aggregates totals, uniques, tops, bestDay and activeDays', () => {
  const history = [
    entry({ trackId: 't1', durationSec: 200, playedSec: 60, ts: at(2026, 11, 2, 10) }),
    entry({ trackId: 't1', durationSec: 200, playedSec: 180, ts: at(2026, 11, 3, 10) }),
    entry({ trackId: 't2', title: 'Song Two', artist: 'Artist B', album: 'Album Y', durationSec: 200, playedSec: 120, ts: at(2026, 11, 3, 18) }),
    // Same artist as Artist A differing only by case; 50/100 qualifies via 50% rule.
    entry({ trackId: 't3', title: 'Song Three', artist: 'artist a', album: 'Album X', durationSec: 100, playedSec: 50, ts: at(2026, 11, 4, 9) }),
    // Non-qualifying: must not affect totals, uniques, bestDay or activeDays.
    entry({ trackId: 'tX', title: 'Ghost', artist: 'Artist Z', album: 'Album Z', durationSec: 200, playedSec: 5, ts: at(2026, 11, 5, 9) }),
    // Outside the period.
    entry({ trackId: 't1', durationSec: 200, playedSec: 200, ts: at(2026, 12, 1, 9) })
  ];

  const recap = computeRecap(history, NOV_2026, { now: 0 });

  assert.deepEqual(recap.period, NOV_2026);
  assert.equal(recap.type, 'month');
  assert.equal(recap.label, 'November 2026 Monthly Recap');
  assert.equal(recap.generatedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(recap.totalPlays, 4);
  assert.equal(recap.totalMinutes, 6.83); // (60+180+120+50) / 60, rounded to 2dp
  assert.equal(recap.uniqueTracks, 3);
  assert.equal(recap.uniqueArtists, 2); // Artist A (any case) + Artist B; Artist Z excluded
  assert.equal(recap.activeDays, 3); // Nov 2, 3, 4
  assert.deepEqual(recap.bestDay, { date: '2026-11-03', plays: 2 });

  assert.deepEqual(recap.topTracks, [
    { title: 'Song One', artist: 'Artist A', album: 'Album X', plays: 2, minutes: 4, trackId: 't1' },
    // 1-play tie: most recent ts wins (Song Three Nov 4 before Song Two Nov 3).
    { title: 'Song Three', artist: 'artist a', album: 'Album X', plays: 1, minutes: 0.83, trackId: 't3' },
    { title: 'Song Two', artist: 'Artist B', album: 'Album Y', plays: 1, minutes: 2, trackId: 't2' }
  ]);

  assert.equal(recap.topArtists.length, 2);
  assert.equal(recap.topArtists[0].plays, 3);
  assert.equal(recap.topArtists[0].artist.toLowerCase(), 'artist a');
  assert.deepEqual(recap.topArtists[1], { artist: 'Artist B', plays: 1 });

  assert.equal(recap.topAlbums.length, 2);
  assert.equal(recap.topAlbums[0].album, 'Album X');
  assert.equal(recap.topAlbums[0].plays, 3);
  assert.deepEqual(recap.topAlbums[1], { album: 'Album Y', artist: 'Artist B', plays: 1 });

  // Input history is not mutated.
  assert.equal(history.length, 6);
  assert.equal(history[0].trackId, 't1');
});

test('top ordering ties: plays desc, then most recent ts desc, then name asc', () => {
  const sameTs = at(2026, 11, 10, 12);
  const history = [
    entry({ trackId: 'a', title: 'Alpha', artist: 'Artist A', playedSec: 60, ts: at(2026, 11, 2) }),
    entry({ trackId: 'a', title: 'Alpha', artist: 'Artist A', playedSec: 60, ts: at(2026, 11, 3) }),
    entry({ trackId: 'b', title: 'Beta', artist: 'Artist B', playedSec: 60, ts: at(2026, 11, 4) }),
    entry({ trackId: 'b', title: 'Beta', artist: 'Artist B', playedSec: 60, ts: at(2026, 11, 5) }),
    // Equal plays and equal lastTs: name ascending decides.
    entry({ trackId: 'c', title: 'Zulu', artist: 'Artist C', playedSec: 60, ts: sameTs }),
    entry({ trackId: 'd', title: 'Mike', artist: 'Artist D', playedSec: 60, ts: sameTs })
  ];

  const recap = computeRecap(history, NOV_2026, { now: 0 });
  // Beta and Alpha both have 2 plays; Beta's latest play is more recent.
  assert.deepEqual(recap.topTracks.map(t => t.title), ['Beta', 'Alpha', 'Mike', 'Zulu']);
  // Artist ties follow the same rule (A vs B by recency, C vs D by name).
  assert.deepEqual(recap.topArtists.map(a => a.artist), ['Artist B', 'Artist A', 'Artist C', 'Artist D']);
});

test('bestDay ties resolve to the day with the most recent play', () => {
  const history = [
    entry({ ts: at(2026, 11, 2, 9) }),
    entry({ ts: at(2026, 11, 4, 9) })
  ];
  const recap = computeRecap(history, NOV_2026, { now: 0 });
  assert.deepEqual(recap.bestDay, { date: '2026-11-04', plays: 1 });
  assert.equal(recap.activeDays, 2);
});

test('topLimit caps each top list', () => {
  const history = [
    entry({ trackId: 't1', ts: at(2026, 11, 2) }),
    entry({ trackId: 't2', title: 'Song Two', artist: 'Artist B', album: 'Album Y', ts: at(2026, 11, 3) })
  ];
  const recap = computeRecap(history, NOV_2026, { now: 0, topLimit: 1 });
  assert.equal(recap.totalPlays, 2); // totals are not capped, only top lists
  assert.equal(recap.topTracks.length, 1);
  assert.equal(recap.topArtists.length, 1);
  assert.equal(recap.topAlbums.length, 1);
});

test('tracks without trackId group by title/artist/album', () => {
  const base = { durationSec: 200, playedSec: 60, endedNaturally: false, ts: at(2026, 11, 2) };
  const history = [
    { ...base, title: 'No Id Song', artist: 'Artist A', album: 'Album X' },
    { ...base, title: 'No Id Song', artist: 'Artist A', album: 'Album X', ts: at(2026, 11, 3) },
    { ...base, title: 'Other Song', artist: 'Artist A', album: 'Album X', ts: at(2026, 11, 3) }
  ];
  const recap = computeRecap(history, NOV_2026, { now: 0 });
  assert.equal(recap.uniqueTracks, 2);
  assert.equal(recap.topTracks[0].plays, 2);
  assert.equal(recap.topTracks[0].trackId, null);
});

test('missing playedSec with endedNaturally credits durationSec minutes', () => {
  const history = [
    entry({ playedSec: undefined, durationSec: 120, endedNaturally: true, ts: at(2026, 11, 2) })
  ];
  const recap = computeRecap(history, NOV_2026, { now: 0 });
  assert.equal(recap.totalPlays, 1);
  assert.equal(recap.totalMinutes, 2);
  assert.equal(recap.topTracks[0].minutes, 2);
});

test('invalid history entries are skipped', () => {
  const recap = computeRecap([null, undefined, 'nope', {}, entry({ ts: 'bad' }), entry()], NOV_2026, { now: 0 });
  assert.equal(recap.totalPlays, 1);
});

test('empty history and emptyRecap return a zeroed recap', () => {
  for (const recap of [emptyRecap(NOV_2026, { now: 0 }), computeRecap([], NOV_2026, { now: 0 }), computeRecap(null, NOV_2026, { now: 0 })]) {
    assert.deepEqual(recap.period, NOV_2026);
    assert.equal(recap.type, 'month');
    assert.equal(recap.label, 'November 2026 Monthly Recap');
    assert.equal(recap.totalMinutes, 0);
    assert.equal(recap.totalPlays, 0);
    assert.equal(recap.uniqueTracks, 0);
    assert.equal(recap.uniqueArtists, 0);
    assert.deepEqual(recap.topTracks, []);
    assert.deepEqual(recap.topArtists, []);
    assert.deepEqual(recap.topAlbums, []);
    assert.equal(recap.bestDay, null);
    assert.equal(recap.activeDays, 0);
    assert.equal(recap.generatedAt, '1970-01-01T00:00:00.000Z');
  }
});

test('year period includes the whole year and excludes neighbours', () => {
  const year2026 = { type: 'year', year: 2026 };
  const history = [
    entry({ trackId: 'before', ts: at(2025, 12, 31, 23, 59, 59, 999) }),
    entry({ trackId: 'first', ts: at(2026, 1, 1, 0, 0, 0, 0) }),
    entry({ trackId: 'mid', title: 'Mid Year', ts: at(2026, 6, 15) }),
    entry({ trackId: 'last', title: 'Last Day', ts: at(2026, 12, 31, 23, 59, 59, 999) }),
    entry({ trackId: 'after', ts: at(2027, 1, 1, 0, 0, 0, 0) })
  ];

  assert.equal(inPeriod(history[0], year2026), false);
  assert.equal(inPeriod(history[1], year2026), true);
  assert.equal(inPeriod(history[3], year2026), true);
  assert.equal(inPeriod(history[4], year2026), false);

  const recap = computeRecap(history, year2026, { now: 0 });
  assert.deepEqual(recap.period, { type: 'year', year: 2026, month: null });
  assert.equal(recap.type, 'year');
  assert.equal(recap.label, 'Your 2026 Yearly Recap');
  assert.equal(recap.totalPlays, 3);
  assert.equal(recap.uniqueTracks, 3);
  assert.equal(recap.activeDays, 3);
});
