import test from 'node:test';
import assert from 'node:assert/strict';

import RiffQueueCore from '../src/renderer/queue-core.js';

const {
  trackKey,
  extractTags,
  dedupeQueue,
  scoreCandidate,
  pickNext,
  rankCandidates
} = RiffQueueCore;

const JAZZ_ID = 'dQw4w9WgXcQ';
const OTHER_ID = 'AAAAAAAAAAA';
const OTHER_ID_2 = 'BBBBBBBBBBB';

test('exposed as window/global RiffQueueCore and module export', () => {
  assert.equal(globalThis.RiffQueueCore, RiffQueueCore);
  for (const name of ['trackKey', 'extractTags', 'dedupeQueue', 'scoreCandidate', 'pickNext', 'rankCandidates']) {
    assert.equal(typeof RiffQueueCore[name], 'function', name);
  }
});

test('trackKey uses the 11-char youtube id when present, even if metadata differs', () => {
  assert.equal(trackKey({ videoId: JAZZ_ID, title: 'One', artist: 'A' }), JAZZ_ID);
  assert.equal(trackKey({ youtubeId: JAZZ_ID, title: 'Different', artist: 'Z' }), JAZZ_ID);
  assert.equal(trackKey({ id: JAZZ_ID, title: 'Also different' }), JAZZ_ID);
  assert.equal(
    trackKey({ url: `https://www.youtube.com/watch?v=${JAZZ_ID}&t=42`, title: 'X' }),
    JAZZ_ID
  );
  assert.equal(trackKey({ url: `https://youtu.be/${OTHER_ID}`, title: 'X' }), OTHER_ID);
});

test('trackKey fallback normalizes title|artist (case, punctuation, diacritics, feat.)', () => {
  const a = { title: 'Café del Mar (feat. Someone Else)', artist: 'José  García!' };
  const b = { title: 'cafe del mar', artist: 'JOSE GARCIA' };
  assert.equal(trackKey(a), 'cafe del mar|jose garcia');
  assert.equal(trackKey(a), trackKey(b));
  // A short/numeric id is not a youtube id, so fallback identity applies.
  assert.equal(trackKey({ id: 12345, title: 'Song', artist: 'Artist' }), 'song|artist');
  assert.equal(trackKey(null), '');
});

test('extractTags finds vibes from tags, genre, title and artist keywords', () => {
  const tags = extractTags({
    title: 'Midnight Phonk Drive',
    artist: 'Blue Jazz Quartet',
    tags: ['Lo-Fi', 'Chillhop'],
    genre: 'hip hop'
  });
  assert.ok(tags instanceof Set);
  assert.ok(tags.has('lofi'));
  assert.ok(tags.has('chillhop'));
  assert.ok(tags.has('phonk'));
  assert.ok(tags.has('jazz'));
  assert.ok(tags.has('rap'));
  assert.ok(tags.has('midnight')); // title token
  assert.equal(extractTags(null).size, 0);
});

test('dedupeQueue removes exact title+artist duplicates despite casing', () => {
  const first = { title: 'Blue in Green', artist: 'Miles Davis' };
  const dup = { title: 'BLUE IN GREEN!', artist: 'miles davis' };
  const other = { title: 'So What', artist: 'Miles Davis' };
  const { queue, removed } = dedupeQueue([first, dup, other]);
  assert.deepEqual(queue, [first, other]);
  assert.deepEqual(removed, [dup]);
});

test('dedupeQueue removes duplicates by youtube id despite different metadata', () => {
  const first = { videoId: JAZZ_ID, title: 'One', artist: 'A' };
  const dup = { youtubeId: JAZZ_ID, title: 'Completely Different', artist: 'Z' };
  const other = { videoId: OTHER_ID, title: 'Elsewhere', artist: 'B' };
  const { queue, removed } = dedupeQueue([first, dup, other]);
  assert.deepEqual(queue, [first, other]);
  assert.deepEqual(removed, [dup]);
});

test('dedupeQueue excludes the current track wherever it reappears', () => {
  const now = { title: 'Now Song', artist: 'Now Artist' };
  const nowAgain = { title: 'now song', artist: 'NOW ARTIST' };
  const next1 = { title: 'Next One', artist: 'Someone' };
  const next2 = { title: 'Next Two', artist: 'Someone Else' };
  const result = dedupeQueue([nowAgain, next1, now, next2], { currentKey: trackKey(now) });
  assert.deepEqual(result.queue, [next1, next2]);
  assert.equal(result.removed.length, 2);
  assert.equal(result.removedCount, 2);
});

test('dedupeQueue preserves playlist order and does not mutate the input', () => {
  const a = { title: 'A', artist: 'One' };
  const b = { title: 'B', artist: 'Two' };
  const aDup = { title: 'a', artist: 'one' };
  const c = { title: 'C', artist: 'Three' };
  const bDup = { title: 'B', artist: 'TWO' };
  const input = [a, b, aDup, c, bDup];
  const { queue, removed } = dedupeQueue(input);
  assert.deepEqual(queue, [a, b, c]);
  assert.equal(queue[0], a);
  assert.equal(queue[1], b);
  assert.equal(queue[2], c);
  assert.deepEqual(removed, [aDup, bDup]);
  assert.equal(input.length, 5);
});

