# App Template

---

## 1. Visual Design System (1:1 Monochrome Sharp Theme)

### Core Principles
1. **Strict Zero Border Radius Everywhere**: Global CSS reset applies `border-radius: 0px` to `*, *::before, *::after`. No rounded buttons, cards, badges, inputs, menus, checkboxes, scrollbars, or images.
2. **No Native `select`, `input[type="checkbox"]`, or Browser Right-Click Menu**:
   - All checkboxes use `SharpCheckbox` (`role="checkbox"`).
   - All dropdowns use `SharpSelect` (`aria-haspopup="listbox"` + `role="listbox"`).
   - Native browser context menu is globally suppressed (`document.addEventListener('contextmenu', e => e.preventDefault())`) and replaced by the sharp monochrome `ContextMenu` (`role="menu"`).
3. **Pure Pitch-Black Monochrome Chrome**:
   - App chrome uses `#000000` (`bg-black`), `#0a0a0a`, `#121212`, `#ffffff`, and Tailwind `neutral-*` shades only.
   - Chromatic tints (`blue-*`, `emerald-*`, `amber-*`) are restricted strictly to optional light/document accent surfaces (`tone="paper"`), never app chrome.
   - No gradients (except the faint fixed ruled background `.bg-quota-pattern`), no pills, no decorative pulsing dots, and no drop shadows on controls (only the floating `ContextMenu` uses `shadow-[0_12px_32px_rgba(0,0,0,0.85)]` and an optional light sheet uses a `1px` perimeter ring `shadow-[0_0_0_1px_rgba(255,255,255,0.08)]`).

### Font Loading & Stacks
```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
  href="https://fonts.googleapis.com/css2?family=Geist+Mono:wght@400;500&family=Geist:wght@400;500;600&display=swap"
  rel="stylesheet"
/>
```
- **Sans (`--font-sans`, body default)**: `"Geist", ui-sans-serif, system-ui, -apple-system, sans-serif` (body rendered with Tailwind `antialiased`).
- **Monospace (`--font-mono`, `.font-mono`)**: `"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`.
- **Editorial Serif (`.font-editorial`)**: `"Times New Roman", Times, Georgia, serif`.

### Type Scale by UI Role

| Role | Font | Size | Weight | Leading / Tracking | Alignment & Wrapping | Color |
|---|---|---|---|---|---|---|
| Display / Hero Wordmark `<h1>` | `.font-editorial` | `clamp(3.75rem, 11vw, 8.5rem)` | `400` (`font-normal`) | `leading-none`, `tracking-[-0.03em]` | `text-center` | `text-white` |
| Hero CTA Button | Sans | `14px` (`text-sm`) | `400` | `tracking-[0.14em] uppercase` | Centered (`flex items-center justify-center`), `whitespace-nowrap` | `text-white` (hover `text-black`) |
| Brand Wordmark (compact) | `.font-editorial` | `24px` (`text-2xl`) | `400` (`font-normal`) | `leading-none` | Left-aligned, `whitespace-nowrap` | `text-white` (hover `text-neutral-300`) |
| Empty-State Heading | `.font-editorial` | `30px` (`text-3xl`) / `36px` (`sm:text-4xl`) | `400` (`font-normal`) | `tracking-[-0.02em]` | `text-center` | `text-white` |
| Empty-State Body Copy | Sans + inline Mono tokens | `12px` (`text-xs`) / `14px` (`sm:text-sm`) | `400` | `leading-relaxed` | `text-center` | `text-neutral-400` (`text-neutral-200` on code tokens) |
| Toolbar Buttons & Bordered Checkboxes | Sans | `12px` (`text-xs`) | `400` (`font-medium` on primary) | Default | Centered inline (`flex items-center gap-1.5`), `whitespace-nowrap` | `text-neutral-200` (`text-black` on primary) |
| Sub-links / Compact Nav / Toggle Labels | Sans | `11px` (`text-[11px]`) | `400` (`500` active toggle) | Default | `whitespace-nowrap` | `text-neutral-400` (hover `text-white`; active inverted `text-black`) |
| Input Text | Sans | `12px` (`text-xs`) | `400` | Default | Left-aligned | `text-white`, `placeholder:text-neutral-600` |
| Mono Input / Suffix / `SharpSelect` | Mono | `11px` (`text-[11px]`) | `400` (`font-medium` on selected option) | Default | `truncate` / `whitespace-nowrap` | Trigger `text-neutral-200`; Option selected `text-black`, active `text-white`, idle `text-neutral-300` |
| List Row Title | Sans | `12.5px` (`text-[12.5px]`) | `500` (`font-medium`) | `leading-snug` | `text-left`, `line-clamp-2` | `text-white` active / `text-neutral-300` idle |
| List Row Numeric Meta | Mono | `11px` (`text-[11px]`) | `400` | `tabular-nums` | Right-aligned, `shrink-0` | `text-neutral-500` |
| List Row Secondary Meta / Path / Timestamp | Mono | `10.5px` (`text-[10.5px]`) | `400` | `tabular-nums` (numbers) | Left `truncate` + Right `shrink-0` | `text-neutral-500` |
| Uppercase Micro Tag / Shortcut Hint | Mono | `10px` (`text-[10px]`) | `400` | `uppercase tracking-[0.08em]` (tags) | `shrink-0` | `text-neutral-400` (tags), `text-neutral-500` (hints) |
| Captions / Status Strip / Meta Bars | Mono or Sans | `11px`–`12px` | `400` | `tracking-wide` (caption) | `truncate` | `text-neutral-500` (`text-neutral-200` transient notice) |
| Context Menu Item | Sans | `12px` (`text-xs`) | `400` | Default | `text-left truncate` | See Context Menu section |

