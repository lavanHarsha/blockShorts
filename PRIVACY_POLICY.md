# Privacy Policy — FocusTube (YouTube Shorts & Distraction Blocker)

**Effective Date:** December 2, 2026  
**Extension Version:** 2.0.0  

FocusTube ("the Extension") is designed with a strict privacy-first architecture. Your browsing activity, preferences, and focus history belong exclusively to you.

---

## 1. Data Collection & Transmission

**FocusTube collects zero personal data and transmits zero data to external servers.**

- We do **not** collect personally identifiable information (name, email, IP address, Google/YouTube account ID).
- We do **not** use analytics, telemetry SDKs, crash reporters, advertising networks, or third-party tracking pixels.
- We do **not** read, store, or transmit your YouTube watch history, comments, subscriptions list, or search queries.
- The Extension makes **zero** background network requests (`fetch`, `XMLHttpRequest`, `WebSocket`, or `sendBeacon`).

---

## 2. Local Data Storage (`chrome.storage.local`)

All user preferences and focus statistics are stored **strictly locally** on your device using Chrome's built-in `chrome.storage.local` API:

- **User Preferences:** Toggle states (Block YouTube Shorts, Shorts handling mode, Subscriptions-First Homepage, Hide Recommendations, Strict Friction Mode), user-entered Channel Whitelist handles, and user-configured Scheduled Focus Windows.
- **Local Focus Statistics:** Aggregate counters (`routesInterceptedCount`, `shortsBlockedCount`), a rolling 7-day daily summary (`dailyStats`), and your local Focus Streak count (`focusStreakDays`).

This data never leaves your browser unless you explicitly click **"Export Settings & Stats (JSON)"** in the Options dashboard to save a local backup file on your own computer. You can clear all local telemetry at any time via **"Reset Telemetry"** in the Options dashboard or by uninstalling the Extension.

---

## 3. Permissions Usage

FocusTube requests only the minimum Chrome Manifest V3 permissions required for its core distraction-blocking functionality:

- **`storage`:** Saves your focus settings, whitelist, scheduled focus windows, and local 7-day statistics in `chrome.storage.local`.
- **`declarativeNetRequest`:** Performs local, browser-level redirects for direct `youtube.com/shorts/*` and root `youtube.com/` navigations without intercepting or reading network response bodies.
- **`webNavigation`:** Detects YouTube Single-Page Application (`history.pushState`) route changes on `youtube.com` so Shorts blocking and Subscriptions-First redirects remain reliable across in-page navigation.
- **Host Permission (`*://*.youtube.com/*`):** Scoped exclusively to YouTube domains so FocusTube can hide Shorts UI surfaces and handle YouTube routing. FocusTube cannot access or run on any other website.

---

## 4. External Links

The Extension popup and Options page include optional, user-initiated links to external pages (GitHub repository, Issue Tracker, and Buy Me a Coffee creator support). These links only open when you explicitly click them and are governed by those websites' respective privacy policies.

---

## 5. Changes to This Policy

If FocusTube's privacy practices ever change in a future release, this Privacy Policy will be updated alongside the extension version and published in the public repository before the update is submitted to the Chrome Web Store.

---

## 6. Contact

For privacy questions or security reports, please open an issue on the public GitHub repository:  
https://github.com/focustube/focustube/issues