test('empty inputs are handled', () => {
  assert.deepEqual(dedupeQueue([]), { queue: [], removed: [], removedCount: 0 });
  assert.deepEqual(dedupeQueue(null).queue, []);
  assert.equal(pickNext([], {}), null);
  assert.equal(pickNext(null, {}), null);
  assert.deepEqual(rankCandidates([], {}), []);
  assert.deepEqual(rankCandidates(null, {}), []);
  assert.equal(scoreCandidate(null, {}), -Infinity);
});

test('jazz seed ranks a jazz candidate over a phonk candidate', () => {
  const seed = { title: 'Blue in Green', artist: 'Miles Davis', tags: ['jazz'] };
  const ctx = { seedTags: extractTags(seed) };
  const phonk = { title: 'Beta', artist: 'Drift King', tags: ['phonk'] };
  const jazz = { title: 'Alpha', artist: 'Quartet', tags: ['jazz'] };
  assert.ok(scoreCandidate(jazz, ctx) > scoreCandidate(phonk, ctx));
  assert.equal(pickNext([phonk, jazz], ctx), jazz);
  assert.deepEqual(rankCandidates([phonk, jazz], ctx), [jazz, phonk]);
});

test('recently played song is hard-rejected by score and pickNext', () => {
  const recent = { videoId: JAZZ_ID, title: 'Old Song', artist: 'Old Artist' };
  const ctx = { seedTags: ['jazz'], recentKeys: [trackKey(recent)] };
  const replay = { ...recent, tags: ['jazz'] };
  const fresh = { title: 'Fresh', artist: 'New Artist', tags: ['jazz'] };
  assert.equal(scoreCandidate(replay, ctx), -Infinity);
  assert.equal(pickNext([replay, fresh], ctx), fresh);
  assert.equal(pickNext([replay], ctx), null);
  assert.deepEqual(rankCandidates([replay, fresh], ctx), [fresh]);

  // Same fallback identity (no ids) with different casing is also rejected.
  const recentByTitle = { title: 'Loop Me', artist: 'Loopy' };
  const ctx2 = { recentKeys: [trackKey(recentByTitle)] };
  assert.equal(
    scoreCandidate({ title: 'LOOP ME', artist: 'loopy' }, ctx2),
    -Infinity
  );
});

test('pickNext never returns the current track', () => {
  const current = { title: 'Playing Now', artist: 'Current Artist' };
  const other = { title: 'Up Next', artist: 'Other Artist' };
  const ctx = { currentKey: trackKey(current) };
  assert.equal(pickNext([current, other], ctx), other);
  assert.equal(pickNext([current], ctx), null);
});

test('same artist as seed gets a small bonus; artist in last 3 plays gets a cooldown', () => {
  const ctx = {
    seedTags: ['jazz'],
    seedArtists: ['Shared Artist'],
    // Chronological: most recent play is last.
    recentArtists: ['First Artist', 'Second Artist', 'Shared Artist']
  };
  const shared = { title: 'Alpha', artist: 'shared artist', tags: ['jazz'] };
  const solo = { title: 'Beta', artist: 'Solo Artist', tags: ['jazz'] };
  // 12 (jazz) + 5 (seed artist) - 15 (cooldown) = 2
  assert.equal(scoreCandidate(shared, ctx), 2);
  assert.equal(scoreCandidate(solo, ctx), 12);
  assert.equal(pickNext([shared, solo], ctx), solo);

  // Without the cooldown the seed-artist bonus alone wins.
  const warmCtx = { seedTags: ['jazz'], seedArtists: ['Shared Artist'] };
  assert.equal(scoreCandidate(shared, warmCtx), 17);
  assert.equal(pickNext([solo, shared], warmCtx), shared);
});

test('same title under a different upload id is penalized, exact id is rejected', () => {
  const ctx = {
    seedTags: ['jazz'],
    seedTrack: { videoId: OTHER_ID, title: 'Same Song', artist: 'Singer' }
  };
  const sameUpload = { videoId: OTHER_ID, title: 'Same Song', artist: 'Singer', tags: ['jazz'] };
  const diffUpload = { videoId: OTHER_ID_2, title: 'same song', artist: 'singer', tags: ['jazz'] };
  const otherJazz = { title: 'Different', artist: 'Someone', tags: ['jazz'] };
  assert.equal(scoreCandidate(sameUpload, ctx), -Infinity);
  // 12 (jazz) + 5 (seed-track artist) - 20 (same title, different id) = -3
  assert.equal(scoreCandidate(diffUpload, ctx), -3);
  assert.equal(pickNext([diffUpload, otherJazz], ctx), otherJazz);
});

