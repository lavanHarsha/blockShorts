/**
 * FocusTube v2.0 — Background Service Worker (Manifest V3 ES Module)
 *
 * Stateless-resilient MV3 worker: every event re-hydrates and defensively
 * validates state from chrome.storage.local so idle worker terminations never
 * lose settings, schedules, whitelists, or telemetry.
 *
 * Responsibilities:
 *  - Initialize and repair default settings & telemetry in chrome.storage.local
 *  - Dynamically sync Layer 3 Declarative Net Request rulesets & dynamic rules
 *    (honoring Scheduled Focus Windows and Channel Whitelist bypass mode)
 *  - Monitor YouTube navigations via chrome.webNavigation
 *  - Deduplicate route telemetry, maintain rolling 7-day dailyStats & Focus Streak
 *  - Update toolbar action badge and handle popup/options messages
 */

import { DEFAULT_SETTINGS, DEFAULT_STORAGE } from '../shared/config.js';
import {
  classifyYouTubeUrl,
  getEffectiveSettings,
  applyTelemetryUpdate,
  validateBackupPayload,
  normalizeStorageState,
} from '../shared/logic.js';

const STATIC_RULESET_ID = 'shorts_redirect_ruleset';

const DYNAMIC_RULE_IDS = Object.freeze({
  SHORTS_VIDEO_HARD_REDIRECT: 1001,
  SHORTS_ROOT_REDIRECT: 1002,
  HOMEPAGE_SUBSCRIPTIONS_REDIRECT: 1003,
});

const ALL_DYNAMIC_RULE_IDS = Object.values(DYNAMIC_RULE_IDS);
const SETTING_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));

const BADGE_ACTIVE_COLOR = '#059669';
const BADGE_SCHEDULE_COLOR = '#4F46E5';
const BADGE_TEXT_COLOR = '#FFFFFF';
const ROUTE_DEDUP_WINDOW_MS = 2000;

/** @type {Map<string, number>} */
const recentRouteInterceptions = new Map();

/** Serialized async queues to avoid storage/DNR race conditions */
let dnrSyncQueue = Promise.resolve();
let statsWriteQueue = Promise.resolve();

/**
 * Read and defensively normalize full FocusTube state from chrome.storage.local.
 * @param {Date} [nowDate]
 */
async function getState(nowDate = new Date()) {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STORAGE));
  return normalizeStorageState(stored, nowDate);
}

/**
 * Seed missing keys in chrome.storage.local without clobbering existing user values.
 */
async function ensureDefaults() {
  const current = await chrome.storage.local.get(Object.keys(DEFAULT_STORAGE));
  const normalized = normalizeStorageState(current);
  const patch = {};

  for (const [key, value] of Object.entries(normalized)) {
    if (current[key] === undefined) {
      patch[key] = value;
    }
  }

  if (Object.keys(patch).length > 0) {
    await chrome.storage.local.set(patch);
  }
}

/**
 * Format large counts cleanly to fit within the 4-character Chrome badge limit.
 * @param {number} count
 */
function formatBadgeCount(count) {
  if (!count || count <= 0) return '';
  if (count < 1000) return String(count);
  if (count < 10000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (count < 1000000) return `${Math.floor(count / 1000)}k`;
  return '999k';
}

/**
 * Update toolbar action badge text, color, and tooltip.
 * @param {ReturnType<typeof normalizeStorageState>} state
 * @param {Date} [nowDate]
 */
async function updateActionBadge(state, nowDate = new Date()) {
  const effective = getEffectiveSettings(state, nowDate);
  const isActive = Boolean(effective.blockShorts);
  const isScheduled = isActive && effective.scheduleState.isActive;
  const totalNeutralized = state.routesInterceptedCount + state.shortsBlockedCount;

  try {
    if (isActive) {
      await chrome.action.setBadgeBackgroundColor({
        color: isScheduled ? BADGE_SCHEDULE_COLOR : BADGE_ACTIVE_COLOR,
      });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        await chrome.action.setBadgeTextColor({ color: BADGE_TEXT_COLOR });
      }
      await chrome.action.setBadgeText({ text: formatBadgeCount(totalNeutralized) });
      const modeLabel = isScheduled ? 'Focus Window' : 'Active';
      await chrome.action.setTitle({
        title: `FocusTube — ${modeLabel} (${state.routesInterceptedCount} intercepted, ${state.shortsBlockedCount} hidden)`,
      });
    } else {
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'FocusTube — Paused' });
    }
  } catch (err) {
    console.error('[FocusTube] Failed to update action badge:', err);
  }
}