### Color Palette & Surfaces

#### Dark UI Tokens
- **Canvas Ground**: `#000000` (`bg-black`)
- **Secondary Pane Backing**: `#0a0a0a` (`bg-[#0a0a0a]`)
- **Elevated Backdrop**: `#121212` (`bg-[#121212]`)
- **Elevated Dark Surfaces**:
  - `bg-neutral-950`: inactive row hover, dark card header, dark code block, dark blockquote, dark table header
  - `bg-neutral-900`: active/selected list row, highlighted `SharpSelect` option, dark inline `<code>`
  - `bg-black/85`: full-frame overlay backing
- **Text Hierarchy**:
  - `#ffffff` (`text-white`): primary headings, active items, focus outlines, selection bg
  - `text-neutral-100`: dark inline code text, minor headings
  - `text-neutral-200`: secondary button text, dark body prose, dark table cells, context menu default item text
  - `text-neutral-300`: inactive list row text, `SharpSelect` idle option, subtle link default
  - `text-neutral-400`: secondary links, micro tags, inactive segmented toggle, muted labels
  - `text-neutral-500`: status text, metadata counts, timestamps, icons, shortcut hints
  - `text-neutral-600`: input placeholders, disabled context menu item text
  - `text-neutral-700`: disabled context menu shortcut hint, subtle `/` separator
- **Border Steps**:
  - `border-neutral-900`: subtle `divide-y` list hairlines
  - `border-neutral-800`: structural dividers, buttons, inputs, dark cards, code/quote/table borders, menu separators (`bg-neutral-800`)
  - `border-neutral-700`: hero CTAs, `SharpSelect` dropdown panel, `ContextMenu` perimeter, compact inverted buttons
  - `border-neutral-600`: unchecked `SharpCheckbox` box
  - `border-neutral-500`: hover/focus-within border on secondary controls and inputs
  - `border-white`: open `SharpSelect` trigger, checked `SharpCheckbox`, primary button, active drag/drop frame
- **Selection, Focus & Inputs**:
  - `::selection`: `background-color: #ffffff; color: #000000;`
  - `button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible`: `outline: 1px solid #ffffff; outline-offset: 2px;`
  - Always set `spellCheck={false}` on non-prose inputs (paths, URLs, API keys, IDs, filters).
  - Always wrap dropdown trigger buttons inside `flex items-center` containers so they align pixel-for-pixel with sibling buttons in headers/toolbars.

