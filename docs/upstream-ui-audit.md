# Upstream UI Audit — Fork vs Riff v0.8.2 (read-only)

- **Upstream source of truth:** local git tag `v0.8.2` (`git show v0.8.2:<path>`, extracted to `%TEMP%\riff-up-v082` for `git diff --no-index`).
- **Fork snapshot:** HEAD `c7efb89` ("feat(recap): replace fork recap UI with upstream v0.8.2 recap", 2026-12-13 13:54 +0800) on branch `port/upstream-v081`. Working tree was **dirty during the audit** — another subagent concurrently editing `src/renderer/index.html`, `src/renderer/modules/theme.js`, `src/renderer/styles.css` (uncommitted) and restoring `assets/likedytm.png` (untracked). Line numbers below are a snapshot and will shift.
- Line counts (Python `splitlines`): upstream `modules/ui.js` 17,833 vs fork 15,686 (fork was 15,362 before commit `c7efb89` landed mid-audit). Upstream-only function names were verified by searching the **entire fork renderer**, not just `ui.js`.
- **Goal restated by user:** fork UI / features / recap / bugfixes == upstream latest (v0.8.2), **plus** fork features and rewrites intact (see §8). This audit flags divergences; it does not decide keep/remove for fork-only UI.

**Headline verdict:** The fork is not a lightly-patched v0.8.2 — `ui.js` is missing ~68 upstream functions (several whole feature blocks), `renderTracks`/`switchView` are heavily rewritten (0.57 / 0.37 similarity), and the v0.8.2 buffered-progress subsystem is absent end-to-end (audio → ui → visualizer). Marketplace, settings-category and theme-cards JS are byte-identical to upstream. Recap UI made it in via commit `c7efb89` during this audit (see §7.1).

---

## 1. `modules/ui.js` — missing / altered functions

Similarity measured with `difflib` on extracted function bodies. "Missing everywhere" = name does not occur anywhere in fork `src/renderer`.

### 1.1 Completely missing blocks (upstream function → fork status)

| # | Upstream function(s) | Upstream line | Fork status | UI impact |
|---|---|---|---|---|
| 1 | `SETTINGS_SEG_PRESETS`, `inferRangePresets`, `upgradeSettingsRangeSlider`, `resolveStepperConfig`, `upgradeSettingsStepper`, nested `formatDisplay`/`getRawValue`/`setRawNative`/`syncUI`/`syncFromRange`/`applyValue`/`commitFromInput`/`resizeInput`, `hideLeftoverRangeArtifacts`, `initSettingsSegmentedControls` (+ MutationObserver at 906–939) | 388–939 | **Missing everywhere** (554-line block replaced by 2 lines). `theme.js` calls `window.initSettingsSegmentedControls` guarded by `typeof` (theme.js:1441/1848 in v0.8.2 numbering) — silently no-ops in fork | Every settings slider keeps the native range look instead of upstream's segmented/stepper control (preset chips or −/+ stepper with editable value). `.has-seg-control` / `.seg-range-hidden` / `.setting-seg-wrap` / `.setting-stepper` classes never applied |
| 2 | `applyShowScrollbarsState` + `initShowScrollbarsToggle` IIFE, `syncDropdownElevation` (`initDropdownZIndexElevation`), `npAlignInit` block | 964–1059 | **Missing everywhere** | "Show scrollbars" setting row (markup at v0.8.2 index.html:1497) is dead in fork: `show-scrollbars`/`hide-scrollbars` classes on `<html>`/`<body>` and `active`/`aria-pressed` on `#btn-show-scrollbars`/`#toggle-show-scrollbars` never toggle. Open m3-dropdowns don't get `dropdown-parent-open`/`is-dropdown-open` elevation parents → dropdowns can render under panels |
| 3 | `updateMiniPlayerAccent`, `applyMiniAccentVars`, `syncMiniProgressFromAudio`, `initMiniCapsuleInteractions` (nested `seekAtClientX`, `endScrub`) | 9147–9284 | **Missing everywhere** | Mini-window/capsule player accent colors (`--mini-bg-color`/`--mini-fill-color` on body + `#playbar`) never update from cover; mini progress (`--mini-progress`, `--buffered-pct`) never syncs from audio events; clicking mini progress doesn't seek; `is-scrubbing` class never toggled |
| 4 | `initAppleStorageBarUI` (nested `showTipForSeg`), `refreshAppleStorageBar`, `measureLocalStorageBytes`, `formatStorageBytes` | 11521–11684 | **Missing everywhere** | Settings storage card (`#apple-storage-card` markup exists upstream index.html:2813) is inert in fork: no segmented bar fill, no total label, no hover tooltip, no refresh/clear wiring (`#btn-refresh-storage-bar`, `#btn-inline-clear-cache`, `#apple-storage-clear-progress/-fill`) |
| 5 | YTM Liked Songs popup: `maybePromptYtmLikedSongsImport`, `runYtmLikedSongsImportInPopup`, `triggerManualYtmLikedSongsImport`, nested `morphPopupContent`, `closePopup`, `setProgress`; likedytm cover migration + img-error fallback handler | 14118–14410 | **Missing everywhere** (292 upstream lines → 2 fork lines) | No "Import YouTube Music liked songs?" top popup (morphing width animation, spinner, progress text), no auto-detection on boot/focus, likedytm playlist cover migration (`../../assets/likedytm.png`) never runs. Plus `assets/likedytm.png` itself was deleted in fork (see §5) |
| 6 | Search platform chips: `getActiveSearchPlatform`, `getSearchApiPlatform`, `getSearchPlatformDefs`, `syncSearchPlatformChipsUI` | 12776–12822 | **Missing everywhere**; fork search hardcodes `localStorage.riff_library_enabled !== '0' ? 'rifflibrary' : state.platform` (ui.js:1704, 15256) | No All/SoundCloud/YouTube/YT Music platform chips in search filter bar or quick-search; `syncSearchPlatformChipsUI` never toggles `.search-platform-chip`/`.qs-platform-chip` `.active`. Upstream calls `getSearchApiPlatform()` at ui.js:2393 & 17282 — fork equivalents diverge |
| 7 | Quick-search height/badge animation: `getQuickSearchState`, `animateQuickSearchHostHeight`, `syncSearchShortcutBadges` | 16915–16936, 17623–17670 | **Missing** (fork inlines a static `quickSearchState` object at ui.js:14920) | Quick-search results/history host doesn't animate height between states; shortcut badges (`#search-shortcut-badge`, `#quick-search-shortcut-badge`) never flip CTRL K ↔ ESC / `.is-esc` |
| 8 | `getLocalViewMode`, `applyLocalViewMode` (nested `renderLocalFiles` call at 8022 is the library.js one) | 8002–8026 | **Missing everywhere** | Local Files "Riff/AIMP" view-mode dropdown (`#local-view-mode-*`, markup v0.8.2 index.html:1387) is dead: `aimp-local-mode` class on `#view-local` never toggles from ui.js (library.js reads the localStorage key itself at library.js:2444 in v0.8.2 numbering) |
| 9 | Context-menu scroll host: `CTX_SCROLL_CHEVRON_SVG`, `updateContextMenuScrollUI`, `resetContextMenuScrollHost` | 2513–2557 | **Missing everywhere** | Long context menus have no internal scroll area, no top/bottom fade masks (`.has-mask-top/.has-mask-bottom/.is-scrollable`) and no dismissable scroll chevron (`.riff-ctx-scroll-chevron`) |
| 10 | Album-from-track opener: `extractTrackAlbumInfo`, `normalizeAlbumMatchText`, `pickBestMatchingAlbum`, `openAlbumForTrack` | 2558–2680 (approx.) | **Missing everywhere** | "Go to album" from a track row can't resolve album id/title (local-track matching, candidate scoring) |
| 11 | Playlist selection keys: `resolvePlaylistTrackIndex`, `getRowSelectionKey` | 3293–3342 | **Missing in ui.js** (library.js has its own copies in v0.8.2 at 4324/4275 — also missing in fork library.js) | Bulk-select uses plain track keys; selecting/removing in a sorted or filtered playlist hits the wrong occurrence (see §7 bugfix list). `btn-bulk-move-top` wiring (`moveSelectedPlaylistTracksToTop`, ui.js:3455 upstream) also absent |
| 12 | `getSwitchViewRenderSig` | 4557–4595 | **Missing everywhere** | `switchView` can't skip re-rendering unchanged favorites/history/queue views → redundant re-renders/flicker on view switches (see §1.2) |
| 13 | Shortcuts-disabled: `areShortcutsDisabled`, `setShortcutsDisabled`, `syncShortcutsDisabledToggleUI`, nested `trLabel` | 9575–9582, 12314–12355 | **Missing everywhere** | "Disable keyboard shortcuts" toggle in shortcuts modal is absent/dead; `.shortcuts-list-disabled` never applied; Space/Ctrl+K/arrows fire while the user asked to disable them |
| 14 | Community card 4-track grid: nested `isPlaceholderCover`, `nextSpot`, `renderFourTrackGrid` | 15004–15060 | **Missing everywhere** | Community playlist cards never render the 2×2 thumbnail grid; always single cover |
| 15 | `prepareCpmImportPane` call site | 6539 | Call missing (function lives in import.js upstream; fork import.js lacks the target-picker rewrite, see §6) | Create-playlist import pane doesn't focus `#cpm-import-url` / reset pane on open |
| 16 | `flushSync` (shortcuts save flush) | 9583 | Present in fork `state.js:77` (different module) — **not** a gap | — |

