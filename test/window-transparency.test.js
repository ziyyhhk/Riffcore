const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const renderer = path.join(repo, 'src', 'renderer');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const theme = fs.readFileSync(path.join(renderer, 'modules', 'theme.js'), 'utf8');
const ui = fs.readFileSync(path.join(renderer, 'modules', 'ui.js'), 'utf8');
const state = fs.readFileSync(path.join(renderer, 'modules', 'state.js'), 'utf8');
const styles = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8');
const commands = fs.readFileSync(path.join(repo, 'src-tauri', 'src', 'commands.rs'), 'utf8');

test('window transparency has its own setting next to interface opacity', () => {
  for (const id of ['slider-window-transparency', 'val-window-transparency', 'btn-reset-window-transparency']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing control: ' + id);
  }
  assert.ok(state.includes("sliderWindowTransparency: document.getElementById('slider-window-transparency')"));
  assert.ok(state.includes("valWindowTransparency: document.getElementById('val-window-transparency')"));
  assert.ok(state.includes("btnResetWindowTransparency: document.getElementById('btn-reset-window-transparency')"));
  const slider = html.slice(html.indexOf('id="slider-window-transparency"'));
  assert.ok(slider.includes('min="0"') && slider.includes('max="90"') && slider.includes('step="5"'));
});

test('window transparency is stored and applied independently of interface opacity', () => {
  assert.ok(theme.includes("localStorage.getItem('riff_window_transparency')"));
  assert.ok(theme.includes('function applyWindowAppearance'));
  assert.ok(theme.includes('Math.round(uiAlpha * (100 - transparency) / 100)'));
  assert.ok(theme.includes('const wantNativeTransparent = transparency > 0'));
  assert.ok(theme.includes('setWindowTransparent(wantNativeTransparent)'));
  assert.ok(!/setWindowTransparent\(\s*(val|uiAlpha)\s*<\s*100/.test(theme), 'interface opacity must not toggle native transparency');
  assert.ok(!/setWindowTransparent\(\s*(val|uiAlpha)\s*<\s*100/.test(ui), 'interface opacity must not toggle native transparency');
  assert.ok(ui.includes('applyWindowAppearance'));
  assert.ok(ui.includes("localStorage.setItem('riff_window_transparency', val.toString())"));
  assert.ok(ui.includes("localStorage.setItem('riff_window_transparency', '0')"));
});

test('custom app background fades with window transparency but stays visible at 100% opacity', () => {
  assert.ok(theme.includes('function applyCustomBgOpacity'));
  assert.ok(theme.includes('(100 - getWindowTransparency()) / 100'));
  assert.ok(styles.includes('html.window-translucent'));
  assert.ok(styles.includes('body:not(.ui-translucent):not(.mini):is(.has-custom-bg, .has-video-bg) .main-content'));
});

test('native transparency command ignores calls while mini mode owns the background', () => {
  const start = commands.indexOf('pub fn set_window_transparent(');
  assert.ok(start >= 0, 'set_window_transparent command must exist');
  const body = commands.slice(start, start + 1200);
  assert.match(body, /if is_mini \{\s*return false;\s*\}/, 'mini mode must win over normal-window transparency');
  assert.ok(body.includes('tauri::window::Color(0, 0, 0, 0)'));
  assert.ok(body.includes('tauri::window::Color(0, 0, 0, 255)'));
});
