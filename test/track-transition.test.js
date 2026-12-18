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

test('manual track changes use a short gain dip instead of cloning the audio', () => {
  const src = playTrackSource();
  assert.ok(src.includes('Smooth transition on a manual track change'), 'manual transition block must exist');
  assert.ok(src.includes('!state._isNaturalEnding'), 'natural endings must keep their own crossfade');
  assert.ok(src.includes('!transitionDipPending'), 'only one dip may run at a time');
  assert.ok(src.includes("parseInt(localStorage.getItem('riff_crossfade') || '0', 10)"), 'transition follows the Crossfade setting');
  assert.ok(src.includes('fadeGainTo(0.0001, 0.12)'), 'the output fades down before switching');
  assert.ok(src.includes('await new Promise(resolve => setTimeout(resolve, 130))'), 'the switch waits for the fade-out');
  assert.ok(src.includes('if (dipToken !== transitionDipToken) return;'), 'a newer skip supersedes the pending switch');
  assert.ok(src.includes('setTimeout(restoreTransitionGain, 3000)'), 'a stuck fade must recover');
  assert.ok(!src.includes('startCrossfadeTailFromCurrent(fadeSec)'), 'manual changes must not clone the outgoing audio');
});

test('the gain dip is restored when the next track plays or playback stops', () => {
  assert.ok(audio.includes('function fadeGainTo(value, seconds)'));
  assert.ok(audio.includes('linearRampToValueAtTime(Math.max(0.0001, value), now + seconds)'));
  assert.ok(audio.includes('function restoreTransitionGain()'));
  const playing = audio.indexOf("el.nativeAudio.addEventListener('playing'");
  const block = audio.slice(playing, playing + 9000);
  assert.ok(block.includes('if (transitionDipPending) {'));
  assert.ok(block.includes('fadeGainTo(1, 0.3)'));
  const pause = audio.indexOf('function pauseSmooth()');
  assert.ok(audio.slice(pause, pause + 400).includes('transitionDipPending = false'));
});

test('the crossfade tail is only started when it can actually play and is freed afterwards', () => {
  const start = audio.indexOf('function startCrossfadeTailFromCurrent(');
  const end = audio.indexOf('function saveLastPlaybackState(', start);
  assert.ok(start >= 0 && end > start);
  const fn = audio.slice(start, end);
  assert.ok(fn.includes('return false;'), 'guards must report failure');
  assert.ok(/return true;\s*\n\s*\} catch/.test(fn), 'successful start must report true');
  assert.ok(fn.includes('isSeekableAt(el.nativeAudio, startAt)'), 'must not clone an unseekable position');
  assert.ok(fn.includes('cfTailAudio.addEventListener(\'loadedmetadata\', beginFade, { once: true })'), 'position is set once metadata exists');
  assert.ok(fn.includes('if (!isSeekableAt(cfTailAudio, startAt)) { stopCrossfadeTail(); return; }'), 'abort instead of playing a fragment');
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