### 1.2 Altered (present in both, body materially different)

| Function | Upstream | Fork | Similarity | Divergence |
|---|---|---|---|---|
| `renderTracks` | ui.js:4004 (302 lines) | ui.js:2955 (183 lines) | 0.569 | Upstream virtualization rework missing: `findScrollParent`, `getListOffsetTop`, `getRowStride`, `buildRow`, `renderVirtualSlice` (padding-top/bottom spacer virtualization), `scheduleSlice`/`onResize` rAF slicing, scroll-handler cleanup (`_vScrollHandler` detach), `container._rowStride = 0` reset, `--row-idx` cascade with `no-enter-anim` suppression. Fork keeps older static rendering → long lists (favorites/playlists 60+) render all rows, scroll jank, no cascade-done handling |
| `switchView` | ui.js:4590 (186 lines) | ui.js:3403 (143 lines) | 0.371 | Upstream rAF-token pipeline (`switchViewRafId/SecondaryRafId/Token`, `getSwitchViewRenderSig` skip, `hero-gradient-view` toggle on artist/playlist-detail/favorites/local/album at 4622–4624, `btn-top-search-home` handling) missing/rewritten; fork has its own top-search-home/smart-shuffle additions |
| `updateNowPlayingUI` | ui.js:1249 | ui.js:643 | — | **Fork dropped the entire `!track` early-return branch** (upstream 1250–1304: clears playbar title/artist, artwork, right-panel cover/title/artist, times, banner, gradient, mesh, cover-bg, TVK ambient, fav/save buttons, row highlight, HD buttons, media session, mini accent). Fork function starts at `track.title` — calling with `null` would throw on `track.title`; callers guard, but stale right-panel/playbar state isn't cleared upstream-style. Fork also rewrote cover loading (`bindPlaybarCover` + `attachCoverCandidates`, fork-only, ui.js:665) and dropped both `updateMiniPlayerAccent` calls (upstream 1302, 1324) |
| `bindHorizontalWheel` / `updateRowFade` | ui.js:1701–1830 | ui.js:1042–1135 | — | **Fork `updateRowFade` is an empty stub** (`return;` at ui.js:1042–1048): `.fade-left`/`.fade-right` edge masks never apply to any carousel. Upstream schedules fades via rAF + `ResizeObserver` + `MutationObserver` and throttles drag mousemove through `flushMouseMove`/`moveRaf`; fork handles mousemove synchronously (layout thrash during drag) |
| `syncHdTrackCardPlayButtons` | ui.js:14796 (nested `applyBtnState`, targeted prev/cur updates via `_lastHdPlayingTrackKey` + `CSS.escape`) | ui.js:12883 | — | Fork inlines equivalent logic but rewrites **every** `.hd-play-btn` innerHTML on each call (upstream only touches previous + current); visually same icons (`HD_PLAY_ICON`/`HD_PAUSE_ICON` at fork ui.js:12871–12872 identical), more DOM churn |
| `loadCountryChart` | ui.js:14610 | ui.js:12703 | — | Fork dropped `chartRetryCount` auto-retry ×3 (upstream 14648–14651) and the `row.children.length === 0 \|\| force` skeleton guard; fork instead falls back to `/api/hot` and uses 45 s timeouts (upstream 12 s). Loading skeleton shows unconditionally in fork |
| `setupSpHomeEnhancements` | ui.js:15787 | ui.js:13788 | — | Upstream creates `#sp-chart-sec` first, calls `loadCountryChart(false)` immediately, then orders quick→chart→community→(made)→new→similar. Fork creates chart section late (after discovery shelves), defers chart load by `setTimeout(…, 300)`, and relies on `applyHomeSectionsOrder()` — section order differs when home order is customized. `openSpHomeCategory`/`sp-category-detail` itself is **identical** both sides (ui.js UP 14487 / FK 12581, incl. "Jump back in" 14530↔12624 and "Top chart" 14549↔12642) |
| `closeSettingsModal` | ui.js:4464 | ui.js:3303 | — | Fork adds `body.settings-open` removal + bg-video pause/resume (`settingsBgVideoResume`) — fork-only behavior, upstream uses `_activeCat`/`modal-open` + 200 ms timer only |
| Hero banner parallax | ui.js:13856–13884 | ui.js:12303–12319 | — | Upstream rAF-throttles `pointermove` (`heroMoveRaf`, cancels on leave); fork sets `--px/--py` synchronously per mousemove |
| `positionPillIndicator` + sliding indicators | ui.js:13889–13996 | ui.js:12321–12392 | — | See §3 — fork uses direct per-group positioning, upstream batches measurements in `flushSlidingIndicators` |

### 1.3 Fork-only functions in `ui.js` (no upstream counterpart)

`loadPlaylistsWithBootMerge` (ui.js:267, boot/localStorage playlist merge — no DOM), `bindPlaybarCover` (665), `setSmartShuffle`/`syncSmartShuffleButtons`/`toggleSmartShuffle`/`getPlaylistById` (5009–5055, Smart Shuffle v2 buttons `#btn-smart-shuffle`, `#btn-tvk-smart-shuffle`, `#btn-playlist-smart-shuffle` — markup fork-only in index.html:1129/3585/5117), `getRecapLogEntries` (5242), `syncBgVideoPlayback` (3287/3306 calls).

---

## 2. Icons & animations divergences

