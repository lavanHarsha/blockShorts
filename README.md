# FocusTube v2.0 — YouTube Shorts & Distraction Blocker

A zero-dependency, privacy-first Chrome Extension (Manifest V3) that neutralizes YouTube Shorts and algorithmic distractions using a three-layer blocking engine, scheduled focus windows, channel whitelisting, 7-day focus insights, and an anti-impulse friction lock. Ready to load unpacked with no build step required.

---

## Features (v2.0)

- **Three-Layer Shorts Neutralization**
  - **Layer 1 — Instant CSS Suppression (`src/content/early_hide.css`):** Injected at `document_start` and toggled dynamically via root `<html>` `data-ft-*` attributes with zero page reload. Hides sidebar Shorts links, homepage/subscription Shorts shelves, search result Shorts cards, channel Shorts tabs, and watch-page Shorts carousels while cleanly respecting whitelisted creators.
  - **Layer 2 — SPA Routing & Click Interception (`src/content/content.js` + `src/background/service_worker.js`):** Capture-phase click listener intercepts `a[href*="/shorts/"]` clicks before YouTube's SPA router executes `history.pushState`. Monitors `yt-navigate-start`, `yt-navigate-finish`, `popstate`, and `chrome.webNavigation.onHistoryStateUpdated` with redirect-loop protection and hardened query-parameter/trailing-slash/mobile URL handling.
  - **Layer 3 — Network Redirect (`rules/shorts_redirect.json` + Dynamic DNR):** Catches direct `main_frame` navigations to desktop (`www.youtube.com`), bare (`youtube.com`), and mobile (`m.youtube.com`) Shorts URLs before page scripts run. Dynamically syncs static and dynamic rules whenever toggles, modes, whitelists, or scheduled focus windows change.
- **Full-Page Options Dashboard (`src/options/options.html`)**
  - **Channel Whitelist:** Allow specific creators by `@handle` (e.g., `@JeffNippard`, `@Fireship`) or full YouTube channel URL, choosing either **Convert to Watch** or **Allow Shorts** for whitelisted channels.
  - **Scheduled Focus Windows:** Preconfigured **Deep Work / Study Hours** (`09:00–17:00`) and **Late-Night Anti-Doomscroll** (`22:30–06:30`, crossing midnight) plus custom windows with interactive **M T W T F S S** day pills. Active windows automatically override Standard Player mode with **Hard Redirect** and can enforce Strict Friction Mode.
  - **Data Management & Backup:** One-click **Export Settings & Stats (JSON)**, validated **Import Backup (JSON)**, and friction-protected **Reset Telemetry**.
- **7-Day Focus History & Streak Telemetry**
  - Persists rolling 7-day daily stats (`dailyStats: { "YYYY-MM-DD": { blocked, savedMinutes } }`) and a **Focus Streak** counter (consecutive days with FocusTube active and zero Shorts watched) in `chrome.storage.local`.
  - Pure-SVG **7-Day Activity Bar Chart** rendered in both the compact popup and the expanded Options dashboard (with interactive daily hover tooltips).
- **Anti-Impulse Friction Lock**
  - When **Strict Friction Mode** (or an active enforcing Focus Window) is enabled, disabling Shorts blocking or resetting telemetry triggers a smooth 15-second countdown before the confirmation unlocks.
- **Creator Support & Open Source**
  - Non-intrusive popup footer with a collapsible **Support FocusTube** drawer and a dedicated Options support card powered by centralized constants in `src/shared/config.js` (**Buy Me a Coffee**, **GitHub Repository**, **Report an Issue**, and **Copy Share Link** with instant `"Copied!"` feedback).
- **Privacy-First**
  - 100% local execution in `chrome.storage.local`. Zero external network requests, zero analytics, strict MV3 CSP (`script-src 'self'; object-src 'self'`), and minimal permissions (`storage`, `declarativeNetRequest`, `webNavigation`, and `*://*.youtube.com/*`).

---

## Architecture

```text
blockShorts/
├── manifest.json                     # Manifest V3 v2.0 declaration & options_page
├── rules/
│   └── shorts_redirect.json          # Layer 3 static DNR ruleset (desktop & mobile Shorts)
├── src/
│   ├── shared/
│   │   ├── config.js                 # Centralized creator links, defaults & schedule presets
│   │   ├── core.js                   # Universal pure URL parser, schedule, whitelist & stats engine
│   │   ├── logic.js                  # ES module bridge re-exporting core.js for SW, UI & tests
│   │   └── chart.js                  # Shared pure-SVG 7-day activity bar chart renderer
│   ├── background/
│   │   └── service_worker.js         # Schedule-aware DNR sync, 1-min alarm, telemetry & badge
│   ├── content/
│   │   ├── early_hide.css            # Layer 1 document_start CSS suppression + whitelist bypass
│   │   └── content.js                # Layer 2 click/SPA interception, handle detection & DOM counter
│   ├── popup/
│   │   ├── popup.html                # 340px popup with compact 7-day chart & support drawer
│   │   ├── popup.css                 # Light/dark system palette (Linear/Raycast aesthetic)
│   │   └── popup.js                  # Storage sync, SVG chart, friction lock & support controls
│   └── options/
│       ├── options.html              # Full-page two-column settings & insights dashboard
│       ├── options.css               # Responsive Linear/Raycast light/dark styling
│       └── options.js                # Whitelist, schedules, expanded SVG chart, JSON backup
├── assets/
│   ├── icon.svg
│   ├── icon-16.png
│   ├── icon-48.png
│   └── icon-128.png
├── scripts/
│   └── package.js                    # Zero-dependency cross-platform release ZIP builder
├── tests/
│   ├── security_audit.js             # Static MV3 CSP, XSS, permission & hygiene scanner
│   ├── verify.js                     # Unit & edge-case verification suite
│   └── integration_sim.js            # Mocked Chrome Runtime E2E simulation
├── PRIVACY_POLICY.md                 # Chrome Web Store privacy policy
├── STORE_LISTING.md                  # Chrome Web Store submission copy & justifications
└── README.md
```

---

## Installation (Load Unpacked in Chrome)

1. Open Google Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** using the toggle in the top-right corner.
3. Click **Load unpacked**.
4. Select this project directory (`blockShorts/`).
5. Pin **FocusTube** from the Chrome Extensions toolbar menu. Click **Options** in the popup footer (or right-click the extension icon → **Options**) to open the full settings dashboard.

---

## Automated Verification & Release Packaging

Run all three zero-dependency Node.js test suites:

```bash
node tests/security_audit.js   # Static MV3 CSP, XSS, permission & hygiene scanner
node tests/verify.js           # Unit & edge-case tests (URLs, schedules, whitelist, backups)
node tests/integration_sim.js  # Mocked Chrome Runtime E2E workflow simulation
```

Build a clean Chrome Web Store release ZIP (`dist/focustube-v2.0.0.zip`, bundling only runtime files):

```bash
node scripts/package.js
```

See [PRIVACY_POLICY.md](PRIVACY_POLICY.md) and [STORE_LISTING.md](STORE_LISTING.md) for Chrome Web Store submission documentation.

---

## Customizing Creator Support Links

All creator and repository URLs are centralized in `src/shared/config.js` under `CREATOR_LINKS` (`buyMeACoffee`, `githubRepo`, `reportIssue`, `shareUrl`) so they can be updated in one place before Chrome Web Store submission.
# blockShorts
