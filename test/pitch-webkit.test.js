const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

require('../src/renderer/audio.js');
const RiffAudioEngine = global.RiffAudioEngine;

function engineWith(settings) {
  const e = new RiffAudioEngine();
  Object.assign(e.audioSettings, settings);
  return e;
}

test('linked speed: tape mode, element does not preserve pitch', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.25, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, true);
  assert.equal(p.rate, 1.25);
  assert.equal(p.elementPreservesPitch, false);
});

test('pitch slider: rate follows semitones, element does not preserve pitch', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.0, pitch: 2 });
  const p = e._pitchPlan();
  assert.ok(Math.abs(p.rate - Math.pow(2, 2 / 12)) < 1e-9);
  assert.equal(p.elementPreservesPitch, false);
});

test('unlinked speed: tempo only, pitch preserved', () => {
  const e = engineWith({ speed: 1.35, speedPitch: 1.0, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, false);
  assert.equal(p.rate, 1.35);
  assert.equal(p.elementPreservesPitch, true);
});

test('applySettings sets element rate and preservesPitch for linked speed', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.25, pitch: 0, eq: { low: 0, mid: 0, high: 0 }, eqBands: [0,0,0,0,0,0,0,0,0,0] });
  const el = { preservesPitch: true, playbackRate: 1, defaultPlaybackRate: 1 };
  e.applySettings(el);
  assert.equal(el.playbackRate, 1.25);
  assert.equal(el.defaultPlaybackRate, 1.25);
  assert.equal(el.preservesPitch, false);
});

test('no graph pitch shifter: it caused comb/AM noise on sped-up songs', () => {
  const s = read('audio.js');
  assert.ok(!s.includes('_createPitchShifter'), 'modulated-delay shifter removed');
  assert.ok(!s.includes('pitchOut.connect'), 'no shifter in routing');
  assert.ok(s.includes('elementPreservesPitch: !pitchActive'));
});

test('preservesPitch is applied before a new src is attached', () => {
  const a = read('modules/audio.js');
  const start = a.indexOf('function startAudioElementSource');
  const seg = a.slice(start, a.indexOf('function recoverCurrentStream', start));
  assert.ok(seg.includes('audioEngine.applySettings(el.nativeAudio)'), 'apply before load');
  assert.ok(seg.indexOf('applySettings(el.nativeAudio)') < seg.indexOf('el.nativeAudio.src = streamUrl'), 'apply precedes src assignment');
});

test('WebKitGTK mid-track mode flip reloads the stream at the current position', () => {
  const s = read('modules/audioeditor.js');
  assert.ok(s.includes('_riffPreservesPitchMode'));
  assert.ok(s.includes('WebKitGTK'));
  assert.ok(s.includes('recoverCurrentStream(pos)'));
});

test('player volume drives graph master gain', () => {
  const e = new RiffAudioEngine();
  e.masterGain = { gain: { value: 1 } };
  e.volume = 0.5;
  e.isMuted = false;
  e.audioSettings.volume = 0.8;
  e._applyMasterVolume();
  assert.ok(Math.abs(e.masterGain.gain.value - 0.2) < 1e-9, 'expected 0.5^2*0.8=0.2 got ' + e.masterGain.gain.value);
  e.isMuted = true;
  e._applyMasterVolume();
  assert.equal(e.masterGain.gain.value, 0);
});

test('volumechange watcher ignores element volume in graph mode', () => {
  const s = read('modules/audio.js');
  assert.ok(s.includes('audioEngine.graphInitialized) return'));
  const a = read('audio.js');
  assert.ok(a.includes('playerVol * playerVol * settingsVol'));
});
