// Pure queue helpers: identity, dedupe, and vibe-aware next-track scoring.
// No DOM, no dependencies. Loaded as a browser global (window.RiffQueueCore)
// and also importable from Node tests via module.exports.
//
// Contracts the app.js wiring should rely on:
// - trackKey(t) is the identity used everywhere: the 11-char YouTube id when
//   one can be found, otherwise norm(title) + '|' + norm(artist).
// - dedupeQueue treats its input as UPCOMING tracks: any track matching
//   currentKey is removed (it is already playing), exact duplicates keep the
//   first occurrence, and relative order is never changed.
// - In scoring contexts, recentKeys / recentArtists are chronological
//   (oldest first, most recent LAST); the artist cooldown looks at the
//   last 3 entries of recentArtists.
// - Hard rejects score -Infinity: exact recent-key match, or exact match
//   with the current/seed track. pickNext/rankCandidates filter those out.
(function (global) {
  'use strict';

  // Canonical vibe tags and the phrases that trigger them. A trigger phrase
  // may appear under several canonicals (e.g. 'k pop' -> pop + kpop,
  // 'drum and bass' -> dnb + edm + electronic).
  var TAG_TRIGGERS = {
    lofi: ['lofi', 'lo fi'],
    jazz: ['jazz', 'bebop', 'swing', 'bossa nova'],
    rock: ['rock', 'prog rock', 'progressive rock'],
    pop: ['pop', 'k pop', 'kpop'],
    kpop: ['kpop', 'k pop'],
    edm: ['edm', 'electronic dance music', 'dance music', 'house', 'techno', 'trance', 'dubstep', 'dnb', 'drum and bass'],
    electronic: ['electronic', 'electronica', 'edm', 'house', 'techno', 'trance', 'dubstep', 'dnb', 'drum and bass', 'synthwave'],
    phonk: ['phonk', 'drift phonk'],
    metal: ['metal', 'metalcore', 'deathcore', 'thrash'],
    classical: ['classical', 'orchestral', 'orchestra', 'baroque', 'opera', 'symphony', 'symphonic'],
    ambient: ['ambient', 'drone'],
    rap: ['rap', 'hip hop', 'hiphop', 'trap'],
    trap: ['trap'],
    drill: ['drill'],
    indie: ['indie', 'independent music'],
    rnb: ['rnb', 'r b', 'rhythm and blues', 'soul'],
    soul: ['soul', 'neo soul'],
    funk: ['funk', 'funky', 'future funk'],
    blues: ['blues'],
    country: ['country', 'americana'],
    folk: ['folk', 'americana'],
    punk: ['punk'],
    house: ['house', 'house music'],
    techno: ['techno'],
    trance: ['trance'],
    dubstep: ['dubstep', 'brostep', 'riddim'],
    dnb: ['dnb', 'drum and bass', 'drum n bass', 'jungle'],
    reggaeton: ['reggaeton', 'regueton', 'urbano'],
    latin: ['latin', 'reggaeton', 'bachata', 'merengue', 'cumbia'],
    disco: ['disco'],
    reggae: ['reggae', 'dancehall', 'ska'],
    dancehall: ['dancehall'],
    ska: ['ska'],
    gospel: ['gospel', 'worship'],
    emo: ['emo', 'screamo'],
    grunge: ['grunge'],
    shoegaze: ['shoegaze', 'dream pop'],
    synthwave: ['synthwave', 'outrun', 'retrowave', 'darksynth'],
    vaporwave: ['vaporwave', 'vapourwave', 'future funk'],
    chill: ['chill', 'chilled', 'mellow', 'laid back', 'relaxing'],
    acoustic: ['acoustic', 'unplugged'],
    instrumental: ['instrumental'],
    hyperpop: ['hyperpop', 'digicore'],
    afrobeat: ['afrobeat', 'afrobeats']
  };
  var KNOWN_TAGS = Object.keys(TAG_TRIGGERS);
  var KNOWN_TAG_SET = new Set(KNOWN_TAGS);
  var TITLE_TOKEN_STOPWORDS = new Set([
    'the', 'and', 'for', 'with', 'from', 'feat', 'ft', 'featuring',
    'official', 'music', 'video', 'audio', 'lyrics', 'lyric', 'explicit',
    'remastered', 'remaster', 'hd', 'mv'
  ]);

  var SPECIAL_LETTERS = {
    'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'đ': 'd',
    'ł': 'l', 'þ': 'th', 'ð': 'd', 'ı': 'i'
  };

  function stripDiacritics(text) {
    return text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[ßæœøđłþðı]/g, function (ch) { return SPECIAL_LETTERS[ch] || ch; });
  }

  // Identity normalization: lowercase, strip diacritics, cut any
  // "feat. ..." segment, drop punctuation, collapse whitespace.
  function normalizeText(value) {
    if (value === null || value === undefined) return '';
    var s = stripDiacritics(String(value).toLowerCase());
    s = s.replace(/\b(?:feat|ft|featuring)\b.*$/, ' ');
    s = s.replace(/[^\p{L}\p{N}]+/gu, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  // Tag normalization: like normalizeText but keeps "feat" words (featured
  // artists can still hint a genre) and folds "r&b" / "drum & bass" first.
  function normalizeTagText(value) {
    if (value === null || value === undefined) return '';
    var s = stripDiacritics(String(value).toLowerCase());
    s = s.replace(/\br\s*&\s*b\b/g, ' rnb ')
      .replace(/\bd\s*&\s*b\b/g, ' dnb ')
      .replace(/\bdrum\s*&\s*bass\b/g, ' drum and bass ');
    s = s.replace(/[^\p{L}\p{N}]+/gu, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function normalizeArtist(value) {
    if (value === null || value === undefined) return '';
    var raw = String(value).replace(/\s*-\s*topic\s*$/i, '');
    var s = normalizeText(raw);
    var prev;
    do {
      prev = s;
      s = s.replace(/\s+(?:vevo|topic)$/, '').trim();
    } while (s !== prev);
    return s;
  }

  function asTrack(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === 'string') {
      return isValidYouTubeId(t.trim()) ? { videoId: t.trim() } : { title: t };
    }
    return typeof t === 'object' ? t : null;
  }

  function titleOf(t) {
    return t.title !== null && t.title !== undefined ? t.title : t.name;
  }

  function artistOf(t) {
    return t.artist !== null && t.artist !== undefined ? t.artist : t.author;
  }

  function fallbackKey(t) {
    var track = asTrack(t);
    if (!track) return '|';
    return normalizeText(titleOf(track) || '') + '|' + normalizeArtist(artistOf(track) || '');
  }

  function isValidYouTubeId(value) {
    return /^[A-Za-z0-9_-]{11}$/.test(value) && !/^\d+$/.test(value);
  }

  function validId(match) {
    return match && isValidYouTubeId(match) ? match : null;
  }

  function findIdInString(text, allowSegment) {
    if (text === null || text === undefined) return null;
    var s = String(text).trim();
    if (isValidYouTubeId(s)) return s;
    var m = s.match(/[?&]v=([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/)
      || s.match(/youtu\.be\/([A-Za-z0-9_-]{11})/)
      || s.match(/\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
    if (m && validId(m[1])) return m[1];
    if (allowSegment) {
      m = s.match(/(?:^|-)([A-Za-z0-9_-]{11})(?=-|$)/);
      if (m && validId(m[1])) return m[1];
    }
    return null;
  }

  function extractYouTubeId(t) {
    if (t === null || t === undefined) return null;
    if (typeof t === 'string') return findIdInString(t, true);
    if (typeof t !== 'object') return null;

    var idFields = [t.videoId, t.youtubeId, t.ytId, t.video_id, t.resolvedYtId, t.id, t.cleanId];
    var i, found;
    for (i = 0; i < idFields.length; i++) {
      found = findIdInString(idFields[i], false);
      if (found) return found;
    }
    // Cached ids like "riff-<id>-mp3": retry id fields with '-' as separator.
    for (i = 0; i < idFields.length; i++) {
      found = findIdInString(idFields[i], true);
      if (found) return found;
    }
    var urlFields = [t.url, t.webpage_url, t.link, t.permalink, t.href, t.file, t.path, t.filePath];
    for (i = 0; i < urlFields.length; i++) {
      if (urlFields[i] === null || urlFields[i] === undefined) continue;
      found = findIdInString(urlFields[i], false);
      if (found) return found;
      var scan = /(?:^|[^A-Za-z0-9_-])([A-Za-z0-9_-]{11})(?=$|[^A-Za-z0-9_-])/g;
      var text = String(urlFields[i]);
      var match;
      while ((match = scan.exec(text)) !== null) {
        if (validId(match[1])) return match[1];
      }
    }
    return null;
  }

  function trackKey(t) {
    if (t === null || t === undefined) return '';
    var track = asTrack(t);
    if (!track) return '';
    var id = extractYouTubeId(track);
    if (id) return id;
    return fallbackKey(track);
  }

  function collectTagPhrases(value, out) {
    if (value === null || value === undefined) return;
    if (Array.isArray(value) || value instanceof Set) {
      value.forEach(function (item) { collectTagPhrases(item, out); });
      return;
    }
    if (typeof value === 'object') {
      var named = value.name || value.title || value.value;
      if (typeof named === 'string' || typeof named === 'number') out.push(String(named));
      return;
    }
    String(value).split(/[,;|]+/).forEach(function (part) {
      var trimmed = part.trim();
      if (trimmed) out.push(trimmed);
    });
  }

  function addCanonicalTags(normalizedTextValue, set) {
    if (!normalizedTextValue) return;
    var haystack = ' ' + normalizedTextValue + ' ';
    KNOWN_TAGS.forEach(function (canonical) {
      TAG_TRIGGERS[canonical].forEach(function (trigger) {
        if (haystack.indexOf(' ' + trigger + ' ') !== -1) set.add(canonical);
      });
    });
  }

  // Returns a Set of tags: canonical genre/vibe tags detected in
  // tags/genre/title/artist (plus album), each explicit tag phrase, and
  // significant title tokens.
  function extractTags(t) {
    var tags = new Set();
    var track = asTrack(t);
    if (!track) return tags;

    var phrases = [];
    [track.tags, track.genre, track.genres, track.vibe, track.vibes, track.vibeTags,
      track.mood, track.moods]
      .forEach(function (field) { collectTagPhrases(field, phrases); });

    phrases.forEach(function (phrase) {
      var normalized = normalizeTagText(phrase);
      if (!normalized) return;
      tags.add(normalized);
      addCanonicalTags(normalized, tags);
    });

    var searchable = normalizeTagText([
      phrases.join(' '),
      titleOf(track) || '',
      artistOf(track) || '',
      track.album || ''
    ].join(' '));
    addCanonicalTags(searchable, tags);

    normalizeText(titleOf(track) || '').split(' ').forEach(function (token) {
      if (token.length >= 3 && !TITLE_TOKEN_STOPWORDS.has(token)) tags.add(token);
    });

    return tags;
  }

  function identityOf(t) {
    var track = asTrack(t);
    if (!track) return null;
    return {
      key: trackKey(track),
      id: extractYouTubeId(track),
      fallback: fallbackKey(track),
      title: normalizeText(titleOf(track) || ''),
      artist: normalizeArtist(artistOf(track) || '')
    };
  }

  // Recent/protected entries may be track objects, key strings, or
  // {key}/{track} wrappers.
  function identityOfEntry(entry) {
    if (entry === null || entry === undefined) return null;
    if (typeof entry === 'string') {
      var trimmed = entry.trim();
      if (isValidYouTubeId(trimmed)) {
        return { key: trimmed, id: trimmed, fallback: null, title: '', artist: '' };
      }
      if (trimmed.indexOf('|') !== -1) {
        var parts = trimmed.split('|');
        return {
          key: trimmed, id: null, fallback: trimmed,
          title: parts[0] || '', artist: parts.slice(1).join('|') || ''
        };
      }
      return { key: trimmed, id: findIdInString(trimmed, true), fallback: null, title: '', artist: '' };
    }
    if (typeof entry !== 'object') return null;
    var track = entry;
    if (entry.track && typeof entry.track === 'object' && !entry.title && !entry.videoId && !entry.id) {
      track = entry.track;
    }
    var identity = identityOf(track);
    if (!identity) return null;
    if (typeof entry.key === 'string' && entry.key && identity.key !== entry.key) {
      var byKey = identityOfEntry(entry.key);
      if (byKey) {
        byKey.artist = identity.artist || byKey.artist;
        byKey.title = identity.title || byKey.title;
        return byKey;
      }
    }
    return identity;
  }

  function sameIdentity(a, b) {
    if (!a || !b) return false;
    if (a.key && b.key && a.key === b.key) return true;
    if (a.id && b.id && a.id === b.id) return true;
    if (a.fallback && b.fallback && a.fallback !== '|' && a.fallback === b.fallback
      && !(a.id && b.id && a.id !== b.id)) return true;
    return false;
  }

  function sameTitleDifferentId(a, b) {
    return Boolean(a && b && a.id && b.id && a.id !== b.id
      && a.title && b.title && a.title === b.title);
  }

  function normalizeTagSet(input) {
    var set = new Set();
    var phrases = [];
    collectTagPhrases(input, phrases);
    phrases.forEach(function (phrase) {
      var normalized = normalizeTagText(phrase);
      if (!normalized) return;
      set.add(normalized);
      addCanonicalTags(normalized, set);
    });
    addCanonicalTags(normalizeTagText(phrases.join(' ')), set);
    return set;
  }

  function artistNormOf(entry) {
    if (entry === null || entry === undefined) return '';
    if (typeof entry === 'string') return normalizeArtist(entry);
    if (typeof entry === 'object') return normalizeArtist(artistOf(entry) || entry.name || '');
    return '';
  }

  function collectArtists(value, out) {
    if (value === null || value === undefined) return;
    if (Array.isArray(value) || value instanceof Set) {
      value.forEach(function (item) { collectArtists(item, out); });
      return;
    }
    var normalized = artistNormOf(value);
    if (normalized) out.push(normalized);
  }

  function prepareContext(ctx) {
    var c = ctx || {};
    var seedTrack = c.seedTrack || c.currentTrack || null;

    var seedTagsInput = (c.seedTags !== undefined ? c.seedTags
      : c.seedTag !== undefined ? c.seedTag
      : c.tags !== undefined ? c.tags : null);
    var seedTags;
    if (seedTagsInput !== null && seedTagsInput !== undefined) {
      seedTags = normalizeTagSet(seedTagsInput);
    } else if (seedTrack) {
      seedTags = extractTags(seedTrack);
    } else {
      seedTags = new Set();
    }

    var seedArtistList = [];
    collectArtists(c.seedArtists, seedArtistList);
    collectArtists(c.seedArtist, seedArtistList);
    if (seedTrack) collectArtists([seedTrack], seedArtistList);

    var recentIds = [];
    [c.recentKeys, c.recentTracks, c.recent].forEach(function (list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (entry) {
        var identity = identityOfEntry(entry);
        if (identity) recentIds.push(identity);
      });
    });

    var recentArtistList = [];
    collectArtists(c.recentArtists, recentArtistList);
    if (c.recentArtist !== undefined) collectArtists(c.recentArtist, recentArtistList);
    if (!recentArtistList.length) {
      recentIds.forEach(function (identity) {
        if (identity.artist) recentArtistList.push(identity.artist);
      });
    }

    var protectedIds = [];
    [c.currentKey, c.seedKey, c.currentTrack, c.seedTrack, c.current, c.seed].forEach(function (entry) {
      var identity = identityOfEntry(entry);
      if (identity) protectedIds.push(identity);
    });
    if (typeof c.seedTitle === 'string' && c.seedTitle) {
      protectedIds.push(identityOf({
        title: c.seedTitle,
        artist: typeof c.seedArtist === 'string' ? c.seedArtist : ''
      }));
    }
    if (typeof c.currentTitle === 'string' && c.currentTitle) {
      protectedIds.push(identityOf({
        title: c.currentTitle,
        artist: typeof c.currentArtist === 'string' ? c.currentArtist : ''
      }));
    }

    // Canonical tags present on the seed. Used by the optional hard genre
    // gate: a candidate with explicit canonical tags but zero overlap is a
    // different genre (e.g. jazz landing in a phonk queue).
    var seedCanonicalTags = new Set();
    seedTags.forEach(function (tag) {
      if (KNOWN_TAG_SET.has(tag)) seedCanonicalTags.add(tag);
    });

    return {
      seedTags: seedTags,
      seedCanonicalTags: seedCanonicalTags,
      seedArtists: new Set(seedArtistList),
      recentIds: recentIds,
      recentArtistsLast3: new Set(recentArtistList.slice(-3)),
      protectedIds: protectedIds.filter(Boolean),
      // stableOrder keeps the caller's order among equal scores, so a server
      // ranking (YTM mix order) survives the local re-rank.
      stableOrder: Boolean(c.stableOrder || c.preserveOrderOnTie),
      // genreGate drops candidates whose explicit canonical tags conflict
      // with the seed's canonical tags. Off by default for compatibility.
      genreGate: Boolean(c.genreGate || c.hardGenreGate)
    };
  }

  // Weights: +12 per shared canonical tag, +4 per other shared tag
  // (capped at +60), +5 same artist as seed, -15 artist in last 3 plays,
  // -20 same title as seed/recent track but a different upload id.
  // Exact recent/current matches are hard rejects (-Infinity).
  // ctx.nowTs is accepted for forward compatibility and currently unused:
  // the cooldown is counted in plays, not wall-clock time.
  function scoreWithPrepared(track, prep) {
    if (!track) return -Infinity;
    var cand = identityOf(track);

    var i;
    for (i = 0; i < prep.recentIds.length; i++) {
      if (sameIdentity(cand, prep.recentIds[i])) return -Infinity;
    }
    for (i = 0; i < prep.protectedIds.length; i++) {
      if (sameIdentity(cand, prep.protectedIds[i])) return -Infinity;
    }

    var candTags = extractTags(track);
    var canonicalOverlap = 0;
    var otherOverlap = 0;
    candTags.forEach(function (tag) {
      if (!prep.seedTags.has(tag)) return;
      if (KNOWN_TAG_SET.has(tag)) canonicalOverlap += 1;
      else otherOverlap += 1;
    });
    var score = Math.min(canonicalOverlap * 12 + otherOverlap * 4, 60);

    if (cand.artist && prep.seedArtists.has(cand.artist)) score += 5;
    if (cand.artist && prep.recentArtistsLast3.has(cand.artist)) score -= 15;

    var diffId = false;
    prep.protectedIds.concat(prep.recentIds).forEach(function (identity) {
      if (sameTitleDifferentId(cand, identity)) diffId = true;
    });
    if (diffId) score -= 20;

    return score;
  }

  function scoreCandidate(cand, ctx) {
    return scoreWithPrepared(asTrack(cand), prepareContext(ctx));
  }

  function compareStrings(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  // Ranked tracks (original references), best first, hard rejects removed.
  // Score is always the primary sort. By default ties break by trackKey, then
  // normalized title/artist, then input index, so the result does not depend
  // on candidate ordering quirks. With ctx.stableOrder (alias
  // ctx.preserveOrderOnTie) the input index is the only tie-break, which
  // preserves a server-side ranking (YTM mix order) through the local rerank.
  // With ctx.genreGate (alias ctx.hardGenreGate), a candidate whose explicit
  // canonical tags share nothing with the seed's canonical tags is dropped.
  // The gate only applies when the seed itself has a canonical tag.
  function rankCandidates(candidates, ctx) {
    if (!Array.isArray(candidates)) return [];
    var prep = prepareContext(ctx);
    var gateActive = prep.genreGate && prep.seedCanonicalTags.size > 0;
    var decorated = [];
    candidates.forEach(function (candidate, index) {
      var track = asTrack(candidate);
      if (!track) return;
      if (gateActive) {
        var candidateCanonical = [];
        extractTags(track).forEach(function (tag) {
          if (KNOWN_TAG_SET.has(tag)) candidateCanonical.push(tag);
        });
        if (candidateCanonical.length > 0 && !candidateCanonical.some(function (tag) {
          return prep.seedCanonicalTags.has(tag);
        })) return;
      }
      var score = scoreWithPrepared(track, prep);
      if (!Number.isFinite(score)) return;
      var identity = identityOf(track);
      decorated.push({
        candidate: candidate,
        score: score,
        key: identity.key,
        title: identity.title,
        artist: identity.artist,
        index: index
      });
    });
    decorated.sort(function (a, b) {
      if (a.score !== b.score) return b.score - a.score;
      if (prep.stableOrder) return a.index - b.index;
      var byKey = compareStrings(a.key, b.key);
      if (byKey) return byKey;
      var byTitle = compareStrings(a.title, b.title);
      if (byTitle) return byTitle;
      var byArtist = compareStrings(a.artist, b.artist);
      if (byArtist) return byArtist;
      return a.index - b.index;
    });
    return decorated.map(function (entry) { return entry.candidate; });
  }

  function pickNext(candidates, ctx) {
    var ranked = rankCandidates(candidates, ctx);
    return ranked.length ? ranked[0] : null;
  }

  // keepUserOrder is accepted for API compatibility; dedupe is always a
  // stable filter, so upcoming order is preserved either way.
  function dedupeQueue(queue, opts) {
    var out = [];
    var removed = [];
    if (!Array.isArray(queue)) return { queue: out, removed: removed, removedCount: 0 };

    var options = opts || {};
    var protectedKeys = new Set();
    [options.currentKey, options.currentTrack, options.current, options.seedKey]
      .forEach(function (entry) {
        if (typeof entry === 'string' && entry) protectedKeys.add(entry);
        var identity = identityOfEntry(entry);
        if (identity && identity.key) protectedKeys.add(identity.key);
      });

    var seen = new Set();
    queue.forEach(function (track) {
      var asTrackValue = asTrack(track);
      if (!asTrackValue) {
        removed.push(track);
        return;
      }
      var key = trackKey(asTrackValue);
      if (protectedKeys.has(key) || seen.has(key)) {
        removed.push(track);
        return;
      }
      seen.add(key);
      out.push(track);
    });

    return { queue: out, removed: removed, removedCount: removed.length };
  }

  var api = {
    trackKey: trackKey,
    extractTags: extractTags,
    dedupeQueue: dedupeQueue,
    scoreCandidate: scoreCandidate,
    pickNext: pickNext,
    rankCandidates: rankCandidates,
    extractYouTubeId: extractYouTubeId,
    normalizeText: normalizeText,
    normalizeKeyText: normalizeText,
    fallbackKey: fallbackKey,
    KNOWN_TAGS: KNOWN_TAGS.slice()
  };

  global.RiffQueueCore = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