**JS-injected icon constants:** `HD_PLAY_ICON`, `HD_PAUSE_ICON`, `HD_ADD_ICON`, `ICON_PACKS`, `RIFF_APP_ICONS`, `ANIMATED_IMAGES_SVG`, `TOOLS_SOLAR_ICONS`, `PROTECTED_SOLAR_ICON_SELECTORS` exist on both sides. The **only** upstream icon constant missing in fork is `CTX_SCROLL_CHEVRON_SVG` (ui.js:2513 upstream — the context-menu scroll chevron, §1.1 #9).

**CSS classes JS toggles — upstream-only (never toggled in fork ui.js):**
`aimp-local-mode`, `dropdown-parent-open`, `fade-left`, `fade-right`, `has-mask-bottom`, `has-mask-top`, `has-seg-control`, `hide-scrollbars`, `is-custom`, `is-custom-active`, `is-esc`, `is-leaving`, `is-scrollable`, `is-scrubbing`, `platform-win32`, `seg-range-hidden`, `shortcuts-list-disabled`, `show-scrollbars`.
Fork-only toggled class: `settings-open`.

**Animations affected:**
- Row/carousel edge fades: dead (`updateRowFade` stub) — home shelves, search album/playlist rows, similar-artists never get fade masks.
- Settings nav pill + speed/HQ preset pills: see §3.
- Mini-player scrub/accent: dead (§1.1 #3).
- Quick-search panel height morph: dead (§1.1 #7); search shortcut badges stuck on initial text.
- YTM popup width morph + leaving fade (`is-leaving`): whole popup missing.
- Toast resize: fork `animateToastWidth` animates width only; upstream animates width **and** height (`transition: width .22s…, height .22s…, opacity .18s`) and exports `window.animateToastSize` alias — fork lacks the alias and height animation (utils.js:456–497 upstream vs fork).
- Hero banner (`--px/--py` parallax): present in fork but unthrottled (per-event style writes).
- Buffered-range fill on scrubber/playbar/TVK progress row: `--buffered-pct` never set (audio subsystem missing, §6) — progress bars show no buffered portion, mini-player buffered fill also dead.
- Right-panel title marquee (`updateRightPanelTitleMarquee`, `_rpMarqueeRaf`): mostly present in fork (hunk forkHas=0.83).
- Lyrics/TVK animation timing: fork rewrote karaoke word timing (see §6) — word sweep/hold durations differ from upstream.
- `window.flushSync` exists in fork `state.js:77`, so no animation gap there.

---

## 3. Marketplace & Settings status (JS side verified)

**Verified identical (similarity 1.000, same body):**

| Function | Upstream | Fork |
|---|---|---|
| `showSettingsCategory` | ui.js:8582 | ui.js:7445 |
| `mktLoad` | ui.js:16331 | ui.js:14316 |
| `mktRender` (incl. `riff-skel-mkt-card` skeletons at UP 16364 / FK 14349) | ui.js:16356 | ui.js:14341 |
| `mktTab` (tabs + double-rAF render) | ui.js:16288 | ui.js:14273 |
| `mktApply` | ui.js:16762 | ui.js:14767 |
| `renderThemeCards` (theme.js) | theme.js:2526 | theme.js:2548 (working tree may shift; committed HEAD 2448) |

Fork markup for marketplace already matches upstream (per brief, other subagent). `mkt-riff-icon`: there is **no JS injection** on either side — it's an empty `<svg class="mkt-riff-icon">` (upstream index.html:1352 / fork index.html:1310) whose glyph comes purely from the CSS mask rule (`mask: url('../../assets/riff.svg')…`, upstream styles.css:23680 / fork working-tree styles.css). **Caveat:** fork `assets/riff.svg` is now a PNG-embedded raster (see §5), so the mask glyph renders from a bitmap.

**Settings-category JS is identical, but the nav-pill animation is not:**
- Upstream: `flushSlidingIndicators` (ui.js:13924–13991) batches all pill groups (settings nav + `#speed-preset-pills`/`.speed-preset-pills`/`.hq-presets-chips`), measures first (`tasks.map` at 13954), then writes transforms; scheduled via rAF (`syncSlidingIndicators`, 13993–13996); hides pill when settings not `active && modal-open`.
- Fork: no `flushSlidingIndicators`; each group calls `positionPillIndicator` directly (ui.js:12376, 12388), settings branch handles hide/show inline (12369–12377), and `positionPillIndicator` removes `no-anim` synchronously via `void ind.offsetWidth` (12344) instead of upstream's rAF (13913). Visual result: pill slides per-group with possible layout thrash; also fork deletes stray `.audio-tab-sliding-indicator` nodes (12391) where upstream's batch path handles audio tabs differently.
- Settings segmented controls behind categories are missing (§1.1 #1) and `initSettingsSegmentedControls` is called from theme.js but undefined in fork ui.js — category panes show raw range inputs.

---

## 4. Fork-only DOM injections (upstream has none of these)

Flagged for the main agent to decide keep/remove — **not decided here**:

| # | Injection | File:line | Where it lands |
|---|---|---|---|
| 1 | **Streak bar** — `<section>` built by `RiffStreakUI` (flame SVG, count/status, its own Recap button, progress track), mounted by `riff-wiring.js:151–161` | `streak-ui.js:226–250` (`ensureBar`), slot lookup `streak-ui.js:198–224`; host slots `<div data-recap-slot></div><div data-streak-slot></div>` inserted at start of `#sp-home`, `index.html:855` | Above "Jump back in" (`#sp-quick-sec`); fallback inserts before the "Jump back in" heading/section by text search if slot missing (`streak-ui.js:207–222, 244`) |
| 2 | **Top-nav Recap pill** — `<button id="btn-riff-recap" class="top-recap-btn">` with sparkles SVG + "Recap" label, inserted as first child of `#top-nav-profile-actions`, re-ensured on refresh/60 s interval | `riff-wiring.js:114–130` (`ensureRecapButton`), called at 165/170–172 | Top nav, before profile actions. Opens upstream `openRiffRecapStory('yearly')` (riff-wiring.js:72–82) |
| 3 | **Fork Recap banner + overlay** (`RiffRecapUI`, `.rr-*` classes, banner appended at `[data-recap-slot]` or before "Jump back in" heading, overlay appended to `body`) — **still loaded** (`index.html:5271`) but no longer mounted: `riff-wiring.js:4–5, 135–137` mounts only upstream recap; `recap-ui.js` has no auto-mount call (only `mount()` API at 1223) | Script tag `index.html:5271`, CSS `index.html:18` (`recap-ui.css`); banner code `recap-ui.js:738, 1208–1209`; overlay `recap-ui.js:1050–1052` | Dead weight unless something calls `RiffRecapUI.mount()` — grep shows only riff-wiring gating on it historically; commit `c7efb89` says "RiffRecapUI no longer mounted" |
| 4 | **Updater sheet/card** — full modal DOM built by `updater.js` (sidebar tabs, changelog/settings/history panes) appended to `document.body` | `updater.js:379–391` (`root.appendChild(card)`, `document.body.appendChild(root)`); script `index.html:5226`, CSS `index.html:20` (`updater.css`) | Fork-only update UI replacing upstream OTA modal (see §6 utils.js) |
| 5 | **Smart Shuffle buttons** (markup, not JS-injected): `#btn-playlist-smart-shuffle`, `#btn-smart-shuffle` (playbar), `#btn-tvk-smart-shuffle` | `index.html:1129, 3585, 5117`; wired in `ui.js:5032–5055` | Playlist header, playbar, TVK bar — upstream has plain shuffle only |
| 6 | **Lyrics translate picker + TVK translation divs** — fork `lyrics.js` creates `.blyrics--translated.blyrics-content-line.lyric-translation` divs under Braccato lines and a translate-language picker UI | `lyrics.js:535` (`applyTvkBraccatoTranslations`), picker at 3383–3656 | TVK lyrics view + side panel (see §6) |
| 7 | **Mobile phone UI** — `body.phone-ui` class-driven layout (`mobile.css` hides home button in top nav etc.) | `mobile.css:292` et al.; CSS loaded `index.html:21` | Fork-only responsive mode |
| 8 | Pure-logic fork files with **no DOM**: `queue-core.js` (header: "No DOM"), `recap-core.js`, `streak-core.js`, `recap-backfill.js`, `scrubber.js` (`RiffScrubber.clampProgress`), `next-track.js` (`RiffNextTrack`), `search-text.js` (`normalizeSearch`/`tokenizeSearch`) | Script list `index.html:5257–5260`, `5227–5228` | No visual injection; listed so a verbatim upstream `index.html` copy doesn't silently drop the globals they publish |
| 9 | `electron-shim.js` — defines `window.electronAPI` (Tauri bridge), no DOM | `electron-shim.js:76` | Infrastructure, see §8 |

Upstream `index.html` has no `[data-recap-slot]`/`[data-streak-slot]`, no `#btn-riff-recap`, no smart-shuffle buttons, and loads none of: `recap-ui.*`, `streak-*`, `riff-wiring.js`, `queue-core.js`, `recap-core.js`, `recap-backfill.js`, `updater.*`, `mobile.css`, `next-track.js`, `scrubber.js`, `electron-shim.js`.

---

## 5. Assets

`git ls-tree -r v0.8.2 -- assets` (45 files) vs fork `assets/` (53 files), plus `git diff --name-status v0.8.2 HEAD -- assets`:

**Missing in fork (upstream-only):**
- `assets/likedytm.png` — **deleted** in fork (upstream 204,305 bytes). Referenced by upstream ui.js YTM popup/cover migration (14123–14149, 14314–14316), all missing in fork (§1.1 #5). *(Note: an untracked `assets/likedytm.png` appeared in the working tree during this audit — apparently being restored by the index/assets subagent; not yet committed at snapshot time.)*

**Present but content-diverged:**
- `assets/01-default.svg` — upstream is a true vector (512 viewBox `65 150 210 210`, blur filters, paths). Fork replaced it with a 1024×1024 `<svg>` wrapping an embedded base64 PNG `<image>`. Theme card #1 icon renders as a raster. (02–20 theme SVGs are byte-identical to upstream — git diff touches only 01.)
- `assets/riff.svg` — upstream is a 578×555 vector path (3,764 bytes). Fork is 99,231 bytes: 1024×1024 SVG wrapping embedded PNG. This file is used as CSS mask glyph in dozens of places (styles.css mask rules, `.mkt-riff-icon`, nav/hero icons) and as `<img class="riff-orbit-center">` — fork index.html:858 instead points the orbit center at `../../assets/riff-rust-logo.png`.
- `assets/icon.png` — changed (61,276 → 74,301 bytes; fork logo).

**Fork-only:**
- `assets/badge.png`, `assets/emblem.svg` (also PNG-embedded raster), `assets/riff-emblem.png` + `assets/riff-mark.png` (same 74,301-byte fork icon as `icon.png`), `assets/riff-rust-logo.png` (466,581 bytes), `assets/spotify-to-riff.png`
- `assets/fonts/material-symbols-{outlined,rounded,sharp}.woff2` (~13 MB total) — fork-local icon fonts; upstream loads Material Symbols from Google Fonts (index.html:11, identical both sides). Flag for styles owner: fork CSS referencing these local files diverges from upstream.

**Not missing:** theme SVGs `02-editor.svg` … `20-halloween.svg`, `riff.svg` (name present, content diverged above), `rifflibrary.svg`, `icon-gta.svg`, `liked.png`, `local.png`, `heartm.png`, `deezer-icon.png`, badges, tray icons — all present.

## 6. Other renderer files (UI-affecting diffs only)

- **`modules/state.js`** — function set identical to upstream. Fork-only additions: `state.serverPort` seeded synchronously from `window.__RIFF_BOOT__.port` (state.js ~175, Tauri boot fix), `smartShuffle` + `_smartShuffleArtists` (Smart Shuffle v2), one boot `logError`. No upstream UI code lost.
- **`modules/utils.js`** — (a) `animateToastSize` gone; fork `animateToastWidth` animates width only, no height transition (§2). (b) Upstream `resetLegacyAccountBadgesOnce` IIFE removed; fork `getAccountBadges` falls back to legacy `isOwner`/`isDonator` localStorage keys — owner/donator badge pills in account UI can show stale state. (c) Fallback version strings still `0.8.1` (upstream `0.8.2` at utils.js:1843/1931) — About/update fallback text lags. (d) Upstream update-progress UI wiring (`update-progress-wrap` show/clamp %, changelog link, SHA-error toast, button reset on error, utils.js:1931–2229) replaced in fork by the `updater.js` sheet flow (§4 #4) — a verbatim utils.js copy would fight the fork updater. (e) Fork-only: `riff_upstream_ui_v1` migration flipping `riff_ui_alpha` 33→100, `riff_adv_cover_bg` true→false, home order; `riff_recap_log` added to `EXCLUDED_PERSONAL_KEYS`; normalize-watcher sync calls. (f) `isLyricsFullscreenOnly` default flipped: upstream only when key `==='1'`; fork when `!=='0'` (fullscreen-only lyrics default **on** in fork).
- **`modules/lyrics.js`** — fork rewrote karaoke timing vs upstream: natural-sing span model (`naturalSingMs = speak*215 + pause*165` vs upstream `maxNaturalSpanMs` clamp 5500–9500), pause budget 0.36 vs 0.28, word-duration caps (`maxWordMs`, min 60 vs 80 ms), punctuation-hold changes, and `allowWord` gated to `lyricsMode === 'word'` (upstream `!== 'line'`). Fork adds: Braccato letter-wave disabled via theme injection (`blyrics-letter-wave = false`, lyrics.js:45–48), translation-by-text alignment map, TVK translation DOM injection + translate picker (§4 #6), `syncRightPanelLyricsForCurrentTrack`, `syncBgVideoPlayback`. Net: lyrics sweep animation timing and word-mode triggering differ from upstream; verbatim lyrics.js copy would clobber fork timing/translation work (see §8).
- **`modules/audio.js` (non-recap)** — (a) **Buffered-progress subsystem entirely missing**: `computeAudioBufferedRatio`, `applyAudioBufferRatio`, `resetAudioBufferUI`, `updateAudioBufferUI` (upstream 305–388), HLS `FRAG_BUFFERED`/`BUFFER_APPENDED` hooks (120–145), `progress`-event updates (4009–4066), `window.onAudioBufferUpdated` dispatch. `--buffered-pct` is never set on scrubber/playbar/TVK row (visualizer `scrubBuffered` stays 0). (b) `stopAndResetPlayback` (upstream 2402–2464) missing — removing the currently-playing track from queue doesn't reset playback state upstream-style (§7). (c) Discord RPC payload fork-rewritten: fork sends `paused`, `isLocal` (platform check), thumb-candidate chain; upstream v0.8.2 sends `showSourceIcon`, detected `source`/`platform`, `trackUrl`, richer `isLocal` (audio.js:433/437 upstream). Ethier-side copy must keep the Rust `discord_rpc_update` contract in sync. (d) Fork normalize watcher rewrite (`startNormalizeWatcher`/`stopNormalizeWatcher`/`syncNormalizeWatcher`, audio.js:568–592, skips when `document.hidden`). (e) Fork-only: `finalizeRecapSession` recorder (§8), smart-shuffle next-track picker, `getTrackThumbCandidates` usage.
- **`app.js`** — **identical** to upstream (39 lines, empty diff).
- **`defaults.json`** — 6 out-of-box defaults flipped vs upstream: `riff_adv_cover_bg` true→false, `riff_bg_opacity` 40→100, `riff_home_order` gains `sp-chart-sec` (fork actually matches v0.8.2's JS-created chart section; upstream defaults.json lacks it), `riff_repeat` 1→0, `riff_sidebar_width` 84→288 (expanded sidebar vs upstream collapsed), `riff_ui_alpha` 33→100 (opaque vs translucent). First-run layout/appearance diverges until user settings exist.
- **`modules/visualizer.js`** — `window.onAudioBufferUpdated`/`__riffBufferedRatio` consumption missing (scrubber buffered background in canvas never draws, upstream 245–252, 1190–1441); canvas-size reset/`setTransform` DPR fixes at 66–85 are present in fork.
- **`modules/library.js` / `artist.js` / `import.js` / `track-sort.js`** (out of primary scope, noted because ui.js depends on them): library lacks `isSameFavoriteTrack`/`getNormalizedFavTrackKey`, `ensurePlaylistManualSortMode`, selected-track index resolvers, supermix luminance decoration, AIMP grid embedding (see §7); artist lacks `parseListenerCount`/`hydrateArtistTrackRowsFast`; import lacks target-picker + detected-platform badge + chunked import-toasts; track-sort lacks multi-drag. Fork library instead has its own cover-candidate chain (`getTrackThumbCandidates`/`attachCoverCandidates`/`advanceCoverImg`, library.js:2728–2908) that fork ui.js `bindPlaybarCover` depends on.
- **Fonts (flag for styles.css owner):** `@font-face` blocks are **identical** — both contain only `VAGRoundedLTCYR-Black` (onlinewebfonts woff2) at styles.css:3. Google Fonts links identical (index.html:7–11): Google Sans + Google Sans Text, Unbounded, Material Symbols (Outlined/Rounded/Sharp). "SF Pro" appears **0 times in both** upstream and fork styles.css (system fallback stack only). Fork-only divergence is the local `assets/fonts/material-symbols-*.woff2` files (§5) plus fork ui.js `font-opt-inter` handling (ui.js:255–260, `fontOptInter` toggle — upstream has no Inter font option element handling there).

---

## 7. LATEST-UPDATE BUGFIXES — upstream v0.8.1 → v0.8.2

Method: `git diff v0.8.1 v0.8.2 -- src/renderer` = 366 hunks across 11 JS/HTML files (+ `styles.css` 35k-line churn, owned by the styles subagent — not itemized here). Each hunk's added lines were checked for verbatim presence in the current fork file (`forkHas` = fraction of added lines present verbatim; ≥0.8 "has", ≤0.2 "missing", else "partial/re-written"). Feature hunks (new sections, not fixes to existing code) are listed compactly in §7.3; every remaining hunk is classified below as a bugfix. **Fork status is at audit snapshot HEAD `c7efb89` + dirty tree** — the recap subagent's verbatim v0.8.2 copies landed during the audit (§7.1) and the index/styles/themes subagent's copies are in-flight uncommitted (index.html hunks all read forkHas=1.0).

### 7.1 Recap-specific v0.8.2 bugfixes/changes

| Hunk (v0.8.2 line, function) | What v0.8.2 changed/fixed | Fork status |
|---|---|---|
| ui.js:16457 (+285 lines, forkHas 0.99) — whole integrated Recap section: `RECAP_REMOTE_HTML_URL`, `getRecapSeenStorageKey`, `markRecapPeriodSeen`, `ensureRecapInviteBannerPC`, `showRecapInvite`, `dismissRecapInvite`, `closeRiffRecapStory`, `openRiffRecapStory` (remote iframe srcdoc, postMessage play/mute/close), `bindRecapMidSeek`, `initRecapDevTriggerAndAutoCheck`, `bindVersionEl` | New upstream recap UI (feature) replacing any fork recap UI; story overlay + halftone invite banner; seen-key gating (yearly fixed key, monthly current-month key) | **Has it** — landed in commit `c7efb89` *during* this audit (ui.js:14447–14765). Small fork adaptations remain: `sec ?? playedSec` fallback, prefixed-id normalization in `riff-recap-play`, bundled `recap/riffrecap.html` fallback when remote fetch fails (ui.js:14589–14591) |
| audio.js:913 (+247 lines, forkHas 0.99) — `RECAP_LOG_KEY`, `computeRecapStats`, `recordRecapListeningEntry`, preset-name map | Upstream recap stats computed from `riff_recap_log` entries | **Has it** — same commit `c7efb89` (audio.js:929 `computeRecapStats`, `window.computeRecapStats` at 1120) |
| audio.js:1184/1238/1244 (`recapLoggedSec` in track-stats session, forkHas 0.0–0.33) | **Bugfix:** stats flush only logs the not-yet-logged seconds (`unloggedSec`) — prevents double-counting recap seconds on repeated flushes | **Partial/missing upstream lines** — fork recorder is its own `finalizeRecapSession` (audio.js:827, §8); the upstream `recapLoggedSec` fields/`getActivePresetLabel` reset are not present verbatim. At-risk area: fork rewrite of the same session code may reintroduce double-count or miss preset attribution. Main agent should diff fork `flushTrackStatsSession` against upstream 1244 |
| ui.js:16579/16600/16654/16662 (recap story iframe handlers, forkHas low) | Story `postMessage` play handling, mid-seek to `data.progress` | **Fork-adapted** (ui.js:14619–14702): fork keeps `bindRecapMidSeek` but adds prefixed-id normalization and `seekMiddle !== false` default-on — behavior differs from pure upstream when `seekMiddle` absent. Recap owner territory; flagged for re-verification against upstream 16654–16662 |

### 7.2 Non-recap bugfix hunks (v0.8.1 → v0.8.2)

Grouped by file/function. "Fork" = audit snapshot state.

**`modules/ui.js` (146 hunks total; feature blocks in §7.3):**
- 1215 ripple/marquee: cancel pending `_rpMarqueeRaf` before re-measuring right-panel title marquee. Fork: **has (0.83)**.
- 1701–1814 carousel drag: `updateRowFade` + `scheduleRowFade` (rAF + Resize/Mutation observers), `flushMouseMove` rAF-throttled drag with velocity from pending X. Fixes jank/stale fades. Fork: **missing** (stub, §1.2).
- 2392 & 17281: route search + quick-search through `getSearchApiPlatform()` (platform chips actually affect API). Fork: **missing** (hardcoded rifflibrary, §1.1 #6).
- 2512–2557 context-menu scroll host + chevron (feature-size but fixes menu overflow). Fork: **missing**.
- 2757/2763/2776/2782/2796 & 3171–3247: in-app + track context menus append into scroll host, update masks, clamp `posY`. Fork: **missing** (menus append to old host).
- 2976: context-menu "Go to album" uses `extractTrackAlbumInfo`. Fork: **missing**.
- 3112: `isValidTrackRow` guard — ignore stale/detached rows when opening track menu. Fork: **missing**.
- 3259 & library.js:6655: playbar track menu opens with `{row:null, index:queueIndex}` instead of stale row element. Fork: **missing** (forkHas 0.0).
- 3292–3342 playlist selection keys (`resolvePlaylistTrackIndex` occurrence-matching + `getRowSelectionKey`). Fixes bulk-select/remove hitting wrong duplicate after sort/filter. Fork: **missing** in ui.js and library.js.
- 3359–3518 bulk bar: `isUserPlaylist` guard for move-to-top, `btn-bulk-select-all` inline style sync, select-all via `getRowSelectionKey`, bulk-add-favorites dedupe via `isTrackFavorited`, favorites-view add animation (`animateAddFavoriteTrackRow` reversed), playlist remove-by-`pl_idx::` indices (removing wrong tracks after reorder). Fork: **missing/partial (0.0–0.42)**.
- 3691–3925 track rows: selection key from `_virtualTracks`, fav state via `isTrackFavorited` (normalized identity) in row + fav button. Fork: **missing**.
- 4008–4275 `renderTracks` virtualization rework (see §1.2): scroll-parent detection, stride measurement, slice scheduling with cleanup of old scroll/resize listeners, padding spacers, cascade suppression. Fixes scroll jumps, leaked listeners on re-render, wrong row offset after resize. Fork: **missing** (0.14–0.54).
- 4552–5013 `switchView` pipeline: rAF tokens + render-sig skip (favorites/history/queue), hero-gradient view class, settings-close when switching away (4597, forkHas 0.83), cached sidebar-nav coords + rAF nav-indicator update (4896–5013; fixes indicator misposition/lag). Fork: **partial (0.25–0.62)**.
- 6538: `prepareCpmImportPane()` + focus import URL on pane open. Fork: **missing**.
- 7951: icon-pack default changed to `solar` (`applyIconPack('solar')`). Fork: **partial (0.67)** — fork has its own icon-pack dropdown block (ui.js:6780+).
- 9574–10544 shortcuts-disabled guards in keydown/run/nsv handlers. Fork: **missing**.
- 10131/10330: `parseListenerCount` for fan counts (non-numeric Last.fm strings showed `NaN`). Fork: **missing** (artist.js also lacks it).
- 10837–10841 home compact playing state: `_lastHomeCompactTrackKey` + `CSS.escape` targeted updates. Fork: **partial (0.29)**.
- 12313–12399 shortcuts modal: disabled-toggle UI sync, translated labels (`trLabel`), combo-badge sizing, reset toast. Fork: **missing/partial**.
- 12479–12541 home order: `DEFAULT_HOME_ORDER` + explicit quick→chart→community→new→similar insertion. Fork: **partial (0.21)** (§1.2).
- 13857–14056 hero parallax rAF + sliding-pill batch flush (13924) + rAF no-anim removal. Fixes pill jump-on-open and layout thrash. Fork: **missing** (§3).
- 14100–14437 YTM popup block (§7.3) + `maybePromptYtmLikedSongsImport()` call + window-focus cookie sync (`lastYtFocusSyncAt`). Fork: **missing**.
- 14608–14647 chart retry ×3 with token guard + skeleton only when empty/force. Fork: **replaced** by `/api/hot` fallback (§1.2).
- 14794–14840 HD play-button targeted update (see §1.2), discovery arrows refresh on home insert (14840, forkHas 0.75). Fork: **partial**.
- 14973/14979/15273/15279: hide empty discovery sections (`sec.style.display`). Fork: **has (1.0)**.
- 15735: `renderSomethingNewShelf([])` empty-state render on cache miss. Fork: **partial (0.5)**.
- 15878: bind horizontal wheel/fades to home rows inside `setupSpHomeEnhancements`. Fork: **partial (0.25)**.
- 15917: TVK save button fav check via `isSameTrack` fallback. Fork: **missing**.
- 16914–17739 quick-search: `getQuickSearchState` lazy init, platform chips (17059), height animation bookkeeping (`_lastMeasuredHeight`, 17354–17533), badge sync calls, outside-click close preserving badge clicks (17734/17739). Fork: **missing/partial (0.0–0.6)**.

**`modules/audio.js` (29 hunks):**
- 120–145 HLS buffered events + initial `updateAudioBufferUI()` calls. Fork: **missing**.
- 305–388 buffered-ratio subsystem (74 lines). Fork: **missing** (§6).
- 413–437 Discord: local-track detection, `showSourceIcon` setting, `trackUrl`/`source`/`platform` payload fields. Fork: **rewritten payload** (§6) — upstream lines missing (0.0); do not copy blindly (Rust contract).
- 1821, 4009–4259: `updateAudioBufferUI()` on progress/canplay/timeupdate/seek; ratio→1 short-circuit (4058). Fork: **missing**.
- 2402–2464 `stopAndResetPlayback()` + calls at 4724 (queue remove current) — resets loadToken, clears src/state so removing the playing queue item actually stops. Fork: **partial (0.71)** — name absent in fork audio.js; fork UI calls `window.stopAndResetPlayback` defensively (ui.js:14549) but nothing defines it in audio.js/library.js either (grep: only that call site). **This is a live gap.**
- 4688–4739 queue-remap on removal: `removedCurrent` handling, index remap, source-row validity check. Fork: **missing/partial (0.0–0.33)** — fork queue removal goes through `queue-core.js` dedupe instead; verify current-track removal behavior end-to-end.

**`modules/library.js` (40 hunks):**
- 637–646 `getNormalizedFavTrackKey`/`isSameFavoriteTrack` (normalized fav identity). Fork: **missing**.
- 1186, 1444, 1570–1598, 2100: all fav checks routed through `isSameFavoriteTrack`. Fork: **missing**.
- 1395–1405 & 1516–1529: removing the currently-playing track from favorites stops playback (`stopAndResetPlayback`); same for playlist removal at 5508. Fork: **missing**.
- 1433/1551/5388: row-remove animation skipped when virtualized list > 60 (animating detached rows caused jumps). Fork: **partial (0.38)**.
- 1547: `syncTvkSaveButton()` after fav toggle. Fork: **missing**.
- 2444–2599 AIMP local mode grid (feature, §7.3) — but note `isAimpMode` read participates in `renderLocalFiles`; fork reads key in its own renderer.
- 2881–2892: strip Google `lh3/yt3` sizing params from playlist covers + `objectPosition='center'`. Fork: **partial (0.25)** — fork has its own cover-candidate chain; verify lh3 cleaning exists there.
- 4258–4458 manual-sort mode + selected-index resolvers (200 lines, feature/bugfix for edits in sorted view). Fork: **partial (0.4)**, resolvers missing.
- 4670–4709 playlist-sync merge: `cleanedRawTracks` filter, key-based merge, remote cover adoption. Fixes sync duplicating/corrupting tracks. Fork: **missing**.
- 5012: `clearTrackSelection()` on playlist switch. Fork: **missing**.
- 5148–5175 playlist sync button + `Promise.all` sync. Fork: **missing** (markup in fork index may exist from styles subagent; JS wiring absent).
- 5494–5508 `removedTrack` capture before splice (by index/id/object). Fork: **partial (0.17)**.
- 5885 account badge pill markup (owner/donator `<img>`). Fork styles may have it; JS-side `getAccountBadges` diverged (§6 utils).
- 5970–5987 edit-account-name button wiring. Fork: **missing/partial (0.29)**.
- 6769–6781 downloads: playlist subfolder name + download URL via `state.serverPort` (38472-hardcode bugfix — critical for Tauri fork where port ≠ 38472). Fork: **missing verbatim (0.0)** — check fork download URL port source; fork `state.serverPort` boot-seed (§6) may mask this, but upstream line itself absent.
- 8102–8216 supermix luminance decoration (feature: text contrast on generated Supermix art). Fork: **missing**.

**`modules/artist.js` (7 hunks):** 341/1969 `parseListenerCount` for fans/listeners display; 1163–1222 `parseListenerCount` impl + `window.formatCount` export; 1797–1887 `hydrateArtistTrackRowsFast` (fast artist track-row hydration); 2217 call site. Fork: **missing** (fork has its own `hydrateArtistTrackArt`, artist.js fork-only).

**`modules/lyrics.js` (23 hunks):** 72 ms→s conversion guard (fork kept v0.8.1 `refS < 600` variant — fork rewrite, §6); 123–231 karaoke timing model (fork rewrote, §6); 278/285 `allowWord !== 'line'` (fork changed to `=== 'word'`); 434–560 TVK Braccato loop guards (secondary-audio source, `isTvKaraokeOpen` checks, rAF cancel/dedupe — fork **mostly has (0.62–1.0)** plus letter-wave off); 811/827/1987 word-lines adoption guards (`isPrimaryWordProvider`, provider checks — race fixes; fork **missing/partial**); 2767/3007 RU/UK dictionary additions for Discord source-icon strings (forkHas 0.0); 4356 lyrics-mode normalization to `'word'` (fork partial 0.33); 4893 TVK marquee rAF (fork partial 0.71).

**`modules/theme.js` (15 hunks):** **all present in fork (forkHas 1.0)** — cover-bg texture baking (`bakeCoverBgTexture`, layer swap, `pendingCoverBgUrl`), `isCoverBgWindowHidden` + `visibilitychange` → `body.doc-hidden`, `syncBannersDependentVisibility` (cover-bg dependent banner rows), segmented-controls init calls (1441/1848 — calls exist, callee missing in ui.js, §1.1 #1). No fork gap except the missing callee.

**`modules/utils.js` (12 hunks):** 267 badge hard-reset (fork **removed**, 0.31); 456–497 toast size animation (fork **missing**); 1843 version fallback `0.8.2` (fork still `0.8.1`); 1931–2229 update-progress/changelog/SHA-toast wiring (**replaced** by fork updater, §6).

**`modules/visualizer.js` (11 hunks):** 66 canvas-size guard (fork missing that line, 0.0); 75/85 style reset + `setTransform(dpr…)` (**present**); 245–252 `window.onAudioBufferUpdated` + `scrubBuffered` (fork **missing**, 0.45); 559–630 render-loop visibility/buffered checks (**partial**); 1190/1272/1441 buffered-range drawing in scrubber + TVK progress canvases (**partial 0.27–0.69**, inert without audio-side ratio).

**`modules/import.js` (33 hunks):** 100–292 import spinner toast (`IMPORT_SPINNER_SVG`, `setImportToastText`) + chunked processing (`stepSize`/`stepDelay` — fixes UI freeze/hung import on large playlists) (fork **partial/missing**); 632–1107 target-picker dropdowns for Spotify/Apple + detected-platform badge (`updateDetectedPlatformBadge`, `DETECTED_PLATFORM_META` at 1950, +299 lines) (fork **missing**, 0.1–0.5); 1493 favorites-target dedupe via canonical ids (**has 0.9**); 1790–2349 CPM segmented slider (`syncCpmTabSlider`) + link-import rewrite (fork **partial 0.14–0.25**); 2550–2565 progress toast + fav dedupe (**missing**); 2683 `appVer = '0.8.2'` (fork missing).

**`track-sort.js` (10 hunks):** multi-drag selection (135–475: `getSelectedIndices`/`onBulkReorder` opts, `isMultiDrag`/`multiSelectedIndices`, ctrl-click guard at 335, drag badge cleanup at 419, multi-drop reorder at 435 forkHas 0.79). Fork: **mostly missing** — drag-reorder of multiple selected playlist tracks unavailable; note fork `ui.js` bulk-move-top also missing (§1.1 #11), consistent story.

**`index.html` (40 hunks):** all read forkHas=1.0 at snapshot (markup largely Angebots-parity already; other subagent owns remaining diff). Notable v0.8.2 markup additions the JS audit depends on: `#search-shortcut-badge` (545) + `#quick-search-shortcut-badge` (5253), `#setting-local-view-mode-row` (1387), `#setting-show-scrollbars-row` (1497), `#card-discord-source-icon` (2692), `#apple-storage-card` (2813), `#setting-ytm-liked-import` (3059), `update-progress-wrap` (4816), shortcut-toggle row (4594), version strings `0.8.2` (3398/3435 — fork index working tree may already match; utils.js fallbacks do not).

### 7.3 v0.8.2 feature hunks (not bugfixes — for completeness)

- Recap integrated UI + stats (§7.1) — now in fork via `c7efb89`.
- Settings segmented/stepper controls (ui.js:387, +492) — missing in fork.
- Show-scrollbars setting + dropdown elevation (968, +87) — missing.
- Mini capsule player interactions + accent (9145, +130; 9285 +14 mini-window state; 9332 auto-mini-minimize) — missing.
- Apple storage bar (11520, +152) — missing.
- YTM liked-songs popup (14100, +289) — missing.
- AIMP local-files mode (library.js 2444–2599) — JS missing in fork library.js.
- Search platform chips (ui.js 12775–12866, 17059) — missing.
- Import target pickers + platform badges (import.js 632–2349) — missing.
- Manual playlist sort mode (library.js 4258, +200) — partial.
- Supermix luminance (library.js 8102, +99) — missing.
- Buffered-progress subsystem (audio 305–388, visualizer, ui mini) — missing.
- Track-sort multi-drag — missing.
- Cover-bg texture baking + banners sync (theme.js) — **present**.
- Styles.css: 35,213-line churn v0.8.1→v0.8.2 (new classes for all above features) — styles subagent territory; fork styles.css currently diverges massively (27,181 vs 29,861 lines at last count, working tree in-flight).

**Risk summary for §7:** the fork-local rewrites most likely to have *lost* an upstream v0.8.2 bugfix are: (1) audio.js recorder/session flush vs `recapLoggedSec` double-count fix; (2) audio.js queue-removal (`stopAndResetPlayback` undefined anywhere in fork — `ui.js:14549` calls it defensively, audio/library never define it); (3) lyrics.js karaoke timing + `allowWord` gating; (4) ui.js `renderTracks`/`switchView` rewrites vs virtualization + rAF-skip fixes; (5) library.js download URL port (6781) and playlist-sync merge (4670). Verbatim v0.8.2 copies from the recap/ui subagents cover recap + settings/marketplace/theme hunks, but **not** the ui.js blocks in §1.1, audio buffered/stop fixes, library fav/sync fixes, artist/import/track-sort hunks — those files were outside their stated scope.

---

## 8. Fork features / rewrites / optimizations TO PRESERVE

Goal: upstream v0.8.2 UI/features/bugfixes **plus** everything below intact. "At-risk" = a verbatim upstream file copy would clobber it.

| # | Fork feature | Status at snapshot (file:line) | Clobber risk |
|---|---|---|---|
| 1 | **Rust/Tauri backend + electronAPI bridge** — `src-tauri/` (server.rs, discovery.rs, commands.rs, library.rs, ytm.rs, soundcloud.rs, lyrics.rs, taste.rs, tools.rs…); renderer bridge `window.electronAPI` defined in `electron-shim.js:76` over Tauri `invoke()` (electron-shim.js:7, 98+); boot port injection `window.__RIFF_BOOT__.port` consumed in `state.js` (~175) and ui.js chart/search fetches | **Present** | **High if `index.html` copied verbatim**: upstream script list has no `electron-shim.js`, no `__RIFF_BOOT__` boot script, and loads `modules/storage-shim.js` differently. Bridge must be re-added on top of any upstream index.html. Also `state.serverPort` seeding would be lost by verbatim state.js |
| 2 | **Discord RPC rewrite (Rust)** — `src-tauri/src/discord_rpc.rs` (IPC pipe/Unix socket, opcode framing, reader/writer threads, 250 ms writer tick, 15 s rescan); git history `f31f2a5` "discord presence transport…", `4a20571` "Sized bound on Transport trait, clone Arc in connect loop". Renderer payload fork-shaped (`paused`, thumb candidates) in `audio.js` (~306–340) | **Present** | **High for `audio.js`**: verbatim upstream audio.js sends `showSourceIcon`/`source`/`trackUrl` and drops `paused` — mismatch with Rust `discord_rpc_update` (commands.rs:494). Merge payloads, keep Rust side |
| 3 | **Queue vibe fix** — `/api/vibe` with `mode:'radio'` + `anchor: current` (audio.js:2598–2610, comment 2605–2609), `_autoplayAnchorSeeds` (audio.js:1852/1913/2566–2578); `queue-core.js` `TAG_TRIGGERS`/`vibeTags` (22/243), `stableOrder` (434–436, 532), `genreGate`/`hardGenreGate` (437–439, 504) | **Present** | **High for `audio.js` + `index.html`**: upstream audio.js has no radio-anchor vibe call and upstream index doesn't load queue-core.js. Verbatim copy kills vibe/radio queue quality fix |
| 4 | **RAM prefetch caps** — `RAM_PREFETCH_MAX_TRACKS = 1`, `RAM_PREFETCH_MAX_BYTES = 12MB`, `RAM_PREFETCH_SINGLE_CAP = 10MB` (audio.js:1259–1261), eviction loop (1310–1311), caps enforced at 1401/1413/1425 | **Present** | **Medium**: upstream audio.js prefetch constants/logic differ; verbatim copy reintroduces unbounded/multi-track prefetch RAM use |
| 5 | **Recap recorder + backfill** — `finalizeRecapSession(endedNaturally)` (audio.js:827, exported 868, called 1193/1381/1648) writing fork log entries; `getRecapLogEntries` (ui.js:5242); `recap-backfill.js` with `FLAG_KEY = 'riff_recap_backfill_v1'` (recap-backfill.js:23); `riff-wiring.js` clears upstream seen-keys after backfill (41–67) so upstream invite can show | **Present** | **High**: upstream `recordRecapListeningEntry` (now in fork audio.js via `c7efb89`) uses upstream entry shape; fork recorder/backfill use fork shape (`sec`/`playedSec` fallback already added upstream-side in ui.js). Verbatim audio.js would orphan backfill + streak history provider (`riff-wiring.js:12–23` reads fork log). Keep recorder, keep backfill, keep `riff_recap_log` in `EXCLUDED_PERSONAL_KEYS` (utils.js fork addition) |
| 6 | **Streak** — `streak-core.js` (280 lines), `streak-ui.js` (580 lines, bar build 87–175, mount 226–250), `streak-ui.css`, mounted from `riff-wiring.js:151–161` with `onRecap` → upstream story; slot `<div data-streak-slot>` at index.html:855 | **Present** (see §4 #1) | **High for `index.html`**: verbatim upstream index has no slot and loads no streak scripts; streak silently vanishes (streak-ui.js:234 warns). User now demands exact upstream UI — flag only, main agent decides |
| 7 | **Search caps (Rust)** — hybrid search SoundCloud branch capped at 8 s via `tokio::time::timeout(Duration::from_secs(8), …)` (server.rs:1105, log at 1108; commit `b470d2d`); recap gate 10→3 plays in same commit; discovery/server timeouts (server.rs:359, 474–475, 520–521) | **Present** | **None from renderer copies** (Rust untouched by UI subagents). At-risk only if someone copies upstream server code — upstream is Electron/Node, not applicable |
| 8 | **Windows-only updater** — fork `updater.js` (594 lines, `window.riffUpdater` at 583) + Rust `install_update_if_newer` (commands.rs:305–415) hard-gated: non-Windows returns Err "in-app updates are only supported on Windows…" (commands.rs:311), `.exe`+`.cmd` install script, sha256 verify (382–391); stub commands for other platforms (commands.rs:695–704) | **Present** | **High for `utils.js`/`index.html`**: upstream utils.js OTA wiring (§6) + upstream index OTA modal would replace fork updater flow; fork `btnUpdateNow` handler (utils.js fork ~2174) deliberately routes to `installUpdateNow`/`updateAction` bridge. Keep fork updater + bridge |
| 9 | **macOS runner-label CI fix** — commit `1bb1002`: `.github/workflows/release-multiplatform.yml:56` `macos-latest`, `:63` `macos-15-intel` (retired `macos-13`/`macos-14` removed) | **Present** | **None** (not touched by renderer work; do not regenerate workflow from upstream Electron CI) |
| 10 | **Fork cover-candidate chain** — `getTrackThumbCandidates`/`attachCoverCandidates`/`advanceCoverImg`/`coverImgError` (library.js:2728–2908, artist.js:491+) with multi-URL fallback on `<img>` error; ui.js `bindPlaybarCover` (ui.js:665–676) depends on it | **Present** | **High for `library.js`/`ui.js`/`artist.js`**: verbatim upstream copies use single-URL covers (`getTrackThumbUrl`/`getAlbumCoverCandidates` upstream-style) and drop the error-fallback chain — broken/placeholder covers return on dead thumbnail URLs |
| 11 | **Normalize watcher rewrite** — start/stop/sync watcher with `document.hidden` guard (audio.js:568–592), driven from utils.js toggle handlers | **Present** | **Medium**: upstream setInterval-always-on version would waste cycles when normalize off / tab hidden |
| 12 | **Playlist boot-merge** — `loadPlaylistsWithBootMerge` (ui.js:267) unions localStorage + boot `storage.json` snapshots by id/track-count | **Present** | **Medium**: verbatim ui.js loses the merge; WebView profile resets could resurrect empty playlist lists |
| 13 | **Fork defaults/migration** — `defaults.json` flips (§6) + `riff_upstream_ui_v1` migration (utils.js fork ~682) | **Present** | **Decision needed**: "exact upstream UI" conflicts with fork defaults (`riff_sidebar_width 288`, `riff_ui_alpha 100`, `riff_repeat 0`, cover-bg off). Flagged, not decided |
| 14 | **Lyrics timing/translation rewrite** — karaoke timing model, Braccato letter-wave off, TVK translation injection + picker (§6) | **Present** | **High for `lyrics.js`** (see §7 risk #3) |
| 15 | **Mobile UI + scrubber/next-track/search-text helpers** — `mobile.css`, `scrubber.js`, `next-track.js`, `search-text.js` (§4 #7–8) | **Present** | **Medium for `index.html`**: verbatim copy drops script tags/globals |

---

## Appendix — audit artifacts & method

- Upstream extraction: `git show v0.8.2:<path>` → `%TEMP%\riff-up-v082\` (Python binary-safe), diffed with `git diff --no-index`.
- Function inventory: regex extraction of `function`/`var|const|let … =`/arrow definitions per file, both sides; UP-only names re-searched across the whole fork renderer.
- v0.8.1→v0.8.2: 366 hunks parsed from `git diff -U1 v0.8.1 v0.8.2`; forkHas = share of added lines present verbatim (stripped) in fork file.
- Similarity: `difflib.SequenceMatcher` on extracted function bodies (marketplace/settings/theme-cards = 1.000; `renderTracks` = 0.569; `switchView` = 0.371).
- This audit made **no code edits**; only this file was created. No tag/release/push.
