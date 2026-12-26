import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const backfill = require('../src/renderer/recap-backfill.js');

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

function favorite(id, title, artist, duration) {
  return {
    id,
    title,
    artist,
    album: title + ' album',
    duration,
    platform: 'ytmusic',
    thumbnail: 'https://img/' + id + '.jpg'
  };
}

function makeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    dump: () => Object.fromEntries(map)
  };
}

test('builds one estimated recap entry per stats play', () => {
  const stats = {
    'ytmusic:aaaaaaaaaaa': { plays: 3, totalMs: 300000, lastPlayed: NOW - 2 * DAY },
    'ytmusic:bbbbbbbbbbb': { plays: 2, totalMs: 120000, lastPlayed: NOW - DAY }
  };
  const built = backfill.buildEntries({
    stats,
    now: NOW,
    sources: {
      favorites: [
        favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200),
        favorite('bbbbbbbbbbb', 'Beta', 'Artist B', 180)
      ]
    }
  });

  assert.equal(built.added, 5);
  assert.equal(built.estimatedPlays, 5);
  assert.equal(built.includedTracks, 2);
  assert.equal(built.statsPlays, 5);

  const alpha = built.entries.filter((e) => e.title === 'Alpha');
  const beta = built.entries.filter((e) => e.title === 'Beta');
  assert.equal(alpha.length, 3);
  assert.equal(beta.length, 2);
  assert.ok(alpha.every((e) => e.estimated === true && e.endedNaturally === true));
  assert.ok(alpha.every((e) => e.playedSec === 100 && e.durationSec === 200));
  assert.ok(beta.every((e) => e.playedSec === 60));
  assert.ok(alpha.every((e) => e.trackId === 'ytmusic:aaaaaaaaaaa' && e.artist === 'Artist A'));
  assert.ok(alpha.every((e) => e.ts <= NOW && e.ts >= NOW - 400 * DAY));
});

test('subtracts plays already recorded by the real recorder', () => {
  const stats = {
    'ytmusic:aaaaaaaaaaa': { plays: 3, totalMs: 300000, lastPlayed: NOW - DAY }
  };
  const built = backfill.buildEntries({
    stats,
    now: NOW,
    existingLog: [{
      ts: NOW - 1000,
      trackId: 'ytmusic:aaaaaaaaaaa',
      id: 'ytmusic:aaaaaaaaaaa',
      title: 'Alpha',
      artist: 'Artist A',
      playedSec: 100,
      endedNaturally: true
    }],
    sources: { favorites: [favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200)] }
  });
  assert.equal(built.added, 2, 'only the two older plays are synthesized');
  assert.equal(built.statsPlays, 3);
});

test('skips plays whose metadata cannot be resolved', () => {
  const stats = {
    'ytmusic:aaaaaaaaaaa': { plays: 2, totalMs: 60000, lastPlayed: NOW },
    'ytmusic:unknownunknown': { plays: 9, totalMs: 900000, lastPlayed: NOW }
  };
  const built = backfill.buildEntries({
    stats,
    now: NOW,
    sources: { favorites: [favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200)] }
  });
  assert.equal(built.added, 2);
  assert.equal(built.skippedTracks, 1);
});

test('falls back to history rows when stats never saw the track', () => {
  const built = backfill.buildEntries({
    stats: {
      'ytmusic:aaaaaaaaaaa': { plays: 1, totalMs: 30000, lastPlayed: NOW }
    },
    history: [{
      id: 'ccccccccccc',
      title: 'Gamma',
      artist: 'Artist C',
      album: 'Gamma album',
      duration: 120,
      platform: 'ytmusic',
      playedAt: NOW - 5 * DAY
    }],
    now: NOW,
    sources: { favorites: [favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200)] }
  });
  assert.equal(built.added, 2);
  const gamma = built.entries.find((e) => e.title === 'Gamma');
  assert.ok(gamma);
  assert.equal(gamma.durationSec, 120);
  assert.equal(gamma.playedSec, 120);
  assert.equal(gamma.estimated, true);
});

test('ensure writes once, sets the flag, and merges with existing entries', () => {
  const storage = makeStorage({
    riff_track_stats: JSON.stringify({
      'ytmusic:aaaaaaaaaaa': { plays: 3, totalMs: 300000, lastPlayed: NOW },
      'ytmusic:bbbbbbbbbbb': { plays: 2, totalMs: 120000, lastPlayed: NOW - DAY }
    }),
    devsize_history: JSON.stringify([favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200)]),
    devsize_favorites: JSON.stringify([
      favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200),
      favorite('bbbbbbbbbbb', 'Beta', 'Artist B', 180)
    ]),
    riff_recap_log: JSON.stringify([{ ts: NOW - 5000, trackId: 'ytmusic:aaaaaaaaaaa', title: 'Alpha', artist: 'Artist A', playedSec: 100, endedNaturally: true }])
  });

  const built = backfill.ensure(storage, { now: NOW });
  assert.ok(built && built.added === 4);
  assert.equal(storage.getItem(backfill.FLAG_KEY), '1');
  const log = JSON.parse(storage.getItem('riff_recap_log'));
  assert.equal(log.length, 5);
  assert.ok(log.some((e) => e.estimated === true && e.title === 'Beta'));

  assert.equal(backfill.ensure(storage, { now: NOW }), null, 'second run is a no-op');
});

test('does not backfill (or set the flag) with fewer than five plays', () => {
  const storage = makeStorage({
    riff_track_stats: JSON.stringify({
      'ytmusic:aaaaaaaaaaa': { plays: 2, totalMs: 60000, lastPlayed: NOW }
    }),
    devsize_favorites: JSON.stringify([favorite('aaaaaaaaaaa', 'Alpha', 'Artist A', 200)])
  });
  assert.equal(backfill.ensure(storage, { now: NOW }), null);
  assert.equal(storage.getItem(backfill.FLAG_KEY), null);
  assert.equal(storage.getItem('riff_recap_log'), null);
});

test('mergeWithExisting prunes entries older than 400 days', () => {
  const merged = backfill.mergeWithExisting(
    [{ ts: NOW - 500 * DAY, title: 'Ancient' }],
    { entries: [{ ts: NOW - DAY, title: 'Recent' }] },
    NOW
  );
  assert.deepEqual(merged.map((e) => e.title), ['Recent']);
});
