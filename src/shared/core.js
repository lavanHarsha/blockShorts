/**
 * FocusTube — Universal Shared Core Logic
 *
 * Loaded as a classic script ahead of src/content/content.js in manifest.json
 * AND imported via src/shared/logic.js (ESM) by service_worker.js, popup.js,
 * options.js, and tests/verify.js — keeping URL parsing, whitelist matching,
 * schedule evaluation, and telemetry calculations in a single source of truth.
 */

(function initFocusTubeCore(rootScope) {
  'use strict';

  const MINUTES_PER_INTERCEPT = 1.5;
  const HISTORY_DAYS = 7;
  const BACKUP_SCHEMA_VERSION = 2;

  const DEFAULT_SCHEDULES = [
    {
      id: 'deep-work',
      name: 'Deep Work / Study Hours',
      enabled: false,
      startTime: '09:00',
      endTime: '17:00',
      days: [1, 2, 3, 4, 5],
      enforceFriction: true,
    },
    {
      id: 'late-night',
      name: 'Late-Night Anti-Doomscroll',
      enabled: false,
      startTime: '22:30',
      endTime: '06:30',
      days: [0, 1, 2, 3, 4, 5, 6],
      enforceFriction: true,
    },
  ];

  const DEFAULT_SETTINGS = {
    blockShorts: true,
    shortsMode: 'watch',
    subscriptionsFirst: false,
    hideRecommendations: false,
    strictFriction: true,
    channelWhitelist: [],
    whitelistBehavior: 'bypass',
    focusSchedules: DEFAULT_SCHEDULES.map((s) => ({ ...s, days: [...s.days] })),
  };

  /**
   * Check whether a hostname belongs to consumer YouTube (www.youtube.com, m.youtube.com, or apex youtube.com),
   * intentionally excluding studio.youtube.com and music.youtube.com.
   * @param {string} hostname
   */
  function isYouTubeHostname(hostname) {
    return /^(?:www\.|m\.)?youtube\.com$/i.test(String(hostname || ''));
  }

  /**
   * Extract a normalized channel handle (e.g. '@jeffnippard') from a raw handle
   * string or YouTube channel URL. Returns null if invalid.
   *
   * Supported inputs:
   *  - "@JeffNippard", "@ JeffNippard", "JeffNippard"
   *  - "https://www.youtube.com/@JeffNippard"
   *  - "https://youtube.com/@Fireship/shorts?feature=share"
   *  - "youtube.com/@Veritasium/"
   *
   * @param {string} rawInput
   * @returns {string | null}
   */
  function normalizeChannelHandle(rawInput) {
    if (typeof rawInput !== 'string') return null;
    const trimmed = rawInput.trim();
    if (!trimmed) return null;

    // 1. Check if input looks like a URL (with or without protocol)
    const looksLikeUrl = /^https?:\/\//i.test(trimmed) || /^(?:www\.|m\.)?youtube\.com\//i.test(trimmed);
    if (looksLikeUrl) {
      try {
        const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
        const parsed = new URL(withProto);
        if (!isYouTubeHostname(parsed.hostname)) return null;

        // Decode URI components in case of encoded characters
        const decodedPath = decodeURIComponent(parsed.pathname);
        const handleMatch = decodedPath.match(/^\/@([a-zA-Z0-9._-]{2,60})(?:\/|$)/);
        if (handleMatch) {
          return `@${handleMatch[1].toLowerCase()}`;
        }

        // Support legacy /c/<name> or /user/<name> channel URLs as normalized @handle fallback
        const legacyMatch = decodedPath.match(/^\/(?:c|user)\/([a-zA-Z0-9._-]{2,60})(?:\/|$)/i);
        if (legacyMatch) {
          return `@${legacyMatch[1].toLowerCase()}`;
        }

        return null;
      } catch {
        return null;
      }
    }

    // Reject arbitrary non-YouTube domains or paths containing slashes/spaces
    if (trimmed.includes('://') || trimmed.includes('/')) {
      return null;
    }

    // 2. Plain handle input: allow optional '@' with optional whitespace after '@' (e.g. "@ JeffNippard")
    const cleaned = trimmed.replace(/^@\s*/, '');
    if (!/^[a-zA-Z0-9._-]{2,60}$/.test(cleaned)) {
      return null;
    }

    return `@${cleaned.toLowerCase()}`;
  }

  /**
   * Extract a normalized channel handle from a YouTube URL pathname if present.
   * @param {string} rawUrl
   * @param {string} [baseOrigin]
   * @returns {string | null}
   */
  function extractChannelHandleFromUrl(rawUrl, baseOrigin = 'https://www.youtube.com') {
    try {
      const url = new URL(rawUrl, baseOrigin);
      if (!isYouTubeHostname(url.hostname)) return null;
      const decodedPath = decodeURIComponent(url.pathname);
      const match = decodedPath.match(/^\/@([a-zA-Z0-9._-]{2,60})(?:\/|$)/);
      return match ? `@${match[1].toLowerCase()}` : null;
    } catch {
      return null;
    }
  }

  /**
   * Check whether a candidate channel handle/URL matches any entry in the whitelist.
   * @param {string | null | undefined} candidate
   * @param {string[]} whitelist
   * @returns {boolean}
   */
  function isChannelWhitelisted(candidate, whitelist) {
    if (!candidate || !Array.isArray(whitelist) || whitelist.length === 0) {
      return false;
    }
    const normalized = normalizeChannelHandle(candidate);
    if (!normalized) return false;

    for (const entry of whitelist) {
      const entryNorm = normalizeChannelHandle(entry);
      if (entryNorm && entryNorm === normalized) {
        return true;
      }
    }
    return false;
  }

  /**
   * Classify a YouTube URL into Shorts route, exact homepage, channel handle, etc.
   * Hardened against trailing slashes, query parameters, fragments, and mobile origins.
   *
   * @param {string} rawUrl
   * @param {string} [baseOrigin]
   */
  function classifyYouTubeUrl(rawUrl, baseOrigin = 'https://www.youtube.com') {
    try {
      const url = new URL(rawUrl, baseOrigin);
      if (!isYouTubeHostname(url.hostname)) {
        return {
          isYouTube: false,
          isShorts: false,
          videoId: null,
          isExactHome: false,
          channelHandle: null,
          url: null,
        };
      }

      // Normalize repeated slashes for safe path classification
      const pathname = url.pathname.replace(/\/{2,}/g, '/');

      // Match /shorts/<VIDEO_ID> with optional trailing slash and any query/hash params
      const videoMatch = pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{1,64})(?:\/|$)/i);
      if (videoMatch) {
        return {
          isYouTube: true,
          isShorts: true,
          videoId: videoMatch[1],
          isExactHome: false,
          channelHandle: null,
          url,
        };
      }

      // Match root /shorts or /shorts/
      if (/^\/shorts\/?$/i.test(pathname)) {
        return {
          isYouTube: true,
          isShorts: true,
          videoId: null,
          isExactHome: false,
          channelHandle: null,
          url,
        };
      }

      // Match exact root homepage "/" only on main/mobile YouTube (never studio/music.youtube.com)
      if (pathname === '/' && /^(?:www\.|m\.)?youtube\.com$/i.test(url.hostname)) {
        return {
          isYouTube: true,
          isShorts: false,
          videoId: null,
          isExactHome: true,
          channelHandle: null,
          url,
        };
      }

      // Extract channel handle if visiting a channel route (e.g. /@Fireship or /@Fireship/shorts)
      const channelHandle = extractChannelHandleFromUrl(url.href, baseOrigin);

      return {
        isYouTube: true,
        isShorts: false,
        videoId: null,
        isExactHome: false,
        channelHandle,
        url,
      };
    } catch {
      return {
        isYouTube: false,
        isShorts: false,
        videoId: null,
        isExactHome: false,
        channelHandle: null,
        url: null,
      };
    }
  }

  /**
   * Compute the replacement URL for an intercepted Shorts route.
   * Strips Shorts-specific query noise (?feature=share, trailing slashes) to avoid loops.
   *
   * @param {{ isShorts: boolean, videoId: string | null, url: URL | null }} route
   * @param {{ shortsMode?: string, subscriptionsFirst?: boolean }} effectiveSettings
   * @param {{ forceWatch?: boolean }} [options]
   * @returns {string | null}
   */
  function getShortsRedirectTarget(route, effectiveSettings, options = {}) {
    if (!route || !route.isShorts || !route.url) return null;

    const origin =
      route.url.hostname.toLowerCase() === 'm.youtube.com'
        ? 'https://m.youtube.com'
        : 'https://www.youtube.com';
    const mode = options.forceWatch ? 'watch' : effectiveSettings.shortsMode;

    if (mode === 'watch' && route.videoId) {
      const params = new URLSearchParams();
      params.set('v', route.videoId);
      const rawTime = route.url.searchParams.get('t');
      if (rawTime && /^\d+s?$/i.test(rawTime.trim())) {
        params.set('t', rawTime.trim());
      }
      return `${origin}/watch?${params.toString()}`;
    }

    const fallbackPath = effectiveSettings.subscriptionsFirst ? '/feed/subscriptions' : '/';
    return `${origin}${fallbackPath}`;
  }

  /**
   * Parse "HH:MM" (24-hour) into minutes since midnight [0..1439]. Returns null if invalid.
   * @param {string} timeStr
   * @returns {number | null}
   */
  function parseTimeToMinutes(timeStr) {
    if (typeof timeStr !== 'string') return null;
    const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  /**
   * Evaluate whether a single scheduled focus window is active at `nowDate`.
   * Correctly handles both daytime windows (e.g. 09:00–17:00) and overnight
   * windows crossing midnight (e.g. 22:30–06:30).
   *
   * Boundary semantics: [startTime, endTime) — inclusive start, exclusive end.
   * For overnight windows (start > end):
   *   - After startTime on day D: active if day D is in `window.days`
   *   - Before endTime on day D: active if previous day (D - 1) is in `window.days`
   *
   * @param {{ enabled?: boolean, startTime: string, endTime: string, days: number[] }} schedule
   * @param {Date} [nowDate]
   * @returns {boolean}
   */
  function isScheduleWindowActive(schedule, nowDate = new Date()) {
    if (!schedule || !schedule.enabled) return false;
    if (!Array.isArray(schedule.days) || schedule.days.length === 0) return false;

    const startMin = parseTimeToMinutes(schedule.startTime);
    const endMin = parseTimeToMinutes(schedule.endTime);
    if (startMin === null || endMin === null) return false;

    const currentDay = nowDate.getDay(); // 0 = Sun ... 6 = Sat
    const currentMin = nowDate.getHours() * 60 + nowDate.getMinutes();

    // Full 24-hour window if start === end
    if (startMin === endMin) {
      return schedule.days.includes(currentDay);
    }

    // Standard daytime window (e.g., 09:00 -> 17:00)
    if (startMin < endMin) {
      return (
        schedule.days.includes(currentDay) &&
        currentMin >= startMin &&
        currentMin < endMin
      );
    }

    // Overnight window crossing midnight (e.g., 22:30 -> 06:30)
    if (currentMin >= startMin) {
      return schedule.days.includes(currentDay);
    }

    if (currentMin < endMin) {
      const previousDay = (currentDay + 6) % 7;
      return schedule.days.includes(previousDay);
    }

    return false;
  }

  /**
   * Inspect all configured focus schedules and return active override details.
   * @param {Array<any>} schedules
   * @param {Date} [nowDate]
   */
  function getActiveScheduleState(schedules, nowDate = new Date()) {
    if (!Array.isArray(schedules) || schedules.length === 0) {
      return {
        isActive: false,
        activeWindows: [],
        enforceHardRedirect: false,
        enforceFriction: false,
      };
    }

    const activeWindows = schedules.filter((win) => isScheduleWindowActive(win, nowDate));
    return {
      isActive: activeWindows.length > 0,
      activeWindows,
      enforceHardRedirect: activeWindows.length > 0,
      enforceFriction: activeWindows.some((win) => Boolean(win.enforceFriction)),
    };
  }

  /**
   * Compute effective runtime settings taking active Scheduled Focus Windows into account.
   * During an active focus window:
   *  - shortsMode is overridden to 'redirect' (Hard Redirect)
   *  - strictFriction is enforced true if any active window has enforceFriction enabled
   *
   * @param {Record<string, any>} settings
   * @param {Date} [nowDate]
   */
  function getEffectiveSettings(settings, nowDate = new Date()) {
    const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const scheduleState = getActiveScheduleState(merged.focusSchedules, nowDate);

    return {
      ...merged,
      shortsMode: scheduleState.enforceHardRedirect ? 'redirect' : merged.shortsMode,
      strictFriction: scheduleState.enforceFriction ? true : Boolean(merged.strictFriction),
      scheduleState,
    };
  }

  /**
   * Format a Date as local calendar date key "YYYY-MM-DD".
   * @param {Date} [date]
   */
  function getDateKey(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * Return an ordered array of the last N local date keys ending with `endDate` (oldest -> newest).
   * @param {number} [days]
   * @param {Date} [endDate]
   */
  function getLastNDaysKeys(days = HISTORY_DAYS, endDate = new Date()) {
    const keys = [];
    const base = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate());
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const d = new Date(base);
      d.setDate(base.getDate() - offset);
      keys.push(getDateKey(d));
    }
    return keys;
  }

  /**
   * Keep only entries within the rolling 7-day window.
   * @param {Record<string, any>} dailyStats
   * @param {Date} [nowDate]
   */
  function pruneDailyStats(dailyStats, nowDate = new Date()) {
    const validKeys = new Set(getLastNDaysKeys(HISTORY_DAYS, nowDate));
    const pruned = {};
    if (dailyStats && typeof dailyStats === 'object') {
      for (const [key, value] of Object.entries(dailyStats)) {
        if (validKeys.has(key) && value && typeof value === 'object') {
          pruned[key] = {
            blocked: Math.max(0, Number(value.blocked) || 0),
            savedMinutes: Math.max(0, Number(value.savedMinutes) || 0),
            uiHidden: Math.max(0, Number(value.uiHidden) || 0),
            shortsWatched: Math.max(0, Number(value.shortsWatched) || 0),
            active: Boolean(value.active),
          };
        }
      }
    }
    return pruned;
  }

  /**
   * Compute updated dailyStats & focusStreakDays given current state and an optional event.
   * @param {Record<string, any>} state
   * @param {{ blockedDelta?: number, uiHiddenDelta?: number, shortWatched?: boolean }} [event]
   * @param {Date} [nowDate]
   */
  function applyTelemetryUpdate(state, event = {}, nowDate = new Date()) {
    const todayKey = getDateKey(nowDate);
    const yesterdayDate = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1);
    const yesterdayKey = getDateKey(yesterdayDate);

    const dailyStats = pruneDailyStats(state.dailyStats, nowDate);
    const existing = dailyStats[todayKey] || {
      blocked: 0,
      savedMinutes: 0,
      uiHidden: 0,
      shortsWatched: 0,
      active: Boolean(state.blockShorts),
    };

    const blockedDelta = Math.max(0, Math.floor(Number(event.blockedDelta) || 0));
    const uiHiddenDelta = Math.max(0, Math.floor(Number(event.uiHiddenDelta) || 0));
    const shortWatched = Boolean(event.shortWatched);

    const nextBlocked = existing.blocked + blockedDelta;
    const nextSavedMinutes = Math.round(nextBlocked * MINUTES_PER_INTERCEPT * 10) / 10;
    const nextUiHidden = existing.uiHidden + uiHiddenDelta;
    const nextShortsWatched = existing.shortsWatched + (shortWatched ? 1 : 0);
    const isActiveToday = existing.active || Boolean(state.blockShorts);

    dailyStats[todayKey] = {
      blocked: nextBlocked,
      savedMinutes: nextSavedMinutes,
      uiHidden: nextUiHidden,
      shortsWatched: nextShortsWatched,
      active: isActiveToday,
    };

    let focusStreakDays = Math.max(0, Math.floor(Number(state.focusStreakDays) || 0));
    let streakLastActiveDate = state.streakLastActiveDate || null;

    if (shortWatched || nextShortsWatched > 0) {
      focusStreakDays = 0;
      streakLastActiveDate = null;
    } else if (Boolean(state.blockShorts)) {
      if (streakLastActiveDate === todayKey) {
        focusStreakDays = Math.max(1, focusStreakDays);
      } else if (streakLastActiveDate === yesterdayKey) {
        focusStreakDays = focusStreakDays + 1;
        streakLastActiveDate = todayKey;
      } else {
        focusStreakDays = 1;
        streakLastActiveDate = todayKey;
      }
    }

    return {
      dailyStats,
      focusStreakDays,
      streakLastActiveDate,
    };
  }

  /**
   * Build structured 7-day chart series (oldest -> newest) for SVG rendering.
   * @param {Record<string, any>} dailyStats
   * @param {Date} [nowDate]
   */
  function buildWeeklySeries(dailyStats, nowDate = new Date()) {
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const keys = getLastNDaysKeys(HISTORY_DAYS, nowDate);
    const todayKey = keys[keys.length - 1];

    return keys.map((dateKey) => {
      const [y, m, d] = dateKey.split('-').map(Number);
      const dateObj = new Date(y, m - 1, d);
      const entry = (dailyStats && dailyStats[dateKey]) || {};
      const blocked = Math.max(0, Number(entry.blocked) || 0);
      const savedMinutes =
        entry.savedMinutes !== undefined
          ? Math.max(0, Number(entry.savedMinutes) || 0)
          : Math.round(blocked * MINUTES_PER_INTERCEPT * 10) / 10;

      return {
        dateKey,
        shortDay: dateKey === todayKey ? 'Today' : dayNames[dateObj.getDay()],
        labelDate: dateObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        blocked,
        savedMinutes,
        isToday: dateKey === todayKey,
      };
    });
  }

  /**
   * Format minutes cleanly (e.g. 0m, 1.5m, 15m, 1h 12m).
   * @param {number} minutes
   */
  function formatMinutes(minutes) {
    const safe = Math.max(0, Number(minutes) || 0);
    if (safe <= 0) return '0m';
    if (safe < 60) {
      return Number.isInteger(safe) ? `${safe}m` : `${safe.toFixed(1)}m`;
    }
    const hours = Math.floor(safe / 60);
    const rem = Math.round(safe % 60);
    return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
  }

  /**
   * Validate and sanitize an imported JSON backup payload before writing to storage.
   * @param {unknown} rawPayload
   */
  function validateBackupPayload(rawPayload) {
    if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      return { ok: false, error: 'Backup file must be a valid JSON object.' };
    }

    const src = rawPayload.data && typeof rawPayload.data === 'object' ? rawPayload.data : rawPayload;
    const sanitized = {};

    if (typeof src.blockShorts === 'boolean') sanitized.blockShorts = src.blockShorts;
    if (src.shortsMode === 'watch' || src.shortsMode === 'redirect') {
      sanitized.shortsMode = src.shortsMode;
    }
    if (typeof src.subscriptionsFirst === 'boolean') {
      sanitized.subscriptionsFirst = src.subscriptionsFirst;
    }
    if (typeof src.hideRecommendations === 'boolean') {
      sanitized.hideRecommendations = src.hideRecommendations;
    }
    if (typeof src.strictFriction === 'boolean') {
      sanitized.strictFriction = src.strictFriction;
    }
    if (src.whitelistBehavior === 'bypass' || src.whitelistBehavior === 'watch') {
      sanitized.whitelistBehavior = src.whitelistBehavior;
    }

    if (Array.isArray(src.channelWhitelist)) {
      const unique = [];
      const seen = new Set();
      for (const item of src.channelWhitelist) {
        const norm = normalizeChannelHandle(item);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          unique.push(norm);
        }
      }
      sanitized.channelWhitelist = unique;
    }

    if (Array.isArray(src.focusSchedules)) {
      const validSchedules = [];
      for (const win of src.focusSchedules) {
        if (!win || typeof win !== 'object') continue;
        if (parseTimeToMinutes(win.startTime) === null || parseTimeToMinutes(win.endTime) === null) {
          continue;
        }
        const days = Array.isArray(win.days)
          ? [...new Set(win.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
          : [];
        validSchedules.push({
          id: typeof win.id === 'string' && win.id.trim() ? win.id.trim() : `win-${validSchedules.length + 1}`,
          name: typeof win.name === 'string' && win.name.trim() ? win.name.trim().slice(0, 60) : 'Focus Window',
          enabled: Boolean(win.enabled),
          startTime: win.startTime.trim(),
          endTime: win.endTime.trim(),
          days,
          enforceFriction: Boolean(win.enforceFriction),
        });
      }
      if (validSchedules.length > 0) {
        sanitized.focusSchedules = validSchedules;
      }
    }

    if (typeof src.shortsBlockedCount === 'number' && Number.isFinite(src.shortsBlockedCount)) {
      sanitized.shortsBlockedCount = Math.max(0, Math.floor(src.shortsBlockedCount));
    }
    if (typeof src.routesInterceptedCount === 'number' && Number.isFinite(src.routesInterceptedCount)) {
      sanitized.routesInterceptedCount = Math.max(0, Math.floor(src.routesInterceptedCount));
    }
    if (src.dailyStats && typeof src.dailyStats === 'object' && !Array.isArray(src.dailyStats)) {
      sanitized.dailyStats = pruneDailyStats(src.dailyStats);
    }
    if (typeof src.focusStreakDays === 'number' && Number.isFinite(src.focusStreakDays)) {
      sanitized.focusStreakDays = Math.max(0, Math.floor(src.focusStreakDays));
    }
    if (src.streakLastActiveDate === null || /^\d{4}-\d{2}-\d{2}$/.test(String(src.streakLastActiveDate || ''))) {
      sanitized.streakLastActiveDate = src.streakLastActiveDate;
    }

    if (Object.keys(sanitized).length === 0) {
      return { ok: false, error: 'No recognizable FocusTube settings or telemetry fields found.' };
    }

    return { ok: true, data: sanitized, schemaVersion: BACKUP_SCHEMA_VERSION };
  }

  /**
   * Defensively normalize raw chrome.storage.local state against corruption or missing keys.
   * Always returns a complete, schema-safe object with valid defaults.
   * @param {unknown} rawStored
   * @param {Date} [nowDate]
   */
  function normalizeStorageState(rawStored, nowDate = new Date()) {
    const src = rawStored && typeof rawStored === 'object' && !Array.isArray(rawStored) ? rawStored : {};
    const defaultSchedules = DEFAULT_SCHEDULES.map((s) => ({ ...s, days: [...s.days] }));

    let focusSchedules = defaultSchedules;
    if (Array.isArray(src.focusSchedules)) {
      const cleaned = [];
      for (const win of src.focusSchedules) {
        if (!win || typeof win !== 'object') continue;
        if (parseTimeToMinutes(win.startTime) === null || parseTimeToMinutes(win.endTime) === null) {
          continue;
        }
        const days = Array.isArray(win.days)
          ? [...new Set(win.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort()
          : [];
        cleaned.push({
          id: typeof win.id === 'string' && win.id.trim() ? win.id.trim().slice(0, 40) : `win-${cleaned.length + 1}`,
          name: typeof win.name === 'string' && win.name.trim() ? win.name.trim().slice(0, 60) : 'Focus Window',
          enabled: Boolean(win.enabled),
          startTime: win.startTime.trim(),
          endTime: win.endTime.trim(),
          days,
          enforceFriction: Boolean(win.enforceFriction),
        });
      }
      focusSchedules = cleaned;
    }

    const channelWhitelist = [];
    if (Array.isArray(src.channelWhitelist)) {
      const seen = new Set();
      for (const entry of src.channelWhitelist) {
        const norm = normalizeChannelHandle(entry);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          channelWhitelist.push(norm);
        }
      }
    }

    const streakDate =
      typeof src.streakLastActiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.streakLastActiveDate)
        ? src.streakLastActiveDate
        : null;

    return {
      blockShorts: typeof src.blockShorts === 'boolean' ? src.blockShorts : true,
      shortsMode: src.shortsMode === 'redirect' ? 'redirect' : 'watch',
      subscriptionsFirst: typeof src.subscriptionsFirst === 'boolean' ? src.subscriptionsFirst : false,
      hideRecommendations: typeof src.hideRecommendations === 'boolean' ? src.hideRecommendations : false,
      strictFriction: typeof src.strictFriction === 'boolean' ? src.strictFriction : true,
      channelWhitelist,
      whitelistBehavior: src.whitelistBehavior === 'watch' ? 'watch' : 'bypass',
      focusSchedules,
      shortsBlockedCount:
        typeof src.shortsBlockedCount === 'number' && Number.isFinite(src.shortsBlockedCount)
          ? Math.max(0, Math.floor(src.shortsBlockedCount))
          : 0,
      routesInterceptedCount:
        typeof src.routesInterceptedCount === 'number' && Number.isFinite(src.routesInterceptedCount)
          ? Math.max(0, Math.floor(src.routesInterceptedCount))
          : 0,
      dailyStats: pruneDailyStats(src.dailyStats, nowDate),
      focusStreakDays:
        typeof src.focusStreakDays === 'number' && Number.isFinite(src.focusStreakDays)
          ? Math.max(0, Math.floor(src.focusStreakDays))
          : 0,
      streakLastActiveDate: streakDate,
    };
  }

  const coreApi = Object.freeze({
    MINUTES_PER_INTERCEPT,
    HISTORY_DAYS,
    BACKUP_SCHEMA_VERSION,
    isYouTubeHostname,
    normalizeChannelHandle,
    extractChannelHandleFromUrl,
    isChannelWhitelisted,
    classifyYouTubeUrl,
    getShortsRedirectTarget,
    parseTimeToMinutes,
    isScheduleWindowActive,
    getActiveScheduleState,
    getEffectiveSettings,
    getDateKey,
    getLastNDaysKeys,
    pruneDailyStats,
    applyTelemetryUpdate,
    buildWeeklySeries,
    formatMinutes,
    validateBackupPayload,
    normalizeStorageState,
  });

  if (rootScope) {
    rootScope.__FocusTubeCore = coreApi;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = coreApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
