const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

require('../src/renderer/audio.js');
const RiffAudioEngine = global.RiffAudioEngine;

function engineWith(override, settings) {
  const e = new RiffAudioEngine();
  e._platformWebKitOverride = override;
  Object.assign(e.audioSettings, settings);
  return e;
}

test('webkit linked speed: graph shifts pitch by rate, element stays preserved', () => {
  const e = engineWith(true, { speed: 1.0, speedPitch: 1.25, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, true);
  assert.equal(p.webKit, true);
  assert.equal(p.rate, 1.25);
  assert.equal(p.elementPreservesPitch, true);
  assert.equal(p.graphPitchRatio, 1.25);
});

test('webkit pitch slider: graph ratio follows semitones', () => {
  const e = engineWith(true, { speed: 1.0, speedPitch: 1.0, pitch: 2 });
  const p = e._pitchPlan();
  assert.ok(Math.abs(p.rate - Math.pow(2, 2 / 12)) < 1e-9);
  assert.equal(p.graphPitchRatio, p.rate);
  assert.equal(p.elementPreservesPitch, true);
});

test('webkit unlinked speed: no graph pitch shift', () => {
  const e = engineWith(true, { speed: 1.35, speedPitch: 1.0, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.pitchActive, false);
  assert.equal(p.rate, 1.35);
  assert.equal(p.graphPitchRatio, 1.0);
});

test('non-webkit linked speed keeps native preservesPitch=false path', () => {
  const e = engineWith(false, { speed: 1.0, speedPitch: 1.25, pitch: 0 });
  const p = e._pitchPlan();
  assert.equal(p.elementPreservesPitch, false);
  assert.equal(p.graphPitchRatio, 1.0);
});

test('pitch delay params stay in bounds for 0.5x..2x', () => {
  const e = engineWith(true, {});
  for (const r of [0.5, 0.82, 1.0, 1.25, 2.0]) {
    const d = e._pitchDelayParams(r);
    assert.ok(d.centre - Math.abs(d.scale) >= 0.009, 'r=' + r + ' min delay');
    assert.ok(d.centre + Math.abs(d.scale) <= 0.3, 'r=' + r + ' max delay');
  }
  const one = e._pitchDelayParams(1);
  assert.equal(one.scale, 0);
  assert.equal(one.centre, 0.01);
});

test('applySettings on webkit sets element rate and pitch ratio', () => {
  const e = engineWith(true, { speed: 1.0, speedPitch: 1.25, pitch: 0, eq: { low: 0, mid: 0, high: 0 }, eqBands: [0,0,0,0,0,0,0,0,0,0] });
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
});

test('linux platform forces graph pitch even with Chrome-like UA token', () => {
  const e = new RiffAudioEngine();
  e._platformWebKitOverride = null;
  global.navigator = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', platform: 'Linux x86_64' };
  try {
    assert.equal(e._isWebKitWebAudio(), true);
  } finally {
    delete global.navigator;
  }
});
