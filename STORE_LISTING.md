# Chrome Web Store Submission Copy — FocusTube v2.0.0

Ready-to-paste copy for the Chrome Web Store Developer Dashboard.

---

## Extension Title
```text
FocusTube — YouTube Shorts & Distraction Blocker
```

---

## Short Summary (118 / 132 characters max)
```text
Hide YouTube Shorts, convert Shorts to the standard player, schedule focus windows, and block distractions—100% local.
```

---

## Detailed Store Description

```text
Reclaim your focus on YouTube without breaking the videos, playlists, and creators you actually came to watch.

FocusTube is a fast, lightweight, zero-tracking Chrome extension built from the ground up for Manifest V3. It eliminates YouTube Shorts and algorithmic rabbit holes using a three-layer blocking engine—with instant zero-reload toggles, customizable schedules, channel whitelisting, and built-in anti-impulse friction.

THREE-LAYER SHORTS NEUTRALIZATION
• Instant CSS Suppression: Hides Shorts from the sidebar, homepage, subscriptions feed, search results, channel tabs, and watch-page recommendations at document_start with zero flicker.
• Smart SPA & Click Interception: Catches YouTube single-page navigations and link clicks before the vertical swipe feed ever loads.
• Network-Level Redirects: Intercepts direct /shorts/ URLs (desktop and mobile) before page scripts execute.

CHOOSE HOW SHORTS ARE HANDLED
• Convert to Standard Player (Default): Automatically rewrites /shorts/<ID> links into the normal horizontal /watch?v=<ID> player (preserving timestamps like &t=12s) so you can watch intentional clips without falling into an infinite swipe loop.
• Hard Redirect: Instantly sends /shorts/ links straight to your Subscriptions feed or YouTube Home.

MODULAR FOCUS CONTROLS & OPTIONS DASHBOARD
• Subscriptions-First Homepage: Automatically redirect exact youtube.com/ visits to /feed/subscriptions while leaving /watch, /results, /playlist, and /@handle routes untouched.
• Hide Sidebar & End-Screen Recommendations: Remove watch-page related videos and end-screen overlay cards while preserving active playlists and live chat.
• Scheduled Focus Windows: Configure time-based focus rules (including overnight anti-doomscroll windows crossing midnight like 22:30–06:30) with M–S day selectors that automatically enforce Hard Redirect and Strict Friction during focus hours.
• Channel Whitelist: Allow specific trusted creators by @handle or channel URL to either convert cleanly to the standard player or bypass blocking.
• Anti-Impulse Friction Lock: Optional 15-second cooldown countdown before disabling Shorts blocking or clearing telemetry—just enough pause to stop impulsive bypassing.
• 7-Day Focus History & Streak: View a clean 7-day activity bar chart, estimated time reclaimed, and your daily Focus Streak, plus one-click JSON backup export and import.

100% PRIVATE & ZERO DEPENDENCIES
• Runs 100% locally in your browser using chrome.storage.local.
• Zero analytics, zero tracking, zero external servers, and zero ads.
• Clean light and dark interface adapting automatically to your system theme.
```

---

## Single Purpose Statement (Chrome Web Store Privacy Tab)

```text
FocusTube removes YouTube Shorts and optional recommendation distractions on youtube.com through local CSS suppression, navigation rewriting, scheduled focus windows, and creator whitelisting to help users browse YouTube intentionally.
```

---

## Permission Justifications (Chrome Web Store Privacy Tab)

### `storage`
```text
Used strictly to store user preferences (blocking toggles, Shorts redirect mode, channel whitelist, scheduled focus windows) and local focus telemetry (7-day intercept counts and Focus Streak) on-device via chrome.storage.local. No data is transmitted off the device.
```

### `declarativeNetRequest`
```text
Used to register local static and dynamic main_frame redirect rules on youtube.com so direct visits to /shorts/* (and optionally exact root youtube.com/ visits when Subscriptions-First Home is enabled) redirect immediately at the browser network layer before the vertical Shorts feed loads.
```

### `webNavigation`
```text
Used exclusively on youtube.com (onBeforeNavigate and onHistoryStateUpdated) to detect YouTube Single-Page Application route transitions, keep scheduled focus window DNR rules synchronized, and trigger client-side Shorts/homepage redirection reliably without polling.
```

### Host Permission: `*://*.youtube.com/*`
```text
Required to inject the document_start stylesheet and content script solely on YouTube desktop and mobile pages to hide Shorts UI surfaces, intercept SPA clicks, detect whitelisted creator handles, and apply declarativeNetRequest redirects. FocusTube does not request access to any other website.
```

---

## Category & Language Suggestions
- **Category:** Productivity
- **Language:** English
- **Remote Code Usage:** No, I am not using remote code.
- **Data Usage Certification:** This extension does not collect or transmit any user data.

