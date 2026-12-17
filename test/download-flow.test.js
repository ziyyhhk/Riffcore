const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const library = fs.readFileSync(path.join(repo, 'src', 'renderer', 'modules', 'library.js'), 'utf8');
const server = fs.readFileSync(path.join(repo, 'src-tauri', 'src', 'server.rs'), 'utf8');

function downloadHandler() {
  const start = server.indexOf('async fn download(');
  assert.ok(start >= 0, 'download handler must exist');
  return server.slice(start, start + 6000);
}

test('plain track downloads go through the Rust yt-dlp endpoint instead of a full proxy GET', () => {
  const start = library.indexOf('if (!applyEffects && !isLocal) {');
  assert.ok(start >= 0, 'the server download fast path must exist');
  const block = library.slice(start, start + 1800);
  assert.ok(block.includes('/api/download?${qs.toString()}'), 'must call the Rust download endpoint');
  assert.ok(block.includes("format: selectedFormat") && block.includes("quality: selectedQuality"));
  assert.ok(block.includes('signal: downloadAbort.signal'), 'the modal cancel must still abort');
  assert.ok(block.includes('if (!dataDl.success) throw new Error'), 'server errors surface as a toast');
  assert.ok(block.indexOf('/api/download') < block.indexOf('return;'));
});

test('the trim range is only sent when it differs from the prefilled range', () => {
  assert.ok(library.includes('const trimIsDefault = startSec <= 0.001 && (endSec === null || Math.abs(endSec - trimDraft.end) < 0.5)'));
  assert.ok(library.includes("qs.set('start', String(startSec))"));
  assert.ok(library.includes("qs.set('end', String(endSec))"));
  assert.ok(library.includes('if (!trimIsDefault && endSec !== null && endSec > startSec)'));
});

test('the Rust download handler turns the trim range into a yt-dlp section', () => {
  const handler = downloadHandler();
  assert.ok(handler.includes('let start_sec = qp(&q, "start").trim().parse::<f64>().ok();'));
  assert.ok(handler.includes('let end_sec = qp(&q, "end").trim().parse::<f64>().ok();'));
  assert.ok(handler.includes('"--download-sections".to_string()'));
  assert.ok(handler.includes('format!("*{start}-{end}")'));
  const sections = handler.indexOf('--download-sections');
  const output = handler.indexOf('"-o".to_string()');
  assert.ok(sections > 0 && output > sections, 'the section flags must be added before the output template');
});

test('a transient yt-dlp failure is retried once before reporting', () => {
  const handler = downloadHandler();
  assert.ok(handler.includes('let first = run_yt_dlp(&state, &args, 900);'));
  assert.ok(handler.includes('if first.is_err() {'));
  assert.ok(handler.includes('return run_yt_dlp(&state, &args, 900);'));
});

test('local files and effect renders keep the in-renderer decode path', () => {
  assert.ok(library.includes('if (!applyEffects && !isLocal) {'), 'local tracks bypass the fast path');
  assert.ok(library.includes('const applyEffects = Boolean(document.getElementById(\'download-apply-effects\')?.checked);'));
  // Only one declaration: the decode path reuses it.
  const count = library.split('const applyEffects = Boolean').length - 1;
  assert.equal(count, 1);
});
