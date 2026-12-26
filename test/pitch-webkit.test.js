const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

require('../src/renderer/audio.js');
const RiffAudioEngine = global.RiffAudioEngine;

function engineWith(settings, graphReady) {
  const e = new RiffAudioEngine();
  if (graphReady === undefined || graphReady) {
    e.pitchIn = {}; e.pitchDelayA = {}; e.pitchOsc = {};
  }
  Object.assign(e.audioSettings, settings);
  return e;
}

test('linked speed: graph shifts pitch by rate, element stays preserved', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.25, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, true);
  assert.equal(p.rate, 1.25);
  assert.equal(p.useGraphPitch, true);
  assert.equal(p.graphPitchRatio, 1.25);
  assert.equal(p.elementPreservesPitch, true);
});

test('pitch slider: graph ratio follows semitones', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.0, pitch: 2 });
  const p = e._pitchPlan();
  assert.ok(Math.abs(p.rate - Math.pow(2, 2 / 12)) < 1e-9);
  assert.equal(p.graphPitchRatio, p.rate);
  assert.equal(p.elementPreservesPitch, true);
});

test('unlinked speed: tempo only, no pitch shift', () => {
  const e = engineWith({ speed: 1.35, speedPitch: 1.0, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, false);
  assert.equal(p.rate, 1.35);
  assert.equal(p.graphPitchRatio, 1.0);
  assert.equal(p.useGraphPitch, false);
});

test('native fallback when pitch graph is not built yet', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.25, pitch: 0 }, false);
  const p = e._pitchPlan();
  assert.equal(p.useGraphPitch, false);
  assert.equal(p.graphPitchRatio, 1.0);
  assert.equal(p.elementPreservesPitch, false);
});

test('pitch delay params stay in bounds for 0.5x..2x', () => {
  const e = engineWith({}, false);
  for (const r of [0.25, 0.5, 0.82, 1.0, 1.25, 2.0, 4.0]) {
    const d = e._pitchDelayParams(r);
    assert.ok(d.centre - Math.abs(d.scale) >= 0.009, 'r=' + r + ' min delay');
    assert.ok(d.centre + Math.abs(d.scale) <= 0.6, 'r=' + r + ' max delay');
    assert.ok(d.window >= 0.03 && d.window <= 0.12, 'r=' + r + ' window in range');
  }
  const one = e._pitchDelayParams(1);
  assert.equal(one.scale, 0);
  assert.equal(one.centre, 0.01);
});

test('applySettings sets element rate and pitch ratio', () => {
  const e = engineWith({ speed: 1.0, speedPitch: 1.25, pitch: 0, eq: { low: 0, mid: 0, high: 0 }, eqBands: [0,0,0,0,0,0,0,0,0,0] });
  const el = { preservesPitch: true, playbackRate: 1, defaultPlaybackRate: 1 };
  e.applySettings(el);
  assert.equal(el.playbackRate, 1.25);
  assert.equal(el.defaultPlaybackRate, 1.25);
  assert.equal(el.preservesPitch, true);
  assert.equal(e._pitchRatio, 1.25);
});

test('pitch shifter is built and routed in the graph', () => {
  const s = read('audio.js');
  assert.ok(s.includes('_createPitchShifter'));
  assert.ok(s.includes("type = 'sawtooth'"));
  assert.ok(s.includes('pitchOut.connect(graphInput)'));
  assert.ok(s.includes('_isPitchShiftOn'));
  assert.ok(!s.includes('_isWebKitWebAudio'), 'no fragile platform detection');
});

// Pure-JS simulation of the two-tap modulated-delay shifter (same equations
// as _pitchDelayParams + sawtooth/envelope wiring in _createPitchShifter):
// a 440Hz sine through the shifter at ratio r must come out at ~440*r Hz.
function simulateShifter(ratio, sr) {
  sr = sr || 8000;
  const params = new RiffAudioEngine()._pitchDelayParams(ratio);
  const W = params.window;
  const scale = params.scale;
  const centre = params.centre;
  const dur = 2.0;
  const n = Math.floor(sr * dur);
  const input = new Float32Array(n);
  for (let i = 0; i < n; i++) input[i] = Math.sin(2 * Math.PI * 440 * (i / sr));
  const out = new Float32Array(n);
  const read = (idx) => {
    if (idx < 0) return 0;
    const i0 = Math.floor(idx); const frac = idx - i0;
    const a = input[Math.min(i0, n - 1)];
    const b = input[Math.min(i0 + 1, n - 1)];
    return a + (b - a) * frac;
  };
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const p = (t / W) % 1;
    const s1 = 2 * p - 1;
    const p2 = (p + 0.5) % 1;
    const s2 = 2 * p2 - 1;
    const dA = centre + scale * s1;
    const dB = centre + scale * s2;
    const gA = 1 - Math.abs(s1);
    const gB = 1 - Math.abs(s2);
    out[i] = gA * read(i - dA * sr) + gB * read(i - dB * sr);
  }
  return { out, sr };
}

function estimateFreq(buf, sr) {
  const start = Math.floor(sr * 0.6);
  const seg = buf.slice(start, start + Math.floor(sr * 0.8));
  let bestLag = -1; let bestVal = -Infinity;
  const minLag = Math.floor(sr / 1200); const maxLag = Math.floor(sr / 100);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < seg.length - lag; i++) sum += seg[i] * seg[i + lag];
    if (sum > bestVal) { bestVal = sum; bestLag = lag; }
  }
  return sr / bestLag;
}

test('shifter DSP simulation actually shifts pitch', () => {
  for (const r of [0.75, 1.5]) {
    const sim = simulateShifter(r);
    const f = estimateFreq(sim.out, sim.sr);
    const expected = 440 * r;
    assert.ok(Math.abs(f - expected) / expected < 0.06, 'r=' + r + ' got ' + f.toFixed(1) + 'Hz expected ~' + expected);
  }
});

test('routing teardown must not disconnect pitchIn internal wiring', () => {
  const s = read('audio.js');
  assert.ok(!s.includes('this.pitchIn.disconnect()'), 'pitchIn.disconnect() severs pitchIn->delay lines and silences the shifter');
  assert.ok(s.includes('this.pitchIn.connect(this.pitchDelayA)'));
  assert.ok(s.includes('this.pitchIn.connect(this.pitchDelayB)'));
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