#### Optional Light / Accent Tokens (`tone="paper"` only)
- Surface: `bg-white text-neutral-950 border border-neutral-300 shadow-[0_0_0_1px_rgba(255,255,255,0.08)]`
- Semantic tint pairs:
  - Blue: `bg-blue-50/80` (`#eff6ff`), `border-blue-200` (`#bfdbfe`), text `text-blue-700` (`#1d4ed8`)
  - Emerald: `bg-emerald-50/80` (`#ecfdf5`), `border-emerald-200` (`#a7f3d0`), text `text-emerald-700` (`#047857`)
  - Amber: `font-mono text-amber-800`
- Light dividers/fills: `border-neutral-300` (outer), `border-neutral-200` (inner), `bg-neutral-50`, `bg-neutral-50/70` (zebra rows), `bg-neutral-100` (inline code / table `<thead>`).

### Global Patterns, Scrollbars & Motion
- **Ruled Grid Pattern (`.bg-quota-pattern`)**:
  - Horizontal lines every `28px` at `rgba(255, 255, 255, 0.048)` (`1px`)
  - Vertical lines every `180px` at `rgba(255, 255, 255, 0.024)` (`1px`)
  - Elliptical radial mask: `radial-gradient(ellipse 78% 72% at 50% 50%, rgba(0, 0, 0, 0.95) 0%, rgba(0, 0, 0, 0.45) 62%, transparent 100%)`
- **Entrance Motion**:
  - `@keyframes fadeInRise`: `from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); }`
  - `.animate-title-in`: `fadeInRise 420ms cubic-bezier(0.16, 1, 0.3, 1) both`
  - `.animate-cta-in`: `fadeInRise 380ms cubic-bezier(0.16, 1, 0.3, 1) 110ms both`
  - Disabled inside `@media (prefers-reduced-motion: reduce)`.
  - Hover transitions use `transition-colors` (`duration-150` on hero CTAs); `SharpSelect` chevron uses `transition-transform duration-150`.
- **Custom Scrollbars**:
  - Global: `scrollbar-width: thin; scrollbar-color: #262626 #000000;` (WebKit `6px`, track `#000000`, thumb `#262626`, hover `#404040`).
  - Light surface scroller (`.paper-scrollbar`): `scrollbar-color: #c8c8c8 #0a0a0a;` (WebKit track `#0a0a0a`, thumb `#333333`).
- **Rendering Performance Helpers**:
  - `.cv-card`: `content-visibility: auto; contain-intrinsic-size: auto 120px;`
  - `.cv-row`: `content-visibility: auto; contain-intrinsic-size: auto 66px;`

### Right-Click Context Menu Theme
- Suppress native browser context menu globally and render a sharp monochrome `ContextMenu` at cursor coordinates, clamped inside the viewport (`margin = 8px`, flipping left/up if overflowing).
- Container: `fixed left-[var(--menu-x)] top-[var(--menu-y)] z-50 min-w-[220px] max-w-[280px] border border-neutral-700 bg-black py-1 shadow-[0_12px_32px_rgba(0,0,0,0.85)] focus:outline-none select-none`
- Separator: `<div role="separator" className="my-1 h-px bg-neutral-800" />`
- Menu item (`<button role="menuitem">`): `w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-4 transition-colors`, fixed `w-3 shrink-0` left gutter for `Check` (`w-3 h-3`, `strokeWidth={2.5}`), optional right `font-mono text-[10px]` shortcut hint.
  - Disabled: `text-neutral-600 cursor-not-allowed` (hint `text-neutral-700`)
  - Active/highlighted: `bg-white text-black cursor-pointer` (hint `text-neutral-700`)
  - Default/hover: `bg-black text-neutral-200 hover:bg-white hover:text-black cursor-pointer` (hint `text-neutral-500`)
- Keyboard navigation: `ArrowDown`/`ArrowUp` wrap, `Home`/`End`, `Enter`/`Space`, `Escape` / outside click / blur / resize / scroll dismiss.