/**
 * Synchronize Layer 3 Declarative Net Request static ruleset and dynamic rules
 * using effective runtime settings (including active Scheduled Focus Windows
 * and Channel Whitelist bypass behavior).
 * @param {ReturnType<typeof normalizeStorageState>} state
 * @param {Date} [nowDate]
 */
function syncDnrRules(state, nowDate = new Date()) {
  dnrSyncQueue = dnrSyncQueue
    .then(async () => {
      const effective = getEffectiveSettings(state, nowDate);
      const blockShorts = Boolean(effective.blockShorts);
      const shortsMode = effective.shortsMode === 'redirect' ? 'redirect' : 'watch';
      const subscriptionsFirst = Boolean(effective.subscriptionsFirst);
      const hasWhitelistBypass =
        effective.whitelistBehavior === 'bypass' &&
        Array.isArray(effective.channelWhitelist) &&
        effective.channelWhitelist.length > 0;

      const redirectTarget = subscriptionsFirst
        ? 'https://www.youtube.com/feed/subscriptions'
        : 'https://www.youtube.com/';

      // When user explicitly whitelists creators with 'bypass' mode, defer /shorts/<ID>
      // evaluation to Layer 2 (content.js) so creator handles can be inspected first.
      const enableStaticWatchRuleset = blockShorts && shortsMode === 'watch' && !hasWhitelistBypass;

      /** @type {chrome.declarativeNetRequest.Rule[]} */
      const dynamicRulesToAdd = [];

      if (blockShorts && shortsMode === 'redirect' && !hasWhitelistBypass) {
        dynamicRulesToAdd.push({
          id: DYNAMIC_RULE_IDS.SHORTS_VIDEO_HARD_REDIRECT,
          priority: 3,
          action: {
            type: 'redirect',
            redirect: { url: redirectTarget },
          },
          condition: {
            regexFilter: '^https?://(www\\.|m\\.)?youtube\\.com/shorts/([a-zA-Z0-9_-]+)(?:[/?#].*)?$',
            resourceTypes: ['main_frame'],
          },
        });
      }

      if (blockShorts && (shortsMode === 'redirect' || subscriptionsFirst || hasWhitelistBypass)) {
        dynamicRulesToAdd.push({
          id: DYNAMIC_RULE_IDS.SHORTS_ROOT_REDIRECT,
          priority: 2,
          action: {
            type: 'redirect',
            redirect: { url: redirectTarget },
          },
          condition: {
            regexFilter: '^https?://(www\\.|m\\.)?youtube\\.com/shorts/?(\\?.*)?$',
            resourceTypes: ['main_frame'],
          },
        });
      }

      if (subscriptionsFirst) {
        dynamicRulesToAdd.push({
          id: DYNAMIC_RULE_IDS.HOMEPAGE_SUBSCRIPTIONS_REDIRECT,
          priority: 1,
          action: {
            type: 'redirect',
            redirect: { url: 'https://www.youtube.com/feed/subscriptions' },
          },
          condition: {
            regexFilter: '^https?://(www\\.|m\\.)?youtube\\.com/?$',
            resourceTypes: ['main_frame'],
          },
        });
      }

      await chrome.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds: enableStaticWatchRuleset ? [STATIC_RULESET_ID] : [],
        disableRulesetIds: enableStaticWatchRuleset ? [] : [STATIC_RULESET_ID],
      });

      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ALL_DYNAMIC_RULE_IDS,
        addRules: dynamicRulesToAdd,
      });
    })
    .catch((err) => {
      console.error('[FocusTube] DNR rule sync failed:', err);
    });

  return dnrSyncQueue;
}

/**
 * Record an intercepted Shorts route with per-tab short-window deduplication so
 * Layer 2 and Layer 3 never double-count the same navigation.
 * @param {number} tabId
 * @param {string} routeKey
 * @param {Date} [nowDate]
 */
