const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.join(__dirname, '..');
const lib = fs.readFileSync(path.join(repo, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const commands = fs.readFileSync(path.join(repo, 'src-tauri', 'src', 'commands.rs'), 'utf8');
const conf = fs.readFileSync(path.join(repo, 'src-tauri', 'tauri.conf.json'), 'utf8');
const shim = fs.readFileSync(path.join(repo, 'src', 'renderer', 'electron-shim.js'), 'utf8');
const rendererFiles = [
  'index.html', 'electron-shim.js', 'updater.js', 'riff-wiring.js',
  'modules/ui.js', 'modules/theme.js', 'modules/state.js',
];

test('the main window is never made always-on-top', () => {
  for (const [name, src] of [['lib.rs', lib], ['commands.rs', commands]]) {
    assert.ok(!/set_always_on_top\(\s*true\s*\)/.test(src), name + ' must not enable always-on-top');
  }
  assert.ok(!/alwaysOnTop["']?\s*:\s*true/i.test(conf), 'tauri.conf must not request always-on-top');
  assert.ok(!/setAlwaysOnTop|alwaysOnTop\s*[:=]\s*true/.test(shim), 'shim must not expose always-on-top enabling');
  for (const rel of rendererFiles) {
    const src = fs.readFileSync(path.join(repo, 'src', 'renderer', rel), 'utf8');
    assert.ok(!/setAlwaysOnTop\s*\(\s*true|alwaysOnTop\s*:\s*true/.test(src), rel + ' must not request always-on-top');
  }
  assert.ok(!/window\.set_always_on_top/.test(commands), 'window commands use the non-raising guard');
});

test('Windows guard clears WS_EX_TOPMOST only when it is actually set', () => {
  assert.ok(lib.includes('mod win_zorder'));
  assert.ok(lib.includes('WS_EX_TOPMOST'));
  assert.ok(lib.includes('HWND_NOTOPMOST'));
  assert.ok(lib.includes('resource') === false);
  const start = lib.indexOf('pub(crate) fn ensure_not_topmost');
  assert.ok(start >= 0, 'missing ensure_not_topmost helper');
  const body = lib.slice(start, start + 1500);
  const styleCheck = body.indexOf('(style as isize & win_zorder::WS_EX_TOPMOST) != 0');
  const setPos = body.indexOf('win_zorder::SetWindowPos');
  assert.ok(styleCheck >= 0, 'guard must read GWL_EXSTYLE');
  assert.ok(setPos > styleCheck, 'guard must confirm WS_EX_TOPMOST before calling SetWindowPos');
  assert.ok(body.includes('win_zorder::GWL_EXSTYLE'));
  assert.ok(body.includes('SWP_NOACTIVATE'), 'guard must not activate or raise the window');
  assert.ok(body.includes('SWP_NOMOVE') && body.includes('SWP_NOSIZE'));
});

test('guard runs at startup, page load, tray restore, focus/resize and mini-mode transitions', () => {
  assert.ok(/ensure_not_topmost\(&window\);\s*\n\s*\n\s*\/\/ If the page never finishes loading/.test(lib), 'startup guard');
  assert.ok(/on_page_load[\s\S]{0,200}window\.show\(\);[\s\S]{0,80}ensure_not_topmost\(&window\);/.test(lib), 'page-load guard');
  assert.ok(/ensure_not_topmost\(&window\);\s*\n\s*set_webview_memory_level\(&window\);/.test(lib), 'tray show guard');
  assert.ok(/WindowEvent::Focused[\s\S]{0,200}ensure_not_topmost\(&webview\)/.test(lib), 'focus guard');
  assert.ok(/WindowEvent::Resized[\s\S]{0,400}ensure_not_topmost\(&webview\)/.test(lib), 'resize guard');
  const miniEnter = commands.indexOf('Deliberately NOT always-on-top');
  assert.ok(miniEnter >= 0 && commands.slice(miniEnter, miniEnter + 200).includes('crate::ensure_not_topmost(&window)'));
  const miniExit = commands.indexOf('Clear always-on-top last');
  assert.ok(miniExit >= 0 && commands.slice(miniExit, miniExit + 220).includes('crate::ensure_not_topmost(&window)'));
});

test('leaving mini re-applies window appearance through the central helper', () => {
  const ui = fs.readFileSync(path.join(repo, 'src', 'renderer', 'modules', 'ui.js'), 'utf8');
  assert.ok(ui.includes('window.applyWindowAppearance({ forceNative: true })'));
  const theme = fs.readFileSync(path.join(repo, 'src', 'renderer', 'modules', 'theme.js'), 'utf8');
  assert.ok(theme.includes('(!isMini || (opts && opts.forceNative))'));
});