### Interactive Control Primitives
- **`SharpCheckbox`**: `<button type="button" role="checkbox" aria-checked={checked}>` (`stopPropagation()`), `w-3.5 h-3.5 shrink-0 border flex items-center justify-center` — checked `border-white bg-white text-black` with `Check` (`w-2.5 h-2.5`, `strokeWidth={3}`), unchecked `border-neutral-600 bg-black text-transparent hover:border-neutral-300`.
- **`SharpSelect`**: trigger `h-7` (`sm`) or `h-8` (`md`), `px-2.5 border bg-black font-mono text-[11px] text-neutral-200 flex items-center justify-between gap-2 whitespace-nowrap cursor-pointer`, closed `border-neutral-800 hover:border-neutral-500 hover:text-white`, open `border-white text-white`, trailing `ChevronDown` (`w-3 h-3`, `strokeWidth={1.7}`, rotates `180deg`). Listbox: `absolute z-50 min-w-full w-max border border-neutral-700 bg-black py-0.5`; selected option `bg-white text-black font-medium` + `Check`.
- **Buttons**:
  - Primary toolbar: `h-8 px-3 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-40 cursor-pointer`
  - Primary emphasis: `h-9 px-4 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 cursor-pointer`
  - Secondary toolbar: `h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer`
  - Hero CTA: `min-h-[44px] px-7 border border-neutral-700 bg-black text-white text-sm tracking-[0.14em] uppercase transition-colors duration-150 hover:bg-white hover:text-black hover:border-white whitespace-nowrap shrink-0 cursor-pointer`
  - Compact inverted: `border border-neutral-700 bg-black text-white hover:bg-white hover:text-black transition-colors cursor-pointer`
  - Segmented toggle: wrapper `flex border border-neutral-800`, inner `h-7 px-2.5 text-[11px]` separated by `border-l border-neutral-800` (active `bg-white text-black font-medium`, inactive `bg-black text-neutral-400 hover:text-white`).
- **Inputs**:
  - Search input: `w-full h-8 pl-8 pr-2.5 border border-neutral-800 bg-black text-xs text-white placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none` with leading `Search` icon (`w-3.5 h-3.5`, `strokeWidth={1.6}`).
  - Composite input (with static suffix): outer `flex items-center border border-neutral-800 bg-black focus-within:border-neutral-500 overflow-hidden`, inner `h-7 px-2 flex-1 bg-transparent text-[11px] font-mono text-white focus:outline-none`, right suffix `font-mono text-[11px] text-neutral-500 shrink-0 select-none`.
- **List Rows & Dark Cards**:
  - List row: `border-b border-neutral-900 px-3 py-2.5 transition-colors`; active `bg-neutral-900 text-white`, inactive `bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white`.
  - Dark card: `border border-neutral-800 bg-black` with header `border-b border-neutral-800 bg-neutral-950`.
  - Dark inline code: `font-mono text-[0.875em] px-1 py-0.5 border bg-neutral-900 text-neutral-100 border-neutral-800 [overflow-wrap:anywhere]`.

### Lucide Icon Stroke Weights
- `strokeWidth={1.5}`: large upload / drop-zone icon (`w-6 h-6`)
- `strokeWidth={1.6}`: standard toolbar, search, and utility icons (`w-3 h-3`–`w-3.5 h-3.5`)
- `strokeWidth={1.7}`: primary action icons and `SharpSelect` `ChevronDown`
- `strokeWidth={2.5}`: `SharpSelect` and `ContextMenu` checkmark
- `strokeWidth={3}`: `SharpCheckbox` checkmark

---

## 2. Shared Monogram Icon Standard (Crisp Taskbar `.ico`)

Every app in the family uses the same monogram geometry with its own uppercase letter:
- `256×256` `#000000` square canvas
- `4px` `#2E2E2E` hairline border rect at `x=6 y=6 width=244 height=244`
- Centered `Times New Roman, Times, Georgia, serif` uppercase single-letter monogram (`F`, `Q`, `R`, `I`, ...), `#FFFFFF`
- Centered solid `#FFFFFF` underline bar: `x="66" y="210" width="124" height="10"`

**Taskbar Sharpness Rule (Mandatory for `.ico`):**
- Never naively downscale the `256px` SVG to small taskbar sizes (causes blurry gray halos or overly bold stems).
- Use **exact integer pixel-snapped `BMP DIB` frames** for `16, 20, 24, 32, 40, 48px` (and crisp pixel-snapped `PNG` at `64px`) with **thin `1px`/`2px` stems, `1px` serifs, `1px` `#2E2E2E` border, and `1px`/`2px` underline bar** matching sibling apps' visual weight.
- Use `4×` supersampled `PNG` frames for `128px` and `256px`.
- Trigger `ie4uinit.exe -show` after writing `<App>.exe` so Explorer refreshes the icon cache.