function recordRouteInterception(tabId, routeKey, nowDate = new Date()) {
  const nowMs = nowDate.getTime();

  for (const [key, ts] of recentRouteInterceptions.entries()) {
    if (nowMs - ts > ROUTE_DEDUP_WINDOW_MS) {
      recentRouteInterceptions.delete(key);
    }
  }

  const dedupKey = `${tabId}:${routeKey}`;
  const previousTs = recentRouteInterceptions.get(dedupKey);
  if (previousTs && nowMs - previousTs < ROUTE_DEDUP_WINDOW_MS) {
    return Promise.resolve();
  }
  recentRouteInterceptions.set(dedupKey, nowMs);

  statsWriteQueue = statsWriteQueue
    .then(async () => {
      const state = await getState(nowDate);
      const nextCount = state.routesInterceptedCount + 1;
      const telemetry = applyTelemetryUpdate(state, { blockedDelta: 1 }, nowDate);
      const patch = {
        routesInterceptedCount: nextCount,
        dailyStats: telemetry.dailyStats,
        focusStreakDays: telemetry.focusStreakDays,
        streakLastActiveDate: telemetry.streakLastActiveDate,
      };
      await chrome.storage.local.set(patch);
      await updateActionBadge({ ...state, ...patch }, nowDate);
    })
    .catch((err) => {
      console.error('[FocusTube] Failed to record route interception:', err);
    });

  return statsWriteQueue;
}

/**
 * Increment the suppressed Shorts UI element counter and daily telemetry.
 * @param {number} delta
 * @param {Date} [nowDate]
 */
function recordShortsElementsBlocked(delta, nowDate = new Date()) {
  const safeDelta = Math.max(0, Math.min(200, Math.floor(Number(delta) || 0)));
  if (safeDelta === 0) return Promise.resolve();

  statsWriteQueue = statsWriteQueue
    .then(async () => {
      const state = await getState(nowDate);
      const nextCount = state.shortsBlockedCount + safeDelta;
      const telemetry = applyTelemetryUpdate(state, { uiHiddenDelta: safeDelta }, nowDate);
      const patch = {
        shortsBlockedCount: nextCount,
        dailyStats: telemetry.dailyStats,
        focusStreakDays: telemetry.focusStreakDays,
        streakLastActiveDate: telemetry.streakLastActiveDate,
      };
      await chrome.storage.local.set(patch);
      await updateActionBadge({ ...state, ...patch }, nowDate);
    })
    .catch((err) => {
      console.error('[FocusTube] Failed to record blocked UI count:', err);
    });

  return statsWriteQueue;
}

/**
 * Record that a Short was watched while blocking was paused, resetting Focus Streak.
 * @param {Date} [nowDate]
 */
function recordShortWatched(nowDate = new Date()) {
  statsWriteQueue = statsWriteQueue
    .then(async () => {
      const state = await getState(nowDate);
      const telemetry = applyTelemetryUpdate(state, { shortWatched: true }, nowDate);
      await chrome.storage.local.set({
        dailyStats: telemetry.dailyStats,
        focusStreakDays: telemetry.focusStreakDays,
        streakLastActiveDate: telemetry.streakLastActiveDate,
      });
    })
    .catch((err) => {
      console.error('[FocusTube] Failed to record Short watched event:', err);
    });

  return statsWriteQueue;
}

/**
 * Reset all telemetry counters, 7-day history, and streak cleanly.
 */
function resetTelemetryStats() {
  statsWriteQueue = statsWriteQueue
    .then(async () => {
      const patch = {
        shortsBlockedCount: 0,
        routesInterceptedCount: 0,
        dailyStats: {},
        focusStreakDays: 0,
        streakLastActiveDate: null,
      };
      await chrome.storage.local.set(patch);
      const state = await getState();
      await updateActionBadge(state);
    })
    .catch((err) => {
      console.error('[FocusTube] Failed to reset telemetry stats:', err);
    });

  return statsWriteQueue;
}

/**
 * Bootstrap extension defaults, streak check, DNR rules, and badge on install/startup.
 */
async function initializeExtension(nowDate = new Date()) {
  await ensureDefaults();
  const state = await getState(nowDate);

  // Advance or initialize Focus Streak when FocusTube is active
  if (state.blockShorts) {
    const telemetry = applyTelemetryUpdate(state, {}, nowDate);
    const patch = {
      dailyStats: telemetry.dailyStats,
      focusStreakDays: telemetry.focusStreakDays,
      streakLastActiveDate: telemetry.streakLastActiveDate,
    };
    await chrome.storage.local.set(patch);
    Object.assign(state, patch);
  }

  await syncDnrRules(state, nowDate);
  await updateActionBadge(state, nowDate);
}

chrome.runtime.onInstalled.addListener(() => {
  initializeExtension();
});

chrome.runtime.onStartup.addListener(() => {
  initializeExtension();
});

