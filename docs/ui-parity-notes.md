# UI parity notes — fork (Riff Rust) vs upstream Riff v0.8.2

Scope of the UI-parity pass: `src/renderer/index.html`, `src/renderer/styles.css`,
`src/renderer/modules/theme.js`, and upstream assets. `modules/ui.js` and
`modules/audio.js` were **not** edited here (owned by another agent); anything
found in them is listed under "For the ui.js / audio.js owner" below.

Base files are upstream v0.8.2 verbatim (verified byte-for-byte with
`git hash-object` against `git rev-parse v0.8.2:<path>`), including all
v0.8.1 → v0.8.2 renderer bugfixes in these files (verified present, e.g.
theme.js `syncBannersDependentVisibility`, `pendingCoverBgUrl` cover-bg
deferral, settings segmented controls). On top of that base, only the minimal
fork hooks listed here were re-applied. `styles.css` is byte-identical to
upstream up to the `/* Riff Rust additions */` block at the end, with three
minimal in-place perf patches in the lyrics-sweep rules (see item 12) —
visually invisible, upstream look unchanged.

## Kept fork features / rewrites / optimizations (deliberate deviations)

1. **Tauri/Electron bridge** — `<script src="electron-shim.js">` in `<head>`
   after the stylesheets (same position as before). Upstream gets
   `window.electronAPI` from Electron's preload; the fork's shim provides it
   over Tauri IPC. Removing it breaks the whole app shell.
2. **Bundled Material Symbols** — upstream `<link>` to Google Fonts replaced
   by local `@font-face` rules in the styles.css additions block
   (`assets/fonts/*.woff2`, already in the fork). Same glyphs, no CDN
   dependency (a flaky CDN previously turned icons into raw ligature text).
3. **Braccato paths** — upstream `../../node_modules/@braccato/...` links and
   dynamic import replaced by `vendor/braccato/...` /
   `./vendor/braccato/element.js`, which is where `scripts/assemble.mjs`
   puts the vendored dist in the shipped `web/` tree. The fork's
   `console.error('[Riff] Failed to load Braccato renderer:', ...)` failure
   logging was kept (upstream silently swallows it).
4. **Fork-only stylesheets kept linked**: `streak-ui.css`, `updater.css`,
   `mobile.css` (phone layout). Their JS is unchanged.
5. **Loader script additions** (Tail of index.html, fork order preserved):
   - static tags after `modules/storage-shim.js`: `updater.js` (defer),
     `next-track.js`, `scrubber.js`;
   - before `modules/audio.js`: `queue-core.js`, `recap-core.js`,
     `streak-core.js`, `recap-backfill.js` (backfill must run before
     `modules/audio.js` so `riff_recap_log` is populated);
   - after `modules/ui.js`: `streak-ui.js`, `riff-wiring.js`.
6. **Streak** — mounted by `riff-wiring.js` via `RiffStreakUI` (falls back to
   inserting above the "Jump back in" section, `#sp-quick-sec`, which exists
   in upstream markup). The fork-only `<div data-streak-slot>` hook was
   removed from index.html; the JS fallback covers it.
7. **Top-nav Recap button** — still created by `riff-wiring.js`
   (`#btn-riff-recap`, class `top-recap-btn`) and now calls upstream
   `openRiffRecapStory`. Its CSS rules were **moved** from `recap-ui.css`
   into the styles.css additions block (values unchanged, upstream tokens);
   recap itself is upstream's (`openRiffRecapStory` / `showRecapInvite` /
   `.riff-recap-*` CSS, all present in upstream files). The fork
   `recap-ui.js` / `recap-ui.css` **files remain on disk unused**; only the
   `<link>` and the `'recap-ui.js',` loader entry were removed from
   index.html (per recap agent, commit c7efb89). `recap-core.js` was kept
   loaded as planned.
8. **Smart shuffle buttons** — fork-only toggles kept in upstream markup at
   the same anchor points as before: `#btn-smart-shuffle` (after
   `#btn-shuffle`), `#btn-tvk-smart-shuffle` (after `#btn-tvk-shuffle`),
   `#btn-playlist-smart-shuffle` (after `#btn-play-playlist-shuffle`). They
   use upstream `.control-btn` / `.sp-quiet-icon-btn` styling only.