---

## 3. Unified Architecture: Web + Tauri v2 Desktop (1:1 Sync)

**Do not build a separate Rust GUI (`eframe`/`egui`).** Use **Tauri v2** so the desktop `.exe` and web app render the **exact same React + TypeScript + Vite + Tailwind UI** — zero design drift, one codebase to maintain:

```text
src/                      # Single shared React + TypeScript + Vite + Tailwind UI
  ├── desktopBridge.ts    # Detects Tauri (window.__TAURI_INTERNALS__), exposes invoke/listen/openExternalUrl
  └── windowsLauncher.ts  # Downloads the portable build_<app>_tauri.bat from the web app
src-tauri/                # Thin Tauri v2 shell + native Rust backend
  ├── Cargo.toml          # [[bin]] name = "<App>" (outputs <App>.exe directly)
  ├── tauri.conf.json     # Bundles ../dist via custom-protocol (single standalone .exe)
  ├── capabilities/
  ├── icons/icon.ico      # Crisp multi-size monogram .ico
  └── src/main.rs         # #[tauri::command] handlers, work-area fit, idle memory trim, open_external_url
scripts/
  └── sync_launcher_tauri.py  # Generates & verifies self-contained build_<app>_tauri.bat (--check)
```

- **Binary naming:** Always set `[[bin]] name = "<App>"` so Cargo outputs `<App>.exe` directly.
- **Heavy work in Rust:** Run scanning, parsing, parallel work (`rayon`), file dialogs (`rfd`), and CORS-free HTTP requests inside `src-tauri/src/` and stream progress events to React via `window.emit(...)`.

---

## 4. Web App Preview vs. Desktop App Split

The visual theme must stay **1:1 in sync**. **Only the web landing page (`#/`) has a strict prescribed layout below** — the **desktop `.exe` app / workspace (`#/app`) remains completely free of layout design** so it can be structured to fit whatever the app does.

