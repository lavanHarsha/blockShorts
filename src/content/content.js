/**
 * FocusTube v2.0 — Layer 1 & Layer 2 Content Script (injected at document_start)
 *
 * Uses shared universal logic loaded via src/shared/core.js (globalThis.__FocusTubeCore).
 * Responsibilities:
 *  - Sync root <html> data-ft-* attributes (including data-ft-whitelisted) in real time
 *  - Detect active YouTube creator @handle on channel, watch, and Shorts pages
 *  - Honor Channel Whitelist (bypass or auto-convert to standard player)
 *  - Honor Scheduled Focus Windows (auto-override to Hard Redirect during active windows)
 *  - Intercept clicks on /shorts/* links in capture phase before YouTube's SPA router
 *  - Guard against infinite redirect loops across trailing slashes & query parameters
 *  - Count neutralized Shorts UI surfaces with a debounced WeakSet-backed MutationObserver
 */

(() => {
  'use strict';

  const core = globalThis.__FocusTubeCore;
  if (!core) {
    return;
  }

  const {
    classifyYouTubeUrl,
    getShortsRedirectTarget,
    extractChannelHandleFromUrl,
    normalizeChannelHandle,
    isChannelWhitelisted,
    getEffectiveSettings,
    normalizeStorageState,
  } = core;

  const DEFAULT_SETTINGS = Object.freeze({
    blockShorts: true,
    shortsMode: 'watch',
    subscriptionsFirst: false,
    hideRecommendations: false,
    strictFriction: true,
    channelWhitelist: [],
    whitelistBehavior: 'bypass',
    focusSchedules: [],
  });

  const REDIRECT_GUARD_KEY = '__focustube_redirect_guard__';
  const REDIRECT_WINDOW_MS = 3000;
  const MAX_REDIRECTS_IN_WINDOW = 3;
  const DOM_SCAN_DEBOUNCE_MS = 350;

  const SHORTS_COUNT_SELECTOR = [
    'ytd-guide-entry-renderer:has(> a[href="/shorts"])',
    'ytd-guide-entry-renderer:has(> a[title="Shorts"])',
    'ytd-mini-guide-entry-renderer:has(> a[href="/shorts"])',
    'ytd-mini-guide-entry-renderer:has(> a[title="Shorts"])',
    'ytd-reel-shelf-renderer',
    'ytd-rich-shelf-renderer[is-shorts]',
    'grid-shelf-view-model:has(a[href^="/shorts/"])',
    'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
    'ytd-video-renderer:has(a[href*="/shorts/"])',
    'ytd-grid-video-renderer:has(a[href*="/shorts/"])',
    'ytd-compact-video-renderer:has(a[href*="/shorts/"])',
    'yt-tab-shape[tab-title="Shorts"]',
  ].join(', ');

  const ACTIVE_CHANNEL_SELECTORS = [
    // Active Shorts player channel handle
    'ytd-reel-video-renderer[is-active] ytd-channel-name a[href*="/@"]',
    'ytd-reel-video-renderer[is-active] a.yt-core-attributed-string__link[href*="/@"]',
    'ytd-reel-player-header-renderer a[href*="/@"]',
    // Standard watch page owner channel handle
    'ytd-watch-metadata #owner ytd-channel-name a[href*="/@"]',
    'ytd-video-owner-renderer a[href*="/@"]',
    // Channel page header handle
    'yt-page-header-renderer a[href*="/@"]',
    '#channel-handle',
  ];

  let settings = { ...DEFAULT_SETTINGS };
  let isInitialized = false;
  let domScanTimer = null;
  let observer = null;

  /** Remembers the creator handle if user clicked a Short from a whitelisted channel card/page */
  let pendingWhitelistedHandle = null;
  let pendingWhitelistedAt = 0;

  const countedNodes = new WeakSet();
  let lastRedirectHref = '';
  let lastRedirectAt = 0;

  function sendRuntimeMessage(payload) {
    try {
      if (!chrome.runtime?.id) return;
      chrome.runtime.sendMessage(payload).catch(() => {});
    } catch {
      // Extension context invalidated during reload
    }
  }

  /**
   * Detect the active creator @handle from the current URL or visible page DOM.
   * @param {string} [candidateUrl]
   * @returns {string | null}
   */
  function detectActiveChannelHandle(candidateUrl = window.location.href) {
    const fromUrl = extractChannelHandleFromUrl(candidateUrl, window.location.origin);
    if (fromUrl) return fromUrl;

    if (document.body) {
      for (const selector of ACTIVE_CHANNEL_SELECTORS) {
        const el = document.querySelector(selector);
        if (!el) continue;

        if (el instanceof HTMLAnchorElement && el.href) {
          const handle = extractChannelHandleFromUrl(el.href, window.location.origin);
          if (handle) return handle;
        }

        const textHandle = normalizeChannelHandle(el.textContent || '');
        if (textHandle) return textHandle;
      }
    }

    if (pendingWhitelistedHandle && Date.now() - pendingWhitelistedAt < 4000) {
      return pendingWhitelistedHandle;
    }

    return null;
  }

  /**
   * Detect whether a clicked anchor resides inside a card or channel page
   * belonging to a whitelisted creator.
   * @param {HTMLAnchorElement} anchor
   * @returns {string | null}
   */
  function detectCreatorForClickedAnchor(anchor) {
    const pageHandle = extractChannelHandleFromUrl(window.location.href, window.location.origin);
    if (pageHandle) return pageHandle;

    const card = anchor.closest(
      'ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-reel-item-renderer'
    );
    if (card) {
      const channelLink = card.querySelector('a[href*="/@"]');
      if (channelLink instanceof HTMLAnchorElement && channelLink.href) {
        return extractChannelHandleFromUrl(channelLink.href, window.location.origin);
      }
    }
    return null;
  }

  /**
   * Sync root <html> data-ft-* attributes for Layer 1 CSS suppression.
   */
  function applyRootAttributes() {
    const root = document.documentElement;
    if (!root) return;

    const activeHandle = detectActiveChannelHandle();
    const whitelisted = isChannelWhitelisted(activeHandle, settings.channelWhitelist);
    const shouldBypassUi = whitelisted && settings.whitelistBehavior === 'bypass';

    root.setAttribute('data-ft-block-shorts', settings.blockShorts ? 'true' : 'false');
    root.setAttribute('data-ft-hide-recs', settings.hideRecommendations ? 'true' : 'false');
    root.setAttribute('data-ft-whitelisted', shouldBypassUi ? 'true' : 'false');
  }

  /**
   * Guard against infinite redirect loops using both in-memory and sessionStorage windows.
   * @param {string} targetUrl
   */
  function canSafelyRedirect(targetUrl) {
    if (!targetUrl) {
      return false;
    }

    try {
      const currentHref = new URL(window.location.href).href;
      const targetHref = new URL(targetUrl, window.location.origin).href;
      if (currentHref === targetHref) {
        return false;
      }
    } catch {
      if (targetUrl === window.location.href) {
        return false;
      }
    }

    const now = Date.now();
    if (lastRedirectHref === targetUrl && now - lastRedirectAt < 1000) {
      return false;
    }

    try {
      const raw = window.sessionStorage.getItem(REDIRECT_GUARD_KEY);
      const timestamps = raw ? JSON.parse(raw) : [];
      const recent = Array.isArray(timestamps)
        ? timestamps.filter((ts) => typeof ts === 'number' && now - ts < REDIRECT_WINDOW_MS)
        : [];

      if (recent.length >= MAX_REDIRECTS_IN_WINDOW) {
        return false;
      }

      recent.push(now);
      window.sessionStorage.setItem(REDIRECT_GUARD_KEY, JSON.stringify(recent));
    } catch {
      // sessionStorage unavailable; rely on in-memory guard
    }

    lastRedirectHref = targetUrl;
    lastRedirectAt = now;
    return true;
  }

  function performSafeReplace(targetUrl) {
    if (!canSafelyRedirect(targetUrl)) return false;
    window.location.replace(targetUrl);
    return true;
  }

  /**
   * Evaluate the current (or provided) URL against effective focus settings,
   * Scheduled Focus Windows, and Channel Whitelist rules.
   * @param {string} [candidateUrl]
   */
  function evaluateRoute(candidateUrl = window.location.href) {
    if (!isInitialized) return;

    applyRootAttributes();

    const effective = getEffectiveSettings(settings);
    const route = classifyYouTubeUrl(candidateUrl, window.location.origin);
    if (!route.isYouTube || !route.url) return;

    // 1. Neutralize Shorts routes (or record streak break if user paused blocking)
    if (route.isShorts && !effective.blockShorts) {
      if (route.videoId) {
        sendRuntimeMessage({ type: 'RECORD_SHORT_WATCHED' });
      }
      return;
    }

    if (effective.blockShorts && route.isShorts) {
      const activeHandle = detectActiveChannelHandle(candidateUrl);
      const isWhitelisted = isChannelWhitelisted(activeHandle, effective.channelWhitelist);

      // Whitelisted creator in 'bypass' mode: allow native Shorts playback
      if (isWhitelisted && effective.whitelistBehavior === 'bypass') {
        document.documentElement?.setAttribute('data-ft-whitelisted', 'true');
        return;
      }

      // Whitelisted creator in 'watch' mode: convert to standard horizontal player
      // even if a Scheduled Focus Window or Hard Redirect mode is active
      const forceWatch = isWhitelisted && effective.whitelistBehavior === 'watch' && Boolean(route.videoId);
      const targetUrl = getShortsRedirectTarget(route, effective, { forceWatch });

      if (targetUrl && canSafelyRedirect(targetUrl)) {
        const routeKey = route.videoId ? `shorts:${route.videoId}` : 'shorts:root';
        sendRuntimeMessage({
          type: 'INCREMENT_ROUTE_INTERCEPTED',
          routeKey,
        });
        window.location.replace(targetUrl);
      }
      return;
    }

    // 2. Subscriptions-First Homepage redirect (exact "/" root path only)
    if (effective.subscriptionsFirst && route.isExactHome) {
      const targetUrl = `${route.url.origin}/feed/subscriptions`;
      performSafeReplace(targetUrl);
    }
  }

  function findClickedAnchor(event) {
    if (typeof event.composedPath === 'function') {
      for (const node of event.composedPath()) {
        if (node instanceof HTMLAnchorElement && node.hasAttribute('href')) {
          return node;
        }
      }
    }
    if (event.target instanceof Element) {
      return event.target.closest('a[href]');
    }
    return null;
  }

  /**
   * Capturing click listener to intercept Shorts links before YouTube's SPA router runs.
   * @param {MouseEvent} event
   */
  function handleDocumentClick(event) {
    if (!isInitialized || event.defaultPrevented) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }

    const anchor = findClickedAnchor(event);
    if (!anchor) return;

    const hrefAttr = anchor.getAttribute('href');
    if (!hrefAttr || hrefAttr.startsWith('#') || hrefAttr.startsWith('javascript:')) return;

    const effective = getEffectiveSettings(settings);
    const route = classifyYouTubeUrl(anchor.href, window.location.origin);
    if (!route.isYouTube || !route.url) return;

    if (effective.blockShorts && route.isShorts) {
      const creatorHandle = detectCreatorForClickedAnchor(anchor);
      const isWhitelisted = isChannelWhitelisted(creatorHandle, effective.channelWhitelist);

      if (isWhitelisted && effective.whitelistBehavior === 'bypass') {
        pendingWhitelistedHandle = creatorHandle;
        pendingWhitelistedAt = Date.now();
        document.documentElement?.setAttribute('data-ft-whitelisted', 'true');
        return; // Allow YouTube SPA navigation directly to whitelisted creator's Short
      }

      event.preventDefault();
      event.stopImmediatePropagation();

      const forceWatch = isWhitelisted && effective.whitelistBehavior === 'watch' && Boolean(route.videoId);
      const targetUrl = getShortsRedirectTarget(route, effective, { forceWatch });
      const routeKey = route.videoId ? `shorts:${route.videoId}` : 'shorts:root';
      sendRuntimeMessage({
        type: 'INCREMENT_ROUTE_INTERCEPTED',
        routeKey,
      });

      if (targetUrl) {
        performSafeReplace(targetUrl);
      }
      return;
    }

    if (effective.subscriptionsFirst && route.isExactHome) {
      event.preventDefault();
      event.stopImmediatePropagation();
      performSafeReplace(`${route.url.origin}/feed/subscriptions`);
    }
  }

  function scanSuppressedShortsElements() {
    domScanTimer = null;
    applyRootAttributes();

    if (!settings.blockShorts || !document.body) return;
    if (document.documentElement?.getAttribute('data-ft-whitelisted') === 'true') return;

    let newlyBlockedCount = 0;
    try {
      const matches = document.querySelectorAll(SHORTS_COUNT_SELECTOR);
      for (const node of matches) {
        if (!countedNodes.has(node)) {
          countedNodes.add(node);
          newlyBlockedCount += 1;
        }
      }
    } catch {
      return;
    }

    if (newlyBlockedCount > 0) {
      sendRuntimeMessage({
        type: 'INCREMENT_SHORTS_BLOCKED',
        count: newlyBlockedCount,
      });
    }
  }

  function scheduleDomScan() {
    if (domScanTimer !== null) return;
    domScanTimer = window.setTimeout(scanSuppressedShortsElements, DOM_SCAN_DEBOUNCE_MS);
  }

  function startDomObserver() {
    if (observer || !document.body) return;

    observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.addedNodes.length > 0) {
          scheduleDomScan();
          return;
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    scheduleDomScan();
  }

  // Register listeners immediately at document_start
  document.addEventListener('click', handleDocumentClick, true);

  window.addEventListener('yt-navigate-start', () => evaluateRoute(), true);
  window.addEventListener('yt-navigate-finish', () => {
    evaluateRoute();
    scheduleDomScan();
  });
  window.addEventListener('popstate', () => evaluateRoute());

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'HANDLE_SPA_ROUTE') {
      evaluateRoute(typeof message.url === 'string' ? message.url : window.location.href);
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;

    let changed = false;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (changes[key] !== undefined) {
        settings[key] = changes[key].newValue;
        changed = true;
      }
    }

    if (!changed) return;

    applyRootAttributes();
    evaluateRoute();
    if (settings.blockShorts) {
      scheduleDomScan();
    }
  });

  chrome.storage.local
    .get(Object.keys(DEFAULT_SETTINGS))
    .then((stored) => {
      const normalized = normalizeStorageState(stored);
      settings = {
        blockShorts: normalized.blockShorts,
        shortsMode: normalized.shortsMode,
        subscriptionsFirst: normalized.subscriptionsFirst,
        hideRecommendations: normalized.hideRecommendations,
        strictFriction: normalized.strictFriction,
        channelWhitelist: normalized.channelWhitelist,
        whitelistBehavior: normalized.whitelistBehavior,
        focusSchedules: normalized.focusSchedules,
      };
      isInitialized = true;
      applyRootAttributes();
      evaluateRoute();

      if (document.body) {
        startDomObserver();
      } else {
        document.addEventListener('DOMContentLoaded', startDomObserver, { once: true });
      }
    })
    .catch(() => {
      isInitialized = true;
      applyRootAttributes();
      evaluateRoute();
    });
})();