9. **Fork branding strings/mark** — "Riff Rust" wordmarks (titlebar
   aria-label, sidebar banner, About section, credits line, "Riff Rust
   Library" settings labels) and the rail/collapse `<img assets/riff.svg>`
   marks (with their sizing rules in the additions block) were kept;
   `test/branding-assets.test.js` and `test/riff-features.test.js` lock this
   in. Version strings remain upstream's (`v0.8.2`).
10. **theme.js `syncBgVideoPlayback` idle patch** — upstream pauses the
    decorative background video only when hidden/perf; the fork version also
    pauses when settings are open, the window is unfocused, audio is paused,
    or TV karaoke is open, exports `window.syncBgVideoPlayback` (fork ui.js
    settings modal calls it, typeof-guarded), listens to play/pause/ended/
    focus/blur, and syncs on the perf-mode toggle (`else syncBgVideoPlayback()`).
    This is the only theme.js deviation from upstream besides (11).
11. **theme.js lyrics-fullscreen toggle** — the fullscreen-only preference
    click handler now also calls the fork lyrics.js synchronizer
    (`window.syncRightPanelLyricsForCurrentTrack`, typeof-guarded; fork called
    it unguarded) so already-loaded panel lyrics refresh immediately.
12. **Kept fork CSS optimizations**: decorative animations pause while
    idle/paused (bg-mesh, cover-bg blobs, vinyl spin) and playbar loading
    dots hidden unless loading (additions block, cascade overrides). Lyrics
    sweep perf patches are applied **in place** on the upstream rules (same
    values as the fork): backface-visibility kept only on
    .blyrics-highlight-run (removed for sweep mask/text), upstream
    will-change-translate animating rule dropped, halo allowance
    0.4em to 0.2em - all visually invisible. Two fork overrides were
    **dropped for visual parity** (upstream behavior is user-visible):
    fullscreen lyric-translation stays upstream 0.55em (fork had 0.8em)
    and settings categories keep the upstream settingsIn animation (fork
    had animation: none); the two corresponding tests were updated to
    upstream behavior (see Test results). Also kept as fork JS dependencies:
    `.lyrics-translate-picker*` (created by fork `modules/lyrics.js`) and
    `.top-recap-btn` (see 7).
13. **Assets** — `assets/likedytm.png` was missing in the fork and was copied
    from upstream v0.8.2 verbatim (hash-verified). `assets/riff.svg` and
    `assets/01-default.svg` were replaced with byte-identical upstream
    v0.8.2 vectors (hash-verified): the fork copies were PNG-embedded
    rasters, while upstream riff.svg is a real vector used by the upstream
    recap banner logo and brand spots. Fork app icon `assets/icon.png`
    (and riff-mark/emblem PNGs) remain the test-locked Riff Rust marks
    (see 9); every other upstream asset was already byte-identical.
    Fork-only assets (`assets/fonts/*`, `riff-rust-logo.png`, etc.) remain
    in place. `test/branding-assets.test.js` was updated to assert the
    upstream vectors for riff.svg/01-default.svg (rail/About/icon
    assertions unchanged).
    (`assets/fonts/*`, `riff-rust-logo.png`, etc.) remain in place.

## Removed fork-only markup/CSS (restored to upstream)

- `<div data-recap-slot>` / `<div data-streak-slot>` hooks in `#sp-home`.
- `<link href="recap-ui.css">` and `'recap-ui.js',` loader entry (see 7).
- Fork account-hero inline CSS overrides (column layout, 236px gradient hero,
  96px avatar) — upstream `#tg-account-critical-css` row layout restored.
- Fork account "Connected services" orbital widget markup and easter-meme
  pattern spans in the hero (upstream CSS for them remains in upstream
  files; upstream markup has no such elements).
- Fork home section reordering and the missing `#sp-chart-sec` ("Top chart")
  section — upstream order/sections restored.
- Fork local-files toolbar class (`playlist-table-toolbar`) — upstream
  `playlist-actions-tools` + sort dropdown restored.
- Fork settings rows that replaced upstream ones: icon-pack dropdowns
  (upstream "Show scrollbars" row restored, see below), simple "Clear cache"
  row (upstream Apple-style storage card restored), plus upstream rows the
  fork had dropped: local files layout, YouTube Music liked import,
  auto-show miniplayer on minimize, Discord source icon.
- Fork import-picker markup (`cpm-service-row` list, inline-styled m3
  dropdowns) in create-playlist/Spotify/Apple/link/Google import panes —
  upstream `import-url-input-wrap` + `cpm-target-picker` markup restored.
- Fork shortcuts modal (inline styles, no disable-shortcuts toggle) and OTA
  update sheet (old layout) — upstream versions restored.
- Removed upstream elements restored: search shortcut badges (CTRL K / ESC),
  bulk "Move to top" button, playbar TV chevron, `sp-chart-sec`.
- Fork styles.css tail hacks dropped: blanket scrollbar-hiding (`*`),
  `.sp-chart-country-*` hiding, main-content bottom-padding overrides,
  `--surface-alpha` opacity floor (glass-panel workaround — upstream solid
  panels with the user's opacity setting now apply as upstream), and the
  `content-visibility` rules for rows/cards/settings (upstream has its own).
  Note: upstream panels are solid by default (`--ui-alpha: 100%`); lowering
  interface opacity in settings now affects them exactly as upstream.

## Test results (node --test, after this change)

Baseline before this change: 221 pass / 0 fail.
After: **221 pass / 0 fail** (fully green).

Four CSS-contract failures appeared against the plain upstream restore and
were reconciled per-pattern (all patterns are identical in upstream
v0.8.1 and v0.8.2 — the fork tweaked them after its transplant):

- `lyrics-performance.test.js` — sweep-mask backface layer and 0.4em clip:
  **invisible perf tweaks, fork optimization kept** by minimally patching
  the upstream rules in place (see item 12). Tests unchanged.
- `lyrics-performance.test.js` — fullscreen translation size: **visible**,
  so upstream `0.55em` wins (fork `0.8em` override removed from the
  additions block). Test updated to assert upstream v0.8.2 behavior.
- `settings-performance.test.js` — `settingsIn` animation: **visible**
  motion, so upstream animation wins (fork `animation: none` override
  removed). Test updated to assert upstream v0.8.2 behavior.

Only these two CSS-contract tests were changed
(`test/lyrics-performance.test.js`, `test/settings-performance.test.js`);
no test was weakened to pass — each updated assertion now locks the
upstream-visible behavior instead of the fork override.
`node --check src/renderer/modules/theme.js` passes; `npm run assemble`
succeeds (51 files rewritten; note `node_modules` is not installed in this
environment, so `web/vendor/braccato/element.js` is only produced when
dependencies are installed, as in CI).

## For the ui.js / audio.js owner (not edited here)

Symbol counts are fork file vs upstream v0.8.2 file.

- **Recap**: fork ui.js already has upstream `openRiffRecapStory` (4),
  `showRecapInvite` (6), `computeRecapStats` (4); fork audio.js has
  `computeRecapStats` (3) and the `riff_recap_log` recorder (1), matching
  upstream counts. `riff-wiring.js` drives these — keep the recorder and
  backfill ordering intact.
- **Smart shuffle**: only in fork (`btn-smart-shuffle`×2, `setSmartShuffle`×7
  in ui.js; `smartShuffle`×14 + `pickSmartShuffleV2Index` in audio.js vs
  upstream×3/×0). The buttons are back in index.html (see 8) — keep the fork
  wiring in ui.js/audio.js/state.js, do not restore upstream ui.js wholesale
  for this feature (`test/riff-features.test.js` locks it).
- **Settings sections restored in index.html but not wired in fork ui.js**:
  `btn-show-scrollbars` (up×2, fork×0), `apple-storage-bar` (up×3, fork×0),
  `local-view-mode` (up×5, fork×0), `search-shortcut-badge` (up×6, fork×0),
  `btn-bulk-move-top` (up×3, fork×0), `initSettingsSegmentedControls`
  defined in upstream ui.js (×7, fork×0) but called from upstream theme.js
  (now restored, guarded with `typeof` checks). Restoring upstream ui.js
  wiring for these is needed for the restored settings UI to function.
- **Fork-only settings removed from index.html**: `icon-pack-dropdown`
  (fork ui.js×1, guarded by `if (iconPackDropdown && …)` so it no-ops
  safely), `slider-icon-roundness/weight`, `btn-icon-filled` (fork ui.js
  only). Upstream ui.js has its own icon-pack handling (no such settings
  dropdowns in upstream index.html) — decide which icon-pack UX is canonical.
- **Import panes**: fork ui.js has no `cpm-target-picker` / `btn-cpm-spotify`
  references (×0 both) and also ×0 upstream — the pane wiring lives in
  fork `import.js` vs upstream `import.js` (out of scope here). Index.html
  now has upstream ids (`cpm-target-picker`, `import-url-input-wrap`,
  `*-target-thumb/label`); whichever import.js is kept must match them.
- **Account hero**: fork `library.js` references `#tg-easter-meme`,
  `#btn-acc-open-integrations`, `#acc-orbital-widget .acc-satellite-btn`
  (all null-guarded; upstream markup has none of these elements, only the
  CSS). Dormant unless upstream library.js equivalent is adopted.
- **Background video**: fork ui.js calls `window.syncBgVideoPlayback()`
  (×4, typeof-guarded) from the settings modal; theme.js patch (see 10)
  keeps that working. Upstream ui.js has no such calls (×0).
- **`syncRightPanelLyricsForCurrentTrack`** is defined only in fork
  `modules/lyrics.js` (×3) — theme.js now calls it guarded (see 11). If
  lyrics.js is ever restored to upstream, the call no-ops and
  `lyrics-visibility.test.js` needs updating.
- **Queue**: fork audio.js/ui.js use `window.RiffQueueCore` (×11, upstream
  ×0) — `queue-core.js` loading (kept) is required by the current fork
  audio.js. Same for `RiffNextTrack`/`RiffScrubber` helpers if referenced.
