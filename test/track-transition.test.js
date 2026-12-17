const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

const audio = read('modules/audio.js');
const engine = read('audio.js');

function playTrackSource() {
  const start = audio.indexOf('async function playTrack(');
  assert.ok(start >= 0, 'playTrack must exist');
  return audio.slice(start, start + 6000);
}

test('manual track changes get a short crossfade using the natural-end tail', () => {
  const src = playTrackSource();
  assert.ok(src.includes('Smooth transition on a manual track change'), 'manual transition block must exist');
  assert.ok(src.includes('!state._isNaturalEnding'), 'natural endings must keep their full crossfade');
  assert.ok(src.includes('!crossfadeFadeInPending'), 'only one tail may run at a time');
  assert.ok(src.includes("parseInt(localStorage.getItem('riff_crossfade') || '0', 10)"), 'transition follows the Crossfade setting');
  assert.ok(src.includes('Math.min(cfSetting, 6)'), 'manual crossfade is capped to keep the extra buffer short');
  assert.ok(src.includes('crossfadeFadeInSec = startCrossfadeTailFromCurrent(fadeSec) ? fadeSec : Math.min(fadeSec, 0.35)'), 'a failed tail still fades the incoming track in');
  assert.ok(src.includes('startCrossfadeTailFromCurrent(fadeSec)'), 'manual transition reuses the tail clone');
  assert.ok(src.includes('crossfadeFadeInSec = startCrossfadeTailFromCurrent(fadeSec)'), 'fade-in duration must be recorded for the next track');
});

test('the crossfade tail is only started when it can actually play and is freed afterwards', () => {
  const start = audio.indexOf('function startCrossfadeTailFromCurrent(');
  const end = audio.indexOf('function saveLastPlaybackState(', start);
  assert.ok(start >= 0 && end > start);
  const fn = audio.slice(start, end);
  assert.ok(fn.includes('return false;'), 'guards must report failure');
  assert.ok(/return true;\s*\n\s*\} catch/.test(fn), 'successful start must report true');
  assert.ok(fn.includes('Math.cos(p * Math.PI * 0.5)'), 'equal-power fade curve');
  const stop = audio.indexOf('function stopCrossfadeTail()');
  const stopFn = audio.slice(stop, stop + 400);
  assert.ok(stopFn.includes("cfTailAudio.removeAttribute('src')"), 'the extra media source is released');
  assert.ok(stopFn.includes('cfTailAudio.load()'), 'the media element is reset');
  const pause = audio.indexOf('function pauseSmooth()');
  assert.ok(audio.slice(pause, pause + 300).includes('stopCrossfadeTail()'), 'pausing frees the tail');
});

test('the next track fades in with the recorded duration', () => {
  assert.ok(audio.includes('const X = crossfadeFadeInSec || parseInt(localStorage.getItem(\'riff_crossfade\') || \'0\', 10)'));
  assert.ok(audio.includes('typeof audioEngine.fadeIn === \'function\''));
  assert.ok(engine.includes('fadeIn(durationSec = 0.35)'), 'the audio engine provides fadeIn');
  assert.ok(engine.includes('exponentialRampToValueAtTime'), 'fade-in uses an exponential ramp');
});