// React to settings or telemetry changes from popup, options, or imported backups
chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== 'local') return;

  const changedKeys = Object.keys(changes);
  const settingsChanged = changedKeys.some((key) => SETTING_KEYS.has(key));
  const statsChanged =
    changedKeys.includes('shortsBlockedCount') ||
    changedKeys.includes('routesInterceptedCount') ||
    changedKeys.includes('focusStreakDays');

  if (!settingsChanged && !statsChanged) return;

  const state = await getState();
  if (settingsChanged) {
    await syncDnrRules(state);
  }
  await updateActionBadge(state);
});

// Layer 3 telemetry & live schedule sync on top-level YouTube navigations
chrome.webNavigation.onBeforeNavigate.addListener(
  async (details) => {
    if (details.frameId !== 0) return;

    const parsed = classifyYouTubeUrl(details.url);
    if (!parsed.isYouTube) return;

    const nowDate = new Date();
    const state = await getState(nowDate);

    // Keep DNR rules synchronized with current Scheduled Focus Window without needing alarms permission
    if (Array.isArray(state.focusSchedules) && state.focusSchedules.some((w) => w.enabled)) {
      await syncDnrRules(state, nowDate);
    }

    if (!parsed.isShorts) return;

    if (!state.blockShorts) {
      if (parsed.videoId) {
        await recordShortWatched(nowDate);
      }
      return;
    }

    // If whitelist bypass is active, Layer 2 (content.js) decides whether to block and report
    const hasWhitelistBypass =
      state.whitelistBehavior === 'bypass' &&
      Array.isArray(state.channelWhitelist) &&
      state.channelWhitelist.length > 0;
    if (hasWhitelistBypass) return;

    const routeKey = parsed.videoId ? `shorts:${parsed.videoId}` : 'shorts:root';
    await recordRouteInterception(details.tabId, routeKey, nowDate);
  },
  { url: [{ hostSuffix: 'youtube.com' }] }
);

// Layer 2 backstop: catch YouTube SPA history.pushState / replaceState navigations
chrome.webNavigation.onHistoryStateUpdated.addListener(
  async (details) => {
    if (details.frameId !== 0) return;

    const parsed = classifyYouTubeUrl(details.url);
    if (!parsed.isYouTube) return;
    if (!parsed.isShorts && !parsed.isExactHome) return;

    const nowDate = new Date();
    const state = await getState(nowDate);

    if (parsed.isShorts && !state.blockShorts && parsed.videoId) {
      await recordShortWatched(nowDate);
      return;
    }

    const shouldHandleShorts = parsed.isShorts && state.blockShorts;
    const shouldHandleHome = parsed.isExactHome && state.subscriptionsFirst;
    if (!shouldHandleShorts && !shouldHandleHome) return;

    try {
      await chrome.tabs.sendMessage(details.tabId, {
        type: 'HANDLE_SPA_ROUTE',
        url: details.url,
      });
    } catch {
      // Content script may not be ready or tab already navigated; safe to ignore
    }
  },
  { url: [{ hostSuffix: 'youtube.com' }] }
);

// Message bus for content script, popup, and options dashboard
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  switch (message.type) {
    case 'INCREMENT_ROUTE_INTERCEPTED': {
      const tabId = sender.tab?.id ?? -1;
      const routeKey = typeof message.routeKey === 'string' ? message.routeKey : 'shorts:unknown';
      recordRouteInterception(tabId, routeKey).then(() => sendResponse({ ok: true }));
      return true;
    }

    case 'INCREMENT_SHORTS_BLOCKED': {
      recordShortsElementsBlocked(message.count).then(() => sendResponse({ ok: true }));
      return true;
    }

    case 'RECORD_SHORT_WATCHED': {
      recordShortWatched().then(() => sendResponse({ ok: true }));
      return true;
    }

    case 'RESET_STATS': {
      resetTelemetryStats().then(() => sendResponse({ ok: true }));
      return true;
    }

    case 'SYNC_NOW': {
      getState()
        .then(async (state) => {
          await syncDnrRules(state);
          await updateActionBadge(state);
          sendResponse({ ok: true });
        })
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }

    case 'IMPORT_BACKUP': {
      const validation = validateBackupPayload(message.payload);
      if (!validation.ok) {
        sendResponse({ ok: false, error: validation.error });
        return false;
      }
      chrome.storage.local
        .set(validation.data)
        .then(async () => {
          const state = await getState();
          await syncDnrRules(state);
          await updateActionBadge(state);
          sendResponse({ ok: true });
        })
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;
    }

    default:
      return false;
  }
});
