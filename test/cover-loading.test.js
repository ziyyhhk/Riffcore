const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./renderer-source');

const library = read('modules/library.js');

test('lazy covers observe the sized container, not the zero-area img', () => {
  const start = library.indexOf('function setCoverSrcWhenVisible(');
  assert.ok(start >= 0, 'helper must exist');
  const end = library.indexOf('function renderPlaylistCover(', start);
  const fn = library.slice(start, end);
  assert.ok(fn.includes('const host = img.parentElement || img;'), 'the container is the observed target');
  assert.ok(fn.includes('lazyCoverObserver.observe(host)'), 'observe the host');
  assert.ok(!fn.includes('lazyCoverObserver.observe(img)'), 'a display:none img can never intersect');
  assert.ok(fn.includes('if (host.getClientRects().length === 0 && !hasHiddenAncestor(host, true))'), 'zero-box visible hosts get the src immediately');
  assert.ok(fn.includes('coverImg.src = pending.src'), 'pending covers are assigned once visible');
  assert.ok(fn.includes('target.isConnected === false'), 'detached hosts are released');
});

test('playlist covers still go through the lazy helper', () => {
  const start = library.indexOf('function renderPlaylistCover(');
  const end = library.indexOf('\n  }', library.indexOf('setCoverSrcWhenVisible(img, candidates[0])', start));
  assert.ok(start >= 0 && end > start);
  assert.ok(library.slice(start, end).includes('setCoverSrcWhenVisible(img, candidates[0])'));
});
