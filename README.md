# Memor

## Quick setup on Windows

1. On GitHub, click **Code → Download ZIP** and extract it. In the extracted folder, double-click [`build_memor_tauri.bat`](./build_memor_tauri.bat). When it finishes, open **Downloads → Memor.exe**.
2. In Memor, open **Extension** and click **Prepare Extension Files**, then **Copy Path**. Next to Chrome, Edge, or Opera, click **Open Extensions**.
3. In the browser, turn on **Developer mode**, click **Load unpacked**, and paste the copied folder path into the folder picker. Select that folder.
4. Open **Memor Sight** from the browser’s Extensions menu. If it shows **Unpaired**, copy the pairing secret from Memor’s **Extension** page, paste it into the popup, and click **Save & Pair**. The popup should show **Connected**.
5. Refresh any social tabs you already had open. Try saving or liking a post and check **Activity** in Memor. To bring in older activity, open Memor Sight on the site and choose a history scan.

After an update, open the new `Memor.exe`. In the Memor Sight popup, click **Open Memor Sight extension page**, click **Reload** on the browser’s extension page, then refresh the social tabs. For an older popup without the shortcut, use **Extension → Open Extensions** in Memor.

Memor keeps your activity in a local database. Memor Sight queues it while the desktop app is closed.

## Key Features

- **100% Local-First**: No cloud servers, no paid API tiers, no telemetry, and no stored account credentials.
- **Persistent Memor Sight Queue**: Captures confirmed DOM state transitions and writes every event into extension IndexedDB before attempting synchronization. Queued events survive service-worker sleep, browser restarts, and closed desktop sessions, deleting only after SQLite transaction acknowledgment.
- **Historical Archive Importer**: Parses downloaded X account archive `.zip` files and `data/like.js`, `data/following.js`, and bookmark JSON/JS exports, deduplicating against SQLite and preserving unknown action timestamps as `null`.
- **Authenticated Localhost Bridge**: Binds strictly to `127.0.0.1` with a random per-installation `X-XAL-Secret` token and extension-origin validation, supporting live port rebinding from Settings.
- **Browser Detection & Guided Setup**: Prioritizes Opera GX alongside Opera (distinguishing executable paths), Chrome, and Edge, with extensible Firefox detection, staging bundled **Memor Sight** extension files locally.
- **Extensible Multi-Platform Architecture**: Designed around platform adapters (`platform` SQLite column + automatic migration, `src/lib/platforms/registry.ts`, and `PLATFORM_OBSERVERS` inside `extension/content/xObserver.js`) so additional social networks can be plugged in alongside X.
- **Portable Windows Builder**: Self-contained `build_memor_tauri.bat` compiles `Memor.exe` from any folder.

## GitHub and Reddit

- On GitHub, keep Memor Sight enabled to capture confirmed star, unstar, watch, and unwatch changes. In the popup, **Scan my GitHub stars** opens your signed-in Stars list in the current tab and follows its pages without opening individual repositories.
- On Reddit, Memor Sight captures confirmed saves and removals, upvotes and downvotes and their removals, and newly posted comments it can verify as yours.
- Start Catch-Up from any signed-in X or Reddit tab with **Scan my X history** or **Scan my Reddit history**. Memor Sight opens a background tab and reads X Likes, Bookmarks, and Following or Reddit Saved, Upvoted, Downvoted, and Comments. You can switch tabs while it runs. Use the same button to resume after closing the scan tab. An interrupted scan can also reopen at browser startup. Paginated history resumes from its saved page. Infinite feeds reload earlier items to reach the checkpoint without saving them twice.
- Catch-Up adds visible activity. It cannot infer when a star, save, or vote was removed on another device.
- From a signed-in Instagram, Pinterest, or IMDb tab, use the platform's Catch-Up button in Memor Sight. The scanner reads account history exposed in the browser and visits discovered collections, boards, sections, and lists. Individual views that the site does not expose stay marked unfinished in the popup.

## Discord

- Open a Discord channel, DM, or Friends page, choose a scope in Memor Sight, and click **Scan Open Page**. The scan covers records Discord has already loaded in that tab. For older messages, import your Discord Data Package ZIP.
- Choose a channel, DM, or server in the scope picker, then click **Search my history**. Memor Sight verifies your signed-in Discord user ID, pages through Discord’s search, and queues each batch as it goes. Use **Pause** or **Resume** in the popup. If search stalls, it can scroll back in the open channel. A server-wide scan remains incomplete if only its open channel could be scrolled.
- In Activity, select authored Discord message records to edit or delete them on Discord. Memor reuses an open Discord tab, checks account ownership and selected text, and preserves the original message, revisions, and confirmed deletion in the timeline. **Delete locally** removes the selected Memor records. Automatic edits use the browser debugger permission to submit the focused Discord editor, then detach.
- Restoration runs one platform at a time. Choose the platform, verify its signed-in account, and turn on **Show browser tab** to watch the run. Discord uses stored usernames to send friend requests.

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