| Feature | Web App (GitHub Pages) | Desktop App (`<App>.exe` via Tauri) |
|---|---|---|
| Landing page (`#/`) | **Yes** — **must copy the exact layout below** | **No** — boots directly into `#/app` workspace |
| Workspace / `.exe` layout (`#/app`) | **Open** — design freely for the app's purpose using Section 1 tokens | **Open** — design freely for the app's purpose using Section 1 tokens |
| Web-only buttons (`Download` / `Desktop App`) | **Shown** | **Hidden** (brand wordmark is clickable to reset to the app's main menu) |
| File/folder pickers | Browser `<input>` / File System Access API / drag-and-drop | Native OS dialogs via Rust (`rfd`) |
| External `<a href="http...">` links | Normal browser tab | Intercepted globally and opened in OS default browser via Rust `open_external_url` (`open` crate) |
| External APIs requiring keys | Optional configurable **proxy URL** (no embedded keys) | Supports **direct local API key** via Rust (no CORS) **or** proxy URL |
| Fallback / demo data | Optional built-in demo mode for previewing | Optional |

### Exact Landing Page Layout (`#/`, Web Only — Mandatory 1:1)
Copy this exact structure, spacing, classes, and alignment for the web landing page (only replace the app title and bottom caption text):

- **Full-viewport shell:** `relative min-h-dvh w-full bg-black text-white flex flex-col items-center justify-center px-6 overflow-hidden select-none`
- **Fixed ruled grid backdrop:** `<div className="pointer-events-none fixed inset-0 bg-quota-pattern opacity-100" />`
- **Centered content block:** `<main className="relative z-10 max-w-4xl flex flex-col items-center text-center">`
  - **Wordmark `<h1>`:** `font-editorial font-normal leading-none tracking-[-0.03em] text-white text-[clamp(3.75rem,11vw,8.5rem)] animate-title-in`
  - **CTA button row:** `mt-10 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3 w-full sm:w-auto animate-cta-in`
    - Two equal-style sharp outlined buttons (`Download` / `Desktop App` on the left, `Open Web App` on the right):
      `min-h-[44px] px-7 border border-neutral-700 bg-black text-white text-sm tracking-[0.14em] uppercase transition-colors duration-150 hover:bg-white hover:text-black hover:border-white whitespace-nowrap shrink-0 cursor-pointer`
- **Pinned bottom caption:** `<p className="absolute bottom-6 inset-x-6 z-10 text-center text-xs tracking-wide text-neutral-500">...</p>` (single concise line summarizing what the app does, separated by `·`).
- **Right-click menu on landing page:** `Open Web App`, `Download` / `Desktop App`.

> **Do NOT prescribe a layout for the workspace / `.exe` app.** Only apply the visual tokens, typography, colors, controls, and context menu styling from Section 1.

---

## 5. Window Behavior & Low-Resource Discipline (Tauri)

1. **Auto-Fit Inside Work Area on Launch (Mandatory):**
   - In Tauri's `.setup(...)` hook on Windows, call `SystemParametersInfoW(SPI_GETWORKAREA, ...)` to read the usable screen bounds **excluding the taskbar**.
   - Clamp window outer size to fit within the work area minus a small margin (`16px` scaled by `scale_factor()`), and center the window inside the work area so it **never overlaps the taskbar or goes off-screen**.
2. **Idle / Unfocused Memory Trimming:**
   - Trim working set memory on Windows (`HeapCompact` + `SetProcessWorkingSetSize(proc, usize::MAX, usize::MAX)`) when:
     - `WindowEvent::Focused(false)` fires in Rust,
     - frontend emits `trim_memory` on `blur` or `document.hidden`,
     - any heavy background task (scan/export/parse) completes.

---

## 6. Portable Self-Contained `.bat` Builder

Every app ships a standalone **`build_<app>_tauri.bat`** (at repo root and in `public/`), generated by **`scripts/sync_launcher_tauri.py`** (with `--check` verification mode):
1. **Works from any folder** on Windows (Desktop, Downloads, anywhere).
2. Extracts embedded source files and base64 binary assets into `%TEMP%\<app>_tauri_build` using SHA-256 comparison (only writes changed files).
3. Checks/auto-installs missing **Node.js LTS**, **Rust (`rustup`)**, and **MSVC C++ Build Tools** (via `winget` with fallback).
4. Installs npm dependencies (`npm install --legacy-peer-deps --no-audit --no-fund`) when needed, builds `dist/` (`npm run build`), then builds `src-tauri` with `cargo build --release` (with `--offline` fallback).
5. Copies `<App>.exe` directly to the user's **Downloads** folder (falling back to `<App>-new.exe` if the previous `.exe` is currently running).
6. Calls `ie4uinit.exe -show` to refresh Windows icons.
7. The **web landing page** downloads this exact `build_<app>_tauri.bat` file directly.

---

## 7. GitHub Pages Deployment (Web App Preview)

- Use **hash routing** (`#/` and `#/app`) so hard refreshes never 404.
- Configure Vite with relative asset base: `base: process.env.VITE_BASE_PATH || './'`.
- Keep all `public/` asset references relative (`./favicon.svg`, `./build_<app>_tauri.bat`).
- Include `.github/workflows/deploy.yml` running `npm ci` (or `npm install`) → `npm run build` → `actions/upload-pages-artifact` → `actions/deploy-pages`.

---

## 8. Keyboard Shortcuts, Persistence & Reference Repos

- **Keyboard Shortcuts:** Wire `Ctrl+F` to focus the primary search/filter input and `Escape` to close open modals, dropdowns, and context menus.
- **Persistent State (`localStorage`):** Persist lightweight user preferences (e.g., view tone, optional settings, recent items) in `localStorage` wrapped in `try/catch`.
- **Reference Sister Apps (Architecture & Style):**
  - **Folio:** https://github.com/honeypie3301/Folio
  - **Quota:** https://github.com/honeypie3301/Quota
  - **Indexa:** https://github.com/honeypie3301/Indexa

---

## 9. Security & `README.md` Rules

- **No hardcoded secrets/API keys** in client bundles, Rust source, or git history.
- Validate `http://` or `https://` scheme in Rust before calling `open::that(...)`.
- Generate a clear, concise **`README.md`** covering: app purpose (the problem it solves), key features, supported platforms/inputs, Tauri v2 + React/TS architecture, local dev commands, optional API key / proxy setup, and known limitations.
