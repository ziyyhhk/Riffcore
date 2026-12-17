const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

const theme = read('modules/theme.js');

function backgroundVideoBlock() {
  const start = theme.indexOf('function syncBgVideoPlayback()');
  const end = theme.indexOf('function updateCustomBg()', start);
  assert.ok(start >= 0 && end > start, 'syncBgVideoPlayback must be defined before updateCustomBg');
  return theme.slice(start, end);
}

function syncFunctionSource() {
  const block = backgroundVideoBlock();
  const start = block.indexOf('function syncBgVideoPlayback()');
  const end = block.indexOf('window.syncBgVideoPlayback = syncBgVideoPlayback;', start);
  assert.ok(start >= 0 && end > start, 'syncBgVideoPlayback must be exported for the settings modal');
  return block.slice(start, end);
}

test('background video pauses whenever the app is idle', () => {
  const fn = syncFunctionSource();

  assert.ok(fn.includes("document.querySelector('#custom-bg video')"), 'must target the decorative background video');
  assert.ok(fn.includes('if (!v) return;'), 'a missing background video must stay a no-op');
  assert.ok(fn.includes('document.hidden'), 'a hidden document must pause the background video');
  assert.ok(fn.includes("document.body.classList.contains('perf')"), 'performance mode must pause the background video');
  assert.ok(fn.includes("document.body.classList.contains('settings-open')"), 'an open settings modal must pause the background video');
  assert.ok(fn.includes('!document.hasFocus()'), 'an unfocused window must pause the background video');
  assert.ok(fn.includes('!audio.paused'), 'paused native audio must pause the background video');
  assert.ok(fn.includes('state.isTvKaraokeOpen'), 'fullscreen karaoke must pause the hidden background video');
  assert.ok(fn.includes('v.pause()'), 'idle states must pause the video');
  assert.ok(fn.includes('v.play()'), 'the video resumes only when nothing is idle');
  assert.ok(!fn.includes('localStorage'), 'synchronization must not alter the saved background choice');
});

test('idle background video releases its media source and restores it on resume', () => {
  const fn = syncFunctionSource();

  assert.ok(fn.includes("v.removeAttribute('src')"), 'idle must detach the media source');
  assert.ok(fn.includes('v.load()'), 'detaching/restoring must reload the media element');
  assert.ok(fn.includes("v.setAttribute('src', savedSrc)"), 'resuming must restore the saved source');
  assert.ok(fn.includes("v.dataset.bgIdleUnloaded === '1'"), 'unload must be idempotent');
  assert.ok(fn.includes("v.dataset.bgIdleSrc = v.getAttribute('src')"), 'the source must be remembered before detaching');
});

test('native audio and window focus changes immediately re-synchronize the background video', () => {
  const block = backgroundVideoBlock();

  assert.ok(
    block.includes("document.addEventListener('visibilitychange', syncBgVideoPlayback)"),
    'page visibility must keep re-synchronizing the background video'
  );
  for (const event of ['play', 'pause', 'ended']) {
    assert.ok(
      block.includes(`document.addEventListener('${event}', syncBgVideoPlayback, true)`),
      `capture-phase ${event} listener keeps up with an audio element created later`
    );
  }
  assert.ok(block.includes("window.addEventListener('focus', syncBgVideoPlayback)"), 'focusing must resume the background video');
  assert.ok(block.includes("window.addEventListener('blur', syncBgVideoPlayback)"), 'blurring must pause the background video');
});
