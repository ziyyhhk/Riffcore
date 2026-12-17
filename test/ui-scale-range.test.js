const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'src', 'renderer', 'index.html'), 'utf8');
const commands = fs.readFileSync(path.join(repo, 'src-tauri', 'src', 'commands.rs'), 'utf8');
const ui = fs.readFileSync(path.join(repo, 'src', 'renderer', 'modules', 'ui.js'), 'utf8');

function attr(tag, name) {
  const m = tag.match(new RegExp(name + '="([^"]+)"'));
  return m ? m[1] : null;
}

test('UI scale can go below 80% down to the backend-supported minimum', () => {
  const m = html.match(/<input[^>]*id="settings-slider-scale"[^>]*>/);
  assert.ok(m, 'UI scale slider must exist');
  const min = Number(attr(m[0], 'min'));
  const max = Number(attr(m[0], 'max'));
  assert.equal(min, 60);
  assert.equal(max, 130);

  const clamp = commands.match(/factor\.clamp\(([\d.]+),\s*([\d.]+)\)/);
  assert.ok(clamp, 'set_zoom_factor must clamp the factor');
  // applyScale uses (percent / 100) * 0.90, so the lowest selectable value must
  // stay inside the Rust clamp or the slider silently stops matching the UI.
  const lowestFactor = (min / 100) * 0.90;
  assert.ok(lowestFactor >= Number(clamp[1]), 'slider minimum must not be clamped away by Rust');
  assert.ok((max / 100) * 0.90 <= Number(clamp[2]) + 0.0001, 'slider maximum must not be clamped away by Rust');
  assert.ok(ui.includes("var savedScale = parseFloat(localStorage.getItem('devsize_ui_scale') || '105')"));
});

test('UI scale keeps the stepper in sync with the extended range', () => {
  // The stepper derives its min/max from the range element at runtime, so the
  // HTML range is the single source of truth for both controls.
  assert.ok(ui.includes('const minVal = Number.isFinite(parseFloat(rangeEl.min)) ? parseFloat(rangeEl.min) : 0'));
  assert.ok(ui.includes('const maxVal = Number.isFinite(parseFloat(rangeEl.max)) ? parseFloat(rangeEl.max) : 100'));
});
