const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const lib = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'lib.rs'), 'utf8');
const commands = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands.rs'), 'utf8');

test('startup repairs Windows launcher shortcuts', () => {
  assert.ok(lib.includes('commands::repair_launcher_shortcuts();'));
  assert.ok(commands.includes('pub(crate) fn repair_launcher_shortcuts()'));
  assert.ok(commands.includes('collect_riff_links('));
  assert.ok(commands.includes('Microsoft\\\\Windows\\\\Start Menu'));
  assert.ok(commands.includes('App Paths\\\\riff-rust.exe'));
  assert.ok(commands.includes("Name '(default)'"));
});

test('keyboard shortcut handler is exposed to audio.js', () => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'modules', 'ui.js'), 'utf8');
  const audio = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'modules', 'audio.js'), 'utf8');
  assert.ok(ui.includes('window.runKeyboardShortcut = runKeyboardShortcut;'));
  assert.ok(audio.includes('window.runKeyboardShortcut'));
  assert.ok(!audio.includes('if (!runKeyboardShortcut(e))'), 'bare closure reference throws in WebKit');
});

test('audio graph build failure keeps a direct destination fallback', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'audio.js'), 'utf8');
  assert.ok(engine.includes('this.mediaSource.connect(this.ctx.destination)'));
  assert.ok(engine.includes('this._destinationConnected'));
  assert.ok(engine.includes('if (!this.mediaSource)'));
});

test('Linux uses opaque main window and old-Intel WebKit workaround', () => {
  assert.ok(lib.includes('.transparent(cfg!(target_os = "macos"))'));
  assert.ok(lib.includes('fn apply_linux_runtime_env()'));
  assert.ok(lib.includes('std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1")'));
  assert.ok(lib.includes('std::env::set_var("PULSE_LATENCY_MSEC", "100")'));
});
