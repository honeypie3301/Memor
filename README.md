# Memor

**Windows desktop app.** In File Explorer, double-click [`build_memor_tauri.bat`](./build_memor_tauri.bat) to build the app. When the build finishes, open `Memor.exe` from your **Downloads** folder.

Local-first social activity archiver for Windows paired with the **Memor Sight** Manifest V3 browser extension. Automatically records likes, unlikes, bookmarks, removed bookmarks, follows, and unfollows into a local SQLite database, and imports historical account archives.

## Key Features

- **100% Local-First**: No cloud servers, no paid API tiers, no telemetry, and no stored account credentials.
- **Persistent Memor Sight Queue**: Captures confirmed DOM state transitions and writes every event into extension IndexedDB before attempting synchronization. Queued events survive service-worker sleep, browser restarts, and closed desktop sessions, deleting only after SQLite transaction acknowledgment.
- **Historical Archive Importer**: Parses downloaded X account archive `.zip` files and `data/like.js`, `data/following.js`, and bookmark JSON/JS exports, deduplicating against SQLite and preserving unknown action timestamps as `null`.
- **Authenticated Localhost Bridge**: Binds strictly to `127.0.0.1` with a random per-installation `X-XAL-Secret` token and extension-origin validation, supporting live port rebinding from Settings.
- **Browser Detection & Guided Setup**: Prioritizes Opera GX alongside Opera (distinguishing executable paths), Chrome, and Edge, with extensible Firefox detection, staging bundled **Memor Sight** extension files locally.
- **Extensible Multi-Platform Architecture**: Designed around platform adapters (`platform` SQLite column + automatic migration, `src/lib/platforms/registry.ts`, and `PLATFORM_OBSERVERS` inside `extension/content/xObserver.js`) so additional social networks can be plugged in alongside X.
- **Portable Windows Builder**: Self-contained `build_memor_tauri.bat` compiles `Memor.exe` from any folder.

## Adding Another Social Platform

1. **Frontend & Archive Adapter**: Register a `RegisteredSocialPlatform` via `registerSocialPlatform(...)` in `src/lib/platforms/registry.ts` with host patterns, supported events, and an optional `archiveParser`. Filters (`ActivityFilter.platform`), badges, and CSV/JSON exports automatically include newly registered platforms.
2. **Memor Sight Content Observer**: Add an adapter entry to `PLATFORM_OBSERVERS` in `extension/content/xObserver.js` and declare matching host URLs in `extension/manifest.json` (`host_permissions` and `content_scripts.matches`).
3. **Desktop Storage**: SQLite `activities.platform` and Rust `ActivityEvent.platform` accept any normalized platform identifier without requiring schema changes.

## Architecture

- `src/`: Shared React 19 + TypeScript + Vite + Tailwind CSS v4 interface (`#/` landing page on web, `#/app` workspace on desktop and web preview).
- `extension/`: **Memor Sight** Manifest V3 browser extension (`content/xObserver.js`, `storage/queue.js`, `background/serviceWorker.js`, `popup/popup.html`).
- `src-tauri/`: Tauri v2 + Rust backend (`db.rs`, `bridge.rs`, `browsers.rs`, `main.rs`) outputting `Memor.exe` with SQLite WAL storage, ZIP importer, and Windows work-area/memory discipline.
- `scripts/`: `generate_icons.py` (pixel-snapped `'M'` `.ico` and extension PNGs) and `sync_launcher_tauri.py` (generates and verifies `build_memor_tauri.bat`).

## Development Commands

```bash
npm install
npm run dev
npm run lint
npm run build
```

Run pure logic unit tests:

```bash
npx --yes tsx --test src/lib/archiveParser.test.ts src/lib/activityStore.test.ts src/lib/platforms/registry.test.ts extension/content/observerLogic.test.mjs extension/content/xObserver.test.mjs extension/background/syncLogic.test.mjs
```

Regenerate icons and portable Windows builder:

```bash
python3 scripts/generate_icons.py
python3 scripts/sync_launcher_tauri.py --check
```

## Known Limitations

- Chromium and Opera security policies block silent automatic loading of unpacked extensions; Developer mode + Load unpacked must be confirmed in the browser once.
- Official X archives (`like.js`, `following.js`) do not contain the date an item was liked or followed, so imported archive records preserve `activity_at` as `null`.
- Live platform DOM updates can alter button attributes; inspect the Diagnostics section in the Extension view if capture counts stop updating.