test('ties break deterministically by track key regardless of input order', () => {
  const alpha = { title: 'Alpha', artist: 'Same Artist' };
  const beta = { title: 'Beta', artist: 'Same Artist' };
  const ctx = { seedTags: [] };
  assert.equal(scoreCandidate(alpha, ctx), scoreCandidate(beta, ctx));
  assert.equal(pickNext([beta, alpha], ctx), alpha);
  assert.equal(pickNext([alpha, beta], ctx), alpha);
  assert.deepEqual(rankCandidates([beta, alpha], ctx), [alpha, beta]);
});

test('default ranking still tie-breaks alphabetically by track key', () => {
  const a = { videoId: 'zzzzzzzzzzz', title: 'A', artist: 'One' };
  const b = { videoId: 'aaaaaaaaaaa', title: 'B', artist: 'Two' };
  const c = { videoId: 'mmmmmmmmmmm', title: 'C', artist: 'Three' };
  // Every score is 0, so the default tie-break orders by key: a < m < z.
  assert.deepEqual(rankCandidates([a, b, c], { seedTags: [] }), [b, c, a]);
  assert.deepEqual(rankCandidates([c, a, b], { seedTags: [] }), [b, c, a]);
});

test('stableOrder preserves input order among equal scores', () => {
  const a = { videoId: 'zzzzzzzzzzz', title: 'A', artist: 'One' };
  const b = { videoId: 'aaaaaaaaaaa', title: 'B', artist: 'Two' };
  const c = { videoId: 'mmmmmmmmmmm', title: 'C', artist: 'Three' };
  const ctx = { seedTags: [], stableOrder: true };
  assert.deepEqual(rankCandidates([a, b, c], ctx), [a, b, c]);
  assert.deepEqual(rankCandidates([b, c, a], ctx), [b, c, a]);
  // The alias is accepted too.
  assert.deepEqual(rankCandidates([b, c, a], { seedTags: [], preserveOrderOnTie: true }), [b, c, a]);
});

test('stableOrder still ranks higher-scoring candidates first', () => {
  const jazz = { videoId: 'ccccccccccc', title: 'Blue Hours', artist: 'Quartet', tags: ['jazz'] };
  const phonk = { videoId: 'ppppppppppp', title: 'Midnight Drift', artist: 'Drift King', tags: ['phonk'] };
  const neutral = { videoId: 'nnnnnnnnnnn', title: 'Untitled', artist: 'Someone' };
  const ctx = { seedTags: ['jazz'], stableOrder: true };
  // jazz (12) > phonk/neutral (0); the zero-score tie keeps input order.
  assert.deepEqual(rankCandidates([phonk, neutral, jazz], ctx), [jazz, phonk, neutral]);
});

test('genreGate drops explicit genre conflicts but keeps untagged candidates', () => {
  const seed = { videoId: 'seedseedsee', title: 'Coffee Jazz', artist: 'Calm Cafe' };
  const phonk = { videoId: 'ppppppppppp', title: 'Midnight Drift', artist: 'Drift King', tags: ['phonk'] };
  const jazz = { videoId: 'ccccccccccc', title: 'Blue Hours', artist: 'Quartet', tags: ['jazz'] };
  const untagged = { videoId: 'nnnnnnnnnnn', title: 'Untitled', artist: 'Someone' };

  const gated = rankCandidates([phonk, untagged, jazz], {
    seedTrack: seed, stableOrder: true, genreGate: true
  });
  assert.deepEqual(gated, [jazz, untagged]);

  // The gate is opt-in: default ranking keeps the phonk track.
  const ungated = rankCandidates([phonk, untagged, jazz], { seedTrack: seed, stableOrder: true });
  assert.deepEqual(ungated, [jazz, phonk, untagged]);
});

test('genreGate stays inactive when the seed has no canonical tags', () => {
  // "Stress Relief" carries no genre keyword; tag overlap is effectively zero
  // for most radio picks, so the server order must be trusted.
  const seed = { videoId: 'cRVGxc9vSjI', title: 'Stress Relief', artist: 'late night drive home' };
  const jazz = { videoId: 'ccccccccccc', title: 'Blue Hours', artist: 'Quartet', tags: ['jazz'] };
  const phonk = { videoId: 'ppppppppppp', title: 'Midnight Drift', artist: 'Drift King', tags: ['phonk'] };
  assert.equal(extractTags(seed).has('jazz'), false);
  // Both tracks survive the gate; equal scores keep the server order.
  assert.deepEqual(
    rankCandidates([phonk, jazz], { seedTrack: seed, stableOrder: true, genreGate: true }),
    [phonk, jazz]
  );
  assert.deepEqual(
    rankCandidates([jazz, phonk], { seedTrack: seed, stableOrder: true, genreGate: true }),
    [jazz, phonk]
  );
});

test('extractTags reads server-provided vibeTags', () => {
  const tags = extractTags({ title: 'Untitled', artist: 'Unknown', vibeTags: ['jazz', 'chill'] });
  assert.ok(tags.has('jazz'));
  assert.ok(tags.has('chill'));
});
